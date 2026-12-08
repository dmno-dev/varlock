import { defineConfig } from 'tsdown';

// Keep the AWS SDK external so tests can mock it via require.cache.
export default defineConfig({
  entry: ['src/plugin.ts'],
  dts: false,
  sourcemap: true,
  treeshake: true,
  clean: false,
  outDir: 'dist-test',
  format: ['cjs'],
  platform: 'node',
  target: 'esnext',
  external: [
    'varlock',
    '@aws-sdk/client-secrets-manager',
    '@aws-sdk/client-ssm',
    '@aws-sdk/credential-providers',
  ],
  outputOptions: { codeSplitting: false },
});
