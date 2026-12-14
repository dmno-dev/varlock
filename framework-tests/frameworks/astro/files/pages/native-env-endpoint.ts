import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { ENV } from 'varlock/env';

// The Worker's native env next to ENV; secret lengths only, so the response never contains them
export const GET: APIRoute = () => {
  const nativeEnv = env as Record<string, string | undefined>;
  return new Response([
    `native_public_var::${nativeEnv.PUBLIC_VAR}`,
    `env_public_var::${ENV.PUBLIC_VAR}`,
    `native_secret_length::${nativeEnv.SENSITIVE_VAR?.length ?? 'none'}`,
    `env_secret_length::${ENV.SENSITIVE_VAR?.length ?? 'none'}`,
  ].join('\n'));
};
