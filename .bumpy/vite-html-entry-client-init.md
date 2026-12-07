---
"@varlock/vite-integration": patch
---

Fix client init code (`ENV` missing-key errors and the public dynamic key allow-list) not being injected in builds that use `index.html` as the entry, and make it run before the entry's imports so modules that read `ENV` at load time are covered too
