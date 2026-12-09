/* eslint-disable no-console */

import { spawn } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

import { VarlockExecError } from 'varlock/exec-sync-varlock';
import { buildDeployEnvBlob, loadSerializedGraph, writeExecErrorOutput } from './cli-env';
import {
  buildSecretsFileContent, flagValue, hasHelpFlag, isUploadCommand, readBuildOutputWorkerEnv,
} from './cf-command';
import { serveLazyFifo } from './serve-lazy-fifo';

/**
 * `varlock-cf`: a wrapper around Cloudflare's `cf` CLI that uploads varlock's resolved env
 * as secrets on deploy. Everything else is passed through unchanged.
 *
 * `cf` has no `--var` (vars only come from `cloudflare.config.ts` at build time), so the
 * only deploy-time channel is `--secrets-file`. Sensitive values and the `__VARLOCK_ENV`
 * blob always go there. Non-sensitive values go there too, unless the Build Output already
 * carries the same value as a plain var (which `varlockCloudflareVitePlugin` arranges), so
 * those stay visible as vars rather than becoming hidden secrets.
 */

const LOG_PREFIX = 'varlock-cf';
const isWindows = process.platform === 'win32';
const debugEnabled = !!process.env.VARLOCK_DEBUG;
function debug(...args: Array<any>) {
  if (debugEnabled) console.log(`[${LOG_PREFIX}]`, ...args);
}

function spawnCf(args: Array<string>, onSpawn?: (child: ReturnType<typeof spawn>) => void): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('cf', args, { stdio: 'inherit', shell: isWindows });
    onSpawn?.(child);
    child.on('error', (err) => {
      if ((err as any).code === 'ENOENT') {
        console.error('Error: cf not found. Install it with your package manager, e.g.: npm install -D cf');
      } else {
        console.error(`[${LOG_PREFIX}] failed to run cf:`, err);
      }
      resolve(1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

// --- command handlers ---

async function handleUpload(args: Array<string>) {
  if (flagValue(args, '--secrets-file') !== undefined || args.includes('--secrets-file')) {
    console.error(`Error: --secrets-file is managed automatically by ${LOG_PREFIX}.`);
    console.error('Remove --secrets-file from your command and let varlock handle it.');
    process.exitCode = 1;
    return;
  }

  let loaded: ReturnType<typeof loadSerializedGraph>;
  try {
    loaded = loadSerializedGraph();
  } catch (err) {
    if (err instanceof VarlockExecError) writeExecErrorOutput(err);
    console.error(`\n[${LOG_PREFIX}] Failed to resolve environment variables\n`);
    process.exitCode = 1;
    return;
  }
  const envBlob = buildDeployEnvBlob(loaded, LOG_PREFIX);
  const workerName = flagValue(args, '--worker');

  // Computed when cf reads the file, which is after its build step, so the Build Output
  // reflects this deploy rather than an earlier build.
  let summaryLogged = false;
  let cfChild: ReturnType<typeof spawn> | undefined;
  const getContent = () => {
    let result: ReturnType<typeof buildSecretsFileContent>;
    try {
      result = buildSecretsFileContent(loaded, envBlob, readBuildOutputWorkerEnv(process.cwd(), workerName));
    } catch (err) {
      // never let cf continue without the secrets: stop it, and hand it an empty file
      console.error(`[${LOG_PREFIX}] failed to prepare secrets, aborting deploy:`, err);
      cfChild?.kill();
      process.exitCode = 1;
      return '';
    }
    if (!summaryLogged) {
      summaryLogged = true;
      const varCount = result.varsInBuild.length;
      const secretCount = result.sensitiveCount + result.nonSensitiveAsSecrets.length;
      console.log(`\x1b[36m✨ Deploying with varlock: ${varCount} var${varCount !== 1 ? 's' : ''}, ${secretCount} secret${secretCount !== 1 ? 's' : ''} 🧙🔒\x1b[0m`);
      if (result.nonSensitiveAsSecrets.length) {
        console.log(
          `[${LOG_PREFIX}] ${result.nonSensitiveAsSecrets.length} non-sensitive value(s) uploaded as secrets `
          + 'because the build did not include them as vars (cf deploy has no --var): '
          + `${result.nonSensitiveAsSecrets.join(', ')}`,
        );
        console.log(`[${LOG_PREFIX}] use varlockCloudflareVitePlugin() so the build adds them as plain vars`);
      }
    }
    return result.content;
  };

  const filePath = join(tmpdir(), `varlock-cf-secrets-${randomBytes(8).toString('hex')}`);
  let stop: () => void = () => { /* nothing to stop for a plain file */ };
  if (isWindows) {
    // no FIFOs: write a temp file now (cleaned up on exit). Without a build to compare
    // against yet, non-sensitive values are uploaded as secrets.
    writeFileSync(filePath, getContent(), { mode: 0o600 });
  } else {
    const handle = await serveLazyFifo(filePath, getContent);
    stop = handle.stop;
  }
  const cleanup = () => {
    stop();
    try {
      unlinkSync(filePath);
    } catch {
      // already gone
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      cleanup();
      process.exit(1);
    });
  }

  try {
    const doubleDashIndex = args.indexOf('--');
    const injected = ['--secrets-file', filePath];
    const cfArgs = doubleDashIndex === -1
      ? [...args, ...injected]
      : [...args.slice(0, doubleDashIndex), ...injected, ...args.slice(doubleDashIndex)];
    debug('spawning cf', cfArgs.join(' '));
    const exitCode = await spawnCf(cfArgs, (child) => {
      cfChild = child;
    });
    process.exitCode ||= exitCode;
  } finally {
    cleanup();
  }
}

// --- main ---

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log('varlock-cf: a drop-in replacement for the `cf` CLI that uploads resolved env on deploy');
    console.log('Usage: varlock-cf <cf-command> [options]');
    console.log('');
    console.log('Enhanced commands:');
    console.log('  deploy                  - uploads env as Cloudflare secrets (plain vars come from the build)');
    console.log('  workers versions create - same, for a new version without deploying it');
    console.log('  previews deploy         - same, for a Preview deployment');
    console.log('');
    console.log('All other commands (dev, build, ...) are passed through to cf unchanged.');
    console.log('Local dev and builds get env from varlockCloudflareVitePlugin() in your vite config.');
    return;
  }

  if (isUploadCommand(args) && !hasHelpFlag(args)) {
    await handleUpload(args);
  } else {
    process.exitCode = await spawnCf(args);
  }
}

main().catch((err) => {
  console.error(`${LOG_PREFIX}: unexpected error:`, err);
  process.exitCode = 1;
});
