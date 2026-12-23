import _ from '@env-spec/utils/my-dash';
import { describeBootItem, getBootDataTypeProblem } from '../../lib/frozen-boot-keys';
import path from 'node:path';
import fs from 'node:fs';
import { ConfigItem, type TypeGenItemInfo } from './config-item';
import { EnvGraphDataSource, FileBasedDataSource, ImportAliasSource } from './data-source';
import { computeFilteredKeys, type ParsedItemFilter } from './item-filter';

import { BaseResolvers, createResolver, type ResolverChildClass } from './resolver';
import { BaseDataTypes, DEPRECATED_DATA_TYPE_ALIASES, type EnvGraphDataTypeFactory } from './data-types';
import { findGraphCycles, getTransitiveDeps, type GraphAdjacencyList } from './graph-utils';
import { ResolutionError, SchemaError, ValidationError } from './errors';
import {
  builtInCodeGenerators, collectTypeGenItems, resolveFieldTypes,
  type CodeGeneratorDef, type ResolvedFieldType,
} from './type-generation';

import {
  builtInItemDecorators, builtInRootDecorators,
  RootDecoratorInstance, parseRedactSetting,
  type ItemDecoratorDef,
  type RootDecoratorDef,
} from './decorators';
import { getErrorLocation } from './error-location';
import type { VarlockPlugin } from './plugins';
import { runWithResolutionContext, getResolutionContext } from './resolution-context';
import { getCiEnv, type CiEnvInfo } from '@varlock/ci-env-info';
import { VARLOCK_VERSION_ID } from '../../lib/varlock-version';
import { BUILTIN_VARS, isBuiltinVar } from './builtin-vars';
import { isVarlockReservedKey } from './reserved-vars';
import { normalizeOverrideKeys } from '../../lib/injected-env-provenance';
import { getEnvDerivedBuiltinDriftValue, hashBuiltinDriftValue } from '../../lib/builtin-env-values';
import { generateProxyPlaceholderForItem } from '../../proxy/placeholder';
import {
  PROXY_APPROVAL_EACH_VALUES, REMOVED_PROXY_RULE_OPTIONS,
  PROXY_TRANSFORM_COMMON_OPTION_SPECS,
  parseProxySubstitutionTarget,
  proxyTransformConsumedOptionName,
  proxyTransformItemRefNames,
  validateProxyTransformConfig,
  type ProxyApprovalEach, type ProxyEgressMode, type ProxyManagedItem, type ProxyRule, type ProxyRuleTransform,
  type ProxyTransformItemRef,
  type ProxyTransformSchemeDef,
} from '../../proxy/types';
import { BUILT_IN_TRANSFORM_SCHEMES } from '../../proxy/request-transform';
import { parseDuration } from '../../lib/duration';
import { hashEnvSourceContents } from '../../lib/env-source-fingerprint';
import {
  MIN_SENSITIVE_VALUE_LENGTH, SHORT_SENSITIVE_VALUE_LENGTH, collectLeaves, scrubSensitiveStringsFromError,
} from '../../lib/sensitive-value';
import { markItemResolutionStarted, markItemResolutionFinished } from './pending-resolutions';

/**
 * Credential options written as `$ITEM`, mapped to the referenced item name.
 * Read from the UNRESOLVED decorator args, so the referenced value is never
 * taken from resolution.
 */
type TransformItemRefs = Record<string, string>;

const processExists = !!globalThis.process;
const originalProcessEnv = { ...processExists && process.env };

export type SerializedEnvGraphErrors = {
  /** Per-item validation errors, keyed by config item key */
  configItems?: Record<string, string>;
  /** Root-level errors not tied to a specific config item (loading errors, schema errors, plugin errors, etc.) */
  root?: Array<string>;
};

/** Entry in the sorted definition sources list — pairs a data source with the node whose
 * import chain filters which keys are visible at that specific position in the precedence chain */
export type DefinitionSourceEntry = {
  source: EnvGraphDataSource;
  /** node whose import chain decides key visibility for this position (undefined = all keys visible) */
  filterNode?: EnvGraphDataSource;
};

/**
 * Current `blobFormatVersion` stamped onto serialized graphs.
 *
 * A single counter, not semver: bump it only when a consumer has to behave differently,
 * meaning a field changed shape or meaning, or a new field's absence became significant
 * (as with `basePath`/`contentHash`, where an old producer omitting the field is otherwise
 * indistinguishable from a current one leaving it unset). Adding a field that consumers can
 * detect by its own presence is not a bump, so there is nothing a minor component could
 * usefully encode.
 */
export const SERIALIZED_ENV_GRAPH_FORMAT_VERSION = 1;

export type SerializedEnvGraph = {
  /**
   * Shape of this serialized format (see `SERIALIZED_ENV_GRAPH_FORMAT_VERSION` for when it
   * moves). Nothing reads it yet: it is recorded now so that a future format change has
   * something to key off, since blobs produced before a field exists can never be stamped
   * retroactively. Absent on blobs from producers older than this field.
   */
  blobFormatVersion?: number;
  /**
   * Build of varlock that produced this blob, for diagnostics: the same identifier
   * `varlock --version` prints, so it carries a build-type suffix outside releases
   * (`1.19.0`, `1.19.0-dev`). Producer and consumer are legitimately different builds in
   * several flows (runtime glue bundled into an integration, a parent `varlock run`, a
   * global CLI vs a local package dependency), so this is not a compatibility signal on
   * its own: see `blobFormatVersion`. Absent on blobs from producers older than this field.
   */
  varlockVersion?: string;
  basePath?: string;
  sources: Array<{
    type: string;
    label: string;
    enabled: boolean;
    path?: string;
    /**
     * Fingerprint of the file contents this resolution actually parsed (see
     * `hashEnvSourceContents`). The automatic injected-env reuse path re-hashes the file on
     * disk and re-resolves on mismatch, so a blob captured before an env file edit is never
     * served after it. Only present for file-based sources.
     */
    contentHash?: string;
  }>,
  /**
   * Paths (relative to `basePath`) the resolution looked for and did not find, e.g.
   * `.env.local` or an `allowMissing` import. If one exists later, a fresh load would read
   * it, so the graph is stale (see `checkEnvSourceDrift`). Absent on older producers.
   */
  absentSourcePaths?: Array<string>,
  settings: {
    /**
     * `@redact`, as written: `console` is console method redaction; `stdout` is stdout/stderr
     * redaction when not a TTY. `stdout` is absent when not set in the schema, in which case
     * `varlock run` redacts while in-process stream patching (auto-load) stays off.
     */
    redact?: { console: boolean, stdout?: boolean };
    /**
     * @deprecated mirror of `redact.console`, still written because runtimes older than 1.22
     * only read this key (the decorator used to be `@redactLogs`). Dropped in the next major.
     */
    redactLogs?: boolean;
    preventLeaks?: boolean;
    encryptInjectedEnv?: boolean;
    disableProcessEnvInjection?: boolean;
    /** true = items that resolve to undefined are injected as empty strings (dotenv compat) instead of left unset */
    injectUndefinedAsEmpty?: boolean;
    proxyEgress?: ProxyEgressMode;
    /** `@proxyConfig={reload=...}` posture; the proxy resolves `auto` at launch. */
    proxyReload?: 'off' | 'manual' | 'auto';
  },
  config: Record<string, {
    value: any;
    /**
     * process.env-ready string form - present only for composite values (arrays/objects),
     * whose flat form depends on the item's type settings (separator vs JSON). Consumers
     * injecting into process.env should use `envStr ?? String(value)`.
     */
    envStr?: string;
    isSensitive: boolean;
    /** false = opted out of runtime leak detection (still redacted in logs). Omitted when true (the default). */
    preventLeaks?: boolean;
    /** false = not redacted in console/stdout/stderr output (still leak-scanned). Omitted when true (the default). */
    redact?: boolean;
    /** true = used only by varlock, not injected into the app. Only present in inspection output (never in the blob). */
    isInternal?: boolean;
    /**
     * The raw pre-coercion string of the process.env override that produced this value,
     * present only when it differs from the injected string form (e.g. `FLAG=YES` coerced
     * to boolean `true` injects as "true"). Lets consumers comparing ambient env values
     * against the blob (nested invocations, auto-load reuse) recognize the raw form as
     * this same value rather than a new override. Omitted for sensitive items so the blob
     * never carries a value variant the redaction map doesn't know about.
     */
    overrideStr?: string;
    /** whether the value must stay runtime-resolved (never inlined at build time). Omitted when it matches `isSensitive` (the default linkage), so consumers should read `isDynamic ?? isSensitive`. */
    isDynamic?: boolean;
    /**
     * Present only for `@dynamic=boot` items: what a consumer needs to check a value supplied
     * at boot without the schema (built-in type name, its settings, and whether a value is
     * required). `value` is then the default (see lib/frozen-boot-keys).
     */
    boot?: { type: string, typeArgs?: Array<any>, required: boolean };
  }>;
  /** Keys that were genuine process.env overrides at this invocation, so nested varlock invocations re-apply exactly those (and nothing else) as overrides. */
  overrideKeys?: Array<string>;
  /**
   * Names of schema keys stripped from the child environment (`@internal` items, plus
   * any `--filter`-excluded key that affected a recorded `VARLOCK_*` builtin) — keys
   * only, never values. Because `varlock run` removes these keys before spawning the
   * child, any one appearing in the ambient env later (for example set by a test setup
   * script before `varlock/auto-load`) triggers fallback re-resolution. Omitted when empty.
   */
  internalKeys?: Array<string>;
  /**
   * Hashed snapshots of env-derived builtin `VARLOCK_*` values (such as `VARLOCK_IS_CI`
   * and `VARLOCK_ENV`) that resolved through their builtin resolvers rather than an
   * explicit schema value or process.env override, computed against the post-stripping
   * ambient env the child will actually inherit. Lets automatic blob reuse detect
   * changes to surviving ambient inputs like `CI` or `NODE_ENV` without false drift
   * when an input key was deliberately stripped (and without storing raw values).
   */
  builtinInputs?: Record<string, string>;
  /**
   * true = this payload was resolved at BUILD time and baked into build output. Set only
   * by the integration injection preludes, never by the graph serializer. It lives INSIDE
   * the payload so the provenance travels with the blob (child processes, encryption
   * round-trips) and can never outlive it: a fresh resolution always produces an unflagged
   * blob, so nothing ever needs to clear it. `initVarlockEnv` uses it to skip the
   * stale-echo cleanup of ambient values, since no resolution happened in this process.
   */
  injectedAtBuild?: boolean;
  /**
   * true = a frozen env (see lib/build-frozen-env): resolved and validated once, as a unit, and
   * total wherever it runs. Never set by the graph serializer itself.
   */
  frozen?: boolean;
  /** Present only when config has errors — consumers can check `if (data.errors)` */
  errors?: SerializedEnvGraphErrors;
};

/**
 * Per-item directive applied during resolution inside a proxy-child context:
 * substitute a placeholder for the (sensitive) value, or omit it entirely.
 */
export type ProxyResolutionView = Record<
  string,
  { kind: 'placeholder'; value: string } | { kind: 'omit' }
>;

/** container of the overall graph and current resolution attempt / values */
export class EnvGraph {
  // TODO: not sure if this should be the graph of _everything_ in a workspace/project
  // or just the files that are relevant to the current resolution attempt
  // (which would mean it's always through the lens of the current directory/package)

  basePath?: string;

  /**
   * Whether `finishLoad()` got as far as processing config items. It bails before that when a
   * source failed to load/parse or a plugin failed to install, which leaves every item untyped
   * (no `dataType`) - a state resolution cannot handle. Callers must surface those errors
   * instead of resolving (see `checkForSchemaErrors`); `resolveEnvValues()` guards on it.
   */
  configItemsProcessed = false;

