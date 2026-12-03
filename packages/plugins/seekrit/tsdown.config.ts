import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/plugin.ts'],
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  dts: true,
  sourcemap: true,
  publint: true,
  attw: { level: 'error', profile: 'node16' },
  external: ['varlock'],
  outputOptions: { codeSplitting: false },
});
