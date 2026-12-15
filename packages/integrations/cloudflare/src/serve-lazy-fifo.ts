import { execSync, spawn } from 'node:child_process';

/**
 * Serves content through a FIFO (named pipe), computing it only once a reader has opened
 * the pipe. Unix only.
 *
 * `cf deploy` builds first and reads `--secrets-file` afterwards, so deferring the content
 * to read time lets it reflect the finished Build Output. Secrets stay in memory: the file
 * on disk is a pipe, never a regular file holding values.
 *
 * Each read gets exactly one copy followed by EOF (one writer per reader, so copies never
 * concatenate), and a fresh writer is armed afterwards in case the file is read again.
 * The blocking `open()` lives in a child process, so the parent's event loop stays free to
 * compute the content and to clean up.
 *
 * `getContent` must not throw: handle failures there (and stop the reader) instead. Returning
 * undefined writes nothing, so the reader stays blocked on the pipe and never sees a short
 * or empty file it could mistake for real content. Stop the reader before returning it.
 */
export async function serveLazyFifo(filePath: string, getContent: () => string | undefined) {
  execSync(`mkfifo -m 0600 "${filePath}"`);

  let stopped = false;
  let current: ReturnType<typeof spawn> | undefined;

  function arm(): Promise<void> {
    // fd 3 is a control pipe: 'ready' once running, 'opened' when a reader has the FIFO open.
    // Content arrives on stdin only after 'opened', so it is never computed early and never
    // appears in argv.
    const child = spawn(process.execPath, [
      '-e', `
      const fs = require('fs');
      const ctrl = fs.createWriteStream(null, { fd: 3 });
      ctrl.write('ready\\n', () => {
        let fd;
        try {
          fd = fs.openSync(${JSON.stringify(filePath)}, 'w');
        } catch (e) {
          ctrl.write('err:' + (e && e.message) + '\\n');
          process.exit(1);
        }
        ctrl.write('opened\\n');
        const chunks = [];
        process.stdin.on('data', (d) => chunks.push(d));
        process.stdin.on('end', () => {
          try {
            fs.writeSync(fd, Buffer.concat(chunks));
            fs.closeSync(fd);
            process.exit(0);
          } catch (e) {
            process.stderr.write('[varlock-cf] secrets pipe write failed: ' + (e && e.message) + '\\n');
            process.exit(1);
          }
        });
      });
    `,
    ], { stdio: ['pipe', 'ignore', 'inherit', 'pipe'] });
    current = child;

    const control = (child.stdio as Array<any>)[3] as NodeJS.ReadableStream;
    return new Promise<void>((resolve, reject) => {
      let buf = '';
      let ready = false;
      let opened = false;
      control.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        if (!ready && buf.includes('ready\n')) {
          ready = true;
          resolve();
        }
        if (!opened && buf.includes('opened\n')) {
          opened = true;
          const content = getContent();
          if (content !== undefined) child.stdin!.end(content);
        }
        if (buf.includes('err:')) reject(new Error(`secrets pipe failed: ${buf.trim()}`));
      });
      child.once('exit', (code, signal) => {
        if (!ready) reject(new Error(`secrets pipe exited early (code=${code}, signal=${signal})`));
        if (current === child) current = undefined;
        // re-arm for another read
        if (!stopped && code === 0) arm().catch(() => { /* surfaced via stderr */ });
      });
    });
  }

  await arm();

  return {
    stop() {
      stopped = true;
      current?.kill();
    },
  };
}
