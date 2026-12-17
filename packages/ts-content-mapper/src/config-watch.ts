// Helpers for TS 7.1 dynamicConfig (#65446) and leftover env.d.ts shadowing guard.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.turbo', '.next']);
const MAX_WALK_DEPTH = 4;

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readRegularFile(filePath: string): string | undefined {
  if (!isRegularFile(filePath)) return undefined;
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

function stripQuotes(raw: string): string {
  const s = raw.trim();
  const first = s[0];
  const last = s.at(-1);
  if ((first === '"' || first === "'" || first === '`') && last === first && s.length >= 2) {
    return s.slice(1, -1);
  }
  return s;
}

function extractDirectives(content: string): {
  imports: Array<string>,
  plugins: Array<string>,
} {
  const imports: Array<string> = [];
  const plugins: Array<string> = [];
  const norm = content.replace(/\r\n/g, '\n');
  for (const m of norm.matchAll(/^[ \t]*#[ \t]*@(import|plugin)[ \t]*\(([\s\S]*?)\)/gm)) {
    const kind = m[1];
    const firstArg = m[2].split(',')[0]?.trim();
    if (!firstArg) continue;
    const spec = stripQuotes(firstArg);
    if (!spec) continue;
    if (kind === 'import') imports.push(spec);
    else plugins.push(spec);
  }
  return { imports, plugins };
}

function collectProjectSchemas(projectDir: string, configFileName: string): Array<string> {
  const found = new Set<string>();
  const addIfFile = (p: string) => {
    const resolved = path.resolve(p);
    if (isRegularFile(resolved)) found.add(resolved);
  };

  addIfFile(path.join(projectDir, '.env.schema'));

  const cfgText = configFileName ? readRegularFile(configFileName) : undefined;
  if (cfgText) {
    try {
      const cleaned = cfgText
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
        .replace(/,\s*([}\]])/g, '$1');
      const cfg = JSON.parse(cleaned) as { files?: Array<string>, include?: Array<string> };
      for (const f of cfg.files ?? []) {
        if (typeof f === 'string' && f.endsWith('.env.schema')) addIfFile(path.resolve(projectDir, f));
      }
      for (const inc of cfg.include ?? []) {
        if (typeof inc === 'string' && inc.endsWith('.env.schema') && !inc.includes('*')) {
          addIfFile(path.resolve(projectDir, inc));
        }
      }
    } catch {
      // Fall back to bounded directory scan below
    }
  }

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH) return;
    let entries: Array<fs.Dirent>;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile() && (ent.name === '.env.schema' || ent.name.endsWith('.env.schema'))) {
        found.add(path.resolve(dir, ent.name));
      }
    }
  };
  walk(projectDir, 0);

  return [...found].sort();
}

function resolveManifestTargets(pkgDir: string, pkgJsonText: string): Array<string> {
  const targets = [path.join(pkgDir, 'plugin-manifest.json')];
  try {
    const pkg = JSON.parse(pkgJsonText) as { exports?: Record<string, unknown> };
    const manifestExport = pkg.exports?.['./manifest'];
    if (typeof manifestExport === 'string') {
      targets.push(path.resolve(pkgDir, manifestExport));
    } else if (manifestExport && typeof manifestExport === 'object') {
      for (const val of Object.values(manifestExport)) {
        if (typeof val === 'string') targets.push(path.resolve(pkgDir, val));
      }
    }
  } catch {
    // ignore malformed package.json
  }
  return [...new Set(targets)].filter(isRegularFile);
}

function parsePackageName(spec: string): string {
  if (spec.startsWith('@')) {
    const slash = spec.indexOf('/');
    if (slash < 0) return spec;
    const at = spec.indexOf('@', slash + 1);
    return at > 0 ? spec.slice(0, at) : spec;
  }
  const at = spec.indexOf('@');
  return at > 0 ? spec.slice(0, at) : spec;
}

function collectPluginFiles(schemaDir: string, spec: string): Array<string> {
  const files: Array<string> = [];
  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    const target = path.resolve(schemaDir, spec);
    let pkgDir = target;
    if (isRegularFile(target)) {
      files.push(target);
      pkgDir = path.dirname(target);
    }
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    const pkgText = readRegularFile(pkgJsonPath);
    if (pkgText !== undefined) {
      files.push(pkgJsonPath, ...resolveManifestTargets(pkgDir, pkgText));
    } else {
      const fallbackManifest = path.join(pkgDir, 'plugin-manifest.json');
      if (isRegularFile(fallbackManifest)) files.push(fallbackManifest);
    }
    return files;
  }

  const pkgName = parsePackageName(spec);
  try {
    const req = createRequire(path.join(schemaDir, 'package.json'));
    const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
    const pkgText = readRegularFile(pkgJsonPath);
    if (pkgText !== undefined) {
      files.push(pkgJsonPath, ...resolveManifestTargets(path.dirname(pkgJsonPath), pkgText));
    }
  } catch {
    // Plugin not installed locally — never reach out to network
  }
  return files;
}

