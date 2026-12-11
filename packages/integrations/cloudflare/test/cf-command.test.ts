import {
  describe, expect, test, beforeEach, afterEach,
} from 'vitest';
import {
  mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildSecretsFileContent, commandArgs, deleteSecretsCommand, isUploadCommand, parseSecretsList,
  readBuildOutputWorkerEnv, resolveSecretsTarget, secretVarConflicts, staleSecrets,
} from '../src/cf-command';
import { CF_SECRET_MAX_BYTES } from '../src/cli-env';

describe('isUploadCommand', () => {
  test.each([
    [['deploy'], true],
    [['deploy', '--dry-run'], true],
    [['--mode', 'production', 'deploy'], true],
    [['-m', 'staging', 'deploy', '--prebuilt'], true],
    [['workers', 'versions', 'create'], true],
    [['previews', 'deploy', '--preview-name', 'pr-1'], true],
    [['dev'], false],
    [['build'], false],
    [['workers', 'versions', 'list'], false],
    [['previews', 'list'], false],
    [['workers', 'secrets', 'put', 'deploy'], false],
  ])('%j -> %s', (args, expected) => {
    expect(isUploadCommand(args)).toBe(expected);
  });

  test('ignores args after --', () => {
    expect(commandArgs(['build', '--', 'deploy'])).toEqual(['build']);
  });
});

function loaded(config: Record<string, { value: unknown, isSensitive: boolean }>) {
  const graph = { sources: [], config };
  return { json: JSON.stringify(graph), graph };
}

describe('buildSecretsFileContent', () => {
  const env = loaded({
    PUBLIC: { value: 'p', isSensitive: false },
    CHANGED: { value: 'new', isSensitive: false },
    NUM: { value: 42, isSensitive: false },
    SECRET: { value: 's', isSensitive: true },
    UNSET: { value: undefined, isSensitive: true },
  });

  test('uploads only sensitive values, leaving plain vars to the build', () => {
    const result = buildSecretsFileContent(env, { blob: env.json }, {
      PUBLIC: { type: 'text', value: 'p' },
      CHANGED: { type: 'text', value: 'new' },
      NUM: { type: 'text', value: '42' },
      SECRET: { type: 'secret' },
    });
    expect(JSON.parse(result.content)).toEqual({ SECRET: 's', __VARLOCK_ENV: env.json });
    expect(result.varsInBuild.sort()).toEqual(['CHANGED', 'NUM', 'PUBLIC']);
    expect(result.mismatches).toEqual([]);
    expect(result.notInBuild).toEqual([]);
  });

  test('reports a stale build value instead of uploading it as a secret', () => {
    const result = buildSecretsFileContent(env, { blob: env.json }, {
      PUBLIC: { type: 'text', value: 'p' },
      CHANGED: { type: 'text', value: 'old' },
      NUM: { type: 'text', value: '42' },
    });
    expect(JSON.parse(result.content)).toEqual({ SECRET: 's', __VARLOCK_ENV: env.json });
    expect(result.mismatches).toEqual([{ key: 'CHANGED', reason: 'stale' }]);
  });

  test('reports a non-sensitive item the config declares as a secret', () => {
    const result = buildSecretsFileContent(env, { blob: env.json }, {
      PUBLIC: { type: 'secret' },
      CHANGED: { type: 'text', value: 'new' },
      NUM: { type: 'text', value: '42' },
    });
    expect(JSON.parse(result.content)).not.toHaveProperty('PUBLIC');
    expect(result.mismatches).toEqual([{ key: 'PUBLIC', reason: 'declared-secret' }]);
  });

  test('lists non-sensitive items the build does not mention, without uploading them', () => {
    const result = buildSecretsFileContent(env, { blob: env.json }, { PUBLIC: { type: 'text', value: 'p' } });
    expect(JSON.parse(result.content)).toEqual({ SECRET: 's', __VARLOCK_ENV: env.json });
    expect(result.notInBuild.sort()).toEqual(['CHANGED', 'NUM']);
  });

  test('never uploads non-sensitive values when the build output is unknown', () => {
    const result = buildSecretsFileContent(env, { blob: env.json }, undefined);
    expect(JSON.parse(result.content)).toEqual({ SECRET: 's', __VARLOCK_ENV: env.json });
    expect(result.notInBuild).toEqual([]);
    expect(result.mismatches).toEqual([]);
  });

  test('includes the encryption key', () => {
    const secrets = JSON.parse(buildSecretsFileContent(env, { blob: 'varlock:v1:x', encryptionKey: 'k' }, undefined).content);
    expect(secrets._VARLOCK_ENV_KEY).toBe('k');
    expect(secrets.__VARLOCK_ENV).toBe('varlock:v1:x');
  });

  test('splits a large blob into chunks with a pointer in __VARLOCK_ENV', () => {
    const blob = 'x'.repeat(CF_SECRET_MAX_BYTES * 2 + 10);
    const secrets = JSON.parse(buildSecretsFileContent(env, { blob }, undefined).content);
    expect(secrets.__VARLOCK_ENV).toBe('varlock:chunked:3');
    expect(secrets.__VARLOCK_ENV_0 + secrets.__VARLOCK_ENV_1 + secrets.__VARLOCK_ENV_2).toBe(blob);
    expect(secrets.__VARLOCK_ENV_CHUNKS).toBeUndefined();
  });
});

