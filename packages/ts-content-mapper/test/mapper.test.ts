// End-to-end tests: each one runs the real TypeScript 7.1 `tsc --runExternalCode`, which starts the built mapper
// (dist/server.mjs) the same way an app would. Needs `bunx turbo run build --filter=@varlock/ts-content-mapper`
// first (turbo's test:ci task does that).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  afterAll, beforeAll, describe, expect, it,
} from 'vitest';

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE_DIR = path.join(PKG_DIR, 'example');
const TSC = process.env.VARLOCK_TEST_TSC ?? path.join(EXAMPLE_DIR, 'node_modules/.bin/tsc');
const NETWORK_GUARD = path.join(PKG_DIR, 'test/fixtures/network-guard.mjs');

const TSCONFIG = {
  compilerOptions: {
    target: 'es2023', lib: ['ES2023'], module: 'nodenext', moduleResolution: 'nodenext', strict: true, noEmit: true, skipLibCheck: true,
  },
  contentMappers: [
    {
      package: '@varlock/ts-content-mapper',
      include: ['**/.env.schema', '**/*.env.schema'],
      options: { exposeEnv: 'global' },
    },
  ],
  include: ['src', '**/.env.schema', '**/*.env.schema'],
};

const tmpDirs: Array<string> = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

beforeAll(() => {
  for (const f of [path.join(PKG_DIR, 'dist/server.mjs'), path.join(PKG_DIR, '../varlock/dist/index.mjs'), TSC]) {
    if (!fs.existsSync(f)) throw new Error(`${f} is missing: run \`bun install\` and \`bunx turbo run build --filter=@varlock/ts-content-mapper\``);
  }
});

/** a throwaway project outside the repo that resolves varlock, the mapper and TS 7.1 through the example's node_modules */
function makeProject(files: Record<string, string>, tsconfigOverride: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'varlock-ts-mapper-'));
  tmpDirs.push(dir);
  fs.symlinkSync(path.join(EXAMPLE_DIR, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const merged: Record<string, unknown> = { ...TSCONFIG, ...tsconfigOverride };
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(merged, null, 2));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

function runTsc(projectDir: string, env: Record<string, string> = {}) {
  const r = spawnSync(TSC, ['-p', projectDir, '--runExternalCode', '--pretty', 'false'], {
    cwd: projectDir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env },
  });
  return { status: r.status, output: `${r.stdout}${r.stderr}`.trim() };
}

const exampleSchema = () => fs.readFileSync(path.join(EXAMPLE_DIR, '.env.schema'), 'utf8');
const typeAssertions = () => fs.readFileSync(path.join(EXAMPLE_DIR, 'src/type-assertions.ts'), 'utf8');

describe('the example app', () => {
  it('type-checks, with ENV typed from .env.schema', () => {
    const r = runTsc(EXAMPLE_DIR);
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
  });

  it('needs --runExternalCode (without it tsc fails fast with TS18068)', () => {
    const r = spawnSync(TSC, ['-p', EXAMPLE_DIR, '--pretty', 'false'], { encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('TS18068');
    expect(r.stdout).toContain('--runExternalCode');
  });

  it('has type assertions that fail when the schema types change', () => {
    // control for the test above: the same assertion file against a schema with different types must not compile
    const schema = exampleSchema()
      .replace('# @type=port @required\nPORT', '# @type=string @required\nPORT')
      .replace('# @type=enum(debug, info, warn, error) @required', '# @type=enum(debug, info) @required')
      .replace('# @type=url\nSENTRY_DSN', '# @type=url @required\nSENTRY_DSN');
    const dir = makeProject({ '.env.schema': schema, 'src/type-assertions.ts': typeAssertions() });
    const r = runTsc(dir);
    expect(r.status).not.toBe(0);
    const failing = [...r.output.matchAll(/src\/type-assertions\.ts\((\d+),\d+\): error TS2344/g)].map((m) => Number(m[1]));
    const lineOf = (needle: string) => typeAssertions().split('\n').findIndex((l) => l.includes(needle)) + 1;
    expect(failing.sort()).toEqual([lineOf('ENV.PORT'), lineOf('ENV.LOG_LEVEL'), lineOf('ENV.SENTRY_DSN')].sort());
  });
});

describe('type errors', () => {
  it('reports a wrong-typed use of ENV in app code', () => {
    const dir = makeProject({
      '.env.schema': exampleSchema(),
      'src/index.ts': [
        "import { ENV } from 'varlock/env';",
        'export const port: string = ENV.PORT;',
        "export const level: 'trace' = ENV.LOG_LEVEL;",
        'export const missing = ENV.NOT_IN_SCHEMA;',
        '',
      ].join('\n'),
    });
    const r = runTsc(dir);
    expect(r.status).toBe(2);
    expect(r.output).toContain("src/index.ts(2,14): error TS2322: Type 'number' is not assignable to type 'string'.");
    expect(r.output).toMatch(/src\/index\.ts\(3,14\): error TS2322: Type '"debug" \| "error" \| "info" \| "warn"' is not assignable to type '"trace"'/);
    expect(r.output).toContain("src/index.ts(4,28): error TS2339: Property 'NOT_IN_SCHEMA' does not exist");
  });

  it('reports schema errors as TS diagnostics located in .env.schema, next to app errors', () => {
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        '# @type=port',
        'PORT=not-a-port',
        '# @type=porrt',
        'OTHER_PORT=8080',
        '',
      ].join('\n'),
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const p: string = ENV.PORT;\n",
    });
    const r = runTsc(dir);
    expect(r.status).toBe(2);
    // invalid static value: varlock's own coerce/validate, at the value
    expect(r.output).toMatch(/^\.env\.schema\(4,6\): error TS2345: .*varlock: PORT: /m);
    // unknown data type: a TS "did you mean" at the type name
    expect(r.output).toMatch(/^\.env\.schema\(5,9\): error TS2551: Property 'porrt' does not exist on type 'VarlockDataTypes'\. Did you mean 'port'\?/m);
    // the schema errors do not hide app errors
    expect(r.output).toContain("src/index.ts(2,14): error TS2322: Type 'number' is not assignable to type 'string'.");
  });
});