  // -- Cache --
  /** @internal cache store instance, initialized during loading */
  _cacheStore?: import('../../lib/cache/cache-store').CacheStoreLike;
  /** @internal cache mode selected from CLI/loader auto policy */
  _cacheMode: 'auto' | 'memory' | 'disk' | 'disabled' = 'auto';
  /** @internal --clear-cache flag: clear cache then resolve + rewrite */
  _clearCacheMode = false;
  /** @internal --skip-cache flag: skip cache entirely */
  _skipCacheMode = false;

  /** root data source (.env.schema) */
  rootDataSource?: EnvGraphDataSource;

  /** place to store process.env overrides */
  overrideValues: Record<string, string | undefined> = {};
  /**
   * Resolving for a freeze: a required `@dynamic=boot` item may be unset, since its value
   * arrives at boot (see ConfigItem.checkRequiredWhenEmpty). Set before resolution.
   */
  deferBootRequired = false;

  /**
   * Proxy-child resolution view: when a graph is loaded inside a `varlock proxy`
   * session, each sensitive item is forced to a placeholder (or omitted) at
   * resolution time so re-resolving the schema can never surface the real value.
   * Set by `load-graph` from the active session's record. The real values were
   * already validated by the proxy daemon, so these short-circuit coerce/validate
   * and the required check. Empty/undefined outside a proxied context.
   */
  proxyResolutionView?: ProxyResolutionView;

  /** config item key of env flag (toggles env-specific data sources enabled) */
  envFlagKey?: string;
  /** graph-level fallback value for environment flag */
  envFlagFallback?: string;

  configSchema: Record<string, ConfigItem> = {};


  /**
   * Tracks directory/file paths that have already been loaded as imports.
   * Maps each import path to the data source that was created for it.
   * Used to prevent diamond-dependency re-imports (same schema imported via multiple paths),
   * which would otherwise cause plugin init decorators to run multiple times.
   */
  private _loadedImportPaths = new Map<string, EnvGraphDataSource>();

  /** Returns the existing source for a path if already loaded, or undefined */
  getLoadedImportSource(importPath: string): EnvGraphDataSource | undefined {
    return this._loadedImportPaths.get(importPath);
  }

  /** Records the data source that was created for an import path */
  recordLoadedImportPath(importPath: string, dataSource: EnvGraphDataSource) {
    this._loadedImportPaths.set(importPath, dataSource);
  }

  /**
   * Stack of sources whose imports are currently being processed (an ancestor chain).
   * Used to detect circular imports: a path that re-enters while still on the stack is a cycle.
   * Unlike `_loadedImportPaths` (recorded only after a child fully loads, for diamond dedup),
   * this is recorded *before* descending, so a true cycle is caught before it recurses forever.
   */
  private _importProcessingStack: Array<string> = [];

  /**
   * Mark a source as being processed for imports.
   * Returns the cycle chain (including the repeated entry) if `key` is already on the stack,
   * otherwise pushes it and returns undefined.
   */
  beginImportProcessing(key: string): Array<string> | undefined {
    const existingIndex = this._importProcessingStack.indexOf(key);
    if (existingIndex !== -1) {
      return [...this._importProcessingStack.slice(existingIndex), key];
    }
    this._importProcessingStack.push(key);
    return undefined;
  }

  /** Pop a source off the import-processing stack once its imports are done. */
  endImportProcessing(key: string) {
    const index = this._importProcessingStack.lastIndexOf(key);
    if (index !== -1) this._importProcessingStack.splice(index, 1);
  }

  /**
   * Register ConfigItems for keys visible through an alias import (the same source imported
   * again from another location) that may not have been registered when the original loaded.
   * The alias sits in the tree at the new import site, so its import chain (its own filter
   * plus every filter above it) decides visibility, exactly like a first-time import.
   */
  registerItemsForImport(alias: ImportAliasSource) {
    for (const s of this._getDescendants(alias.original)) {
      for (const itemKey of _.keys(s.configItemDefs)) {
        if (!alias.isKeyImported(itemKey)) continue;
        this.configSchema[itemKey] ??= new ConfigItem(this, itemKey);
      }
    }
  }

  /** Get a data source and all its descendants (DFS) */
  private _getDescendants(source: EnvGraphDataSource): Array<EnvGraphDataSource> {
    const result: Array<EnvGraphDataSource> = [source];
    for (const child of source.children) {
      result.push(...this._getDescendants(child));
    }
    return result;
  }

  /**
   * Absolute paths this load checked for and did not find: auto-load candidates
   * (`.env.local`, `.env.<env>`, ...) and `allowMissing` imports. Serialized so a
   * consumer can tell when a file a fresh load would pick up has been created.
   */
  absentSourcePaths = new Set<string>();
  recordAbsentSourcePath(fullPath: string) {
    this.absentSourcePaths.add(fullPath);
  }

  /** virtual imports for testing */
  virtualImports?: Record<string, string>;
  setVirtualImports(basePath: string, files: Record<string, string>) {
    this.virtualImports = {};
    for (const [fileName, fileContents] of Object.entries(files)) {
      this.virtualImports[path.join(basePath, fileName)] = fileContents;
    }
  }


  get sortedDataSources() {
    function getSourceAndChildren(s: EnvGraphDataSource): Array<EnvGraphDataSource> {
      return [s, ...s.children ? s.children.flatMap(getSourceAndChildren) : []];
    }
    return this.rootDataSource ? getSourceAndChildren(this.rootDataSource) : [];
  }

  /**
   * Precedence-ordered list of definition sources, used by ConfigItem.defs.
   *
   * Unlike `sortedDataSources` (which contains each real source exactly once),
   * this list can contain the same source multiple times at different positions
   * when it's imported from multiple locations (diamond dependency). Each entry
   * carries its own import filter for that specific import context.
   *
   * Built from `sortedDataSources` by expanding `ImportAliasSource` nodes into
   * the original source's full subtree at the alias's precedence position.
   */
  get sortedDefinitionSources(): Array<DefinitionSourceEntry> {
    const result: Array<DefinitionSourceEntry> = [];

    for (const source of this.sortedDataSources) {
      if (source instanceof ImportAliasSource) {
        // Alias: expand to the original source's subtree at this position, applying the
        // alias node's import chain (its own filter + the importing context) for visibility.
        for (const descendant of this._getDescendants(source.original)) {
          result.push({ source: descendant, filterNode: source });
        }
      } else {
        result.push({ source, filterNode: source });
      }
    }

    return result;
  }

  registeredResolverFunctions: Record<string, ResolverChildClass> = {};
  registerResolver(resolverClass: ResolverChildClass) {
    // because its a class, we can't use `name`
    const fnName = resolverClass.fnName;
    if (fnName in this.registeredResolverFunctions) {
      throw new SchemaError(`Resolver ${fnName} already registered`);
    }
    this.registeredResolverFunctions[fnName] = resolverClass;
  }

  dataTypesRegistry: Record<string, EnvGraphDataTypeFactory> = {};
  registerDataType(factory: EnvGraphDataTypeFactory) {
    const name = factory.dataTypeName;
    if (name in this.dataTypesRegistry) {
      throw new SchemaError(`Data type "${name}" already registered`);
    }
    this.dataTypesRegistry[factory.dataTypeName] = factory;
  }

  // `generate[A-Z]*` root decorator names are reserved for code generators (registered via
  // registerCodeGenerator), giving a bidirectional guarantee: a `@generate*` root decorator always
  // writes generated output. Scoped to root decorators only (a code generator can never be an item
  // decorator) and to the camelCase `generate` prefix (so names like `@generatedBy` stay usable).
  private static RESERVED_GENERATE_PREFIX = /^generate[A-Z]/;

  // item and root decorators share one `@name` syntax, so a cross-registry duplicate is
  // rejected as an accidental collision — it would otherwise be shadowed by placement
  // validation. The exception is an INTENTIONAL dual placement (`@proxy`: detached rules in
  // the header + attached rules on an item), which both defs must opt into via
  // `allowDualPlacement`; `_validateDecoratorPlacement` then routes each use to the right def.
  itemDecoratorsRegistry: Record<string, ItemDecoratorDef> = {};
  registerItemDecorator(decoratorDef: ItemDecoratorDef) {
    const name = decoratorDef.name;
    if (name in this.itemDecoratorsRegistry) {
      throw new SchemaError(`Item decorator "${name}" already registered`);
    }
    const rootDec = this.rootDecoratorsRegistry[name];
    if (rootDec && !(decoratorDef.allowDualPlacement && rootDec.allowDualPlacement)) {
      throw new SchemaError(`Item decorator "${name}" conflicts with a root decorator of the same name`);
    }
    this.itemDecoratorsRegistry[decoratorDef.name] = decoratorDef;
  }

  /**
   * Registered proxy request-transform schemes: built-ins seeded at
   * construction, plugins add more via `registerProxyTransformScheme`. Each
   * entry carries the option specs (validation, item roles) and the transform fn.
   */
  proxyTransformSchemes: Record<string, ProxyTransformSchemeDef> = {};
  registerProxyTransformScheme(name: string, def: ProxyTransformSchemeDef) {
    if (name in this.proxyTransformSchemes) {
      throw new SchemaError(`Proxy transform scheme "${name}" already registered`);
    }
    this.proxyTransformSchemes[name] = def;
  }

  /** Spec-only view of the scheme registry (what validation needs). */
  getProxyTransformSchemeSpecs() {
    return this.proxyTransformSchemes;
  }

  rootDecoratorsRegistry: Record<string, RootDecoratorDef> = {};
  registerRootDecorator(decoratorDef: RootDecoratorDef) {
    const name = decoratorDef.name;
    if (EnvGraph.RESERVED_GENERATE_PREFIX.test(name)) {
      throw new SchemaError(`Root decorator "${name}" — "generate*" names are reserved for code generators (use registerCodeGenerator)`);
    }
    if (name in this.rootDecoratorsRegistry) {
      throw new SchemaError(`Root decorator "${name}" already registered`);
    }
    const itemDec = this.itemDecoratorsRegistry[name];
    if (itemDec && !(decoratorDef.allowDualPlacement && itemDec.allowDualPlacement)) {
      throw new SchemaError(`Root decorator "${name}" conflicts with an item decorator of the same name`);
    }
    this.rootDecoratorsRegistry[decoratorDef.name] = decoratorDef;
  }

  /** Registered code generators, keyed by the root decorator name that triggers them. */
  codeGeneratorsRegistry: Record<string, CodeGeneratorDef> = {};

  /** icon SVGs bundled by plugins (`plugin.bundledIcons`), keyed by iconify name */
  bundledIcons: Record<string, string> = {};
  registerCodeGenerator(generatorDef: CodeGeneratorDef) {
    const name = generatorDef.decoratorName;
    // code-gen decorators must be `@generate*` — a consistent, self-documenting convention that
    // separates them from behavior decorators (@cache, @import, ...) and avoids accidental collisions
    if (!EnvGraph.RESERVED_GENERATE_PREFIX.test(name)) {
      throw new SchemaError(`Code generator decorator names must match "generate[A-Z]..." (got "${name}")`);
    }
    if (name in this.codeGeneratorsRegistry) {
      throw new SchemaError(`Code generator "${name}" already registered`);
    }
    if (name in this.itemDecoratorsRegistry) {
      throw new SchemaError(`Code generator "${name}" conflicts with an item decorator of the same name`);
    }
    // ensure a root decorator exists for this generator (plugins get one for free).
    // insert directly — registerRootDecorator reserves the `generate` prefix for exactly this path.
    this.rootDecoratorsRegistry[name] ??= { name, isFunction: true };
    this.codeGeneratorsRegistry[name] = generatorDef;
  }

