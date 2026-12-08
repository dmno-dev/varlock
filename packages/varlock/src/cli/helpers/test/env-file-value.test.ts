/* eslint-disable no-template-curly-in-string */
import { describe, test, expect } from 'vitest';
import { DotEnvFileDataSource, EnvGraph } from '../../../env-graph';
import { formatEnvFileValue } from '../shell-value';

describe('formatEnvFileValue', () => {
  test('single-quotes plain values', () => {
    expect(formatEnvFileValue('simple')).toBe("'simple'");
    expect(formatEnvFileValue('')).toBe("''");
  });

  test('single-quotes values with `$` so they are not expanded (e.g. by docker compose)', () => {
    expect(formatEnvFileValue('ab$cd')).toBe("'ab$cd'");
    expect(formatEnvFileValue('${FOO}')).toBe("'${FOO}'");
  });

  test('single-quotes values with double quotes and backslashes, unescaped', () => {
    expect(formatEnvFileValue('say "hi"')).toBe("'say \"hi\"'");
    expect(formatEnvFileValue('a\\b')).toBe("'a\\b'");
  });

  test('falls back to double quotes for values containing a single quote, escaping `$`', () => {
    expect(formatEnvFileValue("it's $5")).toBe('"it\'s \\$5"');
    expect(formatEnvFileValue("it's \"x\"")).toBe('"it\'s \\"x\\""');
  });

  test('falls back to double quotes for values containing a newline', () => {
    expect(formatEnvFileValue('line1\nline2')).toBe('"line1\\nline2"');
  });

  describe('round-trips through the varlock parser', () => {
    const values = [
      'simple',
      'ab$cd',
      '${FOO}',
      '$(echo hi)',
      'say "hi"',
      'a\\b',
      "it's",
      "it's $5 and ${BAR}",
      'line1\nline2',
      "line1\nit's $X",
      '{"api":"https://api.example.com"}',
    ];
    test.each(values)('%j', async (value) => {
      const g = new EnvGraph();
      await g.setRootDataSource(new DotEnvFileDataSource('.env.schema', {
        overrideContents: `# @defaultRequired=false @defaultSensitive=false\n# ---\nITEM=${formatEnvFileValue(value)}\n`,
      }));
      await g.finishLoad();
      await g.resolveEnvValues();
      expect(g.configSchema.ITEM.resolvedValue).toBe(value);
    });
  });
});
