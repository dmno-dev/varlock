import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import outdent from 'outdent';
import { pluginTest } from 'varlock/test-helpers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_PATH = path.join(__dirname, '..');

const SYNTHETIC_TOKEN = 'dp.st.dev.SYNTHETICtoken0123456789';

function allErrorText(g: Awaited<ReturnType<ReturnType<typeof pluginTest>>>) {
  const errs = [
    ...Object.values(g.configSchema).flatMap((i) => i.errors),
    ...g.sortedDataSources.flatMap((s) => s.errors),
  ];
  return errs.map((e) => [e.message, e.tip, e.stack].join('\n')).join('\n');
}

describe('doppler service token handling', () => {
  test('a token with an embedded line break is rejected without echoing it', async () => {
    const badToken = `${SYNTHETIC_TOKEN}\r\nX-Injected: 1`;
    const g = await pluginTest({
      injectValues: { DOPPLER_TOKEN: badToken },
      schema: outdent`
        # @plugin(${PLUGIN_PATH})
        # @initDoppler(project=my-project, config=dev, serviceToken=$DOPPLER_TOKEN)
        # ---
        # @type=dopplerServiceToken
        DOPPLER_TOKEN=
        SECRET=doppler()
      `,
      expectValues: { SECRET: Error },
    })();

    const secretErr = g.configSchema.SECRET.errors[0];
    expect(secretErr.message).toContain('invalid characters');
    const errorText = allErrorText(g);
    expect(errorText).not.toContain(SYNTHETIC_TOKEN);
    expect(errorText).not.toContain('X-Injected');
  });
});
