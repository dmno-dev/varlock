import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

// stock Cloudflare plugin, without varlock's wrapper: the build carries no varlock vars
export default defineConfig({
  plugins: [cloudflare({ inspectorPort: false })],
});
