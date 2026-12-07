/** Create an instance registry whose IDs cannot collide with Object.prototype properties. */
export function createInstanceRegistry<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
