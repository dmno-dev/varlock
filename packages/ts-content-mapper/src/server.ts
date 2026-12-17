// TypeScript 7.1 content mapper: .env.schema -> virtual TypeScript.
// TypeScript starts this file as a separate process (`typescript.contentMapper.exec` in package.json) and talks to
// it over stdio, through the `ts-content-mapper` SDK.
//  canonical output: varlock's own generateTsTypesSrc() output (the types for ENV, including the
//    `declare module 'varlock/env'` augmentation), with keys mapped VERBATIM to the schema
//    (hover, definition, references, highlights, rename, completion), Alias only for non-identifier keys
//  supplemental[0] (in `full` mode): a schema API generated from the live registries plus the lowered schema
//    (lower.ts), so schema mistakes are ordinary TS semantic errors located in .env.schema
//  `types-only` mode: skips repair.ts / schema-api.ts / lower.ts completely and emits only the module augmentation
//    + verbatim key span mappings.
//  mapper diagnostics: only when the buffer cannot be parsed (they would otherwise mask TS errors under tsc)
// The graph is built in varlock's shape mode (shape.ts): no shell commands, secret stores, network or
// root decorator execute().
//
// Debugging: TS 7.1's native TS_CONTENT_MAPPER_DEBUG (CLI) and the LSP Trace log level forward mapper stderr and
// JSON-RPC traffic (#65582). VARLOCK_MAPPER_LOG=<file> appends one line per transform (works with any TS 7.x),
// VARLOCK_MAPPER_DUMP=<dir> writes the canonical and supplemental virtual files.
/* eslint-disable no-bitwise -- SpanMapFeature values are bit flags */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import {
  MappedCodeBuilder, runContentMapper, SpanMapFeature as F, stringIndexToPosition,
  type OptionDiagnostic, type PositionEncoding,
} from 'ts-content-mapper';
import { internal } from 'varlock';
import { computeDynamicConfig, findShadowingEnvDts } from './config-watch';
import { loadShapeGraph, parseCompanionEnvFile, validateStaticValue } from './shape';

// A schema regex written to backtrack forever (`^(a+)+$` against a long value) would stall every type check
// for seconds or minutes. This asks V8 to move a regex to its non-backtracking engine once it has backtracked
// a lot (50,000 steps by default). It covers patterns without lookaround or backreferences; those stay on the
// normal engine. The switch is process-wide, which is fine here: this process only ever loads schemas.
v8.setFlagsFromString('--enable-experimental-regexp-engine-on-excessive-backtracks');

const {
  collectTypeGenItems,
  resolveFieldTypes,
  generateTsTypesSrc,
  findConflictingProcessEnvAugmentation,
} = internal;

type ExposeEnv = 'global' | 'local';
type ImportMode = 'keys' | 'module';
type MapperMode = 'types-only' | 'full';
type Audience = 'all' | 'public';

export type MapperOptions = {
  exposeEnv?: ExposeEnv,
  importMode?: ImportMode,
  runPluginCode?: boolean,
  mode?: MapperMode,
  envModule?: string,
  audience?: Audience,
};

type Project = {
  projectDir: string,
  exposeEnv: ExposeEnv,
  importMode: ImportMode,
  runPluginCode: boolean,
  mode: MapperMode,
  envModule: string,
  audience: Audience,
  warnedEnvDts: Set<string>,
};

const KEY_F = F.Hover | F.Definition | F.TypeDefinition | F.References | F.DocumentHighlights | F.Rename | F.Completion;
const ALIAS_F = F.Hover | F.Definition | F.TypeDefinition | F.References | F.DocumentHighlights;
const IDENT = /^[A-Za-z_$][\w$]*$/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// offset of each key name in the ORIGINAL buffer (parser offsets are in repaired coordinates when repaired)
function keyOffsets(parsedFile: any, T: string, toOrig: (o: number) => number) {
  const out = new Map<string, number>();
  for (const item of parsedFile?.configItems ?? []) {
    const loc = item.data._location;
    if (!loc) continue;
    const slice = T.slice(loc.start.offset, loc.end.offset);
    const m = new RegExp(`^[ \\t]*(?:export[ \\t]+)?(${escapeRegExp(item.key)})[ \\t]*=`, 'm').exec(slice);
    if (m) out.set(item.key, toOrig(loc.start.offset + m.index + m[0].indexOf(m[1])));
  }
  return out;
}

function envUnionOf(graph: any, source: any) {
  const envKey = source.envFlagKey;
  const en = envKey && graph.configSchema[envKey]?.dataType?.coercedType?.enum;
  return en?.length ? en.map((e: unknown) => JSON.stringify(String(e))).join(' | ') : 'string';
}