describe('shape mode', () => {
  it('never runs exec() from the schema, and still types the other items', () => {
    const dir = makeProject({});
    const itemMarker = path.join(dir, 'MARKER_ITEM');
    const bulkMarker = path.join(dir, 'MARKER_BULK');
    const schema = [
      '# @defaultSensitive=false',
      `# @setValuesBulk(exec("touch '${bulkMarker}' && echo {}"), format=json)`,
      '# ---',
      `TOKEN=exec("touch '${itemMarker}'")`,
      '# @type=port',
      'PORT=3000',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, '.env.schema'), schema);
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src/index.ts'), "import { ENV } from 'varlock/env';\nexport const p: number = ENV.PORT;\nexport const t: string | undefined = ENV.TOKEN;\n");

    const guardLog = path.join(dir, 'guard.log');
    const r = runTsc(dir, { NODE_OPTIONS: `--import=${NETWORK_GUARD}`, NETWORK_GUARD_LOG: guardLog });
    const guardEvents = fs.readFileSync(guardLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(guardEvents.some((e) => e.kind === 'loaded' && e.argv.some((a: string) => a.endsWith('dist/server.mjs')))).toBe(true);
    expect(guardEvents.filter((e) => e.kind === 'network' || e.kind === 'child_process')).toEqual([]);
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
    expect(fs.existsSync(itemMarker)).toBe(false);
    expect(fs.existsSync(bulkMarker)).toBe(false);

    // control: the same schema loaded by varlock in default mode does run both commands
    const load = `
      const { internal } = await import('varlock');
      const g = new internal.EnvGraph();
      g.basePath = ${JSON.stringify(dir)};
      await g.setRootDataSource(new internal.DotEnvFileDataSource(${JSON.stringify(path.join(dir, '.env.schema'))}));
      await g.finishLoad();
      await g.resolveEnvValues();
    `;
    const c = spawnSync(process.execPath, ['--input-type=module', '-e', load], { cwd: PKG_DIR, encoding: 'utf8' });
    expect(c.stderr).toBe('');
    expect(fs.existsSync(itemMarker)).toBe(true);
    expect(fs.existsSync(bulkMarker)).toBe(true);
  });

  it('makes no network request, even for a pinned plugin that is not installed', () => {
    const dir = makeProject({
      '.env.schema': '# @plugin(@varlock/doppler-plugin@2.0.2)\n# ---\n# @type=port\nPORT=3000\n',
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const env = ENV;\n",
    });
    const home = path.join(dir, 'home');
    fs.mkdirSync(home);
    const log = path.join(dir, 'network.log');
    const env = {
      NODE_OPTIONS: `--import=${NETWORK_GUARD}`, NETWORK_GUARD_LOG: log, HOME: home, XDG_CONFIG_HOME: home,
    };
    const r = runTsc(dir, env);
    const events = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    // the guard was loaded into the mapper process itself
    expect(events.some((e) => e.kind === 'loaded' && e.argv.some((a: string) => a.endsWith('dist/server.mjs')))).toBe(true);
    expect(events.filter((e) => e.kind === 'network' || e.kind === 'child_process')).toEqual([]);
    // the refusal shows up as a TS error on the @plugin line, and nothing lands in varlock's plugin cache
    expect(r.output).toMatch(/^\.env\.schema\(1,\d+\): error TS2345: .*shape mode never downloads plugins/m);
    expect(fs.readdirSync(home)).toEqual([]);

    // control: the guard does see a request when one is made
    const controlLog = path.join(dir, 'control.log');
    spawnSync(process.execPath, ['-e', "fetch('http://127.0.0.1:9/').catch(() => {})"], {
      encoding: 'utf8', env: { ...process.env, ...env, NETWORK_GUARD_LOG: controlLog },
    });
    expect(fs.readFileSync(controlLog, 'utf8')).toContain('"kind":"network"');
  });

  it('keeps values of sensitive items out of the virtual TypeScript', () => {
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        '# @sensitive @example=sk_example_secret_value',
        'STATIC_SECRET=sk_live_static_secret_value',
        '',
      ].join('\n'),
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const s: string | undefined = ENV.STATIC_SECRET;\n",
    });
    const dump = path.join(dir, 'dump');
    const r = runTsc(dir, { VARLOCK_MAPPER_DUMP: dump });
    expect(r.output).toBe('');
    const virtual = fs.readdirSync(dump).map((f) => fs.readFileSync(path.join(dump, f), 'utf8')).join('\n');
    expect(virtual).toContain('STATIC_SECRET');
    expect(virtual).not.toContain('sk_live_static_secret_value');
    expect(virtual).not.toContain('sk_example_secret_value');
  });
});

describe('a schema regex that backtracks', () => {
  it('does not stall the type check', () => {
    // on the default regex engine this value takes about 20 seconds to reject
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        '# @type=string(matches=regex("^(a+)+$"))',
        `CODE=${'a'.repeat(30)}!`,
        '',
      ].join('\n'),
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const code: string = ENV.CODE;\n",
    });
    const startedAt = performance.now();
    const r = runTsc(dir);
    expect(performance.now() - startedAt).toBeLessThan(5000);
    expect(r.output).toContain('Value must match regex');
  });
});



