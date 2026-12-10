import { createHash } from 'node:crypto';
import type { CiEnvInfo, DeploymentEnvironment } from '@varlock/ci-env-info';

/**
 * Comparable snapshot value for an env-derived builtin variable (`VARLOCK_*`).
 *
 * `null` represents an `undefined` resolved value (JSON-serializable). For
 * `VARLOCK_BRANCH`, `false` marks the non-CI local git fallback so drift checks
 * can distinguish "not in CI and no CI branch env var" from "in CI with no
 * branch" (`null`) or a CI branch name (`string`) without spawning `git`.
 */
export type BuiltinDriftValue = string | boolean | null;

/**
 * Truncated sha256 fingerprint of a {@link BuiltinDriftValue}. Hashing ensures
 * drift detection works even for builtins marked `@internal` or `@sensitive`
 * (such as `VARLOCK_BUILD_URL` or `VARLOCK_REPO`) without placing raw values in
 * `SerializedEnvGraph.builtinInputs`.
 */
export function hashBuiltinDriftValue(value: BuiltinDriftValue): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex').slice(0, 16);
}

/**
 * Detect if we're running in a test environment.
 * This check runs first, even before CI detection.
 */
export function detectTestEnvironment(env: Record<string, string | undefined>): boolean {
  return !!(
    env.NODE_ENV === 'test'
    || env.JEST_WORKER_ID
    || env.VITEST
    || env.VITEST_POOL_ID
  );
}

/**
 * Infer deployment environment from branch name.
 * Used when CI is detected but platform doesn't provide explicit environment.
 */
export function inferFromBranch(branch: string): DeploymentEnvironment {
  const lower = branch.toLowerCase();
  if (['main', 'master', 'production', 'prod'].includes(lower)) return 'production';
  if (['staging', 'stage', 'develop', 'dev'].includes(lower)) return 'staging';
  if (['qa', 'test'].includes(lower)) return 'test';
  return 'preview';
}

/**
 * Multi-tier environment detection strategy:
 * 1. Test environment detection (NODE_ENV=test, JEST_WORKER_ID, VITEST, etc.)
 * 2. Platform-provided environment (Vercel VERCEL_ENV, Netlify CONTEXT)
 * 3. Branch name inference (main/master -> production, staging/develop -> staging, others -> preview)
 * 4. Deployed in CI -> preview
 * 5. Not CI -> default to development
 */
export function inferVarlockEnv(ciEnv: CiEnvInfo, processEnv: Record<string, string | undefined>): {
  env: DeploymentEnvironment,
  /** true when nothing identified the environment and we fell back to a bare guess */
  isGuess: boolean,
} {
  // Tier 1: Test detection (runs first, even in CI)
  if (detectTestEnvironment(processEnv)) return { env: 'test', isGuess: false };

  // Tier 2: Platform-provided (Vercel, Netlify, etc.)
  if (ciEnv.environment) return { env: ciEnv.environment, isGuess: false };

  // Tier 3: Branch inference (when in CI with branch info)
  if (ciEnv.isCI && ciEnv.branch) return { env: inferFromBranch(ciEnv.branch), isGuess: false };

  // Tier 4: deployed in CI = preview
  if (ciEnv.isCI) return { env: 'preview', isGuess: true };

  // Tier 5: not CI, default to development
  return { env: 'development', isGuess: false };
}

/**
 * Compute the synchronous drift-comparison value for an env-derived builtin
 * variable. Returns `undefined` for builtins that do not depend on environment
 * variables (such as `VARLOCK_RUNTIME` and `VARLOCK_OS`, which inspect process
 * globals instead and can legitimately differ between a Bun CLI parent and a
 * Node child).
 */
export function getEnvDerivedBuiltinDriftValue(
  key: string,
  ciEnv: CiEnvInfo,
  processEnv: Record<string, string | undefined>,
): BuiltinDriftValue | undefined {
  switch (key) {
    case 'VARLOCK_ENV':
      return inferVarlockEnv(ciEnv, processEnv).env;
    case 'VARLOCK_IS_CI':
      return ciEnv.isCI;
    case 'VARLOCK_BRANCH':
      return ciEnv.branch ?? (ciEnv.isCI ? null : false);
    case 'VARLOCK_PR_NUMBER':
      return ciEnv.prNumber?.toString() ?? null;
    case 'VARLOCK_COMMIT_SHA':
      return ciEnv.commitSha ?? null;
    case 'VARLOCK_COMMIT_SHA_SHORT':
      return ciEnv.commitShaShort ?? null;
    case 'VARLOCK_PLATFORM':
      return ciEnv.name ?? null;
    case 'VARLOCK_BUILD_URL':
      return ciEnv.buildUrl ?? null;
    case 'VARLOCK_REPO':
      return ciEnv.fullRepoName ?? null;
    default:
      return undefined;
  }
}
