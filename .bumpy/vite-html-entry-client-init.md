---
"@varlock/vite-integration": patch
---

Fix client init code (`ENV` missing-key errors and the public dynamic key allow-list) not being injected in builds that use `index.html` as the entry
