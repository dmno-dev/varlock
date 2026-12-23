import { describe, it, expect } from 'vitest';
import outdent from 'outdent';
import { EnvGraph } from '../index';
import { DotEnvFileDataSource } from '../lib/data-source';

// A decorator value can be a function, and that function can fail at resolve time (a command exits non-zero,
// a JSON lookup has nothing to parse, a plugin call errors). That is a ResolutionError rather than a
// SchemaError, and it used to be dropped: the item stayed valid and fell back to the file's defaults, so a
// secret whose sensitivity could not be determined was treated as public.

async function load(contents: string) {
  const g = new EnvGraph();
  g.overrideValues = {};
  await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', { overrideContents: contents }));
  await g.finishLoad();
  await g.resolveEnvValues();
  return g;
}

describe('an item decorator whose resolver fails at resolve time', () => {
  it('@sensitive: the item is invalid and stays sensitive', async () => {
    const g = await load(outdent`
      # @defaultSensitive=false
      # ---
      META=not-json
      # @sensitive=eq(jsonKey($META, "secret"), "yes")
      SECRET=supersecretvalue123
    `);
    const item = g.configSchema.SECRET;
    expect(item.errors.filter((e) => !e.isWarning)).toHaveLength(1);
    expect(item.errors[0].message).toMatch(/jsonKey/);
    expect(item.isValid).toBe(false);
    expect(item.isSensitive).toBe(true);
  });

  it('@public: the item is invalid and stays sensitive', async () => {
    const g = await load(outdent`
      META=not-json
      # @public=eq(jsonKey($META, "public"), "yes")
      SECRET=supersecretvalue123
    `);
    const item = g.configSchema.SECRET;
    expect(item.errors.filter((e) => !e.isWarning)).toHaveLength(1);
    expect(item.isValid).toBe(false);
    expect(item.isSensitive).toBe(true);
  });

  it('@required: the item is invalid, with only the decorator error', async () => {
    const g = await load(outdent`
      # @defaultRequired=false
      # @defaultSensitive=false
      # ---
      META=not-json
      # @required=eq(jsonKey($META, "needed"), "yes")
      X=
    `);
    const item = g.configSchema.X;
    expect(item.errors.map((e) => e.message)).toHaveLength(1);
    expect(item.errors[0].message).toMatch(/jsonKey/);
    expect(item.isValid).toBe(false);
  });

  it('@optional: the item is invalid, with only the decorator error', async () => {
    const g = await load(outdent`
      # @defaultSensitive=false
      # ---
      META=not-json
      # @optional=eq(jsonKey($META, "skip"), "yes")
      X=
    `);
    const item = g.configSchema.X;
    expect(item.errors.map((e) => e.message)).toHaveLength(1);
    expect(item.errors[0].message).toMatch(/jsonKey/);
  });

  it('a decorator that resolves fine is unaffected', async () => {
    const g = await load(outdent`
      # @defaultSensitive=false
      # ---
      META={"secret":"yes"}
      # @sensitive=eq(jsonKey($META, "secret"), "yes")
      SECRET=supersecretvalue123
    `);
    const item = g.configSchema.SECRET;
    expect(item.errors).toHaveLength(0);
    expect(item.isSensitive).toBe(true);
  });
});