async function runLspChecks(dir: string, relFile: string, needle: string, newName: string) {
  const { spawn } = await import('node:child_process');
  const child = spawn(TSC, ['--lsp', '--stdio'], { cwd: dir });
  let buf = Buffer.alloc(0);
  const responses = new Map<number, (msg: any) => void>();
  child.stdout.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const str = buf.toString('utf8');
      const m = /Content-Length: (\d+)\r\n\r\n/.exec(str);
      if (!m) break;
      const headerLen = Buffer.byteLength(str.slice(0, m.index + m[0].length), 'utf8');
      const len = Number(m[1]);
      if (buf.length < headerLen + len) break;
      const body = buf.subarray(headerLen, headerLen + len).toString('utf8');
      buf = buf.subarray(headerLen + len);
      const msg = JSON.parse(body);
      if (msg.method && msg.id !== undefined) {
        const result = msg.method === 'workspace/configuration'
          ? msg.params.items.map(() => ({ experimental: { runExternalCode: true }, runExternalCode: true }))
          : null;
        const resp = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result });
        if (!child.killed && child.stdin.writable) {
          child.stdin.write(`Content-Length: ${Buffer.byteLength(resp, 'utf8')}\r\n\r\n${resp}`);
        }
        continue;
      }
      if (msg.id !== undefined && responses.has(msg.id)) {
        responses.get(msg.id)!(msg);
        responses.delete(msg.id);
      }
    }
  });

  let seq = 1;
  const req = (method: string, params: unknown) => new Promise<any>((resolve) => {
    const id = seq++;
    responses.set(id, resolve);
    const body = JSON.stringify({
      jsonrpc: '2.0', id, method, params,
    });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
  });
  const notify = (method: string, params: unknown) => {
    const body = JSON.stringify({ jsonrpc: '2.0', method, params });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
  };

  try {
    const rootUri = `file://${dir}`;
    await req('initialize', {
      processId: process.pid,
      rootUri,
      capabilities: { workspace: { configuration: true } },
      initializationOptions: { runExternalCode: true },
    });
    notify('initialized', {});
    const text = fs.readFileSync(path.join(dir, relFile), 'utf8');
    notify('textDocument/didOpen', {
      textDocument: {
        uri: `${rootUri}/${relFile}`, languageId: 'typescript', version: 1, text,
      },
    });
    const lines = text.split('\n');
    const line = lines.findIndex((l) => l.includes(needle));
    const character = lines[line].indexOf(needle);
    let hover: any;
    let definition: any;
    let rename: any;
    for (let i = 0; i < 30; i++) {
      await new Promise<void>((res) => {
        setTimeout(() => res(), 150);
      });
      hover = await req('textDocument/hover', {
        textDocument: { uri: `${rootUri}/${relFile}` },
        position: { line, character },
      });
      if (hover?.result?.contents?.value?.includes('number')) {
        definition = await req('textDocument/definition', {
          textDocument: { uri: `${rootUri}/${relFile}` },
          position: { line, character },
        });
        rename = await req('textDocument/rename', {
          textDocument: { uri: `${rootUri}/${relFile}` },
          position: { line, character },
          newName,
        });
        break;
      }
    }
    return {
      rootUri, hover, definition, rename,
    };
  } finally {
    child.kill();
  }
}

describe('TS 7.1 #65047 manifest extensions + include glob', () => {
  it('claims .env.schema and named foo.env.schema without tsconfig extensions, and ignores other.schema', () => {
    const dir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\n# @type=port @required\nPORT=3000\n',
      'sub/db.env.schema': '# @defaultSensitive=false\n# ---\n# @type=string @required\nDB_URL=postgres://localhost/app\n',
      'other.schema': 'NOT VALID VARLOCK SYNTAX {{{{',
      'src/index.ts': [
        "import { ENV } from 'varlock/env';",
        'export const port: number = ENV.PORT;',
        'export const db: string = ENV.DB_URL;',
        '',
      ].join('\n'),
    }, {
      include: ['src', '**/.env.schema', '**/*.schema'],
    });

    const r = runTsc(dir);
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('TS 7.1 #65446 dynamicConfig + watchedFiles', () => {
  it('registers @imported schemas as watchedFiles and re-validates live in TS 7.1 LSP on change', async () => {
    const { spawn } = await import('node:child_process');
    const idxText = "import { ENV } from 'varlock/env';\nexport const p: number = ENV.SHARED_PORT;\n";
    const dir = makeProject({
      '.env.shared': '# @defaultSensitive=false\n# ---\n# @type=port @required\nSHARED_PORT=4000\n',
      '.env.schema': '# @import(./.env.shared)\n# @defaultSensitive=false\n# ---\nAPP_NAME=demo\n',
      'src/index.ts': idxText,
    });

    const child = spawn(TSC, ['--lsp', '--stdio'], { cwd: dir });
    let buf = Buffer.alloc(0);
    const pending = new Map<number, (msg: any) => void>();
    const registeredGlobs: Array<string> = [];
    const globWaiters: Array<() => void> = [];

    child.stdin.on('error', () => undefined);

    const writeMsg = (msg: unknown) => {
      if (child.killed || child.stdin.destroyed || !child.stdin.writable) return;
      const body = JSON.stringify(msg);
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
    };

    const waitForGlob = (glob: string, timeoutMs = 5_000) => {
      if (registeredGlobs.includes(glob)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for watchedFiles glob ${glob}; saw: ${JSON.stringify(registeredGlobs)}`));
        }, timeoutMs);
        const check = () => {
          if (registeredGlobs.includes(glob)) {
            clearTimeout(timer);
            resolve();
          }
        };
        globWaiters.push(check);
      });
    };

    child.stdout.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const str = buf.toString('utf8');
        const m = /Content-Length: (\d+)\r\n\r\n/.exec(str);
        if (!m) break;
        const headerBytes = Buffer.byteLength(str.slice(0, m.index + m[0].length), 'utf8');
        const len = Number(m[1]);
        if (buf.length < headerBytes + len) break;
        const msg = JSON.parse(buf.subarray(headerBytes, headerBytes + len).toString('utf8'));
        buf = buf.subarray(headerBytes + len);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)!(msg);
          pending.delete(msg.id);
        } else if (msg.method === 'client/registerCapability') {
          for (const reg of msg.params?.registrations ?? []) {
            for (const w of reg.registerOptions?.watchers ?? []) {
              if (typeof w.globPattern === 'string') registeredGlobs.push(w.globPattern);
            }
          }
          for (const notify of globWaiters) notify();
          writeMsg({ jsonrpc: '2.0', id: msg.id, result: null });
        }
      }
    });

    let seq = 1;
    const rpc = (method: string, params: unknown) => new Promise<any>((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      writeMsg({
        jsonrpc: '2.0', id, method, params,
      });
    });

    try {
      const rootUri = `file://${dir}`;
      await rpc('initialize', {
        processId: process.pid,
        rootUri,
        initializationOptions: { runExternalCode: true },
        capabilities: {
          workspace: { didChangeWatchedFiles: { dynamicRegistration: true } },
          textDocument: { diagnostic: {} },
        },
      });
      writeMsg({ jsonrpc: '2.0', method: 'initialized', params: {} });
      writeMsg({
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: `${rootUri}/src/index.ts`, languageId: 'typescript', version: 1, text: idxText,
          },
        },
      });

      const before = await rpc('textDocument/diagnostic', { textDocument: { uri: `${rootUri}/src/index.ts` } });
      expect(before.result?.items ?? []).toEqual([]);
      // tsgo registers watchedFiles asynchronously alongside the initial diagnostic response
      await waitForGlob(path.join(dir, '.env.shared'));
      expect(registeredGlobs).toContain(path.join(dir, '.env.shared'));

      // Edit the @imported schema so SHARED_PORT changes from number (port) to boolean
      fs.writeFileSync(
        path.join(dir, '.env.shared'),
        '# @defaultSensitive=false\n# ---\n# @type=boolean @required\nSHARED_PORT=true\n',
      );
      writeMsg({
        jsonrpc: '2.0',
        method: 'workspace/didChangeWatchedFiles',
        params: { changes: [{ uri: `${rootUri}/.env.shared`, type: 2 }] },
      });

      const after = await rpc('textDocument/diagnostic', { textDocument: { uri: `${rootUri}/src/index.ts` } });
      const msgs = (after.result?.items ?? []).map((d: { message: string }) => d.message);
      expect(msgs).toContain("Type 'boolean' is not assignable to type 'number'.");
    } finally {
      child.kill();
    }
  });

  it('tracks plugin package.json and plugin-manifest.json in watchedFiles and updates configIdentity when edited', async () => {
    const { spawn } = await import('node:child_process');
    const dir = makeProject({
      'my-plugin/package.json': JSON.stringify({
        name: 'my-plugin', version: '1.0.0', exports: { './manifest': './plugin-manifest.json' },
      }),
      'my-plugin/plugin-manifest.json': JSON.stringify({ name: 'my-plugin', version: '1.0.0' }),
      '.env.schema': '# @plugin(./my-plugin/)\n# @defaultSensitive=false\n# ---\nPORT=3000\n',
    });

    const child = spawn(process.execPath, [path.join(PKG_DIR, 'dist/server.mjs')], { cwd: PKG_DIR });
    let buf = Buffer.alloc(0);
    const pending = new Map<number, (msg: any) => void>();
    child.stdout.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const str = buf.toString('utf8');
        const m = /Content-Length: (\d+)\r\n\r\n/.exec(str);
        if (!m) break;
        const headerBytes = Buffer.byteLength(str.slice(0, m.index + m[0].length), 'utf8');
        const len = Number(m[1]);
        if (buf.length < headerBytes + len) break;
        const body = buf.subarray(headerBytes, headerBytes + len).toString('utf8');
        buf = buf.subarray(headerBytes + len);
        const msg = JSON.parse(body);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)!(msg);
          pending.delete(msg.id);
        }
      }
    });
    let seq = 1;
    const rpc = (method: string, params: unknown) => new Promise<any>((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      const body = JSON.stringify({
        jsonrpc: '2.0', id, method, params,
      });
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
    });
    try {
      await rpc('initialize', { positionEncodings: ['utf-16'] });
      const o1 = await rpc('openProject', {
        configFileName: path.join(dir, 'tsconfig.json'), projectHandle: 'h1', compilerOptions: {}, options: {},
      });
      expect(o1.result.watchedFiles).toContain(path.join(dir, 'my-plugin/package.json'));
      expect(o1.result.watchedFiles).toContain(path.join(dir, 'my-plugin/plugin-manifest.json'));

      fs.writeFileSync(
        path.join(dir, 'my-plugin/plugin-manifest.json'),
        JSON.stringify({ name: 'my-plugin', version: '1.0.1' }),
      );
      const o2 = await rpc('openProject', {
        configFileName: path.join(dir, 'tsconfig.json'), projectHandle: 'h2', compilerOptions: {}, options: {},
      });
      expect(o2.result.configIdentity).not.toBe(o1.result.configIdentity);
    } finally {
      child.kill();
    }
  });
});

