---
"@varlock/cloudflare-integration": minor
---

Support Cloudflare's `cf` CLI: new `varlock-cf` wrapper uploads env on `cf deploy`, `workers versions create` and `previews deploy`, and `varlockCloudflareVitePlugin()` now works with `@cloudflare/vite-plugin` v2 (`cloudflare.config.ts`). Native `env` values in Vite dev now also update after an `.env` edit, not just `ENV`
