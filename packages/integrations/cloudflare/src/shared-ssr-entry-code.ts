// Code injected at the top of the SSR entry module so varlock can load its
// resolved env from Cloudflare bindings at runtime.
//
// The `__VARLOCK_ENV` binding (or `__VARLOCK_ENV_<n>` chunks when >5KB, located
// via `__VARLOCK_ENV_CHUNKS` or a `varlock:chunked:<n>` value) is uploaded by
// `varlock-wrangler deploy` / `varlock-cf deploy`. The body below
// reads whichever form is present and stashes the parsed JSON on
// `globalThis.__varlockLoadedEnv` for `initVarlockEnv()` to pick up.
//
// The `cloudflare:workers` load is a dynamic `await import(...)` inside a
// try/catch. This makes the injection safe for SSR entry modules that may also
// be evaluated by Node during a framework's postbuild (e.g. SvelteKit
// prerender/fallback): Rollup preserves the dynamic import, Node rejects the
// `cloudflare:` scheme (or a framework maps it to a stub that throws outside a
// request), and the block is skipped. We try the import rather than
// checking `navigator.userAgent`, because Workers can disable `navigator`
// (`no_global_navigator`), which would silently skip loading the bindings.
// Overhead vs a static import is TLA on cold start, which is negligible.
export const CLOUDFLARE_SSR_ENTRY_CODE = `
{
  let __cfEnv;
  try {
    ({ env: __cfEnv } = await import('cloudflare:workers'));
    // adapter-cloudflare resolves the import to a Node stub while it analyses routes after
    // the build, and that stub throws on any access outside a request: not a real Worker
    void __cfEnv?.__VARLOCK_ENV;
  } catch {
    __cfEnv = undefined;
  }
  let __varlockEnvJson;
  // varlock-cf points at chunks from __VARLOCK_ENV itself ("varlock:chunked:<n>"),
  // varlock-wrangler uses a separate __VARLOCK_ENV_CHUNKS count
  const __chunkedMatch = /^varlock:chunked:(\\d+)$/.exec(__cfEnv?.__VARLOCK_ENV ?? "");
  if (__cfEnv?.__VARLOCK_ENV && !__chunkedMatch) {
    __varlockEnvJson = __cfEnv.__VARLOCK_ENV;
  } else if (__chunkedMatch || __cfEnv?.__VARLOCK_ENV_CHUNKS) {
    const __chunkCount = __chunkedMatch ? __chunkedMatch[1] : __cfEnv.__VARLOCK_ENV_CHUNKS;
    const n = parseInt(__chunkCount, 10);
    if (!Number.isFinite(n) || n < 1 || n > 1000) {
      throw new Error("[varlock] invalid __VARLOCK_ENV chunk count: " + __chunkCount);
    }
    const parts = [];
    for (let i = 0; i < n; i++) {
      const chunk = __cfEnv["__VARLOCK_ENV_" + i];
      if (chunk == null) throw new Error("[varlock] missing chunk __VARLOCK_ENV_" + i);
      parts.push(chunk);
    }
    __varlockEnvJson = parts.join("");
  }
  if (__varlockEnvJson) {
    if (__varlockEnvJson.startsWith("varlock:v1:")) {
      // encrypted blob — stash for decryption by the init module
      globalThis.__varlockEncryptedEnv = __varlockEnvJson;
    } else {
      globalThis.__varlockLoadedEnv = JSON.parse(__varlockEnvJson);
    }
  } else if (__cfEnv && !globalThis.__varlockLoadedEnv && !globalThis.__varlockEncryptedEnv) {
    // running in workerd with no binding and nothing baked in: initVarlockEnv() would fail
    // next with generic advice (auto-load, varlock run) that cannot apply inside a Worker.
    // Typical cause: the build output was run or deployed with a tool that does not inject
    // varlock's env (plain wrangler, a framework's own deploy command). The message stays
    // tool-agnostic and defers to the docs, which track the supported commands as they change.
    throw new Error(
      "[varlock] no __VARLOCK_ENV binding found on this Worker. Varlock injects it in \`vite dev\` and \`vite preview\`; "
      + "for the built output, run and deploy through varlock's wrappers rather than the Cloudflare CLI directly. "
      + "If a framework adapter calls cloudflare() for you (cloudflare.config.ts), spread varlockEnv() into the Worker's env. "
      + "See https://varlock.dev/integrations/cloudflare/"
    );
  }
}
`;

// --- wrangler .env auto-loading suppression --------------------------------
//
// `@cloudflare/vite-plugin` (used by `wrangler dev`, `vite dev`/`preview`, and
// the `@astrojs/cloudflare` adapter) auto-loads `.env`/`.dev.vars` itself and
// injects the raw values as worker bindings, printing
// `Using secrets defined in .env` as it goes. In a varlock project that's both
// noisy and wrong: varlock already injects the fully-resolved, validated env,
// and the raw `.env` values would shadow it. We opt out of wrangler's loading
// via the documented `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV` env var and print
// our own notice in its place.

let noticeLogged = false;

/**
 * Disable wrangler's built-in `.env`/`.dev.vars` auto-loading so it doesn't
 * shadow varlock's resolved env or print "Using secrets defined in .env".
 * Respects an explicit user override of the env var.
 *
 * Must be called before `@cloudflare/vite-plugin` resolves its worker config
 * (the env var is read lazily by wrangler at that point).
 */
export function disableWranglerDotEnvAutoload() {
  if (!('CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV' in process.env)) {
    process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false';
  }
}

/** Print a one-time notice that varlock (not wrangler/`.env`) provides the env. */
export function logVarlockEnvInjectionNotice() {
  if (noticeLogged) return;
  noticeLogged = true;
  // eslint-disable-next-line no-console
  console.log('\x1b[36m🔒 [varlock] injecting resolved env into the Cloudflare worker\x1b[0m');
}
