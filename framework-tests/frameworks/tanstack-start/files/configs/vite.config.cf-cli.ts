import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import { varlockCloudflareVitePlugin } from '@varlock/cloudflare-integration';
import viteReact from '@vitejs/plugin-react';

// @cloudflare/vite-plugin v2: the Worker is configured in cloudflare.config.ts
export default defineConfig({
  plugins: [
    varlockCloudflareVitePlugin({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart(),
    viteReact(),
  ],
});
