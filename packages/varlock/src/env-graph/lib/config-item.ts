import { AsyncLocalStorage } from 'node:async_hooks';
import {
  MIN_SENSITIVE_VALUE_LENGTH, SHORT_SENSITIVE_VALUE_LENGTH, collectLeaves,
} from '../../lib/sensitive-value';
import _ from '@env-spec/utils/my-dash';
import {
  ParsedEnvSpecDecorator, ParsedEnvSpecArrayLiteral, ParsedEnvSpecObjectLiteral,
  ParsedEnvSpecFunctionCall, ParsedEnvSpecStaticValue,
} from '@env-spec/parser';

import { EnvGraphDataType, isCompositeCoercedType } from './data-types';
import { EnvGraph } from './env-graph';
import {
  CoercionError, EmptyRequiredValueError, ResolutionError, SchemaError,
  ValidationError, SENSITIVE_NUMBER_NOT_REDACTED,
} from './errors';
import { TAG_NAME_REGEX, TAG_NAME_RULES } from './item-filter';
import type { CacheHitInfo } from './resolution-context';

import { EnvGraphDataSource } from './data-source';
import {
  convertParsedValueToResolvers, getMalformedFunctionCallError, type ResolvedValue, Resolver, StaticValueResolver,
  ArrayLiteralResolver, ObjectLiteralResolver, errorsFromUnknownInput,
} from './resolver';
import { buildTypeSpecPlan, coercedTypesMatch, type TypeSpecPlan } from './type-decorator';
import { ItemDecoratorInstance } from './decorators';

export type ConfigItemDef = {
  description?: string;
  // TODO: translate parser decorator class into our own generic version
  parsedDecorators?: Array<ParsedEnvSpecDecorator>;
  parsedValue: ParsedEnvSpecStaticValue | ParsedEnvSpecFunctionCall
    | ParsedEnvSpecArrayLiteral | ParsedEnvSpecObjectLiteral | undefined;

  resolver?: Resolver;
  decorators?: Array<ItemDecoratorInstance>;
};
export type ConfigItemDefAndSource = {
  itemDef: ConfigItemDef;
  source?: EnvGraphDataSource;
  /** position in `sortedDefinitionSources` (lower wins), undefined for internal defs, which come last */
  precedence?: number;
  /**
   * @internal shape mode: a normal load might not include this definition, because the source (or the
   * import it is reached through) is only in the graph while its enabling condition is unknown
   */
  isPresenceUnknown?: boolean;
};



/** the items whose resolve() is running further up the current async call chain, see ConfigItem.resolve */
const itemsResolvingInThisCallChain = new AsyncLocalStorage<Set<ConfigItem>>();

export class ConfigItem {
  /** Whether this is a builtin VARLOCK_* variable */
  isBuiltin?: boolean;
  /** warning from the builtin resolver, only surfaced once something reads the value */
  _builtinUsageWarning?: SchemaError;
  /** set when another item, decorator, or env flag lookup reads this builtin's value */
  _builtinValueUsed = false;

  /** Cache hits recorded during resolution (rolled up from potentially multiple cache() resolvers) */
  _cacheHits: Array<CacheHitInfo> = [];

  /** Whether any value was served from cache */
  get isCacheHit() { return this._cacheHits.length > 0; }

  /** Whether this item uses cache(). */
  get isCached(): boolean {
    return this._findCacheResolver(this.valueResolver) !== undefined;
  }

  /** TTL string from the cache() resolver (for display in explain command). undefined = forever. */
  get cacheTtl(): string | number | undefined {
    const cacheResolver = this._findCacheResolver(this.valueResolver);
    if (!cacheResolver) return undefined;
    const ttlResolver = cacheResolver.objArgs?.ttl;
    return ttlResolver?.staticValue as string | number | undefined;
  }

  private _findCacheResolver(resolver?: Resolver): Resolver | undefined {
    if (!resolver) return undefined;
    if (resolver.fnName === 'cache') return resolver;
    for (const child of resolver.arrArgs ?? []) {
      const found = this._findCacheResolver(child);
      if (found) return found;
    }
    return undefined;
  }

  /** Programmatic definitions not tied to a data source (e.g. builtin vars) */
  _internalDefs: Array<ConfigItemDefAndSource> = [];

  constructor(
    readonly envGraph: EnvGraph,
    readonly key: string,
  ) {
  }

  /**
   * fetch ordered list of definitions for this item, by following the sorted definition sources list
   * internal defs (builtins) are appended last (lowest priority)
   */
  get defs() {
    // TODO: this is somewhat inneficient, because some of the checks on the data source follow up the parent chain
    // we may want to cache the definition list at some point when loading is complete
    // although we need it to be dynamic during the loading process when doing any early resolution of the envFlag
    const defs: Array<ConfigItemDefAndSource> = [];
    const isShape = this.envGraph.mode === 'shape';
    for (const [precedence, { source, filterNode }] of this.envGraph.sortedDefinitionSources.entries()) {
      if (!source.configItemDefs[this.key]) continue;
      if (source.disabled) continue;
      if (filterNode && !filterNode.isKeyImported(this.key)) continue;
      defs.push({
        itemDef: source.configItemDefs[this.key],
        source,
        precedence,
        // a re-import (diamond) can be conditional even when the original source is not
        isPresenceUnknown: isShape && (
          source.isPresenceUnknownInShapeLoad || !!filterNode?.isPresenceUnknownInShapeLoad
        ),
      });
    }
    defs.push(...this._internalDefs);
    return defs;
  }

  /** shape mode: whether a normal load might not include this definition at all */
  private isDefPresenceUnknown(def: ConfigItemDefAndSource) {
    return this.envGraph.mode === 'shape' && !!(def.isPresenceUnknown || def.source?.isPresenceUnknownInShapeLoad);
  }

  /**
   * shape mode: every definition of this item is in a source a normal load might skip, so the item might
   * not exist at all
   */
  private get isPresenceUnknownEverywhereInShapeLoad() {
    if (this.envGraph.mode !== 'shape') return false;
    const defs = this.defs;
    return defs.length > 0 && defs.every((def) => this.isDefPresenceUnknown(def));
  }

  /**
   * Like `defs` but filtered to exclude environment-specific data sources.
   * Used by type generation so that generated types are deterministic
   * regardless of which environment is being loaded.
   */
  get defsForTypeGeneration() {
    return this.defs.filter((def) => {
      if (!def.source) return true;
      // env-specific sources (e.g. `.env.local`, `.env.production`) must not affect types
      if (def.source.isEnvSpecific) return false;
      // a plain auto-loaded `.env` is a value source, not a schema source — keys defined
      // only there should not leak into generated types (output stays deterministic
      // regardless of an uncommitted local `.env`)
      if (def.source.isAutoloadedValueSource) return false;
      return true;
    });
  }

  get description() {
    for (const def of this.defs) {
      if (def.itemDef.description) return def.itemDef.description;
    }
  }

  get icon() {
    const explicitIconDec = this.getDec('icon');
    if (explicitIconDec) return explicitIconDec.resolvedValue;
    return this.dataType?.icon;
  }

  get isDeprecated(): boolean {
    const deprecatedDec = this.getDec('deprecated');
    if (!deprecatedDec) return false;
    const val = deprecatedDec.parsedDecorator.simplifiedValue;
    // @deprecated=false explicitly opts out; bare/@deprecated=true/string = deprecated
    return val === true || typeof val === 'string';
  }

  get deprecationMessage(): string | undefined {
    const deprecatedDec = this.getDec('deprecated');
    if (!deprecatedDec) return undefined;
    const val = deprecatedDec.parsedDecorator.simplifiedValue;
    return typeof val === 'string' ? val : undefined;
  }

  /**
   * Whether this item is used only internally by varlock (e.g. a "secret zero" used to
   * resolve _other_ items) and must NOT be injected into the running application.
   * Internal items are still resolved and can be referenced by other items via ref(),
   * but are excluded from the injected env vars, the serialized graph blob, and generated types.
   */
  get isInternal(): boolean {
    const internalDec = this.getDec('internal');
    // an explicit `@internal` / `@internal=false` always wins over a data-type default
    if (internalDec) {
      // bare `@internal` === `@internal=true`; `@internal=false` explicitly opts out
      return internalDec.parsedDecorator.simplifiedValue === true;
    }
    // otherwise fall back to the data type's default (e.g. a service-account token type)
    return this.dataType?.isInternal ?? false;
  }
  get docsLinks() {
    // matching { url, description } from OpenAPI
    const links: Array<{ url: string, description?: string }> = [];

    // add docs info from the data type
    if (this.dataType?.docsEntries) {
      for (const entry of this.dataType.docsEntries) {
        if (_.isPlainObject(entry)) links.push(entry);
        else links.push({ url: entry });
      }
    }

    const docsUrlDec = this.getDec('docsUrl');
    if (docsUrlDec) {
      links.push({ url: docsUrlDec.resolvedValue });
    }

    const docsDecs = this.getDecFns('docs');
    for (const docsDec of docsDecs) {
      const decVal = docsDec.resolvedValue;
      if (!decVal.arr || !_.isArray(decVal.arr)) throw new Error('expected an array of docs() args');
      if (decVal.arr.length === 1) {
        links.push({ url: decVal.arr[0] });
      } else if (decVal.arr.length === 2) {
        links.push({ url: decVal.arr[1], description: decVal.arr[0] });
      }
    }
    return links;
  }

  /**
   * Tags attached via one or more `@tag(...)` calls, used by the `--filter` CLI flag and the
   * `filter=` codegen decorator arg (e.g. `--filter="#tag1"`, `filter=#tag1`). Resolved eagerly in
   * `process()` — unlike `docsLinks` (read lazily after full resolution) — because code generation
   * needs tags before `resolveEnvValues()` runs, and `@tag(...)` args are always static tag names.
   */
  _tags: Array<string> = [];
  get tags(): Array<string> { return this._tags; }

