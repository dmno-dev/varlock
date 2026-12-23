/**
 * Shared utilities for writing back encrypted/resolved values to .env files.
 *
 * Uses the env-spec AST parser to safely update values.
 */

import fs from 'node:fs';
import { parseEnvSpecDotEnvFile } from '@env-spec/parser';

type WriteBackResult = { updated: boolean; reason?: 'missing-source-file' | 'non-regular-source-file' | 'item-not-found' };

/**
 * Update a config item's value in a .env file using AST-based replacement.
 */
export function writeBackValue(
  itemKey: string,
  newValueStr: string,
  sourceFilePath: string | undefined,
): WriteBackResult {
  if (!sourceFilePath) {
    return { updated: false, reason: 'missing-source-file' };
  }

  // A source that is not a regular file (e.g. a FIFO served by 1Password
  // Environments) cannot be rewritten in place — reading it may block and
  // writing to it would fight with whatever process is serving it.
  try {
    if (!fs.statSync(sourceFilePath).isFile()) {
      return { updated: false, reason: 'non-regular-source-file' };
    }
  } catch {
    return { updated: false, reason: 'missing-source-file' };
  }

  const currentContents = fs.readFileSync(sourceFilePath, 'utf-8');
  const file = parseEnvSpecDotEnvFile(currentContents);

  // a key can be defined more than once in a file. The last definition is the one that takes effect,
  // but every one of them is updated, so an earlier one is not left holding the old (plaintext) value
  const items = file.configItems.filter((i) => i.key === itemKey);
  if (!items.length) {
    return { updated: false, reason: 'item-not-found' };
  }

  // Parse a dummy line to get the correct AST value node
  const dummyFile = parseEnvSpecDotEnvFile(`_=${newValueStr}`);
  const dummyItem = dummyFile.configItems[0];
  if (!dummyItem?.value) {
    return { updated: false, reason: 'item-not-found' };
  }

  // Replace the value
  for (const item of items) {
    item.data.value = dummyItem.value;
    item.value = dummyItem.value;
  }

  fs.writeFileSync(sourceFilePath, file.toString());
  return { updated: true };
}

