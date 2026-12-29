/* eslint-disable no-console */

import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import MagicString from 'magic-string';

import { initVarlockRuntime } from 'varlock/init';
import { createDebug, type SerializedEnvGraph } from 'varlock';
import { execSyncVarlock, VarlockExecError } from 'varlock/exec-sync-varlock';
import { encryptEnvBlobSync, generateEncryptionKeyHex } from 'varlock/encrypt-env';
import { checkEnvSourceDrift } from 'varlock/env-source-fingerprint';

import { createReplacerTransformFn, SUPPORTED_FILES } from '@env-spec/utils/ast-replacer';

import { ansiToHtml } from './ansi-to-html';
export { ansiToHtml };

export function buildErrorPageHtml(ansiError?: string): string {
  const errorContent = ansiError
    ? ansiToHtml(ansiError)
    : 'Config is invalid — check your terminal for details.';

  return `<!DOCTYPE html>
<html><head><title>varlock - config error</title></head>
<body style="font-family: monospace; background: #1e1e2e; color: #cdd6f4; margin: 0; padding: 2rem;">
<div style="margin-bottom: 1.5rem;">
  <h2 style="color: #f38ba8; margin: 0 0 0.5rem 0;">🔒 Varlock — env config validation failed</h2>
  <p style="color: #6c7086; margin: 0;">Your environment variables are loaded and validated by <a href="https://varlock.dev" style="color: #89b4fa;">varlock</a>. Fix the error(s) below and save to reload.</p>
</div>
<pre style="white-space: pre-wrap; word-wrap: break-word; line-height: 1.5; background: #181825; padding: 1rem; border-radius: 8px;">${errorContent}</pre>
</body></html>`;
}