  constructor() {
    // register base data types (string, number, boolean, etc)
    for (const dataType of BaseDataTypes) {
      this.registerDataType(dataType);
    }
    for (const [alias, name] of Object.entries(DEPRECATED_DATA_TYPE_ALIASES)) {
      this.dataTypesRegistry[alias] = this.dataTypesRegistry[name];
    }
    // register base resolvers (concat, ref, exec, etc)
    for (const resolverClass of BaseResolvers) {
      this.registerResolver(resolverClass);
    }
    // base root decorators (envFlag, generateTypes, import, etc)
    for (const rootDec of builtInRootDecorators) {
      this.registerRootDecorator(rootDec);
    }
    // base item decorators (required, sensitive, docs, etc)
    for (const itemDec of builtInItemDecorators) {
      this.registerItemDecorator(itemDec);
    }
    // base code generators (ts/py/rs/go/php + deprecated generateTypes alias)
    // registered via the same API plugins use
    for (const codeGen of builtInCodeGenerators) {
      this.registerCodeGenerator(codeGen);
    }
    // built-in proxy transform schemes (hmac); plugins register more
    for (const [schemeName, schemeDef] of Object.entries(BUILT_IN_TRANSFORM_SCHEMES)) {
      this.registerProxyTransformScheme(schemeName, schemeDef);
    }

    this.overrideValues = originalProcessEnv;
  }

  /**
   * Override for process.env used by builtin var detection.
   * When set, builtin vars use this instead of the real process.env.
   * Primarily useful for testing.
   */
  processEnvOverride?: Record<string, string | undefined>;

  /** Cached CI env info, computed lazily from processEnvOverride or real process.env */
  private _cachedCiEnv?: CiEnvInfo;
  get ciEnvInfo(): CiEnvInfo {
    this._cachedCiEnv ??= getCiEnv(this.processEnvOverride ?? process.env);
    return this._cachedCiEnv;
  }

  /** The process env record used for builtin var detection */
  get processEnvForBuiltins(): Record<string, string | undefined> {
    return this.processEnvOverride ?? process.env;
  }

  /**
   * Register a builtin VARLOCK_* variable.
   * Attaches an internal def with the builtin resolver so it flows through the normal pipeline.
   * If the item already exists (user-defined), the internal def is added as a fallback.
   */
  registerBuiltinVar(key: string) {
    const builtinDef = BUILTIN_VARS[key];
    if (!builtinDef) throw new Error(`Unknown builtin var: ${key}`);

    let item = this.configSchema[key];

    // Already has builtin def attached — nothing to do
    if (item?._internalDefs.length) return;

    // Need to capture `this` (the graph) for the resolver closure
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const graph = this;

    // Create the resolver for this builtin var
    const builtinType = builtinDef.type || 'string';
    const BuiltinVarResolver = createResolver({
      name: `\0builtin:${key}`,
      description: builtinDef.description,
      // Advertise the builtin's declared type so that if the item gets a
      // process() call (e.g. when registered early via a root-decorator
      // reference), config-item type inference preserves it instead of
      // defaulting back to 'string' — which would stringify a boolean/number
      // builtin (e.g. VARLOCK_IS_CI false -> "false", breaking not()/if()).
      inferredType: builtinType,
      async resolve() {
        const builtinItem = graph.configSchema[key];
        if (builtinItem) {
          builtinItem._builtinUsageWarning = builtinDef.usageWarning?.(graph.ciEnvInfo, graph.processEnvForBuiltins);
        }
        return builtinDef.resolver(graph.ciEnvInfo, graph.processEnvForBuiltins);
      },
    });

    if (!item) {
      // No user definition — create the item from scratch
      item = new ConfigItem(this, key);
      // Pre-set defaults — builtins are optional and public.
      // processRequired/processSensitive will not override these since the
      // internal def has no decorators and no source with root-level defaults.
      item._isRequired = false;
      item._isSensitive = false;
      item._isDynamic = false;
      // Set dataType directly since registerBuiltinVar is called synchronously
      // during resolver processing, and the item may not get a process() call
      // from the finishLoad loop (for...in doesn't reliably visit new keys).
      const dataTypeFactory = this.dataTypesRegistry[builtinType] ?? this.dataTypesRegistry.string;
      item.dataType = dataTypeFactory();
      this.configSchema[key] = item;
    }

    item.isBuiltin = true;

    // Attach an internal def with description and resolver.
    // For user-defined items, this sits at lowest priority in defs —
    // the builtin resolver acts as a fallback when no explicit value is set.
    item._internalDefs.push({
      itemDef: {
        description: builtinDef.description,
        parsedValue: undefined,
        resolver: new BuiltinVarResolver([], undefined, undefined),
      },
    });
  }

  async setRootDataSource(source: EnvGraphDataSource) {
    if (this.rootDataSource) throw new Error('root data source already set');
    this.rootDataSource = source;
    source.graph = this;
    await source.finishInit();
    // Process imports on the root source itself.
    // For DirectoryDataSource this is a no-op (containers have no import decorators);
    // its children's imports are handled internally in _finishInit().
    // For standalone file sources, this processes their imports now.
    await source._processImports();
  }

  async finishLoad() {
    // bail early if we already have issues
    for (const source of this.sortedDataSources) {
      if (!source.isValid) return;
    }
    for (const plugin of this.plugins) {
      if (plugin.loadingError) return;
    }

    // Attach builtin defs to any user-defined VARLOCK_* items
    // (they may have been defined directly without a $VARLOCK_* reference)
    for (const key in this.configSchema) {
      if (isBuiltinVar(key)) this.registerBuiltinVar(key);
    }

    // Warn about items defined with varlock's reserved _VARLOCK_ prefix. These keys are
    // excluded from the injected env blob and generated types, so a user-defined one is
    // almost certainly a mistake (or a typo'd internal var that won't behave as expected).
    for (const source of this.sortedDataSources) {
      if (source.disabled) continue;
      for (const itemKey of Object.keys(source.configItemDefs)) {
        if (isVarlockReservedKey(itemKey)) {
          source._errors.push(new SchemaError(
            itemKey.startsWith('_')
              ? `"${itemKey}" uses varlock's reserved _VARLOCK_ prefix`
              : `"${itemKey}" is reserved: it is an alias for varlock's _${itemKey} setting`,
            {
              isWarning: true,
              tip: 'Keys starting with _VARLOCK_ (and their underscore-free aliases like VARLOCK_ENV_KEY) are reserved for configuring varlock itself and are excluded from the injected env and generated types. Rename this item unless that exclusion is intended.',
            },
          ));
        }
      }
    }

    // process root decorators
    let hasErrors = false;
    for (const source of this.sortedDataSources) {
      if (source.disabled) continue;
      for (const decInstance of source.rootDecorators) {
        await decInstance.process();
        if (decInstance.schemaErrors.some((e) => !e.isWarning)) hasErrors = true;
      }
    }

    // apply global cache policy early so plugin modules see the final setting
    // when @plugin decorators execute below.
    const cacheDec = this.getRootDec('cache');
    if (cacheDec) {
      // @cache is resolved before config items, so any refs in its value
      // (e.g. if($USE_CACHE, "memory", "disabled")) must be early-resolved first,
      // same as @disable does in finishInit. A missing ref is surfaced by the
      // resolver itself when the decorator resolves below.
      if (cacheDec.decValueResolver) {
        for (const depKey of cacheDec.decValueResolver.deps) {
          const depItem = this.configSchema[depKey];
          if (depItem) await depItem.earlyResolve();
        }
      }
      const cacheSetting = await cacheDec.resolve();
      let cacheMode: 'auto' | 'memory' | 'disk' | 'disabled' = 'auto';
      if (cacheSetting === 'auto' || cacheSetting === 'memory' || cacheSetting === 'disk' || cacheSetting === 'disabled') {
        cacheMode = cacheSetting;
      } else if (cacheSetting !== undefined && !cacheDec.schemaErrors.some((e) => !e.isWarning)) {
        // dynamic values are validated here (static ones already failed in process());
        // undefined (e.g. forEnv with no match) falls back to auto
        cacheDec._errors.push(new SchemaError(
          `@cache resolved to an invalid value (${JSON.stringify(cacheSetting)}) — must be one of: "auto", "memory", "disk", "disabled"`,
        ));
      }
      if (cacheMode === 'disabled') {
        this._cacheMode = 'disabled';
        this._skipCacheMode = true;
        this._cacheStore = undefined;
      } else if (!this._skipCacheMode) {
        const { CacheStore, InMemoryCacheStore } = await import('../../lib/cache');
        if (cacheMode === 'memory') {
          this._cacheMode = 'memory';
          this._cacheStore = new InMemoryCacheStore();
        } else if (cacheMode === 'disk') {
          // explicit disk mode overrides the auto policy's safety fallback — allowed, but warn
          const localEncrypt = await import('../../lib/local-encrypt');
          const { createEnvKeyCacheStore, getCacheEnvKey } = await import('../../lib/cache');
          const envKey = getCacheEnvKey(this.processEnvOverride ?? process.env);
          const backendIsFile = localEncrypt.getBackendType().type === 'file';

          let diskStore: import('../../lib/cache/cache-store').CacheStoreLike | undefined;
          if (backendIsFile && envKey) {
            // env-provided key beats the file fallback — the key never touches disk
            try {
              diskStore = createEnvKeyCacheStore(envKey);
            } catch (err) {
              cacheDec._errors.push(new SchemaError(
                `_VARLOCK_CACHE_KEY is set but invalid (${err instanceof Error ? err.message : err}) — falling back to file-based encryption`,
                { isWarning: true },
              ));
            }
          }
          if (!diskStore) {
            if (backendIsFile) {
              cacheDec._errors.push(new SchemaError(
                '@cache=disk with the file-based encryption fallback stores the decryption key on the same disk as the cache — encrypted values are only obfuscated',
                { isWarning: true },
              ));
            } else if (this.ciEnvInfo.isCI) {
              cacheDec._errors.push(new SchemaError(
                '@cache=disk in CI persists encrypted values on the runner disk — make sure the runner is ephemeral or this is intended',
                { isWarning: true },
              ));
            }
            diskStore = new CacheStore();
          }
          this._cacheMode = 'disk';
          this._cacheStore = diskStore;
        } else if (cacheMode === 'auto') {
          if (!this._cacheStore) {
            if (this._cacheMode === 'memory') this._cacheStore = new InMemoryCacheStore();
            else if (this._cacheMode === 'disk') this._cacheStore = new CacheStore();
          }
        }
      }
    } else if (this._skipCacheMode) {
      this._cacheStore = undefined;
    }

    // re-propagate the final store to plugins (their accessors read it lazily) -
    // they were installed during finishInit, before the @cache policy above was
    // applied, so without this they would keep using the loader's initial store
    for (const plugin of this.plugins) {
      plugin._cacheStore = this._cacheStore;
    }

    // check declared standardVars against the environment
    // (runs after root decorator processing so decValueResolver.deps is available)
    for (const plugin of this.plugins) {
      plugin._checkStandardVars(this);
    }

    // process config items
    // checks decorators, sets data type, checks resolver args, adds deps
    for (const itemKey in this.configSchema) {
      const item = this.configSchema[itemKey];
      await item.process();
      if (item.errors.some((e) => !e.isWarning)) hasErrors = true;
    }
    this.configItemsProcessed = true;

    // check for cycles in resolver dependencies. This runs even when another item already has an error:
    // an item on an unmarked cycle waits on itself forever when values are resolved
    const cycles = findGraphCycles(this.graphAdjacencyList);
    for (const cycleItemKeys of cycles) {
      for (const itemKey of cycleItemKeys) {
        const item = this.configSchema[itemKey];
        item._schemaErrors.push(
          new SchemaError(
            cycleItemKeys.length === 1
              ? 'Item cannot have dependency on itself'
              : `Dependency cycle detected: (${cycleItemKeys.join(', ')})`,
          ),
        );
      }
    }

    if (hasErrors) return;
    this.checkBootDynamicItems();

    // now execute all root decorators
    for (const source of this.sortedDataSources) {
      if (source.disabled) continue;
      for (const decInstance of source.rootDecorators) {
        if (!decInstance.decValueResolver) continue; // no resolver = errored during process()
        // the items named in the decorator args (e.g. `@initAws(profile=$AWS_PROFILE)`) may
        // themselves depend on other items, so we must resolve the full transitive closure -
        // resolveEnvValues() skips any item whose deps are not in the set it was given
        const deps = this.expandKeysWithTransitiveDeps(decInstance.decValueResolver.deps);
        await this.resolveEnvValues([...deps]);
        try {
          await decInstance.execute();
        } catch (err) {
          // prefer the error's own location (e.g. from a nested resolver) over the decorator's
          const errLocation = (err as any).more?.location
            || getErrorLocation(source, decInstance.parsedDecorator);
          decInstance._errors.push(new ResolutionError(
            err as Error,
            {
              severity: 'fatal',
              location: errLocation,
              ...((err as any).tip && { tip: (err as any).tip }),
            },
          ));
        }
      }
    }

    // maybe should be part of a _resolve all root decorators_ step?
    const redactDec = this.getRedactRootDec();
    if (redactDec) {
      const redactSetting = parseRedactSetting(await redactDec.resolve(), redactDec.name);
      // static values already failed in process(); this catches dynamic ones
      if ('error' in redactSetting) redactDec._errors.push(new SchemaError(redactSetting.error));
    }
    await this.getRootDec('preventLeaks')?.resolve();
    await this.getRootDec('encryptInjectedEnv')?.resolve();
    await this.getRootDec('disableProcessEnvInjection')?.resolve();
    await this.getRootDec('injectUndefinedAsEmpty')?.resolve();
    await this.getRootDec('proxyConfig')?.resolve();
    await Promise.all(this.getRootDecFns('proxy').map(async (d) => d.resolve()));

    // root decorator execute() errors are recorded after their deps resolved, so the
    // scrub at the end of resolveEnvValues() has not seen them yet
    this.scrubSensitiveValuesFromErrors();
  }