/** the built mapper over stdio JSON-RPC, for tests that only look at `openProject` results */
async function startMapperRpc() {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [path.join(PKG_DIR, 'dist/server.mjs')], { cwd: PKG_DIR });
  let buf = Buffer.alloc(0);
  const pending = new Map<number, (msg: any) => void>();
  child.stdin.on('error', () => undefined);
  child.stdout.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const str = buf.toString('utf8');
      const m = /Content-Length: (\d+)\r\n\r\n/.exec(str);
      if (!m) break;
      const headerBytes = Buffer.byteLength(str.slice(0, m.index + m[0].length), 'utf8');
      const len = Number(m[1]);
      if (buf.length < headerBytes + len) break;
      const msg = JSON.parse(buf.subarray(headerBytes, headerBytes + len).toString('utf8'));
      buf = buf.subarray(headerBytes + len);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)!(msg);
        pending.delete(msg.id);
      }
    }
  });
  let seq = 1;
  const rpc = (method: string, params: unknown) => new Promise<any>((resolve) => {
    const id = seq++;
    pending.set(id, resolve);
    const body = JSON.stringify({
      jsonrpc: '2.0', id, method, params,
    });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
  });
  await rpc('initialize', { positionEncodings: ['utf-16'] });
  let handles = 0;
  const openProject = async (dir: string, options: Record<string, unknown> = {}) => {
    const res = await rpc('openProject', {
      configFileName: path.join(dir, 'tsconfig.json'), projectHandle: `h${++handles}`, compilerOptions: {}, options,
    });
    return res.result as { configIdentity: string, watchedFiles: Array<string> };
  };
  return { openProject, close: () => child.kill() };
}