export type DynamicConfigState = {
  configIdentity: string,
  watchedFiles: Array<string>,
};

export type FindConflictingProcessEnvAugmentation = (opts: {
  dirs: Array<string>,
  outputPath: string,
}) => Promise<string | undefined>;

export type DynamicConfigOptions = {
  /** true when transform() decides whether to emit the `process.env` augmentation (full mode, exposeEnv != local) */
  checkProcessEnvConflict?: boolean,
  /** varlock's own detector; required when checkProcessEnvConflict is true */
  findConflictingProcessEnvAugmentation?: FindConflictingProcessEnvAugmentation,
};

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

// `scripts`, `version`, `description` etc. never change what the mapper emits, so only dependency fields are hashed
function packageJsonSnapshot(text: string): string {
  try {
    const pkg = JSON.parse(text) as Record<string, unknown> | null;
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return text;
    const snap: Record<string, Record<string, unknown>> = {};
    for (const field of DEPENDENCY_FIELDS) {
      const deps = pkg[field];
      if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue;
      const sorted: Record<string, unknown> = {};
      for (const name of Object.keys(deps).sort()) sorted[name] = (deps as Record<string, unknown>)[name];
      snap[field] = sorted;
    }
    return JSON.stringify(snap);
  } catch {
    return text;
  }
}

// `.env*` files directly inside a directory `@import`, sorted
function listEnvFiles(dir: string): Array<string> {
  try {
    return fs.readdirSync(dir)
      .filter((name) => name.startsWith('.env') && isRegularFile(path.join(dir, name)))
      .sort();
  } catch {
    return [];
  }
}

// `.d.ts` files next to a schema other than the mapper-irrelevant env.d.ts: any of them may declare NodeJS.ProcessEnv
function listProcessEnvCandidates(dir: string): Array<string> {
  try {
    return fs.readdirSync(dir)
      .filter((name) => name.endsWith('.d.ts') && name !== 'env.d.ts' && isRegularFile(path.join(dir, name)))
      .map((name) => path.join(dir, name))
      .sort();
  } catch {
    return [];
  }
}

// remote / package specifiers (`https://`, `npm:`) are not file paths
const NON_PATH_SPEC = /^[a-z][a-z0-9+.-]+:/i;

