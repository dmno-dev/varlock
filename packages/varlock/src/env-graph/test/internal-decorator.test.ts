import { describe, it, expect } from 'vitest';
import outdent from 'outdent';
import { EnvGraph } from '../index';
import { DotEnvFileDataSource } from '../lib/data-source';
import { createEnvGraphDataType } from '../lib/data-types';

async function loadSchema(contents: string) {
  const g = new EnvGraph();
  await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', { overrideContents: contents }));
  await g.finishLoad();
  await g.resolveEnvValues();
  return g;
}

async function loadSchemaWithInternalType(contents: string) {
  const g = new EnvGraph();
  // mirrors a plugin data type (e.g. a service-account token) that defaults to @internal
  g.registerDataType(createEnvGraphDataType({ name: 'svc-token', sensitive: true, internal: true }));
  await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', { overrideContents: contents }));
  await g.finishLoad();
  await g.resolveEnvValues();
  return g;
}

describe('@internal item decorator', () => {
  it('marks an item internal and still resolves its value', async () => {
    const g = await loadSchema(outdent`
      # @internal @sensitive
      OP_TOKEN=abc123-long-enough
    `);
    const item = g.configSchema.OP_TOKEN;
    expect(item.isInternal).toBe(true);
    expect(item.resolvedValue).toBe('abc123-long-enough');
    expect(item.errors.length).toBe(0);
  });

  it('can be referenced by other items via ref(), but is excluded from injected output', async () => {
    const g = await loadSchema(outdent`
      # @internal
      OP_TOKEN=abc123
      DB_URL=concat("postgres://", ref(OP_TOKEN), "@host")
      PUBLIC_VAR=hello
    `);

    // the internal "secret zero" still resolves and is usable by other items
    expect(g.configSchema.DB_URL.resolvedValue).toBe('postgres://abc123@host');

    // ...but is not part of the resolved env handed to the application
    const env = g.getResolvedEnvObject();
    expect(env).not.toHaveProperty('OP_TOKEN');
    expect(env.DB_URL).toBe('postgres://abc123@host');
    expect(env.PUBLIC_VAR).toBe('hello');
  });

  it('is excluded from the serialized graph blob', async () => {
    const g = await loadSchema(outdent`
      # @internal
      OP_TOKEN=abc123
      # @internal
      RAW_SECRET=never-in-blob
      DB_URL=concat("x-", ref(OP_TOKEN))
    `);
    const blob = g.getSerializedGraph();
    expect(blob.config).not.toHaveProperty('OP_TOKEN');
    expect(blob.config).not.toHaveProperty('RAW_SECRET');
    expect(blob.config).toHaveProperty('DB_URL');
    expect(blob.internalKeys).toEqual(['OP_TOKEN', 'RAW_SECRET']);
    expect(JSON.stringify(blob)).not.toContain('never-in-blob');
  });

  it('omits internalKeys when there are no internal items and excludes unrelated filtered internal keys', async () => {
    const plain = await loadSchema('PUBLIC_VAR=hello');
    expect(plain.getSerializedGraph().internalKeys).toBeUndefined();

    const mixed = await loadSchema(outdent`
      # @internal
      USED_INTERNAL=used-secret
      # @internal
      UNUSED_INTERNAL=unused-secret
      PUBLIC_VAR=hello
      DERIVED=concat("v-", ref(USED_INTERNAL))
    `);
    const filteredPublic = mixed.getSerializedGraph({ filterKeys: new Set(['PUBLIC_VAR']) });
    expect(filteredPublic.internalKeys).toBeUndefined();
    const filteredDerived = mixed.getSerializedGraph({ filterKeys: new Set(['DERIVED']) });
    expect(filteredDerived.config).not.toHaveProperty('USED_INTERNAL');
    expect(filteredDerived.internalKeys).toEqual(['USED_INTERNAL']);
    expect(JSON.stringify(filteredDerived)).not.toContain('UNUSED_INTERNAL');
    expect(JSON.stringify(filteredDerived)).not.toContain('unused-secret');
  });

  it('strips internalKeys and builtinInputs from frozen env payloads', async () => {
    const { buildFrozenEnv } = await import('../../lib/build-frozen-env');
    const g = new EnvGraph();
    g.processEnvOverride = { CI: 'false' };
    g.overrideValues = {};
    await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', {
      overrideContents: outdent`
        # @defaultSensitive=false
        # ---
        # @internal
        TEST_PORT=7000
        SERVICE_URL=http://localhost:\${TEST_PORT}
        CI_MODE=$VARLOCK_IS_CI
      `,
    }));
    await g.finishLoad();
    const { payload } = await buildFrozenEnv(g);
    const unfrozen = g.getSerializedGraph();
    expect(unfrozen.internalKeys).toEqual(['TEST_PORT']);
    expect(unfrozen.builtinInputs).toHaveProperty('VARLOCK_IS_CI');
    expect(payload.internalKeys).toBeUndefined();
    expect(payload.builtinInputs).toBeUndefined();
    expect(payload.overrideKeys).toEqual([]);
  });

  it('is included (flagged) in the serialized graph when includeInternal is set', async () => {
    const g = await loadSchema(outdent`
      # @internal
      OP_TOKEN=abc123
      DB_URL=concat("x-", ref(OP_TOKEN))
    `);
    // inspection output (e.g. `load --format json-full --include-internal`) opts in and tags the item
    const inspect = g.getSerializedGraph({ includeInternal: true });
    expect(inspect.config.OP_TOKEN).toMatchObject({ value: 'abc123', isInternal: true });
    // non-internal items are not tagged
    expect(inspect.config.DB_URL.isInternal).toBeUndefined();
  });

  it('can be opted back into resolved output via includeInternal', async () => {
    const g = await loadSchema(outdent`
      # @internal
      OP_TOKEN=abc123
    `);
    expect(g.getResolvedEnvObject()).not.toHaveProperty('OP_TOKEN');
    expect(g.getResolvedEnvObject({ includeInternal: true })).toHaveProperty('OP_TOKEN', 'abc123');
  });

  it('a data type with internal:true makes items internal by default', async () => {
    const g = await loadSchemaWithInternalType(outdent`
      # @type=svc-token
      OP_TOKEN=abc123
      PUBLIC_VAR=hello
    `);
    expect(g.configSchema.OP_TOKEN.isInternal).toBe(true);
    expect(g.configSchema.PUBLIC_VAR.isInternal).toBe(false);
    const env = g.getResolvedEnvObject();
    expect(env).not.toHaveProperty('OP_TOKEN');
    expect(env.PUBLIC_VAR).toBe('hello');
  });

  it('@internal=false overrides a data type internal default', async () => {
    const g = await loadSchemaWithInternalType(outdent`
      # @type=svc-token @internal=false
      OP_TOKEN=abc123
    `);
    expect(g.configSchema.OP_TOKEN.isInternal).toBe(false);
    expect(g.getResolvedEnvObject()).toHaveProperty('OP_TOKEN', 'abc123');
  });

  it('@internal=false does not mark the item as internal', async () => {
    const g = await loadSchema(outdent`
      # @internal=false
      FOO=bar
    `);
    expect(g.configSchema.FOO.isInternal).toBe(false);
    expect(g.getResolvedEnvObject()).toHaveProperty('FOO', 'bar');
  });

  it('is excluded from generated types', async () => {
    const g = new EnvGraph();
    await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', {
      overrideContents: outdent`
        # @internal
        OP_TOKEN=abc123
        PUBLIC_VAR=hello
      `,
    }));
    await g.finishLoad();

    const { generateTsTypesSrc, resolveFieldTypes } = await import('../lib/type-generation');
    const items = [];
    for (const key of g.sortedConfigKeys) {
      const item = g.configSchema[key];
      if (item.isInternal) continue;
      if (!item.defsForTypeGeneration.length) continue;
      items.push(await item.getTypeGenInfo());
    }
    const src = await generateTsTypesSrc(resolveFieldTypes(items));
    expect(src).not.toContain('OP_TOKEN');
    expect(src).toContain('PUBLIC_VAR');
  });

  describe('interaction with --filter / filter=', () => {
    it('stays excluded from getResolvedEnvObject even when filterKeys explicitly names it', async () => {
      const g = await loadSchema(outdent`
        # @internal
        OP_TOKEN=abc123
        PUBLIC_VAR=hello
      `);
      // an exact-name filter match must not override the default internal exclusion -
      // only the dedicated includeInternal option can do that
      const env = g.getResolvedEnvObject({ filterKeys: new Set(['OP_TOKEN', 'PUBLIC_VAR']) });
      expect(env).not.toHaveProperty('OP_TOKEN');
      expect(env).toHaveProperty('PUBLIC_VAR', 'hello');
    });

    it('stays excluded from getSerializedGraph even when filterKeys explicitly names it', async () => {
      const g = await loadSchema(outdent`
        # @internal
        OP_TOKEN=abc123
        PUBLIC_VAR=hello
      `);
      const blob = g.getSerializedGraph({ filterKeys: new Set(['OP_TOKEN', 'PUBLIC_VAR']) });
      expect(blob.config).not.toHaveProperty('OP_TOKEN');
      expect(blob.config).toHaveProperty('PUBLIC_VAR');
    });

    it('an internal+sensitive item is never a candidate for a codegen filter=@sensitive selector', async () => {
      const g = new EnvGraph();
      await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', {
        overrideContents: outdent`
          # @internal @sensitive
          OP_TOKEN=abc123
          API_TOKEN=xyz  # @sensitive
          PUBLIC_VAR=hello  # @public
        `,
      }));
      await g.finishLoad();

      const { collectTypeGenItems } = await import('../lib/type-generation');
      const { computeFilteredKeys } = await import('../lib/item-filter');
      // collectTypeGenItems already excludes @internal items - filtering operates on
      // what's left, so OP_TOKEN can never resurface no matter what it would otherwise match
      const items = await collectTypeGenItems(g);
      expect(items.map((i) => i.key)).not.toContain('OP_TOKEN');
      const filterKeys = computeFilteredKeys(items, '@sensitive', 'test filter');
      expect(filterKeys).toEqual(new Set(['API_TOKEN']));
    });
  });
});
