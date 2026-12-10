import { describe, test, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { varlockRun, runVarlock, VARLOCK_CLI } from '../helpers/run-varlock.js';

// End-to-end tests for `varlock/auto-load` reusing an already-injected __VARLOCK_ENV blob
// instead of spawning the CLI to re-resolve:
//  - automatic reuse when running under `varlock run` in the same directory
//  - fallback to CLI resolution on override drift (and the drifted value being honored)
//  - explicit trust via _VARLOCK_USE_INJECTED_ENV=1 in a dir with no .env files (sandbox)
// The DEBUG=varlock:auto-load output tells us which path was taken.

const SCENARIO = 'smoke-test-injected-env';
const SCENARIO_DIR = join(import.meta.dirname, '..', SCENARIO);

const REUSED_MSG = 'reusing pre-resolved env from env-blob';
const RESOLVED_MSG = 'resolving env via CLI';

function runNodeApp(opts: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    DEBUG: 'varlock:auto-load',
    ...opts.env,
  };
  // an inherited value (e.g. if the test runner itself runs under varlock) must not
  // accidentally satisfy or flip the scenario under test
  for (const key of ['__VARLOCK_ENV', '_VARLOCK_ENV_KEY', '_VARLOCK_USE_INJECTED_ENV', 'OVERRIDE_ME', 'COERCED_FLAG']) {
    if (!(opts.env && key in opts.env)) delete env[key];
  }
  const result = spawnSync(process.execPath, ['app.mjs'], {
    cwd: opts.cwd ?? SCENARIO_DIR,
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf-8',
  });
  return {
    exitCode: result.status ?? 1,
    output: (result.stdout ?? '') + (result.stderr ?? ''),
  };
}

