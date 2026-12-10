---
varlock: minor
env-spec-language: minor
---

Trim leading and trailing whitespace (like a stray newline from a secret manager or pasted CI value) from all non-string types during coercion, and add a `trim=true` option to the `string` type. A whitespace-only value now counts as empty.
