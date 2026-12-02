import { describe, test, expect } from 'vitest';
import { resolveInjectMode } from '../inject-mode';

describe('resolveInjectMode', () => {
  test.each([
    ['all', { injectVars: true, injectBlob: true }],
    ['vars', { injectVars: true, injectBlob: false }],
    ['blob', { injectVars: false, injectBlob: true }],
  ] as const)('--inject %s', (mode, expected) => {
    expect(resolveInjectMode(mode)).toEqual(expected);
  });

  test.each([
    ['all', { injectVars: true, injectBlob: true }],
    ['vars', { injectVars: true, injectBlob: false }],
    ['blob', { injectVars: false, injectBlob: true }],
  ] as const)('falls back to %s when no flag is passed', (fallback, expected) => {
    expect(resolveInjectMode(undefined, fallback)).toEqual(expected);
  });

  test('an explicit flag wins over the fallback', () => {
    // `varlock run --no-inject-graph --inject blob`: the deprecated flag only sets the fallback
    expect(resolveInjectMode('blob', 'vars')).toEqual({ injectVars: false, injectBlob: true });
  });
});
