import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import type net from 'node:net';
import type tls from 'node:tls';
import {
  afterEach, describe, expect, test,
} from 'vitest';

import type { ProxyActivity } from './audit';
import { createHostCert } from './cert-authority';
import {
  openMitmTunnel, setupMitmHarness, UPSTREAM_HOST,
} from './mitm-test-harness';
import {
  parseRawResponseHead, startLocalProxyRuntime, type ProxyResponseInfo, type ProxyRuntimeContext,
} from './runtime-proxy';
import type { ProxyRule } from './types';

// End-to-end coverage of the protocols beyond HTTP/1.1 request/response:
// WebSocket upgrades (secret injected into the handshake only, then a byte
// splice) and HTTP/2 (for clients that offer h2 and nothing else, i.e. gRPC).
// Like the other proxy e2e tests these run through the real CONNECT + MITM path
// against a stub TLS upstream the proxy trusts.

const harness = setupMitmHarness();

const PLACEHOLDER = 'sk-stub-PLACEHOLDER';
const REAL = 'sk-stub-REALKEY';
const ITEMS = [{ key: 'API_KEY', placeholder: PLACEHOLDER, realValue: REAL }];

type Closer = () => Promise<void> | void;
const cleanups: Array<Closer> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function upstreamCert() {
  return createHostCert(harness.upstreamCa(), UPSTREAM_HOST);
}

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, UPSTREAM_HOST, () => resolve());
  });
  cleanups.push(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    (server as any).closeAllConnections?.();
  }));
  return (server.address() as net.AddressInfo).port;
}

async function startProxy(rules: Array<ProxyRule>, extra?: { egressMode?: 'permissive' | 'strict' }) {
  const activities: Array<ProxyActivity> = [];
  const responses: Array<ProxyResponseInfo> = [];
  const runtime = await startLocalProxyRuntime({
    managedItems: ITEMS,
    rules,
    egressMode: extra?.egressMode ?? 'permissive',
    onActivity: (a) => activities.push(a),
    onResponse: (r) => responses.push(r),
  });
  cleanups.push(() => runtime.stop());
  const proxyCaPem = readFileSync(runtime.env.NODE_EXTRA_CA_CERTS!, 'utf8');
  return {
    runtime, activities, responses, proxyCaPem,
  };
}

// ~ WebSocket helpers ~

type SeenUpgrade = { url?: string; headers: http.IncomingHttpHeaders };

