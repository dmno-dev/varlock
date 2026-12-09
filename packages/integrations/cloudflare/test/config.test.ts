import { describe, it, expect } from 'vitest';
import { buildConfigBindings } from '../src/config';

const graph = {
  sources: [],
  config: {
    PUBLIC_URL: { value: 'https://example.com', isSensitive: false },
    PORT: { value: 8080, isSensitive: false },
    API_KEY: { value: 'secret-value', isSensitive: true },
    UNSET: { value: undefined, isSensitive: false },
  },
};

describe('buildConfigBindings', () => {
  const json = JSON.stringify(graph);
  const { bindings, secretValues } = buildConfigBindings(graph, json);

  it('declares non-sensitive values as text vars', () => {
    expect(bindings.PUBLIC_URL).toEqual({ type: 'text', value: 'https://example.com' });
    expect(bindings.PORT).toEqual({ type: 'text', value: '8080' });
  });

  it('declares sensitive values and the env blob as secrets, without their values', () => {
    expect(bindings.API_KEY).toEqual({ type: 'secret' });
    expect(bindings.__VARLOCK_ENV).toEqual({ type: 'secret' });
    expect(JSON.stringify(bindings)).not.toContain('secret-value');
  });

  it('returns the secret values for local dev and preview', () => {
    expect(secretValues).toEqual({ API_KEY: 'secret-value', __VARLOCK_ENV: json });
  });

  it('skips items with no value', () => {
    expect(bindings).not.toHaveProperty('UNSET');
  });
});