  /**
   * The schema rules for `@dynamic=boot` items, in one place. A boot value can change when each
   * instance starts, so:
   *  - nothing may reference a boot item, not even another boot item or a root decorator
   *    (`@currentEnv`, `@disable`, `@import`, `@cache`, `@redactLogs`, plugin init): whatever
   *    references it would keep the freeze-time value while the boot item takes a new one
   *  - its type must be one a frozen env can record and check at boot without the schema
   *  - it cannot be `@internal`, which is never handed to the app
   *
   * Errors on every load (not just under `varlock freeze`), so a schema is equally valid
   * whether or not it is ever frozen. Uses the same dependency list as the cycle check, so
   * decorator-function references (`@required=eq($PORT, ...)`) count as well as values. Only
   * structural because `boot` must be written literally (see ConfigItem.isBootDynamic).
   */
  private checkBootDynamicItems() {
    const bootKeys = new Set(_.keys(this.configSchema).filter((k) => this.configSchema[k].isBootDynamic));
    if (!bootKeys.size) return;

    // the current-env item selects which env files load at all, so it is bound before anything else
    const envFlagKey = this.rootDataSource?.envFlagKey;
    if (envFlagKey && bootKeys.has(envFlagKey)) {
      this.configSchema[envFlagKey]._schemaErrors.push(new SchemaError(
        `${envFlagKey} selects the current environment (@currentEnv), so it cannot be @dynamic=boot`,
        { tip: 'The environment must be fixed before boot. Remove @dynamic=boot from this item.' },
      ));
    }

    for (const bootKey of bootKeys) {
      const item = this.configSchema[bootKey];
      const typeProblem = getBootDataTypeProblem(item.dataType, { hasComputedType: item.hasComputedType });
      if (typeProblem) {
        item._schemaErrors.push(new SchemaError(
          `${bootKey} is @dynamic=boot, but ${typeProblem}`,
          { tip: 'A boot value is checked at boot without the schema, so it needs a built-in, non-composite type with plain settings. Use one, or remove @dynamic=boot.' },
        ));
      }
      if (item.isInternal) {
        item._schemaErrors.push(new SchemaError(
          `${bootKey} is @internal, so it cannot be @dynamic=boot`,
          { tip: 'Internal items are never handed to the app, so there is nothing to supply at boot. Remove one of the two.' },
        ));
      }
    }

    const staleTip = (referrer: string, depList: string) => (
      `Derive ${referrer} from ${depList} in your app code at boot, or remove @dynamic=boot from ${depList}`
    );
    const adjList = this.graphAdjacencyList;
    for (const itemKey in this.configSchema) {
      const bootDeps = getTransitiveDeps(itemKey, adjList).filter((k) => bootKeys.has(k));
      if (!bootDeps.length) continue;
      const depList = bootDeps.join(', ');
      this.configSchema[itemKey]._schemaErrors.push(new SchemaError(
        `${itemKey} depends on ${depList}, which ${bootDeps.length === 1 ? 'is' : 'are'} @dynamic=boot, so its value could go stale at boot`,
        { tip: staleTip(itemKey, depList) },
      ));
    }
    // every source, including disabled ones: `@disable=$BOOT` is itself such a reference
    for (const source of this.sortedDataSources) {
      for (const decInstance of source.rootDecorators) {
        const directDeps = decInstance.decValueResolver?.deps ?? [];
        if (!directDeps.length) continue;
        const bootDeps = [...this.expandKeysWithTransitiveDeps(directDeps)].filter((k) => bootKeys.has(k));
        if (!bootDeps.length) continue;
        const depList = bootDeps.join(', ');
        decInstance._errors.push(new SchemaError(
          `@${decInstance.name} depends on ${depList}, which ${bootDeps.length === 1 ? 'is' : 'are'} @dynamic=boot, but root decorators are settled before boot`,
          { tip: `Reference a value that is fixed before boot instead, or remove @dynamic=boot from ${depList}` },
        ));
      }
    }
  }

  get graphAdjacencyList() {
    const adjList: GraphAdjacencyList = {};
    for (const itemKey in this.configSchema) {
      const item = this.configSchema[itemKey];
      adjList[itemKey] = item.dependencyKeys;
    }
    return adjList;
  }

  async resolveEnvValues(keys?: Array<string>): Promise<void> {
    // A graph whose load bailed early has untyped items, and resolving them trips invariant
    // checks deep inside ConfigItem.resolve(). Callers are expected to report the loading
    // errors and stop before getting here (see checkForSchemaErrors) - this is a guard against
    // a call site that forgot to, so it fails loudly instead of somewhere far less obvious.
    if (!this.configItemsProcessed) {
      throw new Error('cannot resolve values - env graph failed to load (check for schema errors first)');
    }

    const keysToResolve = keys ?? _.keys(this.configSchema);
    if (!keysToResolve.length) return;

    const adjList = _.pick(this.graphAdjacencyList, keysToResolve);
    const reverseAdjList: Record<string, Array<string>> = {};
    for (const itemKey in adjList) {
      const itemDeps = adjList[itemKey];
      for (const dep of itemDeps) {
        reverseAdjList[dep] ??= [];
        reverseAdjList[dep].push(itemKey);
      }
    }

    // obj tracking items left to resolve and if we've started resolving them
    // - true = in progress
    // - false = not yet started
    // - items are removed when completed
    const itemsToResolveStatus = _.fromPairs(keysToResolve.map((key) => [key, false]));
    // kept as a counter, because counting the object's keys after every item is O(n^2)
    let itemsRemaining = Object.keys(itemsToResolveStatus).length;

    // code is a bit awkward here because we are resolving items in parallel
    // and need to continue resolving dependent items as each finishes

    const deferred = new Promise<void>((resolve, reject) => {
      const markItemCompleted = (itemKey: string) => {
        if (itemKey in itemsToResolveStatus) {
          delete itemsToResolveStatus[itemKey];
          itemsRemaining--;
        }
        if (reverseAdjList[itemKey]) {
          // eslint-disable-next-line no-use-before-define
          reverseAdjList[itemKey].forEach((depKey) => startResolveItem(depKey));
        }
        if (itemsRemaining === 0) resolve();
      };

      const resolveItem = async (itemKey: string) => {
        // due to cycles and how we attempt items when each of their deps finishes
        // we may arrive hit this multiple times for an item, so we need to bail in some cases

        // true means items is already in progress, not present means it has been resolved
        if (itemsToResolveStatus[itemKey] !== false) return;

        const item = this.configSchema[itemKey];

        // if item has real errors (not just warnings), we are done - skip resolution
        if (item.errors.some((e) => !e.isWarning)) {
          markItemCompleted(itemKey);
          return;
        }

        for (const depKey of adjList[itemKey] || []) {
          const depItem = this.configSchema[depKey];
          // if a dependency is invalid, we mark the item as invalid too
          if (depItem.validationState === 'error') {
            item.resolutionError = new ResolutionError(`Dependency ${depKey} is invalid`);
            markItemCompleted(itemKey);
            return;
          // if any dependency is not yet resolved, we need to wait for it
          } else if (depKey in itemsToResolveStatus) {
            return;
          }
        }

        // mark item as beginning to actually resolve
        itemsToResolveStatus[itemKey] = true; // true means in progress
        // tracked globally so the CLI can name items whose resolver never settles (see cli-executable)
        markItemResolutionStarted(itemKey);
        try {
          await runWithResolutionContext({
            cacheStore: this._cacheStore,
            skipCache: this._skipCacheMode,
            cacheHits: [],
            currentItem: item,
          }, async () => {
            await item.resolve();
            const ctx = getResolutionContext();
            if (ctx?.cacheHits.length) {
              item._cacheHits = ctx.cacheHits;
            }
          });
        } finally {
          markItemResolutionFinished(itemKey);
        }
        markItemCompleted(itemKey);
      };

      // resolveItem() is deliberately not awaited - items resolve in parallel and each one
      // completing kicks off its dependents. Route any unexpected throw to reject() so it
      // surfaces here; otherwise it becomes an unhandledRejection and `deferred` never settles,
      // hanging the caller forever.
      function startResolveItem(itemKey: string) {
        resolveItem(itemKey).catch(reject);
      }

      for (const itemKey in this.configSchema) {
        startResolveItem(itemKey);
      }
    });
    await deferred;
    this.checkForSensitiveValuesInsideNonSensitiveOnes();
    this.scrubSensitiveValuesFromErrors();
  }

  /**
   * Every resolved sensitive string that runtime redaction would register.
   * Mirrors what resetRedactionMap registers: every string leaf, plus the serialized
   * form of a composite - so an array(number) with no redactable leaves still has its
   * joined "3000,3001" in the map. Values below MIN_SENSITIVE_VALUE_LENGTH are skipped.
   */
  private collectRedactableSensitiveStrings(): Array<{ key: string, str: string }> {
    const sensitiveStrings: Array<{ key: string, str: string }> = [];
    for (const itemKey in this.configSchema) {
      const item = this.configSchema[itemKey];
      if (!item.isSensitive) continue;
      const candidates = collectLeaves(item.resolvedValue).redactable;
      if (typeof item.resolvedValue === 'object' && item.resolvedValue !== null && item.resolvedEnvStringValue) {
        candidates.push(item.resolvedEnvStringValue);
      }
      for (const str of candidates) {
        if (str.length >= MIN_SENSITIVE_VALUE_LENGTH) sensitiveStrings.push({ key: itemKey, str });
      }
    }
    return sensitiveStrings;
  }

  /**
   * Redact resolved sensitive values from errors raised while resolving.
   *
   * Resolver and root decorator errors are where plugins forward text from an underlying
   * library, and that text can echo a credential back (e.g. Node's fetch rejecting a
   * malformed auth header prints the whole header value). Those messages are printed to
   * the terminal and CI logs and included in json output, so rather than rely on every
   * plugin to sanitize its own errors, scrub them here once values are known.
   *
   * Only ResolutionErrors are scrubbed: schema and validation diagnostics are written by
   * varlock itself and may name a value on purpose (e.g. the guessed VARLOCK_ENV warning).
   * The same values runtime redaction masks are scrubbed (see collectRedactableSensitiveStrings).
   * Safe to call repeatedly.
   */
  scrubSensitiveValuesFromErrors() {
    const sensitiveStrings = this.collectRedactableSensitiveStrings().map(({ str }) => str);
    if (!sensitiveStrings.length) return;
    const resolutionErrors = new Set<Error>();
    for (const source of this.sortedDataSources) {
      for (const dec of source.rootDecorators) {
        for (const err of dec._errors) {
          if (err instanceof ResolutionError) resolutionErrors.add(err);
        }
      }
    }
    for (const itemKey in this.configSchema) {
      const resErr = this.configSchema[itemKey].resolutionError;
      if (resErr) resolutionErrors.add(resErr);
    }
    for (const err of resolutionErrors) scrubSensitiveStringsFromError(err, sensitiveStrings);
  }

