import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'sveltekit-adapter-10-framework-test',
    compatibilityDate: '2026-11-01',
    compatibilityFlags: ['nodejs_compat'],
    env: { PLAIN_CF: bindings.text('from-config') },
  },
});
