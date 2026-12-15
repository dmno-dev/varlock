import {
  describe, it, expect, vi,
} from 'vitest';
import path from 'node:path';
import outdent from 'outdent';
import { EnvGraph, DirectoryDataSource, DotEnvFileDataSource } from '../index';

// Items used by @currentEnv, @disable, @import(enabled=) and @cache are resolved early, before the
// dependency cycle check in finishLoad has run. A cycle through one of them used to recurse forever
// (pegging the CPU, with no output) instead of being reported.

async function loadDir(files: Record<string, string>) {
  const currentDir = path.dirname(expect.getState().testPath!);
  vi.spyOn(process, 'cwd').mockReturnValue(currentDir);
  const g = new EnvGraph();
  g.overrideValues = {};
  g.setVirtualImports(currentDir, files);
  await g.setRootDataSource(new DirectoryDataSource(currentDir));
  await g.finishLoad();
  return g;
}

function itemErrors(g: EnvGraph, key: string) {
  return g.configSchema[key].errors.map((e) => e.message);
}

describe('dependency cycles through early-resolved items', () => {
  it('self-referencing @currentEnv item is reported', async () => {
    const g = await loadDir({
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=$APP_ENV
      `,
    });
    expect(itemErrors(g, 'APP_ENV')).toEqual(['Item cannot have dependency on itself']);
  }, 5000);

  it('self-referencing fallback on the @currentEnv item is reported', async () => {
    // reads naturally as "use the ambient value, or default to dev", and only loops when APP_ENV is not set
    const g = await loadDir({
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=fallback($APP_ENV, "dev")
      `,
    });
    expect(itemErrors(g, 'APP_ENV')).toEqual(['Item cannot have dependency on itself']);
  }, 5000);

  it('cycle between the @currentEnv item and another item is reported on both', async () => {
    const g = await loadDir({
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=$OTHER
        OTHER=$APP_ENV
      `,
    });
    expect(itemErrors(g, 'APP_ENV')).toEqual(['Dependency cycle detected: (APP_ENV, OTHER)']);
    expect(itemErrors(g, 'OTHER')).toEqual(['Dependency cycle detected: (APP_ENV, OTHER)']);
  }, 5000);

  it('item that depends on a cycle is not part of it', async () => {
    const g = await loadDir({
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=$A
        A=$B
        B=$A
      `,
    });
    expect(itemErrors(g, 'A')).toEqual(['Dependency cycle detected: (A, B)']);
    expect(itemErrors(g, 'B')).toEqual(['Dependency cycle detected: (A, B)']);
    expect(itemErrors(g, 'APP_ENV')).not.toContain('Dependency cycle detected: (A, B)');
    expect(g.configSchema.APP_ENV.isValid).toBe(false);
  }, 5000);

  it('cycle in an item used by @cache is reported', async () => {
    const g = await loadDir({
      '.env.schema': outdent`
        # @cache=$MODE
        # ---
        MODE=$MODE
      `,
    });
    expect(itemErrors(g, 'MODE')).toEqual(['Item cannot have dependency on itself']);
  }, 5000);

  it('cycle in an item used by a conditional @disable is reported', async () => {
    const g = await loadDir({
      '.env.schema': outdent`
        A=$A
      `,
      '.env.local': outdent`
        # @disable=eq($A, "x")
        # ---
        B=1
      `,
    });
    expect(itemErrors(g, 'A')).toEqual(['Item cannot have dependency on itself']);
  }, 5000);

  it('cycle in an item used by @import(enabled=) is reported', async () => {
    const g = await loadDir({
      '.env.schema': outdent`
        # @import(./.env.other, enabled=eq($A, "x"))
        # ---
        A=$A
      `,
      '.env.other': outdent`
        B=1
      `,
    });
    expect(itemErrors(g, 'A')).toEqual(['Item cannot have dependency on itself']);
  }, 5000);

  it('single-file load with a forEnv() user finishes resolving', async () => {
    const g = new EnvGraph();
    g.overrideValues = {};
    await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', {
      overrideContents: outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=$APP_ENV
        # @required=forEnv(prod)
        X=
      `,
    }));
    await g.finishLoad();
    // this is where it used to spin, even though the cycle error was already on the item
    await g.resolveEnvValues();
    expect(itemErrors(g, 'APP_ENV')).toEqual(['Item cannot have dependency on itself']);
  }, 5000);
});
