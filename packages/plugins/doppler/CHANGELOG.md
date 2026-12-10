# @varlock/doppler-plugin







## 2.0.3
<sub>2026-12-10</sub>

- [#1359](https://github.com/dmno-dev/varlock/pull/1359)  *(patch)*
  Mask sensitive values that appear in resolution errors (e.g. a token echoed back by an HTTP client), and reject Doppler service tokens containing whitespace or control characters instead of passing them to fetch

## 2.0.2
<sub>2026-10-09</sub>

- [#1133](https://github.com/dmno-dev/varlock/pull/1133)  *(patch)*
  Bundle this plugin's icon so generated types include it without a network request. The AWS, Azure, Google Cloud, Doppler, and Infisical icons are now monochrome so they follow the editor theme.

## 2.0.1
<sub>2026-08-25</sub>

- [#987](https://github.com/dmno-dev/varlock/pull/987)  *(patch)*
  Fix package.json entry points - remove references to files that were never built and declare import/require conditions explicitly
- [#1021](https://github.com/dmno-dev/varlock/pull/1021)  *(patch)* - Build with tsdown instead of tsup; published files now use explicit .mjs/.cjs extensions.

## 2.0.0
<sub>2026-06-23</sub>

- [#817](https://github.com/dmno-dev/varlock/pull/817)  *(major)* - **Breaking:** the service-account / auth token data types are now `@internal` by default — varlock still uses them to fetch your other secrets, but they are no longer injected into your application. If your app reads one of these credentials directly (e.g. to write secrets back or fetch more at runtime), set `@internal=false` to keep it injected.
- [#818](https://github.com/dmno-dev/varlock/pull/818)  *(patch)* - Report anonymous, non-sensitive usage attributes (auth mode, feature flags) through varlock's opt-out telemetry.

## 1.1.0
<sub>2026-06-10</sub>

- [#577](https://github.com/dmno-dev/varlock/pull/577)  *(minor)* - Add opt-in disk caching via the `cacheTtl` init param (e.g. `cacheTtl="1h"`, `cacheTtl=forever`; setting it to `false` or an empty string disables caching). Cache keys include a hash of the account-identifying instance config (account, region, project, environment, etc.) so projects pointing the same plugin at different backends can never read each other's cached values from the shared per-user cache.
  Akeyless caches static secret values only — dynamic and rotated secrets are designed to change per fetch and are never cached.

## 1.0.0
<sub>2026-04-29</sub>

- Updated dependency `varlock` v1.0.0

## 0.0.2

### Patch Changes

- [#530](https://github.com/dmno-dev/varlock/pull/530) [`93aa851`](https://github.com/dmno-dev/varlock/commit/93aa8518bdc1418ad1b5ba898f3bf49fda4d1a52) - Add Doppler plugin for loading secrets from Doppler projects and configs

- Updated dependencies [[`9c38e3a`](https://github.com/dmno-dev/varlock/commit/9c38e3a06977263a43a35aafdd07c8ba4253a6e0), [`f93c23f`](https://github.com/dmno-dev/varlock/commit/f93c23f15d1cb98f64c2d78de1184fb4edbe5582), [`6f90d87`](https://github.com/dmno-dev/varlock/commit/6f90d87bbeb2d82207917ea6b9d809c0d7f8f617)]:
  - varlock@0.9.0
