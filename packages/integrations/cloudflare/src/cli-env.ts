/* eslint-disable no-console */

import { execSyncVarlock, type VarlockExecError } from 'varlock/exec-sync-varlock';
import { encryptEnvBlobSync, generateEncryptionKeyHex } from 'varlock/encrypt-env';

/**
 * Helpers shared by the CLI wrappers (`varlock-wrangler`, `varlock-cf`).
 */

/** Cloudflare secrets are limited to 5KB each. */
export const CF_SECRET_MAX_BYTES = 5120;

/**
 * Prefix of the `__VARLOCK_ENV` value `varlock-cf` uploads when the blob is too big for one
 * secret: `varlock:chunked:<n>` means "read `__VARLOCK_ENV_0` .. `__VARLOCK_ENV_<n-1>`".
 *
 * `varlock-wrangler` uses a separate `__VARLOCK_ENV_CHUNKS` count instead, but with `cf` the
 * build can declare `__VARLOCK_ENV` as a required secret, so the deploy always has to supply a
 * value for that name. Keeping the pointer in `__VARLOCK_ENV` itself also means a stale
 * single-blob `__VARLOCK_ENV` (secrets are never removed on deploy) can't shadow fresh chunks.
 */
export const CHUNKED_ENV_PREFIX = 'varlock:chunked:';

/**
 * Pipe the CLI's own error output through. A crashed CLI (native abort, signal) may leave
 * stderr empty, so also print the diagnostic message carrying the command and exit status.
 */
export function writeExecErrorOutput(err: VarlockExecError) {
  if (err.stderr) process.stderr.write(err.stderr);
  if (err.crashed || !err.stderr) process.stderr.write(`\n${err.message}\n`);
}

export type SerializedGraph = {
  basePath?: string,
  sources: Array<{ label: string, enabled: boolean, path?: string, contentHash?: string }>,
  settings?: { encryptInjectedEnv?: boolean },
  config: Record<string, { value: unknown, isSensitive: boolean, isDynamic?: boolean }>,
};

/**
 * Resolves the env via `varlock load`. `cwd` lets a wrapper resolve the project the wrapped
 * CLI will run in, rather than the caller's directory.
 */
export function loadSerializedGraph(cwd?: string) {
  const { stdout } = execSyncVarlock('load --format json-full --compact', {
    fullResult: true,
    ...cwd && { cwd },
    integrationTelemetry: {
      name: __VARLOCK_INTEGRATION_NAME__,
      version: __VARLOCK_INTEGRATION_VERSION__,
    },
  });
  return {
    json: stdout,
    graph: JSON.parse(stdout) as SerializedGraph,
  };
}

/** Config item values as the strings Cloudflare bindings carry. */
export function stringifyEnvValue(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Split a string into chunks where each chunk's UTF-8 byte length is at most maxBytes.
 * Unlike slicing a Buffer, this never splits a multi-byte character.
 */
export function chunkString(str: string, maxBytes: number): Array<string> {
  const chunks: Array<string> = [];
  let current = '';
  let currentBytes = 0;
  for (const char of str) {
    const charBytes = Buffer.byteLength(char);
    if (currentBytes + charBytes > maxBytes && current) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    current += char;
    currentBytes += charBytes;
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * The `__VARLOCK_ENV` blob to deploy, encrypted when `@encryptInjectedEnv` is enabled or
 * `_VARLOCK_ENV_KEY` is set. Returns the key alongside so it can be uploaded as a secret.
 */
export function buildDeployEnvBlob(loaded: ReturnType<typeof loadSerializedGraph>, logPrefix: string) {
  const encryptionRequired = !!loaded.graph.settings?.encryptInjectedEnv;
  let encryptionKey = process.env._VARLOCK_ENV_KEY;
  if (encryptionRequired && !encryptionKey) {
    // auto-generate a key for Cloudflare since we control the deploy pipeline
    encryptionKey = generateEncryptionKeyHex();
    console.log(`[${logPrefix}] auto-generated _VARLOCK_ENV_KEY for encrypted deployment`);
  }
  if (!encryptionKey) return { blob: loaded.json };
  return { blob: encryptEnvBlobSync(loaded.json, encryptionKey), encryptionKey };
}
