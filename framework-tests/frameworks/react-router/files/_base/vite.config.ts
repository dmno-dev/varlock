import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';
import { varlockCloudflareVitePlugin } from '@varlock/cloudflare-integration';

// what `cf init` generates for React Router, with cloudflare() replaced by varlockCloudflareVitePlugin()
export default defineConfig({
  plugins: [reactRouter(), varlockCloudflareVitePlugin({ viteEnvironment: { name: 'ssr' } })],
});
