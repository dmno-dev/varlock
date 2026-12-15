---
"@varlock/cloudflare-integration": minor
"@varlock/vite-integration": patch
"@varlock/astro-integration": patch
"@varlock/nuxt-integration": patch
---

Support Cloudflare's `cf` CLI:
- new `varlock-cf` wrapper uploads env on `cf deploy`, `workers versions create` and `previews deploy`, and lists leftover secrets on the Worker
- `varlockCloudflareVitePlugin()` works with `@cloudflare/vite-plugin` v2 (`cloudflare.config.ts`)
- `varlockEnv()` declares your env in `cloudflare.config.ts`, for SvelteKit's adapter-cloudflare 10, Astro's `@astrojs/cloudflare` 15, Workers without Vite, and a typed native `env`
- `varlockCloudflareTest()` wraps `@cloudflare/vitest-plugin` so tests get your env

Also fixes:
- in Vite dev, `ENV` and the native `env` (secrets included) now update after an `.env` edit
- SvelteKit builds no longer fail when app code imports `cloudflare:workers`
- the Nuxt module works with Nuxt's Vite server builder (Nuxt on Cloudflare via `cf`), where there is no Nitro
