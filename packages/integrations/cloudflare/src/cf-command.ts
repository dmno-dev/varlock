import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  CF_SECRET_MAX_BYTES, CHUNKED_ENV_PREFIX, chunkString, stringifyEnvValue, type loadSerializedGraph,
} from './cli-env';

/**
 * Helpers for `varlock-cf`: reading a `cf` invocation's argv, the Build Output it deploys,
 * and building the `--secrets-file` content.
 */

// --- command detection ---

/** First bare word and onwards. cf's global flags (`--mode`, `--profile`) can come first. */
export function commandArgs(args: Array<string>) {
  const doubleDashIndex = args.indexOf('--');
  const parsed = doubleDashIndex === -1 ? args : args.slice(0, doubleDashIndex);
  const words: Array<string> = [];
  for (let i = 0; i < parsed.length; i++) {
    const arg = parsed[i];
    if (arg.startsWith('-')) {
      // `--mode production` / `-m production`: skip the value of global flags that take one
      if (['--mode', '-m', '--profile', '--persist-to'].includes(arg)) i++;
      continue;
    }
    words.push(arg);
  }
  return words;
}

/** Commands that upload a Worker version and accept `--secrets-file`. */
export function isUploadCommand(args: Array<string>) {
  const [a, b, c] = commandArgs(args);
  if (a === 'deploy') return true;
  if (a === 'workers' && b === 'versions' && c === 'create') return true;
  if (a === 'previews' && b === 'deploy') return true;
  return false;
}

export function flagValue(args: Array<string>, flag: string) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') break;
    if (args[i] === flag) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

export function hasHelpFlag(args: Array<string>) {
  const doubleDashIndex = args.indexOf('--');
  const parsed = doubleDashIndex === -1 ? args : args.slice(0, doubleDashIndex);
  return parsed.includes('--help') || parsed.includes('-h');
}

// --- build output ---

type BuildOutputBinding = { type: string, value?: unknown };

/**
 * The `env` of the Worker being deployed, as recorded in the Build Output, or undefined if
 * there is none. Only used to avoid re-uploading plain vars the build already carries.
 */
export function readBuildOutputWorkerEnv(projectDir: string, workerName?: string) {
  const workersDir = join(projectDir, '.cloudflare', 'output', 'v1', 'workers');
  if (!existsSync(workersDir)) return undefined;
  const candidates = workerName
    ? readdirSync(workersDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : ['default'];
  for (const dir of candidates) {
    const configPath = join(workersDir, dir, 'worker.config.json');
    if (!existsSync(configPath)) continue;
    try {
      const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
        name?: string, env?: Record<string, BuildOutputBinding>,
      };
      if (workerName && config.name !== workerName && dir !== workerName) continue;
      return config.env ?? {};
    } catch (err) {
      // unreadable output: treat as no build output, so every value is uploaded as a secret
      // eslint-disable-next-line no-console
      if (process.env.VARLOCK_DEBUG) console.log('[varlock-cf] could not read', configPath, err);
    }
  }
  return undefined;
}

/** Whether the Build Output already binds `key` to exactly this plain-text value. */
function buildOutputHasVar(buildEnv: Record<string, BuildOutputBinding> | undefined, key: string, value: string) {
  const binding = buildEnv?.[key];
  if (!binding) return false;
  if (binding.type === 'text') return binding.value === value;
  if (binding.type === 'json') return JSON.stringify(binding.value) === value;
  return false;
}

// --- secrets file ---

/**
 * Why a non-sensitive item can't be deployed from this Build Output. Non-sensitive values are
 * never uploaded as secrets, so these stop the deploy instead.
 */
export type BuildOutputMismatch = { key: string, reason: 'stale' | 'declared-secret' };

/**
 * The `--secrets-file` content: sensitive values and the `__VARLOCK_ENV` blob. Non-sensitive
 * values are never included; they deploy as the plain vars the Build Output carries.
 *
 * `buildEnv` is the env of the Build Output being deployed, or undefined when it can't be
 * inspected yet (Windows without `--prebuilt`, where the file is written before the build).
 * When it is known, non-sensitive items are checked against it: a different value means the
 * build is stale, and a secret declaration contradicts the schema. Both are returned in
 * `mismatches` for the caller to stop the deploy. Items the build doesn't mention at all are
 * returned in `notInBuild`: the native `env` won't have them, but `ENV` still does.
 */
