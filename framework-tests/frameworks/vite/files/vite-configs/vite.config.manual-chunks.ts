import { defineConfig } from 'vite';
import { varlockVitePlugin } from '@varlock/vite-integration';

export default defineConfig({
  plugins: [varlockVitePlugin()],
  build: {
    rollupOptions: {
      output: {
        // split the module that reads ENV at load time into its own chunk
        // (function form, since rolldown does not accept the object form)
        manualChunks: (id) => (id.endsWith('/src/load-time-env.ts') ? 'reader' : undefined),
      },
    },
  },
});