  /** Whether the resolved value came from a process.env override rather than file definitions */
  get isOverridden() {
    return this.key in this.envGraph.overrideValues;
  }

  /**
   * Returns the definition+source that would provide the value resolver
   * (i.e. the "winning" definition), or undefined if no definition has a resolver.
   * This is useful for explaining where a value comes from regardless of overrides.
   */
  get activeValueDef(): ConfigItemDefAndSource | undefined {
    const hasInternalResolver = this._internalDefs.some((d) => d.itemDef.resolver);
    for (const def of this.defs) {
      if (def.itemDef.resolver) {
        // Skip truly empty static values when an internal fallback exists
        // (e.g. VARLOCK_ENV= to attach decorators). Do not treat false/0 as empty.
        if (
          hasInternalResolver
          && def.itemDef.resolver instanceof StaticValueResolver
          && (def.itemDef.resolver.staticValue === undefined || def.itemDef.resolver.staticValue === '')
        ) {
          continue;
        }
        return def;
      }
    }
  }

  get valueResolver() {
    // special case for process.env overrides - always return the static value
    if (this.isOverridden) {
      return new StaticValueResolver(this.envGraph.overrideValues[this.key]);
    }

    const hasInternalResolver = this._internalDefs.some((d) => d.itemDef.resolver);
    for (const def of this.defs) {
      if (def.itemDef.resolver) {
        // Skip truly empty static values when an internal fallback exists
        // (e.g. VARLOCK_ENV= to attach decorators). Do not treat false/0 as empty.
        if (
          hasInternalResolver
          && def.itemDef.resolver instanceof StaticValueResolver
          && (def.itemDef.resolver.staticValue === undefined || def.itemDef.resolver.staticValue === '')
        ) {
          continue;
        }
        return def.itemDef.resolver;
      }
    }
  }

  allDecorators: Array<ItemDecoratorInstance> = [];
  effectiveDecorators: Record<string, ItemDecoratorInstance> = {};
  effectiveDecoratorFns: Record<string, Array<ItemDecoratorInstance>> = {};

  getDec(decoratorName: string) {
    return this.effectiveDecorators[decoratorName];
  }
  getDecFns(decoratorName: string) {
    return this.effectiveDecoratorFns[decoratorName] || [];
  }
  async resolveDecorators() {
    // ensures all decorator values have been resolved
    for (const dec of Object.values(this.effectiveDecorators)) {
      await dec.resolve();
    }
    for (const decs of Object.values(this.effectiveDecoratorFns)) {
      for (const dec of decs) {
        await dec.resolve();
      }
    }
  }


  /**
   * provisional (static/deterministic) data type instance - used for type generation.
   * When the type spec has dynamic (resolver-valued) parts, the final instance is built
   * during resolve() into _resolvedDataType; use `effectiveDataType` for coercion etc.
   */
  dataType?: EnvGraphDataType;
  /** final data type instance after dynamic type spec parts resolved (see dataType) */
  _resolvedDataType?: EnvGraphDataType;
  get effectiveDataType() { return this._resolvedDataType ?? this.dataType; }
  /** parsed @type spec - carries deferred resolvers when parts are dynamic */
  private _typeSpecPlan?: TypeSpecPlan;
  /** deprecation findings from the type spec - filled at plan time and again at the final build */
  private _typeSpecWarnings: Array<SchemaError> = [];

  /** @internal shape mode: item decorators coming from definitions a normal load might skip */
  private _unknownPresenceDecorators = new WeakSet<ItemDecoratorInstance>();

  /** shape mode: whether a normal load might not include this decorator at all */
  private isDecoratorPresenceUnknown(dec?: ItemDecoratorInstance) {
    return this.envGraph.mode === 'shape'
      && !!dec
      && (this._unknownPresenceDecorators.has(dec) || !!dec.dataSource?.isPresenceUnknownInShapeLoad);
  }

  _schemaErrors: Array<SchemaError> = [];
  get resolverSchemaErrors() {
    const valueUnknownByDef = this.isValueUnknownByUncertainDefInShapeLoad();
    const typeUnknownByPresence = this.isDecoratorPresenceUnknown(this.getDec('type'));
    return [
      ...(valueUnknownByDef ? [] : this.valueResolver?.schemaErrors || []),
      ...(typeUnknownByPresence ? [] : (this._typeSpecPlan?.deferred ?? []).flatMap((d) => d.resolver.schemaErrors)),
    ];
  }
  get decoratorSchemaErrors() {
    return _.values(this.allDecorators)
      .filter((d) => !this.isDecoratorPresenceUnknown(d))
      .flatMap((d) => d.schemaErrors);
  }

  private isProcessed = false;
  async process() {
    if (this.isProcessed) return;
    this.isProcessed = true;

    // process value resolver
    for (const def of this.defs) {
      if (def.itemDef.parsedValue && !def.itemDef.resolver) {
        def.itemDef.resolver = convertParsedValueToResolvers(
          def.itemDef.parsedValue,
          def.source!, // parsedValue is only set for source-backed defs
          this.envGraph.registeredResolverFunctions,
        );
        const malformedFnCall = getMalformedFunctionCallError(def.itemDef.parsedValue);
        if (malformedFnCall && !this.isDefPresenceUnknown(def)) this._schemaErrors.push(malformedFnCall);
      }
      await def.itemDef.resolver?.process(this);
    }

    // process decorators and decorator value resolvers
    for (const def of this.defs) {
      const defPresenceUnknown = this.isDefPresenceUnknown(def);
      def.itemDef.decorators = def.itemDef.parsedDecorators?.map(
        (d) => new ItemDecoratorInstance(this, def.source!, d),
      );
      // track all non fn call decs used in this definition - so we can error if used twice
      const decKeysInThisDef = new Set<string>();
      const allDecsInThisDef = def.itemDef.decorators?.map((d) => d.name);
      for (const dec of def.itemDef.decorators || []) {
        if (defPresenceUnknown) this._unknownPresenceDecorators.add(dec);
        await dec.process();
        this.allDecorators?.push(dec);
        // roll up active decorators
        if (dec.isFunctionCall) {
          // collects all function calls into an array
          this.effectiveDecoratorFns[dec.name] ||= [];
          this.effectiveDecoratorFns[dec.name].push(dec);
        } else {
          if (decKeysInThisDef.has(dec.name) && !dec._errors.length) {
            dec._errors.push(new SchemaError(`decorator @${dec.name} cannot be used twice in same definition`));
            continue;
          }
          if (dec.incompatibleWith) {
            for (const otherDecName of dec.incompatibleWith) {
              if (allDecsInThisDef?.includes(otherDecName)) {
                dec._errors.push(new SchemaError(`decorator @${dec.name} is incompatible with @${otherDecName} in the same definition`));
                continue;
              }
            }
          }

          // takes a single decorator as the one with most precedence
          this.effectiveDecorators[dec.name] ||= dec;
        }
        decKeysInThisDef.add(dec.name);
      }
    }

    // A dual-form decorator (function OR value, e.g. @proxy) is mutually exclusive
    // per item: you can't both route with @proxy(...) and set @proxy=passthrough.
    for (const [name, valueDec] of Object.entries(this.effectiveDecorators)) {
      const fnDecs = this.effectiveDecoratorFns[name];
      if (
        valueDec.isFunctionOrValue
        && fnDecs?.length
        && (this.envGraph.mode !== 'shape' || (!this.isDecoratorPresenceUnknown(valueDec) && fnDecs.some((d) => !this.isDecoratorPresenceUnknown(d))))
      ) {
        valueDec._errors.push(new SchemaError(
          `@${name} cannot be used as both a value (@${name}=...) and a function (@${name}(...)) on the same item`,
        ));
      }
    }

    // resolve @tag(...) eagerly - see the `tags` getter comment for why
    for (const tagDec of this.getDecFns('tag')) {
      const tagUncertain = this.isDecoratorPresenceUnknown(tagDec);
      const decVal = await tagDec.resolve();
      const tags: Array<string> = decVal?.arr && _.isArray(decVal.arr) ? decVal.arr.map((t: any) => String(t)) : [];
      if (!tags.length) {
        if (!tagUncertain) this._schemaErrors.push(new SchemaError('@tag requires at least one tag name, e.g. @tag(billing)'));
        continue;
      }
      for (const tag of tags) {
        // enforce selector-safe tag names, so every tag stays reachable via a `#tagname` filter
        if (!TAG_NAME_REGEX.test(tag)) {
          if (!tagUncertain) this._schemaErrors.push(new SchemaError(`@tag - invalid tag name "${tag}"`, { tip: TAG_NAME_RULES }));
        } else if (!this._tags.includes(tag)) {
          this._tags.push(tag); // duplicates (e.g. across multiple @tag calls) collapse silently
        }
      }
    }

    const typeDec = this.getDec('type');
    const typeDecUncertain = this.isDecoratorPresenceUnknown(typeDec);
    const typeDecParsedValue = typeDec?.parsedDecorator.value;
    if (typeDecParsedValue) {
      // shape mode: the winning @type comes from a source a normal load might skip, so coercion/validation
      // results depend on whether that source is loaded (still build provisional dataType for typegen)
      if (typeDecUncertain) this._validityUnknownInShapeLoad = true;
      try {
        this._typeSpecPlan = buildTypeSpecPlan({
          registry: this.envGraph.dataTypesRegistry,
          resolverFns: this.envGraph.registeredResolverFunctions,
          dataSource: typeDec!.dataSource,
          warnings: this._typeSpecWarnings,
        }, typeDecParsedValue);
        // dynamic parts (option values / whole type) go through the normal resolver
        // lifecycle - process now (validates args, registers deps), resolve during item
        // resolution just before coercion
        for (const d of this._typeSpecPlan.deferred) {
          d.resolver.process(typeDec);
        }
        // provisional instance: deterministic (dynamic parts omitted/candidate-substituted),
        // used for type generation and any pre-resolution introspection
        this.dataType = this._typeSpecPlan.build();
      } catch (err) {
        if (!typeDecUncertain) {
          this._schemaErrors.push(err instanceof SchemaError ? err : new SchemaError(err as Error));
        }
      }
    } else {
      // if no type is set explicitly, we can try to use inferred type from the resolver
      // currently only static value / literal resolvers do this - but you can imagine another
      // resolver knowing the type ahead of time
      // (maybe we only want to do this if the value is set in a schema file? or if all inferred types match?)
      this.dataType = this.inferDataTypeFromResolver() ?? this.envGraph.dataTypesRegistry.string();
    }

    // shape mode: if every definition of this item is from an uncertain source, its value is unknown even if
    // later steps bail early before resolve()
    if (this.isPresenceUnknownEverywhereInShapeLoad) {
      this._valueUnknownInShapeLoad = true;
    }
  }