  /**
   * A sensitive value that also appears inside a non-sensitive one, reported on the
   * public item since marking it sensitive is usually the fix.
   *
   * Two problems, and the length of the match picks which advice to give. A long value is
   * a real secret being carried into logs, generated types and client bundles, where none
   * of the sensitive item's protections apply. A short one is more likely a collision
   * than a leak, but that collision is what makes redaction rewrite the public value
   * everywhere it legitimately appears - and unlike the generic short-value warning, it
   * is confirmed rather than hypothetical, so it is worth saying even where
   * `allowShortValue` silenced that.
   *
   * A warning for now, an error in a breaking release: this is the only rule that depends
   * on how two resolved values relate, so as a hard failure it could pass locally and
   * fail in CI.
   *
   * Only what redaction actually registers is matched: string leaves, plus a composite's
   * serialized form. So an inherited-sensitive scalar `PORT=3000` inside a public URL is
   * not a collision (a bare number is never in the map, and already carries its own
   * diagnostic), but a sensitive `PORTS=[3000,3001]` inside a public `3000,3001` is.
   * Values below MIN_SENSITIVE_VALUE_LENGTH are skipped, since they already fail on
   * their own.
   */
  private checkForSensitiveValuesInsideNonSensitiveOnes() {
    const sensitiveStrings = this.collectRedactableSensitiveStrings();
    if (!sensitiveStrings.length) return;

    for (const itemKey in this.configSchema) {
      const item = this.configSchema[itemKey];
      if (item.isSensitive) continue;
      // every leaf on this side, since a secret can be embedded in the text of any of them,
      // plus a composite's serialized form - that string is what actually gets injected
      // and printed, so it is what redaction would rewrite
      const { redactable, unredactable } = collectLeaves(item.resolvedValue);
      const publicStrings = [...redactable, ...unredactable];
      if (typeof item.resolvedValue === 'object' && item.resolvedValue !== null && item.resolvedEnvStringValue) {
        publicStrings.push(item.resolvedEnvStringValue);
      }
      if (!publicStrings.length) continue;
      const matches = sensitiveStrings.filter(
        ({ key, str }) => key !== itemKey && publicStrings.some((pub) => pub.includes(str)),
      );
      for (const sensitiveKey of _.uniq(matches.map(({ key }) => key))) {
        // a long match is a secret genuinely carried into public output; a short one is a
        // confirmed redaction collision. Same severity for now, different advice.
        const isRealSecret = matches.some(
          ({ key, str }) => key === sensitiveKey && str.length >= SHORT_SENSITIVE_VALUE_LENGTH,
        );
        const message = `Value contains the sensitive value of ${sensitiveKey}`;
        // resolveEnvValues may run more than once (e.g. filtered resolution then a full
        // pass), and items are only reset on an explicit reset - so do not re-add
        if (item.validationErrors?.some((e) => e.message === message)) continue;
        item.validationErrors = [
          ...(item.validationErrors ?? []),
          new ValidationError(message, {
            severity: 'warning',
            tip: isRealSecret
              ? `This item is not sensitive, so its value is exposed in logs, generated types, and client bundles - which exposes ${sensitiveKey} along with it.\nMark this item \`@sensitive\`, or build it from a reference so the secret part stays separate.`
              : `Redacting ${sensitiveKey} will rewrite this value everywhere it appears in logs and proxied responses.\nMark ${sensitiveKey} \`@sensitive=false\` if it is not really a secret, or build this value from a reference so the two do not overlap.`,
          }),
        ];
      }
    }
  }

  async resolveItemWithDeps(key: string): Promise<void> {
    // The graphAdjacencyList includes deps from both value resolvers and item decorator
    // resolvers (e.g. @required($APP_ENV == "prod")), so getTransitiveDeps captures
    // everything needed at value-resolution time.
    //
    // Note: currentEnv/envFlagKey and conditional @import(enabled=...) deps are already
    // resolved via earlyResolve() during loadEnvGraph(), so they have isResolved=true
    // by the time this method is called.  Items that were earlyResolve()d will simply
    // skip re-resolution in ConfigItem.resolve() (early-return when isResolved=true).
    const transitiveDeps = getTransitiveDeps(key, this.graphAdjacencyList);
    await this.resolveEnvValues([...transitiveDeps, key]);
  }

  /**
   * Unions `keys` with the transitive dependencies of each — the key set `resolveEnvValues()`
   * needs to correctly resolve every one of `keys` (it does not expand dependencies itself; see
   * `resolveItemWithDeps()` above for the single-key precedent this generalizes).
   */
  expandKeysWithTransitiveDeps(keys: Iterable<string>): Set<string> {
    const expanded = new Set<string>();
    for (const key of keys) {
      expanded.add(key);
      for (const dep of getTransitiveDeps(key, this.graphAdjacencyList)) expanded.add(dep);
    }
    return expanded;
  }

  /**
   * Resolve only what a `--filter` selects, so items outside the filter are neither resolved
   * nor validated (an unrelated broken item won't block the load, and excluded items' value
   * resolvers — exec calls, secrets managers, etc. — never run).
   *
   * Filters with only key/glob/tag selectors match immediately from the schema. Decorator
   * selectors (`@sensitive`/`@required`/`@dynamic`) match on *computed* state, so for those
   * this goes metadata-first:
   * 1. items the filter definitely excludes regardless of decorator state are skipped entirely
   * 2. for the rest, any values their decorators reference are resolved (they're true
   *    dependencies of evaluating the filter), then their metadata is resolved (cheap - no
   *    value resolvers run)
   * 3. the filter is evaluated exactly against the resolved metadata, and only matched items
   *    (plus transitive deps) get their values resolved and validated
   */
  async resolveEnvValuesForFilter(filter: ParsedItemFilter): Promise<void> {
    const allItems = Object.values(this.configSchema);

    if (!filter.usesDecoratorSelector) {
      const matchedKeys = filter.computeKeys(allItems);
      await this.resolveEnvValues([...this.expandKeysWithTransitiveDeps(matchedKeys)]);
      return;
    }

    // pre-evaluate with decorator state unknown - definite yes/no verdicts need no metadata
    const definitelyIncluded: Array<string> = [];
    const undecidedItems: Array<ConfigItem> = [];
    for (const item of allItems) {
      const verdict = filter.preEvaluate(item);
      if (verdict === 'yes') definitelyIncluded.push(item.key);
      else if (verdict === 'unknown') undecidedItems.push(item);
    }

    // resolve any values the undecided items' decorators reference - true dependencies of
    // evaluating the filter (e.g. `@required=eq($OTHER, x)` needs OTHER's value)
    const metadataDepKeys = new Set<string>(undecidedItems.flatMap((item) => item.metadataDependencyKeys));
    if (metadataDepKeys.size) {
      await this.resolveEnvValues([...this.expandKeysWithTransitiveDeps(metadataDepKeys)]);
    }
    for (const item of undecidedItems) {
      await item.resolveMetadata();
    }

    const matchedKeys = new Set([
      ...definitelyIncluded,
      ...undecidedItems.filter((item) => filter.matches(item)).map((item) => item.key),
    ]);
    await this.resolveEnvValues([...this.expandKeysWithTransitiveDeps(matchedKeys)]);
  }

  /** config keys with builtin vars first, then user-defined in schema order */
  get sortedConfigKeys() {
    const builtinKeys: Array<string> = [];
    const userKeys: Array<string> = [];
    for (const key in this.configSchema) {
      if (this.configSchema[key].isBuiltin) builtinKeys.push(key);
      else userKeys.push(key);
    }
    return [...builtinKeys, ...userKeys];
  }

  /**
   * Keys that were excluded from generated types because they only exist in a plain `.env`
   * value file (not declared in `.env.schema` or imported into it). These are usually drift —
   * a stale or extra key, or one the user meant to declare in their schema. Type generation
   * deliberately ignores them so output stays deterministic, but surfacing them lets the
   * `typegen` command (or a future doctor check) nudge the user. Keys defined only in
   * env-specific files (`.env.local`, `.env.production`, ...) are intentionally excluded here.
   */
  getValueOnlyKeysExcludedFromTypes() {
    const keys: Array<string> = [];
    for (const itemKey of this.sortedConfigKeys) {
      if (isVarlockReservedKey(itemKey)) continue;
      const item = this.configSchema[itemKey];
      if (item.isBuiltin) continue;
      // still has a schema-defining def → it's included in types, nothing to flag
      if (item.defsForTypeGeneration.length) continue;
      // only flag keys that actually appear in a plain `.env` (vs. only env-specific files)
      if (item.defs.some((def) => def.source?.isAutoloadedValueSource)) keys.push(itemKey);
    }
    return keys;
  }

  getResolvedEnvObject(opts?: { includeInternal?: boolean, filterKeys?: Set<string> }) {
    const envObject: Record<string, any> = {};
    for (const itemKey of this.sortedConfigKeys) {
      const item = this.configSchema[itemKey];
      // @internal items are used only by varlock (e.g. to resolve other items) and are
      // never injected into the application — exclude them from the resolved env output
      if (item.isInternal && !opts?.includeInternal) continue;
      // when set (e.g. via the CLI `--filter` flag), only include selected keys
      if (opts?.filterKeys && !opts.filterKeys.has(itemKey)) continue;
      envObject[itemKey] = item.resolvedValue;
    }
    return envObject;
  }

  /**
   * like getResolvedEnvObject, but values are serialized to their process.env string
   * form (composite values become separator-joined or JSON strings). Undefined values
   * stay undefined so callers can distinguish unset items.
   */
  getResolvedEnvStringObject(opts?: { includeInternal?: boolean, filterKeys?: Set<string> }) {
    const envObject: Record<string, string | undefined> = {};
    for (const itemKey of this.sortedConfigKeys) {
      const item = this.configSchema[itemKey];
      if (item.isInternal && !opts?.includeInternal) continue;
      if (opts?.filterKeys && !opts.filterKeys.has(itemKey)) continue;
      envObject[itemKey] = item.resolvedEnvStringValue;
    }
    return envObject;
  }

