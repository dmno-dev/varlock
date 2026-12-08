---
varlock: patch
---

Security fix: `proxy run --sandbox` on macOS now blocks the 1Password desktop app's Team ID prefixed services, so a sandboxed `op` can no longer read 1Password items