  /** infer a data type instance from the shape of the (untyped) value resolver */
  private inferDataTypeFromResolver(): EnvGraphDataType | undefined {
    const registry = this.envGraph.dataTypesRegistry;
    const resolver = this.valueResolver;
    if (!resolver) return undefined;

    // a literal value (`ITEM=[a, b]` / `ITEM={k=v}`) implies a composite type - same
    // principle as an unquoted `123` inferring number below
    if (resolver instanceof ArrayLiteralResolver) {
      // when every element infers the same scalar type (e.g. `[8080, 3000]`), carry it through
      const elementTypes = _.uniq((resolver.arrArgs ?? []).map((r) => r.inferredType));
      const elementTypeName = (
        elementTypes.length === 1
        && elementTypes[0] !== undefined
        && ['number', 'boolean'].includes(elementTypes[0])
      ) ? elementTypes[0] : 'string';
      return registry.array({ element: registry[elementTypeName](), elementTypeName });
    }
    if (resolver instanceof ObjectLiteralResolver) {
      return registry.record();
    }

    // builtin vars declare an authoritative type on their internal resolver
    // (e.g. VARLOCK_IS_CI is boolean), which wins over inference from a
    // user-provided static value so VARLOCK_IS_CI=0 still coerces to false
    const internalResolver = this._internalDefs.find(
      (d) => d.itemDef.resolver?.inferredType,
    )?.itemDef.resolver;
    const typeSourceResolver = internalResolver ?? resolver;
    const inferredTypeName = typeSourceResolver.inferredType;
    if (inferredTypeName && inferredTypeName in registry) {
      return registry[inferredTypeName](typeSourceResolver.inferredTypeSettings);
    }
    return undefined;
  }

  get dependencyKeys() {
    const valueUnknownByDef = this.isValueUnknownByUncertainDefInShapeLoad();
    const typeUnknownByPresence = this.isDecoratorPresenceUnknown(this.getDec('type'));
    return _.uniq([
      ...(valueUnknownByDef ? [] : this.valueResolver?.deps || []),
      // dynamic @type parts (e.g. minLength=if(eq($APP_MODE, ...), 1, 0)) may reference other items
      ...(typeUnknownByPresence ? [] : (this._typeSpecPlan?.deferred ?? []).flatMap((d) => d.resolver.deps)),
      ...this.metadataDependencyKeys,
    ]);
  }

  /**
   * Just the dependencies of this item's decorator resolvers (e.g. `@required=eq($OTHER, x)`
   * needs OTHER's value) — the subset of {@link dependencyKeys} that must be resolved before
   * {@link resolveMetadata} can run. Used by filtered resolution to resolve only what's needed
   * to evaluate decorator-based filter selectors.
   */
  get metadataDependencyKeys() {
    return _.uniq([
      ..._.values(this.effectiveDecorators)
        .filter((dec) => !this.isDecoratorPresenceUnknown(dec))
        .flatMap((dec) => dec.decValueResolver?.deps || []),
      ..._.values(this.effectiveDecoratorFns).flatMap(
        (decArr) => decArr
          .filter((d) => !this.isDecoratorPresenceUnknown(d))
          .flatMap((d) => d.decValueResolver?.deps || []),
      ),
    ]);
  }

  /**
   * special early resolution helper
   * currently used to resolve the envFlag before everything else has been loaded
   * */
  async earlyResolve() {
    await this.process();

    // process and resolve any other items our env flag depends on
    for (const depKey of this.dependencyKeys) {
      const depItem = this.envGraph.configSchema[depKey];
      if (!depItem) {
        throw new Error(`eager resolution eror - non-existant dependency: ${depKey}`);
      }
      await depItem.earlyResolve();
    }
    await this.resolve();
  }

  _isRequired: boolean = true;
  /**
   * need to track if required-ness is dynamic, e.g. based on current env
   * because that will affect type generation (only _always_ required items are never undefined)
   * */
  _isRequiredDynamic: boolean = false;
  private _isRequiredUnknown = false;
  /** shape mode: requiredness depends on something we could not evaluate, so report not required and unknown */
  private setRequiredUnknown() {
    this._isRequired = false;
    this._isRequiredUnknown = true;
    this._isRequiredDynamic = true;
  }

  private async processRequired() {
    this._isRequiredUnknown = false;
    // shape mode: whether the item exists at all depends on a condition we could not evaluate
    if (this.isPresenceUnknownEverywhereInShapeLoad) {
      this.setRequiredUnknown();
      return;
    }
    try {
      // Pass 1: explicit per-item @required / @optional decorators take highest priority
      for (const def of this.defs) {
        const requiredDecs = def.itemDef.decorators?.filter((d) => d.name === 'required' || d.name === 'optional') || [];
        const requiredDec = requiredDecs[0];
        if (!requiredDec) continue;

        // shape mode: a normal load might not include this definition, so we can't tell if it decides
        if (this.isDefPresenceUnknown(def)) {
          this.setRequiredUnknown();
          return;
        }

        const usingOptional = requiredDec.name === 'optional';

        // need to track if required-ness is dynamic
        // NOTE - if any other resolver ever has a static value, we'll need to change this
        if (requiredDec.decValueResolver?.fnName !== '\0static') {
          this._isRequiredDynamic = true;
        }

        const requiredDecoratorVal = await requiredDec.resolve();
        // if we got an error, we'll bail and the error will be checked later
        if (requiredDec.schemaErrors.some((e) => !e.isWarning)) {
          // but we mark as not required so we don't _also_ get required error
          this._isRequired = false;
          return;
        }
        // shape mode: built from a skipped resolver, so unknown. Optional is the side that reports no false errors
        if (this.resolverUnknownInShapeLoad(requiredDec.decValueResolver)) {
          this.setRequiredUnknown();
          return;
        }
        if (![true, false, undefined].includes(requiredDecoratorVal)) {
          throw new SchemaError('@required/@optional must resolve to a boolean or undefined');
        }
        if (requiredDecoratorVal !== undefined) {
          this._isRequired = usingOptional ? !requiredDecoratorVal : requiredDecoratorVal;
          return;
        }
      }

      // Pass 2: @defaultRequired from source files
      for (const def of this.defs) {
        const defaultRequiredDec = def.source?.getRootDec('defaultRequired');
        if (!defaultRequiredDec) continue;

        if (this.isDefPresenceUnknown(def)) {
          this.setRequiredUnknown();
          return;
        }

        const defaultRequiredVal = await defaultRequiredDec.resolve();
        // @defaultRequired = true/false
        if (_.isBoolean(defaultRequiredVal)) {
          this._isRequired = defaultRequiredVal;
          return;

        // @defaultRequired = infer
        // we infer based on if a value is set in this source
        } else if (defaultRequiredVal === 'infer') {
          if (def.itemDef.resolver) {
            if (def.itemDef.resolver instanceof StaticValueResolver) {
              this._isRequired = def.itemDef.resolver.staticValue !== undefined && def.itemDef.resolver.staticValue !== '';
            } else {
              this._isRequired = true;
            }
          } else {
            this._isRequired = false;
          }
          return;
        } else {
          throw new SchemaError('@defaultRequired must resolve to a boolean or "infer"');
        }
      }
    } catch (err) {
      this._schemaErrors.push(err instanceof SchemaError ? err : new SchemaError(err as Error));
    }
  }
  get isRequired() { return this._isRequired; }
  get isRequiredDynamic() { return this._isRequiredDynamic; }
  /**
   * Shape mode: `@required`/`@optional` depends on a skipped resolver, so whether the item is required is
   * unknown. `isRequired` is then false. Always false in default mode.
   */
  get isRequiredUnknownInShapeLoad() { return this._isRequiredUnknown; }


  _isSensitive: boolean = true;
  _sensitiveExplicitlySet = false;
  /** set when {@link checkSensitiveIsPlausible} already reported something more specific */
  _sensitiveIsImplausible = false;
  /** how sensitivity was determined (undefined = the global default that items are sensitive) */
  _sensitiveSource?: 'explicit' | 'data-type' | 'resolver' | 'default-decorator' | 'prefix' | 'proxy';
  get isSensitive(): boolean {
    return this._isSensitive;
  }
  private _isSensitiveUnknown = false;
  /**
   * Shape mode: `@sensitive`/`@public` depends on a skipped resolver, so whether the item is sensitive is
   * unknown. `isSensitive` is then true. Always false in default mode.
   */
  get isSensitiveUnknownInShapeLoad() { return this._isSensitiveUnknown; }
  /** sensitive because the schema says so, not as a fail-closed guess about an unknown sensitivity */
  get isKnownSensitive() { return this._isSensitive && (!this._isSensitiveUnknown || this._probingAsSensitive); }
  /** @internal shape mode: set while the sensitive-only checks run to see what they would say if it were */
  private _probingAsSensitive = false;
  /**
   * @internal shape mode: whether the item is valid depends on a skipped resolver (a requiredness or
   * sensitivity that is unknown, and a value that would fail if it turned out to apply). The value is then
   * reported as unknown rather than as valid.
   */
  private _validityUnknownInShapeLoad = false;
  /**
   * Shape mode, unknown sensitivity: run sensitive-only checks as if the item were sensitive, undo whatever
   * they reported, and say whether one of them was a real error.
   */
  private wouldFailIfSensitive(runChecks: () => void): boolean {
    const schemaErrorCount = this._schemaErrors.length;
    const validationErrorsBefore = this.validationErrors;
    const implausibleBefore = this._sensitiveIsImplausible;
    this._probingAsSensitive = true;
    try {
      runChecks();
    } finally {
      this._probingAsSensitive = false;
    }
    const added = [
      ...this._schemaErrors.slice(schemaErrorCount),
      ...(this.validationErrors ?? []).filter((e) => !validationErrorsBefore?.includes(e)),
    ];
    this._schemaErrors.length = schemaErrorCount;
    this.validationErrors = validationErrorsBefore;
    this._sensitiveIsImplausible = implausibleBefore;
    return added.some((e) => !e.isWarning);
  }
  /** shape mode: whether a resolver's last result depends on a skipped one. Always false in default mode */
  private resolverUnknownInShapeLoad(resolver?: Resolver) {
    return this.envGraph.mode === 'shape' && !!resolver?.resultUnknownInShapeLoad;
  }
  /** shape mode: `@sensitive`/`@public` depends on a skipped resolver, so take the safe side (sensitive) */
  private setSensitivityUnknown() {
    this._isSensitive = true;
    this._isSensitiveUnknown = true;
    this._sensitiveExplicitlySet = true;
    this._sensitiveSource = 'explicit';
  }