  getSerializedGraph(opts?: {
    includeInternal?: boolean,
    filterKeys?: Set<string>,
    /**
     * Which schema keys the caller will strip from the child's `process.env`
     * (e.g. `varlock run` strips `@internal` unless `--include-internal`, and
     * strips `--filter`-excluded keys). When set, `builtinInputs` is computed
     * against that post-stripping ambient env so an unchanged child doesn't
     * falsely drift when a builtin input like `NODE_ENV` or `CI` was deliberately
     * stripped; callers that do NOT strip keys from `process.env` (e.g. `varlock
     * run --include-internal` or `auto-load` via `varlock load`) leave these false
     * so a child unsetting the key still drifts.
     */
    childEnvStrips?: { internal?: boolean, filtered?: boolean },
  }): SerializedEnvGraph {
    const serializedGraph: SerializedEnvGraph = {
      blobFormatVersion: SERIALIZED_ENV_GRAPH_FORMAT_VERSION,
      varlockVersion: VARLOCK_VERSION_ID,
      basePath: this.basePath,
      sources: [],
      config: {},
      settings: {},
    };
    for (const source of this.sortedDataSources) {
      serializedGraph.sources.push({
        type: source.type,
        label: source.label,
        enabled: !source.disabled,
        path: source instanceof FileBasedDataSource ? path.relative(this.basePath ?? '', source.fullPath) : undefined,
        // fingerprint what was actually parsed (not a re-read from disk, which could
        // already have changed) so injected-env reuse can detect later file edits
        ...(source instanceof FileBasedDataSource && source.rawContents !== undefined)
          ? { contentHash: hashEnvSourceContents(source.rawContents) } : {},
      });
    }
    if (this.absentSourcePaths.size) {
      serializedGraph.absentSourcePaths = [...this.absentSourcePaths]
        .map((fullPath) => path.relative(this.basePath ?? '', fullPath))
        .sort();
    }
    let filterScope: Set<string> | undefined;
    if (opts?.filterKeys) {
      const rootDepSeeds = new Set<string>(opts.filterKeys);
      for (const source of this.sortedDataSources) {
        if (source._envFlagKey) rootDepSeeds.add(source._envFlagKey);
        for (const dec of source.rootDecorators) {
          for (const dep of dec.decValueResolver?.deps ?? []) rootDepSeeds.add(dep);
        }
      }
      filterScope = this.expandKeysWithTransitiveDeps(rootDepSeeds);
    }
    const stripInternalFromChild = !!opts?.childEnvStrips?.internal && !opts?.includeInternal;
    const stripFilteredFromChild = !!opts?.childEnvStrips?.filtered && !!opts?.filterKeys;
    const strippedBuiltinEnvKeys: Array<string> = [];
    if (stripInternalFromChild || stripFilteredFromChild) {
      for (const itemKey of this.sortedConfigKeys) {
        if (isVarlockReservedKey(itemKey)) continue;
        const item = this.configSchema[itemKey];
        const willStripFromChild = (stripInternalFromChild && item.isInternal)
          || (stripFilteredFromChild && !opts!.filterKeys!.has(itemKey));
        if (
          willStripFromChild
          && Object.prototype.hasOwnProperty.call(this.processEnvForBuiltins, itemKey)
          && this.processEnvForBuiltins[itemKey] !== undefined
        ) {
          strippedBuiltinEnvKeys.push(itemKey);
        }
      }
    }
    // Lazily materialize the post-stripping env/CI info only when an eligible
    // env-derived `VARLOCK_*` builtin is actually serialized, avoiding cloning
    // process.env or running CI detection on schemas without builtins.
    let envForBuiltinDrift: Record<string, string | undefined> | undefined;
    let ciEnvForDrift: CiEnvInfo | undefined;
    const getBuiltinDriftContext = () => {
      if (!envForBuiltinDrift || !ciEnvForDrift) {
        if (strippedBuiltinEnvKeys.length > 0) {
          envForBuiltinDrift = { ...this.processEnvForBuiltins };
          for (const strippedKey of strippedBuiltinEnvKeys) delete envForBuiltinDrift[strippedKey];
          ciEnvForDrift = getCiEnv(envForBuiltinDrift);
        } else {
          envForBuiltinDrift = this.processEnvForBuiltins;
          ciEnvForDrift = this.ciEnvInfo;
        }
      }
      return { env: envForBuiltinDrift, ciEnv: ciEnvForDrift };
    };

    const internalKeysSet = new Set<string>();
    const builtinInputs: Record<string, string> = {};
    const changedBuiltins: Array<{ key: string, baseline: unknown, raw: unknown }> = [];

    for (const itemKey of this.sortedConfigKeys) {
      // _VARLOCK_* keys configure varlock's own behavior and must never land in the blob:
      // e.g. _VARLOCK_ENV_KEY encrypts the blob itself (the runtime already has it via
      // process.env) and _VARLOCK_CACHE_KEY encrypts the disk cache. Skip the whole
      // reserved prefix so any current/future infra var is excluded automatically.
      if (isVarlockReservedKey(itemKey)) continue;
      const item = this.configSchema[itemKey];
      // Record hashed env-derived builtin snapshots when the builtin resolver actually
      // produced the value (not a schema static value or explicit process.env override),
      // even if the builtin item was marked @internal.
      if (
        item.isBuiltin
        && !item.isOverridden
        && !item.activeValueDef?.source
        && (!filterScope || filterScope.has(itemKey))
      ) {
        const rawDriftVal = getEnvDerivedBuiltinDriftValue(itemKey, this.ciEnvInfo, this.processEnvForBuiltins);
        if (rawDriftVal !== undefined) {
          const driftCtx = getBuiltinDriftContext();
          const driftVal = strippedBuiltinEnvKeys.length > 0
            ? getEnvDerivedBuiltinDriftValue(itemKey, driftCtx.ciEnv, driftCtx.env)
            : rawDriftVal;
          if (driftVal !== undefined) {
            builtinInputs[itemKey] = hashBuiltinDriftValue(driftVal);
            if (rawDriftVal !== driftVal) {
              changedBuiltins.push({ key: itemKey, baseline: driftVal, raw: rawDriftVal });
            }
          }
        }
      }
      // @internal items are never injected into the app, so the blob (delivered to the app
      // process via __VARLOCK_ENV) must exclude them entirely. Inspection callers
      // (e.g. `load --format json-full`) opt in via includeInternal to show them, flagged.
      if (item.isInternal && !opts?.includeInternal) {
        if (!filterScope || filterScope.has(itemKey)) internalKeysSet.add(itemKey);
        continue;
      }
      // when set (e.g. via the CLI `--filter` flag), only include selected keys
      if (opts?.filterKeys && !opts.filterKeys.has(itemKey)) continue;
      // raw pre-coercion form of a process.env override, when it differs from the
      // injected string form (see the SerializedEnvGraph type for why this travels)
      let overrideStr: string | undefined;
      if (!item.isSensitive && itemKey in this.overrideValues) {
        const rawOverride = this.overrideValues[itemKey];
        const injectedForm = item.resolvedEnvStringValue ?? (item.resolvedValue === undefined ? '' : String(item.resolvedValue));
        if (rawOverride !== undefined && rawOverride !== injectedForm) overrideStr = rawOverride;
      }
      serializedGraph.config[itemKey] = {
        value: item.resolvedValue,
        // composite values carry their flat string form, since re-deriving it requires
        // the item's type settings (separator vs JSON) which don't travel in the blob
        ...(typeof item.resolvedValue === 'object' && item.resolvedValue !== null)
          ? { envStr: item.resolvedEnvStringValue } : {},
        ...(overrideStr !== undefined) ? { overrideStr } : {},
        isSensitive: item.isSensitive,
        ...item.isInternal ? { isInternal: true } : {},
        // only emit when opted out — keeps the common-case blob smaller
        ...item.isSensitive && !item.preventLeaks ? { preventLeaks: false } : {},
        ...item.isSensitive && !item.redact ? { redact: false } : {},
        // only emit when it diverges from the sensitivity linkage (the default), so
        // consumers read `isDynamic ?? isSensitive` and the common-case blob stays small
        ...item.isDynamic !== item.isSensitive ? { isDynamic: item.isDynamic } : {},
        ...item.isBootDynamic ? { boot: describeBootItem(item.dataType, item.isRequired) } : {},
      };
    }
    // Only process.env keys that correspond to a config item can actually act as overrides.
    // overrideValues defaults to the entire process.env, so without this filter the provenance
    // list would mirror every env var (PATH, HOME, ...) — pure noise that also leaks the
    // caller's full env var name list into the blob. Reserved _VARLOCK_* keys configure
    // varlock itself and are never overrides, so exclude them even if defined in the schema.
    // items excluded by filterKeys aren't in the blob's config, so their override provenance
    // would be pure noise — and would leak the excluded key's name into the blob
    serializedGraph.overrideKeys = normalizeOverrideKeys(
      Object.keys(this.overrideValues).filter(
        (k) => k in this.configSchema && !isVarlockReservedKey(k)
          && (!this.configSchema[k].isInternal || !!opts?.includeInternal)
          && (!opts?.filterKeys || opts.filterKeys.has(k)),
      ),
    );
    // If stripping a schema key (e.g. an @internal or --filter-excluded `NODE_ENV`/`CI`)
    // changed a recorded builtin's drift snapshot, also track that stripped key in
    // `internalKeys` even under `--filter` (where `filterScope` only follows explicit
    // schema refs, not implicit ambient inputs to `VARLOCK_*` builtins). That way, a
    // child setting e.g. `NODE_ENV=production` still triggers drift even when the
    // stripped baseline (`development`) happens to match `NODE_ENV=production`.
    if (changedBuiltins.length > 0 && envForBuiltinDrift) {
      for (const strippedKey of strippedBuiltinEnvKeys) {
        if (internalKeysSet.has(strippedKey)) continue;
        const withKey = { ...envForBuiltinDrift, [strippedKey]: this.processEnvForBuiltins[strippedKey] };
        const ciWithKey = getCiEnv(withKey);
        const withoutKey = { ...this.processEnvForBuiltins };
        delete withoutKey[strippedKey];
        const ciWithoutKey = getCiEnv(withoutKey);
        const affectedAnyBuiltin = changedBuiltins.some(({ key: builtinKey, baseline, raw }) => (
          getEnvDerivedBuiltinDriftValue(builtinKey, ciWithKey, withKey) !== baseline
          || getEnvDerivedBuiltinDriftValue(builtinKey, ciWithoutKey, withoutKey) !== raw
        ));
        if (affectedAnyBuiltin) internalKeysSet.add(strippedKey);
      }
    }
    if (internalKeysSet.size > 0) {
      serializedGraph.internalKeys = this.sortedConfigKeys.filter((k) => internalKeysSet.has(k));
    }
    if (Object.keys(builtinInputs).length > 0) serializedGraph.builtinInputs = builtinInputs;

    // expose a few root level settings
    const redactSetting = parseRedactSetting(this.getRedactRootDec()?.resolvedValue);
    // `stdout` is only emitted when set explicitly, since `varlock run` and in-process
    // stream patching currently default differently when it is absent
    serializedGraph.settings.redact = 'error' in redactSetting ? { console: true } : redactSetting;
    serializedGraph.settings.redactLogs = serializedGraph.settings.redact.console;
    serializedGraph.settings.preventLeaks = this.getRootDec('preventLeaks')?.resolvedValue ?? true;
    serializedGraph.settings.encryptInjectedEnv = this.getRootDec('encryptInjectedEnv')?.resolvedValue ?? false;
    serializedGraph.settings.disableProcessEnvInjection = this.getRootDec('disableProcessEnvInjection')?.resolvedValue ?? false;
    serializedGraph.settings.injectUndefinedAsEmpty = this.injectUndefinedAsEmpty;
    const proxyConfig = this.getRootDec('proxyConfig')?.resolvedValue;
    serializedGraph.settings.proxyEgress = proxyConfig?.egress === 'strict' ? 'strict' : 'permissive';
    // Store the raw reload posture (off/manual/auto); the proxy command resolves `auto`
    // at launch from context. Absent = undefined, and the command defaults it to `auto`.
    if (proxyConfig?.reload) serializedGraph.settings.proxyReload = proxyConfig.reload;

    // collect all errors into a single nested object
    const errors: SerializedEnvGraphErrors = {};

    // root-level errors (loading, schema, resolution errors from data sources)
    const rootErrors: Array<string> = [];
    for (const source of this.sortedDataSources) {
      for (const err of source.errors.filter((e) => !e.isWarning)) {
        rootErrors.push(`${source.label}: ${err.message}`);
      }
    }
    if (rootErrors.length > 0) {
      errors.root = rootErrors;
    }

    // per-item validation errors keyed by item key
    const configItemErrors: Record<string, string> = {};
    for (const itemKey of this.sortedConfigKeys) {
      const item = this.configSchema[itemKey];
      if (item.validationState === 'error') {
        configItemErrors[itemKey] = item.errors.filter((e) => !e.isWarning).map((e) => e.message).join('; ');
      }
    }
    if (Object.keys(configItemErrors).length > 0) {
      errors.configItems = configItemErrors;
    }

    // only include errors key if there are any
    if (errors.root || errors.configItems) {
      serializedGraph.errors = errors;
    }

    return serializedGraph;
  }

  get isInvalid() {
    return _.some(_.values(this.configSchema), (i) => !i.isValid);
  }

  /**
   * True when `@disableProcessEnvInjection` is set — resolved values are NOT mirrored into
   * `process.env`, so type generation should not type `process.env` as populated.
   * Resolved during finishLoad(), so this is available before code generation runs.
   */
  get isProcessEnvInjectionDisabled(): boolean {
    return this.getRootDec('disableProcessEnvInjection')?.resolvedValue ?? false;
  }

