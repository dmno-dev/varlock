/* eslint-disable -- throwaway research prototype, not shipped code */
/**
 * Throwaway probe for docs-research/proxy-protocols.md.
 *
 * Runs the real varlock proxy runtime (startLocalProxyRuntime) against a local
 * TLS upstream and records what happens today when:
 *   A. a WebSocket upgrade is sent to a host WITH a @proxy rule (MITM path)
 *   B. the same upgrade is sent to a host WITHOUT a rule (raw CONNECT tunnel)
 *   C. an h2-only client (what gRPC needs) handshakes with a matched host
 *   D. an h2-only client handshakes with an unmatched host
 *
 * Run under Bun:   bun run research/proxy-protocols/probe.ts
 * Run under Node:  bun build research/proxy-protocols/probe.ts --target=node --outfile=/tmp/probe.mjs && node /tmp/probe.mjs
 *
 * "Matched" vs "unmatched" is done with two names for the same loopback
 * upstream: rules match on host only, so 127.0.0.1 is matched and `localhost`
 * is not.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

import { createEphemeralCa, createHostCert } from '../../packages/varlock/src/proxy/cert-authority';
import { startLocalProxyRuntime } from '../../packages/varlock/src/proxy/runtime-proxy';

const PLACEHOLDER = 'vlk-placeholder-token-abc12345';
const REAL = 'real-secret-value-xyz';
const runtime = typeof (globalThis as any).Bun !== 'undefined' ? `bun ${(globalThis as any).Bun.version}` : `node ${process.version}`;

type Seen = { url?: string; headers?: http.IncomingHttpHeaders; via: string };

async function main() {
  const upstreamCa = await createEphemeralCa();
  // One leaf valid for both names, so identity checks pass for either.
  const leafIp = await createHostCert(upstreamCa, '127.0.0.1');
  https.globalAgent.options.ca = [...tls.rootCertificates, upstreamCa.certPem];

  const seen: Array<Seen> = [];

  // Upstream: HTTP/1.1 + h2 on one TLS port (allowHTTP1), completes WS upgrades.
  const upstream = http2.createSecureServer({
    key: leafIp.keyPem,
    cert: leafIp.certPem,
    allowHTTP1: true,
  });
  upstream.on('request', (req: any, res: any) => {
    seen.push({ url: req.url, headers: req.headers, via: `upstream request (http ${req.httpVersion})` });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`ok over ${req.httpVersion}`);
  });
  upstream.on('upgrade', (req: http.IncomingMessage, socket: net.Socket) => {
    seen.push({ url: req.url, headers: req.headers, via: 'upstream upgrade' });
    const key = String(req.headers['sec-websocket-key'] ?? '');
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // send one unmasked text frame "hello" then idle
    socket.write(Buffer.from([0x81, 0x05, ...Buffer.from('hello')]));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  const upstreamPort = (upstream.address() as net.AddressInfo).port;

  const proxy = await startLocalProxyRuntime({
    managedItems: [{ key: 'TOKEN', placeholder: PLACEHOLDER, realValue: REAL }],
    rules: [{ domain: ['127.0.0.1'], itemKeys: ['TOKEN'] }],
    egressMode: 'permissive',
    onActivity: (a) => seen.push({ via: `audit ${a.decision} ${a.method} ${a.host}${a.path} injected=${a.injectedKeys?.join(',') ?? '-'}` }),
  });
  const proxyPort = Number(new URL(proxy.env.HTTPS_PROXY!).port);
  const proxyCaPem = await (await import('node:fs/promises')).readFile(proxy.env.NODE_EXTRA_CA_CERTS!, 'utf8');

  const connect = (host: string) => new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1');
    s.once('error', reject);
    s.once('connect', () => {
      s.write(`CONNECT ${host}:${upstreamPort} HTTP/1.1\r\nHost: ${host}:${upstreamPort}\r\n\r\n`);
      s.once('data', (c) => {
        if (/^HTTP\/1\.\d 200/.test(c.toString())) resolve(s);
        else reject(new Error(`CONNECT: ${c.toString().split('\r\n')[0]}`));
      });
    });
  });

  // Matched host gets the proxy's leaf; unmatched gets the upstream's own leaf.
  const tlsOver = (raw: net.Socket, host: string, alpn: Array<string>) => new Promise<tls.TLSSocket>((resolve, reject) => {
    const t = tls.connect({
      socket: raw,
      servername: net.isIP(host) ? undefined : host,
      ca: [proxyCaPem, upstreamCa.certPem],
      ALPNProtocols: alpn,
      checkServerIdentity: () => undefined, // probe: identity is not under test here
    });
    t.once('error', reject);
    t.once('secureConnect', () => resolve(t));
  });

  const readFor = (t: tls.TLSSocket, ms: number) => new Promise<string>((resolve) => {
    let buf = Buffer.alloc(0);
    const done = () => resolve(buf.toString('latin1'));
    t.on('data', (c: Buffer) => {
      buf = Buffer.concat([buf, c]);
    });
    t.on('close', done);
    t.on('error', (e) => resolve(`${buf.toString('latin1')}[socket error: ${e.message}]`));
    setTimeout(done, ms);
  });

  const wsCase = async (label: string, host: string) => {
    seen.length = 0;
    let out: string;
    try {
      const t = await tlsOver(await connect(host), host, ['http/1.1']);
      t.write(`GET /socket?token=${PLACEHOLDER} HTTP/1.1\r\nHost: ${host}:${upstreamPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer ${PLACEHOLDER}\r\n\r\n`);
      out = await readFor(t, 1500);
      t.destroy();
    } catch (e) {
      out = `[error: ${(e as Error).message}]`;
    }
    console.log(`\n=== ${label} ===`);
    console.log('client received:', JSON.stringify(out.slice(0, 400)));
    for (const s of seen) {
      console.log(' -', s.via, s.url ?? '', s.headers ? JSON.stringify({
        connection: s.headers.connection, upgrade: s.headers.upgrade, authorization: s.headers.authorization,
      }) : '');
    }
  };

  const h2Case = async (label: string, host: string) => {
    seen.length = 0;
    let out: string;
    try {
      const raw = await connect(host);
      const t = await tlsOver(raw, host, ['h2']);
      out = `TLS ok, negotiated ALPN=${JSON.stringify(t.alpnProtocol)}`;
      if (t.alpnProtocol === 'h2') {
        const session = http2.connect(`https://${host}:${upstreamPort}`, { createConnection: () => t });
        out += await new Promise<string>((resolve) => {
          const req = session.request({ ':path': '/grpc.Svc/Method', authorization: `Bearer ${PLACEHOLDER}` });
          let body = '';
          req.on('response', (h) => {
            body += ` status=${h[':status']}`;
          });
          req.on('data', (c) => {
            body += ` body=${c}`;
          });
          req.on('end', () => resolve(body));
          req.on('error', (e) => resolve(` h2 error: ${e.message}`));
          req.end();
          setTimeout(() => resolve(`${body} (timeout)`), 1500);
        });
        session.destroy();
      } else {
        // What an h2 client does next when the server picked no protocol: send
        // the connection preface anyway (prior knowledge). See what comes back.
        t.write('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n');
        out += ` | after h2 preface: ${JSON.stringify((await readFor(t, 1000)).slice(0, 200))}`;
        t.destroy();
      }
    } catch (e) {
      out = `[error: ${(e as Error).message}]`;
    }
    console.log(`\n=== ${label} ===`);
    console.log('client:', out);
    for (const s of seen) console.log(' -', s.via, s.url ?? '', s.headers ? JSON.stringify({ authorization: s.headers.authorization }) : '');
  };

  console.log(`runtime: ${runtime}`);
  await wsCase('A. WebSocket upgrade, matched host (127.0.0.1)', '127.0.0.1');
  await wsCase('B. WebSocket upgrade, unmatched host (localhost)', 'localhost');
  await h2Case('C. h2-only client, matched host (127.0.0.1)', '127.0.0.1');
  await h2Case('D. h2-only client, unmatched host (localhost)', 'localhost');

  await proxy.stop();
  upstream.close();
  setTimeout(() => process.exit(0), 100);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});