  /** how this item's sensitivity was determined — used by `varlock explain` */
  get sensitiveSource(): 'explicit' | 'data-type' | 'resolver' | 'default-decorator' | 'prefix' | 'proxy' | 'default' {
    return this._sensitiveSource ?? 'default';
  }

  /** how this item's @internal status was determined, or undefined if not internal */
  get internalSource(): 'explicit' | 'data-type' | undefined {
    if (!this.isInternal) return undefined;
    return this.getDec('internal') ? 'explicit' : 'data-type';
  }

  /**
   * Whether runtime leak detection scans output (responses, etc.) for this item's value.
   * Defaults to true for sensitive items; can be disabled per-item via
   * `@sensitive={preventLeaks=false}` for secrets that legitimately leave the system
   * (e.g. an API endpoint that returns a secret to another service).
   * Note: this only opts out of leak detection — the value is still redacted in logs.
   */
  _preventLeaks: boolean = true;
  get preventLeaks(): boolean {
    return this._preventLeaks;
  }

  /**
   * Whether this item's value is redacted from console and stdout/stderr output.
   * Defaults to true for sensitive items; can be disabled per-item via
   * `@sensitive={redact=false}` for values a program legitimately prints
   * (e.g. a script that outputs a token for another tool).
   * Note: this only opts out of output redaction - leak detection still applies.
   */
  _redact: boolean = true;
  get redact(): boolean {
    return this._redact;
  }

  /**
   * Acknowledges that this item's value is short enough to collide with ordinary
   * text, silencing that warning. For secrets that are short by nature and cannot
   * be lengthened (a one-time code, a PIN), where the collision risk is real but
   * there is nothing to fix. Redaction still applies - this only says the warning
   * has been read and accepted.
   */
  _allowShortValue: boolean = false;
  get allowShortValue(): boolean {
    return this._allowShortValue;
  }
  /**
   * Kinds of item that can never be meaningfully sensitive.
   *
   * An explicit `@sensitive` errors, `@defaultSensitive` warns. The default is what a
   * hand-written schema inherits, so it sweeps in every port, flag and env name in the
   * file, and failing those is a bigger break than the problem warrants.
   *
   * Nothing here demotes the item. Sensitivity is what `@dynamic` defaults to, so making
   * one of these public would also make it `@static` and eligible to be inlined into a
   * build - a silent runtime behavior change, which belongs in a breaking release.
   */
  private checkSensitiveIsPlausible() {
    // an unknown sensitivity is true only to be safe, so nothing is reported about it
    if (!this.isKnownSensitive || this.isBuiltin) return;
    // a specific message here replaces the generic length rules rather than stacking on top
    const flag = (explicit: SchemaError, implicit: SchemaError) => {
      this._sensitiveIsImplausible = true;
      this._schemaErrors.push(this._sensitiveExplicitlySet ? explicit : implicit);
    };

    if (this.dataType?.coercedType === 'boolean') {
      flag(
        new SchemaError('a boolean value cannot be sensitive', {
          tip: 'A boolean carries no secret, and redacting it would rewrite every "true"/"false" in logs and proxied response bodies.\nMark it `@sensitive=false` (or `@public`).\nIf this really is a secret, make it a string instead: `@type=string`, or quote the value.',
        }),
        new SchemaError('sensitive, but a boolean carries no secret to protect', {
          isWarning: true,
          tip: 'Redacting it would rewrite every "true"/"false" in logs and proxied responses.\nMark it `@sensitive=false` (or `@public`) - `@defaultSensitive` is what made it sensitive.',
        }),
      );
      return;
    }

    // beyond never being redacted, a number has already dropped leading zeros (an `007123`
    // OTP resolves to 7123) and rounded anything past 2^53
    if (this.dataType?.coercedType === 'number' || this.dataType?.coercedType === 'int') {
      flag(
        new SchemaError('a number value cannot be sensitive', {
          tip: 'Redaction only replaces strings, so a number is never actually masked.\nMake it a string instead: add `@type=string`, or quote the value (`PIN="007123"`).',
        }),
        new SchemaError('sensitive, but a number is never redacted', {
          isWarning: true,
          code: SENSITIVE_NUMBER_NOT_REDACTED,
          tip: 'Redaction only replaces strings, so this value appears as-is in logs and proxied responses.\nIf it is not a secret, mark it `@sensitive=false` (or `@public`) - `@defaultSensitive` is what made it sensitive.\nIf it is, make it a string: add `@type=string`, or quote the value.',
        }),
      );
    }

    // the env flag drives @import(enabled=...) / forEnv() and is echoed by most tools in
    // the stack - it is a mode name ("dev", "production"), never a secret
    if (this.envGraph.sortedDataSources.some((source) => source._envFlagKey === this.key)) {
      flag(
        new SchemaError('@sensitive cannot be used on the @currentEnv item', {
          tip: 'The current env name is not a secret, and redacting it rewrites the env name everywhere it appears.\nMark it `@sensitive=false` (or `@public`).',
        }),
        new SchemaError('sensitive, but the @currentEnv item is not a secret', {
          isWarning: true,
          tip: 'Redacting it rewrites the env name everywhere it appears in logs and proxied responses.\nMark it `@sensitive=false` (or `@public`) - `@defaultSensitive` is what made it sensitive.',
        }),
      );
    }
  }

  private async processSensitive() {
    // Resolve the normal sensitivity signals first (so @sensitive/@public schema
    // validation still runs), then force sensitivity for @proxy-managed items below.
    await this.resolveSensitiveSource();
    const hasProxy = this.getDecFns('proxy').length > 0;
    // shape mode: when every @proxy comes from a definition a normal load might not include, it might not
    // apply, so sensitivity is unknown (and sensitive, the safe side) rather than forced
    const proxyIsUnknown = hasProxy && this.envGraph.mode === 'shape' && !this.defs.some((def) => (
      !this.isDefPresenceUnknown(def)
      && def.itemDef.decorators?.some((d) => d.name === 'proxy' && d.isFunctionCall)
    ));
    if (proxyIsUnknown && !this._isSensitive) this.setSensitivityUnknown();
    this.checkSensitiveIsPlausible();
    if (this._isSensitiveUnknown && this.wouldFailIfSensitive(() => this.checkSensitiveIsPlausible())) {
      this._validityUnknownInShapeLoad = true;
    }

    // @proxy-managed items are always sensitive: the proxied child only ever sees a
    // placeholder while the real value is injected at the wire, so force sensitivity
    // regardless of any @public / @sensitive=false signal.
    if (hasProxy && !proxyIsUnknown) {
      // If the author explicitly made it public, warn that @proxy wins — otherwise
      // the override is silent and surprising.
      if (this._sensitiveExplicitlySet && !this._isSensitive) {
        this._schemaErrors.push(new SchemaError(
          '@proxy implies @sensitive — the @public / @sensitive=false on this item is overridden (its value is still proxied as a placeholder).',
          { isWarning: true },
        ));
      }
      this._isSensitive = true;
      this._isSensitiveUnknown = false;
      this._sensitiveSource = 'proxy';
    }
  }

