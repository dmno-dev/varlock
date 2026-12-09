import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { VarlockExecError } from 'varlock/exec-sync-varlock';
import { loadSerializedGraph, stringifyEnvValue, writeExecErrorOutput } from './cli-env';

type CloudflareTestOptions = Parameters<typeof cloudflareTest>[0];
type PoolOptions = Exclude<CloudflareTestOptions, (...args: Array<any>) => any>;

/** varlock's resolved env as miniflare bindings, plus the `__VARLOCK_ENV` blob. */
function varlockBindings(): Record<string, string> {
  let loaded: ReturnType<typeof loadSerializedGraph>;
  try {
    loaded = loadSerializedGraph();
  } catch (err) {
    if (err instanceof VarlockExecError) writeExecErrorOutput(err);
    throw new Error('[varlock] failed to resolve environment variables for Cloudflare tests');
  }
  const bindings: Record<string, string> = {};
  for (const key in loaded.graph.config) {
    const { value } = loaded.graph.config[key];
    if (value === undefined) continue;
    bindings[key] = stringifyEnvValue(value);
  }
  bindings.__VARLOCK_ENV = loaded.json;
  return bindings;
}

function withVarlockBindings(options: PoolOptions, bindings: Record<string, string>): PoolOptions {
  const miniflare = options.miniflare ?? {};
  return {
    ...options,
    miniflare: {
      ...miniflare,
      // the user's own bindings win, so a test can still override a value
      bindings: { ...bindings, ...miniflare.bindings },
    },
  };
}

/**
 * Wraps `cloudflareTest()` from `@cloudflare/vitest-plugin` so Workers under test get
 * varlock's resolved env, both as native `env` bindings and through varlock's `ENV`.
 *
 * `cloudflareTest({ config: true })` reads `cloudflare.config.ts` itself and only binds what it
 * declares, so varlock's values (added by `varlockCloudflareVitePlugin()` in dev and builds)
 * would be missing. This passes them as miniflare bindings, and adds a setup file that
 * initializes varlock in the test runtime, since the dev-time entry injection doesn't apply.
 *
 * @example
 * ```ts
 * import { varlockCloudflareTest } from '@varlock/cloudflare-integration/vitest';
 *
 * export default defineConfig({
 *   plugins: [varlockCloudflareTest({ config: true })],
 * });
 * ```
 */
export function varlockCloudflareTest(
  /** All options from `cloudflareTest()` are supported. */
  options: CloudflareTestOptions,
  // Array<any> for the same reason as varlockCloudflareVitePlugin: avoids vite type copies clashing
): Array<any> {
  const bindings = varlockBindings();
  const wrapped: CloudflareTestOptions = typeof options === 'function'
    ? async (ctx) => withVarlockBindings(await options(ctx), bindings)
    : withVarlockBindings(options, bindings);

  const setupFile = fileURLToPath(new URL('./vitest-setup.mjs', import.meta.url));
  const setupPlugin = {
    name: 'varlock-cloudflare-test-setup',
    config: () => ({ test: { setupFiles: [setupFile] } }),
  };

  return [setupPlugin, cloudflareTest(wrapped)];
}
