# @varlock/ts-content-mapper (prototype)

A [TypeScript 7.1 content mapper](https://github.com/microsoft/TypeScript/blob/main/docs/content_mappers/intro_content_mappers.md) that types varlock's `ENV` straight from `.env.schema`. App code keeps `import { ENV } from 'varlock/env'`, and there is no generated `env.d.ts`: while `tsc` runs, the mapper turns the schema into virtual TypeScript that augments `varlock/env`.

This is a prototype. It is private, unpublished, and its API, options and package name can change.

## Try it

From a fresh clone of this branch:

```sh
bun install
bunx turbo run check --filter=@varlock/ts-content-mapper-example
```

The second command builds `varlock` and the mapper, then runs `tsc -p . --runExternalCode` in [`example/`](./example). It passes with no output. To see it catch a mistake, add a wrong-typed use to `example/src/index.ts` (for example `const port: string = ENV.PORT;`) and run it again from the example directory:

```sh
cd packages/ts-content-mapper/example
bun run check
# src/index.ts(..): error TS2322: Type 'number' is not assignable to type 'string'.
```

Schema mistakes show up the same way, located in `.env.schema` (for example `# @type=porrt` gives `TS2551 ... Did you mean 'port'?`).

## How it is wired

The example's [`tsconfig.json`](./example/tsconfig.json):

```jsonc
{
  "contentMappers": [
    {
      "package": "@varlock/ts-content-mapper",
      "include": ["**/.env.schema", "**/*.env.schema"],
      "options": { "exposeEnv": "global" }
    }
  ],
  "include": ["src", "**/.env.schema", "**/*.env.schema"]
}
```

- **Manifest `extensions` + `include` (`#65047`)**: `package.json` declares `"extensions": [".schema"]` under `typescript.contentMapper`, so `tsconfig.json` does not need to repeat `"extensions"` on TypeScript `7.1`+. The mapper's `"include"` narrows `.schema` files to `.env.schema` and named `*.env.schema` files without claiming unrelated `*.schema` files. (Note: TypeScript's top-level `include` skips dotfiles unless `**/.env.schema` or `.env.schema` is listed alongside `**/*.env.schema`.)
- **Dynamic config + watch mode (`#65446`)**: `package.json` declares `"dynamicConfig": true`. `openProject` hashes the root schemas, `@import`ed schema files (including `@import` targets that do not exist yet, and the `.env*` listing of directory imports), resolved plugin `package.json` / `plugin-manifest.json` files, the dependency fields of the root `package.json`, and, when the `process.env` augmentation can be emitted (`mode: full`, `exposeEnv: global`), which `.d.ts` file next to a schema already declares `NodeJS.ProcessEnv`. These files are returned in `watchedFiles`, so editing or creating them under `tsc --watch --runExternalCode` or the TS 7.1 language server updates `ENV` types live, and `tsc --incremental` / `tsc -b` never reuse a stale transform cache. TypeScript matches `watchedFiles` by exact path, so a directory import also watches the standard `.env.schema`, `.env` and `.env.local` paths inside it.
- **Single source of truth**: Type emission reuses varlock's own `collectTypeGenItems`, `resolveFieldTypes`, `generateTsTypesSrc`, and `findConflictingProcessEnvAugmentation`, with each key mapped back to its line in the schema for hover, go to definition, find references, and F2 rename.
- **Modes (`mode`)**:
  - `"full"` (default): runs `repair.ts` + `schema-api.ts` + `lower.ts` to check schema decorators/resolvers/values in `.env.schema` alongside `ENV` type emission.
  - `"types-only"`: skips `repair.ts`, `schema-api.ts`, and `lower.ts` completely, emitting only the `declare module` augmentation + verbatim key span mappings.
- **Options**:
  - `exposeEnv?: 'global' | 'local'` (default `'global'`)
  - `importMode?: 'keys' | 'module'`
  - `mode?: 'full' | 'types-only'` (default `'full'`)
  - `envModule?: string` (default `'varlock/env'`)
  - `audience?: 'all' | 'public'` (default `'all'`; `'public'` exposes only non-sensitive keys on `ENV`)
  - `runPluginCode?: boolean` (default `false`)
- **Shape mode**: The schema is loaded with `new EnvGraph({ mode: 'shape' })`: `exec()` and other non-pure resolvers are not run, root decorators are not executed, plugins are never downloaded, and `process.env` is ignored.
- **Leftover `env.d.ts` guard**: If an existing generated `env.d.ts` in the project directory declares `declare module '<envModule>'`, the mapper logs a warning to `stderr` and `VARLOCK_MAPPER_LOG` so stale generated types do not silently shadow the mapper's augmentation.
- **Sensitive values**: Values of `@sensitive` items are never copied into the virtual TypeScript.
- **Debugging**: on TS 7.1, `TS_CONTENT_MAPPER_DEBUG` (CLI) and the LSP Trace log level forward the mapper's `stderr` and its JSON-RPC traffic natively (`#65582`). `VARLOCK_MAPPER_LOG=<file>` appends one line per transform, and `VARLOCK_MAPPER_DUMP=<dir>` writes the virtual files.

## Versions

- `typescript@7.1.2` (stable GA) in the example — includes `#65047`, `#65446`, `#65565`, `#65737`, project references (`#65858`/`#65889`), inherited option diagnostics (`#65993`), and VS Code `ELECTRON_RUN_AS_NODE` for `exec: ["node", ...]` (`#65936`).
- `ts-content-mapper@0.1.1`, the content mapper SDK this package is built on.
- Node `^22.18.0 || >=24.11.0` (from `ts-content-mapper`).

## Limits

- **CLI flag only.** Content mappers need `tsc --runExternalCode`, and TypeScript only accepts that flag directly on the command line (TS6266) — not in `tsconfig.json` or `@response` files (`#65946`). Every script or CI job that type-checks needs it. Without it, `tsc` fails with `TS18068`.
- **Next.js** runs its own type check with fixed arguments, so it cannot pass the flag. You need `typescript.ignoreBuildErrors: true` in `next.config` plus a separate `tsc --noEmit --runExternalCode` step (after `next typegen`) before `next build`. A plain `next build` then skips type errors silently.
- **Types only.** The runtime is unchanged: values still come from varlock (`varlock run`, `varlock/auto-load` or a framework integration).
- **TS 7.1 adoption.** Editors need the TS 7.1 language server (`js/ts.experimental.useTsgo` in VS Code, pointed at the workspace's `typescript`). typescript-eslint does not support TS 7 yet.
- **Known gaps**: a few data type options the mapper does not know are reported as errors (`string(allowEmpty)` and similar), and errors inside `@import`ed schema files are not shown.

## Tests

```sh
bunx turbo run build --filter=@varlock/ts-content-mapper
cd packages/ts-content-mapper && bun run test:ci
```
