import { describe, it, expect } from 'vitest';
import { parseEnvSpecDotEnvFile, type ParsedEnvSpecFile } from '../src';

// Files get rewritten through `toString()` (writing back an encrypted value, flatten, init cleanup),
// so re-serialising must not change what the file means. Rather than hand-pick cases, this checks
// every document of up to 5 lines built from the line kinds that decide what a comment attaches to.

const LINE_KINDS = ['blank', 'comment', 'decorator', 'divider', 'item'] as const;
type LineKind = typeof LINE_KINDS[number];
const MAX_LINES = 5;

function renderDoc(kinds: Array<LineKind>) {
  let counter = 0;
  return kinds.map((kind) => {
    counter++;
    if (kind === 'blank') return '';
    if (kind === 'comment') return `# comment${counter}`;
    if (kind === 'decorator') return `# @dec${counter}`;
    if (kind === 'divider') return '# ---';
    return `KEY${counter}=1`;
  }).join('\n');
}

function* allDocs(length: number, prefix: Array<LineKind> = []): Generator<Array<LineKind>> {
  if (prefix.length === length) {
    yield prefix;
    return;
  }
  for (const kind of LINE_KINDS) yield* allDocs(length, [...prefix, kind]);
}

function stripTrailingNewlines(str: string) {
  return str.replace(/\n+$/, '');
}

/** what each decorator and comment is attached to: the part of the meaning that depends on layout */
function describeAttachments(file: ParsedEnvSpecFile) {
  return {
    header: file.decoratorsArray.map((d) => d.name),
    orphans: file.orphanCommentBlocks.flatMap((b) => b.decoratorsArray.map((d) => d.name)),
    items: file.configItems.map((item) => ({
      key: item.key,
      decorators: item.decoratorsArray.map((d) => d.name),
      description: item.description,
    })),
  };
}

describe('re-serialising keeps what comments and decorators are attached to', () => {
  for (let length = 1; length <= MAX_LINES; length++) {
    it(`all documents of ${length} line(s)`, () => {
      const failures: Array<string> = [];
      for (const kinds of allDocs(length)) {
        const source = renderDoc(kinds);
        let parsed: ParsedEnvSpecFile;
        try {
          parsed = parseEnvSpecDotEnvFile(source);
        } catch {
          continue; // not every combination is a valid file
        }
        const written = parsed.toString();
        const reparsed = parseEnvSpecDotEnvFile(written);
        const before = JSON.stringify(describeAttachments(parsed));
        const after = JSON.stringify(describeAttachments(reparsed));
        if (before !== after) failures.push(`${JSON.stringify(source)} -> ${JSON.stringify(written)}`);
        // and writing it again changes nothing further
        // (trailing newlines are not preserved yet, so they are left out of the comparison)
        else if (stripTrailingNewlines(reparsed.toString()) !== stripTrailingNewlines(written)) {
          failures.push(`not stable: ${JSON.stringify(source)}`);
        }
      }
      expect(failures.slice(0, 5)).toEqual([]);
    });
  }

  it('header that ends with a blank line stays a header', () => {
    const source = '# @defaultRequired=false\n\nA=1';
    const parsed = parseEnvSpecDotEnvFile(source);
    expect(parsed.toString()).toEqual(source);
    const reparsed = parseEnvSpecDotEnvFile(parsed.toString());
    expect(reparsed.decoratorsArray.map((d) => d.name)).toEqual(['defaultRequired']);
    expect(reparsed.configItems[0].decoratorsArray).toEqual([]);
  });

  it('free-standing comment is not glued onto the next item as its description', () => {
    const source = '# a note about this section\n\nA=1';
    const parsed = parseEnvSpecDotEnvFile(source);
    expect(parsed.toString()).toEqual(source);
  });
});
