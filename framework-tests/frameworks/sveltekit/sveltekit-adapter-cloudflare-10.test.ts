/*
SvelteKit 3 + adapter-cloudflare 10.

Adapter 10 configures the Worker from `cloudflare.config.ts` (`cf` 1.0) and calls
`cloudflare()` from `@cloudflare/vite-plugin` v2 itself, so varlock can't add bindings
through the Vite plugin. Instead `varlockEnv()` declares them in `cloudflare.config.ts`.
After the build, the adapter analyses routes in Node with `cloudflare:workers` mapped to a
stub that throws outside a request; varlock must neither override that mapping nor read
the stub as a real Worker.
*/
import {
  describe, beforeAll, afterAll,
} from 'vitest';
import { FrameworkTestEnv } from '../../harness/index';

const BASE_PORT = 14740;
const workerConfigPath = '.cloudflare/output/v1/workers/default/worker.config.json';

describe('SvelteKit 3 + Cloudflare adapter 10 (cf CLI)', () => {
  const env = new FrameworkTestEnv({
    testDir: import.meta.dirname,
    framework: 'sveltekit-adapter-cloudflare-10',
    packageManager: 'pnpm',
    dependencies: {
      '@sveltejs/adapter-cloudflare': '^10.0.1',
      '@sveltejs/kit': '^3.5',
      '@sveltejs/vite-plugin-svelte': '^7',
      svelte: '^5',
      vite: '^8',
      cf: '^1',
      varlock: 'will-be-replaced',
      '@varlock/vite-integration': 'will-be-replaced',
      '@varlock/cloudflare-integration': 'will-be-replaced',
    },
    packageJsonMerge: {
      packageManager: 'pnpm@10.17.0',
    },
    templateFiles: {
      '.env.schema': 'schemas/.env.schema',
      '.env.dev': 'schemas/.env.dev',
      '.env.prod': 'schemas/.env.prod',
      'vite.config.ts': 'configs/vite.config.v3-cloudflare.ts',
      'cloudflare.config.ts': 'configs/cloudflare.config.adapter-10.ts',
      'tsconfig.json': 'configs/tsconfig.v3.json',
      'src/routes/+page.svelte': 'pages/basic-page.svelte',
      'src/routes/api/env/+server.ts': 'routes/env-endpoint.ts',
      'src/routes/api/native/+server.ts': 'routes/native-env-endpoint.ts',
      'src/routes/api/secret-length/+server.ts': 'routes/secret-length-endpoint.ts',
    },
  });

  beforeAll(() => env.setup(), 180_000);
  afterAll(() => env.teardown());

  // SvelteKit 3 no longer supports svelte.config.js
  const deleteFiles = ['svelte.config.js'];

  const envRequests = [
    {
      path: '/api/env',
      bodyAssertions: {
        shouldContain: ['"PUBLIC_VAR":"public-test-value"', '"HAS_SECRET":"yes"'],
        shouldNotContain: ['super-secret-value'],
      },
    },
    {
      path: '/api/native',
      bodyAssertions: {
        shouldContain: [
          'native_public_var::public-test-value',
          'native_plain_cf::from-config',
          'native_has_secret::yes',
          'native_has_varlock_env::yes',
        ],
      },
    },
    {
      path: '/',
      bodyAssertions: {
        shouldContain: ['public-test-value'],
        shouldNotContain: ['__VARLOCK_ENV binding'],
      },
    },
  ];

  env.describeDevScenario('dev: ENV and native env from varlockEnv()', {
    command: `vite dev --port ${BASE_PORT}`,
    readyPattern: new RegExp(`localhost:${BASE_PORT}`),
    readyTimeout: 60_000,
    deleteFiles,
    requests: envRequests,
  });

  // adapter 10.0.1+ restarts its platform proxy when the config or a secret changes
  // (sveltejs/kit#18008), so the native env updates along with ENV
  env.describeDevScenario('dev: an .env edit updates ENV and the native env', {
    command: `vite dev --port ${BASE_PORT + 2}`,
    readyPattern: new RegExp(`localhost:${BASE_PORT + 2}`),
    readyTimeout: 60_000,
    deleteFiles,
    requests: [
      {
        path: '/api/secret-length',
        bodyAssertions: {
          // super-secret-value
          shouldContain: ['native_secret_length::18', 'env_secret_length::18', 'native_public_var::public-test-value'],
        },
      },
      {
        label: 'after editing the secret and a public value',
        path: '/api/secret-length',
        fileEdits: {
          '.env.dev': 'APP_ENV=dev\nPUBLIC_DYNAMIC_VAR=public-dynamic-dev\nSECRET_KEY=edited-secret\nPUBLIC_VAR=edited-public\n',
        },
        fileEditDelay: 8_000,
        bodyAssertions: {
          shouldContain: [
            'env_secret_length::13',
            'env_public_var::edited-public',
            'native_secret_length::13',
            'native_public_var::edited-public',
          ],
        },
      },
    ],
  });

  env.describeScenario('build: plain vars and secret names in the Build Output', {
    command: 'vite build',
    expectSuccess: true,
    timeout: 180_000,
    deleteFiles,
    outputAssertions: [
      {
        description: 'logs the auto-detection notice',
        shouldContain: ['detected @sveltejs/adapter-cloudflare'],
      },
    ],
    fileAssertions: [
      {
        description: 'non-sensitive values are text vars, sensitive ones are declared secrets',
        filePath: workerConfigPath,
        shouldContain: [
          '"PUBLIC_VAR":{"type":"text","value":"public-test-value"}',
          '"SECRET_KEY":{"type":"secret"}',
          '"__VARLOCK_ENV":{"type":"secret"}',
        ],
      },
      {
        description: 'sensitive value is not in any built output',
        fileGlob: '{.svelte-kit,.cloudflare}/**/*.*',
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  // regression: varlock used to add `cloudflare:workers` as a global build external, which
  // overrode the adapter's Node stub, so the route analysis after the build failed to import it
  env.describeScenario('build: app importing cloudflare:workers, without varlockEnv()', {
    command: 'vite build',
    expectSuccess: true,
    timeout: 180_000,
    deleteFiles,
    templateFiles: {
      'cloudflare.config.ts': 'configs/cloudflare.config.adapter-10-plain.ts',
    },
    outputAssertions: [
      {
        description: 'route analysis does not hit the cloudflare: scheme',
        shouldNotContain: ['ERR_UNSUPPORTED_ESM_URL_SCHEME', 'Cannot access cloudflare:workers'],
      },
    ],
  });

  env.describeDevScenario('build + preview', {
    command: `vite build && pnpm exec vite preview --port ${BASE_PORT + 1}`,
    readyPattern: new RegExp(`localhost:${BASE_PORT + 1}`),
    readyTimeout: 180_000,
    deleteFiles,
    requests: envRequests,
  });

  env.describeScenario('varlock-cf deploy --dry-run', {
    command: 'varlock-cf deploy --dry-run',
    expectSuccess: true,
    timeout: 180_000,
    deleteFiles,
    outputAssertions: [
      {
        description: 'plain vars stay vars, secrets are uploaded by varlock-cf',
        shouldContain: [
          'Deploying with varlock: 4 vars, 1 secret',
          'env.PUBLIC_VAR ("public-test-value")',
          'env.SECRET_KEY ("(hidden)")',
          'env.__VARLOCK_ENV ("(hidden)")',
        ],
        shouldNotContain: ['super-secret-value', 'are not in the build'],
      },
    ],
  });
});
