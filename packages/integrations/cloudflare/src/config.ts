import type { TypedEnvSchema, PublicTypedEnvSchema } from 'varlock/env';
import { VarlockExecError } from 'varlock/exec-sync-varlock';
import {
  loadSerializedGraph, stringifyEnvValue, writeExecErrorOutput, type SerializedGraph,
} from './cli-env';

// Structural copies of the `cf/config` binding types, so this module doesn't depend on `cf`
type TextBinding = { type: 'text', value: string };
type SecretBinding = { type: 'secret' };

/**
 * The bindings `varlockEnv()` returns: non-sensitive items as text vars, sensitive items and
 * the `__VARLOCK_ENV` blob as secrets. Keyed by your schema once varlock has generated types,
 * so `InferEnv` gives the Worker's native `env` the same keys.
 */
export type VarlockEnvBindings = keyof TypedEnvSchema extends never
  ? Record<string, TextBinding | SecretBinding>
  : {
    [K in keyof TypedEnvSchema]-?: K extends keyof PublicTypedEnvSchema ? TextBinding : SecretBinding;
  } & { __VARLOCK_ENV: SecretBinding };

/**
 * Splits the resolved env into bindings for `cloudflare.config.ts`, plus the values local
 * dev and preview read their secrets from (Cloudflare's tools read `bindings.secret()`
 * values from `process.env`).
 */
export function buildConfigBindings(graph: SerializedGraph, json: string) {
  const bindings: Record<string, TextBinding | SecretBinding> = {};
  const secretValues: Record<string, string> = {};
  for (const key in graph.config) {
    const { value, isSensitive } = graph.config[key];
    if (value === undefined) continue;
    if (isSensitive) {
      bindings[key] = { type: 'secret' };
      secretValues[key] = stringifyEnvValue(value);
    } else {
      bindings[key] = { type: 'text', value: stringifyEnvValue(value) };
    }
  }
  bindings.__VARLOCK_ENV = { type: 'secret' };
  secretValues.__VARLOCK_ENV = json;
  return { bindings, secretValues };
}

// values this module put in process.env, so a re-evaluated config (dev reload) can replace
// them without clobbering values the user set themselves
const ownProcessEnv = new Map<string, string>();

/**
 * Declares varlock's resolved env as bindings in `cloudflare.config.ts`.
 *
 * Use it when something other than `varlockCloudflareVitePlugin()` calls `cloudflare()`,
 * for example `@sveltejs/adapter-cloudflare` 10, or when you want the native `env` typed
 * from your schema. Non-sensitive values become plain vars in the build. Sensitive values
 * and the `__VARLOCK_ENV` blob are declared as secrets: `varlock-cf deploy` uploads them,
 * and in local dev they are read from `process.env`, which this sets.
 *
 * @example
 * ```ts
 * import { bindings, defineConfig } from 'cf/config';
 * import { varlockEnv } from '@varlock/cloudflare-integration/config';
 *
 * export default defineConfig({
 *   worker: {
 *     name: 'my-worker',
 *     env: {
 *       ...varlockEnv(),
 *       KV: bindings.kv(),
 *     },
 *   },
 * });
 * ```
 */
export function varlockEnv(): VarlockEnvBindings {
  let loaded: ReturnType<typeof loadSerializedGraph>;
  try {
    loaded = loadSerializedGraph();
  } catch (err) {
    if (err instanceof VarlockExecError) writeExecErrorOutput(err);
    throw new Error('[varlock] failed to resolve environment variables for cloudflare.config.ts');
  }
  const { bindings, secretValues } = buildConfigBindings(loaded.graph, loaded.json);

  for (const [key, value] of ownProcessEnv) {
    if (process.env[key] === value) delete process.env[key];
  }
  ownProcessEnv.clear();
  for (const [key, value] of Object.entries(secretValues)) {
    if (process.env[key] !== undefined) continue;
    process.env[key] = value;
    ownProcessEnv.set(key, value);
  }

  return bindings as VarlockEnvBindings;
}
