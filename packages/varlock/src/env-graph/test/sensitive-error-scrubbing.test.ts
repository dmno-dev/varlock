import { describe, expect, test } from 'vitest';
import outdent from 'outdent';
import { pluginTest } from '../../test-helpers/plugin-test';
import type { EnvGraph } from '../index';

const TOKEN = 'synthetic-token-0123456789abcdef';

function allErrorText(g: EnvGraph) {
  const errs = [
    ...Object.values(g.configSchema).flatMap((i) => i.errors),
    ...g.sortedDataSources.flatMap((s) => s.errors),
  ];
  return errs.flatMap((e) => [e.message, e.tip, e.stack, e.originalError?.message, e.originalError?.stack]).join('\n');
}

/**
 * Errors from plugins can carry text from an underlying library that echoes a credential
 * back. Resolved sensitive values must be redacted from every error before it is shown.
 */
describe('sensitive values are scrubbed from errors', () => {
  test('resolver errors (ResolutionError and plain errors)', async () => {
    const g = await pluginTest({
      injectValues: { TOKEN },
      schema: outdent`
        # @plugin(./plugins/test-plugin-leaky-errors/)
        # @initLeaky(token=$TOKEN)
        # ---
        # @sensitive
        TOKEN=
        A=leakyResolutionError()
        B=leakyPlainError()
      `,
      expectValues: { A: Error, B: Error },
    })();

    expect(g.configSchema.A.errors[0].message).toContain('request failed with Bearer sy');
    expect(g.configSchema.B.errors[0].message).toContain('invalid header value');
    expect(allErrorText(g)).not.toContain(TOKEN);
  });

  test('root decorator execute() errors', async () => {
    const g = await pluginTest({
      injectValues: { TOKEN },
      schema: outdent`
        # @plugin(./plugins/test-plugin-leaky-errors/)
        # @initLeaky(token=$TOKEN, failInit=true)
        # ---
        # @sensitive
        TOKEN=
      `,
      expectSchemaError: true,
    })();

    const resErrors = g.sortedDataSources.flatMap((s) => s.resolutionErrors);
    expect(resErrors.length).toBeGreaterThan(0);
    expect(resErrors[0].message).toContain('invalid header value');
    expect(allErrorText(g)).not.toContain(TOKEN);
  });

  test('non-sensitive values are left alone', async () => {
    const g = await pluginTest({
      injectValues: { TOKEN },
      schema: outdent`
        # @plugin(./plugins/test-plugin-leaky-errors/)
        # @initLeaky(token=$TOKEN)
        # ---
        # @sensitive=false
        TOKEN=
        A=leakyResolutionError()
      `,
      expectValues: { A: Error },
    })();
    expect(g.configSchema.A.errors[0].message).toContain(TOKEN);
  });

  test('short sensitive values are scrubbed too', async () => {
    const g = await pluginTest({
      injectValues: { TOKEN: 'sh0rt' },
      schema: outdent`
        # @plugin(./plugins/test-plugin-leaky-errors/)
        # @initLeaky(token=$TOKEN)
        # ---
        # @sensitive={allowShortValue=true}
        TOKEN=
        A=leakyResolutionError()
      `,
      expectValues: { A: Error },
    })();
    expect(allErrorText(g)).not.toContain('sh0rt');
  });

  test('errors with read-only text (DOMException) do not break resolution', async () => {
    const g = await pluginTest({
      injectValues: { TOKEN },
      schema: outdent`
        # @plugin(./plugins/test-plugin-leaky-errors/)
        # @initLeaky(token=$TOKEN)
        # ---
        # @sensitive
        TOKEN=
        A=leakyDomExceptionCause()
        B=cleanDomExceptionCause()
      `,
      expectValues: { A: Error, B: Error },
    })();
    expect(g.configSchema.B.errors[0].message).toContain('request timed out');
    expect(allErrorText(g)).not.toContain(TOKEN);
  });
});
