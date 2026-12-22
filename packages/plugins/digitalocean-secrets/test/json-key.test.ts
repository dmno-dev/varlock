import { describe, expect, test } from 'vitest';
import { lookupJsonKey } from '../src/json-key';

describe('lookupJsonKey', () => {
  test('reads a key from the flat values map', () => {
    expect(lookupJsonKey({ host: 'db.example.com', password: 'secret-value' }, 'host'))
      .toEqual({ found: true, value: 'db.example.com' });
  });

  test('treats dots as part of the key, never as a path', () => {
    expect(lookupJsonKey({ 'db.host': 'flat' }, 'db.host')).toEqual({ found: true, value: 'flat' });
    expect(lookupJsonKey({ db: 'postgres' }, 'db.host'))
      .toEqual({ found: false, availableKeys: ['db'] });
  });

  test('reports the available keys when a key is missing', () => {
    expect(lookupJsonKey({ host: 'x', port: '5432' }, 'user'))
      .toEqual({ found: false, availableKeys: ['host', 'port'] });
  });

  test('does not return inherited properties', () => {
    expect(lookupJsonKey({}, 'toString').found).toBe(false);
    expect(lookupJsonKey({ db: 'postgres' }, 'constructor').found).toBe(false);
  });

  test('returns empty-string values as found', () => {
    expect(lookupJsonKey({ password: '' }, 'password')).toEqual({ found: true, value: '' });
  });
});