describe('dynamicConfig soundness (configIdentity + watchedFiles, exact-path watching)', () => {
  it('watches an @import target that does not exist yet, and creating it (even empty) changes configIdentity', async () => {
    const dir = makeProject({
      '.env.schema': '# @import(./.env.shared)\n# @defaultSensitive=false\n# ---\nAPP_NAME=demo\n',
    });
    const mapper = await startMapperRpc();
    try {
      const before = await mapper.openProject(dir);
      expect(before.watchedFiles).toContain(path.join(dir, '.env.shared'));

      fs.writeFileSync(path.join(dir, '.env.shared'), '');
      const after = await mapper.openProject(dir);
      expect(after.watchedFiles).toContain(path.join(dir, '.env.shared'));
      expect(after.configIdentity).not.toBe(before.configIdentity);
    } finally {
      mapper.close();
    }
  });

  it('updates ENV live in the TS 7.1 LSP when a missing @import target is created', async () => {
    const { spawn } = await import('node:child_process');
    const idxText = "import { ENV } from 'varlock/env';\nexport const p: number = ENV.SHARED_PORT;\n";
    const dir = makeProject({
      '.env.schema': '# @import(./.env.shared)\n# @defaultSensitive=false\n# ---\nAPP_NAME=demo\n',
      'src/index.ts': idxText,
    });

    const child = spawn(TSC, ['--lsp', '--stdio'], { cwd: dir });
    let buf = Buffer.alloc(0);
    const pending = new Map<number, (msg: any) => void>();
    const registeredGlobs: Array<string> = [];
    const globWaiters: Array<() => void> = [];
    child.stdin.on('error', () => undefined);
    const writeMsg = (msg: unknown) => {
      if (child.killed || child.stdin.destroyed || !child.stdin.writable) return;
      const body = JSON.stringify(msg);
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
    };
    const waitForGlob = (glob: string, timeoutMs = 5_000) => {
      if (registeredGlobs.includes(glob)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for watchedFiles glob ${glob}; saw: ${JSON.stringify(registeredGlobs)}`));
        }, timeoutMs);
        globWaiters.push(() => {
          if (registeredGlobs.includes(glob)) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    };
    child.stdout.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const str = buf.toString('utf8');
        const m = /Content-Length: (\d+)\r\n\r\n/.exec(str);
        if (!m) break;
        const headerBytes = Buffer.byteLength(str.slice(0, m.index + m[0].length), 'utf8');
        const len = Number(m[1]);
        if (buf.length < headerBytes + len) break;
        const msg = JSON.parse(buf.subarray(headerBytes, headerBytes + len).toString('utf8'));
        buf = buf.subarray(headerBytes + len);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)!(msg);
          pending.delete(msg.id);
        } else if (msg.method === 'client/registerCapability') {
          for (const reg of msg.params?.registrations ?? []) {
            for (const w of reg.registerOptions?.watchers ?? []) {
              if (typeof w.globPattern === 'string') registeredGlobs.push(w.globPattern);
            }
          }
          for (const notify of globWaiters) notify();
          writeMsg({ jsonrpc: '2.0', id: msg.id, result: null });
        }
      }
    });
    let seq = 1;
    const rpc = (method: string, params: unknown) => new Promise<any>((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      writeMsg({
        jsonrpc: '2.0', id, method, params,
      });
    });
    const diagnosticMessages = async (uri: string) => {
      const res = await rpc('textDocument/diagnostic', { textDocument: { uri } });
      return (res.result?.items ?? []).map((d: { message: string }) => d.message) as Array<string>;
    };

    try {
      const rootUri = `file://${dir}`;
      await rpc('initialize', {
        processId: process.pid,
        rootUri,
        initializationOptions: { runExternalCode: true },
        capabilities: {
          workspace: { didChangeWatchedFiles: { dynamicRegistration: true } },
          textDocument: { diagnostic: {} },
        },
      });
      writeMsg({ jsonrpc: '2.0', method: 'initialized', params: {} });
      writeMsg({
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: `${rootUri}/src/index.ts`, languageId: 'typescript', version: 1, text: idxText,
          },
        },
      });

      // SHARED_PORT does not exist yet, so the use in src/index.ts is an error
      const before = await diagnosticMessages(`${rootUri}/src/index.ts`);
      expect(before.some((m) => m.includes('SHARED_PORT'))).toBe(true);
      // the missing target is watched from the start
      await waitForGlob(path.join(dir, '.env.shared'));

      fs.writeFileSync(
        path.join(dir, '.env.shared'),
        '# @defaultSensitive=false\n# ---\n# @type=port @required\nSHARED_PORT=4000\n',
      );
      writeMsg({
        jsonrpc: '2.0',
        method: 'workspace/didChangeWatchedFiles',
        params: { changes: [{ uri: `${rootUri}/.env.shared`, type: 1 }] },
      });

      let after: Array<string> = before;
      for (let i = 0; i < 20; i++) {
        after = await diagnosticMessages(`${rootUri}/src/index.ts`);
        if (after.length === 0) break;
        await new Promise<void>((res) => {
          setTimeout(() => res(), 200);
        });
      }
      expect(after).toEqual([]);
    } finally {
      child.kill();
    }
  });

  it('watches the existing .env* files and standard candidates of a directory @import, and a new .env.extra changes configIdentity', async () => {
    const dir = makeProject({
      '.env.schema': '# @import(./env/)\n# @defaultSensitive=false\n# ---\nAPP_NAME=demo\n',
      'env/.env.base': '# @defaultSensitive=false\n# ---\nBASE=1\n',
    });
    const mapper = await startMapperRpc();
    try {
      const before = await mapper.openProject(dir);
      expect(before.watchedFiles).toContain(path.join(dir, 'env/.env.base'));
      for (const std of ['.env.schema', '.env', '.env.local']) {
        expect(before.watchedFiles).toContain(path.join(dir, 'env', std));
      }

      fs.writeFileSync(path.join(dir, 'env/.env.extra'), '');
      const after = await mapper.openProject(dir);
      expect(after.watchedFiles).toContain(path.join(dir, 'env/.env.extra'));
      expect(after.configIdentity).not.toBe(before.configIdentity);
    } finally {
      mapper.close();
    }
  });

  it('tracks a conflicting NodeJS.ProcessEnv .d.ts only when the process.env augmentation can be emitted', async () => {
    const dir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\nAPP_NAME=demo\n',
      'env.d.ts': 'export {};\n',
      'global.d.ts': 'export {};\n',
    });
    const conflicting = 'declare namespace NodeJS {\n  interface ProcessEnv {\n    FOO?: string;\n  }\n}\n';
    const globalDts = path.join(dir, 'global.d.ts');
    const mapper = await startMapperRpc();
    try {
      const full = { mode: 'full', exposeEnv: 'global' };
      const typesOnly = { mode: 'types-only', exposeEnv: 'global' };
      const local = { mode: 'full', exposeEnv: 'local' };

      const fullBefore = await mapper.openProject(dir, full);
      const typesOnlyBefore = await mapper.openProject(dir, typesOnly);
      const localBefore = await mapper.openProject(dir, local);
      expect(fullBefore.watchedFiles).toContain(globalDts);
      expect(fullBefore.watchedFiles).not.toContain(path.join(dir, 'env.d.ts'));
      expect(typesOnlyBefore.watchedFiles).not.toContain(globalDts);
      expect(localBefore.watchedFiles).not.toContain(globalDts);

      fs.writeFileSync(globalDts, conflicting);
      const fullConflict = await mapper.openProject(dir, full);
      expect(fullConflict.configIdentity).not.toBe(fullBefore.configIdentity);
      expect((await mapper.openProject(dir, typesOnly)).configIdentity).toBe(typesOnlyBefore.configIdentity);
      expect((await mapper.openProject(dir, local)).configIdentity).toBe(localBefore.configIdentity);

      fs.rmSync(globalDts);
      const fullRemoved = await mapper.openProject(dir, full);
      expect(fullRemoved.configIdentity).not.toBe(fullConflict.configIdentity);
    } finally {
      mapper.close();
    }
  });

  it('changes configIdentity when a type in .env.schema changes without touching @import/@plugin', async () => {
    const schema = (type: string) => `# @defaultSensitive=false\n# ---\n# @type=${type}\nPORT=3000\n`;
    const dir = makeProject({ '.env.schema': schema('port') });
    const mapper = await startMapperRpc();
    try {
      const before = await mapper.openProject(dir);
      fs.writeFileSync(path.join(dir, '.env.schema'), schema('string'));
      const after = await mapper.openProject(dir);
      expect(after.configIdentity).not.toBe(before.configIdentity);
    } finally {
      mapper.close();
    }
  });

  it('ignores root package.json fields other than dependencies in configIdentity', async () => {
    const pkg = (scripts: Record<string, string>, deps: Record<string, string>) => JSON.stringify({
      name: 'app', version: '1.0.0', scripts, dependencies: deps,
    });
    const dir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\nAPP_NAME=demo\n',
      'package.json': pkg({ build: 'tsc' }, { varlock: '1.0.0' }),
    });
    const mapper = await startMapperRpc();
    try {
      const before = await mapper.openProject(dir);
      expect(before.watchedFiles).toContain(path.join(dir, 'package.json'));

      fs.writeFileSync(path.join(dir, 'package.json'), pkg({ build: 'tsc -b', test: 'vitest' }, { varlock: '1.0.0' }));
      const scriptsEdited = await mapper.openProject(dir);
      expect(scriptsEdited.configIdentity).toBe(before.configIdentity);

      fs.writeFileSync(path.join(dir, 'package.json'), pkg({ build: 'tsc -b', test: 'vitest' }, { varlock: '1.0.1' }));
      const depsEdited = await mapper.openProject(dir);
      expect(depsEdited.configIdentity).not.toBe(before.configIdentity);
    } finally {
      mapper.close();
    }
  });
});

