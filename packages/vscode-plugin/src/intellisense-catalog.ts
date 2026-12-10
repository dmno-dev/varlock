/* eslint-disable no-template-curly-in-string */

export type DecoratorInfo = {
  name: string;
  scope: 'root' | 'item';
  summary: string;
  documentation: string;
  insertText: string;
  isFunction?: boolean;
  deprecated?: string;
};

export type DataTypeInfo = {
  name: string;
  summary: string;
  documentation: string;
  insertText?: string;
  optionSnippets?: Array<{
    name: string;
    insertText: string;
    documentation: string;
  }>;
};

function booleanChoiceSnippet(defaultValue: 'true' | 'false' = 'true') {
  return defaultValue === 'false' ? '${1|false,true|}' : '${1|true,false|}';
}

export type ResolverInfo = {
  name: string;
  summary: string;
  documentation: string;
  insertText: string;
};

export const ROOT_DECORATORS: Array<DecoratorInfo> = [
  {
    name: 'envFlag',
    scope: 'root',
    summary: 'Deprecated environment flag decorator.',
    documentation: 'Deprecated at v0.1. Use `@currentEnv=$APP_ENV` instead.',
    insertText: '@envFlag=${1:APP_ENV}',
    deprecated: 'Use @currentEnv instead.',
  },
  {
    name: 'currentEnv',
    scope: 'root',
    summary: 'Sets the env var reference used to select environment-specific files.',
    documentation: 'Usually used in `.env.schema`, for example `# @currentEnv=$APP_ENV`.',
    insertText: '@currentEnv=$${1:APP_ENV}',
  },
  {
    name: 'defaultRequired',
    scope: 'root',
    summary: 'Controls whether items default to required, optional, or inferred.',
    documentation: 'Valid values are `true`, `false`, or `infer`.',
    insertText: '@defaultRequired=${1|infer,true,false|}',
  },
  {
    name: 'defaultSensitive',
    scope: 'root',
    summary: 'Controls whether items default to sensitive.',
    documentation: 'Valid values are `true`, `false`, or `inferFromPrefix(PUBLIC_)`.',
    insertText: '@defaultSensitive=${1|true,false,inferFromPrefix(PUBLIC_)|}',
  },
  {
    name: 'disable',
    scope: 'root',
    summary: 'Disables the current file, optionally conditionally.',
    documentation: 'Can be set directly or with a boolean resolver like `forEnv(test)`.',
    insertText: `@disable=${booleanChoiceSnippet()}`,
  },
  {
    name: 'generateTsTypes',
    scope: 'root',
    summary: 'Generates TypeScript types from the schema.',
    documentation: [
      'Example: `# @generateTsTypes(path=./env.d.ts)`.',
      'Options: `exposeEnv` (`global` | `local` | `none`) controls where the coerced `ENV` object lives —',
      'use `local` (with a `.ts` path) for monorepos to avoid global augmentation clashes.',
      '`processEnv` / `importMetaEnv` (`strict` | `loose` | `none`) control global env augmentation.',
      '`filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    ].join(' '),
    insertText: '@generateTsTypes(path=${1:./env.d.ts})',
    isFunction: true,
  },
  {
    name: 'generatePythonEnv',
    scope: 'root',
    summary: 'Generates a Python env module (typed values + loader + SENSITIVE_KEYS) from the schema.',
    documentation: 'Example: `# @generatePythonEnv(path=./env.py)`. `filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    insertText: '@generatePythonEnv(path=${1:./env.py})',
    isFunction: true,
  },
  {
    name: 'generateRustEnv',
    scope: 'root',
    summary: 'Generates a Rust env module (struct + loader + SENSITIVE_KEYS) from the schema.',
    documentation: 'Example: `# @generateRustEnv(path=./src/env.rs)`. `filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    insertText: '@generateRustEnv(path=${1:./src/env.rs})',
    isFunction: true,
  },
  {
    name: 'generateGoEnv',
    scope: 'root',
    summary: 'Generates a Go env module (struct + Load() + SensitiveKeys) from the schema.',
    documentation: 'Example: `# @generateGoEnv(path=./env/env.go)`. The package name defaults to the output directory; override with `package=`. `filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    insertText: '@generateGoEnv(path=${1:./env/env.go})',
    isFunction: true,
  },
  {
    name: 'generatePhpEnv',
    scope: 'root',
    summary: 'Generates a PHP env module (class + load() + SENSITIVE_KEYS) from the schema.',
    documentation: 'Example: `# @generatePhpEnv(path=./Env.php)`. For Composer/PSR-4, set `namespace=` and/or `class=` (default: global `Env`). `filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    insertText: '@generatePhpEnv(path=${1:./Env.php})',
    isFunction: true,
  },
  {
    name: 'generateJavaEnv',
    scope: 'root',
    summary: 'Generates a Java env module (class + load() + SENSITIVE_KEYS) from the schema.',
    documentation: 'Example: `# @generateJavaEnv(path=./Env.java)`. Optional `package=` and `class=` (default: `Env`). Requires Jackson on the classpath. `filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    insertText: '@generateJavaEnv(path=${1:./Env.java})',
    isFunction: true,
  },
  {
    name: 'generateCsharpEnv',
    scope: 'root',
    summary: 'Generates a C# env module (class + Load() + SensitiveKeys) from the schema.',
    documentation: 'Example: `# @generateCsharpEnv(path=./Env.cs)`. Optional `namespace=` and `class=` (default: `Env`). Uses System.Text.Json (.NET 6+). `filter=` restricts output to a subset of items, using the same selectors as the CLI `--filter` flag (e.g. `filter=#billing`).',
    insertText: '@generateCsharpEnv(path=${1:./Env.cs})',
    isFunction: true,
  },
  {
    name: 'generateTypes',
    scope: 'root',
    summary: 'Deprecated — use @generateTsTypes (or a @generate*Env decorator).',
    documentation: 'Kept as a TypeScript-only alias. Example: `# @generateTypes(lang=ts, path=./env.d.ts)`.',
    insertText: '@generateTypes(lang=ts, path=${1:./env.d.ts})',
    isFunction: true,
    deprecated: 'use @generateTsTypes instead',
  },
  {
    name: 'import',
    scope: 'root',
    summary: 'Imports schema and values from another file or directory.',
    documentation: 'Takes a path as the first positional arg. Optional named args include `enabled`, `allowMissing`, and `pick`/`omit` to filter imported keys (globs supported).',
    insertText: '@import(${1:./.env.shared})',
    isFunction: true,
  },
  {
    name: 'plugin',
    scope: 'root',
    summary: 'Loads a plugin that can register decorators, types, and resolvers.',
    documentation: 'Use the package name or identifier as the first argument.',
    insertText: '@plugin(${1:@varlock/plugin-name})',
    isFunction: true,
  },
  {
    name: 'redact',
    scope: 'root',
    summary: 'Controls whether sensitive values are redacted from logs and output.',
    documentation: 'Boolean or options object (`@redact={console=true, stdout=true}`). Sensitive values are replaced with redacted output in console logs, and with `stdout=true` in everything written to stdout/stderr.',
    insertText: `@redact=${booleanChoiceSnippet()}`,
  },
  {
    name: 'redactLogs',
    scope: 'root',
    summary: 'Deprecated alias of @redact.',
    documentation: 'Deprecated. Use `@redact` instead.',
    insertText: `@redactLogs=${booleanChoiceSnippet()}`,
    deprecated: 'Use @redact instead.',
  },
  {
    name: 'preventLeaks',
    scope: 'root',
    summary: 'Controls whether outgoing responses are scanned for secret leaks.',
    documentation: 'Boolean decorator that enables leak-prevention checks.',
    insertText: `@preventLeaks=${booleanChoiceSnippet()}`,
  },
  {
    name: 'setValuesBulk',
    scope: 'root',
    summary: 'Injects many config values from a single data source.',
    documentation: 'Common usage: `# @setValuesBulk(opLoadEnvironment(env-id))`. Filter keys with `pick=[API_*]` (allowlist) or `omit=[LEGACY_*]` (denylist); globs supported.',
    insertText: '@setValuesBulk(${1:opLoadEnvironment(env-id)})',
    isFunction: true,
  },
  {
    name: 'auditIgnorePaths',
    scope: 'root',
    summary: 'Excludes directories from the audit code scanner.',
    documentation: 'A bare name matches any directory with that name wherever it appears; ./ ../ ~/ and absolute entries are paths to one specific directory. A path written without such a prefix, or resolving outside the scanned directory, is an error. Prefer ./ paths in a committed schema. Can be called multiple times - entries are merged additively.',
    insertText: '@auditIgnorePaths(${1:path})',
    isFunction: true,
  },
  {
    name: 'auditIgnoreKeys',
    scope: 'root',
    summary: 'Keys the audit code scanner should never report as missing from the schema.',
    documentation: 'For scanner false positives, such as `process.env.FOO` mentioned inside a string or a trailing comment. Entries are key names or simple globs (`LEGACY_*`). Can be called multiple times - entries are merged additively. To silence "unused in schema" for a declared item, use the @auditIgnore item decorator instead.',
    insertText: '@auditIgnoreKeys(${1:KEY})',
    isFunction: true,
  },
  {
    name: 'auditExtraPatterns',
    scope: 'root',
    summary: 'Adds project-specific regex patterns to the audit code scanner.',
    documentation: 'Each pattern is a regex() call or quoted /.../ literal; the first capture group is the env key. Add fileTypes=[tf, yaml] to apply the patterns in that call only to those file extensions (and to scan file types the built-in scanner skips). Can be called multiple times - patterns are merged additively.',
    insertText: '@auditExtraPatterns(${1:regex(\'\')})',
    isFunction: true,
  },
];

export const ITEM_DECORATORS: Array<DecoratorInfo> = [
  {
    name: 'required',
    scope: 'item',
    summary: 'Marks an item as required.',
    documentation: 'Equivalent to `@required=true`. Can also be driven by boolean resolvers like `forEnv(...)`.',
    insertText: '@required',
  },
  {
    name: 'optional',
    scope: 'item',
    summary: 'Marks an item as optional.',
    documentation: 'Equivalent to `@required=false`.',
    insertText: '@optional',
  },
  {
    name: 'sensitive',
    scope: 'item',
    summary: 'Marks an item as sensitive.',
    documentation: 'Sensitive items are redacted and treated as secrets.',
    insertText: '@sensitive',
  },
  {
    name: 'public',
    scope: 'item',
    summary: 'Marks an item as not sensitive.',
    documentation: 'Equivalent to `@sensitive=false`.',
    insertText: '@public',
  },
  {
    name: 'internal',
    scope: 'item',
    summary: 'Marks an item as used only internally by varlock, not by your application.',
    documentation: 'Internal items are still resolved and can be referenced by other items, but are excluded from injected env vars, the serialized graph blob, and generated types. Common use: a "secret zero" credential used only to fetch other secrets.',
    insertText: '@internal',
  },
  {
    name: 'type',
    scope: 'item',
    summary: 'Sets the item data type.',
    documentation: 'Accepts a data type name or configured type call like `string(minLength=5)`.',
    insertText: '@type=${1:string}',
  },
  {
    name: 'example',
    scope: 'item',
    summary: 'Adds an example value.',
    documentation: 'Use an example when the stored value should stay empty or secret.',
    insertText: '@example=${1:"example value"}',
  },
  {
    name: 'docsUrl',
    scope: 'item',
    summary: 'Deprecated single docs URL decorator.',
    documentation: 'Deprecated. Prefer `@docs(...)`, which supports multiple docs entries.',
    insertText: '@docsUrl=${1:https://example.com/docs}',
    deprecated: 'Use docs() instead.',
  },
  {
    name: 'docs',
    scope: 'item',
    summary: 'Attaches documentation URLs to an item.',
    documentation: 'Supports `@docs(url)` or `@docs("Label", url)` and may be used multiple times.',
    insertText: '@docs(${1:https://example.com/docs})',
    isFunction: true,
  },
  {
    name: 'tag',
    scope: 'item',
    summary: 'Attaches one or more tags to an item, for selection with filters.',
    documentation: 'Tags don\'t affect resolution or validation; select tagged items with `--filter="#tagname"` on `varlock load`/`run`, or `filter=#tagname` on `@generate*` decorators. Accepts multiple tags per call and may be used multiple times — tags accumulate. Tag names must start with a letter or number, followed by letters, numbers, `_`, or `-`.',
    insertText: '@tag(${1:tagname})',
    isFunction: true,
  },
  {
    name: 'icon',
    scope: 'item',
    summary: 'Attaches an icon identifier to an item.',
    documentation: 'Useful for generated docs and UI surfaces that show schema metadata.',
    insertText: '@icon=${1:mdi:key}',
  },
  {
    name: 'auditIgnore',
    scope: 'item',
    summary: 'Suppresses "unused in schema" warnings from varlock audit.',
    documentation: 'Use on items consumed only by external tools that won\'t appear in your application code.',
    insertText: '@auditIgnore',
  },
];

export const DATA_TYPES: Array<DataTypeInfo> = [
  {
    name: 'string',
    summary: 'String value with optional length, casing, and pattern settings.',
    documentation: 'Example: `@type=string(minLength=5, startsWith=pk-)`.',
    insertText: 'string',
    optionSnippets: [
      { name: 'minLength', insertText: 'minLength=${1:1}', documentation: 'Minimum allowed string length.' },
      { name: 'maxLength', insertText: 'maxLength=${1:255}', documentation: 'Maximum allowed string length.' },
      { name: 'isLength', insertText: 'isLength=${1:32}', documentation: 'Exact required string length.' },
      { name: 'startsWith', insertText: 'startsWith=${1:prefix-}', documentation: 'Required starting substring.' },
      { name: 'endsWith', insertText: 'endsWith=${1:-suffix}', documentation: 'Required ending substring.' },
      { name: 'matches', insertText: 'matches=${1:regex("^[A-Z0-9_]+$")}', documentation: 'Regular expression the value must match, as a regex() call.' },
      { name: 'toUpperCase', insertText: `toUpperCase=${booleanChoiceSnippet()}`, documentation: 'Coerce the final value to uppercase.' },
      { name: 'toLowerCase', insertText: `toLowerCase=${booleanChoiceSnippet()}`, documentation: 'Coerce the final value to lowercase.' },
      { name: 'allowEmpty', insertText: `allowEmpty=${booleanChoiceSnippet()}`, documentation: 'Allow empty string values.' },
    ],
  },
  {
    name: 'number',
    summary: 'Number with min/max, precision, and divisibility options.',
    documentation: 'Example: `@type=number(min=0, max=100, precision=1)`.',
    insertText: 'number',
    optionSnippets: [
      { name: 'min', insertText: 'min=${1:0}', documentation: 'Minimum allowed number.' },
      { name: 'max', insertText: 'max=${1:100}', documentation: 'Maximum allowed number.' },
      { name: 'coerceToMinMaxRange', insertText: `coerceToMinMaxRange=${booleanChoiceSnippet()}`, documentation: 'Clamp values into the allowed min/max range.' },
      { name: 'isDivisibleBy', insertText: 'isDivisibleBy=${1:1}', documentation: 'Require divisibility by the given number.' },
      { name: 'isInt', insertText: `isInt=${booleanChoiceSnippet()}`, documentation: 'Require integer values.' },
      { name: 'precision', insertText: 'precision=${1:2}', documentation: 'Allowed decimal precision for non-integers.' },
    ],
  },
  {
    name: 'boolean',
    summary: 'Boolean value.',
    documentation: 'Accepts common truthy and falsy string values during coercion.',
    insertText: 'boolean',
  },
  {
    name: 'url',
    summary: 'URL with optional HTTPS prepending, protocol and domain checks, trailing-slash enforcement, and regex matching.',
    documentation: 'Example: `@type=url(prependHttps=true)`.',
    insertText: 'url',
    optionSnippets: [
      { name: 'prependHttps', insertText: `prependHttps=${booleanChoiceSnippet()}`, documentation: 'Automatically add `https://` when missing.' },
      { name: 'allowedProtocols', insertText: 'allowedProtocols=[${1:http}, ${2:https}]', documentation: 'Allowed protocols. Defaults to `http` and `https`; use `"*"` to allow any.' },
      { name: 'allowNoHost', insertText: `allowNoHost=${booleanChoiceSnippet()}`, documentation: 'Allow URLs with no host, like `sqlite:///app.db` or `file:///etc/hosts`.' },
      { name: 'allowedDomains', insertText: 'allowedDomains=[${1:example.com}]', documentation: 'Restrict the URL host to an allowed list. Matched in full, not as substrings. An entry without a port allows any port; add one to pin it. Each entry is a hostname with an optional port, with no scheme, path, or credentials. A bare string is a single host.' },
      { name: 'allowPublicPassword', insertText: `allowPublicPassword=${booleanChoiceSnippet()}`, documentation: 'Do not warn when the URL has a password and the item is not sensitive, for a password meant to be public (like a local dev database).' },
      { name: 'noTrailingSlash', insertText: `noTrailingSlash=${booleanChoiceSnippet()}`, documentation: 'Disallow a trailing slash on the URL, so the value is safe to concatenate onto. A root `/` counts.' },
      { name: 'matches', insertText: 'matches=${1:regex("pattern")}', documentation: 'A regular expression that the full URL must match, as a regex() call.' },
    ],
  },
  {
    name: 'domain',
    summary: 'Bare domain name (hostname) with no protocol, port, or path.',
    documentation: 'Example: `@type=domain` or `@type=domain(allowWildcard=true)`.',
    insertText: 'domain',
    optionSnippets: [
      { name: 'allowWildcard', insertText: `allowWildcard=${booleanChoiceSnippet()}`, documentation: 'Allow a leading wildcard label, e.g. `*.example.com`.' },
      { name: 'allowSingleLabel', insertText: `allowSingleLabel=${booleanChoiceSnippet()}`, documentation: 'Allow single-label hostnames like `localhost`.' },
      { name: 'allowIp', insertText: `allowIp=${booleanChoiceSnippet()}`, documentation: 'Also accept an IPv4 address (useful for HOST-style vars like `DB_HOST`).' },
      { name: 'allowIpV6', insertText: `allowIpV6=${booleanChoiceSnippet()}`, documentation: 'Also accept an IPv6 address, bracketed (`[::1]`) or bare (`::1`).' },
      { name: 'normalize', insertText: `normalize=${booleanChoiceSnippet()}`, documentation: 'Lowercase the domain before validation.' },
      { name: 'matches', insertText: 'matches=${1:regex("pattern")}', documentation: 'A regular expression that the domain must match, as a regex() call.' },
    ],
  },
  {
    name: 'simpleObject',
    summary: 'JSON-like object value.',
    documentation: 'Coerces plain objects or JSON strings into objects.',
    insertText: 'simpleObject',
  },
  {
    name: 'enum',
    summary: 'Restricted value list.',
    documentation: 'Requires explicit options, for example `@type=enum(dev, preview, prod)`.',
    insertText: 'enum(${1:development}, ${2:preview}, ${3:production})',
  },
  {
    name: 'array',
    summary: 'Array of values, each validated with an element type.',
    documentation: 'Example: `@type=array(email)` or `@type=array(enum(dev, staging, prod))`. Element type options go in a nested call: `array(email(normalize=true))`. Values can be native literals (`[a, b]`), JSON arrays, or separator-joined strings (default `,`).',
    insertText: 'array(${1|string,email,number,boolean,url,port,uuid|})',
    optionSnippets: [
      { name: 'minLength', insertText: 'minLength=${1:1}', documentation: 'Minimum number of elements (default 1; set 0 to allow an empty array).' },
      { name: 'maxLength', insertText: 'maxLength=${1:10}', documentation: 'Maximum number of elements.' },
      { name: 'isLength', insertText: 'isLength=${1:2}', documentation: 'Exact number of elements.' },
      { name: 'unique', insertText: 'unique=true', documentation: 'Reject duplicate elements.' },
      { name: 'separator', insertText: 'separator=${1:","}', documentation: 'Separator used to split string input and join output (default ",").' },
      { name: 'format', insertText: 'format=${1|separator,json|}', documentation: 'How the value serializes back into process.env (default separator-joined; json emits a JSON array).' },
    ],
  },
  {
    name: 'record',
    summary: 'Object (keyed record) with typed values and optional key validation.',
    documentation: 'Example: `@type=record(url)` validates every value as a url; `@type=record(url, keyType=enum(us, eu))` also restricts keys. Bare `@type=record` accepts any object. Values can be native literals (`{k=v}`) or JSON objects; serializes to process.env as JSON.',
    insertText: 'record(${1|string,url,number,boolean|})',
    optionSnippets: [
      { name: 'keyType', insertText: 'keyType=${1:enum(a, b)}', documentation: 'Type used to validate each key (e.g. enum, string(matches=...)).' },
      { name: 'entriesMinLength', insertText: 'entriesMinLength=${1:1}', documentation: 'Minimum number of entries (default 1; set 0 to allow an empty object).' },
      { name: 'entriesMaxLength', insertText: 'entriesMaxLength=${1:10}', documentation: 'Maximum number of entries.' },
      { name: 'entriesIsLength', insertText: 'entriesIsLength=${1:2}', documentation: 'Exact number of entries.' },
    ],
  },
  {
    name: 'email',
    summary: 'Email address.',
    documentation: 'Example: `@type=email(allowedDomains=[example.com], normalize=true)`.',
    insertText: 'email',
    optionSnippets: [
      { name: 'normalize', insertText: `normalize=${booleanChoiceSnippet()}`, documentation: 'Lowercase the email before validation.' },
      { name: 'allowedDomains', insertText: 'allowedDomains=[${1:example.com}]', documentation: 'Restrict the part after `@` to one or more domains. Matches are exact and case-insensitive; list subdomains separately.' },
    ],
  },
  {
    name: 'ip',
    summary: 'IPv4 or IPv6 address.',
    documentation: 'Example: `@type=ip(version=4, normalize=true)`.',
    insertText: 'ip',
    optionSnippets: [
      { name: 'version', insertText: 'version=${1|4,6|}', documentation: 'Restrict to IPv4 or IPv6.' },
      { name: 'normalize', insertText: `normalize=${booleanChoiceSnippet()}`, documentation: 'Normalize the value before validation.' },
    ],
  },
  {
    name: 'port',
    summary: 'Port number between 0 and 65535.',
    documentation: 'Example: `@type=port(min=1024, max=9999)`.',
    insertText: 'port',
    optionSnippets: [
      { name: 'min', insertText: 'min=${1:1024}', documentation: 'Minimum allowed port.' },
      { name: 'max', insertText: 'max=${1:9999}', documentation: 'Maximum allowed port.' },
    ],
  },
  {
    name: 'semver',
    summary: 'Semantic version string.',
    documentation: 'Validates standard semver values like `1.2.3`.',
    insertText: 'semver',
  },
  {
    name: 'isoDate',
    summary: 'ISO 8601 date string.',
    documentation: 'Supports date strings with optional time and milliseconds.',
    insertText: 'isoDate',
  },
  {
    name: 'timeZone',
    summary: 'IANA time zone name.',
    documentation: 'Validates names like `Europe/Madrid` or `UTC` against the runtime time zone database.',
    insertText: 'timeZone',
  },
  {
    name: 'uuid',
    summary: 'UUID string.',
    documentation: 'Validates RFC 9562 UUIDs (v1-v8, NIL, MAX). Example: `@type=uuid(version=7)`.',
    insertText: 'uuid',
    optionSnippets: [{ name: 'version', insertText: 'version=${1|1,2,3,4,5,6,7,8|}', documentation: 'Restrict to a single UUID version.' }],
  },
  {
    name: 'md5',
    summary: 'MD5 hash string.',
    documentation: 'Validates 32-character hexadecimal MD5 values.',
    insertText: 'md5',
  },
];

export const RESOLVERS: Array<ResolverInfo> = [
  {
    name: 'concat',
    summary: 'Concatenates multiple values into one string.',
    documentation: 'Equivalent to string expansion with multiple segments.',
    insertText: 'concat(${1:"prefix-"}, ${2:$$OTHER})',
  },
  {
    name: 'fallback',
    summary: 'Returns the first non-empty value.',
    documentation: 'Useful for layered defaults and optional sources.',
    insertText: 'fallback(${1:$$PRIMARY}, ${2:$$SECONDARY}, ${3:"default"})',
  },
  {
    name: 'exec',
    summary: 'Executes a command and uses stdout as the value.',
    documentation: 'Trailing newlines are trimmed automatically.',
    insertText: 'exec(`${1:command}`)',
  },
  {
    name: 'ref',
    summary: 'References another config item.',
    documentation: 'Usually you can use `$ITEM` directly, but `ref()` is useful when composing functions.',
    insertText: 'ref(${1:"OTHER_KEY"})',
  },
  {
    name: 'regex',
    summary: 'Creates a regular expression for use inside other functions.',
    documentation: 'The one way to write a pattern: `regex("pattern", "flags")`. The pattern is a quoted string with no surrounding slashes, and flags are an optional second argument - e.g. `matches=regex("^[0-9a-f]{7,40}$", "i")`. Bare `/pattern/` strings are deprecated.',
    insertText: 'regex(${1:"^dev.*"})',
  },
  {
    name: 'remap',
    summary: 'Maps one value to another based on match rules.',
    documentation: 'Use key/value remapping pairs after the source value.',
    insertText: 'remap(${1:$$SOURCE}, ${2:production}=${3:"main"})',
  },
  {
    name: 'forEnv',
    summary: 'Resolves to true when the current environment matches.',
    documentation: 'Requires `@currentEnv` to be set in the schema.',
    insertText: 'forEnv(${1:development})',
  },
  {
    name: 'eq',
    summary: 'Checks whether two values are equal.',
    documentation: 'Returns a boolean.',
    insertText: 'eq(${1:$$LEFT}, ${2:"value"})',
  },
  {
    name: 'if',
    summary: 'Returns different values based on a boolean condition.',
    documentation: 'Supports boolean-only usage or explicit true/false values.',
    insertText: 'if(${1:eq($$ENV, "prod")}, ${2:"https://api.example.com"}, ${3:"https://staging-api.example.com"})',
  },
  {
    name: 'not',
    summary: 'Negates a value.',
    documentation: 'Falsy values become `true`, truthy values become `false`.',
    insertText: 'not(${1:forEnv(production)})',
  },
  {
    name: 'and',
    summary: 'Resolves to true when all arguments are truthy.',
    documentation: 'Takes two or more arguments. Stops at the first falsy argument, so later function calls do not run (referenced items still resolve).',
    insertText: 'and(${1:$$FLAG_A}, ${2:$$FLAG_B})',
  },
  {
    name: 'or',
    summary: 'Resolves to true when any argument is truthy.',
    documentation: 'Takes two or more arguments. Stops at the first truthy argument, so later function calls do not run (referenced items still resolve).',
    insertText: 'or(${1:$$FLAG_A}, ${2:$$FLAG_B})',
  },
  {
    name: 'isEmpty',
    summary: 'Checks whether a value is undefined or empty.',
    documentation: 'Useful for conditionals and optional env values.',
    insertText: 'isEmpty(${1:$$OPTIONAL_KEY})',
  },
  {
    name: 'domainFromUrl',
    summary: 'Extracts the domain (host) from a URL.',
    documentation: 'Drops the protocol, credentials, port, path, and query - `https://api.example.com/v1` becomes `api.example.com`.',
    insertText: 'domainFromUrl(${1:$$URL_KEY})',
  },
  {
    name: 'jsonKey',
    summary: 'Reads one key out of a JSON value.',
    documentation: 'Takes JSON text (or a resolver that produces it) and a dot-separated path, e.g. `jsonKey($CREDS, "db.host")`. An exact top-level key wins over a dot path. Object and array results come back as JSON text.',
    insertText: 'jsonKey(${1:$$JSON_KEY}, "${2:key}")',
  },
  {
    name: 'generateOtp',
    summary: 'Generates a time-based one-time password (TOTP) code.',
    documentation: 'Takes the base32 seed or an `otpauth://totp/...` URI. Options: `digits`, `period` (seconds), `algorithm`, `encoding`.',
    insertText: 'generateOtp(${1:$$TOTP_SECRET})',
  },
  {
    name: 'inferFromPrefix',
    summary: 'Special helper for `@defaultSensitive`.',
    documentation: 'Used as `@defaultSensitive=inferFromPrefix(PUBLIC_)`.',
    insertText: 'inferFromPrefix(${1:PUBLIC_})',
  },
];

export const DECORATORS_BY_NAME = Object.fromEntries(
  [...ROOT_DECORATORS, ...ITEM_DECORATORS].map((decorator) => [decorator.name, decorator]),
) as Record<string, DecoratorInfo>;
