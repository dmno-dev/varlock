import { describe, expect, it } from 'vitest';

import { createLineDocument } from '../src/document-lines';
import {
  createDecoratorDiagnostics,
  getDecoratorOccurrences,
  getTypeInfoFromPrecedingComments,
  normalizeStaticValue,
  validateStaticValue,
  getStaticValueWarning,
} from '../src/diagnostics-core';

describe('diagnostics-core', () => {
  it('trims static values the same way runtime coercion does', () => {
    const url = { name: 'url', args: [], options: {} };
    expect(normalizeStaticValue(url, ' https://example.com ')).toBe('https://example.com');
    expect(normalizeStaticValue(url, '   ')).toBeUndefined();
    expect(normalizeStaticValue({ name: 'string', args: [], options: {} }, ' abc ')).toBe(' abc ');
    expect(normalizeStaticValue({ name: 'string', args: [], options: { trim: 'true' } }, ' abc ')).toBe('abc');
    expect(normalizeStaticValue({ name: 'string', args: [], options: {} }, '')).toBe('');
  });

  it('flags duplicate single-use decorators but not repeatable function decorators', () => {
    const duplicates = createDecoratorDiagnostics([
      ...getDecoratorOccurrences('# @required @required', 0),
      ...getDecoratorOccurrences('# @docs(https://a.com) @docs(https://b.com)', 1),
      ...getDecoratorOccurrences('# @initOp(allowAppAuth=true) @initOp(token=$OP_TOKEN)', 2),
    ]);

    expect(duplicates.map((diagnostic) => diagnostic.message)).toContain(
      '@required can only be used once in the same decorator block.',
    );
    expect(
      duplicates.some((diagnostic) => diagnostic.message.includes('@docs')),
    ).toBe(false);
    expect(
      duplicates.some((diagnostic) => diagnostic.message.includes('@initOp')),
    ).toBe(false);
  });

  // Plugin inits (@initInfisical, @initOp, etc.) are not in the intellisense
  // catalog, so repeatability depends on detecting `@name(` even when `)` is
  // on a later line. One representative covers all of them.
  it('treats multiline open-paren decorator calls as function calls', () => {
    expect(getDecoratorOccurrences('# @initInfisical(', 0)).toEqual([
      {
        name: 'initInfisical',
        line: 0,
        start: 2,
        end: 16,
        isFunctionCall: true,
      },
    ]);

    const diagnostics = createDecoratorDiagnostics([
      ...getDecoratorOccurrences('# @initInfisical(', 0),
      ...getDecoratorOccurrences('# @initInfisical(', 1),
    ]);
    expect(
      diagnostics.some((diagnostic) => diagnostic.message.includes('@initInfisical')),
    ).toBe(false);
  });

  it('flags incompatible decorator pairs inline', () => {
    const diagnostics = createDecoratorDiagnostics(
      getDecoratorOccurrences('# @required @optional @sensitive @public', 0),
    );

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      '@required and @optional cannot be used together.',
    );
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      '@sensitive and @public cannot be used together.',
    );
  });

  it('ignores decorator-like text inside regular comments', () => {
    const diagnostics = createDecoratorDiagnostics(
      getDecoratorOccurrences('# this @required mention is just documentation', 0),
    );

    expect(diagnostics).toEqual([]);
  });

  it('ignores decorator-like text inside post-comments on decorator lines', () => {
    const diagnostics = createDecoratorDiagnostics(
      getDecoratorOccurrences('# @required # this @optional is commented', 0),
    );

    expect(diagnostics).toEqual([]);
  });

  it('matches parser behavior for leading @word comments', () => {
    expect(getDecoratorOccurrences('# @todo: revisit this later', 0)).toEqual([
      {
        name: 'todo',
        line: 0,
        start: 2,
        end: 7,
        isFunctionCall: false,
      },
    ]);
    expect(getDecoratorOccurrences('# @see docs for details', 0)).toEqual([
      {
        name: 'see',
        line: 0,
        start: 2,
        end: 6,
        isFunctionCall: false,
      },
    ]);
  });

  it('reads type info from the comment block above an item', () => {
    const document = createLineDocument([
      '# @required @type=url(prependHttps=true, allowedDomains="example.com,api.example.com", allowedProtocols=[http, https])',
      'API_URL=example.com',
    ]);

    expect(getTypeInfoFromPrecedingComments(document, 1)).toEqual({
      name: 'url',
      args: [],
      options: {
        prependHttps: 'true',
        allowedDomains: 'example.com,api.example.com',
        allowedProtocols: '[http, https]',
      },
    });
  });

  it.each([
    ['[example.org, Example.COM]', 'User@EXAMPLE.COM', undefined],
    ['"example.com"', 'User@example.com', undefined],
    ['[example.com]', '"name@other.example"@example.com', undefined],
    ['[example.com]', 'User@sub.example.com', 'Email domain is not in allowed list: example.com'],
    ['[example.com]', 'User@@example.com', 'Value must be a valid email address.'],
    ['[]', 'User@example.com', '`allowedDomains` must not be empty.'],
    ['[example.com, true]', 'User@example.com', '`allowedDomains` must be a domain name or an array of strings.'],
    ['"[example.com]"', 'User@example.com', '`allowedDomains` entries must be bare domain names.'],
    ['["*.example.com"]', 'User@example.com', '`allowedDomains` entries must be bare domain names.'],
    ['$EMAIL_DOMAIN', 'User@example.com', undefined],
    ['[example.org, $EMAIL_DOMAIN]', 'User@example.com', undefined],
  ])('validates email with allowedDomains=%s and value %s', (allowedDomains, value, expected) => {
    const document = createLineDocument([
      `# @type=email(allowedDomains=${allowedDomains})`,
      `MY_EMAIL=${value}`,
    ]);
    const typeInfo = getTypeInfoFromPrecedingComments(document, 1)!;
    expect(validateStaticValue(typeInfo, value)).toBe(expected);
  });

  it('ignores type info inside regular comments above an item', () => {
    const document = createLineDocument([
      '# mention @type=url(prependHttps=true) in docs only',
      'API_URL=example.com',
    ]);

    expect(getTypeInfoFromPrecedingComments(document, 1)).toBeUndefined();
  });

  it('ignores type info inside post-comments on decorator lines', () => {
    const document = createLineDocument([
      '# @required # @type=url(prependHttps=true)',
      'API_URL=example.com',
    ]);

    expect(getTypeInfoFromPrecedingComments(document, 1)).toBeUndefined();
  });

  it('validates enum values against the decorator list', () => {
    const typeInfo = {
      name: 'enum',
      args: ['prod', 'dev'],
      options: {},
    };

    expect(validateStaticValue(typeInfo, 'prod')).toBeUndefined();
    expect(validateStaticValue(typeInfo, 'staging')).toBe('Value must be one of: prod, dev.');
  });

  it('validates prependHttps url behavior', () => {
    expect(
      validateStaticValue(
        {
          name: 'url',
          args: [],
          options: { prependHttps: 'true' },
        },
        'https://example.com',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        {
          name: 'url',
          args: [],
          options: { prependHttps: 'true' },
        },
        'example.com',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        {
          name: 'url',
          args: [],
          options: {},
        },
        'example.com',
      ),
    ).toBe('URL must include a protocol unless prependHttps=true.');
  });

  it('warns on values new URL() accepts but are not usable URLs', () => {
    const urlType = (options: Record<string, string> = {}) => ({ name: 'url', args: [], options });
    const next = ' This will be an error in the next major version of varlock.';
    expect(validateStaticValue(urlType(), 'SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8')).toBeUndefined();
    expect(getStaticValueWarning(urlType(), 'SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8'))
      .toBe(`URL must start with a scheme followed by \`://\` (for example \`https://\`).${next}`);
    expect(getStaticValueWarning(urlType(), 'https:///example.com')).toBe(`URL is missing a host.${next}`);
    expect(getStaticValueWarning(urlType(), 'http://0x7f.1'))
      .toBe(`URL host \`0x7f.1\` must be written as a full IPv4 address (\`127.0.0.1\`).${next}`);
    expect(getStaticValueWarning(urlType(), 'https://a..b')).toBe(`URL host \`a..b\` is not a valid hostname.${next}`);
    expect(getStaticValueWarning(urlType(), 'https://example.com/a b'))
      .toBe(`URL must not contain whitespace or control characters.${next}`);
    expect(getStaticValueWarning(urlType({ allowedProtocols: '*' }), 'sqlite:///app.db')).toContain('allowNoHost=true');
    expect(getStaticValueWarning(urlType({ allowedProtocols: '*', allowNoHost: 'true' }), 'sqlite:///app.db')).toBeUndefined();
    expect(getStaticValueWarning(urlType({ prependHttps: 'true' }), 'localhost:3000')).toBeUndefined();
    expect(getStaticValueWarning(urlType(), 'https://example.com')).toBeUndefined();
  });

  it('warns on non-http protocols unless allowedProtocols is set', () => {
    const urlType = (options: Record<string, string> = {}) => ({ name: 'url', args: [], options });
    expect(getStaticValueWarning(urlType(), 'postgres://localhost/db')).toContain('allowedProtocols=[postgres]');
    expect(getStaticValueWarning(urlType({ allowedProtocols: '[postgres]' }), 'postgres://localhost/db')).toBeUndefined();
    expect(validateStaticValue(urlType({ allowedProtocols: '*' }), 'postgres://localhost/db')).toBeUndefined();
    expect(validateStaticValue(urlType({ allowedProtocols: '[http, "*"]' }), 'postgres://localhost/db')).toBeUndefined();
  });

  it('prepends https:// to host:port values with prependHttps', () => {
    const urlType = { name: 'url', args: [], options: { prependHttps: 'true', allowedDomains: '[localhost]' } };
    expect(validateStaticValue(urlType, 'localhost:3000')).toBeUndefined();
    expect(validateStaticValue(
      { name: 'url', args: [], options: { prependHttps: 'true', allowedProtocols: '[tel]' } },
      'tel:123456789',
    )).toBeUndefined();
    expect(validateStaticValue(
      { name: 'url', args: [], options: { prependHttps: 'true', allowedProtocols: '[urn]' } },
      'urn:123',
    )).toBeUndefined();
  });

  it('rejects allowlisted URLs whose host other parsers may read differently', () => {
    const urlType = { name: 'url', args: [], options: { allowedDomains: '[example.com]' } };
    expect(validateStaticValue(urlType, 'https://example.com\\@evil.com/'))
      .toBe('URL must not contain backslashes when allowedDomains is set.');
    expect(validateStaticValue(urlType, 'https:///example.com'))
      .toBe('URL must be written as `scheme://host` when allowedDomains is set.');
    expect(validateStaticValue(urlType, 'https://%65xample.com/'))
      .toBe('URL host must not be percent-encoded when allowedDomains is set.');
    expect(validateStaticValue(urlType, 'https://user:pass@example.com:8443/')).toBeUndefined();
    expect(validateStaticValue({ name: 'url', args: [], options: { allowedDomains: '["xn--fa-hia.de"]' } }, 'https://faß.de/'))
      .toBe('URL host must be written in ASCII when allowedDomains is set (use `xn--fa-hia.de`).');
  });

  it('validates allowedProtocols url option', () => {
    const typeInfo = {
      name: 'url',
      args: [],
      options: { allowedProtocols: '[postgres, postgresql:]' },
    };

    expect(validateStaticValue(typeInfo, 'postgres://localhost/database')).toBeUndefined();
    expect(validateStaticValue(typeInfo, 'POSTGRESQL://localhost/database')).toBeUndefined();
    expect(validateStaticValue(typeInfo, 'https://example.com')).toBe(
      'URL protocol must be one of: postgres, postgresql.',
    );
  });

  it('requires allowedProtocols to use array syntax', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { allowedProtocols: 'postgres' } },
        'postgres://localhost/database',
      ),
    ).toBe('`allowedProtocols` must be an array of strings.');
  });

  it('does not prepend HTTPS when the URL already has an allowed protocol', () => {
    expect(
      validateStaticValue(
        {
          name: 'url',
          args: [],
          options: { prependHttps: 'true', allowedProtocols: '[postgres]' },
        },
        'postgres://localhost/database',
      ),
    ).toBeUndefined();
  });

  it('accepts any valid URL protocol when allowedProtocols is omitted', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: {} },
        'postgres://localhost/database',
      ),
    ).toBeUndefined();
  });

  it('validates allowedDomains the way the varlock runtime does', () => {
    const urlType = (allowedDomains: string) => ({ name: 'url', args: [], options: { allowedDomains } });

    // case-insensitive, and a port on the value is ignored
    expect(validateStaticValue(urlType('[Example.COM]'), 'https://example.com/')).toBeUndefined();
    expect(validateStaticValue(urlType('[localhost]'), 'http://localhost:3000/')).toBeUndefined();
    expect(validateStaticValue(urlType('[example.com, api.example.com]'), 'https://api.example.com/v1')).toBeUndefined();

    // an entry naming a port pins it
    expect(validateStaticValue(urlType('["localhost:3000"]'), 'http://localhost:3000/')).toBeUndefined();
    expect(validateStaticValue(urlType('["localhost:3000"]'), 'http://localhost:9999/'))
      .toBe('URL host must be one of: localhost:3000.');

    // a single bare string is one host; a comma string points at the array form
    expect(validateStaticValue(urlType('"example.com"'), 'https://example.com/')).toBeUndefined();
    expect(validateStaticValue(urlType('"example.com,api.example.com"'), 'https://example.com/'))
      .toBe('`allowedDomains` must be an array of strings.');

    // entries are hosts only
    expect(validateStaticValue(urlType('["example.com/path"]'), 'https://example.com/path'))
      .toBe('`allowedDomains` entries must be a hostname with an optional port.');
    expect(validateStaticValue(urlType('["trusted.example:443@evil.example:8443"]'), 'https://evil.example:8443/'))
      .toBe('`allowedDomains` entries must be a hostname with an optional port.');

    expect(validateStaticValue(urlType('["trusted.example\\path"]'), 'https://trusted.example/'))
      .toBe('`allowedDomains` entries must be a hostname with an optional port.');

    // an empty list can never match; an empty string means the option is not set
    expect(validateStaticValue(urlType('[]'), 'https://example.com/'))
      .toBe('`allowedDomains` must not be empty.');
    expect(validateStaticValue(urlType('""'), 'https://example.com/')).toBeUndefined();

    // a host outside the list is still reported
    expect(validateStaticValue(urlType('[example.com]'), 'https://evil.com/'))
      .toBe('URL host must be one of: example.com.');
  });

  it('rejects non-string array members the way the varlock runtime does', () => {
    const urlType = (options: Record<string, string>) => ({ name: 'url', args: [], options });

    // quoting is what decides it: a bare `true` or `42` parses as a boolean/number
    expect(validateStaticValue(urlType({ allowedDomains: '[example.com, true]' }), 'https://example.com/'))
      .toBe('`allowedDomains` must be an array of strings.');
    expect(validateStaticValue(urlType({ allowedDomains: '[example.com, 42]' }), 'https://example.com/'))
      .toBe('`allowedDomains` must be an array of strings.');
    expect(validateStaticValue(urlType({ allowedDomains: '[example.com, "true"]' }), 'https://example.com/'))
      .toBeUndefined();

    expect(validateStaticValue(urlType({ allowedProtocols: '[https, true]' }), 'https://example.com/'))
      .toBe('`allowedProtocols` must be an array of strings.');
    expect(validateStaticValue(urlType({ allowedProtocols: '[https, "true"]' }), 'https://example.com/'))
      .toBeUndefined();
  });

  it('classifies unquoted members exactly as the parser does', () => {
    const urlType = (allowedDomains: string) => ({ name: 'url', args: [], options: { allowedDomains } });
    const memberError = '`allowedDomains` must be an array of strings.';

    // autoCoerce converts these, so runtime rejects them
    for (const member of ['true', 'false', 'undefined', '42', '-7', '0.5']) {
      expect(validateStaticValue(urlType(`[example.com, ${member}]`), 'https://example.com/'))
        .toBe(memberError);
    }

    // autoCoerce deliberately leaves these as strings - only lowercase literals convert,
    // and a number that does not round-trip through String() keeps its written form
    for (const member of ['TRUE', 'True', '00', '1.0', '1e3', '99999999999999999999']) {
      expect(validateStaticValue(urlType(`[example.com, ${member}]`), 'https://example.com/'))
        .toBeUndefined();
    }
  });

  it('still checks noTrailingSlash when allowedDomains is not set', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { allowedDomains: '""', noTrailingSlash: 'true' } },
        'https://example.com/api/',
      ),
    ).toBe('URL must not have a trailing slash.');
  });

  it('validates noTrailingSlash url option', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { noTrailingSlash: 'true' } },
        'https://example.com/api/',
      ),
    ).toBe('URL must not have a trailing slash.');

    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { noTrailingSlash: 'true' } },
        'https://example.com/api',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { noTrailingSlash: 'true' } },
        'https://example.com',
      ),
    ).toBeUndefined();

    // a root slash counts, matching the runtime - the option exists so the value is
    // safe to concatenate onto
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { noTrailingSlash: 'true' } },
        'https://example.com/',
      ),
    ).toBe('URL must not have a trailing slash.');

    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { noTrailingSlash: 'true' } },
        'https://example.com/api/?q=1',
      ),
    ).toBe('URL must not have a trailing slash.');
  });

  it('validates domain values and options', () => {
    const domainType = (options: Record<string, string> = {}) => (
      { name: 'domain', args: [], options }
    );

    expect(validateStaticValue(domainType(), 'example.com')).toBeUndefined();
    expect(validateStaticValue(domainType(), 'api.internal.example.co.uk')).toBeUndefined();

    expect(validateStaticValue(domainType(), 'https://example.com')).toContain('protocol or path');
    expect(validateStaticValue(domainType(), 'example.com/foo')).toContain('protocol or path');
    expect(validateStaticValue(domainType(), 'example.com:8080')).toContain('port');
    expect(validateStaticValue(domainType(), 'example..com')).toContain('valid domain');
    expect(validateStaticValue(domainType(), '192.168.1.1')).toContain('IP address');

    expect(validateStaticValue(domainType(), '*.example.com')).toContain('allowWildcard');
    expect(validateStaticValue(domainType({ allowWildcard: 'true' }), '*.example.com')).toBeUndefined();

    expect(validateStaticValue(domainType(), 'localhost')).toContain('allowSingleLabel');
    expect(validateStaticValue(domainType({ allowSingleLabel: 'true' }), 'localhost')).toBeUndefined();

    expect(validateStaticValue(domainType({ allowIp: 'true' }), '192.168.1.1')).toBeUndefined();
    expect(validateStaticValue(domainType({ allowIp: 'true' }), 'db.example.com')).toBeUndefined();
    expect(validateStaticValue(domainType({ allowIp: 'true' }), '192.168.1.999')).toContain('IPv4');
    expect(validateStaticValue(domainType({ allowIp: 'true' }), '192.168.1.1:5432')).toContain('port');

    expect(validateStaticValue(domainType({ matches: '\\.example\\.com$' }), 'api.example.com')).toBeUndefined();
    expect(validateStaticValue(domainType({ matches: '\\.example\\.com$' }), 'api.other.com')).toContain('must match');

    // parity with runtime: matches applies to the normalized value, and regex flags are honored
    expect(validateStaticValue(
      domainType({ normalize: 'true', matches: '/^api\\.example\\.com$/' }),
      'API.EXAMPLE.COM',
    )).toBeUndefined();
    expect(validateStaticValue(domainType({ matches: '/^api\\./i' }), 'API.example.com')).toBeUndefined();

    // the wildcard label counts toward the 253-char total length limit
    const suffix253 = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.');
    expect(validateStaticValue(domainType({ allowWildcard: 'true' }), suffix253)).toBeUndefined();
    expect(validateStaticValue(domainType({ allowWildcard: 'true' }), `*.${suffix253}`)).toContain('valid domain');
  });

  it('validates matches (regex) url option', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { matches: '^https://api\\.' } },
        'https://api.example.com',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { matches: '^https://api\\.' } },
        'https://example.com',
      ),
    ).toBe('URL must match `^https://api\\.`.');
  });

  it('validates matches url option using regex() wrapper syntax', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { matches: 'regex("^https://api\\.")' } },
        'https://api.example.com',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { matches: 'regex("^https://api\\.")' } },
        'https://example.com',
      ),
    ).toBe('URL must match `regex("^https://api\\.")`.');
  });

  it('validates matches string option using regex() wrapper syntax', () => {
    expect(
      validateStaticValue(
        { name: 'string', args: [], options: { matches: 'regex("^[A-Z]+$")' } },
        'HELLO',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        { name: 'string', args: [], options: { matches: 'regex("^[A-Z]+$")' } },
        'hello',
      ),
    ).toBe('Value must match `regex("^[A-Z]+$")`.');
  });

  it('validates matches url option using /regex/ literal syntax', () => {
    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { matches: '/^https:\\/\\/api\\./' } },
        'https://api.example.com',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        { name: 'url', args: [], options: { matches: '/^https:\\/\\/api\\./' } },
        'https://example.com',
      ),
    ).toBe('URL must match `/^https:\\/\\/api\\./`.');
  });

  it('validates matches string option using /regex/ literal syntax', () => {
    expect(
      validateStaticValue(
        { name: 'string', args: [], options: { matches: '/^[A-Z]+$/' } },
        'HELLO',
      ),
    ).toBeUndefined();

    expect(
      validateStaticValue(
        { name: 'string', args: [], options: { matches: '/^[A-Z]+$/' } },
        'hello',
      ),
    ).toBe('Value must match `/^[A-Z]+$/`.');
  });

  it('validates boolean, ip version, and port values', () => {
    expect(
      validateStaticValue(
        {
          name: 'boolean',
          args: [],
          options: {},
        },
        'maybe',
      ),
    ).toBe('Value must be a boolean.');

    expect(
      validateStaticValue(
        {
          name: 'ip',
          args: [],
          options: { version: '4' },
        },
        '2001:db8::1',
      ),
    ).toBe('Value must be a valid IPv4 address.');

    const timeZoneType = { name: 'timeZone', args: [], options: {} };
    expect(validateStaticValue(timeZoneType, 'Europe/Madrid')).toBeUndefined();
    expect(validateStaticValue(timeZoneType, 'US/Eastern')).toBeUndefined();
    expect(validateStaticValue(timeZoneType, 'Europe/Madird')).toBe('Value must be a known IANA time zone.');
    expect(validateStaticValue(timeZoneType, '+05:00')).toBe('Value must be an IANA time zone name, not a UTC offset.');
    expect(validateStaticValue(timeZoneType, 'europe/madrid')).toBe('Time zone names are case-sensitive, did you mean "Europe/Madrid"?');
    expect(validateStaticValue(timeZoneType, 'utc')).toBe('Time zone names are case-sensitive, did you mean "UTC"?');
    expect(validateStaticValue(timeZoneType, 'us/eastern')).toContain('case-sensitive');

    expect(
      validateStaticValue(
        {
          name: 'port',
          args: [],
          options: { min: '1024' },
        },
        '443',
      ),
    ).toBe('Port must be greater than or equal to 1024.');
  });

  it('skips overly long string match patterns', () => {
    expect(
      validateStaticValue(
        {
          name: 'string',
          args: [],
          options: { matches: 'a'.repeat(201) },
        },
        'bbb',
      ),
    ).toBeUndefined();
  });
});