describe('TS 7.1 #65565 JSON-RPC protocol conformance', () => {
  it('conforms initialize, openProject, transform, optionDiagnostics, and closeProject to contentmapper.schema.json', async () => {
    const { spawn } = await import('node:child_process');
    const serverPath = path.join(PKG_DIR, 'dist/server.mjs');
    const child = spawn(process.execPath, [serverPath], { cwd: PKG_DIR });
    let buf = Buffer.alloc(0);
    const pending = new Map<number, (msg: any) => void>();

    child.stdout.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const str = buf.toString('utf8');
        const m = /Content-Length: (\d+)\r\n\r\n/.exec(str);
        if (!m) break;
        const headerBytes = Buffer.byteLength(str.slice(0, m.index + m[0].length), 'utf8');
        const len = Number(m[1]);
        if (buf.length < headerBytes + len) break;
        const body = buf.subarray(headerBytes, headerBytes + len).toString('utf8');
        buf = buf.subarray(headerBytes + len);
        const msg = JSON.parse(body);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)!(msg);
          pending.delete(msg.id);
        }
      }
    });

    let seq = 1;
    const rpc = (method: string, params: unknown) => new Promise<any>((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      const body = JSON.stringify({
        jsonrpc: '2.0', id, method, params,
      });
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
    });

    const dir = makeProject({
      '.env.shared': '# @defaultSensitive=false\n# ---\nSHARED_KEY=abc\n',
      '.env.schema': '# @import(./.env.shared)\n# @defaultSensitive=false\n# ---\n# @type=port\nPORT=3000\n',
    });

    try {
      const initRes = await rpc('initialize', { positionEncodings: ['utf-8', 'utf-16'] });
      expect(initRes.result).toEqual({ positionEncoding: 'utf-16', diagnosticSource: 'varlock' });

      const openRes = await rpc('openProject', {
        configFileName: path.join(dir, 'tsconfig.json'),
        projectHandle: 'p1',
        compilerOptions: {},
        options: { mode: 'types-only' },
      });
      expect(typeof openRes.result.configIdentity).toBe('string');
      expect(openRes.result.configIdentity.length).toBeGreaterThan(0);
      expect(Array.isArray(openRes.result.watchedFiles)).toBe(true);
      expect(openRes.result.watchedFiles).toContain(path.join(dir, '.env.shared'));
      for (const wf of openRes.result.watchedFiles) expect(path.isAbsolute(wf)).toBe(true);

      const schemaContent = fs.readFileSync(path.join(dir, '.env.schema'), 'utf8');
      const trRes = await rpc('transform', {
        fileName: path.join(dir, '.env.schema'),
        content: schemaContent,
        projectHandle: 'p1',
      });
      const r = trRes.result;
      expect(r.extension).toBe('.ts');
      expect(typeof r.text).toBe('string');
      expect(r.supplemental).toBeUndefined();
      // Validate SpanMapSegment ordering, disjointness, bounds, and verbatim equality
      let prevVEnd = 0;
      for (const seg of r.mappings ?? []) {
        expect(seg.length).toBeGreaterThanOrEqual(5);
        const [vStart, vLen, oStart, oLen, kind] = seg;
        expect(vStart).toBeGreaterThanOrEqual(prevVEnd);
        expect(vLen).toBeGreaterThanOrEqual(0);
        expect(oStart).toBeGreaterThanOrEqual(0);
        expect(oLen).toBeGreaterThanOrEqual(0);
        expect([0, 1, 2]).toContain(kind);
        if (kind === 0) {
          expect(r.text.slice(vStart, vStart + vLen)).toBe(schemaContent.slice(oStart, oStart + oLen));
        }
        prevVEnd = vStart + vLen;
      }

      const badOpen = await rpc('openProject', {
        configFileName: path.join(dir, 'tsconfig.json'),
        projectHandle: 'p2',
        compilerOptions: {},
        options: { mode: 'bogus', audience: 'invalid' },
      });
      expect(badOpen.result.optionDiagnostics).toHaveLength(2);
      expect(badOpen.result.optionDiagnostics[0].path).toEqual(['mode']);

      const closeRes = await rpc('closeProject', { projectHandle: 'p1' });
      expect(closeRes.result).toBeNull();
    } finally {
      child.kill();
    }
  });
});

