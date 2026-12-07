/* eslint-disable -- throwaway research prototype, not shipped code */
/**
 * Throwaway probe: does node:http2 (server AND client) carry gRPC-style
 * trailers and a streaming request body in this runtime? An h2-terminating MITM
 * needs both. Run: bun run research/proxy-protocols/h2-trailers-probe.ts
 */
import http2 from 'node:http2';
import net from 'node:net';

import { createEphemeralCa, createHostCert } from '../../packages/varlock/src/proxy/cert-authority';

const runtime = typeof (globalThis as any).Bun !== 'undefined' ? `bun ${(globalThis as any).Bun.version}` : `node ${process.version}`;

async function main() {
  const ca = await createEphemeralCa();
  const leaf = await createHostCert(ca, '127.0.0.1');
  const server = http2.createSecureServer({ key: leaf.keyPem, cert: leaf.certPem });
  server.on('stream', (stream, headers) => {
    const chunks: Array<string> = [];
    stream.on('data', (c) => chunks.push(`${c}`));
    stream.on('end', () => {
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0', 'grpc-message': 'ok' }));
      stream.end(`got ${chunks.length} chunks: ${chunks.join('|')} auth=${headers.authorization}`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const session = http2.connect(`https://127.0.0.1:${port}`, { ca: [ca.certPem] });
  const req = session.request({
    ':method': 'POST', ':path': '/pkg.Svc/Stream', authorization: 'Bearer x', 'content-type': 'application/grpc',
  });
  let body = '';
  let trailers: unknown;
  req.on('data', (c) => { body += c; });
  req.on('trailers', (t) => { trailers = t; });
  // client-streaming: three writes spaced out
  req.write('m1');
  setTimeout(() => req.write('m2'), 50);
  setTimeout(() => req.end('m3'), 100);
  req.on('end', () => {
    console.log(runtime, '| body:', body, '| trailers:', JSON.stringify(trailers));
    session.close();
    server.close();
    setTimeout(() => process.exit(0), 50);
  });
  setTimeout(() => { console.log(runtime, 'TIMEOUT body:', body); process.exit(1); }, 3000);
}
main();