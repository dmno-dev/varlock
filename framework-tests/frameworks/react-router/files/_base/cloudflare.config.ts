import type { CloudflareConfig } from 'cf/config';

export default {
  worker: {
    name: 'varlock-react-router-test',
    compatibilityDate: '2026-12-08',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: './workers/app.ts',
  },
} satisfies CloudflareConfig;
