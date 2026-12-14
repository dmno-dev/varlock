import { defineConfig } from 'cf/config';
import { varlockEnv } from '@varlock/cloudflare-integration/config';

export default defineConfig({
  worker: {
    name: 'astro-cf-test',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    env: { ...varlockEnv() },
  },
});
