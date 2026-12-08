---
"@varlock/aws-secrets-plugin": patch
---

Preserve AWS SDK authentication error messages when using named profiles or explicit credentials, including expired SSO session guidance. Expired SSO tokens and errors that mention credentials are now reported as authentication failures.
