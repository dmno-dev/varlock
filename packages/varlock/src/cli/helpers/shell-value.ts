/**
 * Formats a string value for safe use in a shell export statement.
 * Uses single-quoted strings to prevent shell injection via backticks, `$`, etc.
 * Single quotes within the value are escaped using the `'\''` sequence.
 */
export function formatShellValue(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Formats a string value for a dotenv (`--format env`) line.
 *
 * Single quotes are used whenever possible, since single-quoted values are taken literally by
 * varlock, Docker Compose, and most other dotenv readers (no `$VAR` expansion, no escapes).
 * Values containing a single quote or a newline cannot be single-quoted, so they fall back to
 * double quotes with `"`, newlines, and `$` escaped (`$` as `\$`, so `$VAR` is not expanded).
 */
export function formatEnvFileValue(value: string): string {
  if (!value.includes("'") && !value.includes('\n')) return `'${value}'`;
  const escaped = value
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('$', '\\$');
  return `"${escaped}"`;
}