describe('readBuildOutputWorkerEnv', () => {
  let dir: string;
  const writeWorker = (workerDir: string, config: object) => {
    const p = path.join(dir, '.cloudflare/output/v1/workers', workerDir);
    mkdirSync(p, { recursive: true });
    writeFileSync(path.join(p, 'worker.config.json'), JSON.stringify(config));
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'varlock-cf-test-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('returns undefined without build output', () => {
    expect(readBuildOutputWorkerEnv(dir)).toBeUndefined();
  });

  test('reads the default worker, or a named one', () => {
    writeWorker('default', { name: 'main', env: { A: { type: 'text', value: '1' } } });
    writeWorker('aux_dir', { name: 'aux', env: { B: { type: 'text', value: '2' } } });
    expect(readBuildOutputWorkerEnv(dir)).toEqual({ A: { type: 'text', value: '1' } });
    expect(readBuildOutputWorkerEnv(dir, 'aux')).toEqual({ B: { type: 'text', value: '2' } });
    expect(readBuildOutputWorkerEnv(dir, 'missing')).toBeUndefined();
  });
});

describe('staleSecrets', () => {
  test('lists secrets that were not uploaded and that the build does not declare', () => {
    const stale = staleSecrets(
      ['SECRET', '__VARLOCK_ENV', '__VARLOCK_ENV_0', 'REMOVED_FROM_SCHEMA', 'MANAGED_ELSEWHERE', 'NOW_A_VAR'],
      ['SECRET', '__VARLOCK_ENV'],
      { MANAGED_ELSEWHERE: { type: 'secret' }, NOW_A_VAR: { type: 'text', value: 'p' } },
    );
    expect(stale).toEqual(['__VARLOCK_ENV_0', 'REMOVED_FROM_SCHEMA']);
  });
});

describe('secretVarConflicts', () => {
  test('finds non-sensitive items that exist as remote secrets', () => {
    const env = loaded({
      WAS_SECRET: { value: 'now-public', isSensitive: false },
      SECRET: { value: 's', isSensitive: true },
      UNSET: { value: undefined, isSensitive: false },
    });
    expect(secretVarConflicts(['WAS_SECRET', 'SECRET', 'UNSET', 'NOT_IN_SCHEMA'], env)).toEqual(['WAS_SECRET']);
  });
});

describe('resolveSecretsTarget', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'varlock-cf-target-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('prefers the CI name override, then --worker, then the Build Output', () => {
    const workerDir = path.join(dir, '.cloudflare/output/v1/workers/default');
    mkdirSync(workerDir, { recursive: true });
    writeFileSync(path.join(workerDir, 'worker.config.json'), JSON.stringify({ name: 'built' }));
    expect(resolveSecretsTarget(['deploy'], dir, {})?.name).toBe('built');
    expect(resolveSecretsTarget(['deploy', '--worker', 'flag'], dir, {})?.name).toBe('flag');
    expect(resolveSecretsTarget(['deploy', '--worker', 'flag'], dir, { CLOUDFLARE_CI_OVERRIDE_WORKER_NAME: 'ci' })?.name).toBe('ci');
  });

  test('passes on the profile and mode', () => {
    expect(resolveSecretsTarget(['-m', 'staging', 'deploy', '--worker', 'w', '--profile', 'work'], dir, {})?.cfArgs)
      .toEqual(['--worker', 'w', '--profile', 'work', '--mode', 'staging']);
  });

  test('gives up without a name, or for a dispatch namespace', () => {
    expect(resolveSecretsTarget(['deploy'], dir, {})).toBeUndefined();
    expect(resolveSecretsTarget(['deploy', '--worker', 'w', '--dispatch-namespace', 'ns'], dir, {})).toBeUndefined();
  });
});

describe('deleteSecretsCommand', () => {
  test('uses delete for one secret, and one bulk edit for several', () => {
    expect(deleteSecretsCommand(['OLD'], ['--worker', 'w'])).toBe('cf workers secrets delete OLD --worker w');
    expect(deleteSecretsCommand(['A', 'B'], ['--worker', 'w']))
      .toBe('cf workers secrets bulk-edit --worker w --secrets \'{"A":null,"B":null}\'');
  });
});

describe('parseSecretsList', () => {
  test('reads names from the JSON output, ignoring other lines', () => {
    expect(parseSecretsList('some log\n[{"name":"A","type":"secret_text"},{"name":"B"}]\n')).toEqual(['A', 'B']);
  });
  test('returns undefined for unparseable output', () => {
    expect(parseSecretsList('Error: not found')).toBeUndefined();
  });
});