  /**
   * True when `@injectUndefinedAsEmpty` is set — items that resolve to undefined are injected
   * into process.env (and shell exports) as empty strings, matching dotenv-style loaders.
   * When false (the default), unset items are left out of process.env entirely, so
   * `process.env.SOME_VAR === undefined` and `?? 'fallback'` behave as expected.
   */
  get injectUndefinedAsEmpty(): boolean {
    return this.getRootDec('injectUndefinedAsEmpty')?.resolvedValue ?? false;
  }

  /**
   * Resolve every registered code-generation decorator (@generateTsTypes, @generatePythonEnv,
   * plugin-contributed ones, and the deprecated @generateTypes) and write their output files.
   * This should be called after finishLoad() but before resolveEnvValues().
   * Decorator args (path, options) are static, so we can resolve them without full env resolution.
   * Type info is computed from non-env-specific definitions only, so output is deterministic
   * regardless of the active environment.
   *
   * @param opts.ignoreAutoFalse - if true, generate even if `auto=false` is set.
   *   Used by the `varlock typegen` command to force generation.
   */
  async runCodeGeneratorsIfNeeded(opts?: { ignoreAutoFalse?: boolean }) {
    let generatedCount = 0;
    // decorators seen but skipped because they live in an imported file without
    // `executeWhenImported` — lets `varlock codegen` explain a zero count accurately
    let skippedImportOnlyCount = 0;

    // the full (unfiltered) item list is the same across all generators — build it lazily,
    // once, and only if at least one generator actually runs
    let allTypeGenItems: Array<TypeGenItemInfo> | undefined;
    // per-filter-string field cache ('' = unfiltered), so multiple decorators sharing the
    // same `filter=` (or lack of one) don't recompute the same field list
    const fieldsByFilterStr = new Map<string, Array<ResolvedFieldType>>();

    // options handled by this shared loop, valid on every code-gen decorator
    const commonOptions = ['path', 'auto', 'executeWhenImported', 'filter'];

    for (const decoratorName of Object.keys(this.codeGeneratorsRegistry)) {
      const generator = this.codeGeneratorsRegistry[decoratorName];
      const decs = this.getRootDecFns(decoratorName);
      for (const dec of decs) {
        const settings = await dec.resolve();

        // validate before the skips below — a typo'd option or missing path on an `auto=false`
        // decorator should be a loud error on every load, not sit undetected until `varlock codegen`
        if (!settings.obj.path) throw new Error(`@${decoratorName} - must set \`path\` arg`);
        if (!_.isString(settings.obj.path)) throw new Error(`@${decoratorName} - \`path\` arg must be a string`);
        if (settings.obj.filter !== undefined && !_.isString(settings.obj.filter)) {
          throw new SchemaError(`@${decoratorName} - \`filter\` arg must be a string`);
        }

        // catch misspelled options (e.g. `exposEnv=`) instead of silently ignoring them
        if (generator.knownOptions) {
          const allowed = new Set([...commonOptions, ...generator.knownOptions]);
          const unknown = Object.keys(settings.obj).filter((key) => !allowed.has(key));
          if (unknown.length) {
            throw new SchemaError(
              `@${decoratorName} - unknown option${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. `
              + `Allowed: ${Array.from(allowed).join(', ')}`,
            );
          }
        }

        // skip if the decorator came from an imported file, unless `executeWhenImported` is set
        if (dec.dataSource.isImport && !settings.obj.executeWhenImported) {
          skippedImportOnlyCount++;
          continue;
        }
        // skip if auto=false unless explicitly overridden (e.g. `varlock codegen`)
        if (settings.obj.auto === false && !opts?.ignoreAutoFalse) continue;

        const sourceDir = dec.dataSource instanceof FileBasedDataSource
          ? path.resolve(dec.dataSource.fullPath, '..')
          : process.cwd();
        const outputPath = path.resolve(sourceDir, settings.obj.path);

        const filterStr: string | undefined = settings.obj.filter;
        if (!fieldsByFilterStr.has(filterStr ?? '')) {
          // filter against TypeGenItemInfo (pre-resolution isSensitive/isRequired, computed by
          // getTypeGenInfo()), NOT bare ConfigItems — those getters aren't populated correctly
          // until resolveEnvValues() runs, which happens after code generation
          allTypeGenItems ||= await collectTypeGenItems(this);
          const filterKeys = computeFilteredKeys(allTypeGenItems, filterStr, `@${decoratorName} filter`);
          const items = filterKeys ? allTypeGenItems.filter((info) => filterKeys.has(info.key)) : allTypeGenItems;
          fieldsByFilterStr.set(filterStr ?? '', resolveFieldTypes(items));
        }
        const fields = fieldsByFilterStr.get(filterStr ?? '')!;

        const src = await generator.generate({
          graph: this,
          // fresh deep copy per call — a generator (incl. plugin-contributed ones) that
          // sorts/mutates its input, at any depth, must not corrupt what later generators receive
          fields: structuredClone(fields),
          options: settings.obj,
          outputPath,
          sourceDir,
        });

        // skip the write when content is unchanged — rewriting bumps the mtime, which forces
        // spurious work downstream (cargo recompiles, tsc/vite watcher churn) on every load/run
        const existing = await fs.promises.readFile(outputPath, 'utf-8').catch(() => undefined);
        if (existing !== src) {
          // ensure the target directory exists (e.g. `path=env/env.go` or `path=src/env.rs`)
          await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
          await fs.promises.writeFile(outputPath, src, 'utf-8');
        }
        generatedCount++;
      }
    }
    return { generatedCount, skippedImportOnlyCount };
  }

  /**
   * The `@redact` root decorator, or its deprecated alias `@redactLogs`. Using the alias
   * warns; using both is an error (on the alias), and `@redact` wins.
   */
  private getRedactRootDec() {
    const redactDec = this.getRootDec('redact');
    const redactLogsDec = this.getRootDec('redactLogs');
    if (redactLogsDec && !redactLogsDec._errors.length) {
      redactLogsDec._errors.push(redactDec
        ? new SchemaError('Cannot use both @redact and @redactLogs (its deprecated alias)')
        : new SchemaError('@redactLogs is deprecated, use @redact instead', { isWarning: true }));
    }
    return redactDec ?? redactLogsDec;
  }

  getRootDec(decoratorName: string) {
    // currently this is just used above, but may want to rework
    // to track values once as we process sources
    const sources = Array.from(this.sortedDataSources).reverse();
    for (const s of sources) {
      if (s.disabled) continue;
      const dec = s.getRootDec(decoratorName);
      if (dec) return dec;
    }
    return undefined;
  }
  getRootDecFns(decoratorName: string) {
    const allDecs: Array<RootDecoratorInstance> = [];
    const sources = Array.from(this.sortedDataSources).reverse();
    for (const source of sources) {
      if (source.disabled) continue;
      const decs = source.getRootDecFns(decoratorName);
      allDecs.push(...decs);
    }
    return allDecs;
  }


  /** plugins installed globally in the graph */
  plugins: Array<VarlockPlugin> = [];

  /**
   * Normalize a `@proxy` list option (`domain`, `method`, `keys`) into a string
   * array. Accepts a single string (`domain="api.x.com"`) or an array literal
   * (`domain=[a.com, b.com]`); trims and drops empties.
   */
  private static normalizeStringList(value: unknown): Array<string> {
    const raw = Array.isArray(value) ? value : [value];
    return raw
      .filter((v): v is string => _.isString(v))
      .map((v) => v.trim())
      .filter(Boolean);
  }

  /**
   * Validate a *resolved* `@proxy(...)` arg object — catches misconfigurations
   * that only surface after dynamic resolution (where the static load-time
   * validator can't see the value). Fail loud rather than silently dropping a
   * security-relevant option (a dropped `block`/`approval` is a permissive rule).
   */
  private static validateResolvedProxyObj(obj: any): void {
    // Reject unknown options at resolve time too (the static load-time validator
    // doesn't fire for header/root @proxy decorators), so a typo like `blok=true`
    // fails loudly instead of silently producing a permissive rule. Entries that
    // reach the recursive call have already been filtered to the per-entry set.
    const validOptions = ['domain', 'path', 'method', 'keys', 'block', 'approval', 'substituteIn', 'rules', 'transform'];
    for (const key of Object.keys(obj ?? {})) {
      const removed = REMOVED_PROXY_RULE_OPTIONS[key];
      if (removed) throw new SchemaError(removed);
      if (!validOptions.includes(key)) {
        throw new SchemaError(`@proxy: unknown option "${key}". Valid options: ${validOptions.join(', ')}`);
      }
    }
    if (obj?.block !== undefined && !_.isBoolean(obj.block)) {
      throw new SchemaError(`@proxy: block must resolve to a boolean, got ${JSON.stringify(obj.block)}`);
    }
    if (obj?.path !== undefined && !_.isString(obj.path)) {
      throw new SchemaError(`@proxy: path must resolve to a string, got ${JSON.stringify(obj.path)}`);
    }
    // `approval` resolves to either a boolean or an options object `{enabled?, each?, maxDuration?}`.
    const approval = obj?.approval;
    if (approval !== undefined && !_.isBoolean(approval)) {
      if (!_.isPlainObject(approval)) {
        throw new SchemaError(`@proxy: approval must resolve to a boolean or an options object, got ${JSON.stringify(approval)}`);
      }
      for (const key of Object.keys(approval)) {
        if (!['enabled', 'each', 'maxDuration'].includes(key)) {
          throw new SchemaError(`@proxy: unknown approval option "${key}". Valid options: enabled, each, maxDuration`);
        }
      }
      if (approval.enabled !== undefined && !_.isBoolean(approval.enabled)) {
        throw new SchemaError(`@proxy: approval.enabled must resolve to a boolean, got ${JSON.stringify(approval.enabled)}`);
      }
      const eachOk = _.isString(approval.each)
        && PROXY_APPROVAL_EACH_VALUES.includes(approval.each as ProxyApprovalEach);
      if (approval.each !== undefined && !eachOk) {
        throw new SchemaError(`@proxy: approval.each must be one of ${PROXY_APPROVAL_EACH_VALUES.join(', ')}`);
      }
      if (approval.maxDuration !== undefined) {
        try {
          parseDuration(approval.maxDuration as string | number);
        } catch {
          throw new SchemaError('@proxy: approval.maxDuration must be a duration like "15m" or 0 (always ask)');
        }
      }
    }

    // `substituteIn` resolves to a target string or an array of them.
    if (obj?.substituteIn !== undefined) {
      const targets = EnvGraph.normalizeStringList(obj.substituteIn);
      if (targets.length === 0) {
        throw new SchemaError(`@proxy: substituteIn must resolve to one or more targets (header, header:<name>, query, query:<param>, body:<path>), got ${JSON.stringify(obj.substituteIn)}`);
      }
      for (const raw of targets) {
        const parsed = parseProxySubstitutionTarget(raw);
        if (!parsed.ok) throw new SchemaError(`@proxy: ${parsed.error}`);
      }
    }
    // `transform={...}` resolves to a transform-config object; its full validation
    // is scheme-registry-aware and runs in `buildProxyTransform` (instance
    // context), so only the shape is checked here.
    if (obj?.transform !== undefined && !_.isPlainObject(obj.transform)) {
      throw new SchemaError(`@proxy: transform must resolve to an options object, got ${JSON.stringify(obj.transform)}`);
    }

    // `rules=[{...}]`: each entry is a policy refinement for the parent's domain.
    if (obj?.rules !== undefined) {
      if (!Array.isArray(obj.rules)) {
        throw new SchemaError(`@proxy: rules must be an array of rule objects, got ${JSON.stringify(obj.rules)}`);
      }
      for (const entry of obj.rules) {
        if (!_.isPlainObject(entry)) {
          throw new SchemaError(`@proxy: each rules entry must be an object, got ${JSON.stringify(entry)}`);
        }
        for (const key of Object.keys(entry)) {
          const removed = REMOVED_PROXY_RULE_OPTIONS[key];
          if (removed) throw new SchemaError(removed);
          if (!['path', 'method', 'block', 'approval', 'substituteIn'].includes(key)) {
            throw new SchemaError(`@proxy: unknown option "${key}" in a rules entry. Valid entry options: path, method, block, approval, substituteIn (domain and keys are set on the parent @proxy)`);
          }
        }
        // reuse the per-option type checks for the entry (path/method/block/approval)
        EnvGraph.validateResolvedProxyObj(entry);
      }
    }
  }

