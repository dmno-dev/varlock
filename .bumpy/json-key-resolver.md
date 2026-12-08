---
"varlock": minor
"env-spec-language": patch
---

Add a `jsonKey(source, path)` resolver that reads one key out of a JSON value, such as `jsonKey(exec(\`my-cli export --format=json\`), "AccessKeyId")`. Nested keys use dot-separated paths.
