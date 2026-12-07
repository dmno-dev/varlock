/* eslint-disable -- throwaway research prototype, not shipped code */
/**
 * Throwaway probe: can the MITM's https.Server take over an upgrade socket?
 *
 * tunnel.ts notes that Bun's node:http "silently drops manual writes on upgrade
 * sockets". WebSocket handshake-only injection needs exactly that: answer (or
 * relay) the 101 on the client socket, then splice raw bytes. This checks it on
 * an https.Server (the MITM uses https, the tunnel uses plain http).
 *
 *   bun run research/proxy-protocols/upgrade-socket-probe.ts
 *   bun build research/proxy-protocols/upgrade-socket-probe.ts --target=node --outfile=/tmp/varlock-probe/up.mjs && node /tmp/varlock-probe/up.mjs
 */
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

import { createEphemeralCa, createHostCert } from '../../packages/varlock/src/proxy/cert-authority';

const runtime = typeof (globalThis as any).Bun !== 'undefined' ? `bun ${(globalThis as any).Bun.version}` : `node ${process.version}`;

async function main() {
  const ca = await createEphemeralCa();
  const leaf = await createHostCert(ca, '127.0.0.1');
  const server = https.createServer({ key: leaf.keyPem, cert: leaf.certPem, ALPNProtocols: ['http/1.1'] }, (_req, res) => {
    res.end('request handler, not upgrade');
  });
  let upgradeFired = false;
  server.on('upgrade', (_req, socket: net.Socket, head: Buffer) => {
    upgradeFired = true;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    // after the 101, echo raw bytes back (stand-in for splicing to an upstream)
    if (head.length) socket.write(head);
    socket.on('data', (d) => socket.write(Buffer.concat([Buffer.from('echo:'), d])));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;

  const out = await new Promise<string>((resolve) => {
    let buf = '';
    const t = tls.connect({
      host: '127.0.0.1', port, ca: [ca.certPem], ALPNProtocols: ['http/1.1'],
    }, () => {
      t.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      setTimeout(() => t.write('ping-after-101'), 200);
    });
    t.on('data', (d) => {
      buf += d.toString();
    });
    t.on('error', (e) => resolve(`${buf}[error ${e.message}]`));
    setTimeout(() => {
      t.destroy();
      resolve(buf);
    }, 1000);
  });
  console.log(runtime, '| upgrade event fired:', upgradeFired, '| client saw:', JSON.stringify(out));
  server.close();
  setTimeout(() => process.exit(0), 50);
}

main();