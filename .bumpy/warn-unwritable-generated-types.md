---
varlock: patch
---

`varlock run` and `varlock load` no longer crash when a generated types file cannot be written, for example in a read-only container. They show a warning instead; `varlock codegen` still fails.
