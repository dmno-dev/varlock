/*
Nuxt 4.7+ on Cloudflare Workers with the `cf` CLI.

`cf init` sets Nuxt up with `server.builder: 'vite'` (no Nitro) and the Cloudflare Vite plugin
in `nuxt.config.ts`, so `varlockCloudflareVitePlugin()` replaces it. Without Nitro there are no
server routes or Nitro plugins: the vite plugin's SSR init covers the Worker, and the module
skips its Nitro-only setup.
*/
import {
  describe, beforeAll, afterAll,
} from 'vitest';
import { FrameworkTestEnv } from '../../harness/index';

const BASE_PORT = 15600;
const workerConfigPath = '.cloudflare/output/v1/workers/default/worker.config.json';

describe('Nuxt 4.7 + Cloudflare (cf CLI)', () => {
  const env = new FrameworkTestEnv({
    testDir: import.meta.dirname,
    framework: 'nuxt-cf',
    packageManager: 'pnpm',
    dependencies: {
      nuxt: '^4.7.1',
      vue: '^3',
      'vue-router': '^5',
      vite: '^8',
      cf: '^1',
      '@cloudflare/vite-plugin': '^2',
      varlock: 'will-be-replaced',
      '@varlock/nuxt-integration': 'will-be-replaced',
      '@varlock/cloudflare-integration': 'will-be-replaced',
    },
    templateFiles: {
      '.env.schema': 'schemas/.env.schema',
      '.env.dev': 'schemas/.env.dev',
      'nuxt.config.ts': 'configs/nuxt.config.cf.ts',
      'cloudflare.config.ts': 'configs/cloudflare.config.cf.ts',
      'app/app.vue': 'pages/cf-page.vue',
    },
  });

  beforeAll(() => env.setup(), 180_000);
  afterAll(() => env.teardown());

  env.describeDevScenario('cf dev, with an .env edit', {
    command: `cf dev --port ${BASE_PORT}`,
    readyPattern: new RegExp(`localhost:${BASE_PORT}`),
    readyTimeout: 90_000,
    timeout: 180_000,
    requests: [
      {
        path: '/',
        bodyAssertions: {
          // super-secret-value
          shouldContain: [
            'public_var::public-var-value',
            'native_public_var::public-var-value',
            'native_secret_length::18',
            'env_secret_length::18',
          ],
          shouldNotContain: ['super-secret-value'],
        },
      },
      {
        label: 'leaky page is blocked',
        path: '/?leak',
        expectedStatus: 500,
        bodyAssertions: { shouldNotContain: ['super-secret-value'] },
      },
      {
        label: 'after editing the secret and a public value',
        path: '/',
        fileEdits: { '.env.dev': 'ENV_SPECIFIC_VAR=env-specific-var--dev\nPUBLIC_VAR=edited-value\nSENSITIVE_VAR=edited-secret\n' },
        fileEditDelay: 15_000,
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
      {
        description: 'the module does not register a Nitro plugin Nuxt would skip',
        shouldNotContain: ['addNitroPlugin registration was skipped'],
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
          '"PUBLIC_VAR":{"type":"text","value":"public-var-value"}',
          '"SENSITIVE_VAR":{"type":"secret"}',
          '"__VARLOCK_ENV":{"type":"secret"}',
        ],
      },
      {
        description: 'sensitive value is not in any built output',
        fileGlob: '{.cloudflare,.nuxt,.output}/**/*.*',
        shouldNotContain: ['super-secret-value'],
      },
    ],
  });

  env.describeScenario('varlock-cf deploy --dry-run', {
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