/** Whether a raw (unflattened, possibly async) vite `plugins` option includes SvelteKit */
export async function hasSvelteKitPlugin(plugins: unknown): Promise<boolean> {
  const resolved = await plugins;
  if (Array.isArray(resolved)) {
    for (const p of resolved) {
      if (await hasSvelteKitPlugin(p)) return true;
    }
    return false;
  }
  const name = (resolved as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && name.startsWith('vite-plugin-sveltekit');
}

// enables throwing when user accesses a bad key on ENV
(globalThis as any).__varlockThrowOnMissingKeys = true;

// snapshot process.env before varlock modifies it via initVarlockEnv()
const originalProcessEnv = { ...process.env };

const debug = createDebug('varlock:vite-integration');

debug('varlock vite plugin loaded');

let isDevCommand: boolean;
let configIsValid = true;
export let varlockLoadedEnv: SerializedEnvGraph;
/** Stderr output from the last failed varlock load (ANSI-colored) */
export let varlockLastError: string | undefined;
let lastErrorAt = 0;
// one-time guard for the SvelteKit+Cloudflare auto-detection notice
let cfDetectNoticeLogged = false;
// one-time guard for the Vercel unencrypted resolved-env warning
let vercelUnencryptedWarningLogged = false;
// one-time guard for the reserved-vars-in-`define` warning
let reservedDefineWarningLogged = false;
let staticReplacements: Record<string, any> = {};
let publicDynamicKeys: Array<string> = [];
let replacerFn: ReturnType<typeof createReplacerTransformFn>;


function resetStaticReplacements() {
  staticReplacements = {};
  publicDynamicKeys = [];
  for (const itemKey in varlockLoadedEnv?.config) {
    const itemInfo = varlockLoadedEnv.config[itemKey];
    const isDynamic = itemInfo.isDynamic ?? itemInfo.isSensitive;
    if (isDynamic && !itemInfo.isSensitive) {
      publicDynamicKeys.push(itemKey);
    }
    if (!isDynamic) {
      // we have to pass in a string of 'undefined' so it gets replaced properly
      const val = itemInfo.value === undefined ? 'undefined' : JSON.stringify(itemInfo.value);
      staticReplacements[`ENV.${itemKey}`] = val;
    }
  }
  (globalThis as any).__varlockPublicDynamicKeys = publicDynamicKeys;

  debug('static replacements', staticReplacements);

  replacerFn = createReplacerTransformFn({
    replacements: staticReplacements,
  });
}


// Env sources may not be regular files — e.g. 1Password Environments serves
// `.env` as a FIFO (named pipe) that is re-served on every read. Watching such
// a file is meaningless (its stat churns whenever it is read) and registering
// it in `configFileDependencies` would make vite restart the dev server in a
// loop, since each restart re-reads the pipe and fires new fs events.
function isExistingNonRegularFile(filePath: string): boolean {
  try {
    return !fs.statSync(filePath).isFile();
  } catch {
    return false; // missing files keep their current handling
  }
}

const warnedNonRegularSources = new Set<string>();
function warnNonRegularSourceOnce(absPath: string, basePath?: string) {
  if (warnedNonRegularSources.has(absPath)) return;
  warnedNonRegularSources.add(absPath);
  const displayPath = basePath ? (path.relative(basePath, absPath) || absPath) : absPath;
  console.log(`ℹ️ [varlock] ${displayPath} is not a regular file (FIFO/pipe), live reload is disabled for it`);
}

let loadCount = 0;
let activeIntegrationTelemetry = {
  name: __VARLOCK_INTEGRATION_NAME__,
  version: __VARLOCK_INTEGRATION_VERSION__,
};

/**
 * Directory the current config was loaded from. Tracked so callers can ask for
 * a specific root and only pay for a reload when it actually differs — the
 * module-level load below uses `process.cwd()`, which is not the project root
 * when a framework CLI is pointed elsewhere (e.g. `nuxt build --cwd ./app`).
 */
let loadedConfigDir: string | undefined;

/**
 * Whether the loaded graph is out of date for `dir`: a different directory, a
 * failed last load (a retry may succeed), or an env file that changed since.
 */
function isLoadedEnvStale(dir: string) {
  if (dir !== loadedConfigDir || !configIsValid) return true;
  // the graph records a hash of what each file source contained when it was
  // parsed, so an edit made while a load was running still counts. FIFO sources
  // (e.g. 1Password Environments) are served remotely and can't be verified
  // without a side-effecting read - like any other remote value, they only
  // refresh on a fresh dev server start
  const drift = checkEnvSourceDrift(varlockLoadedEnv, { nonRegularFiles: 'assume-unchanged' });
  if (drift.drifted) debug('loaded env is stale:', drift.reason);
  return drift.drifted;
}

/** shared tail of every successful load (or adopted graph) */
function applyLoadedEnv(cwd: string | undefined, prevItemCount: number) {
  // Reloading from a different directory can silently wipe a working config if
  // that directory has no schema — `varlock load` succeeds there and returns an
  // empty graph, which then disables every static replacement. Surface it
  // instead of letting the build produce a broken bundle.
  if (cwd && prevItemCount > 0 && Object.keys(varlockLoadedEnv?.config || {}).length === 0) {
    console.warn(
      `\x1b[33m[varlock] ⚠️  no env items found when loading from ${cwd}\x1b[0m\n`
      + 'This directory has no `.env.schema`, so `ENV.*` references will not be replaced at build time.\n'
      + "If your framework points vite's `root` at a source subdirectory, the integration should pass "
      + '`rootDir` to `varlockVitePlugin()`.',
    );
  }

  // If a runtime auto-load already populated the global (e.g. `varlock/auto-load`
  // imported in nuxt.config), refresh it with the newly resolved graph -
  // initVarlockEnv prefers it over the process.env blob, so a stale copy would
  // pin the old values through every re-init.
  if ((globalThis as any).__varlockLoadedEnv) {
    (globalThis as any).__varlockLoadedEnv = varlockLoadedEnv;
  }

  // initialize varlock and patch globals as necessary (no-ops where disabled by settings)
  initVarlockRuntime();

  resetStaticReplacements();
}

function reloadConfig(cwd?: string) {
  debug('loading config - count =', ++loadCount, cwd ? `(cwd: ${cwd})` : '');
  const prevItemCount = Object.keys(varlockLoadedEnv?.config || {}).length;
  const configDir = path.resolve(cwd ?? process.cwd());
  if (configDir !== loadedConfigDir) {
    // if this load fails without any output, the state must not stay the one of
    // another project
    varlockLoadedEnv = undefined as unknown as SerializedEnvGraph;
    varlockLastError = undefined;
    lastErrorAt = 0;
  }
  loadedConfigDir = configDir;
  try {
    const { stdout } = execSyncVarlock('load --format json-full --compact', {
      fullResult: true,
      env: originalProcessEnv,
      integrationTelemetry: activeIntegrationTelemetry,
      ...(cwd && { cwd }),
    });
    process.env.__VARLOCK_ENV = stdout;
    varlockLoadedEnv = JSON.parse(stdout) as SerializedEnvGraph;
    varlockLastError = undefined;
    lastErrorAt = 0;
    configIsValid = true;
  } catch (err) {
    // CLI exits non-zero on validation failure but still outputs JSON to stdout.
    // Try to parse it so we have sources (for file watching) and error details.
    if (err instanceof VarlockExecError) {
      if (err.stdout) {
        try {
          varlockLoadedEnv = JSON.parse(err.stdout) as SerializedEnvGraph;
          // Set __VARLOCK_ENV even on failure so `varlock/env` can initialize
          // with partial data (prevents "ENV not initialized" throws)
          process.env.__VARLOCK_ENV = err.stdout;
        } catch { /* not parseable — hard failure */ }
      }
      // A crashed CLI (native abort, signal) may leave stderr empty, so also show the
      // diagnostic message carrying the command and original exit status.
      const errOutput = err.crashed || !err.stderr
        ? `${err.stderr}${err.stderr && !err.stderr.endsWith('\n') ? '\n' : ''}${err.message}`
        : err.stderr;
      if (errOutput) {
        // Debounce identical errors — frameworks like Astro can trigger
        // multiple rapid reloads. But if some time has passed, show it
        // again (the user may have re-introduced the same error).
        const now = Date.now();
        const isDuplicate = errOutput === varlockLastError && (now - lastErrorAt) < 5000;
        varlockLastError = errOutput;
        lastErrorAt = now;
        if (!isDuplicate) {
          console.error(errOutput);
          console.error('\n[varlock] ⚠️ config is invalid — fix the error(s) above to continue\n');
        }
      }
    }
    configIsValid = false;
    resetStaticReplacements();
    return;
  }

  applyLoadedEnv(cwd, prevItemCount);
}


/**
 * Adopt a graph `varlock/auto-load` already resolved in this process (e.g. it is
 * imported at the top of nuxt.config / vite.config), instead of resolving the
 * same env a second time. Only when it was loaded from the directory this
 * module would load from - anything else falls back to a fresh load.
 */
function adoptAutoLoadedEnv(): boolean {
  const graph = (globalThis as any).__varlockLoadedEnv as SerializedEnvGraph | undefined;
  if (!graph?.basePath || path.resolve(graph.basePath) !== path.resolve(process.cwd())) return false;
  debug('adopting env graph already resolved by varlock/auto-load');
  varlockLoadedEnv = graph;
  loadedConfigDir = path.resolve(process.cwd());
  configIsValid = true;
  // auto-load already set (and possibly encrypted) process.env.__VARLOCK_ENV
  applyLoadedEnv(undefined, 0);
  return true;
}

/** the current module-level state, for a plugin instance to hold on to */
function snapshotLoadedConfig() {
  return {
    env: varlockLoadedEnv,
    configDir: loadedConfigDir,
    isValid: configIsValid,
    lastError: varlockLastError,
    publicDynamicKeys,
    replacerFn,
  };
}

// we run this right away so the globals get injected into the vite.config file
if (!adoptAutoLoadedEnv()) reloadConfig();

let devMintedKey: string | undefined;


export interface VarlockVitePluginOptions {
  /** controls if/how varlock init code is injected into the built SSR application code */
  ssrInjectMode?: 'auto-load' | 'init-only' | 'resolved-env',
  /** extra code lines to inject at the SSR entry point, before varlock init calls */
  ssrEntryCode?: Array<string>,
  /**
   * @deprecated no longer needed and ignored. The init sequence (`varlock/init`) is
   * edge-safe: patches that need node builtins become no-ops where those are unavailable.
   */
  ssrEdgeRuntime?: boolean,
  /** additional virtual module IDs to treat as entry points (e.g., '\0virtual:cloudflare/worker-entry') */
  ssrEntryModuleIds?: Array<string>,
  /** override integration identity for CLI telemetry (used by composed integrations like Astro) */
  integrationTelemetry?: { name: string, version: string },
  /**
   * set by composed integrations (e.g. `@varlock/cloudflare-integration`, the
   * Astro Cloudflare adapter branch) when the CF runtime env loader has been
   * injected via `ssrEntryCode`. Used to reject `ssrInjectMode: 'resolved-env'`
   * as redundant — the loader already hydrates env from Cloudflare bindings.
   */
  isCloudflareTarget?: boolean,
  /**
   * directory varlock should load `.env` files from. Defaults to vite's `root`.
   * Set by integrations whose framework points vite's `root` at a source
   * subdirectory rather than the project root — e.g. Nuxt 4, where `root` is
   * the `app/` srcDir but the env files live one level up.
   */
  rootDir?: string,
}

/** options for {@link buildVarlockSsrInitCode} */
/**
 * The currently loaded env graph, for integrations that need to inspect the
 * config outside vite's hooks (e.g. the Nuxt module checks for public+dynamic
 * items to decide whether to inject the public-env endpoint). Reloads the
 * config first if `rootDir` differs from the directory the module-level load
 * used.
 */
export function getVarlockLoadedEnv(rootDir?: string): SerializedEnvGraph | undefined {
  if (rootDir && path.resolve(rootDir) !== loadedConfigDir) {
    reloadConfig(rootDir);
  }
  return varlockLoadedEnv;
}

/**
 * Mints a temporary `_VARLOCK_ENV_KEY` for local dev when `@encryptInjectedEnv`
 * is enabled and no key is set, and publishes it on `process.env` so dev
 * runtimes spawned later (Nitro's worker, vitest pools) inherit it.
 *
 * The vite plugin calls this from a pre-enforced `config` hook. Integrations
 * that generate the init module before vite's config hooks run (the Nuxt module
 * writes its Nitro init template during module setup) must call it themselves,
 * or their dev blob falls back to plaintext. Never call this for builds: the
 * minted key is rejected at build time so a build cannot ship with a throwaway key.
 */
export function ensureDevEncryptionKey(rootDir?: string): string | undefined {
  if (process.env._VARLOCK_ENV_KEY) return process.env._VARLOCK_ENV_KEY;
  if (!getVarlockLoadedEnv(rootDir)?.settings?.encryptInjectedEnv) return undefined;
  devMintedKey = generateEncryptionKeyHex();
  process.env._VARLOCK_ENV_KEY = devMintedKey;
  debug('minted ephemeral _VARLOCK_ENV_KEY for local dev');
  return devMintedKey;
}

/**
 * Force a fresh env resolution and refresh the shared runtime store (ENV proxy
 * values, process.env injection, the auto-load global). Used by the Nuxt module
 * on dev restarts: it runs before the new nuxt instance evaluates nuxt.config,
 * so config-time `ENV` reads see fresh values even though the config's cached
 * `varlock/auto-load` import does not re-run.
 */
export function refreshVarlockEnv(rootDir?: string) {
  reloadConfig(rootDir ?? loadedConfigDir);
}

/**
 * Re-resolve only if the loaded env is out of date for `rootDir`: a different
 * directory, a failed last load, or an env file that changed (or appeared)
 * since it was loaded. Otherwise a no-op, so resolvers (and any auth prompts
 * they trigger) do not re-run. Used by the Nuxt module when an instance
 * closes, which happens both before a dev reload and on final shutdown.
 * Returns whether it reloaded.
 */
export function ensureVarlockEnvFresh(rootDir?: string): boolean {
  const dir = path.resolve(rootDir ?? loadedConfigDir ?? process.cwd());
  if (!isLoadedEnvStale(dir)) return false;
  reloadConfig(dir);
  return true;
}

/**
 * Absolute paths of the env files the current config was loaded from, for
 * integrations that manage their own file watching (e.g. the Nuxt module
 * pushes these into `nuxt.options.watch` so a schema edit restarts the dev
 * server). Reloads the config first if `rootDir` differs from the directory
 * the module-level load used. Non-regular files (FIFOs, e.g. 1Password
 * Environments) are excluded since watching them is meaningless.
 */
export function getVarlockEnvSourcePaths(rootDir?: string): Array<string> {
  getVarlockLoadedEnv(rootDir);
  const paths: Array<string> = [];
  if (!varlockLoadedEnv?.basePath) return paths;
  for (const source of varlockLoadedEnv.sources) {
    if (!source.enabled || !source.path) continue;
    const absPath = path.resolve(varlockLoadedEnv.basePath, source.path);
    if (isExistingNonRegularFile(absPath)) continue;
    paths.push(absPath);
  }
  return paths;
}

export interface VarlockSsrInitCodeOptions {
  ssrInjectMode?: VarlockVitePluginOptions['ssrInjectMode'],
  ssrEntryCode?: VarlockVitePluginOptions['ssrEntryCode'],
  /** @deprecated ignored, see {@link VarlockVitePluginOptions.ssrEdgeRuntime} */
  ssrEdgeRuntime?: VarlockVitePluginOptions['ssrEdgeRuntime'],
  isCloudflareTarget?: VarlockVitePluginOptions['isCloudflareTarget'],
  /** vite environment name — only used to detect Cloudflare's prerender worker */
  environmentName?: string,
  /** overrides the dev/build detection, for callers that run outside vite's `config` hook */
  isDev?: boolean,
  /**
   * directory to load `.env` files from. Callers that run before vite's
   * `config` hook must pass this — until that hook runs, the config is
   * whatever the module-level load found in `process.cwd()`, which is not the
   * project root when a framework CLI is pointed elsewhere (`nuxt build --cwd`).
   */
  rootDir?: string,
  /**
   * emit side-effect-only imports in a form that cannot be tree-shaken. Set by
   * integrations targeting a bundler that treats external modules as
   * side-effect free — Nitro's rollup pass drops a bare `import 'x'` of an
   * external, which would silently disable `ssrInjectMode: 'auto-load'`.
   */
  preserveSideEffectImports?: boolean,
}

/** builds the init module from an already loaded config, without loading anything */
function buildInitCode(
  opts: VarlockSsrInitCodeOptions,
  loadedEnv: { env: SerializedEnvGraph, publicDynamicKeys: Array<string> },
): string {
  let ssrInjectMode = opts.ssrInjectMode ?? 'init-only';
  const isCloudflareTarget = opts.isCloudflareTarget ?? false;
  const isDev = opts.isDev ?? isDevCommand;

  // Cloudflare's build-time prerender worker (@astrojs/cloudflare v14 runs
  // prerendering inside workerd via @cloudflare/vite-plugin's experimental
  // `prerenderWorker`, a vite environment named "prerender") executes during
  // the build with no bindings attached, so the runtime bindings loader can
  // never find env there and `process.env.__VARLOCK_ENV` doesn't exist inside
  // workerd. Bake the resolved env directly instead by routing this env
  // through the same `resolved-env` path used below (so it shares the init +
  // patch sequence and any future additions to it) — this artifact only
  // generates static HTML at build time and is not deployed, and generated
  // HTML is still leak-scanned by the framework integrations. The three
  // guards keyed off `isCfPrerenderEnv` opt it out of the CF-specific
  // behaviors that don't apply to the throwaway prerender worker: the
  // "redundant on CF" rejection, env encryption (the worker can't read
  // `_VARLOCK_ENV_KEY`, and the artifact is discarded), and the CF bindings
  // loader (whose top-level `await import('cloudflare:workers')` + absent
  // bindings are exactly what break the build here).
  const isCfPrerenderEnv = isCloudflareTarget && opts.environmentName === 'prerender' && !isDev;
  if (isCfPrerenderEnv) ssrInjectMode = 'resolved-env';

  const lines: Array<string> = [
    '// Virtual module generated by @varlock/vite-integration',
    '// Runs before any user code to ensure ENV is available at module top-level',
    'globalThis.__varlockThrowOnMissingKeys = true;',
    `globalThis.__varlockPublicDynamicKeys = ${JSON.stringify(loadedEnv.publicDynamicKeys)};`,
  ];

  const encryptionRequired = loadedEnv.env?.settings?.encryptInjectedEnv;
  // Only encrypt when the runtime that evaluates this module can actually read
  // `_VARLOCK_ENV_KEY`. Two cases where it cannot: the CF prerender worker (no
  // bindings, and the artifact is discarded after the build), and any dev
  // runtime on a Cloudflare target (workerd populates `process.env` from
  // bindings only, never from the host env). In those cases dev output falls
  // back to plaintext, which is fine since it is never deployed.
  //
  // We never mint a key here: this hook runs lazily, after worker-based dev
  // runtimes have already snapshotted the host env. The pre-enforced lifecycle
  // plugin mints the ephemeral dev key before normal config hooks run so those
  // runtimes inherit it. A build must get a real key from the environment or fail.
  const runtimeCanReadKey = !isCfPrerenderEnv && !(isDev && isCloudflareTarget);
  const envKey = process.env._VARLOCK_ENV_KEY;
  const keyIsDevMinted = !!devMintedKey && envKey === devMintedKey;
  const encryptionKey = runtimeCanReadKey && !(keyIsDevMinted && !isDev) ? envKey : undefined;

  if (ssrInjectMode === 'auto-load') {
    if (opts.preserveSideEffectImports) {
      // binding the namespace to a global makes the import observably used, so
      // a bundler treating externals as side-effect free can't drop it
      lines.push(
        "import * as __varlockAutoLoad from 'varlock/auto-load';",
        'globalThis.__varlockAutoLoadModule = __varlockAutoLoad;',
      );
    } else {
      lines.push("import 'varlock/auto-load';");
    }
    // auto-load patches the console itself, but the RSC console replay re-patch in `transform`
    // still needs the patch function on the same global the init-only path sets below
    lines.push(
      "import * as __varlockPatchConsole from 'varlock/patch-console';",
      'globalThis.__varlockPatchConsole = __varlockPatchConsole.patchGlobalConsole;',
    );
  } else {
    if (ssrInjectMode === 'resolved-env') {
      // Only reject this for production builds. In dev, some adapters (e.g.
      // Astro's @astrojs/cloudflare) run SSR inside workerd via a plugin-owned
      // miniflare instance with no binding-injection hook for varlock to use,
      // so resolved-env is the only way to get real values into the worker —
      // it's the composed integration's own default there, not shipped in a
      // deploy artifact.
      if (isCloudflareTarget && !isDev && !isCfPrerenderEnv) {
        throw new Error(
          "[varlock] ssrInjectMode: 'resolved-env' is redundant on Cloudflare Workers and ships resolved "
          + '(possibly sensitive) values into the worker bundle unnecessarily. Cloudflare deploys get their '
          + 'env injected at runtime from bindings via `varlock-wrangler` — remove the `ssrInjectMode` override '
          + "(or set it to 'init-only') and let the Cloudflare integration handle it.\n"
          + 'See https://varlock.dev/integrations/cloudflare/ for details.',
        );
      }
      // Vercel has no native runtime-binding mechanism like Cloudflare's, so
      // `resolved-env` is the correct approach there — but plaintext means
      // secrets sit as JSON in the build artifact. Nudge (don't block) users
      // who haven't opted into `@encryptInjectedEnv`.
      if (process.env.VERCEL === '1' && !encryptionRequired && !isDev) {
        if (!vercelUnencryptedWarningLogged) {
          vercelUnencryptedWarningLogged = true;
          console.warn(
            "\x1b[33m[varlock] ⚠️ ssrInjectMode: 'resolved-env' on Vercel ships your resolved env as plaintext JSON "
            + 'in the build artifact. Consider enabling `@encryptInjectedEnv` — '
            + 'see https://varlock.dev/guides/encrypted-deployments/\x1b[0m',
          );
        }
      }
      if (encryptionRequired && !encryptionKey) {
        if (!isDev && !isCfPrerenderEnv) {
          throw new Error(
            '[varlock] @encryptInjectedEnv is enabled but _VARLOCK_ENV_KEY is not set.\n'
            + 'Generate a key with `varlock generate-key` and set it on your platform.\n'
            + 'See https://varlock.dev/guides/encrypted-deployments/ for details.',
          );
        }
        debug('@encryptInjectedEnv is on but no usable _VARLOCK_ENV_KEY for this runtime, injecting plaintext (dev only)');
      } else if (encryptionKey && keyIsDevMinted) {
        debug('encrypting injected env with the ephemeral dev key');
      }
      // `injectedAtBuild` marks the payload as resolved at BUILD time, so `initVarlockEnv`
      // skips its stale-echo cleanup (no resolution happened in the booted process) and
      // never deletes runtime-provided vars. Living inside the payload, the provenance
      // survives encryption and never outlives the payload it describes.
      const serialized = JSON.stringify({ ...loadedEnv.env, injectedAtBuild: true });
      if (encryptionKey) {
        const encrypted = encryptEnvBlobSync(serialized, encryptionKey);
        lines.push(`globalThis.__varlockEncryptedEnv = ${JSON.stringify(encrypted)};`);
      } else {
        lines.push(`globalThis.__varlockLoadedEnv = ${serialized};`);
      }
    }

    // inject custom entry code from integrations (e.g., CF bindings loader) —
    // but not in the prerender worker, where the runtime bindings loader can't
    // work and its top-level await breaks the build (env is baked in above).
    if (opts.ssrEntryCode?.length && !isCfPrerenderEnv) {
      lines.push(...opts.ssrEntryCode);
    }

    // The whole init sequence (decrypting an encrypted blob set above or injected at
    // deploy time, loading the env, applying the console/stream/response patches) lives in
    // varlock itself. It is a function call rather than `import 'varlock/auto-init'` on purpose:
    // ESM hoists static imports above the code in this module (and bundlers hoist external
    // imports to the top of a chunk), so a side-effect-on-import entry would run before the
    // resolved env / entry code above has set up its inputs. The named import is used by the
    // call, so it survives bundlers that treat externals as side-effect free.
    lines.push(
      "import { initVarlockRuntime } from 'varlock/init';",
      'initVarlockRuntime();',
    );
  }

  return lines.join('\n');
}

/**
 * Builds the varlock init module source — the code that initializes `ENV` and
 * patches the global console/response objects before any user code runs.
 *
 * Exported so integrations can inject the same init sequence into build
 * pipelines that vite does not own. `@varlock/nuxt-integration` uses it for the Nitro
 * server bundle, which rollup builds separately from vite's SSR output.
 */
export function buildVarlockSsrInitCode(opts: VarlockSsrInitCodeOptions = {}): string {
  // `resolved-env` serializes the loaded config straight into the artifact, so
  // a config loaded from the wrong directory bakes an empty env into the build.
  if (opts.rootDir && path.resolve(opts.rootDir) !== loadedConfigDir) {
    reloadConfig(opts.rootDir);
  }
  return buildInitCode(opts, { env: varlockLoadedEnv, publicDynamicKeys });
}

// Return type is `any` instead of `Plugin` to avoid symlink type conflicts.
// When this package is symlinked for local dev, TypeScript resolves `vite`'s
// Plugin type from this package's node_modules — a different copy than the
// consumer's — causing spurious type errors. Since Vite's `plugins` config
// is loosely typed, this is functionally equivalent.
const VARLOCK_INIT_MODULE_ID = '\0varlock-ssr-init';
/**
 * Client counterpart of the SSR init module, imported first from client entries
 * (including HTML entries). Being a side-effect-only import with no deps of its
 * own, it is evaluated before the entry's other imports, so modules that read
 * `ENV` at load time already see the init globals.
 */
const VARLOCK_CLIENT_INIT_MODULE_SPECIFIER = 'virtual:varlock-client-init';
const VARLOCK_CLIENT_INIT_MODULE_ID = `\0${VARLOCK_CLIENT_INIT_MODULE_SPECIFIER}`;
/**
 * A client init global, read by the varlock runtime module that relies on it.
 * Any other module mentioning it just gains a harmless import of the init module.
 */
const CLIENT_INIT_GLOBAL_MARKER = '__varlockThrowOnMissingKeys';
const ESM_SCRIPT_EXTS = ['js', 'mjs', 'ts', 'mts', 'jsx', 'tsx'];

/**
 * The statement in react-server-dom-*-server.*.development.js that installs React's dev-only
 * RSC console replay wrapper: `"object" === typeof console && null !== console &&
 * (patchConsole(console, "assert"), ..., patchConsole(console, "warn"));` (see `transform`)
 */
const RSC_CONSOLE_REPLAY_RE = /patchConsole\(console,\s*["']assert["']\)/;

/** varlock-owned vars that must be real env vars, never vite `define` entries */
const RESERVED_DEFINE_KEYS = [
  '_VARLOCK_ENV_KEY',
  'process.env._VARLOCK_ENV_KEY',
  '__VARLOCK_ENV',
  'process.env.__VARLOCK_ENV',
];

export function varlockVitePlugin(
  vitePluginOptions?: VarlockVitePluginOptions,
): any {
  // attributes later loads to the integration - not worth re-resolving for
  if (vitePluginOptions?.integrationTelemetry) {
    activeIntegrationTelemetry = vitePluginOptions.integrationTelemetry;
  }

  // Resolved at build time. These start from the passed options but may be
  // overridden by SvelteKit+Cloudflare auto-detection in `configResolved`
  // (see below). They're read lazily by `buildInitModuleCode()`, which runs
  // when the virtual init module is loaded — always after `configResolved`.
  let resolvedSsrEntryCode = vitePluginOptions?.ssrEntryCode;
  let resolvedIsCloudflareTarget = vitePluginOptions?.isCloudflareTarget ?? false;

  // What this instance's `config` hook loaded. The module-level state holds
  // whatever was loaded last, which can belong to another project when several
  // vite servers run in one process (e.g. Vitest projects).
  let loaded = snapshotLoadedConfig();

  // Build the virtual init module content. This module is imported by SSR
  // entry points and evaluates before any user code because it has no
  // transitive dependencies on user modules.
  function buildInitModuleCode(environmentName?: string) {
    return buildInitCode({
      ssrInjectMode: vitePluginOptions?.ssrInjectMode,
      ssrEntryCode: resolvedSsrEntryCode,
      isCloudflareTarget: resolvedIsCloudflareTarget,
      environmentName,
    }, loaded);
  }

  // Auto-detect SvelteKit deploying to Cloudflare Workers and wire up the edge
  // env-loader so users don't need a separate import. SvelteKit resolves its
  // config (from `svelte.config.js` OR inline `sveltekit({ adapter })`) and
  // exposes it on the `vite-plugin-sveltekit-setup` plugin's `api.options`, so
  // this one check covers both config layouts. The Cloudflare-specific injected
  // code lives in `@varlock/cloudflare-integration` and is pulled in lazily via
  // a runtime dynamic import. CF deployers already have it installed (it ships
  // `varlock-wrangler`); it is intentionally NOT declared as a (peer)dependency
  // here because cloudflare-integration depends on vite-integration, and the
  // back-edge would create a build/typecheck cycle. We skip this when the
  // consumer already supplied
  // `ssrEntryCode` (e.g. the astro integration or the legacy
  // `varlockSvelteKitCloudflarePlugin`) so we never double-inject.
  async function detectSvelteKitCloudflareTarget(config: { command?: string, plugins?: ReadonlyArray<any> }) {
    if (resolvedSsrEntryCode) return;
    // `vite dev` runs SvelteKit's SSR in Node, where varlock's normal flow loads
    // the env. adapter-cloudflare 8 emulates `cloudflare:workers` there with
    // wrangler's platform proxy, whose env has no `__VARLOCK_ENV` binding, so the
    // loader would throw. `vite preview` also reports 'serve' but runs the built
    // output, so the loader only matters for builds.
    if (config.command === 'serve') return;

    // SvelteKit's setup plugin (`vite-plugin-sveltekit-setup`) exposes the
    // resolved config via `api.options`. SvelteKit 2 nests it under `kit`,
    // which is distinctive enough to match structurally. SvelteKit 3 flattened
    // it, and a bare `api.options.adapter` is too generic (another plugin could
    // expose one and shadow SvelteKit's), so that shape also requires the
    // setup plugin's name.
    const getAdapter = (p: any) => p?.api?.options?.kit?.adapter
      ?? (p?.name === 'vite-plugin-sveltekit-setup' ? p?.api?.options?.adapter : undefined);
    const sveltekitSetup = config.plugins?.find((p) => getAdapter(p));
    if (!sveltekitSetup) return;

    const adapterName: string | undefined = getAdapter(sveltekitSetup).name;
    // `adapter-auto` keeps its own name even when it resolves to Cloudflare in
    // CF's CI, so fall back to the platform env vars CF sets at build time.
    const isCloudflare = adapterName === '@sveltejs/adapter-cloudflare'
      || (adapterName === '@sveltejs/adapter-auto' && !!(process.env.CF_PAGES || process.env.WORKERS_CI));
    if (!isCloudflare) return;

    try {
      // Variable specifier + cast: keeps this a runtime-only dynamic import so
      // typecheck/bundling don't require the (optional) package to be present.
      const cfEntryCodeModule = '@varlock/cloudflare-integration/ssr-entry-code';
      const { CLOUDFLARE_SSR_ENTRY_CODE } = await import(cfEntryCodeModule) as { CLOUDFLARE_SSR_ENTRY_CODE: string };
      resolvedSsrEntryCode = [CLOUDFLARE_SSR_ENTRY_CODE];
      resolvedIsCloudflareTarget = true;
      debug('detected SvelteKit + Cloudflare adapter — injecting edge env loader');
      // Surface the auto-detection so it isn't silent magic in the build output.
      if (!cfDetectNoticeLogged) {
        cfDetectNoticeLogged = true;
        console.log('\x1b[36m🔒 [varlock] detected @sveltejs/adapter-cloudflare — injecting the Cloudflare Workers env loader into the SSR entry\x1b[0m');
      }
    } catch {
      throw new Error(
        '[varlock] SvelteKit deploying to Cloudflare requires @varlock/cloudflare-integration.\n'
        + 'Install it alongside @varlock/vite-integration: npm install @varlock/cloudflare-integration',
      );
    }
  }

  /** statements that set up the varlock runtime in client (browser) code */
  function buildClientInitCode(isDev: boolean) {
    const lines = ['globalThis.__varlockThrowOnMissingKeys = true;'];
    if (isDev) {
      lines.push(`globalThis.__varlockValidKeys = ${JSON.stringify(Object.keys(loaded.env?.config || {}))};`);
    }
    lines.push(`globalThis.__varlockPublicDynamicKeys = ${JSON.stringify(loaded.publicDynamicKeys)};`);
    return lines;
  }

  const lifecyclePlugin = {
    name: 'varlock-dev-key-lifecycle',
    enforce: 'pre',
    config(_config, env) {
      // `vite preview` also reports `command: 'serve'`, but it runs a finished
      // build that was encrypted with a real key. Minting there would only turn
      // the clear "key is not set" runtime error into an opaque decrypt failure.
      if (env.command === 'serve' && !env.isPreview) {
        ensureDevEncryptionKey(vitePluginOptions?.rootDir);
      }
    },
  } satisfies Plugin;

  const mainPlugin = {
    name: 'inject-varlock-config',
    enforce: 'post',

    resolveId(id) {
      if (id === VARLOCK_INIT_MODULE_ID) return id;
      if (id === VARLOCK_CLIENT_INIT_MODULE_SPECIFIER) return VARLOCK_CLIENT_INIT_MODULE_ID;
    },
    load(id) {
      if (id === VARLOCK_INIT_MODULE_ID) {
        // `this.environment` exists in vite 6+ (environments API)
        return buildInitModuleCode(this.environment?.name);
      }
      if (id === VARLOCK_CLIENT_INIT_MODULE_ID) {
        const isDevEnv = this.environment ? this.environment.mode === 'dev' : isDevCommand;
        return buildClientInitCode(isDevEnv).join('\n');
      }
    },

    // hook to modify config before it is resolved
    async config(config, env) {
      debug('vite plugin - config fn called, loadCount =', loadCount, 'command =', env.command);

      // warn if the user has set envDir - varlock ignores this option
      // and instead reads env files from cwd (or the path configured in package.json)
      if (config.envDir) {
        console.warn(`
[varlock] ⚠️  The \`envDir\` Vite option is not supported by varlock.
To load .env files from a custom directory, set \`varlock.loadPath\` in your \`package.json\`:

  {
    "varlock": {
      "loadPath": "./your-env-dir/"
    }
  }

See https://varlock.dev/integrations/vite/ for more details.
`);
      }

      // These vars must exist as real environment variables at build/run time.
      // Setting them via vite `define` only inlines a literal into the bundle,
      // which never reaches the code that reads `process.env` at runtime.
      const badDefines = Object.keys(config.define ?? {}).filter((k) => RESERVED_DEFINE_KEYS.includes(k));
      if (badDefines.length && !reservedDefineWarningLogged) {
        reservedDefineWarningLogged = true;
        console.warn(
          `\x1b[33m[varlock] ⚠️  ${badDefines.join(', ')} set via vite \`define\`. These are reserved varlock env vars `
          + 'and must be set as real environment variables, not `define` entries. The encryption key is never baked '
          + 'into the build.\nSee https://varlock.dev/guides/encrypted-deployments/\x1b[0m',
        );
      }

      // SvelteKit never serves an index.html, and warns about any plugin that
      // defines `transformIndexHtml` (checked in its `configResolved`, which runs
      // before ours), so drop the hook entirely when SvelteKit is present.
      // `sveltekit()` returns a promise, so the raw plugin list must be awaited.
      if (await hasSvelteKitPlugin(config.plugins)) {
        delete (mainPlugin as Partial<typeof mainPlugin>).transformIndexHtml;
      }

      isDevCommand = env.command === 'serve';
      if (env.command === 'build') {
        process.env.__VARLOCK_EXECUTION_PHASE = 'build';
      } else {
        delete process.env.__VARLOCK_EXECUTION_PHASE;
      }

      // Determine the project root for the current Vite/Vitest project.
      // In monorepo setups with Vitest workspace projects, config.root
      // points to the child package directory rather than the monorepo root
      // where process.cwd() points. We need to reload varlock from the
      // correct directory so it can find .env.schema and .env files.
      // An integration can override this via `rootDir` when its framework
      // points vite's `root` at a source subdirectory instead of the project
      // root (e.g. Nuxt 4, whose `root` is the `app/` srcDir).
      // Vite fills in its default root, the cwd, only after this hook.
      const projectRoot = path.resolve(vitePluginOptions?.rootDir ?? config.root ?? process.cwd());
      // Compare against where the config was actually loaded from, not cwd —
      // an integration may already have reloaded from `projectRoot` before this
      // hook ran (see `buildVarlockSsrInitCode`), and cwd is not the project
      // root when a framework CLI is pointed elsewhere (`nuxt build --cwd`).
      const rootDiffersFromLoaded = projectRoot !== loadedConfigDir;

      // On a dev restart this module stays cached, so only this hook can
      // reload - but only when the env is actually stale (an env file changed
      // or the last load failed). A restart for any other reason (a config-only
      // reload) keeps the snapshot that config was evaluated against.
      if (rootDiffersFromLoaded) {
        reloadConfig(projectRoot);
      } else if (isDevCommand) {
        ensureVarlockEnvFresh(projectRoot);
      }
      loaded = snapshotLoadedConfig();

      // we do not want to inject via config.define - instead we use @rollup/plugin-replace

      const hasCfPlugin = config.plugins?.flat().some((p: any) => p?.name?.includes('cloudflare'));

      if (!loaded.isValid) {
        if (isDevCommand) {
          // adjust vite's setting so it doesnt bury the error messages
          config.clearScreen = false;
        } else {
          console.error('\n[varlock] config is invalid — cannot proceed with build\n');
          process.exit(1);
        }
      }

      if (!hasCfPlugin) {
        // Keep the `cloudflare:workers` runtime import that the SvelteKit+Cloudflare
        // env loader injects into the SSR entry (see configResolved). The adapter
        // isn't resolvable this early, so we add it whenever the CF Vite plugin is
        // absent — it's inert unless something actually imports the specifier
        // (Rollup only externalizes specifiers that appear in the module graph).
        // When the CF Vite plugin IS present (non-SvelteKit CF setups) it manages
        // `cloudflare:*` externals itself, so we stay out of its way. Returned as a
        // partial config so Vite's mergeConfig folds it into any existing externals.
        return { build: { rollupOptions: { external: ['cloudflare:workers'] } } };
      }
    },
    // vite 6+: per-environment config
    configEnvironment(name, config, env) {
      // Server environments that bundle all their deps in dev (e.g. workerd via
      // the Cloudflare vite plugin, which SvelteKit's Cloudflare adapter uses)
      // run dep discovery. Without this, varlock's runtime entrypoints are only
      // discovered on the first request, and the re-optimize + reload that
      // follows fails that request. `varlock/init` is imported by the SSR init
      // module, `varlock/env` by app code.
      if (env.command !== 'serve' || name === 'client') return;
      if (config.resolve?.noExternal !== true || config.optimizeDeps?.noDiscovery) return;
      return { optimizeDeps: { include: ['varlock/init', 'varlock/env'] } };
    },
    // hook to observe/modify config after it is resolved
    async configResolved(config) {
      debug('vite plugin - configResolved fn called');

      await detectSvelteKitCloudflareTarget(config);

      const { env } = loaded;
      if (!env) return;
      // inject all .env files that varlock loaded into `configFileDependencies`
      // so that vite will watch them and reload if they change
      for (const varlockSource of env.sources) {
        if (!varlockSource.enabled) continue;
        if (env.basePath && varlockSource.path) {
          const absPath = path.resolve(env.basePath, varlockSource.path);
          if (isExistingNonRegularFile(absPath)) {
            warnNonRegularSourceOnce(absPath, env.basePath);
            continue;
          }
          config.configFileDependencies.push(absPath);
        }
      }
    },
    // hook to configure vite dev server
    async configureServer(server) {
      debug('vite plugin - configureServer fn called');

      // Always register middleware — check loaded.isValid dynamically on each
      // request so the error page appears/disappears as config is fixed/broken
      server.middlewares.use((req, res, next) => {
        if (loaded.isValid) return next();
        // skip HMR websocket and vite internal requests
        if (req.url?.startsWith('/@')) return next();

        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(buildErrorPageHtml(loaded.lastError));
      });
    },

    transform(code, id, options) {
      // replace build-time ENV.x references
      let magicString = loaded.replacerFn(this, code, id);

      // Detect dev vs build.
      // Use the environment API (vite 6+), falling back to command check (vite 5).
      const isDevEnv = this.environment ? this.environment.mode === 'dev' : isDevCommand;

      // Detect if this module is an entry point so we can inject varlock init.
      // For regular files: try isEntry (build mode), fall back to moduleIds[0] (dev).
      // For virtual modules: check ssrEntryModuleIds from integrations (e.g. CF plugin).
      const fileExt = id.split('?')[0].split('#')[0].split('.').pop() || '';
      let isEntry = false;
      if (SUPPORTED_FILES.includes(fileExt)) {
        try {
          const moduleInfo = this.getModuleInfo(id);
          if (moduleInfo?.isEntry) isEntry = true;
        } catch {
          // vite 6 throws "isEntry property of ModuleInfo is not supported" in dev
        }
        // The moduleIds[0] heuristic is only for dev, where isEntry is
        // unavailable. During builds isEntry is authoritative — and under
        // rolldown's parallel transforms, moduleIds[0] is timing-dependent and
        // can misfire, injecting the init module into an arbitrary module
        // (e.g. react-dom's CJS internals, where its top-level await then
        // breaks require() paths — see issue #893).
        if (!isEntry && isDevEnv) {
          const moduleIds = Array.from(this.getModuleIds());
          if (moduleIds[0] === id) isEntry = true;
        }
      }
      if (vitePluginOptions?.ssrEntryModuleIds?.includes(id)) isEntry = true;

      // When the build input is an HTML file (a standard SPA), the HTML module is
      // the entry and the scripts it loads are not, so none of them passes the
      // check above. Vite turns the HTML into a JS module that imports those
      // scripts, so import the client init from it, ahead of everything else.
      // (In dev the HTML is never transformed; the first-module check covers it.)
      if (!isEntry && !isDevEnv && !options?.ssr && fileExt === 'html') {
        let isHtmlEntry = false;
        try {
          isHtmlEntry = !!this.getModuleInfo(id)?.isEntry;
        } catch {
          // ignore - see above
        }
        if (isHtmlEntry) {
          debug(`detected html entry: ${id}`);
          magicString ||= new MagicString(code);
          magicString.prepend(`import '${VARLOCK_CLIENT_INIT_MODULE_SPECIFIER}';\n`);
        }
      }

      // Entry injection alone does not guarantee order in builds: custom chunking
      // (e.g. `manualChunks`) can move a module that reads ENV at load time into
      // a chunk that evaluates before the entry chunk's body. So the varlock
      // runtime module that reads the init globals also imports the init module,
      // making it a dependency of every ENV read. Matched on the code because
      // that module lives in a hashed chunk of the varlock package. (Dev serves
      // unbundled ESM, where the entry import already runs first.) CommonJS is
      // skipped, since an ESM import would break it.
      if (
        !isDevEnv && !options?.ssr && id !== VARLOCK_CLIENT_INIT_MODULE_ID
        && ESM_SCRIPT_EXTS.includes(fileExt) && code.includes(CLIENT_INIT_GLOBAL_MARKER)
      ) {
        debug(`importing client init from varlock runtime: ${id}`);
        magicString ||= new MagicString(code);
        magicString.prepend(`import '${VARLOCK_CLIENT_INIT_MODULE_SPECIFIER}';\n`);
      }

      // React's dev-only RSC console replay (react-server-dom-*-server.*.development.js) wraps
      // every console method when it loads and serializes the ORIGINAL call args into the
      // flight stream, so the browser devtools can show server logs. It loads after our init
      // module, so its wrapper sits outside our redacting one and sees raw secrets, which then
      // land in the RSC payload (and get caught by response leak detection, truncating the
      // page). Re-patching right after React installs its wrapper puts ours back on the
      // outside, the same way the Next.js integration re-patches in every server file.
      //
      // The re-patch goes right after the installing statement, inside React's module body,
      // not at the end of the module: in dev the body is served from the pre-bundled deps
      // cache wrapped in a lazy `require_*` factory, so it only runs when some entry calls the
      // factory, possibly from a different chunk and long after this module evaluated.
      // Matched on the code rather than the id for the same reason.
      const replayMatch = options?.ssr ? RSC_CONSOLE_REPLAY_RE.exec(code) : null;
      if (replayMatch) {
        debug(`re-patching console after RSC dev console replay in: ${id}`);
        // the match sits inside a single `cond && (patchConsole(...), ...);` expression
        // statement whose only `;` is its terminator
        const statementEnd = code.indexOf(';', replayMatch.index);
        const insertAt = statementEnd === -1 ? code.length : statementEnd + 1;
        magicString ||= new MagicString(code);
        magicString.appendRight(insertAt, '\nif(globalThis.__varlockPatchConsole)globalThis.__varlockPatchConsole();\n');
      }

      if (isEntry) {
        debug(`detected entry: ${id}`);

        const injectCode = ['// INJECTED BY @varlock/vite-integration ----'];

        if (options?.ssr) {
          // SSR entry: import the virtual init module. It has no transitive deps
          // on user code so the bundler evaluates it first — ensuring
          // initVarlockEnv() runs before any user modules.
          injectCode.push(`import '${VARLOCK_INIT_MODULE_ID}';`);
        } else {
          // Client entry: same approach as SSR. Setting the globals inline at
          // the top of the entry would run them only after all of the entry's
          // imports have evaluated, too late for modules reading ENV on load.
          injectCode.push(`import '${VARLOCK_CLIENT_INIT_MODULE_SPECIFIER}';`);
        }

        injectCode.push('// -------- ');

        magicString ||= new MagicString(code);
        magicString.prepend(`${injectCode.join('\n')}\n`);
      }

      if (!magicString) return null;
      return {
        code: magicString.toString(),
        map: magicString.generateMap({ source: code, includeContent: true, hires: true }),
      };
    },
    renderChunk(code, chunk) {
      // Not 100% positive this is necessary if we've already replaced in transform
      // but the rollup-plugin-define we used as a reference did it, so we'll keep it

      // replace build-time ENV.x references
      const magicString = loaded.replacerFn(this, code, chunk.fileName);

      if (!magicString) return null;
      return {
        code: magicString.toString(),
        map: magicString.generateMap({ source: code, includeContent: true, hires: true }),
      };
    },

    // this enables replacing %ENV.xxx% constants in html entry-point files
    // see https://vite.dev/guide/env-and-mode.html#html-constant-replacement
    transformIndexHtml(html) {
      const { env, isValid, lastError } = loaded;
      debug('transformIndexHtml called, isValid =', isValid);
      if (!isValid) {
        return buildErrorPageHtml(lastError);
      }

      //! Note on vite's built-in html constant replacement
      // when using config.define, any import.meta.env.XXX replacements
      // would be automatically added as constant replacements (%XXX%)
      const replacedHtml = html.replace(
        // look for "%ENV.xxx%"
        /%ENV\.([a-zA-Z_][a-zA-Z0-9._]*)%/g,
        (_fullMatch, itemKey) => {
          if (!env.config[itemKey]) {
            throw new Error(`Config item \`${itemKey}\` does not exist`);
          } else if (env.config[itemKey].isSensitive) {
            // sensitive items are dynamic (not inlineable) by default, but the reason that
            // matters to the user here is the secrecy one - lead with that
            throw new Error(`Config item \`${itemKey}\` is sensitive and cannot be used in html replacements`);
          } else if (env.config[itemKey].isDynamic) {
            throw new Error(`Config item \`${itemKey}\` is dynamic (runtime-resolved) and cannot be used in html replacements`);
          } else {
            // undefined will be turned into empty string in html replacements
            return env.config[itemKey].value ?? '';
          }
        },
      );

      return replacedHtml;
    },
  } satisfies Plugin;

  return [lifecyclePlugin, mainPlugin];
}
