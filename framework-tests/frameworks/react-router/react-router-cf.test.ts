/*
React Router 8 on Cloudflare Workers with the `cf` CLI.

`cf init` sets up React Router by adding `cloudflare({ viteEnvironment: { name: 'ssr' } })` to the
app's own `vite.config.ts`, so `varlockCloudflareVitePlugin()` replaces it, like in a plain Worker.
*/
import {
  describe, beforeAll, afterAll,
} from 'vitest';
import { FrameworkTestEnv } from '../../harness/index';

const BASE_PORT = 15500;
const workerConfigPath = '.cloudflare/output/v1/workers/default/worker.config.json';

describe('React Router 8 + Cloudflare (cf CLI)', () => {
  const env = new FrameworkTestEnv({
    testDir: import.meta.dirname,
    framework: 'react-router-cf',
    packageManager: 'pnpm',
    dependencies: {
      'react-router': '^8.5.1',
      '@react-router/dev': '^8.5.1',
      react: '^19',
      'react-dom': '^19',
      isbot: '^5',
      vite: '^8',
      cf: '^1',
      '@cloudflare/vite-plugin': '^2',
      varlock: 'will-be-replaced',
      '@varlock/cloudflare-integration': 'will-be-replaced',
    },
    templateFiles: {
      '.env.schema': 'schemas/.env.schema',
      '.env.dev': 'schemas/.env.dev',
    },
  });

  beforeAll(() => env.setup(), 180_000);
  afterAll(() => env.teardown());

  const envRequests = [
    {
      path: '/',
      bodyAssertions: {
        shouldContain: ['public-test-value', 'sensitive-var-available'],
        shouldNotContain: ['super-secret-value'],
      },
    },
    {
      path: '/api/env',
      bodyAssertions: {
        // super-secret-value
        shouldContain: [
          'public_var::public-test-value',
          'has_sensitive::yes',
          'toplevel_has_secret::yes',
          'native_public_var::public-test-value',
          'native_secret_length::18',
          'env_secret_length::18',
        ],
      },
    },
    {
      label: 'leaky loader is blocked',
      path: '/api/leak',
      expectedStatus: 500,
      bodyAssertions: { shouldNotContain: ['super-secret-value'] },
    },
  ];

  env.describeDevScenario('cf dev, with an .env edit', {
    command: `cf dev --port ${BASE_PORT}`,
    readyPattern: new RegExp(`localhost:${BASE_PORT}`),
    readyTimeout: 60_000,
    requests: [
      ...envRequests,
      {
        label: 'after editing the secret and a public value',
        path: '/api/env',
        fileEdits: { '.env.dev': 'APP_ENV=dev\nPUBLIC_VAR=edited-value\nSECRET_KEY=edited-secret\n' },
        fileEditDelay: 8_000,
        bodyAssertions: {
          shouldContain: [
            'public_var::edited-value',
            'native_public_var::edited-value',
            'native_secret_length::13',
            'env_secret_length::13',
          ],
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

  env.describeScenario('cf build: plain vars and secret names in the Build Output', {
    command: 'cf build',
    expectSuccess: true,
    timeout: 180_000,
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
        fileGlob: '{.cloudflare,build}/**/*.*',
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  env.describeDevScenario('cf build + vite preview', {
    command: `cf build && pnpm exec vite preview --port ${BASE_PORT + 1}`,
    readyPattern: new RegExp(`localhost:${BASE_PORT + 1}`),
    readyTimeout: 180_000,
    requests: envRequests,
  });

  env.describeScenario('varlock-cf deploy --dry-run', {
    command: 'varlock-cf deploy --dry-run',
    expectSuccess: true,
    timeout: 180_000,
    outputAssertions: [
      {
        description: 'plain vars stay vars, secrets are uploaded by varlock-cf',
        shouldContain: [
          'Deploying with varlock: 3 vars, 1 secret',
          'env.PUBLIC_VAR ("public-test-value")',
          'env.SECRET_KEY ("(hidden)")',
          'env.__VARLOCK_ENV ("(hidden)")',
        ],
        shouldNotContain: ['super-secret-value', 'are not in the build'],
      },
    ],
  });
});
