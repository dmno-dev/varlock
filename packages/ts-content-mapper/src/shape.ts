// Builds the EnvGraph a type checker needs without running anything that reaches outside the process.
// `new EnvGraph({ mode: 'shape' })` does the work: only pure resolvers run (no exec(), no secret stores),
// root decorators are not executed, no cache store is created, plugins are never downloaded and process.env is
// ignored. What was skipped is listed in `graph.shapeSkipped`.
// In `full` mode the buffer is repaired first (see repair.ts), so a half-typed token still parses into the
// structure the lowering needs; in `types-only` mode repair is skipped completely.
import path from 'node:path';
import { internal } from 'varlock';
import type { Repaired } from './repair';

const { EnvGraph, DotEnvFileDataSource } = internal;

export type ShapeGraph = InstanceType<typeof EnvGraph>;
export type ShapeLoadResult = {
  graph: ShapeGraph,
  source: any,
  repaired: Repaired,
  parseOk: boolean,
  loadError?: any,
  /** names of the resolvers shape mode did not run */
  skippedResolvers: Array<string>,
};

// keychain() and varlock() are only registered on the CLI's load path (lib/load-graph.ts), not on a bare EnvGraph.
// They are not pure, so shape mode would never run them anyway; registering stand-ins keeps schemas that use
// them valid and gives a label for hover.
function cliOnlyResolvers(g: ShapeGraph) {
  const Base = Object.getPrototypeOf(g.registeredResolverFunctions.concat);
  const mk = (def: Record<string, unknown>) => class extends Base {
    static def = def;
  };
  const unreachable = () => {
    throw new Error('unreachable in shape mode');
  };
  return [
    mk({
      name: 'keychain',
      label: 'Read from macOS Keychain',
      icon: 'mdi:key-chain',
      impliesSensitive: true,
      argsSchema: { type: 'mixed', arrayMinLength: 0 },
      resolve: unreachable,
    }),
    mk({
      name: 'varlock',
      label: 'Decrypt locally encrypted value',
      impliesSensitive: true,
      argsSchema: { type: 'mixed', arrayMinLength: 0 },
      resolve: unreachable,
    }),
  ];
}

export type ShapeLoadOptions = {
  /**
   * `false` (the default here) never runs plugin code when `varlock` supports `runPluginCode` (plugin-manifests).
   * On base `shape-mode-v2`, unknown options are ignored by `EnvGraph`, though uninstalled plugins are still never downloaded.
   */
  runPluginCode?: boolean,
  /** Whether to run the tolerant pre-pass (`repair.ts`). Disabled in `types-only` mode. */
  repair?: boolean,
};

export function makeShapeGraph(opts: ShapeLoadOptions = {}): ShapeGraph {
  const graphOpts: Record<string, unknown> = { mode: 'shape', runPluginCode: opts.runPluginCode ?? false };
  const g = new EnvGraph(graphOpts as ConstructorParameters<typeof EnvGraph>[0]);
  for (const C of cliOnlyResolvers(g)) g.registerResolver(C as any);
  return g;
}

/** Validate a static parsed value against a varlock dataType, returning error messages (ignoring warnings). */
export function validateStaticValue(dataType: any, parsedVal: any): Array<string> {
  const raw = parsedVal?.unescapedValue ?? parsedVal?.value;
  if (raw === undefined || raw === '' || !dataType) return [];
  const isErr = (e: any) => e instanceof Error && !(e as any).isWarning;
  try {
    const coerced = dataType.coerce(raw);
    if (isErr(coerced)) return [coerced.message];
    if (!(coerced instanceof Error)) {
      const res = dataType.validate(coerced);
      if (isErr(res)) return [res.message];
      if (Array.isArray(res)) return res.filter(isErr).map((e) => e.message);
    }
  } catch (e) {
    return [(e as Error).message];
  }
  return [];
}

/** Parse a companion value file (.env.local / .env.production) without executing finishLoad. */
export async function parseCompanionEnvFile(fileName: string, content: string, opts: ShapeLoadOptions = {}) {
  const graph = makeShapeGraph(opts);
  graph.basePath = path.dirname(fileName);
  const overrideContents = content === '' ? '\n' : content;
  const source = new DotEnvFileDataSource(fileName, { overrideContents });
  let loadError: unknown;
  try {
    await graph.setRootDataSource(source);
  } catch (e) {
    loadError = e;
  }
  return { source, parseOk: !!source.parsedFile, loadError };
}

export async function loadShapeGraph(
  fileName: string,
  content: string,
  opts: ShapeLoadOptions = {},
): Promise<ShapeLoadResult> {
  const loadOnce = async (repaired: Repaired) => {
    const graph = makeShapeGraph(opts);
    graph.basePath = path.dirname(fileName);
    const overrideContents = repaired.text === '' ? '\n' : repaired.text;
    const source = new DotEnvFileDataSource(fileName, { overrideContents });
    let loadError: unknown;
    try {
      await graph.setRootDataSource(source);
      await graph.finishLoad();
    } catch (e) {
      loadError = e;
    }
    const skippedResolvers = graph.shapeSkipped.filter((x) => x.kind === 'resolver').map((x) => x.name);
    return {
      graph, source, parseOk: !!source.parsedFile, loadError, skippedResolvers,
    };
  };

  if (opts.repair === false) {
    const identityRepaired: Repaired = {
      text: content,
      inserts: [],
      blanked: [],
      toOrig: (o: number) => o,
    };
    const r = await loadOnce(identityRepaired);
    return { ...r, repaired: identityRepaired };
  }

  const { loadRepaired } = await import('./repair');
  return loadRepaired(content, loadOnce);
}