  private async resolveSensitiveSource() {
    const sensitiveFromDataType = this.dataType?.isSensitive;
    this._isSensitiveUnknown = false;

    // shape mode: whether the item exists at all depends on a condition we could not evaluate
    if (this.isPresenceUnknownEverywhereInShapeLoad) {
      this.setSensitivityUnknown();
      return;
    }

    // Pass 1: explicit per-item @sensitive / @public decorators take highest priority
    for (const def of this.defs) {
      const sensitiveDecs = def.itemDef.decorators?.filter((d) => d.name === 'sensitive' || d.name === 'public') || [];
      const sensitiveDec = sensitiveDecs[0];
      if (!sensitiveDec) continue;

      // shape mode: a normal load might not include this definition, so we can't tell if it decides.
      // Its options and plausibility are not checked either, they may never apply
      if (this.isDefPresenceUnknown(def)) {
        this.setSensitivityUnknown();
        return;
      }

      const usingPublic = sensitiveDec.name === 'public';

      // options-object form: `@sensitive={preventLeaks=false}` — carries per-item
      // runtime-protection options. `enabled` toggles sensitivity itself (defaults to
      // true, and may be a function for dynamic control, e.g. enabled=forEnv(prod)).
      if (sensitiveDec.parsedDecorator.value instanceof ParsedEnvSpecObjectLiteral) {
        if (usingPublic) {
          this._schemaErrors.push(new SchemaError('@public does not accept options - use @sensitive={...} on sensitive items'));
          return;
        }
        const resolved = await sensitiveDec.resolve() as Record<string, any> | undefined;
        if (sensitiveDec.schemaErrors.some((e) => !e.isWarning)) return;
        // shape mode: an `enabled` built from a skipped resolver is unknown. The other options still apply
        if (this.resolverUnknownInShapeLoad(sensitiveDec.decValueResolver?.objArgs?.enabled)) {
          this.applySensitiveOptions({ ...resolved, enabled: true });
          this.setSensitivityUnknown();
          return;
        }
        this._isSensitive = this.applySensitiveOptions(resolved ?? {});
        this._sensitiveExplicitlySet = true;
        this._sensitiveSource = 'explicit';
        return;
      }
      // an array literal is never valid here — guide toward the object form
      if (sensitiveDec.parsedDecorator.value instanceof ParsedEnvSpecArrayLiteral) {
        this._schemaErrors.push(new SchemaError('@sensitive expects options as an object, e.g. @sensitive={preventLeaks=false}'));
        return;
      }

      const sensitiveDecValue = await sensitiveDec.resolve();
      if (sensitiveDec.schemaErrors.some((e) => !e.isWarning)) return;
      // shape mode: built from a skipped resolver, so unknown
      if (this.resolverUnknownInShapeLoad(sensitiveDec.decValueResolver)) {
        this.setSensitivityUnknown();
        return;
      }
      if (![true, false, undefined].includes(sensitiveDecValue)) {
        this._schemaErrors.push(new SchemaError('@sensitive/@public must resolve to a boolean or undefined'));
        return;
      }
      if (sensitiveDecValue !== undefined) {
        this._isSensitive = usingPublic ? !sensitiveDecValue : sensitiveDecValue;
        this._sensitiveExplicitlySet = true;
        this._sensitiveSource = 'explicit';
        return;
      }
    }

    // Pass 2: @defaultSensitive from source files (skipped if data type specifies sensitivity)
    if (sensitiveFromDataType === undefined) {
      for (const def of this.defs) {
        const defaultSensitiveDec = def.source?.getRootDec('defaultSensitive');
        if (!defaultSensitiveDec) continue;
        if (this.isDefPresenceUnknown(def)) {
          this.setSensitivityUnknown();
          return;
        }
        // items can be early-resolved (e.g. as a dependency of @disable) before their source
        // has processed its root decorators, so make sure this one is processed (no-op if it already was)
        await defaultSensitiveDec.process();
        // no resolver means processing failed, and the error is already recorded on the decorator
        if (!defaultSensitiveDec.decValueResolver) continue;

        if (defaultSensitiveDec.decValueResolver.fnName === 'inferFromPrefix') {
          const prefix = defaultSensitiveDec.decValueResolver.arrArgs![0].staticValue;
          if (!_.isString(prefix)) {
            this._schemaErrors.push(new SchemaError('@defaultSensitive inferFromPrefix() requires a single string argument'));
            return;
          }
          this._isSensitive = !this.key.startsWith(prefix);
          this._sensitiveSource = 'prefix';
          return;
        } else {
          const defaultSensitiveVal = await defaultSensitiveDec.resolve();
          if (!_.isBoolean(defaultSensitiveVal)) {
            this._schemaErrors.push(new SchemaError('@defaultSensitive must resolve to a boolean value'));
          } else {
            this._isSensitive = defaultSensitiveVal;
            this._sensitiveSource = 'default-decorator';
            return;
          }
        }
      }
    }

    if (sensitiveFromDataType !== undefined) {
      this._isSensitive = sensitiveFromDataType;
      this._sensitiveSource = 'data-type';
    }
  }

  /**
   * Apply named options from the `@sensitive={...}` form.
   * Returns whether the item is sensitive (the `enabled` option, defaulting to true) —
   * `enabled` may be static or a function, allowing dynamic control of sensitivity.
   */
  private applySensitiveOptions(opts: Record<string, any>): boolean {
    let enabled = true;
    for (const optKey of Object.keys(opts)) {
      if (optKey === 'enabled') {
        if (typeof opts[optKey] !== 'boolean') {
          this._schemaErrors.push(new SchemaError('@sensitive enabled option must resolve to a boolean'));
          continue;
        }
        enabled = opts[optKey];
      } else if (optKey === 'preventLeaks') {
        if (typeof opts[optKey] !== 'boolean') {
          this._schemaErrors.push(new SchemaError('@sensitive preventLeaks option must be a boolean'));
          continue;
        }
        this._preventLeaks = opts[optKey];
      } else if (optKey === 'redact' || optKey === 'redactLogs') {
        // `redactLogs` is the deprecated alias (the root decorator was renamed to @redact)
        if (optKey === 'redactLogs') {
          this._schemaErrors.push(new SchemaError('@sensitive option "redactLogs" is deprecated, use "redact" instead', { isWarning: true }));
        }
        if (typeof opts[optKey] !== 'boolean') {
          this._schemaErrors.push(new SchemaError(`@sensitive ${optKey} option must be a boolean`));
          continue;
        }
        this._redact = opts[optKey];
      } else if (optKey === 'allowShortValue') {
        if (typeof opts[optKey] !== 'boolean') {
          this._schemaErrors.push(new SchemaError('@sensitive allowShortValue option must be a boolean'));
          continue;
        }
        this._allowShortValue = opts[optKey];
      } else {
        this._schemaErrors.push(new SchemaError(`@sensitive: unknown option "${optKey}". Valid options: enabled, preventLeaks, redact, allowShortValue`));
      }
    }
    return enabled;
  }

  _isDynamic: boolean = true;
  get isDynamic(): boolean {
    return this._isDynamic;
  }

  /**
   * The explicit `@dynamic` / `@static` decorator that decides this item's dynamic state, if
   * any - the first one found across the item's definitions (same precedence as
   * {@link processDynamic}).
   */
  private getExplicitDynamicDecorator() {
    for (const def of this.defs) {
      const dynamicDec = def.itemDef.decorators?.find((d) => d.name === 'dynamic' || d.name === 'static');
      if (dynamicDec) return dynamicDec;
    }
    return undefined;
  }

  /**
   * @internal In shape mode: whether this item's value comes from a resolver that was skipped (or from an
   * item whose value does), so an empty value means "unknown" rather than "unset". Only the value is
   * considered, not decorators, so an empty item with a skipped `@sensitive` still fails a required check.
   */
  get isValueUnknownInShapeLoad(): boolean {
    return this._valueUnknownInShapeLoad;
  }
  /** set once the value resolver has run, so dependents don't re-walk the resolver tree on every read */
  private _valueUnknownInShapeLoad = false;
  /**
   * @internal shape mode: sources with a `@setValuesBulk` whose data (or whether it applies at all) could not
   * be read. Each might set or overwrite this item in its own source, whatever it held before.
   */
  _unknownBulkSourcesInShapeLoad = new Set<EnvGraphDataSource>();

  /**
   * shape mode: whether the winning value definition itself comes from a source a normal load might skip
   * (so its resolver deps and schema errors may not exist in a normal load).
   */
  private isValueUnknownByUncertainDefInShapeLoad(): boolean {
    if (this.envGraph.mode !== 'shape' || this.isOverridden) return false;
    if (this.isPresenceUnknownEverywhereInShapeLoad) return true;
    const winner = this.activeValueDef;
    return !!(winner && this.isDefPresenceUnknown(winner));
  }

  /**
   * @internal shape mode: whether a normal load might give this item a different value than the one the shape load
   * reads, because of a definition that might not be included, or a bulk that might overwrite it.
   * An override from process.env wins over every file, so it is always known.
   */
  isValueUnknownByPresenceInShapeLoad(): boolean {
    if (this.isValueUnknownByUncertainDefInShapeLoad()) return true;
    if (this.envGraph.mode !== 'shape' || this.isOverridden) return false;
    if (!this._unknownBulkSourcesInShapeLoad.size) return false;
    // an unknown bulk overwrites whatever is in its source, so it only matters if it is at least as high
    // in precedence as the winning definition. A known definition strictly above it still wins.
    const winner = this.activeValueDef;
    const winnerPrecedence = winner?.precedence ?? Infinity;
    const bulkPrecedence = this.envGraph.sortedDefinitionSources.findIndex(({ source, filterNode }) => (
      this._unknownBulkSourcesInShapeLoad.has(source)
      && !source.disabled
      && (!filterNode || filterNode.isKeyImported(this.key))
    ));
    return bulkPrecedence !== -1 && bulkPrecedence <= winnerPrecedence;
  }

  /**
   * Record the error for a required item with no value. A `@dynamic=boot` item is exempt when
   * the graph is resolving for a freeze (`deferBootRequired`): its value arrives at boot, where
   * the frozen env checks it. Otherwise the error says what kind of item it is, since "required
   * but empty" alone doesn't explain why a per-instance value is expected here.
   */
  private checkRequiredWhenEmpty() {
    if (!this.isRequired) return;
    if (this.isBootDynamic && this.envGraph.deferBootRequired) return;
    this.validationErrors = [
      new EmptyRequiredValueError(undefined, this.isBootDynamic ? {
        tip: `${this.key} is @dynamic=boot: it is set on each instance at process start. `
        + 'Set it in your environment to run locally, or give it a default in the schema.',
      } : undefined),
    ];
  }

  /** whether any part of this item's `@type` is computed rather than written literally */
  get hasComputedType(): boolean {
    return !!this._typeSpecPlan?.deferred.length;
  }

  /**
   * `@dynamic=boot`: the value is bound at process start on each instance (a platform-assigned
   * PORT, pod identity, an operator's `docker run -e`). Under `varlock freeze` it is frozen like
   * everything else, but the frozen value is only a default the environment may override at boot
   * (see lib/frozen-boot-keys).
   *
   * `boot` must be written literally, so this is knowable from the schema alone (before any
   * resolution) - the graph relies on that for its boot dependency check.
   */
  get isBootDynamic(): boolean {
    const dynamicDec = this.getExplicitDynamicDecorator();
    if (!dynamicDec || dynamicDec.name !== 'dynamic') return false;
    const resolver = dynamicDec.decValueResolver;
    return !!resolver?.isStatic && resolver.staticValue === 'boot';
  }

