/* eslint-disable no-console */

import { spawn } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

import { VarlockExecError } from 'varlock/exec-sync-varlock';
import { buildDeployEnvBlob, loadSerializedGraph, writeExecErrorOutput } from './cli-env';
import {
  buildSecretsFileContent, commandArgs, deleteSecretsCommand, flagValue, hasHelpFlag, isUploadCommand,
  parseSecretsList, readBuildOutputWorkerEnv, resolveSecretsTarget, secretVarConflicts, staleSecrets,
} from './cf-command';
import { serveLazyFifo } from './serve-lazy-fifo';

/**
 * `varlock-cf`: a wrapper around Cloudflare's `cf` CLI that uploads varlock's resolved env
 * as secrets on deploy. Everything else is passed through unchanged.
 *
 * `cf` has no `--var` (vars only come from `cloudflare.config.ts` at build time), so the
 * only deploy-time channel is `--secrets-file`. Sensitive values and the `__VARLOCK_ENV`
 * blob go there. Non-sensitive values are never uploaded as secrets: they deploy as the plain
 * vars the Build Output carries (which `varlockCloudflareVitePlugin` and `varlockEnv` arrange).
 *
 * It also reads the Worker's existing secrets, only to report on them: names that clash with
 * plain vars in the build, and secrets left over from earlier deploys. It never deletes any.
 */

const LOG_PREFIX = 'varlock-cf';
const isWindows = process.platform === 'win32';
const debugEnabled = !!process.env.VARLOCK_DEBUG;
function debug(...args: Array<any>) {
  if (debugEnabled) console.log(`[${LOG_PREFIX}]`, ...args);
}

/** Runs cf quietly and captures stdout, or undefined if it failed. */
function captureCf(args: Array<string>): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn('cf', args, { stdio: ['ignore', 'pipe', 'ignore'], shell: isWindows });
    let out = '';
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.on('error', () => resolve(undefined));
    child.on('exit', (code) => resolve(code === 0 ? out : undefined));
  });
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

type SecretsTarget = NonNullable<ReturnType<typeof resolveSecretsTarget>>;

/** Names of the Worker's secrets, or undefined if they can't be read (no Worker yet, no auth). */
async function listRemoteSecrets(target: SecretsTarget) {
  const output = await captureCf(['workers', 'secrets', 'list', ...target.cfArgs]);
  const names = output === undefined ? undefined : parseSecretsList(output);
  debug('remote secrets for', target.name, names ?? '(could not list)');
  return names;
}

function warnSecretVarConflicts(conflicts: Array<string>, target: SecretsTarget) {
  console.warn(
    `[${LOG_PREFIX}] warning: ${conflicts.join(', ')} ${conflicts.length === 1 ? 'is a secret' : 'are secrets'} `
    + `on ${target.name}, but not sensitive in your schema (${conflicts.length === 1 ? 'was it' : 'were they'} @sensitive before?)`,
  );
  console.warn(
    `[${LOG_PREFIX}]   cf replaces a secret with the plain var of the same name in your build, but asks first,\n`
    + `[${LOG_PREFIX}]   and outside a terminal it aborts: deploy needs --force once, and workers versions create\n`
    + `[${LOG_PREFIX}]   fails until a deploy has replaced them. Once replaced, later deploys are unaffected.`,
  );
}

