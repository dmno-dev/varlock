import {
  afterEach, beforeEach, describe, expect, test,
} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnvSpecDotEnvFile } from '@env-spec/parser';

import { detectRedundantValues, type DetectedEnvFile } from '../infer-schema';

describe('detectRedundantValues', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'varlock-infer-schema-'));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** deletes redundant values and returns the new contents of each file */
  async function deleteRedundant(schema: string, files: Record<string, string>) {
    const envFiles: Record<string, DetectedEnvFile> = {};
    for (const [fileName, contents] of Object.entries(files)) {
      const fullPath = path.join(tmpDir, fileName);
      fs.writeFileSync(fullPath, contents);
      envFiles[fileName] = { fileName, fullPath, parsedFile: parseEnvSpecDotEnvFile(contents) };
    }
    const schemaFile = parseEnvSpecDotEnvFile(schema);
    const detected = await detectRedundantValues(schemaFile, envFiles);
    const deleted = await detectRedundantValues(schemaFile, envFiles, { delete: true });
    expect(deleted).toEqual(detected);
    return Object.fromEntries(
      Object.keys(files).map((fileName) => [fileName, fs.readFileSync(path.join(tmpDir, fileName), 'utf-8')]),
    );
  }

  test('deletes values that match the schema', async () => {
    expect(await deleteRedundant('PORT=3000', {
      '.env': 'PORT=3000\nOTHER=1',
      '.env.local': 'PORT=3000\nOTHER=2',
    })).toEqual({ '.env': 'OTHER=1', '.env.local': 'OTHER=2' });
  });

  test.each([
    ['.env', '.env.local'],
    ['.env', '.env.production'],
    ['.env.local', '.env.production'],
    ['.env.production', '.env.production.local'],
  ])('keeps a value that overrides a different one (%s < %s)', async (lower, higher) => {
    const files = { [lower]: 'PORT=8080', [higher]: 'PORT=3000' };
    expect(await deleteRedundant('PORT=3000', files)).toEqual(files);
  });

  test('keeps a value that overrides a function call', async () => {
    const files = { '.env': 'PORT=exec("get-port")', '.env.local': 'PORT=3000' };
    expect(await deleteRedundant('PORT=3000', files)).toEqual(files);
  });

  test.each([
    '# @setValuesBulk(\'{"PORT":"8080"}\', format=json)\n# ---\n',
    '# @import(./shared/.env.shared)\n# ---\n',
  ])('keeps a value that can override one set by a header decorator', async (header) => {
    const inLowerFile = { '.env': header, '.env.local': 'PORT=3000' };
    expect(await deleteRedundant('PORT=3000', inLowerFile)).toEqual(inLowerFile);
    const inSameFile = { '.env.local': `${header}PORT=3000` };
    expect(await deleteRedundant('PORT=3000', inSameFile)).toEqual(inSameFile);
  });

  test('deletes a value that is overridden by a different one', async () => {
    expect(await deleteRedundant('PORT=3000', {
      '.env': 'PORT=3000\nOTHER=1',
      '.env.local': 'PORT=8080',
    })).toEqual({ '.env': 'OTHER=1', '.env.local': 'PORT=8080' });
  });

  test('does not rewrite files without redundant values', async () => {
    const files = { '.env': 'export PORT=8080\r\n' };
    expect(await deleteRedundant('PORT=3000', files)).toEqual(files);
  });
});
