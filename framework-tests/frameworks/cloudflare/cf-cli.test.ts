/*
Tests varlock with Cloudflare's `cf` CLI: `cloudflare.config.ts`, `@cloudflare/vite-plugin` v2
(via `varlockCloudflareVitePlugin`), and `varlock-cf` for deploys.

Deploys run with `--dry-run`, which builds and prints the bindings without needing a
Cloudflare account.
*/
import {
  describe, beforeAll, afterAll,
} from 'vitest';
import { FrameworkTestEnv } from '../../harness/index';

const BASE_PORT = 15283;

const baseTemplateFiles = {
  'cloudflare.config.ts': '_base-cf/cloudflare.config.ts',
  'vite.config.ts': 'vite-configs/vite.config.ts',
  'tsconfig.json': '_base-wrangler/tsconfig.json',
};

const workerConfigPath = '.cloudflare/output/v1/workers/default/worker.config.json';

describe('Cloudflare Workers (cf CLI + vite plugin v2)', () => {
  const cfEnv = new FrameworkTestEnv({
    testDir: import.meta.dirname,
    framework: 'cloudflare-cf-cli',
    packageManager: 'pnpm',
    dependencies: {
      varlock: 'will-be-replaced',
      '@varlock/cloudflare-integration': 'will-be-replaced',
      cf: '^1',
      '@cloudflare/vite-plugin': '^2',
      vite: '^7',
    },
    templateFiles: {
      '.env.schema': 'schemas/.env.schema',
      '.env.dev': 'schemas/.env.dev',
    },
  });
  beforeAll(() => cfEnv.setup(), 180_000);
  afterAll(() => cfEnv.teardown());

  cfEnv.describeDevScenario('cf dev', {
    command: `cf dev --port ${BASE_PORT}`,
    readyPattern: /Local:.*http/,
    readyTimeout: 60_000,
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/basic-worker.ts' },
    requests: [
      {
        path: '/',
        bodyAssertions: {
          shouldContain: [
            'public_var::public-test-value',
            'api_url::https://api.example.com',
            'has_sensitive::yes',
            'toplevel_api_url::https://api.example.com',
            'toplevel_has_secret::yes',
            // native env gets varlock's values even though cloudflare.config.ts doesn't declare them
            'native_public_var::public-test-value',
            'native_has_secret::yes',
          ],
          shouldNotContain: ['super-secret-value'],
        },
      },
      {
        // the Cloudflare plugin resolves the worker config before the varlock plugin
        // reloads the env on restart, so native env used to keep the old value
        label: 'env file edit updates ENV and native env',
        path: '/',
        fileEdits: { '.env.dev': 'APP_ENV=dev\nPUBLIC_VAR=edited-value\n' },
        fileEditDelay: 6_000,
        bodyAssertions: {
          shouldContain: ['public_var::edited-value', 'native_public_var::edited-value'],
          shouldNotContain: ['super-secret-value'],
        },
      },
    ],
    outputAssertions: [
      {
        description: 'sensitive value is redacted in console output',
        shouldContain: ['secret-log-test::'],
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  cfEnv.describeDevScenario('leaky worker', {
    command: `cf dev --port ${BASE_PORT + 1}`,
    readyPattern: /Local:.*http/,
    readyTimeout: 60_000,
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/leaky-worker.ts' },
    requests: [
      {
        path: '/',
        expectedStatus: 500,
        bodyAssertions: { shouldNotContain: ['super-secret-value'] },
      },
    ],
    outputAssertions: [
      {
        description: 'leak detection message appears',
        shouldContain: ['DETECTED LEAKED SENSITIVE CONFIG'],
      },
    ],
  });

  cfEnv.describeScenario('cf build records vars, and secrets by name only', {
    command: 'cf build',
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/basic-worker.ts' },
    fileAssertions: [
      {
        description: 'non-sensitive values are plain vars, sensitive ones are declared secrets',
        filePath: workerConfigPath,
        shouldContain: [
          '"PUBLIC_VAR":{"type":"text","value":"public-test-value"}',
          '"SECRET_KEY":{"type":"secret"}',
          '"__VARLOCK_ENV":{"type":"secret"}',
          '"GREETING":{"type":"text","value":"hello-from-cloudflare-config"}',
        ],
      },
      {
        description: 'no sensitive value anywhere in the build output',
        fileGlob: '.cloudflare/output/**/*.*',
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  cfEnv.describeDevScenario('cf build + vite preview', {
    command: `cf build && pnpm exec vite preview --port ${BASE_PORT + 2}`,
    readyPattern: /Local:.*http/,
    readyTimeout: 90_000,
    timeout: 150_000,
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/basic-worker.ts' },
    requests: [
      {
        path: '/',
        bodyAssertions: {
          shouldContain: [
            'public_var::public-test-value',
            'has_sensitive::yes',
            'native_public_var::public-test-value',
            // declared at build, value supplied in memory at preview time
            'native_has_secret::yes',
          ],
          shouldNotContain: ['super-secret-value'],
        },
      },
    ],
  });

  cfEnv.describeScenario('varlock-cf deploy --dry-run', {
    command: 'varlock-cf deploy --dry-run',
    timeout: 150_000,
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/basic-worker.ts' },
    outputAssertions: [
      {
        description: 'vars come from the build, secrets from the secrets file',
        shouldContain: [
          'Deploying with varlock: 3 vars, 1 secret',
          'env.PUBLIC_VAR ("public-test-value")',
          'env.SECRET_KEY ("(hidden)")',
          'env.__VARLOCK_ENV ("(hidden)")',
          'env.GREETING ("hello-from-cloudflare-config")',
        ],
        shouldNotContain: ['super-secret-value', 'are not in the build'],
      },
    ],
  });

  cfEnv.describeScenario('varlock-cf deploy --dry-run without the varlock vite plugin', {
    command: 'varlock-cf deploy --dry-run',
    timeout: 150_000,
    templateFiles: {
      ...baseTemplateFiles,
      'vite.config.ts': 'vite-configs/vite.config.plain-cloudflare.ts',
      'src/index.ts': 'workers/basic-worker.ts',
    },
    outputAssertions: [
      {
        description: 'non-sensitive values are not uploaded as secrets, and are listed',
        shouldContain: [
          'Deploying with varlock: 0 vars, 1 secret',
          'are not in the build',
          'APP_ENV, PUBLIC_VAR, API_URL',
        ],
        shouldNotContain: ['super-secret-value', 'env.PUBLIC_VAR', 'env.API_URL'],
      },
    ],
  });

  // a value that changed after the build can't deploy as a var, and is never uploaded as a secret
  cfEnv.describeScenario('varlock-cf deploy --prebuilt with a stale build', {
    command: 'cf build && PUBLIC_VAR=changed-after-build pnpm exec varlock-cf deploy --prebuilt --dry-run',
    timeout: 150_000,
    expectSuccess: false,
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/basic-worker.ts' },
    outputAssertions: [
      {
        description: 'the deploy is aborted and names the stale value',
        shouldContain: ['aborting deploy', 'built with different values: PUBLIC_VAR', 'build is out of date', 'cloudflare.config.ts sets them itself'],
        shouldNotContain: ['super-secret-value', 'changed-after-build', 'Deploying with varlock'],
      },
    ],
  });

  cfEnv.describeScenario('varlock-cf deploy --dry-run with a large env (chunking)', {
    command: 'varlock-cf deploy --dry-run',
    timeout: 150_000,
    templateFiles: {
      ...baseTemplateFiles,
      'src/index.ts': 'workers/large-env-worker.ts',
      '.env.schema': 'schemas/.env.schema.large',
    },
    outputAssertions: [
      {
        description: '__VARLOCK_ENV is split into chunks',
        shouldContain: ['env.__VARLOCK_ENV ("(hidden)")', 'env.__VARLOCK_ENV_0 ("(hidden)")', 'env.__VARLOCK_ENV_1 ("(hidden)")'],
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  cfEnv.describeDevScenario('large env (chunking) in dev', {
    command: `cf dev --port ${BASE_PORT + 3}`,
    readyPattern: /Local:.*http/,
    readyTimeout: 60_000,
    templateFiles: {
      ...baseTemplateFiles,
      'src/index.ts': 'workers/large-env-worker.ts',
      '.env.schema': 'schemas/.env.schema.large',
    },
    requests: [
      {
        path: '/',
        bodyAssertions: {
          shouldContain: ['public_var::public-test-value', 'large_var_a_length::3000', 'large_var_b_length::3000', 'has_secret::yes'],
        },
      },
    ],
  });

  const auxTemplateFiles = {
    ...baseTemplateFiles,
    'cloudflare.config.ts': '_base-cf/cloudflare.config.service-binding.ts',
    'vite.config.ts': 'vite-configs/vite.config.auxiliary-v2.ts',
    'src/index.ts': 'workers/service-binding-worker.ts',
    'src/aux.ts': 'workers/aux-worker.ts',
  };
  const auxAssertions = [
    'entry_public_var::public-test-value',
    'entry_has_sensitive::yes',
    // the auxiliary worker gets its own __VARLOCK_ENV binding + vars
    'aux_public_var::public-test-value',
    'aux_api_url::https://api.example.com',
    'aux_has_sensitive::yes',
    'aux_native_public_var::public-test-value',
    'aux_native_has_secret::yes',
  ];

  cfEnv.describeDevScenario('auxiliary workers in dev', {
    command: `cf dev --port ${BASE_PORT + 4}`,
    readyPattern: /Local:.*http/,
    readyTimeout: 60_000,
    templateFiles: auxTemplateFiles,
    requests: [{ path: '/', bodyAssertions: { shouldContain: auxAssertions, shouldNotContain: ['super-secret-value'] } }],
  });

  cfEnv.describeDevScenario('auxiliary workers (build + preview)', {
    command: `cf build && pnpm exec vite preview --port ${BASE_PORT + 5}`,
    readyPattern: /Local:.*http/,
    readyTimeout: 90_000,
    timeout: 150_000,
    templateFiles: auxTemplateFiles,
    requests: [{ path: '/', bodyAssertions: { shouldContain: auxAssertions, shouldNotContain: ['super-secret-value'] } }],
  });

  cfEnv.describeScenario('varlock-cf deploy --dry-run --worker for an auxiliary worker', {
    command: 'varlock-cf deploy --dry-run --worker aux-worker',
    timeout: 150_000,
    templateFiles: auxTemplateFiles,
    outputAssertions: [
      {
        description: 'reads that worker\'s build output for the vars',
        shouldContain: [
          'Deploying with varlock: 3 vars, 1 secret',
          'env.PUBLIC_VAR ("public-test-value")',
          'env.SECRET_KEY ("(hidden)")',
        ],
        shouldNotContain: ['super-secret-value', 'are not in the build'],
      },
    ],
  });

  // v2 reads `.dev.vars` instead of every other local env source, so varlock's values would be ignored
  cfEnv.describeScenario('.dev.vars is rejected', {
    command: 'cf build',
    expectSuccess: false,
    templateFiles: { ...baseTemplateFiles, 'src/index.ts': 'workers/basic-worker.ts' },
    files: [{ path: '.dev.vars', content: 'PUBLIC_VAR=shadowed-by-dev-vars\n' }],
    outputAssertions: [
      {
        description: 'error names the .dev.vars file',
        shouldContain: ['.dev.vars', 'conflicts with varlock'],
      },
    ],
  });
});

// Without a Vite config, `cf dev` and `cf build` use wrangler, which reads `cloudflare.config.ts`.
// `varlockEnv()` declares the env there and the Worker imports `@varlock/cloudflare-integration/init`
describe('Cloudflare Workers (cf CLI without Vite)', () => {
  const noViteEnv = new FrameworkTestEnv({
    testDir: import.meta.dirname,
    framework: 'cloudflare-cf-cli-no-vite',
    packageManager: 'pnpm',
    dependencies: {
      varlock: 'will-be-replaced',
      '@varlock/cloudflare-integration': 'will-be-replaced',
      cf: '^1',
      wrangler: '^4',
    },
    templateFiles: {
      '.env.schema': 'schemas/.env.schema',
      '.env.dev': 'schemas/.env.dev',
      'cloudflare.config.ts': '_base-cf/cloudflare.config.no-vite.ts',
      'tsconfig.json': '_base-wrangler/tsconfig.json',
      'src/index.ts': 'workers/no-vite-worker.ts',
    },
  });
  beforeAll(() => noViteEnv.setup(), 180_000);
  afterAll(() => noViteEnv.teardown());

  noViteEnv.describeDevScenario('cf dev', {
    command: `cf dev --port ${BASE_PORT + 6}`,
    readyPattern: /Ready on http/,
    readyTimeout: 60_000,
    requests: [
      {
        path: '/',
        bodyAssertions: {
          shouldContain: [
            'public_var::public-test-value',
            'has_sensitive::yes',
            'toplevel_has_secret::yes',
            'native_public_var::public-test-value',
            'native_has_secret::yes',
          ],
          shouldNotContain: ['super-secret-value'],
        },
      },
    ],
    outputAssertions: [
      {
        description: 'sensitive value is redacted in console output',
        shouldContain: ['secret-log-test::'],
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  noViteEnv.describeScenario('varlock-cf deploy --dry-run', {
    command: 'varlock-cf deploy --dry-run',
    expectSuccess: true,
    timeout: 180_000,
    outputAssertions: [
      {
        description: 'plain vars come from the build, secrets are uploaded by varlock-cf',
        shouldContain: [
          'Deploying with varlock: 3 vars, 1 secret',
          'env.PUBLIC_VAR ("public-test-value")',
          'env.GREETING ("hello-from-cloudflare-config")',
          'env.SECRET_KEY ("(hidden)")',
          'env.__VARLOCK_ENV ("(hidden)")',
        ],
        shouldNotContain: ['super-secret-value', 'are not in the build'],
      },
    ],
  });
});
