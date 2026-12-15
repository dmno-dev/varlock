---
"@env-spec/parser": patch
---

Fix string parsing and write-back edge cases:

- a lone `\"` inside a `"""` string (for example JSON with escaped quotes) lost its backslash
- literal text next to a `$ref` or `$(exec)` was coerced or unescaped twice, so `undefined$FOO` dropped the word `undefined`
- a comment block closed by a blank line was written back without that blank line, which attached it to the item below
