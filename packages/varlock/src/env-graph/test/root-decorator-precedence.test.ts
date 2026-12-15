import {
  describe, it, expect, vi,
} from 'vitest';
import path from 'node:path';
import outdent from 'outdent';
import { EnvGraph, DirectoryDataSource } from '../index';

// Graph-level root decorators (@preventLeaks, @redact, @encryptInjectedEnv, ...) are a single setting
// for the whole graph, so when several files set one, the highest precedence file must win,
// the same as it does for item values and item decorators.

async function loadSettings(files: Record<string, string>) {
  const currentDir = path.dirname(expect.getState().testPath!);
  vi.spyOn(process, 'cwd').mockReturnValue(currentDir);
  const g = new EnvGraph();
  g.overrideValues = {};
  g.setVirtualImports(currentDir, files);
  await g.setRootDataSource(new DirectoryDataSource(currentDir));
  await g.finishLoad();
  await g.resolveEnvValues();
  return g.getSerializedGraph().settings;
}

describe('graph-level root decorator precedence', () => {
  it('importing file overrides the file it imports', async () => {
    const settings = await loadSettings({
      '.env.schema': outdent`
        # @preventLeaks=true
        # @import(./.env.shared)
        # ---
        A=1
      `,
      '.env.shared': outdent`
        # @preventLeaks=false
        # ---
        B=2
      `,
    });
    expect(settings.preventLeaks).toBe(true);
  });

  it('importing file can turn a setting off that an imported file turns on', async () => {
    const settings = await loadSettings({
      '.env.schema': outdent`
        # @preventLeaks=false
        # @import(./.env.shared)
        # ---
        A=1
      `,
      '.env.shared': outdent`
        # @preventLeaks=true
        # ---
        B=2
      `,
    });
    expect(settings.preventLeaks).toBe(false);
  });

  it('later import overrides an earlier one', async () => {
    const settings = await loadSettings({
      '.env.schema': outdent`
        # @import(./.env.import1)
        # @import(./.env.import2)
        # ---
        A=1
      `,
      '.env.import1': outdent`
        # @preventLeaks=true
        # ---
        B=2
      `,
      '.env.import2': outdent`
        # @preventLeaks=false
        # ---
        C=3
      `,
    });
    expect(settings.preventLeaks).toBe(false);
  });

  it('an imported file still applies when the importing file does not set it', async () => {
    const settings = await loadSettings({
      '.env.schema': outdent`
        # @import(./.env.shared)
        # ---
        A=1
      `,
      '.env.shared': outdent`
        # @preventLeaks=false
        # ---
        B=2
      `,
    });
    expect(settings.preventLeaks).toBe(false);
  });

  it('.env.local overrides .env.schema', async () => {
    const settings = await loadSettings({
      '.env.schema': outdent`
        # @preventLeaks=true
        # ---
        A=1
      `,
      '.env.local': outdent`
        # @preventLeaks=false
        # ---
        A=2
      `,
    });
    expect(settings.preventLeaks).toBe(false);
  });

  it('a disabled file is skipped', async () => {
    const settings = await loadSettings({
      '.env.schema': outdent`
        # @preventLeaks=true
        # ---
        A=1
      `,
      '.env.local': outdent`
        # @disable
        # @preventLeaks=false
        # ---
        A=2
      `,
    });
    expect(settings.preventLeaks).toBe(true);
  });
});
