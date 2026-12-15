import { defineConfig } from 'vite';
import { varlockCloudflareVitePlugin } from '@varlock/cloudflare-integration';

export default defineConfig({
  plugins: [
    varlockCloudflareVitePlugin({
      inspectorPort: false,
      // v2: auxiliary workers are configured inline, not with a wrangler config path
      auxiliaryWorkers: [
        {
          config: {
            name: 'aux-worker',
            entrypoint: './src/aux.ts',
            compatibilityDate: '2026-12-01',
            compatibilityFlags: ['nodejs_compat'],
          },
        },
      ],
    }),
  ],
});