  private async processDynamic() {
    try {
      // Pass 1: explicit per-item @dynamic / @static decorators take highest priority
      const dynamicDec = this.getExplicitDynamicDecorator();
      if (dynamicDec) {
        const usingStatic = dynamicDec.name === 'static';
        const dynamicDecValue = await dynamicDec.resolve();
        if (dynamicDec.schemaErrors.some((e) => !e.isWarning)) return;
        if (dynamicDecValue === 'boot') {
          // boot-bound items are dynamic (never inlined at build) plus more - see isBootDynamic
          if (usingStatic || !dynamicDec.decValueResolver?.isStatic) {
            throw new SchemaError('@dynamic=boot must be written literally, not computed (and @static has no boot form)');
          }
          this._isDynamic = true;
          return;
        }
        if (![true, false, undefined].includes(dynamicDecValue)) {
          throw new SchemaError('@dynamic/@static must resolve to a boolean or undefined');
        }
        if (dynamicDecValue !== undefined) {
          this._isDynamic = usingStatic ? !dynamicDecValue : dynamicDecValue;
          return;
        }
      }

      // Pass 2: @defaultDynamic from source files
      for (const def of this.defs) {
        const defaultDynamicDec = def.source?.getRootDec('defaultDynamic');
        if (!defaultDynamicDec) continue;

        const defaultDynamicVal = await defaultDynamicDec.resolve();
        if (_.isBoolean(defaultDynamicVal)) {
          this._isDynamic = defaultDynamicVal;
          return;
        }
        if (defaultDynamicVal === 'inferFromSensitive') {
          this._isDynamic = this._isSensitive;
          return;
        }
        throw new SchemaError('@defaultDynamic must resolve to true, false, or inferFromSensitive');
      }
    } catch (err) {
      this._schemaErrors.push(err instanceof SchemaError ? err : new SchemaError(err as Error));
      return;
    }

    // Default behavior: dynamic state follows sensitivity.
    this._isDynamic = this._isSensitive;
  }


  get errors() {
    return _.compact([
      ...this._schemaErrors || [],
      this._builtinValueUsed ? this._builtinUsageWarning : undefined,
      ...this._typeSpecWarnings,
      ...this.resolverSchemaErrors || [],
      ...this.decoratorSchemaErrors || [],
      this.resolutionError,
      this.coercionError,
      ...this.validationErrors || [],
    ]);
  }

  get validationState(): 'warn' | 'error' | 'valid' {
    const errors = this.errors;
    if (!errors.length) return 'valid';
    return _.some(errors, (e) => !e.isWarning) ? 'error' : 'warn';
  }

  /** resolved value _before coercion_ */
  resolvedRawValue?: ResolvedValue;
  isResolved = false;
  /** resolved value after coercion */
  resolvedValue?: ResolvedValue;
  isValidated = false;

  resolutionError?: ResolutionError;
  coercionError?: CoercionError;
  validationErrors?: Array<ValidationError>;

  get isCoerced() {
    return this.resolvedRawValue !== this.resolvedValue;
  }

  /**
   * The resolved value serialized to its process.env string form (undefined stays
   * undefined). Scalars stringify naturally; composite types (array/object) use their
   * data type's serialize() (separator-joined or JSON).
   */
  get resolvedEnvStringValue(): string | undefined {
    if (this.resolvedValue === undefined) return undefined;
    const dataType = this.effectiveDataType;
    if (dataType) return dataType.serialize(this.resolvedValue);
    return typeof this.resolvedValue === 'string' ? this.resolvedValue : String(this.resolvedValue);
  }

  /**
   * Whether {@link resolveMetadata} has run — after which isRequired/isSensitive/isDynamic
   * are accurate even though the value may not be resolved yet.
   */
  isMetadataResolved = false;

  /**
   * The metadata half of {@link resolve}: resolves this item's decorators and computes
   * isRequired / isSensitive / isDynamic (including the resolver-implied sensitivity
   * override), WITHOUT touching the value resolver. Any values the decorators themselves
   * reference ({@link metadataDependencyKeys}) must already be resolved.
   *
   * Filtered resolution uses this to evaluate decorator-based `--filter` selectors
   * exactly, then only resolve values for items the filter selects — so an excluded
   * item's value resolver (exec calls, secrets managers, etc.) never runs.
   */
  async resolveMetadata() {
    if (this.isMetadataResolved) return;
    // bail early if we have real schema errors (warnings do not block resolution)
    if (this._schemaErrors.some((e) => !e.isWarning)) return;
    if (this.resolverSchemaErrors.some((e) => !e.isWarning)) return;
    this.isMetadataResolved = true;

    await this.resolveDecorators();
    await this.processRequired();
    await this.processSensitive();

    // proxy-view items skip the impliesSensitive adjustment (it inspects the value
    // resolver, and their real values are handled upstream by the proxy daemon) -
    // but processDynamic still runs below: it reads only decorators, and skipping it
    // would leave e.g. a @sensitive @static item wrongly marked dynamic
    if (!this.envGraph.proxyResolutionView?.[this.key]) {
      // Resolver functions like varlock() and keychain() imply sensitivity —
      // override defaults but respect explicit per-item @sensitive=false / @public
      if (this.valueResolver?.def?.impliesSensitive && !this._sensitiveExplicitlySet) {
        const wasSensitive = this._isSensitive;
        this._isSensitive = true;
        if (!wasSensitive) {
          // the resolver is what actually made this sensitive (it wasn't otherwise)
          this._sensitiveSource = 'resolver';
          const hasSchemaSource = this.defs.some((d) => d.source && d.source.type !== 'overrides');
          if (hasSchemaSource) {
            this._schemaErrors.push(new SchemaError(
              'implicitly treated as @sensitive — add @sensitive to schema',
              { isWarning: true },
            ));
          }
        }
      }
    }
    await this.processDynamic();
  }

  /**
   * Resolution in flight. Items resolve in parallel, and an item can be reached from several places at once
   * (e.g. every `forEnv()` resolving the current-env item through earlyResolve while it is still pending), so
   * concurrent calls share one run instead of each resolving and validating the item again (which appended a
   * duplicate validation warning per caller).
   *
   * A call made from inside the item's own run must not wait for that run: `@required=forEnv(prod)` on the
   * current-env item resolves the env, which resolves this same item. Such a call goes straight through, as it
   * always did (the metadata pass is already marked started, so it only resolves the value).
   */
  private _resolveInFlight?: Promise<void>;
  async resolve(reset = false) {
    const ownRun = itemsResolvingInThisCallChain.getStore()?.has(this);
    if (ownRun) return this._resolve(reset);
    if (!reset && this._resolveInFlight) return this._resolveInFlight;
    const callChain = new Set(itemsResolvingInThisCallChain.getStore()).add(this);
    const run = itemsResolvingInThisCallChain.run(callChain, () => this._resolve(reset));
    this._resolveInFlight = run;
    try {
      await run;
    } finally {
      if (this._resolveInFlight === run) this._resolveInFlight = undefined;
    }
  }