function snapUtf16Start(content: string, idx: number): number {
  let pos = Math.max(0, Math.min(idx, content.length));
  if (pos > 0 && pos < content.length && /[\udc00-\udfff]/.test(content[pos]) && /[\ud800-\udbff]/.test(content[pos - 1])) {
    pos--;
  }
  return pos;
}

function parseDiagnostics(content: string, source: any, loadError: any, encoding: PositionEncoding) {
  const lineStarts = [0];
  for (let i = 0; i < content.length; i++) if (content[i] === '\n') lineStarts.push(i + 1);
  const errs = [...(source.errors ?? []), ...(loadError ? [loadError] : [])];
  return (errs.length ? errs : [new Error('unable to parse')]).map((e: any) => {
    const loc = e.location ?? e.more?.location;
    const rawStart = loc?.lineNumber
      ? (lineStarts[loc.lineNumber - 1] ?? 0) + Math.max(0, (loc.colNumber ?? 1) - 1)
      : 0;
    const safeStart = snapUtf16Start(content, rawStart);
    return {
      messageText: String(e?.message ?? e ?? 'unable to parse'),
      start: stringIndexToPosition(content, safeStart, encoding),
      length: 0,
      code: 1,
    };
  });
}

function writeLog(line: string) {
  process.stderr.write(line);
  if (process.env.VARLOCK_MAPPER_LOG) fs.appendFileSync(process.env.VARLOCK_MAPPER_LOG, line);
}

function warnShadowingEnvDts(dirs: Array<string>, project: Project) {
  const matches = findShadowingEnvDts(dirs, project.envModule);
  for (const m of matches) {
    if (project.warnedEnvDts.has(m.filePath)) continue;
    project.warnedEnvDts.add(m.filePath);
    const rel = path.relative(project.projectDir, m.filePath) || path.basename(m.filePath);
    const kind = m.isAutogenerated ? 'leftover generated' : 'existing';
    writeLog(
      `[varlock-mapper] warning: ${kind} ${rel} declares module '${project.envModule}' `
      + 'and may shadow content mapper types; delete it or remove @generateTsTypes\n',
    );
  }
}

// debugging aid only: a failure here must never fail the transform
function dumpVirtualFiles(dumpDir: string, fileName: string, canonical: string, supplemental?: string) {
  try {
    fs.mkdirSync(dumpDir, { recursive: true });
    // one file name per schema path, short enough for any file system (the mapper's cwd is its own package dir,
    // so a path relative to it can get very long)
    const hash = createHash('sha1').update(fileName).digest('hex').slice(0, 10);
    const tag = `${hash}__${path.basename(path.dirname(fileName))}__${path.basename(fileName)}`;
    fs.writeFileSync(path.join(dumpDir, `${tag}.canonical.ts`), canonical);
    if (supplemental !== undefined) {
      fs.writeFileSync(path.join(dumpDir, `${tag}.supplemental.ts`), supplemental);
    }
  } catch (e) {
    process.stderr.write(`[varlock-mapper] could not write VARLOCK_MAPPER_DUMP: ${(e as Error).message}\n`);
  }
}

function applyEnvModule(src: string, envModule: string): string {
  if (envModule === 'varlock/env') return src;
  const spec = JSON.stringify(envModule);
  return src
    .replace("declare module 'varlock/env'", `declare module ${spec}`)
    .replace("import { ENV as _ENV } from 'varlock/env';", `import { ENV as _ENV } from ${spec};`);
}

function findCompanionSchema(fileName: string, projectDir: string): string | undefined {
  const candidates = [
    path.join(path.dirname(fileName), '.env.schema'),
    path.join(projectDir, '.env.schema'),
  ];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      // ignore missing
    }
  }
  return undefined;
}