/** A TLS upstream that completes WebSocket handshakes and echoes raw bytes after the 101. */
async function startWsUpstream(opts?: {
  /** Answer the handshake with this instead of a 101. */
  reject?: { status: number; headers?: Record<string, string>; body: string };
  /** Echo the offered subprotocol back (as a real server selects one). */
  echoProtocol?: boolean;
}) {
  const cert = await upstreamCert();
  const seen: Array<SeenUpgrade> = [];
  const server = https.createServer({ key: cert.keyPem, cert: cert.certPem }, (req, res) => {
    // A handshake that lost its `Connection: Upgrade` lands here.
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(400);
    res.end('not an upgrade');
  });
  server.on('upgrade', (req: http.IncomingMessage, socket: net.Socket) => {
    seen.push({ url: req.url, headers: req.headers });
    if (opts?.reject) {
      const { status, headers = {}, body } = opts.reject;
      const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n${lines.join('\r\n')}${lines.length ? '\r\n' : ''}content-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      return;
    }
    const accept = createHash('sha1')
      .update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0]?.trim();
    const protocolLine = opts?.echoProtocol && offered ? `Sec-WebSocket-Protocol: ${offered}\r\n` : '';
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${protocolLine}\r\n`);
    socket.on('data', (d: Buffer) => socket.write(Buffer.concat([Buffer.from('echo:'), d])));
  });
  const port = await listen(server);
  return { port, seen };
}

function wsHandshake(port: number, path: string, extraHeaders: Record<string, string> = {}) {
  const lines = Object.entries({
    Host: `${UPSTREAM_HOST}:${port}`,
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version': '13',
    ...extraHeaders,
  }).map(([k, v]) => `${k}: ${v}`);
  return `GET ${path} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`;
}

/** Collect bytes until `predicate` holds on the buffer, the socket closes, or a timeout. */
function readUntil(socket: tls.TLSSocket, predicate: (text: string) => boolean, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    let buf = '';
    const listeners: { onData?: (c: Buffer) => void; timer?: ReturnType<typeof setTimeout> } = {};
    const finish = () => {
      clearTimeout(listeners.timer);
      if (listeners.onData) socket.off('data', listeners.onData);
      resolve(buf);
    };
    listeners.timer = setTimeout(finish, timeoutMs);
    listeners.onData = (c: Buffer) => {
      buf += c.toString('latin1');
      if (predicate(buf)) finish();
    };
    socket.on('data', listeners.onData);
    socket.once('close', finish);
  });
}

// ~ HTTP/2 helpers ~

type SeenH2 = { headers: http2.IncomingHttpHeaders; chunks: Array<string> };

async function startH2Upstream(opts?: {
  respondHeaders?: Record<string, string>;
  trailers?: Record<string, string>;
  body?: (seen: SeenH2) => string;
}) {
  const cert = await upstreamCert();
  const seen: Array<SeenH2> = [];
  const server = http2.createSecureServer({ key: cert.keyPem, cert: cert.certPem });
  server.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
    const entry: SeenH2 = { headers, chunks: [] };
    seen.push(entry);
    stream.on('data', (c: Buffer) => entry.chunks.push(c.toString('utf8')));
    stream.on('end', () => {
      stream.respond({
        ':status': 200,
        'content-type': 'application/grpc',
        ...opts?.respondHeaders,
      }, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0', ...opts?.trailers }));
      stream.end(opts?.body ? opts.body(entry) : 'payload');
    });
  });
  cleanups.push(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
  }));
  await new Promise<void>((resolve) => {
    server.listen(0, UPSTREAM_HOST, () => resolve());
  });
  return { port: (server.address() as net.AddressInfo).port, seen };
}

async function h2Session(proxyUrl: string, proxyCaPem: string, port: number) {
  const tlsSocket = await openMitmTunnel(proxyUrl, proxyCaPem, port, ['h2']);
  expect(tlsSocket.alpnProtocol).toBe('h2');
  const session = http2.connect(`https://${UPSTREAM_HOST}:${port}`, { createConnection: () => tlsSocket });
  cleanups.push(() => {
    session.destroy();
  });
  return session;
}

type H2Result = {
  status?: number;
  headers: http2.IncomingHttpHeaders;
  trailers?: http2.IncomingHttpHeaders;
  body: string;
  rstCode?: number;
};

function h2Request(
  session: http2.ClientHttp2Session,
  headers: http2.OutgoingHttpHeaders,
  bodyChunks: Array<string> = [],
  gapMs = 0,
): Promise<H2Result> {
  return new Promise((resolve) => {
    const req = session.request({ ':method': 'POST', 'content-type': 'application/grpc', ...headers });
    const result: H2Result = { headers: {}, body: '' };
    req.on('response', (h) => {
      result.status = Number(h[':status']);
      result.headers = h;
    });
    req.on('trailers', (t) => {
      result.trailers = t;
    });
    req.on('data', (c: Buffer) => {
      result.body += c.toString('utf8');
    });
    req.on('close', () => {
      result.rstCode = req.rstCode;
      resolve(result);
    });
    req.on('error', () => { /* surfaced through close */ });
    if (!gapMs) {
      for (const c of bodyChunks) req.write(c);
      req.end();
      return;
    }
    bodyChunks.forEach((c, i) => setTimeout(() => {
      if (i === bodyChunks.length - 1) req.end(c);
      else req.write(c);
    }, gapMs * i));
  });
}

describe('WebSocket upgrades on a matched host', () => {
  test('injects the secret into the handshake, relays the 101, then splices bytes both ways', async () => {
    const upstream = await startWsUpstream();
    const { runtime, activities, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);

    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/realtime', { Authorization: `Bearer ${PLACEHOLDER}` }));
    const handshake = await readUntil(socket, (b) => b.includes('\r\n\r\n'));
    expect(handshake.split('\r\n')[0]).toBe('HTTP/1.1 101 Switching Protocols');
    expect(handshake.toLowerCase()).toContain('sec-websocket-accept: s3pplmbitxaq9kygzzhzrbk+xoo=');

    // The upstream saw a real upgrade (Connection kept) with the real secret.
    expect(upstream.seen).toHaveLength(1);
    expect(upstream.seen[0]!.headers.connection).toBe('Upgrade');
    expect(upstream.seen[0]!.headers.authorization).toBe(`Bearer ${REAL}`);

    // After the 101 the connection is a byte pipe. A placeholder inside a frame
    // is forwarded as-is: the proxy never writes a secret into a frame.
    socket.write(`frame ${PLACEHOLDER}`);
    const echoed = await readUntil(socket, (b) => b.includes(`echo:frame ${PLACEHOLDER}`));
    expect(echoed).toContain(`echo:frame ${PLACEHOLDER}`);
    expect(echoed).not.toContain(REAL);

    expect(activities.at(-1)).toMatchObject({
      decision: 'allow', protocol: 'websocket', injectedKeys: ['API_KEY'], method: 'GET', path: '/realtime',
    });
    socket.destroy();
  });

  test('a placeholder in Sec-WebSocket-Protocol is substituted, and the echoed value is scrubbed back', async () => {
    const upstream = await startWsUpstream({ echoProtocol: true });
    const { runtime, responses, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);

    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/listen', { 'Sec-WebSocket-Protocol': `key.${PLACEHOLDER}` }));
    const handshake = await readUntil(socket, (b) => b.includes('\r\n\r\n'));

    expect(upstream.seen[0]!.headers['sec-websocket-protocol']).toBe(`key.${REAL}`);
    // The server selected the (substituted) entry; the child gets back the
    // placeholder it offered, so its client accepts the handshake.
    expect(handshake).toContain(`Sec-WebSocket-Protocol: key.${PLACEHOLDER}`);
    expect(handshake).not.toContain(REAL);
    expect(responses.at(-1)).toMatchObject({ statusCode: 101, scrubbedKeys: ['API_KEY'] });
    socket.destroy();
  });

  test('a block rule on the handshake path denies it before anything reaches upstream', async () => {
    const upstream = await startWsUpstream();
    const { runtime, activities, proxyCaPem } = await startProxy([
      { domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] },
      {
        domain: [UPSTREAM_HOST], itemKeys: [], path: '/admin/**', block: true,
      },
    ]);
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/admin/live', { Authorization: `Bearer ${PLACEHOLDER}` }));
    const response = await readUntil(socket, (b) => b.includes('block rule'));
    expect(response.split('\r\n')[0]).toContain('403');
    expect(upstream.seen).toHaveLength(0);
    expect(activities.at(-1)).toMatchObject({ decision: 'deny', protocol: 'websocket', blocked: true });
    socket.destroy();
  });

  test('a refused handshake is forwarded with its body, scrubbed of a reflected secret', async () => {
    const upstream = await startWsUpstream({
      reject: { status: 401, headers: { 'x-debug-auth': `Bearer ${REAL}` }, body: `{"error":"bad key ${REAL}"}` },
    });
    const { runtime, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/ws', { Authorization: `Bearer ${PLACEHOLDER}` }));
    const response = await readUntil(socket, (b) => b.includes('"}'));
    expect(response.split('\r\n')[0]).toBe('HTTP/1.1 401 Unauthorized');
    expect(response).toContain(`x-debug-auth: Bearer ${PLACEHOLDER}`);
    expect(response).toContain(`{"error":"bad key ${PLACEHOLDER}"}`);
    expect(response).not.toContain(REAL);
    socket.destroy();
  });

  test('a non-WebSocket upgrade is refused with a clear error and audited', async () => {
    const upstream = await startWsUpstream();
    const { runtime, activities, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/', { Upgrade: 'h2c', Authorization: `Bearer ${PLACEHOLDER}` }));
    const response = await readUntil(socket, (b) => b.includes('only WebSocket upgrades'));
    expect(response.split('\r\n')[0]).toContain('501');
    expect(upstream.seen).toHaveLength(0);
    expect(activities.at(-1)).toMatchObject({ decision: 'blocked-protocol', protocol: 'websocket' });
    socket.destroy();
  });

  test('a reload that removes the rule closes the live WebSocket', async () => {
    const upstream = await startWsUpstream();
    const { runtime, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/ws', { Authorization: `Bearer ${PLACEHOLDER}` }));
    await readUntil(socket, (b) => b.includes('\r\n\r\n'));

    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => resolve());
    });
    runtime.reconfigure({ managedItems: ITEMS, rules: [], egressMode: 'permissive' });
    await expect(Promise.race([
      closed.then(() => 'closed'), new Promise((r) => {
        setTimeout(() => r('still open'), 2000);
      }),
    ])).resolves.toBe('closed');
  });

  test('a reload that keeps the rule leaves the live WebSocket open', async () => {
    const upstream = await startWsUpstream();
    const rules: Array<ProxyRule> = [{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }];
    const { runtime, proxyCaPem } = await startProxy(rules);
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/ws', { Authorization: `Bearer ${PLACEHOLDER}` }));
    await readUntil(socket, (b) => b.includes('\r\n\r\n'));
    runtime.reconfigure({ managedItems: ITEMS, rules, egressMode: 'permissive' });
    socket.write('still here');
    expect(await readUntil(socket, (b) => b.includes('echo:still here'))).toContain('echo:still here');
    socket.destroy();
  });

  test('stop() closes live WebSockets', async () => {
    const upstream = await startWsUpstream();
    const activities: Array<ProxyActivity> = [];
    const runtime: ProxyRuntimeContext = await startLocalProxyRuntime({
      managedItems: ITEMS,
      rules: [{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }],
      egressMode: 'permissive',
      onActivity: (a) => activities.push(a),
    });
    const proxyCaPem = readFileSync(runtime.env.NODE_EXTRA_CA_CERTS!, 'utf8');
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    socket.write(wsHandshake(upstream.port, '/ws'));
    await readUntil(socket, (b) => b.includes('\r\n\r\n'));
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => resolve());
    });
    await runtime.stop();
    await closed;
  });
});