  private async _resolve(reset: boolean) {
    // bail early if we have real schema errors (warnings do not block resolution)
    if (this._schemaErrors.some((e) => !e.isWarning)) return;
    if (this.resolverSchemaErrors.some((e) => !e.isWarning)) return;

    if (reset) {
      this.isResolved = false;
      this.isValidated = false;
      this.isMetadataResolved = false;
      this.resolutionError = undefined;
      this.coercionError = undefined;
      this.validationErrors = undefined;
      this.resolvedRawValue = undefined;
      this.resolvedValue = undefined;
      this._resolvedDataType = undefined;
      this._valueUnknownInShapeLoad = false;
    }
    if (this.isResolved) {
      // previously we would throw an error, now we resolve the envFlag early, so we can just return
      // but we may want further checks, as this could help us identify buggy logic calling resolve multiple times
      return;
    }

    await this.resolveMetadata();

    // Proxy-child resolution view: inside a `varlock proxy` session, a sensitive
    // item is forced to its placeholder (or omitted) instead of resolving the real
    // value — so re-running `varlock load`/`printenv`/`run` can never surface a
    // secret the proxy is meant to hide. Runs after decorators (so isSensitive,
    // isRequired, etc. are correct for serialization) but short-circuits value
    // resolution, coercion, validation and the required check: the real value was
    // already validated upstream by the proxy daemon.
    const proxyDirective = this.envGraph.proxyResolutionView?.[this.key];
    if (proxyDirective) {
      this.isResolved = true;
      if (proxyDirective.kind === 'placeholder') {
        this.resolvedRawValue = proxyDirective.value;
        this.resolvedValue = proxyDirective.value;
      } else {
        this.resolvedRawValue = undefined;
        this.resolvedValue = undefined;
      }
      this.isValidated = true;
      return;
    }

    let errorFromUnknownInput = false;
    if (!this.valueResolver) {
      this.isResolved = true;
      this.resolvedRawValue = undefined;
    } else {
      if (this.envGraph.mode === 'shape') this.valueResolver.resetUnknownInShapeLoad();
      try {
        this.resolvedRawValue = await this.valueResolver.resolve();
      } catch (err) {
        errorFromUnknownInput = !!err && typeof err === 'object' && errorsFromUnknownInput.has(err);
        if (err instanceof ResolutionError) {
          this.resolutionError = err;
        } else {
          this.resolutionError = new ResolutionError(`error resolving value: ${err}`);
          this.resolutionError.cause = err;
        }
      }
      if (this.envGraph.mode === 'shape') this._valueUnknownInShapeLoad = this.valueResolver.resultUnknownInShapeLoad;
    }

    // shape mode: a resolver that failed on a partial value (e.g. `domainFromUrl()` of a half-built url)
    // did not really fail, the value is just unknown. Errors from fully known parts of the value are kept
    if (this.resolutionError && errorFromUnknownInput) this.resolutionError = undefined;
    // shape mode: an item is invalid whenever one of its dependencies is, read or not, and an unknown
    // dependency may turn out invalid (an empty result on a required item, a value its type rejects). So the
    // item is unknown too, whatever its own resolver said
    const hasUnknownDependency = this.envGraph.mode === 'shape'
      && this.dependencyKeys.some((key) => this.envGraph.configSchema[key]?.isValueUnknownInShapeLoad);
    if (hasUnknownDependency) this.resolutionError = undefined;

    if (this.resolvedRawValue instanceof RegExp) {
      this.resolutionError = new ResolutionError('Regex values are meant to be used within function args (e.g., remap()), not as a final resolved value');
    }

    // shape mode: the winning definition (or a bulk overwriting it) might not be what a normal load uses, so
    // an error from the one we read says nothing about the value
    const isValueUnknownByPresence = this.isValueUnknownByPresenceInShapeLoad();
    if (isValueUnknownByPresence) this.resolutionError = undefined;

    // bail if we have an resolution error
    if (this.resolutionError) return;

    this.isResolved = true;

    const isEmpty = this.resolvedRawValue === undefined || this.resolvedRawValue === '';
    if (isValueUnknownByPresence) this._valueUnknownInShapeLoad = true;
    // shape mode: a source that was not read (a named pipe, see FileBasedDataSource) could set or override
    // any item, so no value is known
    if (this.envGraph._hasUnreadSourceInShapeLoad) this._valueUnknownInShapeLoad = true;
    // required or not is unknown, and it matters because there is no value
    const requiredCheckUnknown = this._isRequiredUnknown && isEmpty;
    if (hasUnknownDependency || requiredCheckUnknown || this._validityUnknownInShapeLoad) {
      this._valueUnknownInShapeLoad = true;
    }

    // shape mode: a value built from a skipped resolver is unknown. Any value we computed is partial
    // (e.g. `concat("https://", $UNKNOWN)`), so don't coerce or validate it and leave it unset
    if (this.isValueUnknownInShapeLoad) {
      this.resolvedRawValue = undefined;
      this.resolvedValue = undefined;
      this.isValidated = true;
      return;
    }

    // first deal with empty values and checking required
    if (this.resolvedRawValue === undefined || this.resolvedRawValue === '') {
      // we preserve undefined vs empty string - might want to change this?
      // EXCEPT for composite types (array/record), where an empty string means "missing" -
      // preserving '' would misrepresent the item's type, and it must never become an
      // empty container
      if (this.resolvedRawValue === '' && isCompositeCoercedType(this.dataType?.coercedType)) {
        this.resolvedValue = undefined;
      } else {
        this.resolvedValue = this.resolvedRawValue;
      }
      this.checkRequiredWhenEmpty();
      return;
    }

    // finalize a dynamic type spec - resolve deferred parts (option values / whole type)
    // and rebuild the instance. The final type may vary validation behavior but must
    // generate the same types as the provisional one (which is what codegen saw).
    if (this._typeSpecPlan?.deferred.length) {
      try {
        const resolvedTypeParts = new Map<Resolver, any>();
        for (const d of this._typeSpecPlan.deferred) {
          resolvedTypeParts.set(d.resolver, await d.resolver.resolve());
        }
        const finalType = this._typeSpecPlan.build(resolvedTypeParts);
        if (this.dataType && !coercedTypesMatch(this.dataType, finalType)) {
          throw new SchemaError(
            `dynamic @type resolved to "${finalType.name}", which does not generate the same type as "${this.dataType.name}"`,
            { tip: 'a dynamic @type may vary validation but not the generated type - e.g. url vs string is ok, number vs string is not' },
          );
        }
        this._resolvedDataType = finalType;
      } catch (err) {
        if (err instanceof ValidationError) {
          this.validationErrors = [err];
        } else if (err instanceof SchemaError) {
          this.validationErrors = [new ValidationError(err.message, { tip: err.tip })];
        } else if (err instanceof ResolutionError) {
          this.resolutionError = err;
        } else {
          this.resolutionError = new ResolutionError(`error resolving dynamic @type parts: ${err}`);
          this.resolutionError.cause = err as Error;
        }
        return;
      }
    }

    const dataType = this.effectiveDataType;
    if (!dataType) throw new Error('expected dataType to be set');

    // COERCE VALUE - often will do nothing, but gives us a chance to convert strings to numbers, etc
    try {
      const coerceResult = dataType.coerce(this.resolvedRawValue);
      if (coerceResult instanceof Error) throw coerceResult;
      this.resolvedValue = coerceResult;
      // coercion may resolve a non-empty raw value to "missing" (e.g. a whitespace-only
      // string on a composite type) - treat like the empty short-circuit above instead
      // of running validation against undefined
      if (this.resolvedValue === undefined) {
        this.checkRequiredWhenEmpty();
        return;
      }
    } catch (err) {
      if (err instanceof CoercionError) {
        this.coercionError = err;
        return;
      } else if (err instanceof Error) {
        this.coercionError = new CoercionError('Unexpected error coercing value');
        this.coercionError.cause = err;
      } else {
        this.coercionError = new CoercionError(`Unexpected non-error throw during coerce - ${err}`);
      }
      return;
    }

    // VALIDATE
    try {
      const validateResult = await dataType.validate(this.resolvedValue);
      if (
        validateResult instanceof Error
        || (_.isArray(validateResult) && validateResult[0] instanceof Error)
      ) {
        const resultErrors: Array<Error> = _.isArray(validateResult) ? validateResult : [validateResult];
        // warnings alone are advisory, so keep them and carry on with the checks below
        // (the sensitive-value checks must still run); anything else stops validation here
        const onlyWarnings = resultErrors.every((e) => e instanceof ValidationError && e.isWarning);
        if (!onlyWarnings) throw validateResult;
        this.validationErrors = resultErrors as Array<ValidationError>;
      }
      // validation result is supposed to be `true` or error(s), but we'll check for `false` just in case
      if ((validateResult as any) === false) {
        throw new ValidationError('validation failed with `false` return value');
      }
      this.isValidated = true;

      // shape mode, unknown sensitivity: the checks below run as if the item were sensitive. If one of them
      // is a real error the value is reported as unknown; whatever they said is dropped either way
      const errorsBeforeSensitiveChecks = this.validationErrors;
      this._probingAsSensitive = this._isSensitiveUnknown;

      // Redaction can only protect what it can match: a string, long enough not to
      // collide with ordinary text. What follows reports where that does not hold.
      const addError = (err: ValidationError) => {
        this.validationErrors = [...(this.validationErrors ?? []), err];
      };
      const { redactable, unredactable } = collectLeaves(this.resolvedValue);

      // a composite hides unredactable leaves from the scalar type rules in
      // checkSensitiveIsPlausible - `@type=array(number)` is a composite type whose
      // elements are all numbers, and only string leaves are ever registered
      const compositeIsUnredactable = this.isKnownSensitive
        && isCompositeCoercedType(this.dataType?.coercedType)
        && unredactable.length > 0;
      if (compositeIsUnredactable) {
        addError(this._sensitiveExplicitlySet
          ? new ValidationError('sensitive value has elements that are not strings, which are not redacted on their own', {
            tip: 'Redaction only replaces strings, so an element printed by itself appears as-is in logs and proxied responses.\nUse a string element type (e.g. `@type=array(string)`) to keep each one protected.',
          })
          : new ValidationError('sensitive, but elements that are not strings are not redacted on their own', {
            severity: 'warning',
            tip: 'Redaction only replaces strings, so an element printed by itself appears as-is in logs and proxied responses.\nIf it is not a secret, mark it `@sensitive=false` (or `@public`).\nIf it is, use a string element type (e.g. `@type=array(string)`).',
          }));
      }

      // skipped when something more specific was already said about this item, or when a
      // real error means it is broken anyway
      const lengthRulesApply = this.isKnownSensitive
        && !compositeIsUnredactable
        && !this._sensitiveIsImplausible
        && !this._schemaErrors.some((e) => !e.isWarning);
      const shortest = lengthRulesApply && redactable.length
        ? Math.min(...redactable.map((str) => str.length))
        : undefined;

      if (shortest !== undefined && shortest < MIN_SENSITIVE_VALUE_LENGTH) {
        // same explicit/implicit split as checkSensitiveIsPlausible, and not ackable
        // either way: at this length the collision is a certainty, not a risk
        addError(new ValidationError(
          `Sensitive value is only ${shortest} character${shortest === 1 ? '' : 's'} long - too short to redact safely`,
          {
            ...(this._sensitiveExplicitlySet ? {} : { severity: 'warning' as const }),
            tip: 'Redaction replaces the value wherever it appears, so a value this short rewrites ordinary text throughout logs and proxied response bodies.\nMark it `@sensitive=false` if it is not really a secret. `allowShortValue` does not apply at this length.',
          },
        ));
      } else if (
        shortest !== undefined && shortest < SHORT_SENSITIVE_VALUE_LENGTH
        && !this.allowShortValue
      ) {
        addError(new ValidationError(
          'Value is very short! Is it actually sensitive?',
          {
            severity: 'warning',
            tip: 'Can cause issues with redaction and proxy response scrubbing if the value appears elsewhere.\nMark as `@sensitive=false`, or add `@sensitive={allowShortValue=true}` to hide this warning.',
          },
        ));
      }

      if (this._probingAsSensitive) {
        this._probingAsSensitive = false;
        const added = (this.validationErrors ?? []).filter((e) => !errorsBeforeSensitiveChecks?.includes(e));
        this.validationErrors = errorsBeforeSensitiveChecks;
        if (added.some((e) => !e.isWarning) && !this.validationErrors?.some((e) => !e.isWarning)) {
          this._valueUnknownInShapeLoad = true;
          this.resolvedRawValue = undefined;
          this.resolvedValue = undefined;
        }
      }
    } catch (err) {
      this._probingAsSensitive = false;
      if (_.isArray(err)) {
        // could do more checking...
        this.validationErrors = err as Array<ValidationError>;
      } else if (err instanceof ValidationError) {
        this.validationErrors = [err];
      } else if (err instanceof Error) {
        const validationError = new ValidationError('Unexpected error during validation');
        validationError.cause = err;
        this.validationErrors = [validationError];
      } else {
        const validationError = new ValidationError(`Unexpected non-error thrown during validation - ${err}`);
        validationError.cause = err;
        this.validationErrors = [validationError];
      }
      return;
    }
  }

