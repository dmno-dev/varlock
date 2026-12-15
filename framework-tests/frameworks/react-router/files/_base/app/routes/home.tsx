import { ENV } from 'varlock/env';

export function loader() {
  return { publicVar: ENV.PUBLIC_VAR, hasSecret: !!ENV.SECRET_KEY };
}

export default function Home({ loaderData }: { loaderData: ReturnType<typeof loader> }) {
  return (
    <main>
      <p>public-var:{loaderData.publicVar}</p>
      <p>{loaderData.hasSecret ? 'sensitive-var-available' : 'sensitive-var-missing'}</p>
    </main>
  );
}
