import { varlockCloudflareVitePlugin } from '@varlock/cloudflare-integration';

// what `cf init` generates for Nuxt, with cloudflare() replaced by varlockCloudflareVitePlugin()
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: false },
  modules: ['@varlock/nuxt-integration'],
  vite: {
    plugins: [varlockCloudflareVitePlugin()],
  },
  server: {
    builder: 'vite',
  },
});
