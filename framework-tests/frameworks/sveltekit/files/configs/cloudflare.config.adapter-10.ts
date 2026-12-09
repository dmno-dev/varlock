import { bindings, defineConfig } from 'cf/config';
import { varlockEnv } from '@varlock/cloudflare-integration/config';

// adapter-cloudflare 10 calls `cloudflare()` itself, so varlock's values are declared here
export default defineConfig({
  worker: {
    name: 'sveltekit-adapter-10-framework-test',
    compatibilityDate: '2026-11-01',
    compatibilityFlags: ['nodejs_compat'],
    env: {
      ...varlockEnv(),
      PLAIN_CF: bindings.text('from-config'),
    },
  },
});
