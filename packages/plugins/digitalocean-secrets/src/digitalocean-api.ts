export const DIGITALOCEAN_API_BASE = 'https://api.digitalocean.com';
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export class DigitalOceanApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** error message returned by the DigitalOcean API, if any */
    readonly apiMessage?: string,
  ) {
    super(message);
    this.name = 'DigitalOceanApiError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Extract the `message` field from a DigitalOcean API error response body, if present */
async function readApiErrorMessage(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.message === 'string' && body.message) {
      return body.message;
    }
  } catch {
    // body was empty or not JSON
  }
  return undefined;
}

/** Fetch the current values for a named secret in a DigitalOcean region. */
export async function fetchDigitalOceanSecretValues({
  secretId,
  region,
  token,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
}: {
  secretId: string;
  region: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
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
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new DigitalOceanApiError(`DigitalOcean Secrets Manager request timed out after ${timeoutMs}ms`);
    }
    const errorMessage = err instanceof Error ? err.message : String(err);
    throw new DigitalOceanApiError(`DigitalOcean Secrets Manager request failed: ${errorMessage}`);
  }

  if (!response.ok) {
    const apiMessage = await readApiErrorMessage(response);
    throw new DigitalOceanApiError(
      `DigitalOcean Secrets Manager request failed with HTTP ${response.status}${apiMessage ? `: ${apiMessage}` : ''}`,
      response.status,
      apiMessage,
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
