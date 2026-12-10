import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'varlock-cf-test',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    env: {
      // a binding of the user's own, which varlock must leave alone
      GREETING: bindings.text('hello-from-cloudflare-config'),
    },
  },
});
