import { defineConfig } from 'vite';
import { varlockVitePlugin } from '@varlock/vite-integration';

export default defineConfig({
  plugins: [varlockVitePlugin()],
  build: { rollupOptions: { input: 'src/main.ts' } },
});