function reportStaleSecrets(stale: Array<string>, target: SecretsTarget) {
  console.log(
    `[${LOG_PREFIX}] ${stale.length} secret(s) on ${target.name} aren't in your schema or declared in `
    + `cloudflare.config.ts: ${stale.join(', ')}`,
  );
  console.log(`[${LOG_PREFIX}] cf keeps existing secrets on every deploy. To delete them:`);
  console.log(`  ${deleteSecretsCommand(stale, target.cfArgs)}`);
}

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

  // Read-only look at the Worker's secrets. Previews are skipped: they don't share the
  // Worker's secrets the same way. Before the deploy we can only name the Worker if it's given
  // or an earlier build recorded it; otherwise the list is read after the deploy instead.
  const reportsOnSecrets = commandArgs(args)[0] !== 'previews';
  let secretsTarget = reportsOnSecrets ? resolveSecretsTarget(args, process.cwd()) : undefined;
  let remoteSecrets = secretsTarget ? await listRemoteSecrets(secretsTarget) : undefined;
  const secretsTargetNameBefore = secretsTarget?.name;
  if (secretsTarget && remoteSecrets) {
    const conflicts = secretVarConflicts(remoteSecrets, loaded);
    if (conflicts.length) warnSecretVarConflicts(conflicts, secretsTarget);
  }

  // On Unix the content is computed when cf reads the file, which is after its build step,
  // so it is checked against the Build Output this deploy produced. Windows has no FIFOs, so
  // the file is written up front: only a `--prebuilt` Build Output can be checked then.
  const isPrebuilt = args.includes('--prebuilt');
  let summaryLogged = false;
  let uploadedKeys: Array<string> | undefined;
  let cfChild: ReturnType<typeof spawn> | undefined;
  const abort = () => {
    cfChild?.kill();
    process.exitCode = 1;
    return undefined;
  };
  const getContent = (buildEnv: ReturnType<typeof readBuildOutputWorkerEnv>) => {
    let result: ReturnType<typeof buildSecretsFileContent>;
    try {
      result = buildSecretsFileContent(loaded, envBlob, buildEnv);
    } catch (err) {
      // never let cf continue without the secrets
      console.error(`[${LOG_PREFIX}] failed to prepare secrets, aborting deploy:`, err);
      return abort();
    }
    if (result.mismatches.length) {
      // a non-sensitive value is never uploaded as a secret, so a Build Output that can't carry
      // it as a plain var would deploy a different value than varlock resolved
      const stale = result.mismatches.filter((m) => m.reason === 'stale').map((m) => m.key);
      const declaredSecret = result.mismatches.filter((m) => m.reason === 'declared-secret').map((m) => m.key);
      console.error(`[${LOG_PREFIX}] aborting deploy: the Build Output doesn't match your resolved env`);
      if (stale.length) {
        console.error(`  - built with different values: ${stale.join(', ')}`);
        console.error(`    Either the build is out of date${isPrebuilt ? ' (--prebuilt deploys it as is)' : ''}, so rebuild and deploy again,`);
        console.error('    or cloudflare.config.ts sets them itself, so remove them there and let varlockEnv() provide them.');
      }
      if (declaredSecret.length) {
        console.error(`  - declared as secrets in cloudflare.config.ts, but not sensitive in your schema: ${declaredSecret.join(', ')}`);
        console.error('    Mark them @sensitive, or declare them as plain vars (varlockEnv() does this for you).');
      }
      return abort();
    }
    uploadedKeys = result.uploadedKeys;
    if (!summaryLogged) {
      summaryLogged = true;
      const secretCount = result.sensitiveCount;
      const secretsLabel = `${secretCount} secret${secretCount !== 1 ? 's' : ''}`;
      if (buildEnv) {
        const varCount = result.varsInBuild.length;
        console.log(`\x1b[36m✨ Deploying with varlock: ${varCount} var${varCount !== 1 ? 's' : ''}, ${secretsLabel} 🧙🔒\x1b[0m`);
      } else {
        console.log(`\x1b[36m✨ Deploying with varlock: ${secretsLabel}, plain vars from the build 🧙🔒\x1b[0m`);
        if (!isWindows || isPrebuilt) {
          console.log(`[${LOG_PREFIX}] could not read the Build Output, so non-sensitive values were not checked against it`);
        }
      }
      if (result.notInBuild.length) {
        console.log(
          `[${LOG_PREFIX}] ${result.notInBuild.length} non-sensitive value(s) are not in the build, so the native \`env\` `
          + `won't have them (\`ENV\` still does): ${result.notInBuild.join(', ')}`,
        );
        console.log(`[${LOG_PREFIX}] use varlockCloudflareVitePlugin() or varlockEnv() so the build adds them as plain vars`);
      }
    }
    return result.content;
  };

  const filePath = join(tmpdir(), `varlock-cf-secrets-${randomBytes(8).toString('hex')}`);
  let stop: () => void = () => { /* nothing to stop for a plain file */ };
  if (isWindows) {
    // no FIFOs: write a temp file now (cleaned up on exit). Without --prebuilt there is no
    // Build Output to check yet; the file holds only sensitive values either way.
    const content = getContent(isPrebuilt ? readBuildOutputWorkerEnv(process.cwd(), workerName) : undefined);
    if (content === undefined) return;
    writeFileSync(filePath, content, { mode: 0o600 });
  } else {
    const handle = await serveLazyFifo(filePath, () => getContent(readBuildOutputWorkerEnv(process.cwd(), workerName)));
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

  if (reportsOnSecrets && !process.exitCode && uploadedKeys) {
    // the deploy may have created the Worker or written its name to the Build Output
    secretsTarget = resolveSecretsTarget(args, process.cwd());
    if (secretsTarget && (!remoteSecrets || secretsTarget.name !== secretsTargetNameBefore)) {
      remoteSecrets = await listRemoteSecrets(secretsTarget);
    }
    const stale = secretsTarget && remoteSecrets
      ? staleSecrets(remoteSecrets, uploadedKeys, readBuildOutputWorkerEnv(process.cwd(), workerName))
      : [];
    if (secretsTarget && stale.length) reportStaleSecrets(stale, secretsTarget);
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
