import {
  beforeEach, describe, expect, it, vi,
} from 'vitest';
import path from 'node:path';
import { parseAst } from 'vite';

// each directory resolves to its own env, like the projects of one Vitest run
vi.mock('varlock/exec-sync-varlock', () => ({
  execSyncVarlock: vi.fn((_command: string, opts?: { cwd?: string }) => {
    const name = path.basename(opts?.cwd ?? 'workspace');
    if (name === 'broken') throw new Error('load failed');
    return {
      stdout: JSON.stringify({
        basePath: opts?.cwd,
        sources: [{ enabled: true, path: '.env.schema' }],
        settings: {},
        config: {
          NAME: { value: name, isSensitive: false, isDynamic: false },
          [`ONLY_${name.toUpperCase()}`]: { value: 'x', isSensitive: false, isDynamic: true },
        },
      }),
      stderr: '',
    };
  }),
  VarlockExecError: class extends Error {},
}));

const ROOT_A = path.resolve('/projects/a');
const ROOT_B = path.resolve('/projects/b');

type PluginHooks = Record<string, (...args: Array<any>) => any>;

/** creates a plugin instance and runs its `config` hook, as a new vite server would */
async function startServer(root: string | undefined, options?: Record<string, unknown>) {
  const { varlockVitePlugin } = await import('../src/index');
  const plugin: PluginHooks = varlockVitePlugin(options)
    .find((p: { name: string }) => p.name === 'inject-varlock-config');
  await plugin.config({ root }, { command: 'serve', mode: 'test' });
  return plugin;
}

const transformContext = {
  environment: { name: 'client', mode: 'dev' },
  getModuleInfo: () => undefined,
  getModuleIds: () => [],
  parse: parseAst,
};

describe('several plugin instances in one process', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it('replaces ENV references with the env of its own project', async () => {
    const a = await startServer(ROOT_A);
    const b = await startServer(ROOT_B);

    const code = 'export const name = ENV.NAME;';
    expect(a.transform.call(transformContext, code, `${ROOT_A}/x.js`).code).toContain('"a"');
    expect(b.transform.call(transformContext, code, `${ROOT_B}/x.js`).code).toContain('"b"');
    expect(a.renderChunk.call(transformContext, code, { fileName: 'x.js' }).code).toContain('"a"');
    expect(a.transformIndexHtml('<title>%ENV.NAME%</title>')).toBe('<title>a</title>');
  });

  it('initializes the client and SSR runtimes with the env of its own project', async () => {
    const a = await startServer(ROOT_A, { ssrInjectMode: 'resolved-env' });
    await startServer(ROOT_B);

    const clientInit = a.load.call(transformContext, '\0virtual:varlock-client-init');
    expect(clientInit).toContain('ONLY_A');
    expect(clientInit).not.toContain('ONLY_B');

    const ssrInit = a.load.call({ environment: { name: 'ssr' } }, '\0varlock-ssr-init');
    expect(ssrInit).toContain('"NAME":{"value":"a"');
    expect(ssrInit).not.toContain('ONLY_B');
  });

  it('builds SSR init from its own env without loading it again', async () => {
    const a = await startServer(ROOT_A, { ssrInjectMode: 'resolved-env' });
    await startServer(ROOT_B);
    const { execSyncVarlock } = await import('varlock/exec-sync-varlock');
    const loads = vi.mocked(execSyncVarlock).mock.calls.length;

    const ssrInit = a.load.call({ environment: { name: 'ssr' } }, '\0varlock-ssr-init');

    expect(ssrInit).toContain('"NAME":{"value":"a"');
    expect(ssrInit).toContain('__varlockPublicDynamicKeys = ["ONLY_A"]');
    expect(vi.mocked(execSyncVarlock).mock.calls.length).toBe(loads);
  });

  it('watches the env files of its own project', async () => {
    const a = await startServer(ROOT_A);
    await startServer(ROOT_B);

    const config = { plugins: [], configFileDependencies: [] as Array<string> };
    await a.configResolved(config);
    expect(config.configFileDependencies).toEqual([path.join(ROOT_A, '.env.schema')]);
  });

  it('is not affected by an invalid config in another project', async () => {
    const a = await startServer(ROOT_A);
    const broken = await startServer(path.resolve('/projects/broken'));

    expect(a.transformIndexHtml('%ENV.NAME%')).toBe('a');
    expect(broken.transformIndexHtml('%ENV.NAME%')).toContain('config error');
  });

  it('does not use the env of another project when its own cannot be loaded', async () => {
    await startServer(ROOT_A);
    const broken = await startServer(path.resolve('/projects/broken'), { ssrInjectMode: 'resolved-env' });

    const code = 'export const name = ENV.NAME;';
    expect(broken.transform.call(transformContext, code, '/projects/broken/x.js')?.code ?? code).not.toContain('"a"');
    expect(broken.load.call(transformContext, '\0virtual:varlock-client-init')).not.toContain('ONLY_A');
    expect(broken.load.call({ environment: { name: 'ssr' } }, '\0varlock-ssr-init')).not.toContain('ONLY_A');

    const config = { plugins: [], configFileDependencies: [] as Array<string> };
    await broken.configResolved(config);
    expect(config.configFileDependencies).toEqual([]);
  });

  it('loads the env of the working directory when no root is set', async () => {
    const name = path.basename(process.cwd());
    const first = await startServer(undefined);
    await startServer(ROOT_A);
    const second = await startServer(undefined);

    expect(first.transformIndexHtml('%ENV.NAME%')).toBe(name);
    expect(second.transformIndexHtml('%ENV.NAME%')).toBe(name);
  });

  it('uses the reloaded env when its server restarts', async () => {
    const plugin = await startServer(ROOT_A);
    await plugin.config({ root: ROOT_B }, { command: 'serve', mode: 'test' });

    expect(plugin.transformIndexHtml('%ENV.NAME%')).toBe('b');
  });
});
