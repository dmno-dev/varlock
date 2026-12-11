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

// --- secret pruning ---

/**
 * Secrets on the Worker to delete after a deploy: those this deploy didn't upload, and that
 * the Build Output doesn't declare (`bindings.secret()` in `cloudflare.config.ts` means the
 * user manages that one elsewhere). That leaves values removed from the schema, stale
 * `__VARLOCK_ENV_<n>` chunks, and anything set by hand and never declared.
 */
export function secretsToPrune(
  existingSecretNames: Array<string>,
  uploadedKeys: Array<string>,
  buildEnv: Record<string, BuildOutputBinding> | undefined,
) {
  const keep = new Set(uploadedKeys);
  for (const [name, binding] of Object.entries(buildEnv ?? {})) {
    if (binding.type === 'secret') keep.add(name);
  }
  return existingSecretNames.filter((name) => !keep.has(name));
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

/** Removes a boolean flag we handle ourselves, so cf never sees it. */
export function extractFlag(args: Array<string>, flag: string) {
  const doubleDashIndex = args.indexOf('--');
  const parsed = doubleDashIndex === -1 ? args : args.slice(0, doubleDashIndex);
  const present = parsed.includes(flag);
  if (!present) return { present, args };
  const index = args.indexOf(flag);
  return { present, args: [...args.slice(0, index), ...args.slice(index + 1)] };
}
