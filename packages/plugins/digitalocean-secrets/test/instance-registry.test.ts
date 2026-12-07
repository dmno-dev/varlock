import { describe, expect, test } from 'vitest';
import { createInstanceRegistry } from '../src/instance-registry';

describe('createInstanceRegistry', () => {
  test('allows IDs that match inherited object-property names', () => {
    const registry = createInstanceRegistry<{ id: string }>();
    const ids = ['__proto__', 'constructor', 'toString'];

    for (const id of ids) {
      expect(registry[id]).toBeUndefined();
      registry[id] = { id };
      expect(registry[id]).toEqual({ id });
    }

    expect(Object.values(registry)).toHaveLength(ids.length);
  });
});