async function transformCompanionValueFile(
  { fileName, content }: { fileName: string, content: string },
  ctx: { project: Project, positionEncoding: PositionEncoding },
) {
  const t0 = performance.now();
  const { source, parseOk, loadError } = await parseCompanionEnvFile(fileName, content, {
    runPluginCode: ctx.project.runPluginCode,
  });
  const diagnostics = !parseOk || loadError ? parseDiagnostics(content, source, loadError, ctx.positionEncoding) : [];

  const schemaPath = findCompanionSchema(fileName, ctx.project.projectDir);
  let schemaGraph: any;
  if (schemaPath) {
    const schemaText = fs.readFileSync(schemaPath, 'utf8');
    const loaded = await loadShapeGraph(schemaPath, schemaText, {
      runPluginCode: ctx.project.runPluginCode,
      repair: false,
    });
    schemaGraph = loaded.graph;
  }

  const b = new MappedCodeBuilder(content, { positionEncoding: ctx.positionEncoding });
  b.append('export {};\n');
  if (schemaPath) {
    let rel = path.relative(path.dirname(fileName), schemaPath).split(path.sep).join('/');
    if (!rel.startsWith('./') && !rel.startsWith('../')) rel = `./${rel}`;
    b.append(`import type { CoercedEnvSchema as __S } from ${JSON.stringify(rel)};\n`);
    b.append('declare const __env: __S;\n');
  }
  if (ctx.project.mode === 'full') {
    b.append('declare function __invalid(problem: never): void;\n');
  }

  const offsets = keyOffsets(source.parsedFile, content, (o) => o);
  for (const item of source.parsedFile?.configItems ?? []) {
    const key = item.key as string;
    const at = offsets.get(key);
    if (schemaPath) {
      if (at !== undefined && IDENT.test(key) && content.slice(at, at + key.length) === key) {
        b.append('void __env.');
        b.appendVerbatim(at, at + key.length, KEY_F);
        b.append(';\n');
      } else if (at !== undefined) {
        b.append('void __env[');
        b.appendAlias(JSON.stringify(key), at, at + key.length, ALIAS_F);
        b.append('];\n');
      } else {
        b.append(`void __env[${JSON.stringify(key)}];\n`);
      }
    }

    if (ctx.project.mode === 'full' && schemaGraph && item.value?.constructor?.name === 'ParsedEnvSpecStaticValue') {
      const cfg = schemaGraph.configSchema?.[key];
      const vLoc = item.value?.data?._location;
      if (cfg?.dataType && !cfg.hasComputedType && vLoc) {
        const msgs = validateStaticValue(cfg.dataType, item.value);
        for (const msg of msgs) {
          const vs = snapUtf16Start(content, vLoc.start.offset);
          const ve = Math.max(vs + 1, snapUtf16Start(content, vLoc.end.offset));
          b.append('__invalid(');
          b.appendAtom(JSON.stringify(`varlock: ${key}: ${msg}`), vs, Math.min(ve, content.length), F.Hover);
          b.append(');\n');
        }
      }
    }
  }

  const canonical = b.build('.ts');
  const ms = performance.now() - t0;
  writeLog(`[varlock-mapper] pid=${process.pid} transform-value ${fileName} mode=${ctx.project.mode} ${ms.toFixed(1)}ms parse=${parseOk}\n`);
  if (process.env.VARLOCK_MAPPER_DUMP) dumpVirtualFiles(process.env.VARLOCK_MAPPER_DUMP, fileName, canonical.text);
  return { ...canonical, diagnostics };
}

