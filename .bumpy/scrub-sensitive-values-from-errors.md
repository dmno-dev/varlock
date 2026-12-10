---
varlock: patch
"@varlock/doppler-plugin": patch
---

Mask sensitive values that appear in resolution errors (e.g. a token echoed back by an HTTP client), and reject Doppler service tokens containing whitespace or control characters instead of passing them to fetch
