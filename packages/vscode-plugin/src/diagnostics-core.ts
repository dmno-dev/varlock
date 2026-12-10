import { isIP } from 'node:net';

import { autoCoerce } from '@env-spec/parser';

import type { LineDocument } from './document-lines';
import { DECORATORS_BY_NAME } from './intellisense-catalog';

const DECORATOR_PATTERN = /@([A-Za-z][\w-]*)(?:\([^)]*\)|=[^\s#]+)?/g;
const MAX_MATCHES_PATTERN_LENGTH = 200;
const INCOMPATIBLE_DECORATOR_PAIRS = [
  ['required', 'optional'],
  ['sensitive', 'public'],
] as const;

/**
 * Extract a regex pattern from a `regex("pattern", "flags")` call, a deprecated
 * `/pattern/flags` string (still interpreted at runtime), or a plain pattern.
 */
function extractRegexPattern(value: unknown): { pattern: string, flags: string } | undefined {
  if (typeof value !== 'string') return undefined;
  // regex("pattern") / regex('pattern', 'flags')
  const wrapped = value.match(/^regex\(\s*(["'])(.*?)\1\s*(?:,\s*(["'])([a-z]*)\3\s*)?\)$/s);
  if (wrapped) return { pattern: wrapped[2], flags: wrapped[4] ?? '' };
  // deprecated /pattern/flags string
  const regexLiteral = value.match(/^\/(.*)\/([dgimsuvy]*)$/s);
  if (regexLiteral) return { pattern: regexLiteral[1].replaceAll('\\/', '/'), flags: regexLiteral[2] };
  return { pattern: value, flags: '' };
}

export type TypeInfo = {
  name: string;
  args: Array<string>;
  options: Record<string, string | boolean>;
};

export type DecoratorOccurrence = {
  name: string;
  line: number;
  start: number;
  end: number;
  isFunctionCall: boolean;
};

export type CoreDiagnostic = {
  line: number;
  start: number;
  end: number;
  message: string;
};

export function stripInlineComment(value: string) {
  let quote: '"' | '\'' | '' = '';

  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }

    if (char === '"' || char === '\'') {
      quote = char;
      continue;
    }

    if (char === '#' && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trimEnd();
    }
  }

  return value.trim();
}

export function unquote(value: string) {
  if (
    (value.startsWith('"') && value.endsWith('"'))
    || (value.startsWith('\'') && value.endsWith('\''))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

export function isDynamicValue(value: string) {
  return /\$[A-Za-z_]/.test(value) || /^[A-Za-z][\w-]*\(/.test(value);
}

export function splitCommaSeparatedArgs(input: string) {
  const parts: Array<string> = [];
  let current = '';
  let quote: '"' | '\'' | '' = '';
  let depth = 0;

  for (const char of input) {
    if (quote) {
      current += char;
      if (char === quote) quote = '';
      continue;
    }

    if (char === '"' || char === '\'') {
      quote = char;
      current += char;
      continue;
    }

    if (char === '(' || char === '[') {
      depth += 1;
      current += char;
      continue;
    }

    if (char === ')' || char === ']') {
      depth = Math.max(depth - 1, 0);
      current += char;
      continue;
    }

    if (char === ',' && depth === 0) {
      const value = current.trim();
      if (value) parts.push(value);
      current = '';
      continue;
    }

    current += char;
  }

  const value = current.trim();
  if (value) parts.push(value);
  return parts;
}

export function splitEnumArgs(input: string) {
  return splitCommaSeparatedArgs(input)
    .map((value) => unquote(value).trim())
    .filter(Boolean);
}

/**
 * Members of an array literal that the schema parses as something other than a string,
 * which varlock's `allowedDomains` / `allowedProtocols` reject.
 *
 * Members are passed to the parser's own `autoCoerce` with their quotes still attached,
 * which is what `parseListOption` strips: a quoted `"true"` is never seen as the bare
 * literal, so it stays a string with no separate quoting check. Deferring to `autoCoerce`
 * rather than reimplementing which scalars convert also keeps the editor from disagreeing
 * with a load - `undefined` becomes a non-string, while `TRUE`, `00`, `1.0` and unsafe
 * integers stay strings.
 */
function findNonStringArrayMembers(rawValue: string | boolean | undefined) {
  if (typeof rawValue !== 'string') return [];
  const trimmedValue = rawValue.trim();
  if (!trimmedValue.startsWith('[') || !trimmedValue.endsWith(']')) return [];
  return splitCommaSeparatedArgs(trimmedValue.slice(1, -1))
    .map((member) => member.trim())
    .filter(Boolean)
    .filter((member) => typeof autoCoerce(member) !== 'string');
}

/** mirrors HOST_ENTRY_REGEX in varlock's UrlDataType - a hostname with an optional port */
const HOST_ENTRY_REGEX = /^(?:\[[0-9a-f:.]+\]|[^\s\\/?#@:[\]]+)(?::\d+)?$/i;

function parseListOption(value: string | boolean | undefined) {
  if (typeof value !== 'string') return [];
  const trimmedValue = value.trim();
  if (trimmedValue.startsWith('[') && trimmedValue.endsWith(']')) {
    return splitEnumArgs(trimmedValue.slice(1, -1));
  }
  return splitEnumArgs(trimmedValue);
}

function parseArrayOption(value: string | boolean | undefined) {
  if (typeof value !== 'string') return undefined;
  const trimmedValue = value.trim();
  if (!trimmedValue.startsWith('[') || !trimmedValue.endsWith(']')) return undefined;
  return splitEnumArgs(trimmedValue.slice(1, -1));
}

export function parseBooleanOption(value: string | boolean | undefined) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

export function parseTypeOptions(input: string, keepQuotedOption?: string) {
  return Object.fromEntries(
    splitCommaSeparatedArgs(input)
      .map((part) => {
        const separatorIndex = part.indexOf('=');
        if (separatorIndex < 0) return undefined;

        const key = part.slice(0, separatorIndex).trim();
        const rawValue = part.slice(separatorIndex + 1).trim();
        if (!key) return undefined;

        return [key, key === keepQuotedOption ? rawValue : unquote(rawValue)] as const;
      })
      .filter(Boolean) as Array<readonly [string, string]>,
  );
}

export function getPrecedingCommentBlock(document: LineDocument, lineNumber: number) {
  const lines: Array<string> = [];

  for (let line = lineNumber - 1; line >= 0; line -= 1) {
    const text = document.lineAt(line).text.trim();
    if (!text.startsWith('#')) break;
    lines.unshift(text);
  }

  return lines;
}

function getDecoratorCommentText(lineText: string) {
  const match = lineText.match(/^\s*#\s*(@.*)$/);
  if (!match) return undefined;

  const commentText = match[1];

  return stripInlineComment(commentText);
}

export function getTypeInfoFromPrecedingComments(document: LineDocument, lineNumber: number) {
  const commentBlock = getPrecedingCommentBlock(document, lineNumber);

  for (let index = commentBlock.length - 1; index >= 0; index -= 1) {
    const decoratorComment = getDecoratorCommentText(commentBlock[index]);
    if (!decoratorComment) continue;

    const match = decoratorComment.match(/@type=([A-Za-z][\w-]*)(?:\((.*)\))?/);
    if (!match) continue;

    if (match[1] === 'enum') {
      return {
        name: match[1],
        args: splitEnumArgs(match[2] ?? ''),
        options: {},
      } satisfies TypeInfo;
    }

    return {
      name: match[1],
      args: [],
      options: parseTypeOptions(match[2] ?? '', match[1] === 'email' ? 'allowedDomains' : undefined),
    } satisfies TypeInfo;
  }

  return undefined;
}

export function getDecoratorOccurrences(lineText: string, lineNumber: number) {
  const occurrences: Array<DecoratorOccurrence> = [];
  const decoratorComment = getDecoratorCommentText(lineText);
  if (!decoratorComment) return occurrences;
  const decoratorCommentStart = lineText.indexOf(decoratorComment);

  for (const match of decoratorComment.matchAll(DECORATOR_PATTERN)) {
    const name = match[1];
    const start = decoratorCommentStart + (match.index ?? 0);
    // Prefer text after `@name` over the regex capture: DECORATOR_PATTERN only
    // matches a closed `(...)` on the same line, so multiline `@initFoo(` would
    // otherwise look like a bare (non-repeatable) decorator.
    const afterName = decoratorComment.slice((match.index ?? 0) + name.length + 1);
    occurrences.push({
      name,
      line: lineNumber,
      start,
      end: start + match[0].length,
      isFunctionCall: afterName.startsWith('('),
    });
  }

  return occurrences;
}

export function createDecoratorDiagnostics(occurrences: Array<DecoratorOccurrence>) {
  const diagnostics: Array<CoreDiagnostic> = [];
  const seenCounts = new Map<string, number>();
  const reportedRanges = new Set<string>();

  for (const occurrence of occurrences) {
    const count = seenCounts.get(occurrence.name) ?? 0;
    seenCounts.set(occurrence.name, count + 1);

    const decorator = DECORATORS_BY_NAME[occurrence.name];
    const isRepeatableFunction = decorator?.isFunction ?? occurrence.isFunctionCall;
    if (!isRepeatableFunction && count >= 1) {
      diagnostics.push({
        line: occurrence.line,
        start: occurrence.start,
        end: occurrence.end,
        message: `@${occurrence.name} can only be used once in the same decorator block.`,
      });
    }
  }

  for (const [left, right] of INCOMPATIBLE_DECORATOR_PAIRS) {
    const conflicting = occurrences.filter((occurrence) => occurrence.name === left || occurrence.name === right);
    if (!conflicting.some((occurrence) => occurrence.name === left)) continue;
    if (!conflicting.some((occurrence) => occurrence.name === right)) continue;

    for (const occurrence of conflicting) {
      const rangeKey = `${occurrence.line}:${occurrence.start}:${occurrence.end}`;
      if (reportedRanges.has(rangeKey)) continue;
      reportedRanges.add(rangeKey);

      diagnostics.push({
        line: occurrence.line,
        start: occurrence.start,
        end: occurrence.end,
        message: `@${left} and @${right} cannot be used together.`,
      });
    }
  }

  return diagnostics;
}

function validateStringValue(value: string, options: TypeInfo['options']) {
  const allowEmpty = parseBooleanOption(options.allowEmpty);
  if (!allowEmpty && value.length === 0) return 'Value cannot be empty.';

  if (options.minLength && value.length < Number(options.minLength)) {
    return `Value must be at least ${options.minLength} characters long.`;
  }

  if (options.maxLength && value.length > Number(options.maxLength)) {
    return `Value must be at most ${options.maxLength} characters long.`;
  }

  if (options.isLength && value.length !== Number(options.isLength)) {
    return `Value must be exactly ${options.isLength} characters long.`;
  }

  if (typeof options.startsWith === 'string' && !value.startsWith(options.startsWith)) {
    return `Value must start with \`${options.startsWith}\`.`;
  }

  if (typeof options.endsWith === 'string' && !value.endsWith(options.endsWith)) {
    return `Value must end with \`${options.endsWith}\`.`;
  }

  if (typeof options.matches === 'string') {
    const extracted = extractRegexPattern(options.matches);
    if (!extracted?.pattern || extracted.pattern.length > MAX_MATCHES_PATTERN_LENGTH) return undefined;

    try {
      const regex = new RegExp(extracted.pattern, extracted.flags);
      if (!regex.test(value)) return `Value must match \`${options.matches}\`.`;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function validateNumberValue(value: string, options: TypeInfo['options']) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return 'Value must be a valid number.';

  if (options.min !== undefined && numericValue < Number(options.min)) {
    return `Value must be greater than or equal to ${options.min}.`;
  }

  if (options.max !== undefined && numericValue > Number(options.max)) {
    return `Value must be less than or equal to ${options.max}.`;
  }

  if (options.isInt === 'true' || options.isInt === true) {
    if (!Number.isInteger(numericValue)) return 'Value must be an integer.';
  }

  if (options.isDivisibleBy !== undefined && numericValue % Number(options.isDivisibleBy) !== 0) {
    return `Value must be divisible by ${options.isDivisibleBy}.`;
  }

  if (options.precision !== undefined) {
    const [, decimals = ''] = value.split('.');
    if (decimals.length > Number(options.precision)) {
      return `Value must have at most ${options.precision} decimal places.`;
    }
  }

  return undefined;
}

// mirrors `findAmbiguousUrlHost` in packages/varlock/src/env-graph/lib/data-types.ts
function findAmbiguousUrlHost(value: string, url: URL): string | undefined {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\s\x00-\x1f\x7f]/.test(value)) return 'URL must not contain whitespace or control characters when allowedDomains is set';
  if (value.includes('\\')) return 'URL must not contain backslashes when allowedDomains is set';
  const authority = value.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i)?.[1];
  if (authority === undefined) return 'URL must be written as `scheme://host` when allowedDomains is set';
  const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1);
  if (hostAndPort.startsWith('[')) return undefined;
  const host = hostAndPort.replace(/:\d*$/, '').toLowerCase();
  if (!host) return 'URL must be written as `scheme://host` when allowedDomains is set';
  if (host.includes('%')) return 'URL host must not be percent-encoded when allowedDomains is set';
  // eslint-disable-next-line no-control-regex -- the range is "anything outside ASCII"
  if (/[^\x00-\x7f]/.test(host)) {
    return `URL host must be written in ASCII when allowedDomains is set (use \`${url.hostname}\`)`;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) && host !== url.hostname) {
    return `URL host \`${host}\` must be written as a full IPv4 address (\`${url.hostname}\`) when allowedDomains is set`;
  }
  return undefined;
}

// mirrors `hasUrlScheme` in packages/varlock/src/env-graph/lib/data-types.ts: a valid port
// after the colon reads as `host:port` unless `allowedProtocols` names that scheme
function hasUrlScheme(value: string, allowedProtocols?: Array<string>) {
  const match = value.match(/^([a-z][a-z\d+.-]*):(?:(\d{1,5})(?=[/?#]|$))?/i);
  if (!match) return false;
  if (match[2] === undefined || Number(match[2]) > 65535) return true;
  const scheme = match[1].toLowerCase();
  return !!allowedProtocols?.some((p) => p.replace(/:$/, '').toLowerCase() === scheme);
}

function validateUrlValue(value: string, options: TypeInfo['options']) {
  const prependHttps = parseBooleanOption(options.prependHttps);
  const hasProtocol = /^[a-z][a-z\d+.-]*:/i.test(value);

  if (!prependHttps && !hasProtocol) {
    return 'URL must include a protocol unless prependHttps=true.';
  }

  const fullValue = prependHttps && !hasUrlScheme(value, parseArrayOption(options.allowedProtocols))
    ? `https://${value}` : value;

  try {
    const url = new URL(fullValue);
    const allowedDomains = parseListOption(options.allowedDomains);
    const allowedProtocols = parseArrayOption(options.allowedProtocols);

    const allowsAnyProtocol = typeof options.allowedProtocols === 'string'
      && unquote(options.allowedProtocols.trim()) === '*';
    if (options.allowedProtocols !== undefined && !allowsAnyProtocol) {
      if (!allowedProtocols) return '`allowedProtocols` must be an array of strings.';
      if (findNonStringArrayMembers(options.allowedProtocols).length) {
        return '`allowedProtocols` must be an array of strings.';
      }
      const normalizedProtocols = allowedProtocols
        .map((protocol) => protocol.replace(/:$/, '').toLowerCase());
      if (
        !normalizedProtocols.includes('*')
        && !normalizedProtocols.includes(url.protocol.replace(/:$/, '').toLowerCase())
      ) {
        return `URL protocol must be one of: ${normalizedProtocols.join(', ')}.`;
      }
    }

    // these mirror `UrlDataType` in packages/varlock/src/env-graph/lib/data-types.ts -
    // keep the two in step, since a diagnostic that disagrees with a load is worse than none
    const rawAllowedDomains = options.allowedDomains === undefined
      ? undefined : String(options.allowedDomains).trim();
    // runtime skips a falsy setting entirely, so an empty quoted string is "not set",
    // while an explicit empty array is an allowlist that can never match
    const allowedDomainsIsSet = rawAllowedDomains !== undefined
      && (rawAllowedDomains.startsWith('[') || unquote(rawAllowedDomains).trim() !== '');
    if (rawAllowedDomains !== undefined && allowedDomainsIsSet) {
      if (!rawAllowedDomains.startsWith('[') && rawAllowedDomains.includes(',')) {
        return '`allowedDomains` must be an array of strings.';
      }
      if (findNonStringArrayMembers(options.allowedDomains).length) {
        return '`allowedDomains` must be an array of strings.';
      }
      const normalizedDomains = allowedDomains.map((domain) => domain.trim().toLowerCase()).filter(Boolean);
      if (!normalizedDomains.length) {
        return '`allowedDomains` must not be empty.';
      }
      if (normalizedDomains.some((domain) => !HOST_ENTRY_REGEX.test(domain))) {
        return '`allowedDomains` entries must be a hostname with an optional port.';
      }
      const ambiguousHostError = findAmbiguousUrlHost(fullValue, url);
      if (ambiguousHostError) return `${ambiguousHostError}.`;
      const matchesAllowedDomain = (allowedDomain: string) => {
        try {
          const parsed = new URL(`${url.protocol}//${allowedDomain}`);
          return /:\d+$/.test(allowedDomain)
            ? parsed.host === url.host.toLowerCase()
            : parsed.hostname === url.hostname.toLowerCase();
        } catch {
          return false;
        }
      };
      if (!normalizedDomains.some(matchesAllowedDomain)) {
        return `URL host must be one of: ${normalizedDomains.join(', ')}.`;
      }
    }

    if (parseBooleanOption(options.noTrailingSlash) && value.split(/[?#]/)[0].endsWith('/')) {
      return 'URL must not have a trailing slash.';
    }
  } catch {
    return 'Value must be a valid URL.';
  }

  if (typeof options.matches === 'string' && options.matches.length > 0) {
    const extracted = extractRegexPattern(options.matches);
    if (!extracted?.pattern || extracted.pattern.length > MAX_MATCHES_PATTERN_LENGTH) return undefined;
    try {
      const regex = new RegExp(extracted.pattern, extracted.flags);
      if (!regex.test(value)) return `URL must match \`${options.matches}\`.`;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

const DOMAIN_LABEL_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;

function validateDomainValue(rawValue: string, options: TypeInfo['options']) {
  // mirror runtime coercion, which lowercases before validation when normalize=true
  const value = parseBooleanOption(options.normalize) ? rawValue.toLowerCase() : rawValue;
  if (value.includes('://') || value.includes('/')) {
    return 'Domain must not include a protocol or path (use @type=url for full URLs).';
  }
  if (value.includes(':')) return 'Domain must not include a port.';
  if (value.includes('@')) return 'Domain must not include an @ sign.';

  // a valid IPv4 address skips the domain structure checks (matches still applies below)
  if (!(parseBooleanOption(options.allowIp) && isIP(value) === 4)) {
    let domain = value;
    if (domain.startsWith('*.')) {
      if (!parseBooleanOption(options.allowWildcard)) {
        return 'Wildcard domains are not allowed unless allowWildcard=true.';
      }
      domain = domain.slice(2);
    }

    // the 253-char total limit (RFC 1035) counts the wildcard label too, so check `value`
    if (domain.length === 0 || value.length > 253) return 'Value must be a valid domain name.';
    const labels = domain.split('.');
    if (labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) {
      return 'Value must be a valid domain name.';
    }
    if (/^\d+$/.test(labels[labels.length - 1])) {
      return parseBooleanOption(options.allowIp)
        ? 'Value must be a valid domain name or IPv4 address.'
        : 'Value must be a domain name, not an IP address.';
    }
    if (labels.length < 2 && !parseBooleanOption(options.allowSingleLabel)) {
      return 'Domain must include at least two labels unless allowSingleLabel=true.';
    }
  }

  if (typeof options.matches === 'string' && options.matches.length > 0) {
    const extracted = extractRegexPattern(options.matches);
    if (!extracted?.pattern || extracted.pattern.length > MAX_MATCHES_PATTERN_LENGTH) return undefined;
    try {
      const regex = new RegExp(extracted.pattern, extracted.flags);
      if (!regex.test(value)) return `Domain must match \`${options.matches}\`.`;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

// these mirror `checkUrlStructure` and the strict url checks in
// packages/varlock/src/env-graph/lib/data-types.ts. They are warnings until the next major
const SPECIAL_URL_SCHEMES = ['http', 'https', 'ws', 'wss', 'ftp'];
const URL_SCHEME_WITH_AUTHORITY_REGEX = /^([a-z][a-z\d+.-]*):\/\//i;
const DEFAULT_URL_PROTOCOLS = ['http', 'https'];

function checkUrlStructure(value: string, url: URL, allowNoHost: boolean) {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\s\x00-\x1f\x7f]/.test(value)) return 'URL must not contain whitespace or control characters.';
  const schemeMatch = value.match(URL_SCHEME_WITH_AUTHORITY_REGEX);
  if (!schemeMatch) return 'URL must start with a scheme followed by `://` (for example `https://`).';
  const isSpecial = SPECIAL_URL_SCHEMES.includes(schemeMatch[1].toLowerCase());
  const rest = value.slice(schemeMatch[0].length);
  if (!rest) return 'URL is missing a host.';
  if (isSpecial && rest.includes('\\')) return 'URL must not contain backslashes.';
  const authority = rest.split(/[/?#]/)[0];
  const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1);
  if (hostAndPort.startsWith('[')) return undefined;
  const host = hostAndPort.replace(/:\d*$/, '').toLowerCase();
  if (!host) {
    if (isSpecial) return 'URL is missing a host.';
    return allowNoHost ? undefined : 'URL is missing a host (set `allowNoHost=true` to allow forms like `sqlite:///app.db`).';
  }
  if (!isSpecial) return undefined;
  if (host.includes('%')) return 'URL host must not contain percent-encoded characters.';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) && host !== url.hostname) {
    return `URL host \`${host}\` must be written as a full IPv4 address (\`${url.hostname}\`).`;
  }
  const labels = host.replace(/\.$/, '').split('.');
  if (labels.some((label) => !label || label.startsWith('-') || label.endsWith('-'))) {
    return `URL host \`${host}\` is not a valid hostname.`;
  }
  return undefined;
}

function getUrlValueWarning(value: string, options: TypeInfo['options']) {
  const prependHttps = parseBooleanOption(options.prependHttps);
  const fullValue = prependHttps && !hasUrlScheme(value, parseArrayOption(options.allowedProtocols))
    ? `https://${value}` : value;
  let url: URL;
  try {
    url = new URL(fullValue);
  } catch {
    return undefined;
  }
  const suffix = ' This will be an error in the next major version of varlock.';
  const structureIssue = checkUrlStructure(fullValue, url, parseBooleanOption(options.allowNoHost) === true);
  if (structureIssue) return structureIssue + suffix;
  const protocol = url.protocol.replace(/:$/, '').toLowerCase();
  if (options.allowedProtocols === undefined && !DEFAULT_URL_PROTOCOLS.includes(protocol)) {
    return `Only http and https URLs will be allowed by default in the next major version of varlock. Add \`allowedProtocols=[${protocol}]\`, or \`allowedProtocols="*"\` to allow any.`;
  }
  return undefined;
}

/**
 * Advisory checks that should show as warnings rather than errors. Only meaningful when
 * `validateStaticValue` found nothing.
 */
export function getStaticValueWarning(typeInfo: TypeInfo, value: string) {
  if (typeInfo.name === 'url') return getUrlValueWarning(value, typeInfo.options);
  return undefined;
}

// Mirrors the runtime `timeZone` validator in packages/varlock/src/env-graph/lib/data-types.ts.
let lowercaseTimeZoneLookup: Map<string, string> | undefined;
function checkTimeZoneName(value: string): string | undefined {
  if (/^[+-]\d/.test(value)) return 'Value must be an IANA time zone name, not a UTC offset.';
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return 'Value must be a known IANA time zone.';
  }
  if (resolved === value) return undefined;
  if (!lowercaseTimeZoneLookup) {
    const zones = (Intl as any).supportedValuesOf?.('timeZone') as Array<string> | undefined;
    lowercaseTimeZoneLookup = new Map((zones ?? []).map((zone) => [zone.toLowerCase(), zone]));
  }
  const correctCase = lowercaseTimeZoneLookup.get(value.toLowerCase())
    ?? (resolved.toLowerCase() === value.toLowerCase() ? resolved : undefined);
  if (correctCase) {
    return correctCase === value ? undefined : `Time zone names are case-sensitive, did you mean "${correctCase}"?`;
  }
  if (value.split('/').some((segment) => /^[a-z]/.test(segment))) {
    return `Time zone names are case-sensitive, "${value}" is miscased (it is an alias of "${resolved}").`;
  }
  return undefined;
}

// Mirrors the runtime email validator in packages/varlock/src/env-graph/lib/data-types.ts.
const EMAIL_REGEX = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
const EMAIL_DOMAIN_REGEX = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i;
function validateEmailValue(value: string, options: TypeInfo['options']) {
  if (!EMAIL_REGEX.test(value)) return 'Value must be a valid email address.';
  const raw = options.allowedDomains;
  if (raw === undefined || raw === 'undefined') return undefined;
  if (typeof raw !== 'string') return '`allowedDomains` must be a domain name or an array of strings.';
  const trimmed = raw.trim();
  const entries = trimmed.startsWith('[') && trimmed.endsWith(']')
    ? splitCommaSeparatedArgs(trimmed.slice(1, -1)) : [trimmed];
  // Leave resolver-valued options and members to runtime validation.
  if (entries.some((entry) => !entry.startsWith("'") && (isDynamicValue(entry) || /\$\{/.test(entry)))) return undefined;
  if (entries.some((entry) => typeof autoCoerce(entry) !== 'string')) {
    return '`allowedDomains` must be a domain name or an array of strings.';
  }
  if (!entries.length) return '`allowedDomains` must not be empty.';
  const domains = entries.map((entry) => unquote(entry).trim().toLowerCase());
  if (domains.some((domain) => domain.length > 253 || !EMAIL_DOMAIN_REGEX.test(domain))) {
    return '`allowedDomains` entries must be bare domain names.';
  }
  const domain = value.slice(value.lastIndexOf('@') + 1).toLowerCase();
  return domains.includes(domain) ? undefined : `Email domain is not in allowed list: ${domains.join(', ')}`;
}

/**
 * Mirrors runtime coercion trimming (packages/varlock/src/env-graph/lib/data-types.ts): every
 * type except `string` drops surrounding whitespace, and `string` does when `trim=true` is set.
 * Returns undefined for a value that coerces to empty, which the runtime treats as missing.
 */
export function normalizeStaticValue(typeInfo: TypeInfo, value: string) {
  if (typeInfo.name === 'string' && !parseBooleanOption(typeInfo.options.trim)) return value;
  const trimmed = value.trim();
  if (trimmed === '' && value !== '') return undefined;
  return trimmed;
}

export function validateStaticValue(typeInfo: TypeInfo, value: string) {
  switch (typeInfo.name) {
    case 'string':
      return validateStringValue(value, typeInfo.options);
    case 'number':
      return validateNumberValue(value, typeInfo.options);
    case 'boolean':
      return /^(true|false|1|0|yes|no|on|off)$/i.test(value)
        ? undefined
        : 'Value must be a boolean.';
    case 'email':
      return validateEmailValue(value, typeInfo.options);
    case 'url':
      return validateUrlValue(value, typeInfo.options);
    case 'domain':
      return validateDomainValue(value, typeInfo.options);
    case 'ip': {
      const version = Number(typeInfo.options.version);
      const detectedVersion = isIP(value);
      if (!detectedVersion) return 'Value must be a valid IPv4 or IPv6 address.';
      if ((version === 4 || version === 6) && detectedVersion !== version) {
        return `Value must be a valid IPv${version} address.`;
      }
      return undefined;
    }
    case 'port': {
      const numericValue = Number(value);
      if (!Number.isInteger(numericValue) || numericValue < 0 || numericValue > 65535) {
        return 'Value must be a valid port number.';
      }
      if (typeInfo.options.min !== undefined && numericValue < Number(typeInfo.options.min)) {
        return `Port must be greater than or equal to ${typeInfo.options.min}.`;
      }
      if (typeInfo.options.max !== undefined && numericValue > Number(typeInfo.options.max)) {
        return `Port must be less than or equal to ${typeInfo.options.max}.`;
      }
      return undefined;
    }
    case 'semver':
      return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)
        ? undefined
        : 'Value must be a valid semantic version.';
    case 'isoDate':
      return /^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+-Z]*)?$/.test(value) && !Number.isNaN(Date.parse(value))
        ? undefined
        : 'Value must be a valid ISO date.';
    case 'timeZone':
      return checkTimeZoneName(value);
    case 'uuid': {
      const version = typeInfo.options.version;
      const detectedVersion = /^[0-9a-f]{8}-[0-9a-f]{4}-([1-8])[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(value)?.[1];
      if (version !== undefined) {
        if (typeof version !== 'string' || !/^[1-8]$/.test(version)) return 'uuid `version` must be an integer from 1 to 8.';
        return detectedVersion === version ? undefined : `Value must be a valid UUIDv${version}.`;
      }
      const isNilOrMax = /^(?:0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i.test(value);
      return detectedVersion || isNilOrMax ? undefined : 'Value must be a valid UUID.';
    }
    case 'md5':
      return /^[0-9a-f]{32}$/i.test(value)
        ? undefined
        : 'Value must be a valid MD5 hash.';
    case 'enum':
      return typeInfo.args.includes(value)
        ? undefined
        : `Value must be one of: ${typeInfo.args.join(', ')}.`;
    default:
      return undefined;
  }
}
