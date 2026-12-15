import {
  describe, expect, test, afterEach,
} from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serveLazyFifo } from '../src/serve-lazy-fifo';

const isWindows = process.platform === 'win32';

/** Read the file from a separate process, the way `cf` does (a sync read until EOF). */
function readInChild(filePath: string) {
  return new Promise<string>((resolve, reject) => {
    // async spawn: a sync read here would block the event loop that has to supply the content
    const child = spawn(process.execPath, ['-e', `process.stdout.write(require('fs').readFileSync(${JSON.stringify(filePath)}, 'utf8'))`]);
    let out = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`reader exited ${code}`))));
  });
}

describe.skipIf(isWindows)('serveLazyFifo', () => {
  let dir: string;
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    rmSync(dir, { recursive: true, force: true });
  });

  test('computes content when read, once per read', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'varlock-lazy-fifo-'));
    const filePath = path.join(dir, 'secrets');
    let calls = 0;
    const handle = await serveLazyFifo(filePath, () => `{"n":${++calls}}`);
    stop = handle.stop;
    // nothing is computed until a reader opens the pipe
    expect(calls).toBe(0);
    expect(await readInChild(filePath)).toBe('{"n":1}');
    expect(await readInChild(filePath)).toBe('{"n":2}');
    expect(spawnSync('test', ['-p', filePath]).status).toBe(0); // still a pipe, not a file
  });
  test('writes nothing when the content is withheld, so the reader never sees a file', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'varlock-lazy-fifo-'));
    const filePath = path.join(dir, 'secrets');
    let asked = false;
    const handle = await serveLazyFifo(filePath, () => {
      asked = true;
      return undefined;
    });
    stop = handle.stop;
    const reader = spawn(process.execPath, ['-e', `require('fs').readFileSync(${JSON.stringify(filePath)}); process.exit(0)`]);
    let exited = false;
    reader.on('exit', () => {
      exited = true;
    });
    await new Promise((r) => {
      setTimeout(r, 500);
    });
    expect(asked).toBe(true);
    // still blocked on the pipe: an empty read would have exited 0 by now
    expect(exited).toBe(false);
    reader.kill();
  });
});
