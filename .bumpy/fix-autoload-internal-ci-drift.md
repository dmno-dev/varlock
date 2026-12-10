---
varlock: patch
"@varlock/nextjs-integration": patch
---

Detect child changes to `@internal` inputs and ambient builtin env vars (such as `CI` and `NODE_ENV`) during injected-env reuse and preserve them during fallback re-resolution