export async function computeDynamicConfig(
  projectDir: string,
  configFileName: string,
  optionsKey: string,
  opts: DynamicConfigOptions = {},
): Promise<DynamicConfigState> {
  const rootSchemas = collectProjectSchemas(projectDir, configFileName);
  const visitedSchemas = new Set<string>();
  const importedFiles = new Map<string, string>();
  const rootSchemaTexts = new Map<string, string>();
  const pluginFiles = new Map<string, string>();
  const missingImports = new Set<string>();
  const importedDirListings = new Map<string, string>();
  const watched = new Set<string>();

  // always watched, even when absent: creating it later must reload the project
  const rootPkgJson = path.resolve(projectDir, 'package.json');
  watched.add(rootPkgJson);
  const rootPkgText = readRegularFile(rootPkgJson);
  const rootPkgSnapshot = rootPkgText === undefined ? 'missing' : `present:${packageJsonSnapshot(rootPkgText)}`;

  const visitSchema = (schemaPath: string, isRoot: boolean) => {
    const abs = path.resolve(schemaPath);
    const text = readRegularFile(abs);
    if (text === undefined) return;
    watched.add(abs);
    if (!isRoot) importedFiles.set(abs, text);
    if (visitedSchemas.has(abs)) return;
    visitedSchemas.add(abs);

    const { imports, plugins } = extractDirectives(text);
    // the whole root schema text, not just its directives: companion value files (.env.local) are validated
    // against it, and their transform cache is keyed on their own content only
    if (isRoot) rootSchemaTexts.set(abs, text);

    const dir = path.dirname(abs);
    for (const imp of imports) {
      if (NON_PATH_SPEC.test(imp)) continue;
      const target = path.resolve(dir, imp);
      // tsgo matches watchedFiles by exact path, so a target that does not exist yet must be watched too
      watched.add(target);
      let st: fs.Stats | undefined;
      try {
        st = fs.statSync(target);
      } catch {
        st = undefined;
      }
      if (!st) {
        missingImports.add(target);
      } else if (st.isDirectory()) {
        const names = listEnvFiles(target);
        importedDirListings.set(target, names.join('\0'));
        for (const name of names) visitSchema(path.join(target, name), false);
        // creating any of the standard files later must reload the project (exact-path watch)
        for (const std of ['.env.schema', '.env', '.env.local']) watched.add(path.join(target, std));
      } else if (st.isFile()) {
        visitSchema(target, false);
      }
    }

    for (const plug of plugins) {
      for (const pf of collectPluginFiles(dir, plug)) {
        const pAbs = path.resolve(pf);
        watched.add(pAbs);
        if (!pluginFiles.has(pAbs)) {
          const pText = readRegularFile(pAbs);
          if (pText !== undefined) pluginFiles.set(pAbs, pText);
        }
      }
    }
  };

  for (const rs of rootSchemas) visitSchema(rs, true);

  // transform() skips the `process.env` augmentation when a foreign .d.ts already declares NodeJS.ProcessEnv
  const processEnvConflicts = new Map<string, string>();
  if (opts.checkProcessEnvConflict) {
    const find = opts.findConflictingProcessEnvAugmentation;
    if (!find) throw new Error('computeDynamicConfig: checkProcessEnvConflict requires findConflictingProcessEnvAugmentation');
    const schemaDirs = new Set(rootSchemas.map((rs) => path.dirname(rs)));
    if (schemaDirs.size === 0) schemaDirs.add(path.resolve(projectDir));
    for (const schemaDir of schemaDirs) {
      const conflictPath = await find({ dirs: [schemaDir], outputPath: path.join(schemaDir, 'env.d.ts') });
      processEnvConflicts.set(schemaDir, conflictPath ?? '');
      for (const dts of listProcessEnvCandidates(schemaDir)) watched.add(dts);
    }
  }

  const hash = createHash('sha256');
  hash.update(`v2\0${optionsKey}\0`);
  hash.update(`rootpkg:${rootPkgJson}\0${rootPkgSnapshot}\0`);
  for (const p of [...rootSchemaTexts.keys()].sort()) {
    hash.update(`root:${p}\0${rootSchemaTexts.get(p)}\0`);
  }
  for (const p of [...importedFiles.keys()].sort()) {
    hash.update(`import:${p}\0${importedFiles.get(p)}\0`);
  }
  for (const p of [...missingImports].sort()) {
    hash.update(`missing:${p}\0`);
  }
  for (const p of [...importedDirListings.keys()].sort()) {
    hash.update(`dir:${p}\0${importedDirListings.get(p)}\0`);
  }
  for (const p of [...pluginFiles.keys()].sort()) {
    hash.update(`plugin:${p}\0${pluginFiles.get(p)}\0`);
  }
  for (const d of [...processEnvConflicts.keys()].sort()) {
    hash.update(`conflict:${d}\0${processEnvConflicts.get(d)}\0`);
  }

  return {
    configIdentity: hash.digest('hex'),
    watchedFiles: [...watched].sort(),
  };
}

export type ShadowingEnvDtsMatch = {
  filePath: string,
  isAutogenerated: boolean,
};

export function findShadowingEnvDts(dirs: Array<string>, envModule = 'varlock/env'): Array<ShadowingEnvDtsMatch> {
  const matches: Array<ShadowingEnvDtsMatch> = [];
  const seen = new Set<string>();
  const escaped = envModule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const modRe = new RegExp(`declare\\s+module\\s+['"\`]${escaped}['"\`]`);

  for (const dir of dirs) {
    const resolvedDir = path.resolve(dir);
    let entries: Array<string>;
    try {
      entries = fs.readdirSync(resolvedDir);
    } catch {
      continue;
    }
    for (const entry of entries.sort()) {
      if (!entry.endsWith('.d.ts')) continue;
      const filePath = path.join(resolvedDir, entry);
      if (seen.has(filePath)) continue;
      seen.add(filePath);
      const head = readRegularFile(filePath)?.slice(0, 16_384);
      if (!head) continue;
      const isAutogenerated = head.includes('AUTOGENERATED FILE')
        || head.includes('varlock --typegen')
        || head.includes('@generateTsTypes');
      if (modRe.test(head) && (entry === 'env.d.ts' || isAutogenerated)) {
        matches.push({ filePath, isAutogenerated });
      }
    }
  }
  return matches;
}
