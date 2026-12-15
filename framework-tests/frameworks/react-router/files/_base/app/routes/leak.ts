import { ENV } from 'varlock/env';

// leak prevention must block this response
export function loader() {
  return new Response(`leaked::${ENV.SECRET_KEY}`);
}
