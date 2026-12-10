import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'test-tanstack-cf-cli',
    entrypoint: '@tanstack/react-start/server-entry',
    compatibilityDate: '2026-11-01',
    compatibilityFlags: ['nodejs_compat'],
    env: {
      // varlock's values are added by varlockCloudflareVitePlugin(), not declared here
      PLAIN_CF: bindings.text('from-config'),
    },
  },
});
