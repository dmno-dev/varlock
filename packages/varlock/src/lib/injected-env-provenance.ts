/**
 * Which env vars were genuine user overrides (present in the caller's env AND
 * defined in the schema) at the original varlock invocation. Carried in the
 * injected `__VARLOCK_ENV` blob as a plain `overrideKeys` field so nested
 * varlock invocations re-apply exactly those as overrides, and nothing else:
 * parent-injected values must not shadow fresh resolution.
 *
 * Plain field + ignore-unknown is the blob's compatibility model (the graph
 * itself carries no version field). Older producers wrapped the same list in a
 * `__varlockOverrideMeta` / `__varlockRunMeta` object; we still read the array
 * out of those, without the source/version ceremony.
 */

export function normalizeOverrideKeys(overrideKeys: Array<string>): Array<string> {
  return [...new Set(overrideKeys.filter((k) => typeof k === 'string'))];
}

/** Extract the override-keys list from an injected `__VARLOCK_ENV` blob, if present. */
export function parseBlobOverrideKeys(blob?: string): Array<string> | undefined {
  if (!blob) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') return undefined;

  const graph = parsed as {
    overrideKeys?: unknown;
    __varlockOverrideMeta?: { overrideKeys?: unknown };
    __varlockRunMeta?: { overrideKeys?: unknown };
  };
  const keys = graph.overrideKeys
    ?? graph.__varlockOverrideMeta?.overrideKeys
    ?? graph.__varlockRunMeta?.overrideKeys;
  if (!Array.isArray(keys)) return undefined;

  return normalizeOverrideKeys(keys as Array<string>);
}

export function selectOverrideValuesFromEnv(
  env: Record<string, string | undefined>,
  overrideKeys: Array<string>,
) {
  const selected: Record<string, string | undefined> = {};
  for (const key of overrideKeys) {
    if (key in env) selected[key] = env[key];
  }
  return selected;
}

/** The subset of blob `settings` that affects how values are injected into process.env */
export type InjectionSettings = { injectUndefinedAsEmpty?: boolean };

/**
 * The string form a blob config item takes when injected into process.env
 * (same formula as initVarlockEnv / `varlock run`'s individual-var injection).
 * Returns undefined when the item resolved to undefined and is therefore NOT
 * injected at all — unless `@injectUndefinedAsEmpty` is set, in which case the
 * injected form is an empty string (dotenv-style compat).
 */
export function injectedEnvStringForm(
  item: { envStr?: string, value?: any },
  settings?: InjectionSettings,
): string | undefined {
  if (item.envStr !== undefined) return item.envStr;
  if (item.value !== undefined) return String(item.value);
  return settings?.injectUndefinedAsEmpty ? '' : undefined;
}

/**
 * Whether an ambient env value is just this blob item's own value echoing back - either
 * the injected string form, or the raw pre-coercion override string the parent recorded
 * (e.g. `FLAG=YES` coerced to boolean `true`: the raw "YES" survives in the child env
 * under `--inject blob`, where no individual vars are injected over it).
 */
type BlobConfigItem = { envStr?: string, value?: any, overrideStr?: string };

export function envValueMatchesBlobItem(
  envValue: string | undefined,
  item: BlobConfigItem,
  settings?: InjectionSettings,
): boolean {
  if (envValue === injectedEnvStringForm(item, settings)) return true;
  return item.overrideStr !== undefined && envValue === item.overrideStr;
}

/**
 * Filter parent-injected echoes out of an env record given an already-parsed blob:
 *
 *  - keys the blob records in `overrideKeys` are kept (genuine parent overrides)
 *  - other keys present in `blob.config` are kept only when their current env value
 *    differs from what the parent injected (an override introduced after the parent
 *    resolved); unchanged echoes are omitted so they do not shadow fresh resolution
 *  - keys absent from `blob.config` were never injected by the parent run (ambient
 *    vars like `CI` or `NODE_ENV`, child-set `@internal` inputs, or keys from another
 *    schema in a nested package), so defined values are preserved as-is
 */
export function filterParentInjectedEnvEchoes(
  parsedBlob: {
    config?: unknown,
    settings?: InjectionSettings,
    overrideKeys?: unknown,
    __varlockOverrideMeta?: { overrideKeys?: unknown },
    __varlockRunMeta?: { overrideKeys?: unknown },
  },
  env: Record<string, string | undefined>,
): Record<string, string | undefined> | undefined {
  const rawKeys = parsedBlob.overrideKeys
    ?? parsedBlob.__varlockOverrideMeta?.overrideKeys
    ?? parsedBlob.__varlockRunMeta?.overrideKeys;
  if (!Array.isArray(rawKeys)) return undefined;

  const overrideKeySet = new Set(normalizeOverrideKeys(rawKeys as Array<string>));
  const config = parsedBlob.config && typeof parsedBlob.config === 'object' && !Array.isArray(parsedBlob.config)
    ? parsedBlob.config as Record<string, BlobConfigItem>
    : {};

  const selected: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    if (overrideKeySet.has(key)) {
      selected[key] = env[key];
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(config, key)) {
      const item = config[key];
      if (!item || typeof item !== 'object' || !envValueMatchesBlobItem(env[key], item, parsedBlob.settings)) {
        selected[key] = env[key];
      }
      continue;
    }
    if (env[key] !== undefined) {
      selected[key] = env[key];
    }
  }
  return selected;
}

/**
 * Select the env values that should act as overrides (and ambient builtin inputs) for
 * a fresh resolution running under an injected `__VARLOCK_ENV` blob.
 *
 * Returns undefined when the blob is missing/unparseable or carries no override
 * provenance at all (older producers), so callers can fall back to default behavior.
 */
export function selectOverridesFromInjectedEnv(
  blob: string | undefined,
  env: Record<string, string | undefined>,
): Record<string, string | undefined> | undefined {
  if (!blob) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') return undefined;

  return filterParentInjectedEnvEchoes(
    parsed as Parameters<typeof filterParentInjectedEnvEchoes>[0],
    env,
  );
}