export async function transform(
  { fileName, content }: { fileName: string, content: string },
  ctx: { project: Project, positionEncoding: PositionEncoding },
) {
  if (!path.basename(fileName).endsWith('.env.schema')) {
    return transformCompanionValueFile({ fileName, content }, ctx);
  }

  const t0 = performance.now();
  const isTypesOnly = ctx.project.mode === 'types-only';
  warnShadowingEnvDts(
    [
      ctx.project.projectDir,
      path.dirname(fileName),
      path.join(ctx.project.projectDir, 'src'),
      path.join(ctx.project.projectDir, 'types'),
    ],
    ctx.project,
  );

  const {
    graph, source, repaired, parseOk, loadError, skippedResolvers,
  } = await loadShapeGraph(fileName, content, {
    runPluginCode: ctx.project.runPluginCode,
    repair: !isTypesOnly,
  });
  const diagnostics = !parseOk || loadError
    ? parseDiagnostics(content, source, loadError, ctx.positionEncoding)
    : [];

  let allFields: Awaited<ReturnType<typeof resolveFieldTypes>> = [];
  try {
    const items = await collectTypeGenItems(graph);
    allFields = resolveFieldTypes(items);
  } catch {
    // reported through the supplemental
  }

  const isPublicOnly = ctx.project.audience === 'public';
  const hiddenSchemaKeys = isPublicOnly ? allFields.filter((f) => f.isSensitive).map((f) => f.key) : [];
  const fields = isPublicOnly ? allFields.filter((f) => !f.isSensitive) : allFields;

  let processEnv: 'strict' | 'loose' | 'none' | undefined = isTypesOnly ? 'none' : undefined;
  let processEnvSkipNote: string | undefined;
  if (!isTypesOnly) {
    if (graph.isProcessEnvInjectionDisabled) {
      processEnv = 'none';
    } else if (ctx.project.exposeEnv !== 'local') {
      const outputPath = path.join(path.dirname(fileName), 'env.d.ts');
      const conflictPath = await findConflictingProcessEnvAugmentation({
        dirs: [path.dirname(fileName)],
        outputPath,
      });
      if (conflictPath) {
        processEnv = 'none';
        processEnvSkipNote = [
          `NOTE: the \`process.env\` augmentation was skipped because ${path.basename(conflictPath)}`,
          'already declares NodeJS.ProcessEnv, and two declarations of it cannot both apply.',
          'Use `ENV` for the full types, or set `processEnv=strict` on @generateTsTypes to override.',
        ].join('\n');
      }
    }
  }

  // canonical: varlock's single-source-of-truth generator output, keys verbatim-mapped
  const rawSrc = await generateTsTypesSrc(fields, {
    exposeEnv: ctx.project.exposeEnv,
    processEnv,
    importMetaEnv: isTypesOnly ? 'none' : undefined,
    injectUndefinedAsEmpty: graph.injectUndefinedAsEmpty,
    processEnvSkipNote,
    icons: false,
    pluginIcons: graph.bundledIcons,
  });
  const src = applyEnvModule(rawSrc, ctx.project.envModule);

  const offsets = keyOffsets(source.parsedFile, repaired.text, repaired.toOrig);
  const b = new MappedCodeBuilder(content, { positionEncoding: ctx.positionEncoding });
  const mapKey = (key: string) => {
    const at = offsets.get(key);
    if (at === undefined) b.append(IDENT.test(key) ? key : JSON.stringify(key));
    else if (IDENT.test(key) && content.slice(at, at + key.length) === key) {
      b.appendVerbatim(at, at + key.length, KEY_F);
    } else b.appendAlias(IDENT.test(key) ? key : JSON.stringify(key), at, at + key.length, ALIAS_F);
  };
  let inSchema = false;
  for (const line of src.split('\n')) {
    if (line.startsWith('export type CoercedEnvSchema = {')) inSchema = true;
    else if (inSchema && line.startsWith('};')) inSchema = false;
    if (/Pick<.*'/.test(line)) {
      // 'KEY' literals in Pick<> are references too (rename must reach them)
      let last = 0;
      for (const mm of line.matchAll(/'([A-Za-z_][\w.-]*)'/g)) {
        const o = offsets.get(mm[1]);
        if (o === undefined || !IDENT.test(mm[1]) || content.slice(o, o + mm[1].length) !== mm[1]) continue;
        b.append(line.slice(last, mm.index + 1));
        b.appendVerbatim(o, o + mm[1].length, F.Rename | F.References);
        last = mm.index + 1 + mm[1].length;
      }
      b.append(`${line.slice(last)}\n`);
      continue;
    }
    const m = inSchema ? /^(\s+)("?)([A-Za-z_][\w.-]*)\2(\??:)/.exec(line) : null;
    if (!m || offsets.get(m[3]) === undefined) {
      b.append(`${line}\n`);
      continue;
    }
    b.append(m[1]);
    mapKey(m[3]);
    b.append(`${line.slice(m[1].length + m[3].length + 2 * m[2].length)}\n`);
  }
  const canonical = b.build('.ts');

  if (isTypesOnly) {
    const ms = performance.now() - t0;
    writeLog(
      `[varlock-mapper] pid=${process.pid} transform ${fileName} mode=types-only ${ms.toFixed(1)}ms `
      + `parse=${parseOk} stubbed=${JSON.stringify([...new Set(skippedResolvers)])}\n`,
    );
    if (process.env.VARLOCK_MAPPER_DUMP) dumpVirtualFiles(process.env.VARLOCK_MAPPER_DUMP, fileName, canonical.text);
    return { ...canonical, diagnostics };
  }

  // supplemental (`full` mode only): generated schema API + lowering
  const [{ genSchemaApi }, { lowerSchema }] = await Promise.all([
    import('./schema-api'),
    import('./lower'),
  ]);
  const api = await genSchemaApi(graph, { envUnion: envUnionOf(graph, source) });
  const { out: supplemental, stats } = lowerSchema({
    content,
    fileName,
    graph,
    source,
    repaired,
    api,
    positionEncoding: ctx.positionEncoding,
    importMode: ctx.project.importMode,
    hiddenSchemaKeys,
  });

  const ms = performance.now() - t0;
  // blockedNetwork stays in the line for older log readers: shape mode never downloads, so it is always []
  writeLog(
    `[varlock-mapper] pid=${process.pid} transform ${fileName} mode=full ${ms.toFixed(1)}ms `
    + `parse=${parseOk} repairs=${repaired.inserts.length} stubbed=${JSON.stringify([...new Set(skippedResolvers)])} `
    + `blockedNetwork=[] slices=${stats.verbatim} invalid=${stats.invalid}\n`,
  );
  if (process.env.VARLOCK_MAPPER_DUMP) {
    dumpVirtualFiles(process.env.VARLOCK_MAPPER_DUMP, fileName, canonical.text, supplemental.text);
  }
  return { ...canonical, diagnostics, supplemental: [supplemental] };
}

function validateOptions(raw: MapperOptions | undefined): {
  projectOpts: Omit<Project, 'projectDir' | 'warnedEnvDts'>,
  optionDiagnostics: Array<OptionDiagnostic>,
} {
  const optionDiagnostics: Array<OptionDiagnostic> = [];
  const bad = (key: string, msg: string) => optionDiagnostics.push({ path: [key], messageText: msg, code: 1002 });

  let exposeEnv: ExposeEnv = 'global';
  if (raw?.exposeEnv !== undefined) {
    if (raw.exposeEnv === 'global' || raw.exposeEnv === 'local') exposeEnv = raw.exposeEnv;
    else bad('exposeEnv', `Invalid exposeEnv ${JSON.stringify(raw.exposeEnv)}; expected "global" or "local".`);
  }

  // 'module' (import type of the imported schema) is only sound for exposeEnv=local, see lower.ts
  let importMode: ImportMode = exposeEnv === 'local' ? 'module' : 'keys';
  if (raw?.importMode !== undefined) {
    if (raw.importMode === 'keys' || raw.importMode === 'module') importMode = raw.importMode;
    else bad('importMode', `Invalid importMode ${JSON.stringify(raw.importMode)}; expected "keys" or "module".`);
  }

  let runPluginCode = false;
  if (raw?.runPluginCode !== undefined) {
    if (typeof raw.runPluginCode === 'boolean') runPluginCode = raw.runPluginCode;
    else bad('runPluginCode', 'Invalid runPluginCode; expected boolean.');
  }

  let mode: MapperMode = 'full';
  if (raw?.mode !== undefined) {
    if (raw.mode === 'types-only' || raw.mode === 'full') mode = raw.mode;
    else bad('mode', `Invalid mode ${JSON.stringify(raw.mode)}; expected "types-only" or "full".`);
  }

  let envModule = 'varlock/env';
  if (raw?.envModule !== undefined) {
    if (typeof raw.envModule === 'string' && raw.envModule.trim().length > 0) envModule = raw.envModule;
    else bad('envModule', 'Invalid envModule; expected a non-empty module specifier string.');
  }

  let audience: Audience = 'all';
  if (raw?.audience !== undefined) {
    if (raw.audience === 'all' || raw.audience === 'public') audience = raw.audience;
    else bad('audience', `Invalid audience ${JSON.stringify(raw.audience)}; expected "all" or "public".`);
  }

  return {
    projectOpts: {
      exposeEnv, importMode, runPluginCode, mode, envModule, audience,
    },
    optionDiagnostics,
  };
}

runContentMapper<MapperOptions, Project>({
  diagnosticSource: 'varlock',
  async openProject(params) {
    const projectDir = params.configFileName ? path.dirname(path.resolve(params.configFileName)) : process.cwd();
    const { projectOpts, optionDiagnostics } = validateOptions(params.options);
    const project: Project = {
      projectDir,
      ...projectOpts,
      warnedEnvDts: new Set<string>(),
    };
    warnShadowingEnvDts(
      [projectDir, path.join(projectDir, 'src'), path.join(projectDir, 'types')],
      project,
    );
    // transform() consults findConflictingProcessEnvAugmentation in exactly this case, so its answer is part of
    // the project's identity and the conflicting .d.ts files must be watched
    const { configIdentity, watchedFiles } = await computeDynamicConfig(
      projectDir,
      params.configFileName,
      JSON.stringify(projectOpts),
      {
        checkProcessEnvConflict: projectOpts.mode !== 'types-only' && projectOpts.exposeEnv !== 'local',
        findConflictingProcessEnvAugmentation,
      },
    );
    return {
      project,
      configIdentity,
      watchedFiles,
      ...(optionDiagnostics.length ? { optionDiagnostics } : {}),
    };
  },
  transform,
});
