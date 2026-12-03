import {
  afterEach, expect, test, vi,
} from 'vitest';
import { pluginTest } from 'varlock/test-helpers';
import { encryptedEnvironment } from './fixture';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pluginLine = '# @plugin(../)';
const initLine = '# @initSeekrit(token=$SEEKRIT_TOKEN, apiUrl="https://seekrit.example.test")';
const tokenSchema = '# ---\n# @type=seekritServiceToken @required @proxy=omit\nSEEKRIT_TOKEN=';

test('shares a locally decrypted environment across inferred names, aliases, and bulk selection', async () => {
  /* eslint-disable no-template-curly-in-string -- These references are expanded by Seekrit after decryption. */
  const regionReference = 'region=${REGION}';
  const loginReference = 'reference=${LOGIN_FILE}';
  /* eslint-enable no-template-curly-in-string */
  const fixture = encryptedEnvironment({
    API_KEY: 'a multiline\ncredential with a trailing newline\n',
    REGION: 'test-region',
    COMPOSED: regionReference,
    LOGIN_FILE: JSON.stringify({ kind: 'seekrit.agent-login/v1', content: 'fixture login' }),
    LOGIN_REF: loginReference,
    EXTRA: 'undeclared-value',
  });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(fixture.response));
  vi.stubGlobal('fetch', fetch);
  const graph = await pluginTest({
    schema: [
      pluginLine,
      initLine,
      '# @defaultSensitive=false',
      '# @setValuesBulk(seekritBulk(), pick=[COMPOSED, LOGIN_REF])',
      tokenSchema,
      'API_KEY=seekrit()',
      'ALIAS=seekrit("API_KEY")',
      'COMPOSED=',
      'LOGIN_REF=',
      'MASKED=seekrit("LOGIN_FILE")',
      'MISSING=seekrit("NO_SUCH_KEY")',
    ].join('\n'),
    injectValues: { SEEKRIT_TOKEN: fixture.token },
    expectValues: {
      API_KEY: 'a multiline\ncredential with a trailing newline\n',
      ALIAS: 'a multiline\ncredential with a trailing newline\n',
      COMPOSED: 'region=test-region',
      LOGIN_REF: loginReference,
      MASKED: Error,
      MISSING: Error,
    },
    expectSensitive: { SEEKRIT_TOKEN: true, API_KEY: true, ALIAS: true },
  })();
  expect(graph!.configSchema.SEEKRIT_TOKEN.isInternal).toBe(true);
  expect(graph!.configSchema.EXTRA).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe('https://seekrit.example.test/v1/resolve');
  expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${fixture.auth}`);
});

test('reports denied access without echoing the response body', async () => {
  const fixture = encryptedEnvironment({});
  const fetch = vi.fn(async () => Response.json({ error: { code: 'forbidden', message: 'private diagnostic text' } }, { status: 403 }));
  vi.stubGlobal('fetch', fetch);
  const graph = await pluginTest({
    schema: [pluginLine, initLine, tokenSchema, 'API_KEY=seekrit()'].join('\n'),
    injectValues: { SEEKRIT_TOKEN: fixture.token },
    expectValues: { API_KEY: Error },
  })();
  const errors = graph!.configSchema.API_KEY.errors.map((err) => err.message).join('\n');
  expect(errors).toContain('HTTP 403');
  expect(errors).not.toContain('private diagnostic text');
});

test('uses the token from each new load and leaves optional bulk keys unset', async () => {
  const local = encryptedEnvironment({ REGION: 'local' });
  const ci = encryptedEnvironment({ REGION: 'ci' });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(local.response))
    .mockResolvedValueOnce(Response.json(ci.response));
  vi.stubGlobal('fetch', fetch);
  const schema = [
    pluginLine,
    '# @initSeekrit(token=$SEEKRIT_TOKEN)',
    '# @setValuesBulk(seekritBulk())',
    tokenSchema,
    'REGION=',
    '# @required=false @sensitive',
    'SENTRY_DSN=',
  ].join('\n');

  for (const [fixture, region] of [[local, 'local'], [ci, 'ci']] as const) {
    await pluginTest({
      schema,
      injectValues: { SEEKRIT_TOKEN: fixture.token },
      expectValues: { REGION: region, SENTRY_DSN: undefined },
    })();
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('https://api.seekrit.dev/v1/resolve'));
  expect(fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization')))
    .toEqual([`Bearer ${local.auth}`, `Bearer ${ci.auth}`]);
});

test('fails a bulk load when the environment key cannot be unwrapped', async () => {
  const fixture = encryptedEnvironment({ API_KEY: 'test-value' });
  const other = encryptedEnvironment({});
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(fixture.response)));
  await pluginTest({
    schema: [pluginLine, initLine, '# @setValuesBulk(seekritBulk())', tokenSchema, 'API_KEY='].join('\n'),
    injectValues: { SEEKRIT_TOKEN: other.token },
    expectSchemaError: true,
  })();
});
