/** Result of looking up a key in a secret's values map. */
export type JsonKeyLookup = | { found: true, value: string }
  | { found: false, availableKeys: Array<string> };

/**
 * Looks up `key` in a DigitalOcean secret's values map.
 *
 * DigitalOcean Secrets Manager stores each secret as a flat map of string keys to string values,
 * so this is an exact key lookup - `key` is never interpreted as a path.
 */
export function lookupJsonKey(values: Record<string, string>, key: string): JsonKeyLookup {
  if (Object.prototype.hasOwnProperty.call(values, key)) {
    return { found: true, value: values[key] };
  }
  return { found: false, availableKeys: Object.keys(values) };
}
