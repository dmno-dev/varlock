---
varlock: patch
---

`varlock load --format env` now single-quotes string values, so values containing `$` are no longer expanded by Docker Compose and other dotenv readers
