import { ENV } from 'varlock/env';

// Reads ENV while this module is first evaluated, before the entry module's own
// body runs. The client init globals must already be set by then.
let result: string;
try {
  result = `no-throw:${(ENV as any).LOAD_TIME_MISSING_KEY}`;
} catch (err) {
  result = `threw:${(err as Error).message}`;
}
export const LOAD_TIME_RESULT = result;
