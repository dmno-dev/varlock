---
"@varlock/native-helper-darwin": patch
---

Touch ID unlocks now expire after 5 minutes of inactivity for `keychain()` reads too (previously they lasted until lock, sleep, or the daemon exiting). The prompt also names the project and, when detected, the AI agent making the request
