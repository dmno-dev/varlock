import {
  describe, beforeAll, afterAll,
} from 'vitest';
import { FrameworkTestEnv } from '../../harness/index';

export function defineAstroTests(astroVersion: number, testDir: string, opts: { portBase: number }) {
  let nodeAdapterVersion = '^9';
  if (astroVersion >= 7) nodeAdapterVersion = '^11';
  else if (astroVersion >= 6) nodeAdapterVersion = '^10';
  let nextPort = opts.portBase;
  const port = () => nextPort++;

  describe(`Astro v${astroVersion}`, () => {
    const astroEnv = new FrameworkTestEnv({
      testDir,
      framework: `astro-v${astroVersion}`,
      packageManager: 'pnpm',
      dependencies: {
        astro: `^${astroVersion}`,
        varlock: 'will-be-replaced',
        '@varlock/astro-integration': 'will-be-replaced',
        '@astrojs/node': nodeAdapterVersion,
      },
      templateFiles: {
        '.env.schema': 'schemas/.env.schema',
        '.env.dev': 'schemas/.env.dev',
        '.env.prod': 'schemas/.env.prod',
      },
    });

    beforeAll(() => astroEnv.setup(), 180_000);
    afterAll(() => astroEnv.teardown());

    // ---- Static output mode ----

    describe('static output', () => {
      astroEnv.describeScenario('basic page', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
        },
        fileAssertions: [
          {
            description: 'env vars are injected into output',
            fileGlob: 'dist/**/*.html',
            shouldContain: [
              'public-var-value',
              'unprefixed-public-var',
              'env-specific-var--dev',
              'sensitive-var-available',
            ],
            shouldNotContain: ['super-secret-value'],
          },
        ],
        outputAssertions: [
          {
            description: 'secret is redacted from stdout',
            shouldContain: ['secret-log-test:'],
            shouldNotContain: ['super-secret-value'],
          },
        ],
      });

      astroEnv.describeScenario('env-specific vars use prod environment', {
        command: 'astro build',
        env: { APP_ENV: 'prod' },
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
        },
        fileAssertions: [
          {
            description: 'prod-specific value is present (APP_ENV=prod)',
            fileGlob: 'dist/**/*.html',
            shouldContain: ['env-specific-var--prod'],
            shouldNotContain: ['env-specific-var--dev', 'env-specific-var--default'],
          },
        ],
      });

      astroEnv.describeScenario('leaky static page', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/leaky-page.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
        },
        expectSuccess: false,
        outputAssertions: [
          {
            description: 'output contains leak detection message',
            shouldContain: ['DETECTED LEAKED SENSITIVE CONFIG'],
          },
        ],
      });

      astroEnv.describeScenario('leaky client script', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/leaky-client-script.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
        },
        expectSuccess: false,
        outputAssertions: [
          {
            description: 'output contains leak detection message',
            shouldContain: ['DETECTED LEAKED SENSITIVE CONFIG'],
          },
        ],
      });

      astroEnv.describeScenario('empty optional sensitive var', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/empty-secret-page.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
          '.env.schema': 'schemas/.env.schema.empty-secret',
        },
        fileAssertions: [
          {
            description: 'public var is still injected',
            fileGlob: 'dist/**/*.html',
            shouldContain: ['public-var-value'],
          },
          {
            description: 'empty secret is handled correctly',
            fileGlob: 'dist/**/*.html',
            shouldContain: ['empty-is-undefined:true'],
          },
        ],
      });

      astroEnv.describeScenario('non-existent var access fails build', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/bad-var-page.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
        },
        expectSuccess: false,
        outputAssertions: [
          {
            description: 'error mentions non-existent var',
            shouldContain: ['THIS_VAR_DOES_NOT_EXIST'],
          },
        ],
      });

      astroEnv.describeScenario('env vars accessible in astro config', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/env-in-config-page.astro',
          'astro.config.mts': 'configs/astro.config.env-check.mts',
        },
        fileAssertions: [
          {
            description: 'config env var is verified',
            fileGlob: 'dist/**/*.html',
            shouldContain: ['config-env-ok'],
          },
        ],
      });

      astroEnv.describeScenario('invalid schema causes build failure', {
        command: 'astro build',
        expectSuccess: false,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.static.mts',
          '.env.schema': 'schemas/.env.schema.invalid',
        },
        outputAssertions: [
          {
            description: 'build output indicates config validation failure',
            shouldContain: ['Configuration is currently invalid', 'MISSING_REQUIRED_VAR'],
          },
        ],
      });
    });

    // ---- Server output mode (SSR with dev server) ----

    describe('server output', () => {
      astroEnv.describeDevScenario('basic SSR page', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/server-basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            path: '/',
            bodyAssertions: {
              shouldContain: [
                'public-var-value',
                'unprefixed-public-var',
                'env-specific-var--dev',
                'sensitive-var-available',
              ],
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'sensitive value is redacted in console output',
            shouldContain: ['secret-log-test:'],
            shouldNotContain: ['super-secret-value'],
          },
        ],
      });

      // `@encryptInjectedEnv` with no key: the vite plugin (pushed into astro's
      // vite config as a plugin array) must still register and mint a temporary
      // key in its early config hook, and the page must keep serving. Astro's
      // dev server evaluates pages in-process against the config-time env, so
      // the resolved-env blob itself is only exercised by `astro build`.
      astroEnv.describeDevScenario('SSR page with @encryptInjectedEnv and no key', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        env: { DEBUG: 'varlock:vite-integration' },
        templateFiles: {
          'src/pages/index.astro': 'pages/server-basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.resolved-env.mts',
          '.env.schema': {
            path: 'schemas/.env.schema',
            prepend: '# @encryptInjectedEnv\n',
          },
        },
        requests: [
          {
            path: '/',
            bodyAssertions: {
              shouldContain: [
                'public-var-value',
                'env-specific-var--dev',
                'sensitive-var-available',
              ],
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'dev key is minted through the plugin array and nothing errors',
            shouldContain: ['minted ephemeral _VARLOCK_ENV_KEY for local dev'],
            shouldNotContain: ['_VARLOCK_ENV_KEY is not set', 'unable to authenticate data'],
          },
        ],
      });

      astroEnv.describeDevScenario('leaky SSR page', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/leaky-server-page.astro',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            // Astro commits response headers (status 200) before the body is
            // written, so we can't override the status code. The important
            // thing is the leaked secret is stripped from the response body.
            path: '/',
            bodyAssertions: {
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'leak detection message appears',
            shouldContain: ['DETECTED LEAKED SENSITIVE CONFIG'],
          },
        ],
      });

      astroEnv.describeDevScenario('API endpoint', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'src/pages/api/health.ts': 'pages/api-endpoint.ts',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            path: '/api/health',
            bodyAssertions: {
              shouldContain: [
                'public_var::public-var-value',
                'has_secret::yes',
                'toplevel_has_secret::yes',
              ],
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
      });

      astroEnv.describeDevScenario('dynamic public env endpoint', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            path: '/__varlock/public-env',
            bodyAssertions: {
              shouldContain: ['"PUBLIC_DYNAMIC_VAR":"public-dynamic-var--dev"'],
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
      });

      astroEnv.describeDevScenario('dynamic public env endpoint - custom path', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.custom-public-path.mts',
        },
        requests: [
          {
            path: '/api/public-env',
            bodyAssertions: {
              shouldContain: ['"PUBLIC_DYNAMIC_VAR":"public-dynamic-var--dev"'],
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
      });

      astroEnv.describeDevScenario('leaky API endpoint', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'src/pages/api/leak.ts': 'pages/leaky-api-endpoint.ts',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            path: '/api/leak',
            expectedStatus: 500,
            bodyAssertions: {
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'leak detection message appears',
            shouldContain: ['DETECTED LEAKED SENSITIVE CONFIG'],
          },
        ],
      });

      astroEnv.describeDevScenario('dynamic public env endpoint - disabled', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.no-public-endpoint.mts',
        },
        requests: [
          {
            path: '/__varlock/public-env',
            expectedStatus: 404,
          },
        ],
      });

      astroEnv.describeDevScenario('dynamic public env endpoint - auto disabled when none exist', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.mts',
          '.env.schema': 'schemas/.env.schema.no-public-dynamic',
        },
        requests: [
          {
            path: '/__varlock/public-env',
            expectedStatus: 404,
          },
        ],
      });

      astroEnv.describeDevScenario('non-existent var access in API endpoint', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/basic-page.astro',
          'src/pages/api/bad.ts': 'pages/bad-var-api-endpoint.ts',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            path: '/api/bad',
            expectedStatus: 500,
            bodyAssertions: {
              shouldNotContain: ['THIS_VAR_DOES_NOT_EXIST'],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'error mentions non-existent var',
            shouldContain: ['THIS_VAR_DOES_NOT_EXIST'],
          },
        ],
      });

      // Env reload works in real usage — confirmed manually and via standalone
      // node scripts. But chokidar inside Astro's dev server (spawned as a
      // child process) never fires change events when writeFileSync is called
      // from a vitest worker, regardless of watcher backend (FSEvents, native
      // fs.watch, or polling). The Vite env reload test doesn't have this
      // problem because Vite reloads config in-place without a server restart.
      // This appears to be a vitest + Astro-specific interaction issue.
      astroEnv.describeDevScenario('env reload on .env file change', {
        skip: true,
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 30_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/server-basic-page.astro',
          'astro.config.mts': 'configs/astro.config.server.mts',
        },
        requests: [
          {
            path: '/',
            bodyAssertions: {
              shouldContain: ['public-var:public-var-value'],
            },
          },
          {
            path: '/',
            fileEditDelay: 5_000,
            fileEdits: {
              '.env.schema': [
                '# @defaultSensitive=false @defaultRequired=infer',
                '# @generateTypes(lang="ts", path="env.d.ts")',
                '# @currentEnv=$APP_ENV',
                '# ---',
                '',
                '# @type=enum(dev, preview, prod, test)',
                'APP_ENV=dev',
                '',
                'PUBLIC_VAR=updated-public-value',
                'UNPREFIXED_PUBLIC=unprefixed-public-var',
                'ENV_SPECIFIC_VAR=env-specific-var--default',
                '',
                '# @sensitive',
                'SENSITIVE_VAR=super-secret-value',
              ].join('\n'),
            },
            bodyAssertions: {
              shouldContain: ['public-var:updated-public-value'],
              shouldNotContain: ['public-var:public-var-value'],
            },
          },
        ],
      });

      // Note: unlike Vite, Astro's dev server exits entirely when config is
      // invalid (initVarlockEnv fails during config loading), so we cannot test
      // dev server recovery from invalid config. The static build failure case
      // is covered above in "invalid schema causes build failure".
    });
  });

  // ---- Cloudflare adapter (@astrojs/cloudflare) ----
  // @astrojs/cloudflare v14 requires Astro v7, so this suite is v7+ only.
  // It runs SSR in workerd via @cloudflare/vite-plugin and relies on
  // @varlock/cloudflare-integration to inject env into the worker.
  if (astroVersion >= 7) {
    describe(`Astro v${astroVersion} — Cloudflare adapter`, () => {
      const cfEnv = new FrameworkTestEnv({
        testDir,
        framework: `astro-v${astroVersion}-cloudflare`,
        packageManager: 'pnpm',
        dependencies: {
          astro: `^${astroVersion}`,
          varlock: 'will-be-replaced',
          '@varlock/astro-integration': 'will-be-replaced',
          '@varlock/cloudflare-integration': 'will-be-replaced',
          '@astrojs/cloudflare': '^14',
          '@astrojs/react': '^6',
          react: '^19',
          'react-dom': '^19',
          wrangler: '^4',
        },
        overrides: {
          punycode: 'npm:punycode@^2.3.1',
        },
        templateFiles: {
          '.env.schema': 'schemas/.env.schema',
          '.env.dev': 'schemas/.env.dev',
          '.env.prod': 'schemas/.env.prod',
        },
      });

      beforeAll(() => cfEnv.setup(), 180_000);
      afterAll(() => cfEnv.teardown());

      // Regression test for https://github.com/dmno-dev/varlock/issues/893 —
      // static output + CF adapter + a CJS dep (react-dom) in the prerender
      // build must not get the TLA-containing varlock-ssr-init module injected
      // into a require()-reachable module (Rolldown rejects it with REQUIRE_TLA).
      cfEnv.describeScenario('static output with react component', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/react-page.astro',
          'src/components/ReactHello.tsx': 'components/ReactHello.tsx',
          'astro.config.mts': 'configs/astro.config.cloudflare-static.mts',
          'wrangler.jsonc': 'configs/wrangler.jsonc',
        },
        expectSuccess: true,
        fileAssertions: [
          {
            description: 'env vars are injected into static output',
            fileGlob: 'dist/**/*.html',
            shouldContain: [
              // react inserts a `<!-- -->` separator between text nodes,
              // so the label and value are asserted separately
              'react-says:',
              'public-var-value',
              'sensitive-var-available',
            ],
            shouldNotContain: ['super-secret-value'],
          },
        ],
      });

      // A production-representative CF build: `output: 'server'` with one
      // prerendered page and one on-demand SSR page. This exercises both env
      // paths in a single build — the build-time prerender worker (env baked in,
      // no bindings loader) and the deployed SSR worker (runtime bindings loader,
      // no baked env) — and asserts they don't cross-contaminate.
      cfEnv.describeScenario('server output with a prerendered page', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/server-basic-page.astro',
          'src/pages/prerendered.astro': 'pages/prerendered-page.astro',
          'astro.config.mts': 'configs/astro.config.cloudflare.mts',
          'wrangler.jsonc': 'configs/wrangler.jsonc',
        },
        expectSuccess: true,
        fileAssertions: [
          {
            description: 'prerendered page is rendered at build time with env',
            fileGlob: 'dist/client/**/*.html',
            shouldContain: ['public-var-value', 'sensitive-var-available'],
            shouldNotContain: ['super-secret-value'],
          },
          {
            // The deployed SSR worker must load env from Cloudflare bindings at
            // runtime (varlock's dynamic `cloudflare:workers` loader is present)
            // and must NOT bake the resolved secret into the artifact.
            description: 'SSR worker uses the runtime bindings loader, not baked env',
            filePath: 'dist/server/entry.mjs',
            shouldContain: ['__VARLOCK_ENV_CHUNKS'],
            shouldNotContain: ['super-secret-value'],
          },
          {
            description: 'no resolved secret is baked anywhere in the deployed worker',
            fileGlob: 'dist/server/**/*.mjs',
            shouldNotContain: ['super-secret-value'],
          },
        ],
        outputAssertions: [
          {
            description: 'secret is redacted from prerender stdout',
            shouldContain: ['secret-log-test:'],
            shouldNotContain: ['super-secret-value'],
          },
        ],
      });

      // Leak protection must run inside the build-time prerender worker (which
      // now has env baked in): a prerendered page that leaks a sensitive value
      // fails the build.
      cfEnv.describeScenario('leaky prerendered page fails the build', {
        command: 'astro build',
        templateFiles: {
          'src/pages/index.astro': 'pages/leaky-prerendered-page.astro',
          'astro.config.mts': 'configs/astro.config.cloudflare.mts',
          'wrangler.jsonc': 'configs/wrangler.jsonc',
        },
        expectSuccess: false,
        outputAssertions: [
          {
            description: 'output contains leak detection message',
            shouldContain: ['DETECTED LEAKED SENSITIVE CONFIG'],
          },
        ],
      });

      cfEnv.describeDevScenario('SSR + env injection via worker bindings', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 60_000,
        timeout: 120_000,
        templateFiles: {
          'src/pages/index.astro': 'pages/server-basic-page.astro',
          'src/pages/api/health.ts': 'pages/api-endpoint.ts',
          'astro.config.mts': 'configs/astro.config.cloudflare.mts',
          // @astrojs/cloudflare runs SSR in workerd and requires a wrangler config.
          'wrangler.jsonc': 'configs/wrangler.jsonc',
        },
        requests: [
          {
            path: '/',
            bodyAssertions: {
              shouldContain: [
                'public-var-value',
                'unprefixed-public-var',
                'env-specific-var--dev',
                'sensitive-var-available',
              ],
              shouldNotContain: ['super-secret-value'],
            },
          },
          {
            path: '/api/health',
            bodyAssertions: {
              shouldContain: [
                'public_var::public-var-value',
                'has_secret::yes',
                'toplevel_has_secret::yes',
              ],
              shouldNotContain: ['super-secret-value'],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'sensitive value is redacted in console output',
            shouldContain: ['secret-log-test:'],
            shouldNotContain: ['super-secret-value'],
          },
          {
            // varlock disables wrangler's redundant .env auto-loading and prints
            // its own notice in place of "Using secrets defined in .env".
            description: 'wrangler .env auto-load message is replaced by a varlock notice',
            shouldContain: ['injecting resolved env into the Cloudflare worker'],
            shouldNotContain: ['Using secrets defined in .env'],
          },
        ],
      });
    });

    // @astrojs/cloudflare v15 configures the Worker from `cloudflare.config.ts` (`cf` 1.0) and
    // calls `cloudflare()` from `@cloudflare/vite-plugin` v2 itself, so `varlockEnv()` declares
    // the env bindings there and `varlock-cf` deploys.
    describe(`Astro v${astroVersion} — Cloudflare adapter 15 (cf CLI)`, () => {
      const cf15Env = new FrameworkTestEnv({
        testDir,
        framework: `astro-v${astroVersion}-cloudflare-15`,
        packageManager: 'pnpm',
        dependencies: {
          astro: `^${astroVersion}.5`,
          varlock: 'will-be-replaced',
          '@varlock/astro-integration': 'will-be-replaced',
          '@varlock/cloudflare-integration': 'will-be-replaced',
          '@astrojs/cloudflare': '^15',
          cf: '^1',
        },
        templateFiles: {
          '.env.schema': 'schemas/.env.schema',
          '.env.dev': 'schemas/.env.dev',
          '.env.prod': 'schemas/.env.prod',
          'astro.config.mts': 'configs/astro.config.cloudflare.mts',
          'cloudflare.config.ts': 'configs/cloudflare.config.astro.ts',
          'src/pages/index.astro': 'pages/server-basic-page.astro',
          'src/pages/api/health.ts': 'pages/api-endpoint.ts',
          'src/pages/api/native.ts': 'pages/native-env-endpoint.ts',
        },
      });

      beforeAll(() => cf15Env.setup(), 180_000);
      afterAll(() => cf15Env.teardown());

      const workerConfigPath = '.cloudflare/output/v1/workers/default/worker.config.json';
      const envRequests = [
        {
          path: '/',
          bodyAssertions: {
            shouldContain: ['public-var-value', 'env-specific-var--dev', 'sensitive-var-available'],
            shouldNotContain: ['super-secret-value'],
          },
        },
        {
          path: '/api/native',
          bodyAssertions: {
            // super-secret-value
            shouldContain: [
              'native_public_var::public-var-value',
              'env_public_var::public-var-value',
              'native_secret_length::18',
              'env_secret_length::18',
            ],
          },
        },
      ];

      cf15Env.describeDevScenario('dev: ENV and native env, updated after an .env edit', {
        command: `astro dev --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 60_000,
        timeout: 120_000,
        requests: [
          ...envRequests,
          {
            // the Cloudflare plugin reads secret values from process.env in its own config
            // hook, so varlock has to reload the env before that hook on a dev restart
            label: 'after editing the secret and a public value',
            path: '/api/native',
            fileEdits: {
              '.env.dev': [
                'ENV_SPECIFIC_VAR=env-specific-var--dev',
                'PUBLIC_DYNAMIC_VAR=public-dynamic-var--dev',
                'PUBLIC_VAR=edited-public',
                'SENSITIVE_VAR=edited-secret-value',
              ].join('\n'),
            },
            fileEditDelay: 10_000,
            bodyAssertions: {
              shouldContain: [
                'native_public_var::edited-public',
                'env_public_var::edited-public',
                'native_secret_length::19',
                'env_secret_length::19',
              ],
            },
          },
        ],
        outputAssertions: [
          {
            description: 'sensitive value is redacted in console output',
            shouldContain: ['secret-log-test:'],
            shouldNotContain: ['super-secret-value'],
          },
        ],
      });

      cf15Env.describeScenario('build: plain vars and secret names in the Build Output', {
        command: 'astro build',
        expectSuccess: true,
        timeout: 180_000,
        fileAssertions: [
          {
            description: 'non-sensitive values are text vars, sensitive ones are declared secrets',
            filePath: workerConfigPath,
            shouldContain: [
              '"PUBLIC_VAR":{"type":"text","value":"public-var-value"}',
              '"SENSITIVE_VAR":{"type":"secret"}',
              '"__VARLOCK_ENV":{"type":"secret"}',
            ],
          },
          {
            description: 'sensitive value is not in any built output',
            fileGlob: '{.cloudflare,dist}/**/*.*',
            shouldNotContain: ['super-secret-value'],
          },
        ],
      });

      cf15Env.describeDevScenario('build + preview', {
        command: `astro build && pnpm exec astro preview --port ${port()}`,
        readyPattern: /http:\/\/localhost/,
        readyTimeout: 180_000,
        timeout: 240_000,
        requests: envRequests,
      });

      cf15Env.describeScenario('varlock-cf deploy --dry-run', {
        command: 'varlock-cf deploy --dry-run',
        expectSuccess: true,
        timeout: 180_000,
        outputAssertions: [
          {
            description: 'plain vars stay vars, secrets are uploaded by varlock-cf',
            shouldContain: [
              'Deploying with varlock:',
              '1 secret',
              'env.PUBLIC_VAR ("public-var-value")',
              'env.SENSITIVE_VAR ("(hidden)")',
              'env.__VARLOCK_ENV ("(hidden)")',
            ],
            shouldNotContain: ['super-secret-value', 'are not in the build'],
          },
        ],
      });
    });
  }
}
