<script setup lang="ts">
import { ENV } from 'varlock/env';

const route = useRoute();
// Nuxt's vite server has no server routes, so the page reads the env on the server.
// The result is serialized to the client, so it only includes secret lengths
const { data } = await useAsyncData('env', async () => {
  console.log('secret-log-test::', ENV.SENSITIVE_VAR);
  const { env } = await import('cloudflare:workers');
  const nativeEnv = env as unknown as Record<string, string | undefined>;
  return [
    `public_var::${ENV.PUBLIC_VAR}`,
    `native_public_var::${nativeEnv.PUBLIC_VAR}`,
    `native_secret_length::${nativeEnv.SENSITIVE_VAR?.length ?? 'none'}`,
    `env_secret_length::${ENV.SENSITIVE_VAR?.length ?? 'none'}`,
    route.query.leak !== undefined ? `leaked::${ENV.SENSITIVE_VAR}` : '',
  ].join('\n');
});
</script>

<template>
  <pre>{{ data }}</pre>
</template>
