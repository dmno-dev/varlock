# varlock







































## 1.27.0
<sub>2026-12-10</sub>

- [#1353](https://github.com/dmno-dev/varlock/pull/1353)  *(minor)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)! - Restrict email variables to specific domains with the allowedDomains option.
- [#1361](https://github.com/dmno-dev/varlock/pull/1361)  *(minor)*
  Trim leading and trailing whitespace (like a stray newline from a secret manager or pasted CI value) from all non-string types during coercion, and add a `trim=true` option to the `string` type. A whitespace-only value now counts as empty.
- [#1356](https://github.com/dmno-dev/varlock/pull/1356)  *(patch)* - Fix crash when a conditional `@disable` is combined with `@defaultSensitive` in the same file
- [#1359](https://github.com/dmno-dev/varlock/pull/1359)  *(patch)*
  Mask sensitive values that appear in resolution errors (e.g. a token echoed back by an HTTP client), and reject Doppler service tokens containing whitespace or control characters instead of passing them to fetch

## 1.26.0
<sub>2026-12-08</sub>

- [#1321](https://github.com/dmno-dev/varlock/pull/1321)  *(minor)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)!
  `varlock encrypt` now writes only the encrypted `varlock(...)` value to stdout (prompts and status messages go to stderr), so its output can be captured or appended to a file. Add `--key NAME` to output `NAME=varlock(...)`.
- [#1317](https://github.com/dmno-dev/varlock/pull/1317)  *(minor)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)!
  Add a `jsonKey(source, path)` resolver that reads one key out of a JSON value, such as `jsonKey(exec(\`my-cli export --format=json\`), "AccessKeyId")`. Nested keys use dot-separated paths.
- [#1314](https://github.com/dmno-dev/varlock/pull/1314)  *(minor)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)! - Added @generatePwshEnv to generate a typed PowerShell module that loads the injected env blob.
- [#1306](https://github.com/dmno-dev/varlock/pull/1306)  *(patch)*
  Speed up the response leak scan on large compressed (gzip/br/zstd) responses by decompressing each chunk once instead of re-decompressing the whole response on every write
- [#1341](https://github.com/dmno-dev/varlock/pull/1341)  *(patch)*
  Security fix: `proxy run --sandbox` on macOS now blocks the 1Password desktop app's Team ID prefixed services, so a sandboxed `op` can no longer read 1Password items
- [#1316](https://github.com/dmno-dev/varlock/pull/1316)  *(patch)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)!
  Strip a trailing CRLF from `exec()` output, not only LF. Previously a Windows command's line ending left a stray carriage return in the value.
- [#1315](https://github.com/dmno-dev/varlock/pull/1315)  *(patch)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)!
  Skip keys whose names clash with members of the generated C# class (for example LOAD or GET_TYPE). Previously the generated module failed to compile; now those keys are left out and listed in the file header.
- [#1343](https://github.com/dmno-dev/varlock/pull/1343)  *(patch)*
  Fix the generated C# module failing to compile when a key is named like a System type it uses (for example ENVIRONMENT or CONVERT).
- [#1345](https://github.com/dmno-dev/varlock/pull/1345)  *(patch)*
  Fix `varlock proxy` serving expired TLS certs after running for 3 days: per-host certs are now re-minted before they expire, and the session CA now lasts 10 years (like a persisted CA) instead of 3 days
- [#1350](https://github.com/dmno-dev/varlock/pull/1350)  *(patch)*
  `varlock load --format env` now single-quotes string values, so values containing `$` are no longer expanded by Docker Compose and other dotenv readers

## 1.25.0
<sub>2026-11-13</sub>

- [#1300](https://github.com/dmno-dev/varlock/pull/1300)  *(minor)*
  Add built-in `timeZone` data type that validates IANA time zone names. Rename the `simple-object` data type to `simpleObject` so all built-in type names are camelCase (`simple-object` still works but logs a deprecation warning).
- [#1281](https://github.com/dmno-dev/varlock/pull/1281)  *(minor)* Thanks [@jsskeen-utah](https://github.com/jsskeen-utah)! - Generated C# modules now decrypt @encryptInjectedEnv blobs using _VARLOCK_ENV_KEY, instead of rejecting them.
- [#1265](https://github.com/dmno-dev/varlock/pull/1265)  *(patch)*
  Proxy: response scrubbing and body substitution no longer corrupt non-UTF-8 bodies (e.g. Go checksum database tiles served as text/plain), HEAD responses keep their `content-length`, and 206 partial responses are no longer rewritten
- [#1269](https://github.com/dmno-dev/varlock/pull/1269)  *(patch)* - `varlock audit` now detects `ENV.KEY` (from `@generatePythonEnv`) and `os.environ.get()` reads in Python files
- [#1271](https://github.com/dmno-dev/varlock/pull/1271)  *(patch)*
  Fix CLI calls occasionally losing stdout/stderr when the command exits quickly under load, which could surface as a vague "unknown" error instead of the real one
- [#1270](https://github.com/dmno-dev/varlock/pull/1270)  *(patch)*
  Reusing an injected env blob (auto-load under `varlock run`) now also re-resolves when an env file it would load, like `.env.local`, was created after the blob was made
- [#1295](https://github.com/dmno-dev/varlock/pull/1295)  *(patch)*
  Accept `VARLOCK_ENV_KEY` (and the other `_VARLOCK_*` config vars without the leading underscore) for platforms like AWS Lambda that reject env var names starting with `_`
- [#1253](https://github.com/dmno-dev/varlock/pull/1253)  *(patch)*
  Native helper packages (`@varlock/native-helper-*`) are now versioned independently and only re-released when their binaries change. varlock still pins exact helper versions.
- [#1296](https://github.com/dmno-dev/varlock/pull/1296)  *(patch)*
  Fix `varlock run` and `varlock proxy run` dropping piped output: output still unread when the command exits, output from background processes it started, and output that a slow reader had not consumed within 1 second
- [#1299](https://github.com/dmno-dev/varlock/pull/1299)  *(patch)* - Fix `varlock run` corrupting multi-byte UTF-8 characters split across chunks of piped output
- [#1286](https://github.com/dmno-dev/varlock/pull/1286)  *(patch)* Thanks [@voiys](https://github.com/voiys)!
  A dependency cycle is now reported even when another item has a schema error, instead of the load stopping with "varlock stopped before the command finished"
- [#1284](https://github.com/dmno-dev/varlock/pull/1284)  *(patch)* Thanks [@voiys](https://github.com/voiys)!
  Resolving a large schema no longer slows down quadratically with the number of items (3,000 items: about 245 ms to 50 ms)
- [#1283](https://github.com/dmno-dev/varlock/pull/1283)  *(patch)* Thanks [@voiys](https://github.com/voiys)! - Key globs with many `*` (in `pick`/`omit`, `--filter` and `@auditIgnoreKeys`) no longer take seconds or minutes to match
- [#1285](https://github.com/dmno-dev/varlock/pull/1285)  *(patch)* Thanks [@voiys](https://github.com/voiys)!
  An error from a decorator's value (for example `@required=forEnv(prod)` when the current environment is not set) is reported once instead of twice
- [#1288](https://github.com/dmno-dev/varlock/pull/1288)  *(patch)* Thanks [@voiys](https://github.com/voiys)! - An item reached by several resolvers at the same time is resolved and validated once instead of once per caller

## 1.24.0
<sub>2026-10-29</sub>

- [#1232](https://github.com/dmno-dev/varlock/pull/1232)  *(minor)*
  Add `varlock load --defer-boot-required` and the `varlock/frozen-env-boot` runtime bundle, used by framework integrations that freeze the env into their build output. A frozen env now warns once at boot when the environment sets a different value for one of its keys. Fix decrypting an encrypted env in Next.js's local edge runtime, and a re-init reverting `__VARLOCK_ENV` to the value it had at process start.
- [#1239](https://github.com/dmno-dev/varlock/pull/1239)  *(minor)*
  New `varlock/auto-init` entry: a single edge-safe import that initializes the runtime from an already-resolved env (decrypting it if needed) and applies all runtime patches, without calling the CLI. The same sequence is available as a function, `initVarlockRuntime()` from `varlock/init`, for code that has to set up its inputs first. The Next.js integration now injects one `varlock/init-bundle` file into both server and edge runtimes (`varlock/init-server` and `varlock/init-edge` remain as aliases of it). `varlock/patch-server-response` now loads node builtins lazily and is a no-op where `node:http` does not exist, so the same init code runs in Node, Bun, Cloudflare Workers and Vercel Edge. The vite, Cloudflare and Astro integrations use it instead of assembling the init sequence module by module; the vite plugin's `ssrEdgeRuntime` option is no longer needed and is ignored.
- [#1227](https://github.com/dmno-dev/varlock/pull/1227)  *(patch)* - Release cache locks when interrupted right after acquiring them, instead of leaving an orphaned lock
- [#1226](https://github.com/dmno-dev/varlock/pull/1226)  *(patch)* - macOS standalone binaries are now Developer ID signed and notarized, with hardened runtime enabled
- [#1255](https://github.com/dmno-dev/varlock/pull/1255)  *(patch)*
  `proxy run --url` now sets `NODE_USE_ENV_PROXY=1` in the child, so Node's built-in `fetch` routes through a remote broker like it does locally.
- [#1256](https://github.com/dmno-dev/varlock/pull/1256)  *(patch)*
  Name the failing keys on the last line of output when config is invalid, so tools that only show the tail of a failed process (e.g. Kubernetes termination messages) say which vars to fix. CLI error summaries are now prefixed with `[varlock]`
- [#1244](https://github.com/dmno-dev/varlock/pull/1244)  *(patch)* Thanks [@bercedev](https://github.com/bercedev)!
  Put `/* eslint-disable */` above `// @ts-nocheck` in generated TypeScript types, so ESLint rules about `@ts-nocheck` no longer report the generated file

## 1.23.0
<sub>2026-10-13</sub>

- [#1219](https://github.com/dmno-dev/varlock/pull/1219)  *(minor)*
  Python codegen: `@generatePythonEnv` now emits a lazily loaded `ENV` object with a documented property per item, so editors show item descriptions, `@docs()` links and deprecations on hover where values are read. `Env` TypedDict fields get docstrings instead of `#` comments.
- [#1220](https://github.com/dmno-dev/varlock/pull/1220)  *(minor)*
  The `url` type now warns on values that only parse because `new URL()` is permissive: anything not written as `scheme://...` (like an SSH key fingerprint `SHA256:...` or `user:pass`), whitespace or control characters, a missing host, and malformed `http`/`https` hosts the parser would otherwise rewrite (`https:///example.com`, `http://0x7f.1`, `https://a..b`). It also warns on protocols other than `http`/`https` when `allowedProtocols` is not set. These become errors in the next major version. New options: `allowedProtocols="*"` allows any protocol, and `allowNoHost=true` allows host-less URLs like `sqlite:///app.db`.
- [#1218](https://github.com/dmno-dev/varlock/pull/1218)  *(patch)*
  `url(allowedDomains=...)` now rejects values whose host other URL parsers could read differently (backslashes, whitespace, percent-encoded or non-ASCII hosts, IPv4 shorthand, missing `scheme://host`), which could let a value pass the allowlist while the app connects elsewhere. Write internationalized hosts in punycode. `url(prependHttps=true)` now prefixes `host:port` values like `localhost:3000`.
- [#1217](https://github.com/dmno-dev/varlock/pull/1217)  *(patch)*
  Telemetry no longer adds latency to CLI commands. Events still in flight when a command finishes are handed to a detached background process instead of being awaited, so `varlock load` and `varlock/auto-load` take the same time with telemetry on or off. The background process runs from the system temp directory, so it never keeps the project directory in use.
- [#1223](https://github.com/dmno-dev/varlock/pull/1223)  *(patch)*
  Commented-out config items (ex: `# API_KEY=prod-value`, including multi-line values) are no longer treated as part of the next item's description, so their values no longer leak into generated types or other description output.
- [#1210](https://github.com/dmno-dev/varlock/pull/1210)  *(patch)* Thanks [@app/pullfrog](https://github.com/app/pullfrog)!
  Report auto-load CLI crashes with their command and original status, and exit with code 1 instead of a native crash code.

## 1.22.0
<sub>2026-10-09</sub>

- [#1153](https://github.com/dmno-dev/varlock/pull/1153)  *(minor)* - Add `and()` and `or()` resolver functions for combining boolean conditions
- [#1161](https://github.com/dmno-dev/varlock/pull/1161)  *(minor)*
  `varlock/auto-load` and the framework integrations now warn when no config items are loaded (no .env files found, or none define items) instead of silently continuing with an empty config. This becomes an error in the next major. Set `_VARLOCK_ALLOW_EMPTY_CONFIG=1` to allow an empty config, which also lets `varlock load` and `varlock run` succeed with an empty config.
- [#1133](https://github.com/dmno-dev/varlock/pull/1133)  *(minor)*
  Bundle the icons used by built-in data types, so `@generateTsTypes` no longer fetches them over the network. Plugins can ship their own icons via `plugin.bundledIcons`, and plugin data types and resolvers without an icon now use the plugin's icon. Also adds an `icons=false` option to leave icons out of generated types entirely.
- [#1181](https://github.com/dmno-dev/varlock/pull/1181)  *(minor)*
  Rename `@redactLogs` to `@redact` (the old name still works as a deprecated alias, with a warning) and add `@redact={stdout=true}` to redact `process.stdout`/`process.stderr` writes (and `Bun.write` to them) in `varlock/auto-load` and framework integrations, using the same non-TTY rule as `varlock run`. Opt-in for now; planned to become the default in the next major. Also adds `@sensitive={redact=false}` to exempt a value that is meant to be printed, and speeds up the partial-match check used by streaming redaction. Fixes `revealSensitiveConfig()`, which printed its 👁 markers around the value and did not work under Bun.
- [#1049](https://github.com/dmno-dev/varlock/pull/1049)  *(minor)*
  Add `varlock freeze` for apps with no framework integration baking env into the build (Elysia, Hono, Fastify, compiled binaries): it resolves every value once at deploy time into an encrypted file that ships inside the release, and with `_VARLOCK_USE_FROZEN_ENV=1` set at runtime the app boots from that file with no varlock CLI, `.env` files, or resolver credentials present. Framework integrations already freeze in build output (`ssrInjectMode: 'resolved-env'`, picked automatically on some platforms), and Cloudflare Workers use `varlock-wrangler deploy`, so those users need nothing new. See the [frozen env guide](https://varlock.dev/guides/frozen-env/) for details, including `@dynamic=boot` for values the platform sets per instance.
- [#1155](https://github.com/dmno-dev/varlock/pull/1155)  *(patch)* Thanks [@timche](https://github.com/timche)!
  Fix `varlock audit` reporting a referenced item as unused when the item referencing it is overridden, either from the process environment or by a higher-priority file
- [#1156](https://github.com/dmno-dev/varlock/pull/1156)  *(patch)*
  Error output fixes:
  - errors thrown from a root decorator are no longer printed twice
  - a failing `exec()` no longer dumps a raw stack trace to stdout (which broke `load --format json-full`); the error now includes the exit code and stderr
  - an invalid static `@cache` value is reported once
  - a root decorator referencing an invalid item now shows that item's errors
  - `json-full` item errors no longer include warnings
- [#1160](https://github.com/dmno-dev/varlock/pull/1160)  *(patch)* - Fix a declared builtin (e.g. `VARLOCK_ENV=`) resolving empty when the `@currentEnv` item depends on it
- [#1165](https://github.com/dmno-dev/varlock/pull/1165)  *(patch)* - Fix `varlock scan --install-hook` failing in git worktrees, and respect `core.hooksPath`
- [#1167](https://github.com/dmno-dev/varlock/pull/1167)  *(patch)*
  Detect Fly.io as a platform (`VARLOCK_PLATFORM=Fly.io`), and warn when `VARLOCK_ENV` is used but only guessed `preview` because the platform reports no environment or branch
- [#1170](https://github.com/dmno-dev/varlock/pull/1170)  *(patch)*
  Fix `varlock proxy` shutdown hanging when a client had read a blocked response over a MITM tunnel, or still held an idle CONNECT tunnel open
- [#1169](https://github.com/dmno-dev/varlock/pull/1169)  *(patch)* Thanks [@JayOfTheKeyboard](https://github.com/JayOfTheKeyboard)!
  Fix the native helper failing with EACCES when varlock runs from a directory the current user cannot enter, such as after `runuser` to a service user from a private home directory. This broke `varlock cache clear` in the standalone binary.
- [#1172](https://github.com/dmno-dev/varlock/pull/1172)  *(patch)*
  Build the standalone binary with Bun 1.4.2, fixing spawn failures when varlock runs from a directory the current user cannot enter
- [#1168](https://github.com/dmno-dev/varlock/pull/1168)  *(patch)*
  `varlock proxy`: `@proxy(path=...)` rules are now matched against the canonical request path (dot segments resolved, repeated slashes collapsed, unreserved percent-escapes decoded), and that canonical path is what is sent upstream. Previously a request spelled `/v1/charges/../refunds/x` did not match a `path="/v1/refunds/**"` block rule even though the upstream routed it to `/v1/refunds/x`. Paths that cannot be canonicalized unambiguously (encoded slashes, backslashes, control characters, `#`, `;` path parameters, `..` above the root, absolute-form request lines inside a tunnel) are now rejected with a 400. A `substituteIn=[path]` value that would itself change the path structure (contains a path separator, dot segment, or query marker) is refused instead of routing the request somewhere the rules never evaluated.
- [#1180](https://github.com/dmno-dev/varlock/pull/1180)  *(patch)*
  `varlock run` and `varlock proxy run` no longer print a "command failed" error when the child handles Ctrl+C (or another forwarded signal) and exits non-zero, e.g. 130
- [#1200](https://github.com/dmno-dev/varlock/pull/1200)  *(patch)* - Fail with a non-zero exit and name the stuck item when a resolver's promise never settles, instead of silently exiting 0
- [#1194](https://github.com/dmno-dev/varlock/pull/1194)  *(patch)*
  `varlock run` and `varlock proxy run` no longer print a failure hint to stdout when the child exits non-zero; the child's exit code is passed through silently. A command that cannot be started is reported on stderr (exit 127 when not found, 126 when not executable)
- [#1195](https://github.com/dmno-dev/varlock/pull/1195)  *(patch)* - Fail instead of using partial output when a provider CLI is killed by a signal
- [#1196](https://github.com/dmno-dev/varlock/pull/1196)  *(patch)*
  Cached pinned `@plugin` packages now load without a registry lookup, so offline loads work after the plugin is cached (e.g. via `varlock install-plugin`). Registry errors now name the plugin and URL.
- [#1202](https://github.com/dmno-dev/varlock/pull/1202)  *(patch)*
  Fix redaction of `--include-internal` values in `varlock run`, and warn when a sensitive number is injected, since numbers are never redacted
- [#1203](https://github.com/dmno-dev/varlock/pull/1203)  *(patch)* - `varlock telemetry disable` no longer sends a usage event or creates an anonymous ID before saving the opt-out

## 1.21.1
<sub>2026-09-29</sub>

- [#1130](https://github.com/dmno-dev/varlock/pull/1130)  *(patch)*
  Error when an unquoted config item value looks like a function call but cannot be parsed as one (e.g. an unquoted arg containing a space), instead of silently using the literal text
- [#1135](https://github.com/dmno-dev/varlock/pull/1135)  *(patch)*
  Run the varlock CLI with Bun when auto-load or an integration is used from a Bun process, so TypeScript local plugins work there
- [#1148](https://github.com/dmno-dev/varlock/pull/1148)  *(patch)* Thanks [@app/pullfrog](https://github.com/app/pullfrog)! - Avoid Node's `DEP0190` warning and support project paths containing spaces when auto-load runs on Windows

## 1.21.0
<sub>2026-09-25</sub>

- [#1112](https://github.com/dmno-dev/varlock/pull/1112)  *(minor)*
  `uuid` type now accepts UUID versions 6-8 (RFC 9562, including UUIDv7) and the MAX UUID, and takes an optional `version` option (e.g. `@type=uuid(version=7)`) to require a specific version.
- [#1124](https://github.com/dmno-dev/varlock/pull/1124)  *(minor)*
  `pick`/`omit` on `@import()` now accept the same selectors as `--filter`: `#tag` to import items tagged with `@tag()` in the imported file, and `!selector` to exclude matches (e.g. `pick=[#frontend, !#internal]` or `pick=[API_*, !API_SECRET]`). Previously a `#tag` entry silently matched nothing. `@setValuesBulk` `pick`/`omit` gain `!` exclusions too; decorator selectors like `@sensitive` are rejected with a clear error in both.

  New `varlock.filter` option in `package.json`: a default `--filter` for `varlock load`/`run`, valid alongside `varlock.loadPath`, so a package can point at a shared root schema and take just its tagged items without a `.env.schema` of its own.
- [#1108](https://github.com/dmno-dev/varlock/pull/1108)  *(patch)*
  Fix an infinite spawn loop when `varlock/auto-load` is preloaded via bun's `bunfig.toml` and bun also serves as `node` (as in bun-only containers): the CLI process spawned by auto-load was preloaded too, and spawned another. The spawned CLI is now tagged with `__VARLOCK_CLI_CHILD` and a preloaded auto-load inside it skips resolving.
- [#1107](https://github.com/dmno-dev/varlock/pull/1107)  *(patch)*
  `varlock audit` no longer tries to lex string, template and regex literals while scanning source files. A quote inside a regex (such as `s.replace(/'/g, "")`), JSX text or a docstring could throw that lexer off and silently hide every env var reference after it in the same file. The scanner now only skips lines that are entirely comments, and references mentioned inside string literals are reported like any other.

  New `@auditIgnoreKeys(KEY, PREFIX_*)` root decorator: keys the audit should never report as missing from the schema, for scanner false positives such as a `process.env.FOO` mentioned inside a string.
- [#1110](https://github.com/dmno-dev/varlock/pull/1110)  *(patch)*
  Fix duplicate encryption daemons, and the repeated Touch ID / Windows Hello prompts they cause, when many varlock processes start at once (an MCP host launching several stdio servers, a parallel task runner). Switching between projects on different varlock versions now only restarts the daemon when its binary actually differs, so versions that ship the same daemon share one biometric session.
- [#1114](https://github.com/dmno-dev/varlock/pull/1114)  *(patch)*
  Plugins whose build is split into several files no longer fail with "No active plugin context" when a chunk loads after the plugin has initialized
- [#1109](https://github.com/dmno-dev/varlock/pull/1109)  *(patch)*
  Auto-load and framework integrations now always run the varlock CLI installed alongside the imported package, and only fall back to a `varlock` on PATH when there is no local install. Previously a globally installed CLI could win over the local one when an app was started directly with `node`, so the runtime library and the CLI could be different versions.
- [#1120](https://github.com/dmno-dev/varlock/pull/1120)  *(patch)*
  Fix duplicate encryption daemons on Windows when many varlock processes start at once, which made each daemon ask for Windows Hello separately.
- [#1121](https://github.com/dmno-dev/varlock/pull/1121)  *(patch)*
  `varlock run` now waits for a child's shutdown handler to finish after forwarding `SIGTERM` or `SIGINT`. Previously, in published builds, varlock exited right after forwarding the signal and killed the child mid-shutdown (for example on `docker stop` with `varlock run` as the container entrypoint). `varlock proxy run` now handles signals the same way: it forwards them to the child and waits, instead of killing it immediately, and propagates the child's real exit status. The `proxy start` daemon's shutdown cleanup is no longer cut short by the same exit hook.

## 1.20.0
<sub>2026-09-17</sub>

- [#1087](https://github.com/dmno-dev/varlock/pull/1087)  *(minor)*
  `regex("pattern", "flags")` is now the one way to write a regex, and takes flags as a second argument: `matches=regex("^[0-9a-f]{7,40}$", "i")`. Passing a pattern as a string still works but is deprecated and produces a warning showing the `regex()` call to use: a bare `/pattern/` string in `matches`, `remap()` match values or `@auditExtraPatterns`, or a plain string in `matches`. A future major version will stop reading strings as regexes, which also means a pattern taken from another variable (`matches=$PATTERN`) will no longer work: write the pattern directly. `regex()` also rejects a `/.../`-wrapped argument instead of silently matching the slashes.
- [#1086](https://github.com/dmno-dev/varlock/pull/1086)  *(patch)*
  Skip the process.env type augmentation when another .d.ts (e.g. wrangler's worker-configuration.d.ts) already declares NodeJS.ProcessEnv, which previously caused a TS2320 conflict. Set processEnv=strict on @generateTsTypes to override.
- [#1097](https://github.com/dmno-dev/varlock/pull/1097)  *(patch)* - Reject `@type=enum` with no members as a schema error instead of accepting a type that no value can satisfy
- [#1052](https://github.com/dmno-dev/varlock/pull/1052)  *(patch)*
  Serialized env blobs (`__VARLOCK_ENV`) now record the format version and the varlock version that produced them. Nothing reads these yet: they exist so future version skew between the varlock that resolved the env and the one consuming it can be detected.

## 1.19.0
<sub>2026-09-12</sub>

- [#1054](https://github.com/dmno-dev/varlock/pull/1054)  *(minor)*
  Check that a value marked sensitive can actually be protected by redaction, which replaces it wherever it appears. Values under 12 characters warn. Values under 3 characters, booleans, numbers, composites with non-string elements, and the `@currentEnv` item are an error when you wrote `@sensitive` on the item, and a warning when `@defaultSensitive` swept it in, so nothing inherited from the default can fail a load. For a number, make it a string to keep leading zeros and precision. Composite values are checked per element, since redaction registers each element on its own. A non-sensitive value that contains a sensitive one now warns. Acknowledge a legitimately short secret with `@sensitive={allowShortValue=true}`; it does not apply under 3 characters. Also fixes sensitive values that are not strings, and the pre-coercion form of a coerced value, being shown unredacted in CLI output.
- [#1008](https://github.com/dmno-dev/varlock/pull/1008)  *(minor)*
  Credential proxy: added request transforms, which let the proxy compute a request's credential itself rather than substituting a placeholder. HMAC signing and Basic auth are built in, and plugins can contribute new transformations.
- [#1068](https://github.com/dmno-dev/varlock/pull/1068)  *(minor)*
  Plugin cache: `getOrSet` now accepts a TTL callback, so a plugin can set the cache lifetime from the value it just fetched (an STS session, an OAuth token, a lease). Also fixes plugin caching to respect the cache mode set via the `@cache` root decorator.
- [#1082](https://github.com/dmno-dev/varlock/pull/1082)  *(minor)* - New `domainFromUrl()` function to extract the host from a URL, and a new `allowIpV6` option on the `domain` type
- [#1075](https://github.com/dmno-dev/varlock/pull/1075)  *(minor)* Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)!
  `varlock audit` can now be taught project-specific env access patterns with `@auditExtraPatterns()`, for code that reads env vars through a wrapper like `configService.get('KEY')`. Add `fileTypes=[tf, yaml]` to a call to limit its patterns to those file types, which is also how the scan reaches file types it skips by default, such as Terraform or Helm values. `@auditIgnorePaths()` and `varlock audit --ignore` can now exclude one specific directory, written as a path (`./apps/docs`, `../`, `~/`, or absolute) instead of only a bare directory name that matches everywhere it appears. A path written without one of those prefixes, or resolving outside the scanned directory, used to silently exclude nothing and is now an error that names the fix. Also fixes the scanner reporting commented-out code inside template literal interpolations (`${/* ... */ ...}`) as live env references.
- [#1060](https://github.com/dmno-dev/varlock/pull/1060)  *(patch)* - Find the Varlock CLI next to Bun-compiled workspace executables.
- [#1064](https://github.com/dmno-dev/varlock/pull/1064)  *(patch)*
  Data type fixes. `@type=enum` now matches numeric and boolean members against string values from `process.env` and `overrideValues`, so `LEVEL=2` or `FLAG=true` from CI satisfies `enum(1, 2, 3)` / `enum(true, false)`. `@type=url` matches `allowedDomains` in full against the URL host instead of as a substring, which previously let `example.com` pass an allowlist of `myexample.com`; write two or more hosts as an array (`allowedDomains=[a.com, b.com]`), since a comma inside a single string now errors and names the array to use. An `allowedDomains` entry without a port now allows any port, so `allowedDomains=[localhost]` accepts `http://localhost:3000`; add a port to pin it. Each entry must be a hostname with an optional port; an empty list, or a scheme, path, or credentials in an entry, now errors instead of silently matching the wrong host or nothing at all. VS Code diagnostics for `allowedDomains`, `allowedProtocols` and `noTrailingSlash` were reporting different results than an actual load, and now match. `@env-spec/parser` exports `autoCoerce` so tooling can classify unquoted values exactly as the parser does. `@type=url(noTrailingSlash=true)` now also catches a trailing slash that is followed by a query string or hash, such as `https://example.com/path/?q=1`. `@type=ip(version=6)` accepts IPv4-mapped addresses like `::ffff:192.168.1.1`. `@type=md5` accepts uppercase hex and normalizes it to lowercase. `@type=port` rejects non-integers such as `80.5`.
- [#1065](https://github.com/dmno-dev/varlock/pull/1065)  *(patch)*
  A leak detected in `ServerResponse.end` no longer leaves the HTTP client hanging. The response is finished before the leak error is rethrown (a plaintext 500 if the headers have not gone out yet, otherwise the connection is closed), so a Next.js Pages Router `res.json()` that would have leaked a sensitive value fails the request instead of stalling the client on a body that never arrives.
- [#1066](https://github.com/dmno-dev/varlock/pull/1066)  *(patch)*
  `@currentEnv=$FLAG` can now reference a key brought in by `@import`, including a partial import that lists the flag in `pick=[...]`. Previously the flag had to be defined in the same file, which broke monorepo schemas that import a shared `DEPLOY_ENV`. A missing flag still errors, now naming the import as a way to provide it. An auto-loaded `.env` value on its own does not satisfy the flag or trigger `.env.<env>` loading. A `@currentEnv` declared in an imported file now also carries through a partial import when the flag is included in the filter. Directory imports declared before the import that provides the flag are rejected with an error asking you to reorder.
- [#1072](https://github.com/dmno-dev/varlock/pull/1072)  *(patch)* - Report loading/parse errors before resolving values, instead of crashing with `expected dataType to be set`
- [#1079](https://github.com/dmno-dev/varlock/pull/1079)  *(patch)*
  varlock load/run no longer spawns the native encryption helper unless encrypted values or the disk cache are actually used. Fixes multi-second startup on WSL 2 for projects with no encrypted values.

## 1.18.0
<sub>2026-09-01</sub>

- [#1038](https://github.com/dmno-dev/varlock/pull/1038)  *(minor)*
  Behavior change: schema items that resolve to undefined are no longer injected into process.env as empty strings by auto-load, matching `varlock run` and the documented `VAR=` semantics (so `process.env.MY_VAR ?? 'fallback'` works). `varlock load --format shell` now also skips them. If your code relies on unset vars being `""`, add `# @injectUndefinedAsEmpty` to your `.env.schema` header to restore the old behavior; when set, generated types mark process.env keys as always-present strings (optional enums become `"a" | "b" | ""`).
- [#1045](https://github.com/dmno-dev/varlock/pull/1045)  *(minor)*
  New `domain` data type for validating bare domain names (hostnames), with options for wildcards, single-label hostnames, IPv4 values (for HOST-style vars), lowercasing, and regex matching
- [#1043](https://github.com/dmno-dev/varlock/pull/1043)  *(minor)* Thanks [@app/pullfrog](https://github.com/app/pullfrog)! - Added allowed protocol validation for URL values.
- [#1046](https://github.com/dmno-dev/varlock/pull/1046)  *(minor)*
  Proxy: a placeholder appearing in a request surface its rule doesn't substitute in (e.g. the body under the default header-only targets) is now skipped (forwarded unsubstituted) and logged as a skipped-placeholder audit event, instead of blocking the request. Blocking still applies to occurrences off the named path/param within a body:<path> or query:<param> target.

  The `maxOccurrences` option has been removed. Each `substituteIn` target is now worth one substitution per request, so listing a target is what grants it an occurrence: an API that carries the secret in two places just names both (`substituteIn=["header:authorization", "body:signature"]`) instead of raising a count. A repeat at the same target still blocks. Setting `maxOccurrences` is now a schema error that points at the replacement.
- [#1051](https://github.com/dmno-dev/varlock/pull/1051)  *(minor)*
  Fix "exports is not defined in ES module scope" when using varlockNextConfigPlugin in a next.config.ts file. varlock now ships CJS builds of its runtime entry points (varlock/env, varlock/patch-console, varlock/patch-server-response, varlock/encrypt-env, varlock/exec-sync-varlock) via the `require` condition, so requiring them from CommonJS works through Next's TypeScript config loader and on Node versions without require(esm) support (below 22.12).
- [#981](https://github.com/dmno-dev/varlock/pull/981)  *(patch)* - Fix leak detection missing sensitive values split across response chunks
- [#1035](https://github.com/dmno-dev/varlock/pull/1035)  *(patch)* Thanks [@app/pullfrog](https://github.com/app/pullfrog)! - Fix `encrypt --file` crashing when confirming values to encrypt
- [#1042](https://github.com/dmno-dev/varlock/pull/1042)  *(patch)*
  auto-load and framework integrations no longer pass NODE_OPTIONS to the varlock CLI subprocess, so preloaded modules (e.g. NODE_OPTIONS="-r next-logger") can no longer corrupt its output and crash env loading
- [#1050](https://github.com/dmno-dev/varlock/pull/1050)  *(patch)* - Fix `@currentEnv` from an import losing to the `--env` fallback when loading a directory's own `.env.[env]` files
- [#1055](https://github.com/dmno-dev/varlock/pull/1055)  *(patch)*
  Fixes runtime-provided env vars being deleted from `process.env` when a server boots from the env snapshot baked into the build output (e.g. a Next.js standalone container where the varlock CLI is unavailable). Introduced in 1.17.1, this could take down a service that passes config at boot with `docker run -e ...`.

## 1.17.1
<sub>2026-08-25</sub>

- [#1020](https://github.com/dmno-dev/varlock/pull/1020)  *(patch)* - track proxy subcommand usage in telemetry
- [#1020](https://github.com/dmno-dev/varlock/pull/1020)  *(patch)* - fix telemetry events being dropped when a command exits before the request finishes
- [#987](https://github.com/dmno-dev/varlock/pull/987)  *(patch)*
  Fix package.json entry points - remove references to files that were never built and declare import/require conditions explicitly
- [#1023](https://github.com/dmno-dev/varlock/pull/1023)  *(patch)* - upgrade gunshi to 0.37.1
- [#1023](https://github.com/dmno-dev/varlock/pull/1023)  *(patch)* - clearer errors for unknown flags, unknown commands, and bad option values
- [#1023](https://github.com/dmno-dev/varlock/pull/1023)  *(patch)* - track every CLI subcommand automatically and report schema usage as its own event
- [#1025](https://github.com/dmno-dev/varlock/pull/1025)  *(patch)* - lazy-load CLI command implementations so startup does not parse every command
- [#1029](https://github.com/dmno-dev/varlock/pull/1029)  *(patch)*
  Injected env blob reuse now detects .env source file edits: auto-load and varlock run re-resolve instead of serving stale values when a source file changed since the blob was created
- [#1021](https://github.com/dmno-dev/varlock/pull/1021)  *(patch)* - Build with tsdown instead of tsup; published files now use explicit .mjs/.cjs extensions.

## 1.17.0
<sub>2026-08-18</sub>

- [#1013](https://github.com/dmno-dev/varlock/pull/1013)  *(minor)*
  printenv: new --template flag renders a string template with resolved values (with optional --escape json), e.g. auth headers JSON for an MCP headersHelper
- [#1006](https://github.com/dmno-dev/varlock/pull/1006)  *(minor)*
  Native local-encryption helper binaries now ship as per-platform optional dependencies (@varlock/native-helper-*), so npm installs only download the binaries for your own platform (on Linux this includes the Windows helper, which WSL needs)
- [#1000](https://github.com/dmno-dev/varlock/pull/1000)  *(patch)*
  Exit cleanly instead of crashing when CLI output is piped into a consumer that closes early (e.g. `varlock flatten | head -3`)
- [#1004](https://github.com/dmno-dev/varlock/pull/1004)  *(patch)*
  Ship the Linux local-encryption helper binaries uncompressed. UPX packing caused antivirus false positives (Defender Wacatac.C!ml) during install.
- [#1007](https://github.com/dmno-dev/varlock/pull/1007)  *(patch)*
  varlock flatten no longer needs to detect a workspace root - any @import path that resolves on disk is flattened, including in non-JS monorepos
- [#1007](https://github.com/dmno-dev/varlock/pull/1007)  *(patch)*
  Clearer errors for Windows-style @import/@plugin paths, which are not supported (use forward slashes, or a relative/~ path instead of a drive letter)
- [#1015](https://github.com/dmno-dev/varlock/pull/1015)  *(patch)* - Replace the semver dependency with verkit, a smaller tree-shakeable alternative
- [#1016](https://github.com/dmno-dev/varlock/pull/1016)  *(patch)*
  Redact sensitive values from Error objects passed to console methods, and fix console redaction of plain objects that could not survive a JSON round-trip (nested errors, circular references, bigints, dates)

## 1.16.1
<sub>2026-08-08</sub>

- [#986](https://github.com/dmno-dev/varlock/pull/986)  *(patch)* Thanks [@jdalton](https://github.com/jdalton)!
  Telemetry now honors the `DO_NOT_TRACK` environment variable, alongside the existing `VARLOCK_TELEMETRY_DISABLED` var and config file settings.
- [#984](https://github.com/dmno-dev/varlock/pull/984)  *(patch)*
  fix `@preventLeak` breaking srvx-based servers (TanStack Start, Nitro) by patching the global Response with a proxy instead of a subclass

## 1.16.0
<sub>2026-07-31</sub>

- [#968](https://github.com/dmno-dev/varlock/pull/968)  *(minor)*
  varlock/auto-load and varlock run now reuse an injected __VARLOCK_ENV blob instead of re-resolving, when it was resolved in the same directory. Set _VARLOCK_USE_INJECTED_ENV=1 to always trust an injected blob (e.g. handing env into a sandbox with no .env files), or 0 to always re-resolve.
- [#965](https://github.com/dmno-dev/varlock/pull/965)  *(minor)*
  proxy run --url now dials its tunnel through an HTTP proxy (HTTP(S)_PROXY/NO_PROXY), so a sandboxed agent whose only egress is a proxy gateway (e.g. Docker Sandboxes) can reach a broker
- [#969](https://github.com/dmno-dev/varlock/pull/969)  *(patch)*
  `varlock proxy reload` no longer requires the schema to resolve in the requesting shell: the proxy validates the edit in its own context before applying and reports failures back, so a remote broker can be reloaded with a bare provider exec

## 1.15.0
<sub>2026-07-31</sub>

- [#960](https://github.com/dmno-dev/varlock/pull/960)  *(minor)* - Add generateOtp() for generating TOTP 2FA codes
- [#931](https://github.com/dmno-dev/varlock/pull/931)  *(minor)* - proxy: `--persist-ca` keeps a broker's CA across restarts so clients that already trust it keep working
- [#931](https://github.com/dmno-dev/varlock/pull/931)  *(minor)*
  Reach the credential proxy from another machine or a remote sandbox, with no external tunnel tool. `varlock proxy start` / `run` gain `--expose` (optionally `--expose=<addr>`) to bind off-loopback and serve a built-in CONNECT-over-WebSocket tunnel, so a client behind provider HTTP ingress (E2B, Modal, ...) can route through it. Enabling the tunnel mints a per-session data-plane token that clients must present (pin it with `VARLOCK_PROXY_TOKEN`), while loopback clients stay exempt and the control endpoint stays loopback-only. `varlock proxy run --url <wss-url> -- <command>` (with the token in `VARLOCK_PROXY_TOKEN`, or `--token`) runs the command through a broker running elsewhere: it opens the tunnel, self-wires the env and CA certs from the broker, and only ever holds placeholders. `varlock proxy env` also gains `--full` (emit the whole child-view env, not just the wiring) with `--proxy-url` / `--cert-dir` to repoint it, for wiring a client manually. New `varlock proxy token` prints a session's data-plane token, so a minted one can be read back rather than scraped from logs; the startup banner now withholds it unless stdout is a terminal.
- [#955](https://github.com/dmno-dev/varlock/pull/955)  *(patch)*
  The install script now verifies the sha256 of the downloaded archive against the release's published checksums.txt, and fails without installing on a mismatch.

## 1.14.1
<sub>2026-07-29</sub>

- [#939](https://github.com/dmno-dev/varlock/pull/939)  *(patch)* - fix stray backtick in local-encryption docs URL shown by varlock init --agent
- [#956](https://github.com/dmno-dev/varlock/pull/956)  *(patch)* Thanks [@app/pullfrog](https://github.com/app/pullfrog)! - Apply pick and omit filters to directory imports.

## 1.14.0
<sub>2026-07-28</sub>

- [#930](https://github.com/dmno-dev/varlock/pull/930)  *(minor)*
  New `varlock flatten` command: collapses the @import graph into a self-contained directory (rewriting import paths, pinning plugin versions) so a single package can be deployed without the rest of the monorepo, e.g. in Docker builds
- [#934](https://github.com/dmno-dev/varlock/pull/934)  *(minor)*
  Proxy: secrets are now substituted into request headers only by default (excluding common forward/log headers like cookie and x-forwarded-*), and a placeholder may appear at most once per request. Widen with @proxy(substituteIn=[...]) using targets like header:authorization, path, query:api_key, or body:client_secret (body always needs a path; use body:* for bodies that can't be parsed into one), and raise the cap with maxOccurrences. This prevents an injected secret from being swapped into a request body, query, or unintended header where it could be exfiltrated.
- [#750](https://github.com/dmno-dev/varlock/pull/750)  *(minor)*
  Add `@dynamic` selector to the `--filter` language (`!@dynamic` selects static items). Decorator-based filters (`@dynamic`/`@sensitive`/`@required`) now scope resolution and validation to selected items, so e.g. a build-time `--filter='!@dynamic'` skips runtime-only vars entirely, including their `@required` checks
- [#750](https://github.com/dmno-dev/varlock/pull/750)  *(minor)* - Add static/dynamic config controls and dynamic+public framework/runtime support
- [#933](https://github.com/dmno-dev/varlock/pull/933)  *(patch)* - fix `varlock audit` ignoring `@auditIgnore` on schema items
- [#930](https://github.com/dmno-dev/varlock/pull/930)  *(patch)*
  plugins now work in shell-less/distroless images: tarballs extract natively (no `tar`/shell dependency), and `varlock flatten --vendor-plugins` copies plugins into the output for a fully self-contained artifact
- [#924](https://github.com/dmno-dev/varlock/pull/924)  *(patch)*
  Reduce published package size: build the proxy cert authority from low-level asn1 packages instead of @peculiar/x509, and strip bundled third-party source text from release sourcemaps
- [#937](https://github.com/dmno-dev/varlock/pull/937)  *(patch)*
  proxy client compatibility fixes: minted MITM certs now include subject/authority key identifiers so strict TLS verifiers (python 3.13+ urllib/httpx defaults) accept them; the injected env now sets NODE_USE_ENV_PROXY=1 so Node's built-in fetch (node 24+) routes through the proxy instead of silently bypassing it, and DENO_CERT so Deno trusts the proxy CA; Proxy-Authorization from clients is stripped instead of forwarded upstream
- [#946](https://github.com/dmno-dev/varlock/pull/946)  *(patch)*
  Root decorators (@initAws, etc) now resolve the full dependency chain of items referenced in their args, instead of only the directly referenced items
- [#947](https://github.com/dmno-dev/varlock/pull/947)  *(patch)* - ENV is no longer exported from the package root; import it from `varlock/env` instead
- [#943](https://github.com/dmno-dev/varlock/pull/943)  *(patch)*
  Cache locks left behind by an interrupted run are now reclaimed immediately instead of stalling later runs for several minutes and hiding the real error. `varlock cache clear` also clears locks.
- [#949](https://github.com/dmno-dev/varlock/pull/949)  *(patch)*
  Fix proxy MITM certs that occasionally failed to load: roughly 1 in 512 minted certs got a non-minimal DER serial number, which strict TLS parsers reject

## 1.13.0
<sub>2026-07-21</sub>

- [#918](https://github.com/dmno-dev/varlock/pull/918)  *(minor)*
  Report load failures to error trackers. `varlock/auto-load` can now throw the load error (instead of exiting silently) so a reporter like Sentry can capture it. Opt in with a `globalThis._varlockOnLoadError` hook (called with the error and the values that did resolve), or set `_VARLOCK_THROW_ON_LOAD_ERROR=1` when a reporter is already initialized. Default behavior is unchanged.
- [#917](https://github.com/dmno-dev/varlock/pull/917)  *(minor)*
  Add array and object value types: `@type=array(...)` and `@type=record(...)` with per-element validation, native `[a, b]` / `{k=v}` literal values, JSON and separator string input, configurable serialization back to process.env, per-element redaction, and typed code generation across languages
- [#908](https://github.com/dmno-dev/varlock/pull/908)  *(patch)* - Reject numeric Infinity/-Infinity in number coercion
- [#910](https://github.com/dmno-dev/varlock/pull/910)  *(patch)* - Honor falsy schema overrides for builtin vars like VARLOCK_IS_CI
- [#913](https://github.com/dmno-dev/varlock/pull/913)  *(patch)* - Scan Buffer chunks in ServerResponse.end for leaks
- [#920](https://github.com/dmno-dev/varlock/pull/920)  *(patch)*
  Fix refs in the `@cache` root decorator value (e.g. `@cache=if($USE_CACHE, "memory", "disabled")`) silently resolving as undefined
- [#911](https://github.com/dmno-dev/varlock/pull/911)  *(patch)*
  Resolve dynamic arguments in forEnv(); a forEnv() argument that resolves to undefined is now an error instead of silently comparing against "undefined"
- [#895](https://github.com/dmno-dev/varlock/pull/895)  *(patch)* Thanks [@cturner8](https://github.com/cturner8)!
  install.sh now installs varlock-local-encrypt.exe on WSL so local encryption can use the Windows TPM/Hello backend (pass --skip-win-exe to opt out)
- [#923](https://github.com/dmno-dev/varlock/pull/923)  *(patch)* - Fix varlock run OOM when child command is a bare PATH binary like node (shebang probe no longer reads the whole file)
- [#922](https://github.com/dmno-dev/varlock/pull/922)  *(patch)* - Add --plain flag to generate-key for piping into platform CLIs

## 1.12.0
<sub>2026-07-20</sub>

- [#892](https://github.com/dmno-dev/varlock/pull/892)  *(minor)* - Add `@generateJavaEnv` and `@generateCsharpEnv` loadable env modules (typed Env, loader, sensitive keys)
- [#780](https://github.com/dmno-dev/varlock/pull/780)  *(patch)*
  `@encryptInjectedEnv` is now honored when `varlock run` / `varlock proxy run` inject the env blob.

  Previously the setting only applied to the library auto-load path and build-time integrations; the CLI spawn paths injected a plaintext `__VARLOCK_ENV` blob and merely forwarded a pre-existing key. In blob-only inject mode (`--inject blob`), the blob is now encrypted with an ephemeral key carried alongside it, so resolved values never sit in plaintext in the child's environment. This is leak resistance (crash reporters, env dumps, logs), not protection from an attacker who can read the full environment.
- [#780](https://github.com/dmno-dev/varlock/pull/780)  *(patch)*
  Add `varlock proxy`: a local credential proxy for AI agents (preview).

  Run an agent (or any untrusted tool) through a local MITM proxy so it only ever sees placeholder secrets: real values are injected at the wire (bound to a verified upstream TLS identity), responses are scrubbed back to placeholders, and every request is policy-checked and audited. Mark a secret with `@proxy(domain="api.example.com")`; sensitive items are shown to the child as placeholders by default, with `@proxy=passthrough` / `@proxy=omit` escape hatches. Route with host/path/method rules (`block`, `approval`), set egress with `@proxyConfig={egress="strict"}`, and hot-reload live policy with `varlock proxy reload`. Sessions are durable and auditable (`varlock proxy status` / `rules` / `audit`); `proxy start` runs a daemon with a live request log that other `proxy run` invocations attach to. Add `proxy run --sandbox` to run the agent in a sandbox whose only egress is the proxy: a built-in macOS credential + egress jail, or `--sandbox=docker` (`=podman`) to run it in a container while your secrets stay on the host. Preview: on its own the proxy is same-uid and raises the bar rather than being a boundary; `--sandbox` (or a container) is what makes it one. See the [proxy guide](https://varlock.dev/guides/proxy/).
- [#907](https://github.com/dmno-dev/varlock/pull/907)  *(patch)*
  Fix nested `varlock run`: a command-local override (`FOO=bar varlock ...`) inside a parent `varlock run` now wins over the parent's injected value again, instead of being clobbered by the re-injected env blob.

## 1.11.0
<sub>2026-07-15</sub>

- [#873](https://github.com/dmno-dev/varlock/pull/873)  *(minor)*
  Add `--filter` flag to `load`/`run` for selecting env vars by key/glob, `@sensitive`/`@required`, or tags (new `@tag()` item decorator). Also add a matching `filter=` arg to `@generate*` code-generation decorators, so a single schema can emit multiple generated files scoped to different subsets.
- [#871](https://github.com/dmno-dev/varlock/pull/871)  *(minor)*
  Add detection for Railway, AWS Amplify, Google Cloud Run, Deno Deploy, Zeabur, and Firebase App Hosting; detect dev sandboxes (CodeSandbox, StackBlitz, GitHub Codespaces, Gitpod, Replit) with isCI: false; add detectRuntime/detectOs and expose them as VARLOCK_RUNTIME/VARLOCK_OS builtin variables.

  Also fixes several incorrect env var names found during a std-env doc audit: GitHub Actions PR number (was reading a non-existent variable), GitLab MR number (was using the instance-wide ID instead of the IID), Netlify build URL (double `https://`), Semaphore PR number (Classic-only variable), Azure Pipelines PR number (prefers the GitHub-facing number), and Bitbucket repo owner (deprecated variable). Adds repo extraction for Bitrise.

  A second pass against std-env's actual detection logic found three more real gaps: Vercel and Netlify now report `isCI: false` when running their local dev servers (`vercel dev`, `netlify dev`) instead of always reporting CI; StackBlitz detection now also requires the WebContainer runtime marker (matching std-env) instead of a weak SHELL-only heuristic that could misfire; and `detectRuntime`'s `isNode` flag now matches std-env's semantics (stays `true` under Bun/Deno's Node-compat mode).
- [#874](https://github.com/dmno-dev/varlock/pull/874)  *(patch)*
  Fix: `varlock load --format json-full` no longer includes `@internal` items by default (pass `--include-internal` to opt in for local debugging). Framework integrations shell out to this exact command to get their injected config, so this closes a leak where an `@internal` secret-zero credential could reach client/SSR runtime code.
- [#882](https://github.com/dmno-dev/varlock/pull/882)  *(patch)*
  Docs: clarify that _VARLOCK_ENV_KEY encrypts the injected env blob (not an encrypted() resolver), and drop the stale plugin count from the package README
- [#884](https://github.com/dmno-dev/varlock/pull/884)  *(patch)* - Refuse to write back encrypted values to non-regular source files (FIFO/pipe) with a clear error instead of blocking

## 1.10.0
<sub>2026-07-06</sub>

- [#849](https://github.com/dmno-dev/varlock/pull/849)  *(minor)*
  Generate code for Python, Rust, Go, and PHP with new per-language decorators (`@generatePythonEnv`, `@generateRustEnv`, `@generateGoEnv`, `@generatePhpEnv`). Each emits a self-contained, idiomatic module — typed coerced values, a loader that parses the injected env, and a `SENSITIVE_KEYS` constant — so it's usable out of the box. The TypeScript generator moves to `@generateTsTypes` and gains options to control `process.env`/`import.meta.env` augmentation and a monorepo-friendly `exposeEnv=local` mode. `@generateTypes(lang=ts)` still works as a deprecated alias. The `varlock typegen` command is renamed to `varlock codegen` (with `typegen` kept as a deprecated alias). Note: `@disableProcessEnvInjection` now requires a static `true`/`false` value — env-dependent values like `forEnv(prod)` are a schema error, since generated code must not differ per environment.
- [#853](https://github.com/dmno-dev/varlock/pull/853)  *(patch)* - Reject unknown or misspelled CLI flags with a did-you-mean suggestion instead of silently ignoring them
- [#861](https://github.com/dmno-dev/varlock/pull/861)  *(patch)*
  Runtime leak detection now catches secrets in compressed responses: gzipped responses that fit in a single chunk (i.e. most pages) were never scanned, so browsers — which always send `Accept-Encoding: gzip` — could receive leaked sensitive values the scanner should have blocked. Brotli and zstd responses are now scanned too, and compressed chunks containing a leak fail closed (the response is killed) instead of passing through.

  Note: since most browser traffic previously bypassed the scanner, an app with an existing undetected leak will start seeing those responses blocked after upgrading — look for `DETECTED LEAKED SENSITIVE CONFIG` in server logs, which names the offending config key.
- [#861](https://github.com/dmno-dev/varlock/pull/861)  *(patch)*
  Runtime fixes: env state is now shared across bundled copies of `varlock/env` (fixes stale values after env reloads when a bundler duplicates the module, including cleanup of `process.env` keys removed between reloads), and `node:crypto` is loaded lazily — with encrypted env blobs decrypting via WebCrypto on edge runtimes that lack it entirely (e.g. Vercel Edge). Minimum supported Node version is now 22.3.
- [#854](https://github.com/dmno-dev/varlock/pull/854)  *(patch)*
  Windows local encryption now uses TPM-sealed keys via NCrypt when available; existing DPAPI keys auto-upgrade on the next decrypt.
- [#865](https://github.com/dmno-dev/varlock/pull/865)  *(patch)*
  icon fetching during type generation now ignores failed responses, times out after 2s, and doesn't retry failed icons within a run
- [#866](https://github.com/dmno-dev/varlock/pull/866)  *(patch)*
  plugin-registered data types can now declare `coercedType` so generated env modules type their fields correctly (previously they always emitted as strings)

## 1.9.0
<sub>2026-06-25</sub>

- [#835](https://github.com/dmno-dev/varlock/pull/835)  *(minor)* - Add `varlock keychain` commands to manage macOS Keychain-backed secrets.
- [#830](https://github.com/dmno-dev/varlock/pull/830)  *(patch)*
  Improved `audit` and `init` env var scanning in monorepos:

  - Scanning no longer descends into child packages — any subdirectory with its own `package.json` or `.env.schema` is treated as a separate package and skipped. This fixes spurious results and makes scanning much faster.
  - Pure execution-environment plumbing (`PATH`, `HOME`, `SHELL`, `NODE_OPTIONS`, `npm_*`, etc.) is no longer reported as "missing in schema" by `audit`, nor added to inferred schemas by `init`. App-meaningful vars like `NODE_ENV` and CI variables are still reported.

## 1.8.0
<sub>2026-06-23</sub>

- [#817](https://github.com/dmno-dev/varlock/pull/817)  *(minor)* - Add @internal decorator to mark items used only by varlock (e.g. a secret-zero token) so they are resolved but not injected into your app
- [#818](https://github.com/dmno-dev/varlock/pull/818)  *(minor)* - Enrich CLI telemetry with plugin, integration, and schema feature context.
- [#811](https://github.com/dmno-dev/varlock/pull/811)  *(patch)* - Stop UPX on Windows native encrypt binary, sign via Azure Artifact Signing, and publish SHA256SUMS for native helpers
- [#812](https://github.com/dmno-dev/varlock/pull/812)  *(patch)* - varlock run now forwards termination signals (SIGTERM/SIGINT/SIGHUP/SIGQUIT) to the child process and propagates its exit status faithfully (128+N on signal death), making it safe to use as a container ENTRYPOINT / PID 1
- [#799](https://github.com/dmno-dev/varlock/pull/799)  *(patch)* - Update gunshi to 0.35. `varlock cache status`/`clear` are now proper subcommands with scoped help and completion, and `printenv`/`explain`/`reveal`/`scan`/`audit` now declare their positional arguments so they appear in `--help` and shell completion.

## 1.7.2
<sub>2026-06-19</sub>

- [#806](https://github.com/dmno-dev/varlock/pull/806)  *(patch)* - Fix typegen leaking keys that exist only in a plain .env (not declared in .env.schema) into generated types. `varlock typegen` now also reports any such ignored keys.
- [#809](https://github.com/dmno-dev/varlock/pull/809)  *(patch)* - Detect circular @import() between schemas and fail with a clear error instead of crashing
- [#808](https://github.com/dmno-dev/varlock/pull/808)  *(patch)* - Bundle the varlock agent skill in the npm package so agents can discover version-pinned guidance from node_modules

## 1.7.1
<sub>2026-06-17</sub>

- [#790](https://github.com/dmno-dev/varlock/pull/790)  *(patch)* - Fix typed builtin vars (e.g. boolean VARLOCK_IS_CI) being stringified when referenced from root decorators like @import/@initOp, which broke not()/if() logic
- [#794](https://github.com/dmno-dev/varlock/pull/794)  *(patch)* - Object and array literals can now span multiple lines. Inside decorators each continuation line is prefixed with `#` (like multi-line function calls), e.g. a long `@import(./.env.shared, pick=[ ... ])` key list; literals nested in item-value function calls use plain newlines. Single-line literals are unchanged.
  Multi-line literals and function calls also support `#` comments — full-line entries can be commented out (`# # OLD_KEY,`) and individual entries annotated with trailing comments (`# KEY, # note`).
  The VSCode extension's syntax highlighting now understands object/array literals (single- and multi-line) and these inline comments.

## 1.7.0
<sub>2026-06-16</sub>

- [#783](https://github.com/dmno-dev/varlock/pull/783)  *(minor)* - Add per-item leak-detection opt-out via `@sensitive={preventLeaks=false}`. Secrets that legitimately leave the system (e.g. an API endpoint that returns a secret to another service) can be excluded from runtime leak detection while still being redacted in logs. The options form also accepts `enabled` to toggle sensitivity (including dynamically, e.g. `@sensitive={enabled=forEnv(production)}`).
  Adds standalone object (`{key=value}`) and array (`[a, b, c]`) literals to the env-spec grammar, usable as decorator values and function-call arguments (including nested). `()` remains reserved for function calls.
- [#786](https://github.com/dmno-dev/varlock/pull/786)  *(minor)* - `@setValuesBulk` and `@import` support `pick`/`omit` key filters.
  Filter which keys are brought in with `pick` (allowlist) or `omit` (denylist) array args — e.g. `@setValuesBulk(opLoadEnvironment(env-id), pick=[API_KEY, DB_*])` or `@import(./.env.shared, omit=[LEGACY_TOKEN])`. By default every key is included; `pick` and `omit` can't be combined, and both accept simple globs (`*`, `?`).
  For `@import`, listing keys as positional args (`@import(./.env.shared, KEY1, KEY2)`) is now deprecated in favor of `pick=[...]` — it still works but warns.

## 1.6.1
<sub>2026-06-11</sub>

- [#770](https://github.com/dmno-dev/varlock/pull/770)  *(patch)* - **Fix:** `varlock run` no longer breaks interactive TTY tools (`psql`, `claude`, etc.). Previously redaction always piped stdout/stderr, which broke raw-TTY behavior unless you passed `--no-redact-stdout`.
  Redaction is now auto-detected per stream: output attached to an interactive terminal passes through directly (preserving raw TTY behavior), while piped or redirected output (CI logs, files, pipes) is still redacted — that's where leaked secrets actually persist. Detection is per stream, so `varlock run -- app | tee log.txt` redacts stdout while stderr (still on the terminal) passes through.
  - Add `--redact-stdout` / `_VARLOCK_REDACT_STDOUT` to override the auto-detection: force redaction of piped output (e.g. to override `@redactLogs=false`). Forcing redaction while attached to an interactive terminal errors, since it isn't possible without breaking TTY behavior. The flag takes precedence over the env var.
  - Fix a leak where a secret split across stream chunk boundaries escaped redaction.
  - Exclude all reserved `_VARLOCK_*` keys from the injected env blob, generated types, and override provenance (previously only `_VARLOCK_ENV_KEY` / `_VARLOCK_CACHE_KEY` were excluded), and scope override provenance to actual schema config keys instead of mirroring every `process.env` key. Warn when a user defines a config item using the reserved `_VARLOCK_` prefix.

## 1.6.0
<sub>2026-06-10</sub>

- [#577](https://github.com/dmno-dev/varlock/pull/577)  *(minor)* - - Add caching system: `cache()` resolver, plugin cache API, encrypted JSON store (file mode `0600`), `varlock cache` CLI with TTY-aware browser and `--yes` confirm for `clear`.
  - Cache TTLs use the shared duration format; `"forever"` caches until manually cleared (the default for `cache()`), setting a plugin's `cacheTtl` to `false` (or an empty string) disables caching, and a TTL of `0` is rejected as ambiguous.
  - Cached values are individually encrypted and bound to their cache key, so entries cannot be swapped or replayed within the cache file.
  - `--clear-cache` always clears the persistent disk cache, including when combined with `--skip-cache`; `@cache=disk` warns when used in CI or with the file-based encryption fallback.
  - Add random value generators backed by `node:crypto`: `randomNum()` (integer by default, float when `precision` is set), `randomUuid()`, `randomHex()` (string-length by default, `bytes=true` for byte-length), `randomString()` (uses rejection sampling for unbiased output across any charset).
  - Add `duration` data type: accepts flexible string/number input (`"1h"`, `"30m"`, `"500ms"`, `2000`, `"2days"`) and coerces to a number in a configurable output unit (`ms` default; `seconds`, `minutes`, `hours`, `days`, `weeks`). Only plain decimal number formats are accepted, and sub-millisecond durations are rejected. Same parser is used by `cache(..., ttl=...)` and the plugin `cacheTtl` option.
  - When `_VARLOCK_CACHE_KEY` is set (e.g. as a CI secret; same format as `_VARLOCK_ENV_KEY`, but a separate var since that one can be ephemeral), `auto` cache mode uses a disk cache encrypted with that key instead of falling back to memory — enabling shared caching across CI processes without the key ever touching disk. Each key gets its own cache file, named by key fingerprint.
  - `@cache` can be set dynamically with functions (e.g. `@cache=forEnv(dev, "disk")`); invalid resolved values surface as schema errors.
  - Plaintext is passed to the native encryption binary via stdin instead of argv so it never appears in process listings (the macOS enclave binary gained `--data-stdin` support); debug logging no longer includes encrypt/decrypt payloads.
  - Plugin opt-in caching via `cacheTtl` is documented per plugin — see the plugin packages' own changelogs.
- [#757](https://github.com/dmno-dev/varlock/pull/757)  *(patch)* Thanks [@yinjs](https://github.com/yinjs)! - fix: treat whitespace-only lines as blank lines instead of throwing a parse error
- [#756](https://github.com/dmno-dev/varlock/pull/756)  *(patch)* - Preserve process.env override provenance across nested invocations so `varlock run`-injected resolved values are no longer treated as true overrides by inner `varlock` loads.
  Only real upstream overrides now propagate through nesting, while inner command-local overrides still win as expected.
  Also fixes smoke-test CLI resolution to use the workspace-local varlock CLI instead of any globally installed binary.
  Note: `__VARLOCK_ENV` now includes override provenance metadata (`__varlockOverrideMeta`). Tooling that strictly validates that blob shape should allow unknown/new fields.
- [#768](https://github.com/dmno-dev/varlock/pull/768)  *(patch)* - fix: only warn about file-based encryption fallback when encryption is actually used, not on every load

## 1.5.1
<sub>2026-06-05</sub>

- [#754](https://github.com/dmno-dev/varlock/pull/754)  *(patch)* - fix biometric session fragmentation under turborepo and prevent duplicate daemons from parallel-spawn races

## 1.5.0
<sub>2026-06-03</sub>

- [#656](https://github.com/dmno-dev/varlock/pull/656)  *(minor)* - add @encryptInjectedEnv and @disableProcessEnvInjection root decorators for encrypted deployments

## 1.4.0
<sub>2026-05-29</sub>

- [#722](https://github.com/dmno-dev/varlock/pull/722)  *(minor)* - Add shell tab completion via `varlock complete`
- [#724](https://github.com/dmno-dev/varlock/pull/724)  *(patch)* - improve stray text handling on decorator lines - decorators after stray text are no longer silently ignored
- [#718](https://github.com/dmno-dev/varlock/pull/718)  *(patch)* - Fix repeated Touch ID prompts when using keychain() from Codex and other non-TTY agents by improving biometric session scoping for shallow process trees.
- [#719](https://github.com/dmno-dev/varlock/pull/719)  *(patch)* - Add Varlock agent skill at `skills/varlock/SKILL.md` for installation via `npx skills add dmno-dev/varlock`.
- [#731](https://github.com/dmno-dev/varlock/pull/731)  *(patch)* - Replace shell completion auto-install in init with link to docs guide

## 1.3.0
<sub>2026-05-24</sub>

- [#708](https://github.com/dmno-dev/varlock/pull/708) - unified error handling with severity levels
- [#711](https://github.com/dmno-dev/varlock/pull/711)  *(patch)* - Fix `varlock encrypt` on WSL
- [#713](https://github.com/dmno-dev/varlock/pull/713)  *(patch)* - include plugin loading errors in DataSource.errors getter

## 1.2.0
<sub>2026-05-11</sub>

- [#569](https://github.com/dmno-dev/varlock/pull/569) Thanks [@danish-fareed](https://github.com/danish-fareed)! - add code env scanner and audit command with `@auditIgnore` / `@auditIgnorePaths` decorators
- [#695](https://github.com/dmno-dev/varlock/pull/695)  *(patch)* - Add --agent flag for init and load

## 1.1.0
<sub>2026-05-02</sub>

- [#681](https://github.com/dmno-dev/varlock/pull/681) - Add --summary-stderr/--summary-file flags to varlock load and fullResult option to execSyncVarlock
- [#644](https://github.com/dmno-dev/varlock/pull/644) - Add @deprecated item decorator with strikethrough display in pretty output and @deprecated JSDoc in generated TypeScript types
- [#675](https://github.com/dmno-dev/varlock/pull/675)  *(patch)* - fix biometric session scoping for non-TTY processes
- [#679](https://github.com/dmno-dev/varlock/pull/679)  *(patch)* - wsl standalone binary fixes

## 1.0.0
<sub>2026-04-29</sub>

- [#666](https://github.com/dmno-dev/varlock/pull/666) - fix: explicit per-item decorators now take priority over @defaultSensitive/@defaultRequired from other files
- [#567](https://github.com/dmno-dev/varlock/pull/567) - Built-in local encryption utilities - let's get everything out of plaintext!
  - Add built-in `varlock()` resolver for local device-bound encryption using tiny native binaries
    - macOS via Swift/Secure Enclave
    - Windows via Windows Hello/TPM (+WSL2 support)
    - Linux via TPM2/keyring
  - Add `varlock encrypt` command with stdin support
  - Add `varlock reveal` command
  - Add `varlock lock` command to clear local session unlock
  - Add `keychain()` resolver for built-in macOS Keychain support

## 0.9.1

_2026-04-22_

- [#630](https://github.com/dmno-dev/varlock/pull/630) [`22629d3`](https://github.com/dmno-dev/varlock/commit/22629d31871ab812d819ccf6469819c66d1ea922) Thanks [@app/copilot-swe-agent](https://github.com/app/copilot-swe-agent)! - `varlock scan` now accepts optional positional path/glob arguments to scan specific files, directories, or glob patterns instead of the whole repo. This is useful for scanning build output folders (e.g. `dist`, `.next`) to ensure no secrets leaked into what will be published.
  ```sh
  varlock scan ./dist             # Scan a specific build output directory
  varlock scan ./dist ./public    # Scan multiple directories
  varlock scan './dist/**/*.js'   # Scan files matching a glob pattern
  ```
  When explicit paths are provided, git-aware filtering (`--staged`, `--include-ignored`) is bypassed, and build-output directories that are normally skipped (such as `dist`, `.next`, `build`) are scanned without restriction.
## 0.9.0

### Minor Changes

- [#615](https://github.com/dmno-dev/varlock/pull/615) [`9c38e3a`](https://github.com/dmno-dev/varlock/commit/9c38e3a06977263a43a35aafdd07c8ba4253a6e0) - Add `--no-inject-graph` CLI flag to `varlock run` to opt out of injecting the `__VARLOCK_ENV` serialized config graph into the child process environment. This prevents sensitive values from being exposed via environment inspection (e.g., `env`, `printenv`) in interactive shells, long-lived processes, or LLM-driven agents.

### Patch Changes

- [#627](https://github.com/dmno-dev/varlock/pull/627) [`f93c23f`](https://github.com/dmno-dev/varlock/commit/f93c23f15d1cb98f64c2d78de1184fb4edbe5582) - Fix: escape `*/` sequences in item descriptions to prevent premature JSDoc comment closure in generated TypeScript types

- [#622](https://github.com/dmno-dev/varlock/pull/622) [`6f90d87`](https://github.com/dmno-dev/varlock/commit/6f90d87bbeb2d82207917ea6b9d809c0d7f8f617) - Fix leak detection for Uint8Array/ArrayBuffer response bodies

  `scanForLeaks` now detects secrets in `Uint8Array`, `ArrayBufferView`, and `ArrayBuffer` values. Previously these fell through unscanned, so secrets returned as binary-encoded response bodies (common in Cloudflare Workers) were not caught.

## 0.8.2

### Patch Changes

- [#620](https://github.com/dmno-dev/varlock/pull/620) [`0f3ca3b`](https://github.com/dmno-dev/varlock/commit/0f3ca3be2231cae9e6f12ee8a6fdebb180a76baf) - Fix regex literal parsing ambiguity with file paths

  Removed grammar-level regex literal (`/pattern/`) parsing which caused paths like `/folder/foo/bar` to be incorrectly parsed as regex patterns. Regex-like strings are now detected at runtime by specific consumers (`remap()` match values, `matches` type option) instead of at the grammar level. Unquoted strings that look like `/pattern/flags` are treated as regex in those contexts; wrap in quotes to force literal string matching.

- [#618](https://github.com/dmno-dev/varlock/pull/618) [`0db7d1d`](https://github.com/dmno-dev/varlock/commit/0db7d1dcd3999578f45f81c90ba39bff6daf4cae) - Fix `varlock run` on Windows: correctly build the cmd.exe command string when spawning `.cmd`/`.bat` files

  Previously, individual arguments were double-quoted separately (e.g. `"tsx.cmd" "watch" "src/index.ts"`). Because cmd.exe's `/s /c` strips only the **first and last** quote from the entire command string, this left a stray `"` after the command name, causing errors like "The system cannot find the path specified."

  The fix wraps the entire inner command string in a single pair of outer quotes (e.g. `"tsx.cmd watch src/index.ts"`), which is what cmd.exe expects. Paths or arguments that contain spaces are individually quoted inside those outer quotes.

  Additionally, when `findCommand` cannot resolve a bare command name to a `.cmd`/`.bat` path, varlock now falls back to routing through cmd.exe so that Windows PATHEXT lookups (e.g. `tsx` → `tsx.cmd`, `pnpm` → `pnpm.cmd`) are handled automatically.

## 0.8.1

### Patch Changes

- [#610](https://github.com/dmno-dev/varlock/pull/610) [`753086e`](https://github.com/dmno-dev/varlock/commit/753086ef927fa5895dabad190d35401fd6647e6a) - fix: `noTrailingSlash` url type option now correctly rejects URLs like `https://example.com/`

## 0.8.0

### Minor Changes

- [#593](https://github.com/dmno-dev/varlock/pull/593) [`2abe62a`](https://github.com/dmno-dev/varlock/commit/2abe62a5b6f7871512559b526a519edea920daf6) Thanks [@kjs3](https://github.com/kjs3)! - Added support for specifying multiple `--path` / `-p` flags from the CLI (e.g. `varlock load -p ./envs -p ./overrides`). Later paths take higher precedence. This brings the CLI to parity with the existing `package.json` `varlock.loadPath` array support.

- [#599](https://github.com/dmno-dev/varlock/pull/599) [`c498964`](https://github.com/dmno-dev/varlock/commit/c498964d09cb11c51be5f24ff7aca985c8014542) - Add `noTrailingSlash` and `matches` (regex) options to the `url` data type. Add regex literal syntax (`/pattern/flags`) as a new language feature, deprecating the `regex()` function wrapper.

- [#602](https://github.com/dmno-dev/varlock/pull/602) [`5841609`](https://github.com/dmno-dev/varlock/commit/58416095932529080543ddffe0208e5deadf6ac3) - In non-CI environments, `VARLOCK_BRANCH` now auto-detects the current git branch via `git branch --show-current`. Previously it was only populated in CI environments from platform environment variables.

### Patch Changes

- [#592](https://github.com/dmno-dev/varlock/pull/592) [`6031678`](https://github.com/dmno-dev/varlock/commit/603167834c11c0c989f1c4ccfb2e38b6d7dbb27b) Thanks [@TeaSeaLancs](https://github.com/TeaSeaLancs)! - Fix execSyncVarlock not working in a shell-less environment

- [#594](https://github.com/dmno-dev/varlock/pull/594) [`baee30d`](https://github.com/dmno-dev/varlock/commit/baee30dd23d005435ba58b01ff8c597eeb199768) - Fix `declare module 'varlock/env'` type augmentation breaking in monorepo setups where multiple packages each have their own `.env.schema` and generated `env.d.ts`. Use unique type aliases per schema so that `CoercedEnvSchema` and `EnvSchemaAsStrings` names don't collide when multiple `env.d.ts` files are in the same TypeScript compilation.

- [#596](https://github.com/dmno-dev/varlock/pull/596) [`3170205`](https://github.com/dmno-dev/varlock/commit/31702054208cb81bc4d7c5ad89bf32a718984397) - Fix false warning 'found in environment but not connected to plugin' when standard vars are already wired via init decorator (e.g. `@initOp(token=$OP_SERVICE_ACCOUNT_TOKEN)`)

## 0.7.4

### Patch Changes

- [#590](https://github.com/dmno-dev/varlock/pull/590) [`e9b3935`](https://github.com/dmno-dev/varlock/commit/e9b3935884ef0bec037c0baab66ce8af56696a2c) - Fix varlock binary detection on Windows with pnpm - now also checks for varlock.cmd in addition to varlock.exe, since pnpm does not create .exe shims

## 0.7.3

### Patch Changes

- [#583](https://github.com/dmno-dev/varlock/pull/583) [`f640d08`](https://github.com/dmno-dev/varlock/commit/f640d081088feaa88fd9e855b3cc815cc271b08b) - Builtin vars now have proper types: `VARLOCK_IS_CI` is now a `boolean` (was a string `"true"`/`"false"`), and `VARLOCK_BUILD_URL` is now a `url` type. String builtin vars remain unchanged.

- [#581](https://github.com/dmno-dev/varlock/pull/581) [`8337445`](https://github.com/dmno-dev/varlock/commit/83374450753a1c1093120ed591f0c1d4c2bf71cf) - Fix `varlock init` crashing on Linux when git is not installed.

  When `git` is not found in PATH, Node.js `spawn` fires an `error` event with a native ENOENT error that has no `.data` property. The `checkIsFileGitIgnored` utility was trying to call `.includes()` on the undefined `.data` value before reaching the ENOENT check, causing a `TypeError` that crashed the `init` command.

  The fix reorders the error checks to handle the ENOENT case first, and uses optional chaining on the `errorOutput` value throughout for additional safety.

- [#575](https://github.com/dmno-dev/varlock/pull/575) [`349d517`](https://github.com/dmno-dev/varlock/commit/349d517ee9bd84e12c4e7715e23b7fa2074a6f28) - Fix terminal colors when running commands with redaction enabled. When `varlock run` pipes stdout/stderr for redaction, it now automatically injects `FORCE_COLOR` into the child process environment when the parent terminal is a TTY. This preserves color output for tools using color libraries (chalk, kleur, etc.) while keeping redaction active.

- [#571](https://github.com/dmno-dev/varlock/pull/571) [`f582766`](https://github.com/dmno-dev/varlock/commit/f58276693e26d384397c737946cb8111a64877e5) - Support multiple `loadPath` entries in `package.json` configuration.

  The `varlock.loadPath` option in `package.json` now accepts an array of paths in addition to a single string. When an array is provided, all paths are loaded and their environment variables are combined. Later entries in the array take higher precedence when the same variable is defined in multiple locations.

  ```json title="package.json"
  {
    "varlock": {
      "loadPath": ["./apps/my-package/envs/", "./apps/other-package/envs/"]
    }
  }
  ```

  This is particularly useful in monorepos where different packages each have their own `.env` files.

## 0.7.2

### Patch Changes

- [#538](https://github.com/dmno-dev/varlock/pull/538) [`2022ef7`](https://github.com/dmno-dev/varlock/commit/2022ef7c8b2070f40c0cd787f0cc75a595a679e4) - feat: allow 3rd party plugins

  Third-party (non-`@varlock/*`) plugins are now supported:

  - **JavaScript projects**: Any plugin installed in `node_modules` via `package.json` is automatically trusted and can be used without restriction.
  - **Standalone binary**: When downloading a third-party plugin from npm for the first time, Varlock will prompt for interactive confirmation. Once confirmed and cached, subsequent runs skip the prompt. Non-interactive environments (CI/piped) will receive a clear error message instructing the user to confirm interactively or install via `package.json`.

- [#534](https://github.com/dmno-dev/varlock/pull/534) [`74752a3`](https://github.com/dmno-dev/varlock/commit/74752a3db9459538b8ef7d984737f5bb55de17ae) - Add version mismatch detection between standalone binary and local node_modules install

  When running the standalone binary (installed via homebrew/curl), varlock now checks if a different version is installed in the project's node_modules. If a version mismatch is detected, a warning is displayed suggesting users update the binary or use the locally installed version instead. This helps prevent confusing errors caused by running mismatched versions.

- [#560](https://github.com/dmno-dev/varlock/pull/560) [`0ea6641`](https://github.com/dmno-dev/varlock/commit/0ea66411604966f744e311fdf59df71d5a3da127) - Add `varlock explain ITEM_KEY` command and override indicators in `varlock load` output.

  **Override indicators**: When a config item's value comes from a `process.env` override rather than its file-based definitions, `varlock load` now shows a yellow indicator on that item. This helps users understand why their resolver functions (e.g. `op()`) are not being called.

  **`varlock explain` command**: Shows detailed information about how a single config item is resolved, including all definitions and sources in priority order, which source is active, whether a process.env override is in effect (and what would be used without it), decorators, type info, and documentation links.

- [#553](https://github.com/dmno-dev/varlock/pull/553) [`6ab2d31`](https://github.com/dmno-dev/varlock/commit/6ab2d31903b80ab4d8ec0eb826a18789e73e8f11) - Fix diamond dependency handling when the same schema is imported via multiple paths. Previously, duplicate imports caused plugin init decorators to run twice ("Instance already initialized" error). Now, duplicate imports create lightweight `ImportAliasSource` nodes that appear at the correct precedence position without re-initializing the source. This correctly handles different importKeys subsets across import sites and preserves override semantics matching non-deduplicated behavior. Also adds `type` field to serialized source entries for easier filtering.

- [#558](https://github.com/dmno-dev/varlock/pull/558) [`01c9a6a`](https://github.com/dmno-dev/varlock/commit/01c9a6a5398d31d3818953dd757d3263e0cf3a36) - Fix plugin resolution failure in monorepo workspaces where `.git` and the lockfile coexist in the same directory.

  `detectWorkspaceInfo()` was checking for a `.git` directory **after** moving to the parent, so in the standard monorepo layout (`monorepo-root/.git` + `monorepo-root/bun.lock`) the root was never scanned and the lockfile was never found. Moving the `.git` boundary check to **before** moving up ensures the git-root directory is always scanned first.

- [#547](https://github.com/dmno-dev/varlock/pull/547) [`1a4b0cf`](https://github.com/dmno-dev/varlock/commit/1a4b0cf4185c4152be4b39c70755316f1a8be25d) - Fix binary resolution in monorepos when `cwd` differs from the package root.

  When importing `varlock/auto-load` (e.g. from a `playwright.config.ts` in a monorepo sub-package), VS Code and similar tools may set `process.cwd()` to the workspace root rather than the sub-package directory. This caused `execSyncVarlock` to search for the `varlock` binary starting at the workspace root and fail to find it when it was only installed in a sub-package's `node_modules/.bin`.

  Two fixes are applied:

  1. `execSyncVarlock` now accepts a `callerDir` option. When provided, the binary search walks up from `callerDir` before falling back to `process.cwd()`. `auto-load.ts` passes `import.meta.dirname` so the search always starts from inside the varlock package itself, which is already in the correct sub-package's `node_modules`.

  2. The walk-up logic no longer throws immediately when it finds a `node_modules/.bin` directory that does not contain varlock. It now continues walking up, allowing the search to find varlock installed at a higher or lower level of a monorepo.

- [#542](https://github.com/dmno-dev/varlock/pull/542) [`02e82d0`](https://github.com/dmno-dev/varlock/commit/02e82d07b4b9d810dba8d1925a27d9fd2c0abab3) - Fix Vitest workspace projects in monorepos: when running Vitest from the monorepo root using the `projects` config, varlock now correctly resolves `.env.schema` and `.env` files from each child package's directory instead of only looking in the monorepo root.

- [#550](https://github.com/dmno-dev/varlock/pull/550) [`0c27ed1`](https://github.com/dmno-dev/varlock/commit/0c27ed10b3b77571848974a3703d77e1eabb8abd) - Fix `@generateTypes` not creating variables when using a custom path with `varlock typegen --path <file>`

  When a schema file with an environment-qualifier-like name (e.g. `.env.infra.schema`) was passed as the explicit entry point via `--path`, its variables were being excluded from type generation. The filename was parsed such that `infra` was treated as an environment name (`applyForEnv='infra'`), causing the data source to be marked as environment-specific and all its variables to be filtered out.

  The fix ensures that a file loaded as the root entry point (no parent data source) is never treated as environment-specific, even if its filename contains an environment qualifier.

## 0.7.1

### Patch Changes

- [#540](https://github.com/dmno-dev/varlock/pull/540) [`0d25aa5`](https://github.com/dmno-dev/varlock/commit/0d25aa5e6973e9fc0cf5054e444c0ded28a186f0) - Fix incorrect validation error message for `endsWith` string constraint - it was saying "Value must start with" instead of "Value must end with"

- [#543](https://github.com/dmno-dev/varlock/pull/543) [`004e181`](https://github.com/dmno-dev/varlock/commit/004e181ec44251a75be45efafc85846bb3874467) - Fix execSyncVarlock breaking when project path contains spaces

  Use `execFileSync` instead of `execSync` for the fallback varlock path resolution to avoid shell interpretation of spaces in directory paths.

- [#527](https://github.com/dmno-dev/varlock/pull/527) [`e67ee2f`](https://github.com/dmno-dev/varlock/commit/e67ee2f5c6b09b91564eba3925de560c12ca80c3) - Improve invalid config handling in CLI and Vite integration

  - `varlock load --format json-full` now outputs partial JSON (with `errors` field) even when validation fails, enabling consumers to access sources and valid config items
  - Vite plugin gracefully handles invalid config in dev mode: shows error page and automatically recovers when the config is fixed
  - Vite build output now includes specific error details when config validation fails

## 0.7.0

### Minor Changes

- [#483](https://github.com/dmno-dev/varlock/pull/483) [`ba61adb`](https://github.com/dmno-dev/varlock/commit/ba61adb19bd5516f0b48827b386fd7170afe66b5) - Add support for single-file ESM and TypeScript plugins, and improve the plugin authoring API.

  **New: ESM and TypeScript single-file plugins**

  Single-file plugins can now be written as `.mjs` or `.ts` files in addition to `.js`/`.cjs`. TypeScript plugins require Bun.

  **Improved: explicit `plugin` import instead of injected global**

  Plugin authors should now import `plugin` explicitly from `varlock/plugin-lib` rather than relying on the injected global:

  ```js
  // CJS plugin (.js / .cjs)
  const { plugin } = require("varlock/plugin-lib");

  // ESM plugin (.mjs / .ts)
  import { plugin } from "varlock/plugin-lib";
  ```

  This works in both regular installs and SEA binary builds. Error classes (`ValidationError`, `CoercionError`, etc.) are also now directly importable from `varlock/plugin-lib`.

  **Breaking change:** the implicit `plugin` global is no longer injected into CJS plugin modules. Existing plugins must add `const { plugin } = require('varlock/plugin-lib')`.

### Patch Changes

- [#503](https://github.com/dmno-dev/varlock/pull/503) [`6fe325d`](https://github.com/dmno-dev/varlock/commit/6fe325da965c956d1c01c78535c5a5e65524d7a8) - Fix Docker image failing to run due to missing `libstdc++` and `libgcc_s` shared libraries on Alpine Linux. The bun-compiled binary dynamically links against these C++ runtime libraries, which are now installed in the Docker image via `apk add libstdc++`.

- [#507](https://github.com/dmno-dev/varlock/pull/507) [`76c17f8`](https://github.com/dmno-dev/varlock/commit/76c17f8506fb0bd53b5b8d1a87dae25ab517a1ee) - Fix @import(enabled=...) and @disable conditions not seeing values from .env, .env.local, and env-specific files

  Previously, import conditions and imported file @disable decorators were evaluated during .env.schema's initialization, before other files (.env, .env.local, .env.ENV, .env.ENV.local) were loaded. This meant that variables set in those files were not available when resolving conditions like `enabled=eq($AUTH_MODE, "azure")` or `@disable=not(eq($AUTH_MODE, "azure"))`.

  Now, DirectoryDataSource loads all auto-loaded files first (registering their config items), then processes imports in a separate pass. This ensures all file values are available when import/disable conditions are evaluated.

- [#495](https://github.com/dmno-dev/varlock/pull/495) [`7f32751`](https://github.com/dmno-dev/varlock/commit/7f327511f8be6a1a3d11e0327adc5d95e2805ad3) - Fix: error messages in `varlock load` now go to stderr instead of stdout.

  Previously, error output from `checkForSchemaErrors` and `checkForConfigErrors` was written to stdout via `console.log`, which polluted the JSON output when using `--format json-full`. This caused `import 'varlock/config'` to fail with a JSON parse error when a plugin (e.g. AWS secrets) encountered an error. Error messages are now written to stderr, keeping stdout clean for JSON output.

## 0.6.4

### Patch Changes

- [#490](https://github.com/dmno-dev/varlock/pull/490) [`2959826`](https://github.com/dmno-dev/varlock/commit/2959826c6c89c732a9318cfe037dd928813c50b7) - Fix process crash when config folder is not writable (e.g., in Kubernetes containers). The anonymous ID write failure now logs at debug level and continues gracefully instead of calling `gracefulExit(1)`.

- [#472](https://github.com/dmno-dev/varlock/pull/472) [`0ca309d`](https://github.com/dmno-dev/varlock/commit/0ca309dea1ecabfc456d01679064f2862dd75809) - Fix: `varlock load --format shell` now properly escapes special characters in values.

  Values are now wrapped in single quotes instead of double quotes, preventing shell injection via backticks, `$()` subshell syntax, and variable expansion (`$VAR`). Single quotes within values are safely escaped using the `'\''` sequence.

- [#475](https://github.com/dmno-dev/varlock/pull/475) [`583c2f8`](https://github.com/dmno-dev/varlock/commit/583c2f8405db8c60915767990d12f9469e34ffcb) Thanks [@developerzeke](https://github.com/developerzeke)! - Add ts-nocheck directive to ts type-generation output

- [#481](https://github.com/dmno-dev/varlock/pull/481) [`80c0475`](https://github.com/dmno-dev/varlock/commit/80c04751e5cd58bb185ddac50386490ea20479cd) - Fix: invalid load path errors now throw a `CliExitError` instead of logging and calling `gracefulExit`, for consistent error handling across the CLI.

## 0.6.3

### Patch Changes

- [#453](https://github.com/dmno-dev/varlock/pull/453) [`bb1c075`](https://github.com/dmno-dev/varlock/commit/bb1c0755dc826a7322ecbbfa26c01c1b99f2bcb1) - Add support for configuring the default env file load path via `package.json`.

  You can now set a `varlock.loadPath` key in your `package.json` to configure the default path used when loading `.env` files:

  ```json title="package.json"
  {
    "varlock": {
      "loadPath": "./envs/"
    }
  }
  ```

  This is useful when you store your `.env` files in a custom directory (e.g., when using Vite's `envDir` option). The CLI `--path` flag continues to override this setting when provided.

  The Vite integration will also now show a warning if `envDir` is set in your Vite config, with instructions to use `varlock.loadPath` in `package.json` instead.

## 0.6.2

### Patch Changes

- [#450](https://github.com/dmno-dev/varlock/pull/450) [`40b65e8`](https://github.com/dmno-dev/varlock/commit/40b65e82578d358917b916c9bc1436849d0400a8) - fix: warning-level schema errors no longer block plugin loading or item resolution

  Warning errors (e.g., deprecated syntax warnings) were incorrectly treated as hard errors in several places, causing early bail-outs that prevented plugins from loading and items from resolving. Fixed `isValid`, `finishLoad`, and decorator `resolve` checks to filter out warnings.

## 0.6.1

### Patch Changes

- [#445](https://github.com/dmno-dev/varlock/pull/445) [`57f0e04`](https://github.com/dmno-dev/varlock/commit/57f0e04e1f86b22f08a3a3a0a1bce29b7f38d1fc) - update bun to v1.3.11 - publish new binaries

## 0.6.0

### Minor Changes

- [#436](https://github.com/dmno-dev/varlock/pull/436) [`eaf6c10`](https://github.com/dmno-dev/varlock/commit/eaf6c104259899df6fa4128cfe569f7ef3e9acac) - fix: switch plugins to CJS output to fix plugin loading errors in the standalone binary

  Previously plugins were built as ESM and the loader performed a fragile regex-based ESM→CJS transformation. Plugins now build as CJS directly and are loaded via `new Function` in the main runtime context, which avoids both the ESM parse errors and Node.js internal assertion failures (e.g. `DOMException` lazy getter crashing in vm sandbox contexts).

- [#438](https://github.com/dmno-dev/varlock/pull/438) [`b540985`](https://github.com/dmno-dev/varlock/commit/b5409857a74874bbcd8850251a38e51ddcb8e6a4) - general cleanup and standardization of plugins

  feat: add `standardVars` plugin property for automatic env var detection warnings

  Plugins can now declaratively set `plugin.standardVars` to define well-known env vars they use. The loading infrastructure automatically checks for these vars in the environment and shows non-blocking warnings (in pretty output or on failure) when they are detected but not wired into the schema or plugin decorator. Green highlighting indicates items that need to be added.

### Patch Changes

- [#421](https://github.com/dmno-dev/varlock/pull/421) [`7b31afe`](https://github.com/dmno-dev/varlock/commit/7b31afecf9b571452be87c86f9ef54731235c06e) - feat: add `ifs()` function and update `remap()` to support positional arg pairs

  - **New `ifs()` function**: Excel-style conditional that evaluates condition/value pairs and returns the value for the first truthy condition. An optional trailing default value is used when no condition matches.

    ```env-spec
    API_URL=ifs(
      eq($ENV, production), https://api.example.com,
      eq($ENV, staging), https://staging-api.example.com,
      http://localhost:3000
    )
    ```

  - **Updated `remap()` function**: Now supports positional `(match, result)` pairs as the preferred syntax. The old key=value syntax (`result=match`) is still supported but deprecated.

    ```env-spec
    # new preferred syntax (match first, result second)
    APP_ENV=remap($CI_BRANCH, "main", production, regex(.*), preview, undefined, development)

    # old syntax (still works but deprecated)
    APP_ENV=remap($CI_BRANCH, production="main", preview=regex(.*), development=undefined)
    ```

- [#429](https://github.com/dmno-dev/varlock/pull/429) [`dbf0bd4`](https://github.com/dmno-dev/varlock/commit/dbf0bd4fb46918cafb7b72cb0cfd4bbc9132b3d3) - fix: defer plugin auth errors until resolver is actually used, and prefix resolution errors with resolver function name for clearer error messages

- [#393](https://github.com/dmno-dev/varlock/pull/393) [`1e8bca6`](https://github.com/dmno-dev/varlock/commit/1e8bca69b0f455ed58390545a1f9cbfb90d92131) - turbopack support

- [#431](https://github.com/dmno-dev/varlock/pull/431) [`ab417d7`](https://github.com/dmno-dev/varlock/commit/ab417d772ed06d671060a16273f33c1503e44333) - Fix: Exclude `.env.local` files and their imports from generated TypeScript types.

## 0.5.0

### Minor Changes

- [#406](https://github.com/dmno-dev/varlock/pull/406) [`ca51993`](https://github.com/dmno-dev/varlock/commit/ca5199371cd6126794e215f67cfcc5f20342eaaa) - Relax header divider requirement - the header block no longer requires a trailing `# ---` divider. All comment blocks before the first config item are now treated as part of the header. Add validation errors for misplaced decorators: item decorators in the header, root decorators on config items, and decorators in detached comment blocks.

### Patch Changes

- [#398](https://github.com/dmno-dev/varlock/pull/398) [`4d436ff`](https://github.com/dmno-dev/varlock/commit/4d436ff42863136fb5ebb7016e525ef54732ea20) - fix: convert plugin file paths to `file://` URLs before dynamic `import()` to resolve `ERR_UNSUPPORTED_ESM_URL_SCHEME` on Windows

## 0.4.2

### Patch Changes

- [#385](https://github.com/dmno-dev/varlock/pull/385) [`5890ee6`](https://github.com/dmno-dev/varlock/commit/5890ee6864930ac4561589d86c87e749733e3755) - fix: `patchGlobalResponse` broke `fetch()` responses failing `instanceof Response` checks. After patching `globalThis.Response` with `VarlockPatchedResponse`, native `fetch()` still returned the original `Response` instances, causing SvelteKit SSR endpoints to throw "handler should return a Response object". Added `Symbol.hasInstance` to `VarlockPatchedResponse` so native responses pass the check.

- [#384](https://github.com/dmno-dev/varlock/pull/384) [`0642185`](https://github.com/dmno-dev/varlock/commit/06421851813e838ea38a4730ab5dec55d8b625ed) - Fix telemetry disable command showing incorrect success message

- [#387](https://github.com/dmno-dev/varlock/pull/387) [`64c8ba9`](https://github.com/dmno-dev/varlock/commit/64c8ba98be7f5616ac556b8e4bd6a66bd73767d4) - fix: auto trigger type generation in `varlock run` (unless auto=false flag is used)

## 0.4.1

### Patch Changes

- [#358](https://github.com/dmno-dev/varlock/pull/358) [`c7e2d7a`](https://github.com/dmno-dev/varlock/commit/c7e2d7a752e53a1bbb30fddf4fb88e7834d47be3) - Add `shell` output format to `varlock load` command. `--format shell` outputs `export KEY=VALUE` lines suitable for `eval` or sourcing into the current shell session, enabling easy integration with tools like [direnv](https://direnv.net/).

- [#371](https://github.com/dmno-dev/varlock/pull/371) [`1b9797e`](https://github.com/dmno-dev/varlock/commit/1b9797ed339b6b9955d5356da4f29517d23dfea3) - Fix dynamic `@required` being incorrectly resolved after type generation runs.

  When `generateTypesIfNeeded()` ran before `resolveEnvValues()` (as it does in the CLI), `getTypeGenInfo()` would call `resolve()` on dynamic decorators like `@required=eq($OTHER, foo)` before their dependencies were resolved. This cached a stale result on the decorator, causing `processRequired()` to return the wrong value when env values were later resolved.

  The fix skips calling `resolve()` for dynamic decorators in `getTypeGenInfo()` — their runtime value is irrelevant for type generation anyway (dynamic required items are always typed as optional).

- [#364](https://github.com/dmno-dev/varlock/pull/364) [`78307f9`](https://github.com/dmno-dev/varlock/commit/78307f987dbc25a3c0565b6739802e9f06a8305a) - fix: `varlock printenv MY_VAR` was failing with `Variable "printenv" not found in schema` because gunshi includes the subcommand name in `ctx.positionals`. Now correctly slices past the subcommand path to extract the variable name.

- [#356](https://github.com/dmno-dev/varlock/pull/356) [`61e2094`](https://github.com/dmno-dev/varlock/commit/61e2094f28ab9d6abcc9aefebfdd267a88dea2b2) - Add `enabled` option to `@setValuesBulk` decorator, allowing conditional bulk value injection based on boolean expressions (including dynamic expressions referencing other config items).

- [#352](https://github.com/dmno-dev/varlock/pull/352) [`0e4d39a`](https://github.com/dmno-dev/varlock/commit/0e4d39acba3707cfb30f534ed47161e64b805a00) - Support XDG Base Directory Specification for user config directory. Varlock now respects `$XDG_CONFIG_HOME` and defaults to `~/.config/varlock` instead of `~/.varlock` for new installations, while maintaining backwards compatibility with existing `~/.varlock` directories.

## 0.4.0

### Minor Changes

- [#342](https://github.com/dmno-dev/varlock/pull/342) [`e30ec1f`](https://github.com/dmno-dev/varlock/commit/e30ec1f6c193365903c734f9443dea0ae420c9bb) - Environment-independent type generation

  - Type generation now runs before env value resolution, producing deterministic TypeScript types regardless of which environment is active
  - Added `isEnvSpecific` tracking on data sources to identify environment-dependent files (`.env.production`, conditional `@disable`, conditional `@import`)
  - Items defined only in env-specific files are excluded from generated types
  - Added `auto=false` parameter to `@generateTypes` decorator to disable automatic type generation during `varlock load` and `varlock run`
  - Added `varlock typegen` command for manual type generation

## 0.3.0

### Minor Changes

- [#316](https://github.com/dmno-dev/varlock/pull/316) [`9d8302f`](https://github.com/dmno-dev/varlock/commit/9d8302f2397abef7b49a62d1700f1339be8aa8d9) - Add `varlock scan` command to detect leaked secrets in project files, with `--install-hook` flag to set up a git pre-commit hook. Automatically detects package manager (npm, pnpm, bun, etc.) and hook managers (husky, lefthook, simple-git-hooks) for correct setup.

- [#313](https://github.com/dmno-dev/varlock/pull/313) [`ccff56b`](https://github.com/dmno-dev/varlock/commit/ccff56b6fba018c3e30d3f91261a4a03c1548c6d) - migrate to bun as package manager and for SEA

### Patch Changes

- [#314](https://github.com/dmno-dev/varlock/pull/314) [`1a42d3f`](https://github.com/dmno-dev/varlock/commit/1a42d3f88c89a136f3745a1586e9b43bc9b7b069) - add `varlock printenv` command to print a single env value

- [#319](https://github.com/dmno-dev/varlock/pull/319) [`6b64a4f`](https://github.com/dmno-dev/varlock/commit/6b64a4fce63e951d116b2ad5df3027906e9b9f8f) - add bunfig setup to varlock init for bun projects

- [#254](https://github.com/dmno-dev/varlock/pull/254) [`98fccd6`](https://github.com/dmno-dev/varlock/commit/98fccd6c2ce48897bbe3db1aad9191171c4a84f2) - Fix assertion failure on Windows when varlock cli exits

- [#307](https://github.com/dmno-dev/varlock/pull/307) [`2af0b2f`](https://github.com/dmno-dev/varlock/commit/2af0b2f8ae4aff3a89a53e22cd9483abce22ea39) - new @setValuesBulk root decorator

- [#285](https://github.com/dmno-dev/varlock/pull/285) [`2d15354`](https://github.com/dmno-dev/varlock/commit/2d153547a08cc9b23e85d6e66a4b557222c9c206) - new auto-inferred VARLOCK_ENV from ci info (uses new ci-env-info package)

- [#307](https://github.com/dmno-dev/varlock/pull/307) [`2af0b2f`](https://github.com/dmno-dev/varlock/commit/2af0b2f8ae4aff3a89a53e22cd9483abce22ea39) - add 1password environments loader, improve how resolver errors are shown to the user

## 0.2.3

### Patch Changes

- [#309](https://github.com/dmno-dev/varlock/pull/309) [`a4bb4e9`](https://github.com/dmno-dev/varlock/commit/a4bb4e9e2ef8e604b99e39a0425806ceb8b60188) - disable project level anonymous id check

- [#299](https://github.com/dmno-dev/varlock/pull/299) [`9eb37b2`](https://github.com/dmno-dev/varlock/commit/9eb37b232b0054078ac26525d6a84f384d16aed8) - ripped out some deps, minor cleanup

## 0.2.2

### Patch Changes

- [#297](https://github.com/dmno-dev/varlock/pull/297) [`87b470d`](https://github.com/dmno-dev/varlock/commit/87b470dec31392f49a1f23032857b2d777978521) - fix how errors are exposed when plugin loading fails

## 0.2.1

### Patch Changes

- [#283](https://github.com/dmno-dev/varlock/pull/283) [`95f9274`](https://github.com/dmno-dev/varlock/commit/95f9274a3179321656f6e6bd4248922745b64f16) - Add `--path` / `-p` flag to `load` and `run` commands to specify a .env file or directory as the entry point

## 0.2.0

### Minor Changes

- [#278](https://github.com/dmno-dev/varlock/pull/278) [`fe893e2`](https://github.com/dmno-dev/varlock/commit/fe893e2e0635eb42c46ee395b0054356767db10d) - allow multi-line fn calls, both in decorator and item values

- [#273](https://github.com/dmno-dev/varlock/pull/273) [`15b9c81`](https://github.com/dmno-dev/varlock/commit/15b9c81ac4941c4dbefb38812d0701274f4b4dad) - Add conditional `@import` with named `enabled` parameter

### Patch Changes

- [#274](https://github.com/dmno-dev/varlock/pull/274) [`c872e71`](https://github.com/dmno-dev/varlock/commit/c872e7169b71d73043104ca9e345a03accc24650) - Add `@public` item decorator as the counterpart to `@sensitive`, matching the pattern of `@required`/`@optional` decorator pairs

- [#262](https://github.com/dmno-dev/varlock/pull/262) [`e5c7d24`](https://github.com/dmno-dev/varlock/commit/e5c7d24b59c6dd01780bf655cb0edb616d38c301) Thanks [@ya7010](https://github.com/ya7010)! - feat: add `--compact` flag `varlock load`.

- [#271](https://github.com/dmno-dev/varlock/pull/271) [`bcba478`](https://github.com/dmno-dev/varlock/commit/bcba4788ca35f58c4c54266aba728c0d603617d2) - Improve CLI help text for all commands by adding detailed examples and usage guidance. Each command now includes comprehensive help information with usage examples, tips, and links to documentation.

- [#270](https://github.com/dmno-dev/varlock/pull/270) [`558360a`](https://github.com/dmno-dev/varlock/commit/558360a99b72fd5a5a875e71cc6772ec13ffd936) - - allow importing from ~

  - remove git ignore checks as part of core loading logic, we can re-add in specific commands where necessary

- [#281](https://github.com/dmno-dev/varlock/pull/281) [`50c4ad4`](https://github.com/dmno-dev/varlock/commit/50c4ad426d4e5fc90f9bee02c6b4c683433a733c) - Add allowMissing flag to @import decorator

- [#275](https://github.com/dmno-dev/varlock/pull/275) [`c0d9942`](https://github.com/dmno-dev/varlock/commit/c0d994297289206c6f9516151a313b0a429dc454) - Fix package manager detection to handle multiple lockfiles gracefully. When multiple lockfiles are found (e.g., both package-lock.json and bun.lockb), the detection now:
  1. First tries env var based detection (npm_config_user_agent) to respect the currently active package manager
  2. If that fails, returns the first detected package manager as a fallback
  3. No longer throws an error, preventing CLI crashes in monorepos or when switching package managers
- Updated dependencies [[`fe893e2`](https://github.com/dmno-dev/varlock/commit/fe893e2e0635eb42c46ee395b0054356767db10d)]:
  - @env-spec/parser@0.1.0

## 0.1.6

### Patch Changes

- [#268](https://github.com/dmno-dev/varlock/pull/268) [`d4b6b3d`](https://github.com/dmno-dev/varlock/commit/d4b6b3de52ba81e0a8d97339c27d70f0361d7f6a) - add --no-redact-stdout flag to varlock run

## 0.1.5

### Patch Changes

- [#252](https://github.com/dmno-dev/varlock/pull/252) [`2c91174`](https://github.com/dmno-dev/varlock/commit/2c91174404be57208a5a865ed9335f8985a3e11e) - apply redaction to stdout and sterr in `varlock run`

## 0.1.4

### Patch Changes

- [#245](https://github.com/dmno-dev/varlock/pull/245) [`901fada`](https://github.com/dmno-dev/varlock/commit/901fada4e2aa2cc93dbd13441bdff37ab0896e2d) - disable `@generateTypes` in imported files

## 0.1.3

### Patch Changes

- [#216](https://github.com/dmno-dev/varlock/pull/216) [`23ed768`](https://github.com/dmno-dev/varlock/commit/23ed76867f673ec1d7bf420632be1d902678becc) - fix runtime env code to not assume process (or shim) exists - for sveltekit

- Updated dependencies [[`82a7340`](https://github.com/dmno-dev/varlock/commit/82a7340a695d62a40c908c37432c6d9cfd7e2c3d)]:
  - @env-spec/parser@0.0.8

## 0.1.2

### Patch Changes

- [#203](https://github.com/dmno-dev/varlock/pull/203) [`3a16d45`](https://github.com/dmno-dev/varlock/commit/3a16d455cacb7378561d256693b154a8ba4ff737) - allow if() to take 1 arg to coerce to boolean

- [#203](https://github.com/dmno-dev/varlock/pull/203) [`3a16d45`](https://github.com/dmno-dev/varlock/commit/3a16d455cacb7378561d256693b154a8ba4ff737) - allow @required/@sensitive to accept undefined

- [#204](https://github.com/dmno-dev/varlock/pull/204) [`6f4e998`](https://github.com/dmno-dev/varlock/commit/6f4e9984bd5bb398b4fabd5d20a1283e41e66dd4) - fix logic around finding the varlock executable to work with windows .cmd files

- [#203](https://github.com/dmno-dev/varlock/pull/203) [`3a16d45`](https://github.com/dmno-dev/varlock/commit/3a16d455cacb7378561d256693b154a8ba4ff737) - make ENV readonly without making process.env readonly

- [#203](https://github.com/dmno-dev/varlock/pull/203) [`3a16d45`](https://github.com/dmno-dev/varlock/commit/3a16d455cacb7378561d256693b154a8ba4ff737) - adjust loading behavior for browser testing (vitest jsdom)

- [#203](https://github.com/dmno-dev/varlock/pull/203) [`3a16d45`](https://github.com/dmno-dev/varlock/commit/3a16d455cacb7378561d256693b154a8ba4ff737) - add not() and isEmpty() resolvers

## 0.1.1

### Patch Changes

- [#200](https://github.com/dmno-dev/varlock/pull/200) [`f98a63f`](https://github.com/dmno-dev/varlock/commit/f98a63fdb68f461bf02bc1797a406f45f5afd875) - add project-level config file

- [#201](https://github.com/dmno-dev/varlock/pull/201) [`e65e1c9`](https://github.com/dmno-dev/varlock/commit/e65e1c97b98d5d24ef84fc72c01c52a19e36ea01) - use process.cwd() instead of process.env.PWD

## 0.1.0

### Minor Changes

- [#168](https://github.com/dmno-dev/varlock/pull/168) [`9161687`](https://github.com/dmno-dev/varlock/commit/91616873a3101b83399de3311742bc79764b89a8) - unify resolvers with decorators, new plugin system, 1pass plugin

### Patch Changes

- [#186](https://github.com/dmno-dev/varlock/pull/186) [`8bae875`](https://github.com/dmno-dev/varlock/commit/8bae875503c5f9a9d84bc772ad41be1fb3e4febd) - dep updates

- Updated dependencies [[`9161687`](https://github.com/dmno-dev/varlock/commit/91616873a3101b83399de3311742bc79764b89a8)]:
  - @env-spec/parser@0.0.7

## 0.0.15

### Patch Changes

- [#162](https://github.com/dmno-dev/varlock/pull/162) [`b6fc6dd`](https://github.com/dmno-dev/varlock/commit/b6fc6dd396b87b02c1e7e72d6fe84b493c29776f) - fix import relative path issues

- [#163](https://github.com/dmno-dev/varlock/pull/163) [`8d31513`](https://github.com/dmno-dev/varlock/commit/8d315132de5d2b40f4c6423d10747cbc848d3392) - fix issue with executable path when running directly instead of via package manager

## 0.0.14

### Patch Changes

- [#157](https://github.com/dmno-dev/varlock/pull/157) [`e33940e`](https://github.com/dmno-dev/varlock/commit/e33940e96c1801c8c6428e461d5bd80448c9e0fd) - adjust server response leak detection for no content type

- [#158](https://github.com/dmno-dev/varlock/pull/158) [`999016c`](https://github.com/dmno-dev/varlock/commit/999016c0ec6bd83aa4ee3975d93a553beba4be3d) - allow setting envFlag from an imported file

- [#157](https://github.com/dmno-dev/varlock/pull/157) [`e33940e`](https://github.com/dmno-dev/varlock/commit/e33940e96c1801c8c6428e461d5bd80448c9e0fd) - set defaultRequired to infer during varlock init

- [#160](https://github.com/dmno-dev/varlock/pull/160) [`9025edc`](https://github.com/dmno-dev/varlock/commit/9025edcdc0e60d0ac587cbae7b5fc28fd7b7b5e6) - fix URL data type validation error mesage

- Updated dependencies [[`7b3e2f4`](https://github.com/dmno-dev/varlock/commit/7b3e2f4fb50dfd81ea1e1ba1a9298fd6be53ea6f)]:
  - @env-spec/parser@0.0.6

## 0.0.13

### Patch Changes

- [#147](https://github.com/dmno-dev/varlock/pull/147) [`9d9c8de`](https://github.com/dmno-dev/varlock/commit/9d9c8dee64f972026112c975181737df6634c05f) - new @import decorator

- Updated dependencies [[`9d9c8de`](https://github.com/dmno-dev/varlock/commit/9d9c8dee64f972026112c975181737df6634c05f)]:
  - @env-spec/parser@0.0.5

## 0.0.12

### Patch Changes

- [#125](https://github.com/dmno-dev/varlock/pull/125) [`0d00628`](https://github.com/dmno-dev/varlock/commit/0d00628cf3ecc33211abc18f40636233a7141928) - restrict @envFlag to being used in .env.schema

- [#138](https://github.com/dmno-dev/varlock/pull/138) [`89d4255`](https://github.com/dmno-dev/varlock/commit/89d4255d7e32dffe660d486a18ca5ddb1b2ceb88) - remove envFlag normalization

- [#136](https://github.com/dmno-dev/varlock/pull/136) [`851aaf0`](https://github.com/dmno-dev/varlock/commit/851aaf0e4f575882e97079c8fdfe6c1a2dba5c08) - add new `forEnv()` helper for @required decorator, to allow dynamically setting required-ness based on current env flag

## 0.0.11

### Patch Changes

- [#132](https://github.com/dmno-dev/varlock/pull/132) [`330bd92`](https://github.com/dmno-dev/varlock/commit/330bd921bbbae0b64a7c98e321711d6e87c49843) - fix logic around setting process.env and handling empty/undefined vals

## 0.0.10

### Patch Changes

- [#130](https://github.com/dmno-dev/varlock/pull/130) [`17206e8`](https://github.com/dmno-dev/varlock/commit/17206e86e10ca178ce2e6115ecf1d42b4e8dce7e) - fix for astro+vite plugin

## 0.0.9

### Patch Changes

- [#116](https://github.com/dmno-dev/varlock/pull/116) [`9e8b40a`](https://github.com/dmno-dev/varlock/commit/9e8b40a04360dc78c82d29da261f378a0d2d92f5) - fix bug with global Response patching (for cloudflare)

- [#114](https://github.com/dmno-dev/varlock/pull/114) [`86c02bf`](https://github.com/dmno-dev/varlock/commit/86c02bf7f5283c487c576e884699f94863b4773e) - Fixed git not installed error

## 0.0.8

### Patch Changes

- [#98](https://github.com/dmno-dev/varlock/pull/98) [`f4ed06e`](https://github.com/dmno-dev/varlock/commit/f4ed06eb62c7aa0bc858e0e710e620bd330604fa) - add internal export

- [#109](https://github.com/dmno-dev/varlock/pull/109) [`1bc2650`](https://github.com/dmno-dev/varlock/commit/1bc26508760c8dd4940393f40e94b00d9a2f2688) - ignore .envrc files - only .env and .env.\* will be loaded

- [#111](https://github.com/dmno-dev/varlock/pull/111) [`429b7cc`](https://github.com/dmno-dev/varlock/commit/429b7ccf084f9d7630f31e0fcb9e5366c1c199a4) - update deps

- Updated dependencies [[`429b7cc`](https://github.com/dmno-dev/varlock/commit/429b7ccf084f9d7630f31e0fcb9e5366c1c199a4)]:
  - @env-spec/parser@0.0.4

## 0.0.7

### Patch Changes

- [#101](https://github.com/dmno-dev/varlock/pull/101) [`48d1c4d`](https://github.com/dmno-dev/varlock/commit/48d1c4d76eb40e0b44321fc5ff7073daa4707702) - new astro integration, based on vite integration

- [#103](https://github.com/dmno-dev/varlock/pull/103) [`d657b50`](https://github.com/dmno-dev/varlock/commit/d657b501013ce88ac65cb523ca8d61cb4f941a1f) - chore: update dependencies

- Updated dependencies [[`d657b50`](https://github.com/dmno-dev/varlock/commit/d657b501013ce88ac65cb523ca8d61cb4f941a1f)]:
  - @env-spec/parser@0.0.3

## 0.0.6

### Patch Changes

- [#91](https://github.com/dmno-dev/varlock/pull/91) [`186d6ed`](https://github.com/dmno-dev/varlock/commit/186d6ed2fdf0ace184510b99c222d15a1c1d83a9) - init bugfixes

## 0.0.5

### Patch Changes

- [#84](https://github.com/dmno-dev/varlock/pull/84) [`7407999`](https://github.com/dmno-dev/varlock/commit/7407999d58394fe5ce6e5f9667cd1a540d9e4951) - improve anonymous telemetry setup

- [#77](https://github.com/dmno-dev/varlock/pull/77) [`f49fd2a`](https://github.com/dmno-dev/varlock/commit/f49fd2a2c07f8fc58654d4a1c1bac9fd9ba7df3e) - vite integration

- [#88](https://github.com/dmno-dev/varlock/pull/88) [`33874e8`](https://github.com/dmno-dev/varlock/commit/33874e863227759b299b1745158018fe2393a142) - Add additional format options to load command help

## 0.0.4

### Patch Changes

- [#79](https://github.com/dmno-dev/varlock/pull/79) [`eb27ce8`](https://github.com/dmno-dev/varlock/commit/eb27ce89b6e0c8cfd1693a5430cb65000421e1ac) - onboarding tweaks from user feedback

- [#74](https://github.com/dmno-dev/varlock/pull/74) [`6c1065f`](https://github.com/dmno-dev/varlock/commit/6c1065f628f43d004986783fccbf8fd4f1145bf2) - fix log redaction when there are no sensitive config items

## 0.0.3

### Patch Changes

- [#61](https://github.com/dmno-dev/varlock/pull/61) [`9e7b898`](https://github.com/dmno-dev/varlock/commit/9e7b898ab37359e271adc8d677626d841fa69dfb) - re-publish varlock

## 0.0.2

### Patch Changes

- [#48](https://github.com/dmno-dev/varlock/pull/48) [`6344851`](https://github.com/dmno-dev/varlock/commit/6344851179c97bab08cd12a9b8edb70414893872) - refactor core loading logic, reimplement security features from dmno, process.env type generation

- [#52](https://github.com/dmno-dev/varlock/pull/52) [`04c104b`](https://github.com/dmno-dev/varlock/commit/04c104b770bbd7d6b4138df1d5888770e4ff642d) - Add @defaultSensitive=inferFromPrefix(MY_PREFIX) root level decorator

- [#56](https://github.com/dmno-dev/varlock/pull/56) [`cdd4b4f`](https://github.com/dmno-dev/varlock/commit/cdd4b4f1d11d696a6b71cbbb8c7500e64d16e0b8) - change envFlag handling in prep for nextjs integration and cloud platforms

- [`6d1b5dc`](https://github.com/dmno-dev/varlock/commit/6d1b5dc397d5024f52b07a2449959f2696683239) - remove top level await, to fix SEA build

- [#49](https://github.com/dmno-dev/varlock/pull/49) [`78953bb`](https://github.com/dmno-dev/varlock/commit/78953bb0959a2679ed15971f19e83818c4edc72e) - Added @disable root decorator to bypass file parsing

- [#38](https://github.com/dmno-dev/varlock/pull/38) [`93e0337`](https://github.com/dmno-dev/varlock/commit/93e03371ea29399b739a01d54256a071b13b3692) - load via execSync instead of in same process

- [#42](https://github.com/dmno-dev/varlock/pull/42) [`ec75c3b`](https://github.com/dmno-dev/varlock/commit/ec75c3beabb0043feaf057a3f3581c3b85b49b68) - add nextjs integration

- [#47](https://github.com/dmno-dev/varlock/pull/47) [`711014c`](https://github.com/dmno-dev/varlock/commit/711014c5dd9135ae6b943dbc6ad937db91ff2c97) - Added @defaultRequired=infer root decorator to automatically set any item with a static or function value to be @required

- Updated dependencies [[`cdd4b4f`](https://github.com/dmno-dev/varlock/commit/cdd4b4f1d11d696a6b71cbbb8c7500e64d16e0b8)]:
  - @env-spec/parser@0.0.2

## 0.0.1

### Patch Changes

- [#15](https://github.com/dmno-dev/varlock/pull/15) [`b8e7cf7`](https://github.com/dmno-dev/varlock/commit/b8e7cf7a553c20d2777de6b06a6b6ca73f7afa9c) - add fn resolvers and $ expand support to varlock

- [#33](https://github.com/dmno-dev/varlock/pull/33) [`79da0c7`](https://github.com/dmno-dev/varlock/commit/79da0c7172254770d2c3301bb38e4ecf275eeee5) - update deps

- [#27](https://github.com/dmno-dev/varlock/pull/27) [`1589aa3`](https://github.com/dmno-dev/varlock/commit/1589aa3c231b2a4e16516a57c0f5fa2df1b1a831) - add TS type generation

- [#32](https://github.com/dmno-dev/varlock/pull/32) [`c34f561`](https://github.com/dmno-dev/varlock/commit/c34f561ffd8174ca72a2da74e6f008752b9ea92c) - clean up resolver set up

- [#11](https://github.com/dmno-dev/varlock/pull/11) [`aa034cd`](https://github.com/dmno-dev/varlock/commit/aa034cddfca7e21395e6627e063a9f6b78961dde) - initial release, testing ci pipelines

- [#28](https://github.com/dmno-dev/varlock/pull/28) [`f9cd0f4`](https://github.com/dmno-dev/varlock/commit/f9cd0f47a410642066dc986738bd45f24fc1f697) - - always redact secrets in varlock load output

  - expose utilities for redaction that end users can use directly
  - expose function to enables global console patching

- [#25](https://github.com/dmno-dev/varlock/pull/25) [`1e2207a`](https://github.com/dmno-dev/varlock/commit/1e2207a5df902619151da97b2bcd37e4f4fb24e4) - rename eval to exec

- Updated dependencies [[`b8e7cf7`](https://github.com/dmno-dev/varlock/commit/b8e7cf7a553c20d2777de6b06a6b6ca73f7afa9c), [`aa034cd`](https://github.com/dmno-dev/varlock/commit/aa034cddfca7e21395e6627e063a9f6b78961dde), [`1e2207a`](https://github.com/dmno-dev/varlock/commit/1e2207a5df902619151da97b2bcd37e4f4fb24e4)]:
  - @env-spec/parser@0.0.1
