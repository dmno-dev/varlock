import {
  describe, expect, test, vi,
} from 'vitest';
import {
  DigitalOceanApiError, fetchDigitalOceanSecretValues,
} from '../src/digitalocean-api';

const TOKEN = 'dop_v1_test-token';

function secretResponse(values: Record<string, unknown> = {
  host: 'db.example.com',
  password: 'secret-value',
}) {
  return new Response(JSON.stringify({
    secret: 'prod/app/database',
    region: 'nyc3',
    version: 3,
    values,
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchDigitalOceanSecretValues', () => {
  test('requests an encoded secret name with region and bearer authentication', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(secretResponse());

    const values = await fetchDigitalOceanSecretValues({
      secretId: 'prod/app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    });

    expect(values).toEqual({
      host: 'db.example.com',
      password: 'secret-value',
    });
    expect(fetchMock).toHaveBeenCalledOnce();

    const [input, init] = fetchMock.mock.calls[0];
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.digitalocean.com');
    expect(url.pathname).toBe('/v2/security/secrets/prod%2Fapp%2Fdatabase');
    expect(url.searchParams.get('region')).toBe('nyc3');

    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('Accept')).toBe('application/json');
  });

  test('preserves empty string values', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(secretResponse({ empty: '' }));

    await expect(fetchDigitalOceanSecretValues({
      secretId: 'app/config',
      region: 'sgp1',
      token: TOKEN,
      fetchImpl: fetchMock,
    })).resolves.toEqual({ empty: '' });
  });

  test('preserves keys with special object-property names', async () => {
    const responseValues = JSON.parse('{"__proto__":"secret-value","constructor":"other-value"}');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(secretResponse(responseValues));

    const values = await fetchDigitalOceanSecretValues({
      secretId: 'app/config',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    });

    expect(Object.prototype.hasOwnProperty.call(values, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(values, '__proto__')?.value).toBe('secret-value');
    expect(values.constructor).toBe('other-value');
  });

  test.each([400, 401, 403, 404, 429, 500])('preserves HTTP error status %i', async (status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ id: 'request_failed', message: 'request failed' }),
      { status, headers: { 'Content-Type': 'application/json' } },
    ));

    const request = fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    });

    await expect(request).rejects.toMatchObject({
      name: 'DigitalOceanApiError',
      status,
      apiMessage: 'request failed',
      message: `DigitalOcean Secrets Manager request failed with HTTP ${status}: request failed`,
    });
  });

  test('handles error responses without a JSON body', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad gateway', { status: 502 }));

    await expect(fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    })).rejects.toMatchObject({
      status: 502,
      apiMessage: undefined,
      message: 'DigitalOcean Secrets Manager request failed with HTTP 502',
    });
  });

  test('times out hung requests', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    }));

    await expect(fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
      timeoutMs: 10,
    })).rejects.toThrow('timed out after 10ms');
  });

  test('reports network failures', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('socket unavailable'));

    const request = fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    });

    await expect(request).rejects.toBeInstanceOf(DigitalOceanApiError);
    await expect(request).rejects.toThrow('socket unavailable');
  });

  test('rejects invalid JSON responses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('not-json'));

    await expect(fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    })).rejects.toThrow('returned invalid JSON');
  });

  test('rejects responses without a values object', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      secret: 'app/database',
    })));

    await expect(fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    })).rejects.toThrow('did not contain a values object');
  });

  test('rejects non-string values', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(secretResponse({ port: 5432 }));

    await expect(fetchDigitalOceanSecretValues({
      secretId: 'app/database',
      region: 'nyc3',
      token: TOKEN,
      fetchImpl: fetchMock,
    })).rejects.toThrow('value for key "port" was not a string');
  });
});
