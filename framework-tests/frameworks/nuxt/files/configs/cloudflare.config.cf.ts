import type { CloudflareConfig } from 'cf/config';

export default {
  worker: {
    name: 'varlock-nuxt-cf-test',
    compatibilityDate: '2026-12-08',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: '#server-entry',
  },
} satisfies CloudflareConfig;
