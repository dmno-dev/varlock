import { env } from 'cloudflare:workers';
import { ENV } from 'varlock/env';

// Lengths of the secret as seen through the native env and ENV, so a test can tell which
// value is live without the response containing it
export const GET = async () => {
  const nativeEnv = env as Record<string, string | undefined>;
  return new Response(
    [
      `native_secret_length::${nativeEnv.SECRET_KEY?.length ?? 'none'}`,
      `env_secret_length::${ENV.SECRET_KEY?.length ?? 'none'}`,
      `native_public_var::${nativeEnv.PUBLIC_VAR}`,
      `env_public_var::${ENV.PUBLIC_VAR}`,
    ].join('\n'),
    { headers: { 'content-type': 'text/plain; charset=utf-8' } },
  );
};
