import { fileURLToPath } from 'node:url';
import {
  afterEach, beforeEach, describe, expect, test, vi,
} from 'vitest';
import { pluginTest } from 'varlock/test-helpers';
import { InMemoryCacheStore } from '../../../varlock/src/lib/cache/in-memory-cache-store';

const pluginPath = fileURLToPath(new URL('..', import.meta.url));
const TOKEN_ENV_KEYS = ['DIGITALOCEAN_TOKEN', 'DIGITALOCEAN_ACCESS_TOKEN'];
const originalTokenEnv = Object.fromEntries(TOKEN_ENV_KEYS.map((key) => [key, process.env[key]]));

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function schema(init: string, items: string, includeToken = true) {
  return [
    `# @plugin(${JSON.stringify(pluginPath)})`,
    init,
    '# ---',
    ...(includeToken ? ['# @type=digitalOceanToken', 'DIGITALOCEAN_TOKEN='] : []),
    items,
  ].join('\n');
}

function successResponse(values: Record<string, string>) {
  return new Response(JSON.stringify({
    secret: 'app/database',
    region: 'nyc3',
    version: 1,
    values,
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status: number) {
  return new Response(JSON.stringify({ id: 'request_failed', message: 'request failed' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockSecrets(secrets: Record<string, Record<string, string>>) {
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const secretId = decodeURIComponent(url.pathname.slice('/v2/security/secrets/'.length));
    const region = url.searchParams.get('region') || '';
    const values = secrets[`${region}:${secretId}`];
    if (!values) return errorResponse(404);

    const headers = new Headers(init?.headers);
    if (!headers.get('Authorization')?.startsWith('Bearer ')) return errorResponse(401);
    return successResponse(values);
  });
}

beforeEach(() => {
  for (const key of TOKEN_ENV_KEYS) delete process.env[key];
  fetchMock = vi.fn<typeof fetch>();
  mockSecrets({});
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of TOKEN_ENV_KEYS) {
    const value = originalTokenEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('DigitalOcean resolver integration', () => {
  test('resolves names, keys, whole secrets, and prefixes', async () => {
    mockSecrets({
      'nyc3:prod/app/database': {
        host: 'db.example.com',
        password: 'secret-value',
      },
    });

    await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN, namePrefix="prod/")',
        [
          '# @sensitive',
          'DB_PASSWORD=doSecret("app/database#password")',
          '# @sensitive',
          'DB_HOST=doSecret("app/database", key="host")',
          '# @sensitive',
          'DB_HOST_NAMED=doSecret("app/database#password", key="host")',
          '# @sensitive',
          'DB_CREDENTIALS=doSecret("app/database")',
        ].join('\n'),
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectValues: {
        DB_PASSWORD: 'secret-value',
        DB_HOST: 'db.example.com',
        DB_HOST_NAMED: 'db.example.com',
        DB_CREDENTIALS: '{"host":"db.example.com","password":"secret-value"}',
      },
    })();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const databaseRequest = fetchMock.mock.calls.find(([input]) => (
      String(input).includes('app%2Fdatabase')
    ));
    expect(databaseRequest).toBeDefined();
    const [input, init] = databaseRequest!;
    expect(String(input)).toBe('https://api.digitalocean.com/v2/security/secrets/prod%2Fapp%2Fdatabase?region=nyc3');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer dop_v1_explicit-token');
  });

  test('prefers an explicitly wired token over environment fallbacks', async () => {
    process.env.DIGITALOCEAN_TOKEN = 'dop_v1_environment-token';
    process.env.DIGITALOCEAN_ACCESS_TOKEN = 'doo_v1_access-token';
    mockSecrets({
      'nyc3:app/database': { password: 'secret-value' },
    });

    await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN)',
        'DB_PASSWORD=doSecret("app/database#password")',
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectValues: { DB_PASSWORD: 'secret-value' },
    })();

    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer dop_v1_explicit-token');
  });

  test.each([
    {
      label: 'DIGITALOCEAN_TOKEN',
      env: { DIGITALOCEAN_TOKEN: 'dop_v1_environment-token' },
      expected: 'dop_v1_environment-token',
    },
    {
      label: 'DIGITALOCEAN_ACCESS_TOKEN',
      env: { DIGITALOCEAN_ACCESS_TOKEN: 'doo_v1_access-token' },
      expected: 'doo_v1_access-token',
    },
  ])('authenticates with $label when token is omitted', async ({ env, expected }) => {
    Object.assign(process.env, env);
    mockSecrets({
      'nyc3:app/database': { password: 'secret-value' },
    });

    await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3)',
        'DB_PASSWORD=doSecret("app/database#password")',
        false,
      ),
      expectValues: { DB_PASSWORD: 'secret-value' },
    })();

    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${expected}`);
  });

  test('routes named instances by region, token, prefix, and special ID', async () => {
    mockSecrets({
      'nyc3:prod/app/database': { password: 'us-secret-value' },
      'sgp1:app/database': { password: 'sg-secret-value' },
    });

    await pluginTest({
      schema: schema(
        [
          '# @initDo(id="__proto__", region=nyc3, token=$US_DIGITALOCEAN_TOKEN, namePrefix="prod/")',
          '# @initDo(id=sg, region=sgp1, token=$SG_DIGITALOCEAN_TOKEN)',
        ].join('\n'),
        [
          '# @type=digitalOceanToken',
          'US_DIGITALOCEAN_TOKEN=',
          '# @type=digitalOceanToken',
          'SG_DIGITALOCEAN_TOKEN=',
          'US_DB_PASSWORD=doSecret("__proto__", "app/database#password")',
          'SG_DB_PASSWORD=doSecret(sg, "app/database#password")',
        ].join('\n'),
        false,
      ),
      injectValues: {
        US_DIGITALOCEAN_TOKEN: 'dop_v1_us-token',
        SG_DIGITALOCEAN_TOKEN: 'dop_v1_sg-token',
      },
      expectValues: {
        US_DB_PASSWORD: 'us-secret-value',
        SG_DB_PASSWORD: 'sg-secret-value',
      },
    })();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const requests = fetchMock.mock.calls.map(([input, init]) => ({
      url: String(input),
      authorization: new Headers(init?.headers).get('Authorization'),
    }));
    expect(requests).toEqual(expect.arrayContaining([
      {
        url: 'https://api.digitalocean.com/v2/security/secrets/prod%2Fapp%2Fdatabase?region=nyc3',
        authorization: 'Bearer dop_v1_us-token',
      },
      {
        url: 'https://api.digitalocean.com/v2/security/secrets/app%2Fdatabase?region=sgp1',
        authorization: 'Bearer dop_v1_sg-token',
      },
    ]));
  });

  test('shares full cached payloads and isolates entries by region and token', async () => {
    const cacheSpy = vi.spyOn(InMemoryCacheStore.prototype, 'getOrSet');
    mockSecrets({
      'nyc3:prod/app/database': {
        host: 'db.example.com',
        password: 'us-secret-value',
      },
      'sgp1:prod/app/database': { password: 'sg-secret-value' },
    });

    await pluginTest({
      schema: schema(
        [
          '# @cache=memory',
          '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN, namePrefix="prod/", cacheTtl="1h")',
          '# @initDo(id=otherRegion, region=sgp1, token=$DIGITALOCEAN_TOKEN, namePrefix="prod/", cacheTtl="1h")',
          '# @initDo(id=otherToken, region=nyc3, token=$OTHER_DIGITALOCEAN_TOKEN, namePrefix="prod/", cacheTtl="1h")',
        ].join('\n'),
        [
          '# @type=digitalOceanToken',
          'OTHER_DIGITALOCEAN_TOKEN=',
          'DB_PASSWORD=doSecret("app/database#password")',
          'DB_HOST=doSecret("app/database#host")',
          'DB_CREDENTIALS=doSecret("app/database")',
          'OTHER_REGION_PASSWORD=doSecret(otherRegion, "app/database#password")',
          'OTHER_TOKEN_PASSWORD=doSecret(otherToken, "app/database#password")',
        ].join('\n'),
      ),
      injectValues: {
        DIGITALOCEAN_TOKEN: 'dop_v1_first-token',
        OTHER_DIGITALOCEAN_TOKEN: 'dop_v1_second-token',
      },
      expectValues: {
        DB_PASSWORD: 'us-secret-value',
        DB_HOST: 'db.example.com',
        DB_CREDENTIALS: '{"host":"db.example.com","password":"us-secret-value"}',
        OTHER_REGION_PASSWORD: 'sg-secret-value',
        OTHER_TOKEN_PASSWORD: 'us-secret-value',
      },
    })();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const cacheKeys = cacheSpy.mock.calls.map(([key]) => key);
    expect(cacheKeys).toHaveLength(5);
    for (const key of cacheKeys) {
      expect(key).toContain('doSecret:');
      expect(key).not.toContain('dop_v1_first-token');
      expect(key).not.toContain('dop_v1_second-token');
    }
    expect(new Set(cacheKeys).size).toBe(3);
  });

  test('reports a missing token without disclosing credentials', async () => {
    const graph = await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3)',
        'DB_PASSWORD=doSecret("app/database#password")',
        false,
      ),
      expectValues: { DB_PASSWORD: Error },
    })();

    const messages = graph!.configSchema.DB_PASSWORD.errors.map((error) => error.message).join('\n');
    expect(messages).toContain('DigitalOcean token is required');
    expect(messages).not.toContain('dop_v1_');
    expect(messages).not.toContain('doo_v1_');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('requires an explicit secret name', async () => {
    const graph = await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN)',
        'DATABASE_URL=doSecret()',
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectValues: { DATABASE_URL: Error },
    })();

    const messages = graph!.configSchema.DATABASE_URL.errors.map((error) => error.message).join('\n');
    expect(messages).toContain('doSecret() requires a secret name');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('includes the DigitalOcean API error message in tips', async () => {
    fetchMock.mockResolvedValue(new Response(
      JSON.stringify({ id: 'forbidden', message: 'token lacks the secret:read scope' }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    ));

    const graph = await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN)',
        'DB_PASSWORD=doSecret("app/database#password")',
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectValues: { DB_PASSWORD: Error },
    })();

    const tips = graph!.configSchema.DB_PASSWORD.errors.map((error) => String(error.tip)).join('\n');
    expect(tips).toContain('DigitalOcean says: token lacks the secret:read scope');
  });

  test('requires region during initialization', async () => {
    await pluginTest({
      schema: schema(
        '# @initDo(token=$DIGITALOCEAN_TOKEN)',
        'DB_PASSWORD=doSecret("app/database#password")',
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectSchemaError: true,
    })();
  });

  test.each([
    { status: 400, message: 'Invalid request for secret' },
    { status: 401, message: 'DigitalOcean authentication failed' },
    { status: 403, message: 'Permission denied accessing secret' },
    { status: 404, message: 'not found in region' },
    { status: 429, message: 'Rate limited while fetching secret' },
    { status: 500, message: 'request failed with HTTP 500' },
  ])('maps HTTP $status to a resolution error', async ({ status, message }) => {
    fetchMock.mockResolvedValue(errorResponse(status));

    const graph = await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN)',
        'DB_PASSWORD=doSecret("app/database#password")',
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectValues: { DB_PASSWORD: Error },
    })();

    const messages = graph!.configSchema.DB_PASSWORD.errors.map((error) => error.message).join('\n');
    expect(messages).toContain(message);
    expect(messages).not.toContain('dop_v1_explicit-token');
  });

  test('marks the token sensitive and internal and resolved secrets sensitive', async () => {
    mockSecrets({
      'nyc3:app/database': { password: 'secret-value' },
    });

    const graph = await pluginTest({
      schema: schema(
        '# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN)',
        '# @sensitive\nDB_PASSWORD=doSecret("app/database#password")',
      ),
      injectValues: { DIGITALOCEAN_TOKEN: 'dop_v1_explicit-token' },
      expectValues: { DB_PASSWORD: 'secret-value' },
      expectSensitive: {
        DIGITALOCEAN_TOKEN: true,
        DB_PASSWORD: true,
      },
    })();

    expect(graph!.configSchema.DIGITALOCEAN_TOKEN.isInternal).toBe(true);
  });
});
