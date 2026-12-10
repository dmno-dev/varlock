import { env } from 'cloudflare:workers';

// Reads the Worker's native env, which only has what cloudflare.config.ts declares
export const GET = async () => {
  const nativeEnv = env as Record<string, string | undefined>;
  return new Response(
    [
      `native_public_var::${nativeEnv.PUBLIC_VAR}`,
      `native_plain_cf::${nativeEnv.PLAIN_CF}`,
      `native_has_secret::${nativeEnv.SECRET_KEY ? 'yes' : 'no'}`,
      `native_has_varlock_env::${nativeEnv.__VARLOCK_ENV ? 'yes' : 'no'}`,
    ].join('\n'),
    { headers: { 'content-type': 'text/plain; charset=utf-8' } },
  );
};