export function buildSecretsFileContent(
  loaded: ReturnType<typeof loadSerializedGraph>,
  envBlob: { blob: string, encryptionKey?: string },
  buildEnv: Record<string, BuildOutputBinding> | undefined,
) {
  const secrets: Record<string, string> = {};
  const varsInBuild: Array<string> = [];
  const notInBuild: Array<string> = [];
  const mismatches: Array<BuildOutputMismatch> = [];
  let sensitiveCount = 0;

  for (const key in loaded.graph.config) {
    const item = loaded.graph.config[key];
    if (item.value === undefined) continue;
    const strValue = stringifyEnvValue(item.value);
    if (item.isSensitive) {
      secrets[key] = strValue;
      sensitiveCount++;
      continue;
    }
    if (!buildEnv) continue;
    const binding = buildEnv[key];
    if (!binding) notInBuild.push(key);
    else if (binding.type === 'secret') mismatches.push({ key, reason: 'declared-secret' });
    else if (buildOutputHasVar(buildEnv, key, strValue)) varsInBuild.push(key);
    else mismatches.push({ key, reason: 'stale' });
  }

  if (envBlob.encryptionKey) secrets._VARLOCK_ENV_KEY = envBlob.encryptionKey;
  if (Buffer.byteLength(envBlob.blob) <= CF_SECRET_MAX_BYTES) {
    secrets.__VARLOCK_ENV = envBlob.blob;
  } else {
    const chunks = chunkString(envBlob.blob, CF_SECRET_MAX_BYTES);
    secrets.__VARLOCK_ENV = `${CHUNKED_ENV_PREFIX}${chunks.length}`;
    chunks.forEach((chunk, i) => {
      secrets[`__VARLOCK_ENV_${i}`] = chunk;
    });
  }

  return {
    content: JSON.stringify(secrets),
    uploadedKeys: Object.keys(secrets),
    sensitiveCount,
    varsInBuild,
    notInBuild,
    mismatches,
  };
}

// --- remote secrets report ---

/**
 * Secrets on the Worker that varlock didn't upload and the Build Output doesn't declare. A
 * declared secret (`bindings.secret()` in `cloudflare.config.ts`) is managed elsewhere, and a
 * declared var replaces the secret of the same name on upload, so neither is left over. That
 * leaves values removed from the schema, stale `__VARLOCK_ENV_<n>` chunks, and anything set by
 * hand and never declared. `cf` keeps every secret on deploy, so these are only listed, never
 * deleted.
 */
export function staleSecrets(
  existingSecretNames: Array<string>,
  uploadedKeys: Array<string>,
  buildEnv: Record<string, BuildOutputBinding> | undefined,
) {
  const keep = new Set([...uploadedKeys, ...Object.keys(buildEnv ?? {})]);
  return existingSecretNames.filter((name) => !keep.has(name));
}

/**
 * Non-sensitive items that exist as secrets on the Worker, usually because they used to be
 * `@sensitive`. Once the build declares them as plain vars, `cf` asks before replacing the
 * secret, and aborts outside a terminal.
 */
export function secretVarConflicts(
  existingSecretNames: Array<string>,
  loaded: ReturnType<typeof loadSerializedGraph>,
) {
  return existingSecretNames.filter((name) => {
    const item = loaded.graph.config[name];
    return item && !item.isSensitive && item.value !== undefined;
  });
}

/** Name of the Worker in the Build Output, if there is one. */
export function readBuildOutputWorkerName(projectDir: string) {
  try {
    const configPath = join(projectDir, '.cloudflare', 'output', 'v1', 'workers', 'default', 'worker.config.json');
    return (JSON.parse(readFileSync(configPath, 'utf8')) as { name?: string }).name;
  } catch {
    return undefined;
  }
}

/**
 * The Worker an upload targets, for reading its secrets: `CLOUDFLARE_CI_OVERRIDE_WORKER_NAME`
 * (Workers Builds renames the deployed Worker with it), then `--worker`, then the Build Output.
 * `--profile` and `--mode` are passed on so the same credentials are used. Undefined when it
 * can't be told, or for a dispatch namespace, whose Workers the secrets commands don't reach.
 */
export function resolveSecretsTarget(
  args: Array<string>,
  projectDir: string,
  env: Record<string, string | undefined> = process.env,
) {
  if (flagValue(args, '--dispatch-namespace') !== undefined) return undefined;
  const name = env.CLOUDFLARE_CI_OVERRIDE_WORKER_NAME
    || flagValue(args, '--worker')
    || readBuildOutputWorkerName(projectDir);
  if (!name) return undefined;
  const cfArgs = ['--worker', name];
  for (const [long, short] of [['--profile'], ['--mode', '-m']] as const) {
    const value = flagValue(args, long) ?? (short ? flagValue(args, short) : undefined);
    if (value) cfArgs.push(long, value);
  }
  return { name, cfArgs };
}

/** A command the user can run to delete `names` from the Worker, in one new version. */
export function deleteSecretsCommand(names: Array<string>, targetArgs: Array<string>) {
  const target = targetArgs.join(' ');
  if (names.length === 1) return `cf workers secrets delete ${names[0]} ${target}`;
  const patch = JSON.stringify(Object.fromEntries(names.map((name) => [name, null])));
  return `cf workers secrets bulk-edit ${target} --secrets '${patch}'`;
}

/** Parses `cf workers secrets list` output: a JSON array, possibly after other log lines. */
export function parseSecretsList(output: string): Array<string> | undefined {
  const start = output.indexOf('[');
  const end = output.lastIndexOf(']');
  if (start === -1 || end < start) return undefined;
  try {
    const parsed = JSON.parse(output.slice(start, end + 1)) as Array<{ name?: unknown }>;
    if (!Array.isArray(parsed)) return undefined;
    return parsed.map((s) => s.name).filter((name): name is string => typeof name === 'string');
  } catch {
    return undefined;
  }
}