  /**
   * Approval fields for a rule, from a resolved `@proxy(...)` arg object.
   * `approval` is a boolean (`approval=true`) or an options object
   * (`approval={each=..., maxDuration=...}`); the object form implies required
   * unless `enabled=false`. Assumes the object passed `validateResolvedProxyObj`.
   */
  private static buildProxyApprovalFields(obj: any): Partial<ProxyRule> {
    const approval = obj?.approval;
    let required = false;
    let each: ProxyApprovalEach | undefined;
    let maxDurationMs: number | undefined;

    if (_.isBoolean(approval)) {
      required = approval;
    } else if (_.isPlainObject(approval)) {
      required = approval.enabled !== false; // object form implies required unless explicitly disabled
      each = _.isString(approval.each) ? (approval.each as ProxyApprovalEach) : undefined;
      maxDurationMs = approval.maxDuration !== undefined
        ? parseDuration(approval.maxDuration as string | number)
        : undefined;
    }

    if (!required) return {};
    return {
      approval: {
        ...(each ? { each } : {}),
        ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
      },
    };
  }

  /**
   * Item names referenced by `transform={...}` options, read from the
   * UNRESOLVED decorator args. Credential options take their item name from
   * here rather than from the resolved value, so a referenced credential's
   * value never reaches rule data. Options the scheme does not mark as
   * credentials keep resolving normally (a `$REF` there is an ordinary value).
   */
  private static extractTransformItemRefs(dec: any): TransformItemRefs {
    const optionResolvers = dec?.decValueResolver?.objArgs?.transform?.objArgs ?? {};
    const refs: TransformItemRefs = {};
    for (const [option, resolver] of Object.entries<any>(optionResolvers)) {
      if (resolver?.fnName !== 'ref') continue;
      const refArg = resolver.arrArgs?.[0];
      if (refArg?.isStatic && typeof refArg.staticValue === 'string') refs[option] = refArg.staticValue;
    }
    return refs;
  }

  /**
   * Validate and normalize a resolved `transform={...}` object into the runtime
   * shape, driven entirely by the registered scheme's option specs (so plugin
   * schemes get the same treatment as built-ins). `secretKey` defaults to the
   * attached item (the natural reading of a transform declared on the item it
   * consumes); a detached rule has no item to default to, so there it must be
   * explicit.
   */
  private buildProxyTransform(
    obj: any,
    attachedItemKey: string | undefined,
    itemRefs: TransformItemRefs,
  ): ProxyRuleTransform {
    const spec = this.proxyTransformSchemes[obj?.scheme];
    const optionSpecs = { ...PROXY_TRANSFORM_COMMON_OPTION_SPECS, ...spec?.options };

    // Credential options carry the referenced item's NAME (never its resolved
    // value). Every other option keeps whatever it resolved to, so a `$REF` on
    // an ordinary option still works normally.
    const config: Record<string, unknown> = { ...obj };
    for (const [option, itemName] of Object.entries(itemRefs)) {
      if (optionSpecs[option]?.itemRole === undefined) continue;
      config[option] = { itemRef: itemName };
    }

    // Place an attached rule's decorated item BEFORE validating, so validation
    // (and its error messages) see the config that will actually run. Schemes
    // with several credential positions decide the placement themselves.
    const consumedOption = proxyTransformConsumedOptionName(spec);
    if (spec && attachedItemKey) {
      const itemRef: ProxyTransformItemRef = { itemRef: attachedItemKey };
      if (spec.placeAttachedItem) {
        Object.assign(config, spec.placeAttachedItem(config, itemRef));
      } else if (consumedOption && config[consumedOption] === undefined) {
        config[consumedOption] = itemRef;
      }
    }

    const validationError = validateProxyTransformConfig(config, this.getProxyTransformSchemeSpecs());
    if (validationError) throw new SchemaError(`@proxy: ${validationError}`);
    // Single-secret schemes need their consumed option; a detached rule has no
    // decorated item to default it from. (Multi-position schemes state their
    // own requirement in `validate`.)
    if (consumedOption && config[consumedOption] === undefined) {
      throw new SchemaError(`@proxy: transform.${consumedOption} is required on a detached @proxy rule (an attached rule defaults it to the decorated item), e.g. ${consumedOption}=$SOME_ITEM`);
    }

    const builtTransform: Record<string, unknown> = { scheme: config.scheme };
    for (const [key, optionSpec] of Object.entries(optionSpecs)) {
      if (config[key] === undefined) continue;
      // list options accept a single string or an array in the schema; the
      // runtime shape is always an array
      builtTransform[key] = optionSpec.type === 'stringList'
        ? EnvGraph.normalizeStringList(config[key])
        : config[key];
    }

    // Every credential reference must name a real config item. Reports the item
    // NAME only: names come from the unresolved args, so no value is available
    // here to leak into the message.
    for (const [option, optionSpec] of Object.entries(optionSpecs)) {
      for (const itemName of proxyTransformItemRefNames(optionSpec, builtTransform[option])) {
        if (!this.configSchema[itemName]) {
          throw new SchemaError(
            `@proxy: transform.${option} references config item "${itemName}", which does not exist in this schema`,
          );
        }
      }
    }
    return builtTransform as ProxyRuleTransform;
  }

  /**
   * Item keys a transform references in the given role, read from the scheme's
   * option specs (common options included), so scheme authors declare roles
   * once and placeholder management / substitution scoping follow.
   */
  getTransformRoleKeys(transform: ProxyRuleTransform, role: 'consumed' | 'wire'): Array<string> {
    const spec = this.proxyTransformSchemes[transform.scheme];
    const keys: Array<string> = [];
    const optionSpecs = { ...PROXY_TRANSFORM_COMMON_OPTION_SPECS, ...spec?.options };
    for (const [option, optionSpec] of Object.entries(optionSpecs)) {
      if (optionSpec.itemRole !== role) continue;
      keys.push(...proxyTransformItemRefNames(optionSpec, transform[option]));
    }
    return keys;
  }

  /** Build one runtime ProxyRule from a resolved `@proxy(...)` arg object (or a `rules` entry). */
  private buildProxyRuleFromObj(
    obj: any,
    domain: Array<string>,
    itemKeys: Array<string>,
    attachedItemKey?: string,
    itemRefs: TransformItemRefs = {},
  ): ProxyRule {
    const method = EnvGraph.normalizeStringList(obj?.method);
    // Kept as raw target strings (validated above); parsed into structured targets
    // at request time. Filter to entries the parser accepts as a defensive backstop.
    const substituteIn = EnvGraph.normalizeStringList(obj?.substituteIn)
      .filter((raw) => parseProxySubstitutionTarget(raw).ok);
    const transform = _.isPlainObject(obj?.transform)
      ? this.buildProxyTransform(obj.transform, attachedItemKey, itemRefs)
      : undefined;
    // Consumed-role items (the consumed credential) never substitute, so they must
    // not participate in the rule's substitution scope even when the rule is
    // attached to one. Wire-role items (key ids, session tokens) travel in the
    // request, so they join the rule's items like `keys=` entries. Roles come
    // from the scheme's option specs.
    let effectiveItemKeys = itemKeys;
    if (transform) {
      const consumedKeys = this.getTransformRoleKeys(transform, 'consumed');
      effectiveItemKeys = _.uniq([...itemKeys, ...this.getTransformRoleKeys(transform, 'wire')])
        .filter((key) => !consumedKeys.includes(key));
    }
    return {
      domain,
      itemKeys: effectiveItemKeys,
      ...(_.isString(obj?.path) ? { path: obj.path } : {}),
      ...(method.length ? { method } : {}),
      ...(_.isBoolean(obj?.block) ? { block: obj.block } : {}),
      ...(substituteIn.length ? { substituteIn } : {}),
      ...(transform ? { transform } : {}),
      ...EnvGraph.buildProxyApprovalFields(obj),
    };
  }

  /**
   * Expand a resolved `@proxy(...)` arg object into one or more runtime rules: the
   * parent rule (which carries injection via `itemKeys` and the parent's own
   * path/method/block) plus one policy-only rule per `rules=[{...}]` entry. Each
   * entry inherits `domain`, injects nothing (empty `itemKeys`), and refines via
   * precedence (block > require-approval > allow), so the domain is written once.
   */
  private expandProxyRules(
    obj: any,
    domain: Array<string>,
    itemKeys: Array<string>,
    attachedItemKey?: string,
    itemRefs: TransformItemRefs = {},
  ): Array<ProxyRule> {
    const out: Array<ProxyRule> = [this.buildProxyRuleFromObj(obj, domain, itemKeys, attachedItemKey, itemRefs)];
    if (Array.isArray(obj?.rules)) {
      for (const entry of obj.rules) {
        out.push(this.buildProxyRuleFromObj(entry, domain, []));
      }
    }
    return out;
  }

  async getProxyRules(): Promise<Array<ProxyRule>> {
    const rules: Array<ProxyRule> = [];

    // detached rules from root-level @proxy(...)
    for (const rootProxyDec of this.getRootDecFns('proxy')) {
      const resolved = await rootProxyDec.resolve();
      EnvGraph.validateResolvedProxyObj(resolved?.obj);
      const domain = EnvGraph.normalizeStringList(resolved?.obj?.domain);
      if (domain.length === 0) continue;
      const itemKeys = EnvGraph.normalizeStringList(resolved?.obj?.keys);
      const itemRefs = EnvGraph.extractTransformItemRefs(rootProxyDec);
      rules.push(...this.expandProxyRules(resolved?.obj, domain, itemKeys, undefined, itemRefs));
    }

    // attached rules from item-level @proxy(...)
    for (const itemKey of this.sortedConfigKeys) {
      const item = this.configSchema[itemKey];
      for (const itemProxyDec of item.getDecFns('proxy')) {
        const resolved = await itemProxyDec.resolve();
        EnvGraph.validateResolvedProxyObj(resolved?.obj);
        const domain = EnvGraph.normalizeStringList(resolved?.obj?.domain);
        if (domain.length === 0) continue;
        const extraKeys = EnvGraph.normalizeStringList(resolved?.obj?.keys);
        const itemKeys = _.uniq([itemKey, ...extraKeys]);
        const itemRefs = EnvGraph.extractTransformItemRefs(itemProxyDec);
        rules.push(...this.expandProxyRules(resolved?.obj, domain, itemKeys, itemKey, itemRefs));
      }
    }

    return rules;
  }

  async getProxyManagedItems(): Promise<Array<ProxyManagedItem>> {
    const rules = await this.getProxyRules();
    // Transform role items are managed too: consumed-role items (the consumed
    // credential) get a placeholder in the child env (and their real value withheld)
    // even though they are consumed by the transform rather than substituted.
    // (Wire-role items are already in `itemKeys`.)
    const managedKeys = _.uniq(rules.flatMap((r) => [
      ...r.itemKeys,
      ...(r.transform ? this.getTransformRoleKeys(r.transform, 'consumed') : []),
    ]));
    const managedItems: Array<ProxyManagedItem> = [];

    const usedPlaceholders = new Set<string>();
    for (const key of managedKeys) {
      const item = this.configSchema[key];
      if (!item) {
        throw new SchemaError(`@proxy references unknown item "${key}"`);
      }
      if (!_.isString(item.resolvedValue) || item.resolvedValue.length === 0) continue;

      const { placeholder, isGenericFallback } = await generateProxyPlaceholderForItem(item, usedPlaceholders);
      managedItems.push({
        key,
        placeholder,
        realValue: item.resolvedValue,
        isSensitive: item.isSensitive,
        ...(isGenericFallback ? { placeholderIsGenericFallback: true } : {}),
      });
    }

    return managedItems;
  }
}