describe('HTTP/2 on a matched host', () => {
  test('a client offering h2 and http/1.1 is kept on HTTP/1.1', async () => {
    const upstream = await startWsUpstream();
    const { runtime, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const socket = await openMitmTunnel(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port, ['h2', 'http/1.1']);
    expect(socket.alpnProtocol).toBe('http/1.1');
    socket.destroy();
  });

  test('an h2-only (gRPC) call gets the secret in its metadata and the trailers come back', async () => {
    const upstream = await startH2Upstream();
    const { runtime, activities, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);

    const result = await h2Request(session, {
      ':path': '/pkg.Search/Query', authorization: `Bearer ${PLACEHOLDER}`, te: 'trailers',
    }, ['msg']);

    expect(result.status).toBe(200);
    expect(result.body).toBe('payload');
    expect(result.trailers?.['grpc-status']).toBe('0');
    expect(upstream.seen[0]!.headers.authorization).toBe(`Bearer ${REAL}`);
    expect(upstream.seen[0]!.headers[':path']).toBe('/pkg.Search/Query');
    expect(upstream.seen[0]!.headers.te).toBe('trailers');
    expect(activities.at(-1)).toMatchObject({
      decision: 'allow', protocol: 'http2', injectedKeys: ['API_KEY'], method: 'POST', path: '/pkg.Search/Query',
    });
  });

  test('a placeholder in :path is not double-counted as a header', async () => {
    const upstream = await startH2Upstream();
    const { runtime, activities, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'], substituteIn: ['header', 'path'] }]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    const result = await h2Request(session, { ':path': `/v1/${PLACEHOLDER}/data` });
    expect(result.status).toBe(200);
    expect(upstream.seen[0]!.headers[':path']).toBe(`/v1/${REAL}/data`);
    expect(activities.at(-1)).toMatchObject({ decision: 'allow', injectedKeys: ['API_KEY'] });
  });

  test('a client-streaming body is piped through as it arrives, unsubstituted', async () => {
    const upstream = await startH2Upstream({ body: (seen) => `got ${seen.chunks.length}` });
    const { runtime, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    const result = await h2Request(session, {
      ':path': '/pkg.Upload/Stream', authorization: `Bearer ${PLACEHOLDER}`,
    }, ['m1', `m2 ${PLACEHOLDER}`, 'm3'], 60);
    expect(result.status).toBe(200);
    // Arrived as separate chunks (not buffered into one), placeholder left inert.
    expect(upstream.seen[0]!.chunks.length).toBeGreaterThan(1);
    expect(upstream.seen[0]!.chunks.join('')).toBe(`m1m2 ${PLACEHOLDER}m3`);
    expect(upstream.seen[0]!.headers.authorization).toBe(`Bearer ${REAL}`);
  });

  test('a body target buffers the body so it can be substituted at the named path', async () => {
    const upstream = await startH2Upstream({ respondHeaders: { 'content-type': 'application/json' }, body: () => '{}' });
    const { runtime, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'], substituteIn: ['body:token'] }]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    const result = await h2Request(session, {
      ':path': '/auth', 'content-type': 'application/json',
    }, [`{"token":"${PLACEHOLDER}"}`]);
    expect(result.status).toBe(200);
    expect(upstream.seen[0]!.chunks.join('')).toBe(`{"token":"${REAL}"}`);
  });

  test('a secret reflected in response headers and trailers is scrubbed', async () => {
    const upstream = await startH2Upstream({
      respondHeaders: { 'x-echo': REAL },
      trailers: { 'grpc-message': `bad key ${REAL}` },
    });
    const { runtime, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    const result = await h2Request(session, { ':path': '/pkg.S/M', authorization: `Bearer ${PLACEHOLDER}` });
    expect(result.headers['x-echo']).toBe(PLACEHOLDER);
    expect(result.trailers?.['grpc-message']).toBe(`bad key ${PLACEHOLDER}`);
  });

  test('a blocked stream does not take down the rest of the session', async () => {
    const upstream = await startH2Upstream();
    const { runtime, activities, proxyCaPem } = await startProxy([
      { domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] },
      {
        domain: [UPSTREAM_HOST], itemKeys: [], path: '/pkg.Admin/**', block: true,
      },
    ]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, upstream.port);
    const blocked = await h2Request(session, { ':path': '/pkg.Admin/Drop', authorization: `Bearer ${PLACEHOLDER}` });
    expect(blocked.status).toBe(403);
    expect(blocked.body).toContain('block rule');
    expect(activities.at(-1)).toMatchObject({ decision: 'deny', protocol: 'http2' });

    const ok = await h2Request(session, { ':path': '/pkg.Search/Query', authorization: `Bearer ${PLACEHOLDER}` });
    expect(ok.status).toBe(200);
    expect(upstream.seen).toHaveLength(1);
    expect(upstream.seen[0]!.headers[':path']).toBe('/pkg.Search/Query');
  });

  test('an upstream without HTTP/2 is refused before anything is sent', async () => {
    const cert = await upstreamCert();
    let hits = 0;
    const server = https.createServer({ key: cert.keyPem, cert: cert.certPem }, (_req, res) => {
      hits += 1;
      res.end('h1 only');
    });
    const port = await listen(server);
    const { runtime, activities, proxyCaPem } = await startProxy([{ domain: [UPSTREAM_HOST], itemKeys: ['API_KEY'] }]);
    const session = await h2Session(runtime.env.HTTP_PROXY!, proxyCaPem, port);
    const result = await h2Request(session, { ':path': '/pkg.S/M', authorization: `Bearer ${PLACEHOLDER}` });
    expect(result.status).toBe(502);
    expect(result.body).toContain('did not negotiate HTTP/2');
    expect(hits).toBe(0);
    expect(activities.at(-1)).toMatchObject({ decision: 'blocked-protocol', protocol: 'http2' });
  });
});

describe('parseRawResponseHead', () => {
  test('parses a status line and headers', () => {
    expect(parseRawResponseHead('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nX-A:  b ')).toEqual({
      statusLine: 'HTTP/1.1 101 Switching Protocols',
      statusCode: 101,
      headers: [['Upgrade', 'websocket'], ['X-A', 'b']],
    });
  });
  test('rejects malformed heads', () => {
    expect(parseRawResponseHead('HTTP/2 200')).toBeUndefined();
    expect(parseRawResponseHead('HTTP/1.1 200 OK\r\nno-colon-here')).toBeUndefined();
  });
});
