import {
  afterEach, beforeEach, describe, expect, test, vi,
} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

vi.mock('../../../lib/local-encrypt', () => ({
  ensureKey: vi.fn(),
  encryptValue: vi.fn(async () => 'encrypted-payload'),
  getBackendType: vi.fn(() => ({ type: 'file' })),
  getBackendInfo: vi.fn(() => ({
    type: 'file-based',
    hardwareBacked: false,
    biometricAvailable: false,
  })),
}));

vi.mock('../../helpers/prompts', () => ({
  multiselect: vi.fn(),
  password: vi.fn(async (opts: { output?: NodeJS.WritableStream }) => {
    (opts.output ?? process.stdout).write('password prompt output');
    return 'test-secret';
  }),
}));

import { multiselect, password } from '../../helpers/prompts';
import { encryptValue } from '../../../lib/local-encrypt';
import { commandFn } from '../encrypt.command.js';

const originalStdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin')!;
const originalStdin = process.stdin;
const originalStdinIsTTY = process.stdin.isTTY;
const originalStdoutIsTTY = process.stdout.isTTY;

function setStdoutIsTTY(value: boolean) {
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value });
}

function pipeStdin(value: string) {
  const stdin = Readable.from([Buffer.from(value)]);
  Object.defineProperty(stdin, 'isTTY', { configurable: true, value: false });
  Object.defineProperty(process, 'stdin', { configurable: true, value: stdin });
}

function spyOutput() {
  const stdoutWrite = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderrWrite = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const log = vi.spyOn(console, 'log').mockReturnValue(undefined);
  const error = vi.spyOn(console, 'error').mockReturnValue(undefined);
  const stdout = () => stdoutWrite.mock.calls.map(([chunk]) => String(chunk)).join('');
  return {
    stdout, stderrWrite, log, error,
  };
}

describe('encrypt command output', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    setStdoutIsTTY(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(originalStdin, 'isTTY', { configurable: true, value: originalStdinIsTTY });
    Object.defineProperty(process, 'stdin', originalStdinDescriptor);
    setStdoutIsTTY(originalStdoutIsTTY);
  });

  test('piped stdin writes only the varlock() value to stdout', async () => {
    pipeStdin('test-secret');
    const out = spyOutput();

    await commandFn({ values: {} } as any);

    expect(out.stdout()).toBe('varlock("local:encrypted-payload")\n');
    expect(out.log).not.toHaveBeenCalled();
    expect(password).not.toHaveBeenCalled();
    expect(out.error).toHaveBeenCalledWith('Using file-based backend (file-based)');
  });

  test('interactive prompt renders on stderr, keeping stdout capturable', async () => {
    const out = spyOutput();

    await commandFn({ values: {} } as any);

    expect(password).toHaveBeenCalledWith(expect.objectContaining({ output: process.stderr }));
    expect(out.stderrWrite).toHaveBeenCalledWith('password prompt output');
    expect(out.stdout()).toBe('varlock("local:encrypted-payload")\n');
    expect(out.log).not.toHaveBeenCalled();
  });

  test('--key prefixes the output with the key name', async () => {
    pipeStdin('test-secret');
    const out = spyOutput();

    await commandFn({ values: { key: 'API_KEY' } } as any);

    expect(out.stdout()).toBe('API_KEY=varlock("local:encrypted-payload")\n');
  });

  test('copy hint is shown on stderr only when stdout is a terminal', async () => {
    setStdoutIsTTY(true);
    const out = spyOutput();

    await commandFn({ values: {} } as any);

    expect(out.error).toHaveBeenCalledWith(expect.stringContaining('Use this as the value of a key'));
    expect(out.stdout()).toBe('varlock("local:encrypted-payload")\n');
  });

  test('--key cannot be combined with --file', async () => {
    await expect(commandFn({ values: { key: 'API_KEY', file: '.env.local' } } as any))
      .rejects.toThrow('--key is only available when encrypting a single value');
  });

  test('--key rejects invalid key names', async () => {
    await expect(commandFn({ values: { key: 'BAD KEY' } } as any))
      .rejects.toThrow('Invalid key name');
  });
});

describe('encrypt --file', () => {
  let tmpDir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'varlock-encrypt-')));
    vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    vi.mocked(multiselect).mockImplementation(async (opts: any) => opts.initialValues);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('encrypts sensitive values that look like a number or boolean', async () => {
    spyOutput();
    fs.writeFileSync(path.join(tmpDir, '.env.schema'), [
      '# @defaultSensitive=false',
      '# ---',
      ...['TEXT', 'PIN', 'FLAG', 'EMPTY'].map((key) => `# @sensitive\n${key}=`),
      'PORT=',
    ].join('\n'));
    const envFile = path.join(tmpDir, '.env.local');
    fs.writeFileSync(envFile, 'TEXT=abc\nPIN=12345678\nFLAG=true\nEMPTY=\nPORT=3000\n');

    await commandFn({ values: { file: envFile } } as any);

    expect(vi.mocked(encryptValue).mock.calls.map(([value]) => value)).toEqual(['abc', '12345678', 'true']);
    const encrypted = 'varlock("local:encrypted-payload")';
    expect(fs.readFileSync(envFile, 'utf-8')).toContain(
      `TEXT=${encrypted}\nPIN=${encrypted}\nFLAG=${encrypted}\nEMPTY=\nPORT=3000`,
    );
  });
});
