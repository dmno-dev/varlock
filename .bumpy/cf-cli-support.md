---
"@varlock/cloudflare-integration": minor
"@varlock/vite-integration": patch
---

Support Cloudflare's `cf` CLI:
- new `varlock-cf` wrapper uploads env on `cf deploy`, `workers versions create` and `previews deploy`, with `--prune-secrets` to delete secrets no longer in your schema
- `varlockCloudflareVitePlugin()` works with `@cloudflare/vite-plugin` v2 (`cloudflare.config.ts`)
- `varlockEnv()` declares your env in `cloudflare.config.ts`, for SvelteKit's adapter-cloudflare 10, Workers without Vite, and a typed native `env`
- `varlockCloudflareTest()` wraps `@cloudflare/vitest-plugin` so tests get your env

Also fixes:
- native `env` values in Vite dev now update after an `.env` edit, not just `ENV`
- SvelteKit builds no longer fail when app code imports `cloudflare:workers`
