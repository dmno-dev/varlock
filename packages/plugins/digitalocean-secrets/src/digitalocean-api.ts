export const DIGITALOCEAN_API_BASE = 'https://api.digitalocean.com';

export class DigitalOceanApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DigitalOceanApiError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fetch the current values for a named secret in a DigitalOcean region. */
export async function fetchDigitalOceanSecretValues({
  secretId,
  region,
  token,
  fetchImpl = fetch,
}: {
  secretId: string;
  region: string;
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<Record<string, string>> {
  const url = new URL(
    `/v2/security/secrets/${encodeURIComponent(secretId)}`,
    DIGITALOCEAN_API_BASE,
  );
  url.searchParams.set('region', region);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    throw new DigitalOceanApiError(`DigitalOcean Secrets Manager request failed: ${errorMessage}`);
  }

  if (!response.ok) {
    throw new DigitalOceanApiError(
      `DigitalOcean Secrets Manager request failed with HTTP ${response.status}`,
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DigitalOceanApiError('DigitalOcean Secrets Manager returned invalid JSON');
  }

  if (!isRecord(body) || !isRecord(body.values)) {
    throw new DigitalOceanApiError('DigitalOcean Secrets Manager response did not contain a values object');
  }

  const entries = Object.entries(body.values);
  for (const [key, value] of entries) {
    if (typeof value !== 'string') {
      throw new DigitalOceanApiError(`DigitalOcean secret value for key "${key}" was not a string`);
    }
  }

  return Object.fromEntries(entries) as Record<string, string>;
}
