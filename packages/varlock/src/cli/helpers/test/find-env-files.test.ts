import {
  describe, test, expect, beforeEach, afterEach,
} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findEnvFiles } from '../find-env-files';

describe('findEnvFiles', () => {
  let tempDir: string;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'varlock-find-env-files-'));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('finds .env and .env.* files, but not .envrc or other names that only start with .env', async () => {
    const fileNames = [
      // env files
      '.env',
      '.env.local',
      '.env.schema',
      '.env.production',
      // not env files
      '.envrc',
      '.env-backup',
      '.environment',
      '.env.d.ts',
      '.env.notes.md',
      'README.md',
    ];
    for (const fileName of fileNames) fs.writeFileSync(path.join(tempDir, fileName), '');

    const found = (await findEnvFiles({ cwd: tempDir })).map((p) => path.basename(p)).sort();
    expect(found).toEqual(['.env', '.env.local', '.env.production', '.env.schema']);
  });
});