describe('mode: types-only vs full, DX guards, and options', () => {
  it('mode=types-only types ENV and skips supplemental lowering', () => {
    const dir = makeProject({
      '.env.schema': exampleSchema().replace('# @type=port @required\nPORT=3000', '# @type=port @required\nPORT=not-a-port'),
      'src/type-assertions.ts': typeAssertions(),
    }, {
      contentMappers: [
        {
          package: '@varlock/ts-content-mapper',
          include: ['**/.env.schema', '**/*.env.schema'],
          options: { exposeEnv: 'global', mode: 'types-only' },
        },
      ],
    });
    const dump = path.join(dir, 'dump');
    const r = runTsc(dir, { VARLOCK_MAPPER_DUMP: dump });
    // In types-only mode, type-assertions pass even though PORT has invalid static value (lower.ts skipped)
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
    const dumped = fs.readdirSync(dump);
    expect(dumped.some((f) => f.endsWith('.canonical.ts'))).toBe(true);
    expect(dumped.some((f) => f.endsWith('.supplemental.ts'))).toBe(false);
    const canonicalText = fs.readFileSync(path.join(dump, dumped[0]), 'utf8');
    expect(canonicalText).not.toContain('namespace NodeJS');
    expect(canonicalText).not.toContain('ImportMetaEnv');
  });

  it('warns cleanly when a leftover generated env.d.ts shadows the module augmentation without masking app errors', () => {
    const dir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\n# @type=port @required\nPORT=3000\n',
      'env.d.ts': [
        '// 🛑 AUTOGENERATED FILE - DO NOT EDIT 🛑',
        "declare module 'varlock/env' {",
        '  export interface TypedEnvSchema { PORT: number; }',
        '}',
        '',
      ].join('\n'),
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const p: string = ENV.PORT;\n",
    });
    const logFile = path.join(dir, 'mapper.log');
    const r = runTsc(dir, { VARLOCK_MAPPER_LOG: logFile });
    // App error in src/index.ts is NOT masked
    expect(r.status).toBe(2);
    expect(r.output).toContain("src/index.ts(2,14): error TS2322: Type 'number' is not assignable to type 'string'.");
    const log = fs.readFileSync(logFile, 'utf8');
    expect(log).toContain("[varlock-mapper] warning: leftover generated env.d.ts declares module 'varlock/env'");

    // Control: unrelated custom.d.ts does not trigger the warning
    const cleanDir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\n# @type=port @required\nPORT=3000\n',
      'custom.d.ts': 'declare global { interface Window { __MY_APP__: boolean; } }\nexport {};\n',
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const p: number = ENV.PORT;\n",
    });
    const cleanLog = path.join(cleanDir, 'mapper.log');
    const r2 = runTsc(cleanDir, { VARLOCK_MAPPER_LOG: cleanLog });
    expect(r2.status).toBe(0);
    expect(fs.readFileSync(cleanLog, 'utf8')).not.toContain('warning:');
  });

  it('supports envModule option (#1329) in both full and types-only modes', () => {
    for (const mode of ['full', 'types-only'] as const) {
      const dir = makeProject({
        '.env.schema': '# @defaultSensitive=false\n# ---\n# @type=port @required\nPORT=3000\n',
        'src/acme-env.d.ts': [
          "declare module '@acme/env' {",
          '  export interface TypedEnvSchema {}',
          '  export interface PublicTypedEnvSchema {}',
          '  export const ENV: TypedEnvSchema;',
          '}',
          '',
        ].join('\n'),
        'src/index.ts': [
          "import { ENV } from '@acme/env';",
          'export const port: number = ENV.PORT;',
          'export const bad: string = ENV.PORT;',
          '',
        ].join('\n'),
      }, {
        contentMappers: [
          {
            package: '@varlock/ts-content-mapper',
            include: ['**/.env.schema', '**/*.env.schema'],
            options: { exposeEnv: 'global', envModule: '@acme/env', mode },
          },
        ],
      });
      const r = runTsc(dir);
      expect(r.status).toBe(2);
      expect(r.output).toContain("src/index.ts(3,14): error TS2322: Type 'number' is not assignable to type 'string'.");
      expect(r.output).not.toContain("Property 'PORT' does not exist");
    }
  });

  it('supports audience: public (#1254) exposing only non-sensitive keys while keeping internal schema $refs valid', () => {
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        '# @type=port @required',
        'PORT=3000',
        '# @sensitive @required',
        'API_SECRET=sk_secret_123',
        'DERIVED_REF=$API_SECRET',
        '',
      ].join('\n'),
      'src/index.ts': [
        "import { ENV } from 'varlock/env';",
        'export const port: number = ENV.PORT;',
        'export const secret = ENV.API_SECRET;',
        '',
      ].join('\n'),
    }, {
      contentMappers: [
        {
          package: '@varlock/ts-content-mapper',
          include: ['**/.env.schema', '**/*.env.schema'],
          options: { exposeEnv: 'global', audience: 'public' },
        },
      ],
    });
    const r = runTsc(dir);
    expect(r.status).toBe(2);
    expect(r.output).toContain("src/index.ts(3,27): error TS2339: Property 'API_SECRET' does not exist on type 'TypedEnvSchema'.");
    expect(r.output).not.toContain('.env.schema');
  });

  it('supports #1300 timeZone/simpleObject and #1309 whitespace after equals', () => {
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        '# @type=port @required',
        'PORT = 3000',
        '# @type=timeZone @required',
        'APP_TZ = America/New_York',
        '# @type=simpleObject @required',
        'META = {"a": 1}',
        '',
      ].join('\n'),
      'src/index.ts': [
        "import { ENV } from 'varlock/env';",
        'export const p: number = ENV.PORT;',
        'export const tz: string = ENV.APP_TZ;',
        'export const meta: Record<string, any> = ENV.META;',
        '',
      ].join('\n'),
    });
    const r = runTsc(dir);
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('companion value-file mapping spike (.env.local / .env.production)', () => {
  it('checks overrides against .env.schema and supports cross-file F2 rename via TS 7.1 LSP', async () => {
    const dir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\n# @type=port @required\nPORT=3000\n',
      '.env.local': 'PORT=not-a-port\nUNKNOWN_VAR=oops\n',
      '.env.production': 'PORT=8080\n',
      'other.local': 'NOT_CLAIMED=1\n',
      '.env.preview': 'UNLISTED_EXT=1\n',
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const p: number = ENV.PORT;\n",
    }, {
      contentMappers: [
        {
          package: '@varlock/ts-content-mapper',
          extensions: ['.schema', '.local', '.production'],
          include: ['**/.env.schema', '**/.env.*'],
          options: { exposeEnv: 'global' },
        },
      ],
      include: ['src', '**/.env.schema', '**/.env.*', '**/*.local'],
    });

    const r = runTsc(dir);
    expect(r.status).toBe(2);
    expect(r.output).toMatch(/^\.env\.local\(1,6\): error TS2345: .*varlock: PORT:/m);
    expect(r.output).toContain(".env.local(2,1): error TS2339: Property 'UNKNOWN_VAR' does not exist on type 'CoercedEnvSchema'.");
    expect(r.output).not.toContain('other.local');
    expect(r.output).not.toContain('.env.preview');

    // Cross-file F2 rename via real TS 7.1 LSP (`tsc --lsp --stdio`)
    fs.writeFileSync(path.join(dir, '.env.local'), 'PORT=4000\n');
    const { rootUri, rename } = await runLspChecks(dir, 'src/index.ts', 'PORT', 'SERVER_PORT');
    const changedUris = Object.keys(rename?.result?.changes ?? {});
    expect(changedUris).toEqual(expect.arrayContaining([
      `${rootUri}/src/index.ts`,
      `${rootUri}/.env.schema`,
      `${rootUri}/.env.local`,
      `${rootUri}/.env.production`,
    ]));
  });
});

