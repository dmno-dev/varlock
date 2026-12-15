import { env } from 'cloudflare:workers';
import { ENV } from 'varlock/env';

// top-level ENV access, evaluated when the server build loads
const TOP_LEVEL_HAS_SECRET = ENV.SECRET_KEY ? 'yes' : 'no';

export function loader() {
  console.log('secret-log-test::', ENV.SECRET_KEY);
  const nativeEnv = env as unknown as Record<string, string | undefined>;
  return new Response([
    `public_var::${ENV.PUBLIC_VAR}`,
    `has_sensitive::${ENV.SECRET_KEY ? 'yes' : 'no'}`,
    `toplevel_has_secret::${TOP_LEVEL_HAS_SECRET}`,
    `native_public_var::${nativeEnv.PUBLIC_VAR}`,
    `native_secret_length::${nativeEnv.SECRET_KEY?.length ?? 'none'}`,
    `env_secret_length::${ENV.SECRET_KEY?.length ?? 'none'}`,
  ].join('\n'));
}