  get isValid() {
    // a warning is advisory — only a real error makes an item invalid (and e.g. unsafe to
    // reference from another item). `validationState === 'valid'` would wrongly exclude warn-state.
    return this.validationState !== 'error';
  }

  /**
   * Compute schema-level info for type generation using only non-env-specific definitions.
   * This mirrors the logic of processRequired/processSensitive but:
   * - Uses defsForTypeGeneration (excludes env-specific sources)
   * - Returns a result object instead of mutating item state
   * - Resolves only static decorators from non-env-specific sources
   */
  async getTypeGenInfo(): Promise<TypeGenItemInfo> {
    const defs = this.defsForTypeGeneration;

    // description - first non-empty from filtered defs
    let description: string | undefined;
    for (const def of defs) {
      if (def.itemDef.description) {
        description = def.itemDef.description;
        break;
      }
    }

    // isRequired / isRequiredDynamic - mirrors processRequired() logic
    let isRequired = true;
    let isRequiredDynamic = false;
    try {
      for (const def of defs) {
        const requiredDecs = def.itemDef.decorators?.filter((d) => d.name === 'required' || d.name === 'optional') || [];
        const requiredDec = requiredDecs[0];

        if (requiredDec) {
          const usingOptional = requiredDec.name === 'optional';
          if (requiredDec.decValueResolver?.fnName !== '\0static') {
            isRequiredDynamic = true;
            // Dynamic decorators depend on runtime values not yet resolved here.
            // Skip resolve() to avoid caching a stale result that would corrupt
            // the later processRequired() call during resolveEnvValues().
            break;
          }

          const requiredDecoratorVal = await requiredDec.resolve();
          if (requiredDec.schemaErrors.some((e) => !e.isWarning)) {
            isRequired = false;
            break;
          }
          if (![true, false, undefined].includes(requiredDecoratorVal)) break;
          if (requiredDecoratorVal !== undefined) {
            isRequired = usingOptional ? !requiredDecoratorVal : requiredDecoratorVal;
            break;
          }
        }

        const defaultRequiredDec = def.source?.getRootDec('defaultRequired');
        if (defaultRequiredDec) {
          const defaultRequiredVal = await defaultRequiredDec.resolve();
          if (_.isBoolean(defaultRequiredVal)) {
            isRequired = defaultRequiredVal;
            break;
          } else if (defaultRequiredVal === 'infer') {
            if (def.itemDef.resolver) {
              if (def.itemDef.resolver instanceof StaticValueResolver) {
                isRequired = def.itemDef.resolver.staticValue !== undefined && def.itemDef.resolver.staticValue !== '';
              } else {
                isRequired = true;
              }
            } else {
              isRequired = false;
            }
            break;
          }
        }
      }
    } catch {
      // on error, fall back to defaults (required=true, not dynamic)
    }

    // isSensitive - mirrors processSensitive() logic
    let isSensitive = true;
    const sensitiveFromDataType = this.dataType?.isSensitive;
    try {
      let foundSensitive = false;
      for (const def of defs) {
        const sensitiveDecs = def.itemDef.decorators?.filter((d) => d.name === 'sensitive' || d.name === 'public') || [];
        const sensitiveDec = sensitiveDecs[0];

        if (sensitiveDec) {
          const usingPublic = sensitiveDec.name === 'public';
          // Skip dynamic decorators to avoid caching a stale result (same as @required fix above)
          if (sensitiveDec.decValueResolver?.fnName !== '\0static') break;
          const sensitiveDecValue = await sensitiveDec.resolve();
          if (sensitiveDec.schemaErrors.some((e) => !e.isWarning)) break;
          if (![true, false, undefined].includes(sensitiveDecValue)) break;
          if (sensitiveDecValue !== undefined) {
            isSensitive = usingPublic ? !sensitiveDecValue : sensitiveDecValue;
            foundSensitive = true;
            break;
          }
        }

        if (sensitiveFromDataType !== undefined) continue;

        const defaultSensitiveDec = def.source?.getRootDec('defaultSensitive');
        if (defaultSensitiveDec) {
          if (!defaultSensitiveDec.decValueResolver) break;
          if (defaultSensitiveDec.decValueResolver.fnName === 'inferFromPrefix') {
            const prefix = defaultSensitiveDec.decValueResolver.arrArgs![0].staticValue;
            if (_.isString(prefix)) {
              isSensitive = !this.key.startsWith(prefix);
              foundSensitive = true;
              break;
            }
          } else {
            const defaultSensitiveVal = await defaultSensitiveDec.resolve();
            if (_.isBoolean(defaultSensitiveVal)) {
              isSensitive = defaultSensitiveVal;
              foundSensitive = true;
              break;
            }
          }
        }
      }
      if (!foundSensitive && sensitiveFromDataType !== undefined) {
        isSensitive = sensitiveFromDataType;
      }
      // @proxy forces sensitivity (same override as processSensitive) so generated
      // types mark a @public @proxy item sensitive rather than contradicting runtime.
      if (this.getDecFns('proxy').length > 0) {
        isSensitive = true;
      }
    } catch {
      // on error, fall back to default (sensitive=true, safe default)
    }

    // isDynamic - mirrors processDynamic() logic
    let isDynamic = isSensitive;
    try {
      let foundDynamic = false;
      for (const def of defs) {
        const dynamicDecs = def.itemDef.decorators?.filter((d) => d.name === 'dynamic' || d.name === 'static') || [];
        const dynamicDec = dynamicDecs[0];

        if (dynamicDec) {
          const usingStatic = dynamicDec.name === 'static';
          // Skip dynamic decorators to avoid caching a stale result
          if (dynamicDec.decValueResolver?.fnName !== '\0static') break;
          const dynamicDecValue = await dynamicDec.resolve();
          if (dynamicDec.schemaErrors.some((e) => !e.isWarning)) break;
          if (![true, false, undefined].includes(dynamicDecValue)) break;
          if (dynamicDecValue !== undefined) {
            isDynamic = usingStatic ? !dynamicDecValue : dynamicDecValue;
            foundDynamic = true;
            break;
          }
        }

        const defaultDynamicDec = def.source?.getRootDec('defaultDynamic');
        if (!defaultDynamicDec) continue;

        const defaultDynamicVal = await defaultDynamicDec.resolve();
        if (_.isBoolean(defaultDynamicVal)) {
          isDynamic = defaultDynamicVal;
          foundDynamic = true;
          break;
        }
        if (defaultDynamicVal === 'inferFromSensitive') {
          isDynamic = isSensitive;
          foundDynamic = true;
          break;
        }
      }
      if (!foundDynamic) {
        isDynamic = isSensitive;
      }
    } catch {
      // on error, fall back to default linkage (dynamic follows sensitivity)
      isDynamic = isSensitive;
    }

    // icon - resolve from filtered defs' decorators
    let icon: string | undefined;
    for (const def of defs) {
      const iconDec = def.itemDef.decorators?.find((d) => d.name === 'icon');
      if (iconDec) {
        try {
          icon = await iconDec.resolve();
        } catch {
          // skip icon on error
        }
        break;
      }
    }
    icon ??= this.dataType?.icon;

    // docsLinks - resolve from filtered defs' decorators
    const docsLinks: Array<{ url: string, description?: string }> = [];
    if (this.dataType?.docsEntries) {
      for (const entry of this.dataType.docsEntries) {
        if (_.isPlainObject(entry)) docsLinks.push(entry);
        else docsLinks.push({ url: entry });
      }
    }
    for (const def of defs) {
      // @docsUrl (deprecated)
      const docsUrlDec = def.itemDef.decorators?.find((d) => d.name === 'docsUrl');
      if (docsUrlDec) {
        try {
          const val = await docsUrlDec.resolve();
          if (val) docsLinks.push({ url: val });
        } catch { /* skip */ }
      }
      // @docs() function calls
      const docsFnDecs = def.itemDef.decorators?.filter((d) => d.name === 'docs' && d.isFunctionCall) || [];
      for (const docsDec of docsFnDecs) {
        try {
          const decVal = await docsDec.resolve();
          if (decVal?.arr && _.isArray(decVal.arr)) {
            if (decVal.arr.length === 1) {
              docsLinks.push({ url: decVal.arr[0] });
            } else if (decVal.arr.length === 2) {
              docsLinks.push({ url: decVal.arr[1], description: decVal.arr[0] });
            }
          }
        } catch { /* skip */ }
      }
    }

    return {
      key: this.key,
      description,
      dataType: this.dataType,
      isRequired,
      isRequiredDynamic,
      isSensitive,
      isDynamic,
      icon,
      docsLinks,
      isDeprecated: this.isDeprecated,
      deprecationMessage: this.deprecationMessage,
      tags: this.tags,
    };
  }
}

/** Schema-level info for a config item, computed from non-env-specific definitions only */
export type TypeGenItemInfo = {
  key: string;
  description?: string;
  dataType?: EnvGraphDataType;
  isRequired: boolean;
  isRequiredDynamic: boolean;
  isSensitive: boolean;
  isDynamic: boolean;
  icon?: string;
  docsLinks: Array<{ url: string, description?: string }>;
  isDeprecated: boolean;
  deprecationMessage?: string;
  /** tags from `@tag(...)` - resolved eagerly in `process()`, so safe to read here */
  tags: Array<string>;
};
