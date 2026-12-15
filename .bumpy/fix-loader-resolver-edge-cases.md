---
varlock: patch
---

Fix several loading and resolution edge cases:

- a dependency cycle through an item used by `@currentEnv`, `@disable`, `@import(enabled=...)` or `@cache` hung instead of reporting the cycle
- a `@sensitive` or `@required` function that failed to resolve was ignored, so the item could be treated as not sensitive. It is now an error on the item
- root decorators that apply to the whole graph (`@preventLeaks`, `@redactLogs`, `@cache`, `@encryptInjectedEnv`, etc.) were read from the lowest precedence file. The highest precedence file now wins, like everything else
- an item used during early resolution and set in `process.env` could fail with "cannot be redefined"
- the `--env` fallback was used when an imported `@currentEnv` item resolved to empty
- an empty string on a non-string item (`number`, `boolean`, `port`, `enum`) resolved to `""` and passed validation. It now resolves to undefined
- an unclosed call to a known function (`exec(echo hi`) was used as a literal string. It is now an error
- encrypting a value in place could attach the file header's decorators to the first item, and only updated the first definition of a duplicated key
- cleaning up an expired cache entry could delete a fresh one written by another process
