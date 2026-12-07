/* eslint-disable -- throwaway research prototype, not shipped code */
import http from 'node:http'; import net from 'node:net';
const s = http.createServer((_q, r) => r.end('req'));
let fired = false;
s.on('upgrade', (_q, sock: net.Socket) => { fired = true; sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'); sock.on('data', (d) => sock.write(`echo:${d}`)); });
s.listen(0, '127.0.0.1', () => {
  const port = (s.address() as net.AddressInfo).port; let buf = '';
  const c = net.connect(port, '127.0.0.1', () => { c.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'); setTimeout(() => c.write('ping'), 200); });
  c.on('data', (d) => buf += d);
  setTimeout(() => { console.log('plain http.Server | fired:', fired, '| client saw:', JSON.stringify(buf)); process.exit(0); }, 800);
});