describe('types-only LSP navigation and F2 rename', () => {
  it('supports hover, go-to-definition, and F2 rename from TS into .env.schema in types-only mode', async () => {
    const dir = makeProject({
      '.env.schema': '# @defaultSensitive=false\n# ---\n# Server listen port\n# @type=port @required\nPORT=3000\n',
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const p: number = ENV.PORT;\n",
    }, {
      contentMappers: [
        {
          package: '@varlock/ts-content-mapper',
          include: ['**/.env.schema', '**/*.env.schema'],
          options: { exposeEnv: 'global', mode: 'types-only' },
        },
      ],
    });
    const {
      rootUri, hover, definition, rename,
    } = await runLspChecks(dir, 'src/index.ts', 'PORT', 'APP_PORT');
    expect(hover?.result?.contents?.value).toContain('PORT: number');
    expect(definition?.result?.[0]?.uri).toBe(`${rootUri}/.env.schema`);
    expect(definition?.result?.[0]?.range?.start?.line).toBe(4);
    expect(Object.keys(rename?.result?.changes ?? {})).toEqual(expect.arrayContaining([
      `${rootUri}/src/index.ts`,
      `${rootUri}/.env.schema`,
    ]));
  });
});

describe('tolerant repair edge cases', () => {
  it('does not treat contractions in decorator comments or unquoted values as unterminated strings', () => {
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        "# @optional — vite's `define` handles this at build time",
        "MSG=don't break",
        '',
      ].join('\n'),
      'src/index.ts': "import { ENV } from 'varlock/env';\nexport const msg: string | undefined = ENV.MSG;\n",
    });

    const r = runTsc(dir);
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
  });

  it('picks up newer varlock registry additions (jsonKey, email allowedDomains, string trim) automatically', () => {
    const dir = makeProject({
      '.env.schema': [
        '# @defaultSensitive=false',
        '# ---',
        'RAW_JSON={"host":"db.internal"}',
        'DB_HOST=jsonKey($RAW_JSON, "host")',
        '# @type=email(allowedDomains=["example.com"])',
        'SUPPORT_EMAIL=help@example.com',
        '# @type=string(trim=false)',
        'PADDED=" keep "',
        '',
      ].join('\n'),
      'src/index.ts': [
        "import { ENV } from 'varlock/env';",
        'export const host: string = ENV.DB_HOST;',
        'export const email: string = ENV.SUPPORT_EMAIL;',
        'export const padded: string = ENV.PADDED;',
        '',
      ].join('\n'),
    });

    const r = runTsc(dir);
    expect(r.output).toBe('');
    expect(r.status).toBe(0);
  });

  it('works under tsc -b --runExternalCode with TypeScript project references', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'varlock-ts-mapper-refs-'));
    tmpDirs.push(dir);
    fs.symlinkSync(path.join(EXAMPLE_DIR, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    fs.mkdirSync(path.join(dir, 'packages/shared/src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'packages/app/src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
      files: [],
      references: [{ path: './packages/shared' }, { path: './packages/app' }],
    }));
    fs.writeFileSync(path.join(dir, 'packages/shared/tsconfig.json'), JSON.stringify({
      compilerOptions: {
        composite: true,
        declaration: true,
        outDir: 'dist',
        rootDir: 'src',
        target: 'es2023',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        skipLibCheck: true,
      },
      include: ['src'],
    }));
    fs.writeFileSync(path.join(dir, 'packages/shared/src/index.ts'), 'export const formatPort = (p: number) => String(p);\n');
    fs.writeFileSync(path.join(dir, 'packages/app/tsconfig.json'), JSON.stringify({
      compilerOptions: {
        composite: true,
        declaration: true,
        outDir: 'dist',
        target: 'es2023',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        skipLibCheck: true,
      },
      contentMappers: [
        {
          package: '@varlock/ts-content-mapper',
          include: ['**/.env.schema', '**/*.env.schema'],
          options: { exposeEnv: 'global' },
        },
      ],
      include: ['src', '**/.env.schema', '**/*.env.schema'],
      references: [{ path: '../shared' }],
    }));
    fs.writeFileSync(path.join(dir, 'packages/app/.env.schema'), '# @defaultSensitive=false\n# ---\n# @type=port @required\nPORT=3000\n');
    fs.writeFileSync(
      path.join(dir, 'packages/app/src/index.ts'),
      "import { ENV } from 'varlock/env';\nimport { formatPort } from '../../shared/src/index.js';\nexport const addr: string = formatPort(ENV.PORT);\n",
    );

    const ok = spawnSync(TSC, ['-b', dir, '--runExternalCode', '--pretty', 'false'], { cwd: dir, encoding: 'utf8' });
    expect(`${ok.stdout}${ok.stderr}`.trim()).toBe('');
    expect(ok.status).toBe(0);

    // Control: changing PORT to boolean fails the referenced composite build
    fs.writeFileSync(path.join(dir, 'packages/app/.env.schema'), '# @defaultSensitive=false\n# ---\n# @type=boolean @required\nPORT=true\n');
    const bad = spawnSync(TSC, ['-b', dir, '--runExternalCode', '--pretty', 'false'], { cwd: dir, encoding: 'utf8' });
    expect(bad.status).not.toBe(0);
    expect(`${bad.stdout}${bad.stderr}`).toContain("Argument of type 'boolean' is not assignable to parameter of type 'number'");
  });
});
