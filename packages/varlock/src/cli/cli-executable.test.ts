import {
  describe, test, expect, vi, beforeEach, afterEach,
} from 'vitest';

const { gracefulExitMock, loadCommandMock, runCommandMock } = vi.hoisted(() => ({
  gracefulExitMock: vi.fn(),
  loadCommandMock: vi.fn(),
  runCommandMock: vi.fn(),
}));

// run the real entry (and so the real gunshi options) in-process, with the side effects stubbed:
// no process exit, no telemetry, and the commands themselves replaced so nothing is loaded
vi.mock('exit-hook', () => ({ default: vi.fn(), gracefulExit: gracefulExitMock }));
vi.mock('./helpers/telemetry', () => ({
  trackCommand: vi.fn(async () => { /* no-op */ }),
  trackInstall: vi.fn(async () => { /* no-op */ }),
  runTelemetrySender: vi.fn(async () => { /* no-op */ }),
  TELEMETRY_SENDER_FLAG: '--test-telemetry-sender',
}));
vi.mock('./helpers/proxy-context-guard', () => ({
  enforceProxyContextGuards: vi.fn(async () => { /* no-op */ }),
}));
vi.mock('./commands/load.command', () => ({ commandFn: loadCommandMock }));
vi.mock('./commands/run.command', () => ({ commandFn: runCommandMock }));

describe('cli-executable flag parsing', () => {
  const savedArgv = process.argv;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'log').mockImplementation(() => { /* no-op */ });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => { /* no-op */ });
    gracefulExitMock.mockReset();
    loadCommandMock.mockReset();
    runCommandMock.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.argv = savedArgv;
  });

  /** runs `varlock <args>` and resolves with the exit code it ends with */
  async function runCli(args: Array<string>) {
    const exited = new Promise<number | undefined>((resolve) => {
      gracefulExitMock.mockImplementation((code?: number) => resolve(code));
    });
    process.argv = ['node', 'varlock', ...args];
    await import('./cli-executable');
    return exited;
  }

  test('a correctly spelled flag reaches the command', async () => {
    expect(await runCli(['load', '--format', 'json'])).toBeUndefined();
    expect(loadCommandMock).toHaveBeenCalledOnce();
    expect(loadCommandMock.mock.calls[0][0].values.format).toBe('json');
  });

  test.each([
    [['load', '--formt', 'json'], '--formt'],
    [['load', '--skip-cach'], '--skip-cach'],
    [['run', '--injct', 'blob', '--', 'node', 'app.js'], '--injct'],
  ])('varlock %j is rejected instead of running with the misspelled flag dropped', async (args, badFlag) => {
    expect(await runCli(args)).toBe(1);
    expect(loadCommandMock).not.toHaveBeenCalled();
    expect(runCommandMock).not.toHaveBeenCalled();
    const stderr = errorSpy.mock.calls.map((callArgs: Array<unknown>) => callArgs.map(String).join(' ')).join('\n');
    expect(stderr).toContain(badFlag);
  });
});
