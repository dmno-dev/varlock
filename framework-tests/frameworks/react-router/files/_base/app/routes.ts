import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('api/env', 'routes/env.ts'),
  route('api/leak', 'routes/leak.ts'),
] satisfies RouteConfig;