describe('auto-load reuse of injected env blob', () => {
  test('under varlock run, the blob is reused and no re-resolution happens', () => {
    const result = varlockRun(['node', 'app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(REUSED_MSG);
    expect(result.output).not.toContain(RESOLVED_MSG);
    expect(result.output).toContain('PUBLIC_VAR=public-value');
    expect(result.output).toContain('SECRET_OK=true');
    expect(result.output).toContain('OVERRIDE_ME=default-value');
  });

  test('under varlock run --inject blob (no individual vars), the blob is still reused and hydrates process.env', () => {
    const result = runVarlock(['run', '--inject', 'blob', '--', 'node', 'app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(REUSED_MSG);
    expect(result.output).toContain('SECRET_OK=true');
  });

  test('a COERCED ambient override does not block reuse under --inject blob', () => {
    // COERCED_FLAG=YES coerces to boolean true (injected form "true"); in blob-only mode
    // no individual vars are injected, so the raw "YES" survives in the child env. The
    // blob's recorded raw override string must be recognized as an echo, not drift.
    const result = runVarlock(['run', '--inject', 'blob', '--', 'node', 'app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load', COERCED_FLAG: 'YES' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(REUSED_MSG);
    expect(result.output).toContain('COERCED_FLAG=true');
  });

  test('an ambient override at the parent invocation still reuses (value already in the blob)', () => {
    const result = varlockRun(['node', 'app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load', OVERRIDE_ME: 'parent-override' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(REUSED_MSG);
    expect(result.output).toContain('OVERRIDE_ME=parent-override');
  });

  test.skipIf(process.platform === 'win32')('override drift between run and app falls back to re-resolution and honors the new value', () => {
    const result = varlockRun(['sh', '-c', 'OVERRIDE_ME=changed-later node app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load', OVERRIDE_ME: 'parent-override' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(RESOLVED_MSG);
    expect(result.output).not.toContain(REUSED_MSG);
    expect(result.output).toContain('OVERRIDE_ME=changed-later');
  });

  test.skipIf(process.platform === 'win32')('an override INTRODUCED between run and app (not overridden at the parent) is honored', () => {
    // OVERRIDE_ME resolves from the .env file at the parent (no ambient override), so the
    // blob does not record it as an override; setting it mid-chain must still win
    const result = varlockRun(['sh', '-c', 'OVERRIDE_ME=introduced-later node app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(RESOLVED_MSG);
    expect(result.output).not.toContain(REUSED_MSG);
    expect(result.output).toContain('OVERRIDE_ME=introduced-later');
  });

  test('without a wrapping varlock run, auto-load resolves via the CLI as before', () => {
    const result = runNodeApp();
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(RESOLVED_MSG);
    expect(result.output).toContain('PUBLIC_VAR=public-value');
    expect(result.output).toContain('SECRET_OK=true');
  });

  test('_VARLOCK_USE_INJECTED_ENV=0 forces re-resolution even under varlock run', () => {
    const result = varlockRun(['node', 'app.mjs'], {
      cwd: SCENARIO,
      env: { DEBUG: 'varlock:auto-load', _VARLOCK_USE_INJECTED_ENV: '0' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(RESOLVED_MSG);
    expect(result.output).not.toContain(REUSED_MSG);
  });

  describe('varlock run consuming a blob (non-Node workloads)', () => {
    test.skipIf(process.platform === 'win32')('a nested varlock run reuses the outer blob instead of re-resolving', () => {
      const result = runVarlock(
        ['run', '--', 'node', VARLOCK_CLI, 'run', '--', 'sh', '-c', 'echo INNER_PUBLIC_VAR=$PUBLIC_VAR'],
        { cwd: SCENARIO, env: { DEBUG: 'varlock:run' } },
      );
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(REUSED_MSG);
      expect(result.output).toContain('INNER_PUBLIC_VAR=public-value');
    });

    test.skipIf(process.platform === 'win32')('sandbox: varlock run hydrates any workload from the blob with no env files', () => {
      // capture with a coerced ambient override, so the sandbox side must serialize the
      // coerced boolean back into the child env
      const captured = runVarlock(['load', '--format', 'json-full', '--compact'], {
        cwd: SCENARIO,
        env: { COERCED_FLAG: 'YES' },
      });
      expect(captured.exitCode).toBe(0);
      const result = runVarlock(
        ['run', '--', 'sh', '-c', 'echo PUBLIC_VAR=$PUBLIC_VAR COERCED_FLAG=$COERCED_FLAG'],
        {
          cwd: `${SCENARIO}/sandbox`,
          env: {
            __VARLOCK_ENV: captured.stdout.trim(),
            _VARLOCK_USE_INJECTED_ENV: '1',
            DEBUG: 'varlock:run',
          },
        },
      );
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(REUSED_MSG);
      expect(result.output).toContain('PUBLIC_VAR=public-value');
      expect(result.output).toContain('COERCED_FLAG=true');
    });

    test('_VARLOCK_FILTER disables reuse so the filter is honored', () => {
      // the outer run filters the blob and child env to the selected keys; the child
      // auto-load must NOT reuse blindly but re-resolve, honoring the inherited filter
      const result = varlockRun(['node', 'app.mjs'], {
        cwd: SCENARIO,
        env: { DEBUG: 'varlock:auto-load', _VARLOCK_FILTER: 'PUBLIC_VAR,OVERRIDE_ME,COERCED_FLAG' },
      });
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(RESOLVED_MSG);
      expect(result.output).not.toContain(REUSED_MSG);
      expect(result.output).toContain('PUBLIC_VAR=public-value');
      expect(result.output).toContain('SECRET_OK=false'); // filtered out
    });

    test.skipIf(process.platform === 'win32')('@internal items in a blob are stripped on reuse and not forwarded', () => {
      // an inspection blob (load --include-internal) can carry internal items; a reused
      // run must not inject them, and the forwarded blob must be sanitized
      const blob = JSON.stringify({
        basePath: '/nonexistent',
        sources: [],
        settings: {},
        overrideKeys: [],
        config: {
          NORMAL_VAR: { value: 'normal-val', isSensitive: false },
          SECRET_ZERO: { value: 'internal-val', isSensitive: false, isInternal: true },
        },
      });
      const result = runVarlock(
        ['run', '--', 'sh', '-c', 'echo "NORMAL=$NORMAL_VAR BLOB=$__VARLOCK_ENV"; if [ -z "$SECRET_ZERO" ]; then echo INTERNAL_UNSET; fi'],
        {
          cwd: `${SCENARIO}/sandbox`,
          // the ambient value must be stripped from the child env too, not just the blob
          env: { __VARLOCK_ENV: blob, _VARLOCK_USE_INJECTED_ENV: '1', SECRET_ZERO: 'ambient-secret' },
        },
      );
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain('NORMAL=normal-val');
      expect(result.output).toContain('INTERNAL_UNSET');
      expect(result.output).not.toContain('internal-val');
      expect(result.output).not.toContain('ambient-secret');
      expect(result.output).not.toContain('SECRET_ZERO');
    });

    test('@internal items in a reused blob are scrubbed from process.env by auto-load too', () => {
      // pass the internal key BOTH in the blob and as an ambient env value; after
      // auto-load initializes, neither form may remain readable via process.env
      const blob = JSON.stringify({
        basePath: '/nonexistent',
        sources: [],
        settings: {},
        overrideKeys: [],
        config: {
          NORMAL_VAR: { value: 'normal-val', isSensitive: false },
          SECRET_ZERO: { value: 'internal-val', isSensitive: false, isInternal: true },
        },
      });
      const script = 'import "varlock/auto-load";'
        + 'console.log("NORMAL=" + process.env.NORMAL_VAR);'
        + 'console.log("SZ=" + ("SECRET_ZERO" in process.env ? process.env.SECRET_ZERO : "ABSENT"));';
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: join(SCENARIO_DIR, 'sandbox'),
        env: {
          ...process.env,
          __VARLOCK_ENV: blob,
          _VARLOCK_USE_INJECTED_ENV: '1',
          SECRET_ZERO: 'ambient-secret',
        },
        encoding: 'utf-8',
      });
      const output = (result.stdout ?? '') + (result.stderr ?? '');
      expect(result.status).toBe(0);
      expect(output).toContain('NORMAL=normal-val');
      expect(output).toContain('SZ=ABSENT');
      expect(output).not.toContain('ambient-secret');
    });

    test('forced mode with no blob is a clear error', () => {
      const result = runVarlock(['run', '--', 'node', '--version'], {
        cwd: `${SCENARIO}/sandbox`,
        env: { _VARLOCK_USE_INJECTED_ENV: '1' },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('no __VARLOCK_ENV blob');
    });

    test('forced mode rejects flags that would change what a resolution produces', () => {
      const captured = runVarlock(['load', '--format', 'json-full', '--compact'], { cwd: SCENARIO });
      const result = runVarlock(['run', '--filter', 'PUBLIC_VAR', '--', 'node', '--version'], {
        cwd: `${SCENARIO}/sandbox`,
        env: {
          __VARLOCK_ENV: captured.stdout.trim(),
          _VARLOCK_USE_INJECTED_ENV: '1',
        },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('cannot be combined with --filter');
    });
  });

  describe('sandbox mode (blob only, no env files)', () => {
    // capture a blob the way a host machine would before handing it into a sandbox
    function captureBlob() {
      const result = runVarlock(['load', '--format', 'json-full', '--compact'], { cwd: SCENARIO });
      expect(result.exitCode).toBe(0);
      return result.stdout.trim();
    }

    test('_VARLOCK_USE_INJECTED_ENV=1 hydrates everything from the blob with no env files present', () => {
      const blob = captureBlob();
      const result = runNodeApp({
        cwd: join(SCENARIO_DIR, 'sandbox'),
        env: {
          __VARLOCK_ENV: blob,
          _VARLOCK_USE_INJECTED_ENV: '1',
        },
      });
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(REUSED_MSG);
      expect(result.output).toContain('PUBLIC_VAR=public-value');
      expect(result.output).toContain('SECRET_OK=true');
      expect(result.output).toContain('OVERRIDE_ME=default-value');
    });

    test('a --filter scoped blob exposes only the selected items (the documented sandbox recipe)', () => {
      const captured = runVarlock(
        ['load', '--format', 'json-full', '--compact', '--filter', 'PUBLIC_VAR,OVERRIDE_ME'],
        { cwd: SCENARIO },
      );
      expect(captured.exitCode).toBe(0);
      const result = runNodeApp({
        cwd: join(SCENARIO_DIR, 'sandbox'),
        env: {
          __VARLOCK_ENV: captured.stdout.trim(),
          _VARLOCK_USE_INJECTED_ENV: '1',
        },
      });
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain(REUSED_MSG);
      expect(result.output).toContain('PUBLIC_VAR=public-value');
      expect(result.output).toContain('OVERRIDE_ME=default-value');
      // SECRET_TOKEN was filtered out of the blob, so it must not be hydrated
      expect(result.output).toContain('SECRET_OK=false');
    });

    test('without the explicit flag, a foreign-directory blob is not silently reused', () => {
      const blob = captureBlob();
      const result = runNodeApp({
        cwd: join(SCENARIO_DIR, 'sandbox'),
        env: { __VARLOCK_ENV: blob },
      });
      // auto-load falls back to CLI resolution; with no env files here that yields an
      // empty env - the point is the foreign blob's values were NOT hydrated
      expect(result.output).toContain(RESOLVED_MSG);
      expect(result.output).not.toContain(REUSED_MSG);
      expect(result.output).toContain('PUBLIC_VAR=undefined');
      expect(result.output).toContain('SECRET_OK=false');
    });

    test('_VARLOCK_USE_INJECTED_ENV=1 with no blob at all is a hard error', () => {
      const result = runNodeApp({
        cwd: join(SCENARIO_DIR, 'sandbox'),
        env: { _VARLOCK_USE_INJECTED_ENV: '1' },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('no __VARLOCK_ENV blob');
    });
  });

  describe('@internal and builtin CI input drift under varlock run', () => {
    function buildCleanEnv(extraEnv: Record<string, string>) {
      const env: Record<string, string | undefined> = {
        ...process.env,
        DEBUG: 'varlock:auto-load',
        ...extraEnv,
      };
      for (const key of [
        '__VARLOCK_ENV',
        '_VARLOCK_ENV_KEY',
        '_VARLOCK_USE_INJECTED_ENV',
        'TEST_PORT',
        'SERVICE_URL',
        'CI_MODE',
        'VARLOCK_IS_CI',
        'GITHUB_ACTIONS',
        'CONTINUOUS_INTEGRATION',
        'BUILD_ID',
        'BUILD_NUMBER',
        'RUN_ID',
      ]) {
        if (!(key in extraEnv)) delete env[key];
      }
      return env as NodeJS.ProcessEnv;
    }

    function withDriftFixture(
      schema: string,
      fn: (
        dir: string,
        runWrapped: (env: Record<string, string>, runArgs?: Array<string>) => { exitCode: number, output: string },
      ) => void,
    ) {
      const dir = fs.mkdtempSync(join(SCENARIO_DIR, '.tmp-drift-'));
      try {
        fs.writeFileSync(join(dir, '.env.schema'), schema);
        fs.writeFileSync(join(dir, 'check.mjs'), [
          'if (process.env.SET_PORT) process.env.TEST_PORT = process.env.SET_PORT;',
          'if (process.env.SET_CI) process.env.CI = process.env.SET_CI;',
          "await import('varlock/auto-load');",
          "console.log('SERVICE_URL=' + process.env.SERVICE_URL + ' CI_MODE=' + process.env.CI_MODE);",
        ].join('\n'));
        const runWrapped = (extraEnv: Record<string, string>, runArgs: Array<string> = []) => {
          const result = spawnSync(
            process.execPath,
            [VARLOCK_CLI, 'run', ...runArgs, '--', process.execPath, 'check.mjs'],
            { cwd: dir, env: buildCleanEnv(extraEnv), encoding: 'utf-8' },
          );
          return {
            exitCode: result.status ?? 1,
            output: (result.stdout ?? '') + (result.stderr ?? ''),
          };
        };
        fn(dir, runWrapped);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    const DRIFT_SCHEMA = `# @defaultSensitive=false
# ---
# @internal
TEST_PORT=7000
SERVICE_URL=http://localhost:\${TEST_PORT}
CI_MODE=$VARLOCK_IS_CI
`;

    test('reuses when child leaves @internal and CI inputs unchanged, without placing internal values in the blob', () => {
      withDriftFixture(DRIFT_SCHEMA, (dir, runWrapped) => {
        const res = runWrapped({ CI: 'false' });
        expect(res.exitCode).toBe(0);
        expect(res.output).toContain(REUSED_MSG);
        expect(res.output).toContain('SERVICE_URL=http://localhost:7000 CI_MODE=false');

        // Verify the parent blob never carries the @internal value
        const probe = spawnSync(
          process.execPath,
          [VARLOCK_CLI, 'run', '--', process.execPath, '-e', 'process.stdout.write(process.env.__VARLOCK_ENV || "")'],
          { cwd: dir, env: buildCleanEnv({ CI: 'false' }), encoding: 'utf-8' },
        );
        expect(probe.status).toBe(0);
        const blob = JSON.parse(probe.stdout);
        expect(blob.config).not.toHaveProperty('TEST_PORT');
        expect(blob.internalKeys).toEqual(['TEST_PORT']);
      });
    });

    test('child setting an @internal input triggers fallback and honors the new value (auto and forced)', () => {
      withDriftFixture(DRIFT_SCHEMA, (_dir, runWrapped) => {
        const autoRes = runWrapped({ CI: 'false', SET_PORT: '7001' });
        expect(autoRes.exitCode).toBe(0);
        expect(autoRes.output).toContain(RESOLVED_MSG);
        expect(autoRes.output).toContain('SERVICE_URL=http://localhost:7001 CI_MODE=false');

        const forcedRes = runWrapped({ CI: 'false', SET_PORT: '7001', _VARLOCK_USE_INJECTED_ENV: '0' });
        expect(forcedRes.exitCode).toBe(0);
        expect(forcedRes.output).toContain(RESOLVED_MSG);
        expect(forcedRes.output).toContain('SERVICE_URL=http://localhost:7001 CI_MODE=false');
      });
    });

    test('child changing CI triggers fallback and honors the new value in both directions (auto and forced)', () => {
      withDriftFixture(DRIFT_SCHEMA, (_dir, runWrapped) => {
        const trueToFalse = runWrapped({ CI: 'true', SET_CI: 'false' });
        expect(trueToFalse.exitCode).toBe(0);
        expect(trueToFalse.output).toContain(RESOLVED_MSG);
        expect(trueToFalse.output).toContain('SERVICE_URL=http://localhost:7000 CI_MODE=false');

        const falseToTrue = runWrapped({ CI: 'false', SET_CI: 'true' });
        expect(falseToTrue.exitCode).toBe(0);
        expect(falseToTrue.output).toContain(RESOLVED_MSG);
        expect(falseToTrue.output).toContain('SERVICE_URL=http://localhost:7000 CI_MODE=true');

        const falseToTrueForced = runWrapped({ CI: 'false', SET_CI: 'true', _VARLOCK_USE_INJECTED_ENV: '0' });
        expect(falseToTrueForced.exitCode).toBe(0);
        expect(falseToTrueForced.output).toContain(RESOLVED_MSG);
        expect(falseToTrueForced.output).toContain('SERVICE_URL=http://localhost:7000 CI_MODE=true');
      });
    });

    test('child changing @internal or CI under an encrypted blob re-resolves cleanly', () => {
      const encryptedSchema = `# @defaultSensitive=false
# @encryptInjectedEnv=true
# ---
# @internal
TEST_PORT=7000
SERVICE_URL=http://localhost:\${TEST_PORT}
CI_MODE=$VARLOCK_IS_CI
`;
      withDriftFixture(encryptedSchema, (dir, runWrapped) => {
        // 1. `--inject blob` emits an encrypted __VARLOCK_ENV (varlock:v1:...)
        const blobProbe = spawnSync(
          process.execPath,
          [
            VARLOCK_CLI,
            'run',
            '--inject',
            'blob',
            '--',
            process.execPath,
            '-e',
            'process.stdout.write(process.env.__VARLOCK_ENV || "")',
          ],
          { cwd: dir, env: buildCleanEnv({ CI: 'false' }), encoding: 'utf-8' },
        );
        expect(blobProbe.status).toBe(0);
        expect(blobProbe.stdout.startsWith('varlock:v1:')).toBe(true);

        const portRes = runWrapped({ CI: 'false', SET_PORT: '7001' }, ['--inject', 'blob']);
        expect(portRes.exitCode).toBe(0);
        expect(portRes.output).toContain(RESOLVED_MSG);
        expect(portRes.output).toContain('SERVICE_URL=http://localhost:7001 CI_MODE=false');

        const ciRes = runWrapped({ CI: 'false', SET_CI: 'true' }, ['--inject', 'blob']);
        expect(ciRes.exitCode).toBe(0);
        expect(ciRes.output).toContain(RESOLVED_MSG);
        expect(ciRes.output).toContain('SERVICE_URL=http://localhost:7000 CI_MODE=true');

        // 2. Parent `auto-load` leaves BOTH encrypted __VARLOCK_ENV and injected individual
        // vars in process.env, so child fallback must decrypt the blob to strip parent echoes.
        fs.writeFileSync(join(dir, 'parent.mjs'), [
          "import { spawnSync } from 'node:child_process';",
          "await import('varlock/auto-load');",
          "if (!process.env.__VARLOCK_ENV?.startsWith('varlock:v1:')) throw new Error('expected encrypted blob');",
          "if (process.env.SERVICE_URL !== 'http://localhost:7000') throw new Error('expected injected parent var');",
          "const child = spawnSync(process.execPath, ['check.mjs'], { env: process.env, encoding: 'utf-8' });",
          'process.stdout.write(child.stdout || "");',
          'process.stderr.write(child.stderr || "");',
          'process.exit(child.status ?? 1);',
        ].join('\n'));

        const nestedPort = spawnSync(process.execPath, ['parent.mjs'], {
          cwd: dir, env: buildCleanEnv({ CI: 'false', SET_PORT: '7001' }), encoding: 'utf-8',
        });
        const nestedPortOut = (nestedPort.stdout ?? '') + (nestedPort.stderr ?? '');
        expect(nestedPort.status).toBe(0);
        expect(nestedPortOut).toContain(RESOLVED_MSG);
        expect(nestedPortOut).not.toContain(REUSED_MSG);
        expect(nestedPort.stdout).toContain('SERVICE_URL=http://localhost:7001 CI_MODE=false');

        const nestedCi = spawnSync(process.execPath, ['parent.mjs'], {
          cwd: dir, env: buildCleanEnv({ CI: 'false', SET_CI: 'true' }), encoding: 'utf-8',
        });
        const nestedCiOut = (nestedCi.stdout ?? '') + (nestedCi.stderr ?? '');
        expect(nestedCi.status).toBe(0);
        expect(nestedCiOut).toContain(RESOLVED_MSG);
        expect(nestedCiOut).not.toContain(REUSED_MSG);
        expect(nestedCi.stdout).toContain('SERVICE_URL=http://localhost:7000 CI_MODE=true');
      });
    });
  });
});
