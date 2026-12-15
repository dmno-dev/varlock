import _ from '@env-spec/utils/my-dash';
import { type FallbackIfUnknown } from '@env-spec/utils/type-utils';
import { CoercionError, ValidationError, type ErrorSeverity } from './errors';
import { parseRegexLikeString } from './regex-like-string';
import {
  parseDuration, convertDurationFromMs, type DurationUnit,
} from '../../lib/duration';

type MaybePromise<T> = T | Promise<T>;

/**
 * The runtime shape a data type's `coerce()` produces — consumed by code generation to type the
 * generated fields in each target language. `'int'` vs `'number'` matters for languages that
 * distinguish them (Go/Rust/PHP; JS/TS just uses `number`); an enum carries its member values so
 * emitters can build literal-union types. Types that don't declare one are treated as strings.
 */
export type CoercedType = | 'string'
  | 'int' // integer number
  | 'number' // general (possibly fractional) number
  | 'boolean'
  | 'object' // free-form object (no per-value typing)
  | { enum: Array<string | number | boolean> }
  | { arrayOf: CoercedType } // typed array (e.g. `array(email)` → { arrayOf: 'string' })
  // typed record - `values` is the per-value type, `keys` restricts keys (e.g. an enum);
  // either may be absent when that side is unconstrained
  | { recordOf: { keys?: CoercedType, values?: CoercedType } };

/** a composite coerced value (array/object shaped) cannot be losslessly joined into a
 * flat separator string, so serialization for these always falls back to JSON */
export function isCompositeCoercedType(ct: CoercedType | undefined): boolean {
  if (ct === 'object') return true;
  return !!ct && typeof ct === 'object' && ('arrayOf' in ct || 'recordOf' in ct);
}

/**
 * Whether an empty string should be treated as "no value" for a type.
 * `""` is a real value for a string, but not for a number, boolean, enum or composite, and keeping
 * it there would hand out a value that contradicts the item's type.
 */
export function isEmptyStringMissingForCoercedType(ct: CoercedType | undefined): boolean {
  return ct !== undefined && ct !== 'string';
}

type EnvGraphDataTypeDef<CoerceReturnType, ValidateInputType = FallbackIfUnknown<CoerceReturnType, string>> = {
  /** this will be the name of the type, used to reference it when using it in a schema */
  name: string;
  // we might automatically prefix with a package/module name when installing plugins?

  /** optional description of the type itself */
  typeDescription?: string;

  // alias names? (ex: allow `@type=bool` and `@type=boolean` to both resolve to the same type)

  /** icon see https://icones.js.org for available options
   * @example mdi:aws
   * */
  icon?: string;
  /** coerce function - should take in any value and return a value of the correct type if possible */
  coerce?: (value: any) => CoerceReturnType | CoercionError | undefined;
  /**
   * validate function - we can assume that coercion has already succeded, or this will not be called
   * - if validation passes, should return true
   * - if validation fails, should return a ValidationError or array of errors - or throw an error
   * */
  validate?: (value: ValidateInputType) => MaybePromise<(true | undefined | void | Error | Array<Error>)>;

  /**
   * Optional placeholder generator used by proxy mode. Receives a unique,
   * format-safe `seed` (lowercase alphanumerics + hyphens, derived from the item
   * key) and should return a value that (a) is a valid instance of this type so it
   * passes an SDK's format checks, and (b) embeds the seed so distinct items get
   * distinct placeholders (required so wire scrubbing can't confuse two secrets).
   * Return undefined when no valid-and-unique form exists for this type.
   */
  generatePlaceholder?: (seed: string) => string | undefined;

  /**
   * what shape `coerce` outputs — lets code generation emit properly typed fields
   * (e.g. `int` in Go) instead of assuming `string`. Omit for string-valued types.
   */
  coercedType?: CoercedType;

  /**
   * serialize a coerced value back to the string form injected into process.env.
   * Defaults to `String(value)` — composite types (array/object) override this so
   * child processes receive a usable flat string (separator-joined or JSON).
   */
  serialize?: (value: any) => string;

  // asyncValidate? - async validation function, meant to be called more sparingly
  // for example, when could validate an API key is currently valid

  // add function to validate instance settings are ok (no conflicts, missing required, etc)

  /** will make items of this type sensitive, unless overridden specifically on that item */
  sensitive?: boolean,

  /**
   * will make items of this type internal (used only by varlock, not injected into the app),
   * unless overridden specifically on that item via `@internal=false`.
   * Useful for credentials like a service-account token that fetch other secrets but
   * are very rarely needed in application code.
   */
  internal?: boolean,

  /** adds docs info for these  */
  docs?: Array<string | { url: string, description: string }>;
  // do we want to allow adding settings that usually come from other decorators?
  // specific items - docs, sensitive, example, etc
  // or just a way to add arbitrary other decorators?
};


/**
 * holds a specific instance of a data type, along with specific settings which affect validation/coercion etc
 */
export class EnvGraphDataType {
  constructor(
    private def: EnvGraphDataTypeDef<any, any>,
    /** reference back to the factory function, which we can use like a constructor to check the type of the instance */
    private factory: any,
    /**
     * the settings this instance was created with (e.g. `[{ min: 1 }]` for `number(min=1)`),
     * so it can be rebuilt elsewhere - a frozen env records them for `@dynamic=boot` items
     */
    readonly usageArgs: Array<any> = [],
  ) {}

  /** @internal the factory this instance was created from */
  get _factory() { return this.factory; }

  get name() { return this.def.name; }
  get icon() { return this.def.icon; }
  get isSensitive() { return this.def.sensitive; }
  get isInternal() { return this.def.internal; }
  get docsEntries() { return this.def.docs; }
  get coercedType() { return this.def.coercedType; }

  generatePlaceholder(seed: string) {
    return this.def.generatePlaceholder?.(seed);
  }

  /** @internal */
  get _rawDef() { return this.def; }

  coerce(val: any) {
    if (this.def.coerce) return this.def.coerce(val);
    // if no coerce function is defined, we'll default to converting to a string
    if (val === undefined) return undefined;
    return typeof val === 'string' ? val : String(val);
  }

  validate(val: any) {
    return this.def.validate ? this.def.validate(val) : true;
  }

  /** serialize a coerced value back to the string form injected into process.env */
  serialize(val: any): string {
    if (val === undefined || val === null) return '';
    if (this.def.serialize) return this.def.serialize(val);
    return typeof val === 'string' ? val : String(val);
  }
}
// but we can pass in a function if the data type accepts additional usage options

export function createEnvGraphDataType<TsType, InstanceSettingsArgs extends Array<any>>(
  dataTypeDef:
    EnvGraphDataTypeDef<TsType>
    | ((...args: InstanceSettingsArgs) => EnvGraphDataTypeDef<TsType>),
  /** used when the def doesn't set its own, e.g. a plugin's icon for the data types it registers */
  defaults?: { icon?: string },
) {
  const typeFactoryFn = (...usageOpts: InstanceSettingsArgs) => {
    const def = _.isFunction(dataTypeDef) ? dataTypeDef(...usageOpts) : dataTypeDef;
    return new EnvGraphDataType(
      def.icon || !defaults?.icon ? def : { ...def, icon: defaults.icon },
      typeFactoryFn,
      usageOpts,
    );
  };
  typeFactoryFn._isEnvGraphDataTypeFactory = true;
  // create a dummy instance just so we can get the name
  const exampleInstance = typeFactoryFn(...[] as any);
  typeFactoryFn.dataTypeName = exampleInstance.name;

  return typeFactoryFn;
}

export type EnvGraphDataTypeFactory = ReturnType<typeof createEnvGraphDataType>;

/// BASE DATA TYPES //////////////////////////////////////////////////////////////////////

function coerceToString(rawVal: any) {
  if (rawVal === undefined || rawVal === null) return '';
  return _.isString(rawVal) ? rawVal : String(rawVal);
}

/**
 * Coerce to string and strip leading/trailing whitespace. Used by structured types (url, email,
 * uuid, etc) where surrounding whitespace is never meaningful and usually comes from a stray
 * newline in a secret or a pasted CI value.
 * A whitespace-only value becomes undefined so it is treated like any other empty value.
 */
function coerceToTrimmedString(rawVal: any) {
  return coerceToString(rawVal).trim() || undefined;
}

function coerceToNumber(rawVal: any) {
  let numVal!: number;
  if (_.isString(rawVal)) {
    const parsed = parseFloat(rawVal);
    if (_.isNan(parsed) || parsed === Infinity || parsed === -Infinity) {
      throw new CoercionError('Unable to coerce string to number');
    }
    numVal = parsed;
  } else if (_.isNumber(rawVal)) {
    if (rawVal === Infinity || rawVal === -Infinity) {
      throw new CoercionError('Infinity is not a valid number');
    }
    numVal = rawVal;
  } else {
    throw new CoercionError(`Cannot convert ${rawVal} to number`);
  }
  return numVal;
}

/**
 * Deterministic lowercase hex derived from a placeholder seed (for uuid/md5 forms).
 *
 * node:crypto is loaded lazily: the `varlock/frozen-env-boot` runtime bundle includes the data
 * types (to check `@dynamic=boot` values in a frozen env) and must load on edge runtimes, which
 * have no node:crypto. Placeholders are only generated by the CLI, which always has it.
 */
function hexFromSeed(seed: string): string {
  const nodeCrypto = globalThis.process?.getBuiltinModule?.('node:crypto') as typeof import('node:crypto') | undefined;
  if (!nodeCrypto) throw new Error('placeholder generation requires node:crypto');
  return nodeCrypto.createHash('sha256').update(seed).digest('hex');
}

const StringDataType = createEnvGraphDataType(
  (settings?: {
    /** The minimum length of the string. */
    minLength?: number;
    /** The maximum length of the string. */
    maxLength?: number;
    /** The exact length of the string. */
    isLength?: number;
    /** The required starting substring of the string. */
    startsWith?: string;
    /** The required ending substring of the string. */
    endsWith?: string;

    /** The regular expression or string pattern that the string must match. */
    matches?: RegExp | string;

    // could add some shorthands for matching common patterns (isAlphaNumeric, etc...)
    // could add allow/deny character lists?

    // more stuff?
    /** removes leading and trailing whitespace (including newlines) */
    trim?: boolean;
    /** converts to upper case */
    toUpperCase?: boolean;
    /** converts to lower case */
    toLowerCase?: boolean;

    /** allow empty string as a valid string (default is to NOT allow it) */
    allowEmpty?: boolean;
  }) => ({
    name: 'string',
    icon: 'carbon:string-text',
    coerce: (rawVal) => {
      // coerceToString will convert undefined to '', but this code should not even get called when that is the case
      let val = coerceToString(rawVal);
      // should we JSON.stringify objects?
      if (settings?.trim) {
        val = val.trim();
        // a whitespace-only value is treated as empty, so `@required` reports it as missing
        if (val === '') return undefined;
      }
      if (settings?.toUpperCase) val = val.toUpperCase();
      if (settings?.toLowerCase) val = val.toLowerCase();
      return val;
    },
    validate: (val) => {
      // we support returning multiple errors and our base types use this pattern
      // but many user defined types should just throw the first error they encounter
      const errors = [] as Array<ValidationError>;

      // TODO: not sure if we want this?
      // // special handling to not allow empty strings (unless explicitly allowed)
      // if (val === '' && !settings?.allowEmpty) {
      //   return [new ValidationError('If set, string must not be empty')];
      // }

      if (settings?.minLength !== undefined && val.length < settings.minLength) {
        errors.push(new ValidationError(`Length must be more than ${settings.minLength}`));
      }
      if (settings?.maxLength !== undefined && val.length > settings.maxLength) {
        errors.push(new ValidationError(`Length must be less than ${settings.maxLength}`));
      }
      if (settings?.isLength !== undefined && val.length !== settings.isLength) {
        errors.push(new ValidationError(`Length must be exactly ${settings.isLength}`));
      }

      if (settings?.startsWith && !val.startsWith(settings.startsWith)) {
        errors.push(new ValidationError(`Value must start with "${settings.startsWith}"`));
      }
      if (settings?.endsWith && !val.endsWith(settings.endsWith)) {
        errors.push(new ValidationError(`Value must end with "${settings.endsWith}"`));
      }

      if (settings?.matches) {
        let regex: RegExp;
        if (_.isString(settings.matches)) {
          regex = parseRegexLikeString(settings.matches) ?? new RegExp(settings.matches);
        } else {
          regex = settings.matches;
        }
        const matches = val.match(regex);
        if (!matches) {
          errors.push(new ValidationError(`Value must match regex "${settings.matches}"`));
        }
      }
      return errors.length ? errors : true;
    },
  }),
);



/**
 * Represents a generic number data type.
 * @category Base Types
 */
const NumberDataType = createEnvGraphDataType(
  (settings?: {
    /** minimum value allowed for the number */
    min?: number;
    /** maximum value allowed for the number */
    max?: number;
    /** enables coercion of the value to be within the min/max range */
    coerceToMinMaxRange?: boolean;
    /** checks if value is divisible by this number */
    isDivisibleBy?: number;
  } & (
    {
      /** checks if it's an integer */
      isInt: true;
    } | {
      isInt?: never;
      /** The number of decimal places allowed (for non-integers) */
      precision?: number
    }
  )) => ({
    name: 'number',
    icon: 'carbon:string-integer',
    // an integer only when constrained (isInt / precision=0) — coerce() rounds in that case
    coercedType: (settings?.isInt === true || settings?.precision === 0) ? 'int' : 'number',
    coerce(rawVal) {
      // whitespace-only is treated as empty, like other non-string types
      if (_.isString(rawVal) && rawVal.trim() === '') return undefined;
      let numVal = coerceToNumber(rawVal);
      if (settings?.coerceToMinMaxRange) {
        if (settings?.min !== undefined) numVal = Math.max(settings?.min, numVal);
        if (settings?.max !== undefined) numVal = Math.min(settings?.max, numVal);
      }

      // not sure if we want to coerce to integer by default, versus just checking
      if (settings?.isInt === true || settings?.precision === 0) {
        numVal = Math.round(numVal);
      } else if (settings?.precision) {
        const p = 10 ** settings.precision;
        numVal = Math.round(numVal * p) / p;
      }
      return numVal;
    },
    validate(val) {
      const errors = [] as Array<ValidationError>;
      if (settings?.min !== undefined && val < settings?.min) {
        errors.push(new ValidationError(`Min value is ${settings?.min}`));
      }
      if (settings?.max !== undefined && val > settings?.max) {
        errors.push(new ValidationError(`Max value is ${settings?.max}`));
      }
      if (settings?.isDivisibleBy !== undefined && val % settings.isDivisibleBy !== 0) {
        errors.push(new ValidationError(`Value must be divisible by ${settings?.isDivisibleBy}`));
      }
      return errors.length ? errors : true;
    },

  }),
);


const BooleanDataType = createEnvGraphDataType({
  name: 'boolean',
  icon: 'carbon:boolean',
  coercedType: 'boolean',
  // probably want allow some settings
  // - more strict about coercion or adding additional true/false values
  // - coercing to other values - like 0,1
  coerce(val) {
    if (_.isBoolean(val)) {
      return val;
    } else if (_.isString(val)) {
      const cleanVal = val.toLowerCase().trim();
      if (cleanVal === '') return undefined;
      if (['t', 'true', 'yes', 'on', '1'].includes(cleanVal)) return true;
      if (['f', 'false', 'no', 'off', '0'].includes(cleanVal)) return false;
      throw new CoercionError('Unable to coerce string value to boolean');
    } else if (_.isNumber(val)) {
      if (val === 0) return false;
      if (val === 1) return true;
      throw new CoercionError('Unable to coerce number value to boolean (only 0 or 1 is valid)');
    } else {
      throw new CoercionError('Unable to coerce value to boolean');
    }
  },
  // TODO: add settings to be more strict, or to allow other values to coerce to true/false
  validate(val) {
    if (_.isBoolean(val)) return true;
    return new ValidationError('Value must be `true` or `false`');
  },
});


// Common non-primitive types ///////////////////////////////////////////////////////////////

/**
 * When an allowlist is set, the host varlock checks must be the host the app connects to.
 * `new URL()` repairs some input that other parsers read differently, so a value can pass
 * the allowlist here while the app goes elsewhere: Python's `urlsplit` reads
 * `https://a.com\@b.com` as host `b.com`, where WHATWG treats `\` as `/` and gets `a.com`.
 * Rejects any value whose host is not written plainly. Returns an error message, if any.
 * Keep in step with `validateUrlValue` in packages/vscode-plugin/src/diagnostics-core.ts
 */
function findAmbiguousUrlHost(val: string, url: URL): string | undefined {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\s\x00-\x1f\x7f]/.test(val)) return 'URL must not contain whitespace or control characters when allowedDomains is set';
  if (val.includes('\\')) return 'URL must not contain backslashes when allowedDomains is set';
  const authority = val.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i)?.[1];
  if (authority === undefined) return 'URL must be written as `scheme://host` when allowedDomains is set';
  const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1);
  if (hostAndPort.startsWith('[')) return undefined; // IPv6 literal
  const host = hostAndPort.replace(/:\d*$/, '').toLowerCase();
  // with no written host the parser takes it from the path: `https:///example.com`
  if (!host) return 'URL must be written as `scheme://host` when allowedDomains is set';
  if (host.includes('%')) return 'URL host must not be percent-encoded when allowedDomains is set';
  // IDNA versions disagree on some characters: WHATWG reads `faß.de` as `xn--fa-hia.de`,
  // while Python's IDNA 2003 codec connects to `fass.de`. Punycode reads the same everywhere
  // eslint-disable-next-line no-control-regex -- the range is "anything outside ASCII"
  if (/[^\x00-\x7f]/.test(host)) {
    return `URL host must be written in ASCII when allowedDomains is set (use \`${url.hostname}\`)`;
  }
  // IPv4 shorthand is normalized by the parser: `http://0x7f.1` is 127.0.0.1
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) && host !== url.hostname) {
    return `URL host \`${host}\` must be written as a full IPv4 address (\`${url.hostname}\`) when allowedDomains is set`;
  }
  return undefined;
}

/**
 * Whether `prependHttps` should leave the value alone. `localhost:3000` looks like a URL with a
 * `localhost:` scheme, so a valid port (followed by a path or nothing) reads as `host:port`,
 * unless `allowedProtocols` names that scheme. `tel:123456789` (not a valid port) is untouched.
 * Keep in step with `hasUrlScheme` in packages/vscode-plugin/src/diagnostics-core.ts
 */
function hasUrlScheme(val: string, allowedProtocols?: unknown) {
  const match = val.match(/^([a-z][a-z\d+.-]*):(?:(\d{1,5})(?=[/?#]|$))?/i);
  if (!match) return false;
  if (match[2] === undefined || Number(match[2]) > 65535) return true;
  const scheme = match[1].toLowerCase();
  return Array.isArray(allowedProtocols) && allowedProtocols.some((p) => (
    _.isString(p) && p.replace(/:$/, '').toLowerCase() === scheme
  ));
}

// schemes the WHATWG parser treats as "special": it requires a host for these and silently
// repairs malformed input (`http:foo`, `https:///x`, `\` as `/`, IPv4 shorthand)
const SPECIAL_URL_SCHEMES = ['http', 'https', 'ws', 'wss', 'ftp'];
const URL_SCHEME_WITH_AUTHORITY_REGEX = /^([a-z][a-z\d+.-]*):\/\//i;
const DOTTED_QUAD_IPV4_REGEX = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** protocols a `url` accepts when `allowedProtocols` is not set (enforced from the next major) */
const DEFAULT_URL_PROTOCOLS = ['http', 'https'];
// The strict url checks below are warnings for now so existing schemas get a release to
// adapt. TODO(next major): flip to 'error'.
const STRICT_URL_SEVERITY: ErrorSeverity = 'warning';
const STRICT_URL_TIP = 'This will be an error in the next major version of varlock.';

/**
 * Structural checks `new URL()` does not make. On its own it accepts anything shaped like
 * `word:rest` as a URL with an opaque path, so `SHA256:nThbg6...` (an SSH key fingerprint),
 * `user:pass`, and `C:\path` all parse, and for special schemes it rewrites malformed input
 * into something valid rather than rejecting it.
 *
 * Returns an error message, or undefined if the URL is acceptable.
 * Keep in step with `checkUrlStructure` in packages/vscode-plugin/src/diagnostics-core.ts
 */
function checkUrlStructure(val: string, url: URL, opts: { allowNoHost?: boolean }): string | undefined {
  // the parser removes tabs and newlines anywhere, so the value would validate while the raw
  // string (whitespace included) is what gets used. Surrounding whitespace is already trimmed
  // by `coerce`, so this only catches whitespace inside the value
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\s\x00-\x1f\x7f]/.test(val)) return 'URL must not contain whitespace or control characters';

  const schemeMatch = val.match(URL_SCHEME_WITH_AUTHORITY_REGEX);
  if (!schemeMatch) return 'URL must start with a scheme followed by `://` (for example `https://`)';
  const scheme = schemeMatch[1].toLowerCase();
  const isSpecial = SPECIAL_URL_SCHEMES.includes(scheme);

  const rest = val.slice(schemeMatch[0].length);
  if (!rest) return 'URL is missing a host';
  // WHATWG treats `\` as `/` for special schemes, so `https://a.com\@b.com` has host `a.com`
  if (isSpecial && rest.includes('\\')) return 'URL must not contain backslashes';

  // the host as written, without userinfo or port
  const authority = rest.split(/[/?#]/)[0];
  const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1);
  if (hostAndPort.startsWith('[')) return undefined; // IPv6 literal, already checked by the parser
  const host = hostAndPort.replace(/:\d*$/, '').toLowerCase();

  if (!host) {
    // for special schemes an empty written host means the parser took it from the path:
    // `https:///example.com` has host `example.com`
    if (isSpecial) return 'URL is missing a host';
    // other schemes have real host-less forms (`sqlite:///app.db`, `file:///etc/hosts`,
    // `postgresql:///db?host=/var/run/postgresql`), but they are rare enough to opt into
    return opts.allowNoHost ? undefined : 'URL is missing a host (set `allowNoHost=true` to allow forms like `sqlite:///app.db`)';
  }
  if (!isSpecial) return undefined; // non-special hosts are opaque (may be percent-encoded paths)

  // percent-escapes in the host are decoded by the parser, so `%65xample.com` is example.com
  if (host.includes('%')) return 'URL host must not contain percent-encoded characters';
  // IPv4 shorthand is normalized: `http://1` is 0.0.0.1, `http://0x7f.1` is 127.0.0.1
  if (DOTTED_QUAD_IPV4_REGEX.test(url.hostname) && host !== url.hostname) {
    return `URL host \`${host}\` must be written as a full IPv4 address (\`${url.hostname}\`)`;
  }
  // a single trailing dot is a valid fully-qualified name, any other empty label is not
  const labels = host.replace(/\.$/, '').split('.');
  if (labels.some((label) => !label || label.startsWith('-') || label.endsWith('-'))) {
    return `URL host \`${host}\` is not a valid hostname`;
  }
  return undefined;
}

const UrlDataType = createEnvGraphDataType(
  (settings?: {
    prependHttps?: boolean
    /** Allowed hosts. A bare string is treated as a single host. */
    allowedDomains?: Array<string> | string
    /** Allowed protocols, `http` and `https` if not set. `"*"` (or an entry of `*`) allows any. */
    allowedProtocols?: Array<string> | string
    /** Allow URLs with no host, like `sqlite:///app.db` or `file:///etc/hosts`. */
    allowNoHost?: boolean
    /** Disallow a trailing slash on the URL path. */
    noTrailingSlash?: boolean
    /** A regular expression or string pattern that the full URL must match. */
    matches?: RegExp | string
  }) => ({
    name: 'url',
    icon: 'carbon:url',
    // A valid, unique, non-routable URL (`.invalid` is reserved, RFC 2606).
    generatePlaceholder: (seed) => `https://${seed}.invalid/`,
    coerce(rawVal) {
      const val = coerceToTrimmedString(rawVal);
      if (val === undefined) return undefined;
      if (settings?.prependHttps && !hasUrlScheme(val, settings.allowedProtocols)) return `https://${val}`;
      return val;
    },
    validate(val) {
      let url: URL;
      try {
        url = new URL(val); // if invalid, this will throw
      } catch (err) {
        throw new ValidationError('Invalid URL');
      }
      const errors = [] as Array<ValidationError>;
      const ambiguousHostError = settings?.allowedDomains ? findAmbiguousUrlHost(val, url) : undefined;
      const structureIssue = checkUrlStructure(val, url, { allowNoHost: settings?.allowNoHost });
      // the allowedDomains check already reports these as an error, so skip the duplicate
      if (structureIssue && !ambiguousHostError) {
        errors.push(new ValidationError(structureIssue, { severity: STRICT_URL_SEVERITY, tip: STRICT_URL_TIP }));
      }
      const protocol = url.protocol.replace(/:$/, '').toLowerCase();
      const rawAllowedProtocols = settings?.allowedProtocols;
      if (rawAllowedProtocols === undefined) {
        if (!DEFAULT_URL_PROTOCOLS.includes(protocol)) {
          errors.push(new ValidationError(
            `Protocol (${protocol}) will not be allowed by default in the next major version of varlock`,
            {
              severity: STRICT_URL_SEVERITY,
              tip: `Only http and https are allowed unless set explicitly: add \`allowedProtocols=[${protocol}]\`, or \`allowedProtocols="*"\` to allow any.`,
            },
          ));
        }
      } else if (rawAllowedProtocols === '*') {
        // any protocol
      } else if (
        !Array.isArray(rawAllowedProtocols)
        || rawAllowedProtocols.some((allowedProtocol) => !_.isString(allowedProtocol))
      ) {
        errors.push(new ValidationError('allowedProtocols must be an array of strings'));
      } else {
        const allowedProtocols = rawAllowedProtocols.map((allowedProtocol) => (
          allowedProtocol.replace(/:$/, '').toLowerCase()
        ));
        if (!allowedProtocols.includes('*') && !allowedProtocols.includes(protocol)) {
          errors.push(new ValidationError(`Protocol (${protocol}) is not in allowed list: ${rawAllowedProtocols.join(',')}`));
        }
      }
      if (settings?.allowedDomains) {
        // an array is the documented form, but a bare string means a single host - the
        // vscode snippet used to insert one. Either way the host is matched in full;
        // this was previously a `String.prototype.includes` substring match, which let
        // "example.com" pass an allowlist of "myexample.com", and threw on `.join`
        // when building the rejection message for a multi-host string.
        const rawAllowedDomains = settings.allowedDomains;
        let allowedDomains: Array<string> | undefined;
        if (Array.isArray(rawAllowedDomains)) {
          if (rawAllowedDomains.some((allowedDomain) => !_.isString(allowedDomain))) {
            errors.push(new ValidationError('allowedDomains must be an array of strings'));
          } else {
            allowedDomains = rawAllowedDomains;
          }
        } else if (_.isString(rawAllowedDomains)) {
          if (rawAllowedDomains.includes(',')) {
            // a comma-string used to match by substring, so it appeared to work. Point at
            // the array form rather than guessing that commas were meant as separators.
            const asArray = rawAllowedDomains.split(',').map((d) => d.trim()).filter(Boolean).join(', ');
            errors.push(new ValidationError(
              `allowedDomains must be an array of strings - use allowedDomains=[${asArray}]`,
            ));
          } else {
            allowedDomains = [rawAllowedDomains];
          }
        } else {
          errors.push(new ValidationError('allowedDomains must be an array of strings'));
        }
        if (allowedDomains) {
          const normalizedDomains = allowedDomains
            .map((allowedDomain) => allowedDomain.trim().toLowerCase())
            .filter(Boolean);
          // Entries are a hostname with an optional port, and nothing else. Handing a
          // whole entry to `URL` would let its authority parser read credentials and
          // silently swap the host: `trusted.example:443@evil.example:8443` parses with a
          // host of `evil.example:8443`, authorizing that and rejecting trusted.example.
          // The bracketed alternative keeps IPv6 (`[::1]`, `[::1]:3000`) working.
          // `\` is excluded alongside `/` because WHATWG treats it as a path separator for
          // special schemes, so `trusted.example\path` would otherwise parse as a host plus path
          const HOST_ENTRY_REGEX = /^(?:\[[0-9a-f:.]+\]|[^\s\\/?#@:[\]]+)(?::\d+)?$/i;
          const malformedDomains = normalizedDomains.filter((d) => !HOST_ENTRY_REGEX.test(d));
          if (!normalizedDomains.length) {
            // an empty list can never match, so say so rather than rejecting every URL
            // with an allowlist that has nothing in it to report
            errors.push(new ValidationError('allowedDomains must not be empty'));
          } else if (malformedDomains.length) {
            // credentials make it ambiguous which host was meant, so suggest nothing there
            // rather than pointing at the one the entry would actually have authorized
            const suggestions = malformedDomains
              .map((d) => d.replace(/^[a-z][a-z\d+.-]*:\/\//, ''))
              .filter((d) => !d.includes('@'))
              .map((d) => d.split(/[/?#]/)[0])
              .filter((d) => HOST_ENTRY_REGEX.test(d));
            const suggestionText = suggestions.length ? ` - use ${suggestions.join(', ')}` : '';
            errors.push(new ValidationError(
              `allowedDomains entries must be a hostname with an optional port${suggestionText}`,
            ));
          } else if (ambiguousHostError) {
            errors.push(new ValidationError(ambiguousHostError));
          } else {
            // Both sides go through the same parser, so a protocol default port (`:443`
            // on https) and an IDN hostname normalize identically before comparing. An
            // entry naming a port pins it; one without allows any port on the value.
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
              errors.push(new ValidationError(`Domain (${url.host}) is not in allowed list: ${normalizedDomains.join(',')}`));
            }
          }
        }
      }
      // Checked against the written value rather than `url.pathname`, which normalizes
      // `https://example.com` to a `/` path and so cannot tell the two spellings apart.
      // A root `/` counts: this option exists so `${MY_URL}/path` cannot produce `//path`,
      // and `https://example.com/` breaks that concatenation like any other trailing slash.
      // Query and hash are dropped first, so `https://example.com/path/?q=1` is caught too.
      if (settings?.noTrailingSlash && val.split(/[?#]/)[0].endsWith('/')) {
        errors.push(new ValidationError('URL must not have a trailing slash'));
      }
      if (settings?.matches) {
        let regex: RegExp;
        if (_.isString(settings.matches)) {
          regex = parseRegexLikeString(settings.matches) ?? new RegExp(settings.matches);
        } else {
          regex = settings.matches;
        }
        if (!regex.test(val)) {
          errors.push(new ValidationError(`URL must match regex "${settings.matches}"`));
        }
      }
      return errors.length ? errors : true;
    },
  }),
);


const IP_V4_ADDRESS_REGEX = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}$/;

const IP_V6_ADDRESS_REGEX = /^(?:(?:[a-fA-F\d]{1,4}:){7}(?:[a-fA-F\d]{1,4}|:)|(?:[a-fA-F\d]{1,4}:){6}(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|:[a-fA-F\d]{1,4}|:)|(?:[a-fA-F\d]{1,4}:){5}(?::(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|(?::[a-fA-F\d]{1,4}){1,2}|:)|(?:[a-fA-F\d]{1,4}:){4}(?:(?::[a-fA-F\d]{1,4}){0,1}:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|(?::[a-fA-F\d]{1,4}){1,3}|:)|(?:[a-fA-F\d]{1,4}:){3}(?:(?::[a-fA-F\d]{1,4}){0,2}:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|(?::[a-fA-F\d]{1,4}){1,4}|:)|(?:[a-fA-F\d]{1,4}:){2}(?:(?::[a-fA-F\d]{1,4}){0,3}:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|(?::[a-fA-F\d]{1,4}){1,5}|:)|(?:[a-fA-F\d]{1,4}:){1}(?:(?::[a-fA-F\d]{1,4}){0,4}:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|(?::[a-fA-F\d]{1,4}){1,6}|:)|(?::(?:(?::[a-fA-F\d]{1,4}){0,5}:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)){3}|(?::[a-fA-F\d]{1,4}){1,7}|:)))(?:%[0-9a-zA-Z]{1,})?$/;

// hostname label per RFC 1123 - alphanumeric + hyphens, no leading/trailing hyphen, max 63 chars
const DOMAIN_LABEL_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Bare domain name (hostname) - e.g. `example.com`, `api.internal.example.com`.
 * No protocol, path, port, or query string. Useful for things like cookie domains,
 * CORS config, or building URLs from parts.
 */
const DomainDataType = createEnvGraphDataType(
  (settings?: {
    /** allow a leading wildcard label, e.g. `*.example.com` (default false) */
    allowWildcard?: boolean;
    /** allow single-label hostnames like `localhost` or internal service names (default false) */
    allowSingleLabel?: boolean;
    /** also accept an IPv4 address - useful for HOST-style vars like DB_HOST (default false) */
    allowIp?: boolean;
    /** also accept an IPv6 address, bracketed (`[::1]`) or bare (`::1`) (default false) */
    allowIpV6?: boolean;
    /** convert to lowercase */
    normalize?: boolean;
    /** A regular expression or string pattern that the domain must match. */
    matches?: RegExp | string;
  }) => ({
    name: 'domain',
    icon: 'mdi:web',
    typeDescription: 'bare domain name (hostname) with no protocol, port, or path',
    // A valid, unique domain at the reserved `.invalid` TLD (RFC 2606).
    generatePlaceholder: (seed) => `${seed}.invalid`,
    coerce(rawVal) {
      let val = coerceToTrimmedString(rawVal);
      if (val === undefined) return undefined;
      if (settings?.normalize) val = val.toLowerCase();
      return val;
    },
    validate(val) {
      // IPv6 has to be checked before the port/colon guard below, since the address is all colons.
      // Both the bracketed form (as it appears in a url or Host header) and the bare form are ok.
      // Like the IPv4 path this skips only the hostname structure checks - `matches` still applies.
      const isIpV6 = !!settings?.allowIpV6 && IP_V6_ADDRESS_REGEX.test(
        val.startsWith('[') && val.endsWith(']') ? val.slice(1, -1) : val,
      );

      if (!isIpV6) {
        // friendlier errors for the most likely mistakes (pasting a full URL)
        if (val.includes('://')) {
          throw new ValidationError('Domain must not include a protocol', { tip: 'use @type=url for full URLs' });
        }
        if (val.includes('/')) {
          throw new ValidationError('Domain must not include a path', { tip: 'use @type=url for full URLs' });
        }
        if (val.includes(':')) {
          throw new ValidationError('Domain must not include a port');
        }
        if (val.includes('@')) {
          throw new ValidationError('Domain must not include credentials or an @ sign');
        }

        // a valid IPv4 address skips the domain structure checks (matches still applies below)
        if (!(settings?.allowIp && IP_V4_ADDRESS_REGEX.test(val))) {
          let domain = val;
          if (domain.startsWith('*.')) {
            if (!settings?.allowWildcard) {
              throw new ValidationError('Wildcard domains are not allowed', { tip: 'set allowWildcard=true to allow them' });
            }
            domain = domain.slice(2);
          }

          // the 253-char total limit (RFC 1035) counts the wildcard label too, so check `val`
          if (domain.length === 0 || val.length > 253) {
            throw new ValidationError('Value must be a valid domain name');
          }

          const labels = domain.split('.');
          if (labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) {
            throw new ValidationError('Value must be a valid domain name');
          }
          // an all-numeric final label means this is really an IP address (or a malformed one)
          if (/^\d+$/.test(labels[labels.length - 1])) {
            if (settings?.allowIp) {
              throw new ValidationError('Value must be a valid domain name or IPv4 address');
            }
            throw new ValidationError('Value must be a domain name, not an IP address', { tip: 'use @type=ip for IP addresses, or set allowIp=true to allow both' });
          }
          if (labels.length < 2 && !settings?.allowSingleLabel) {
            throw new ValidationError(
              'Domain must include at least two labels (e.g. "example.com")',
              { tip: 'set allowSingleLabel=true to allow hostnames like "localhost"' },
            );
          }
        }
      }

      if (settings?.matches) {
        let regex: RegExp;
        if (_.isString(settings.matches)) {
          regex = parseRegexLikeString(settings.matches) ?? new RegExp(settings.matches);
        } else {
          regex = settings.matches;
        }
        if (!regex.test(val)) {
          throw new ValidationError(`Domain must match regex "${settings.matches}"`);
        }
      }
      return true;
    },
  }),
);


const SimpleObjectDataType = createEnvGraphDataType({
  name: 'simpleObject',
  icon: 'tabler:code-dots', // curly brackets with nothing inside
  coercedType: 'object',
  coerce(val) {
    if (_.isPlainObject(val)) return val;
    // if value is a string, we'll try to JSON.parse and see if that is an object
    if (_.isString(val)) {
      try {
        const parsedObj = JSON.parse(val);
        if (_.isPlainObject(parsedObj)) return parsedObj;
        return new CoercionError('Unable to coerce JSON parsed string to object');
      } catch (err) {
        return new CoercionError('Error parsing JSON string while coercing string to object');
      }
    }
    return new CoercionError('Cannot coerce value to object');
  },
  validate(val) {
    if (_.isPlainObject(val)) return true;
    return new ValidationError('Value must be an object');
  },
  // without this, process.env injection would stringify to "[object Object]"
  serialize: (val) => JSON.stringify(val),
});



type PossibleEnumValues = string | number | boolean; // do we need explicitly allow null/undefined?

// might want extended enum types that include more metadata
// also might want 1st class support for an "array of enum" type

const EnumDataType = createEnvGraphDataType(
  (...enumOptions: Array<PossibleEnumValues>) => ({
    name: 'enum',
    icon: 'material-symbols-light:category', // a few shapes... not sure about this one
    coercedType: { enum: enumOptions },
    coerce(val) {
      if (_.isNumber(val) || _.isBoolean(val)) return val;
      if (!_.isString(val)) {
        return new CoercionError('Value must be a string, number, or boolean');
      }
      val = val.trim();
      if (val === '') return undefined;
      // Exact string member (e.g. enum(dev, prod) + "dev")
      if (enumOptions.includes(val)) return val;
      // process.env / overrideValues are always strings. Schema file values like
      // LEVEL=2 are auto-coerced to numbers by the parser, but CI overrides stay
      // as "2" / "true" and must still match numeric/boolean members.
      for (const opt of enumOptions) {
        if (_.isNumber(opt) && String(opt) === val) return opt;
        if (opt === true && val === 'true') return true;
        if (opt === false && val === 'false') return false;
      }
      return val;
    },
    validate(val) {
      const possibleValues: Array<any> = enumOptions || [];
      if (!possibleValues.includes(val)) {
        throw new ValidationError('Current value is not in list of possible values', {
          tip: `Possible values are: "${possibleValues.join('", "')}"`,
        });
      }
    },
  }),
);

const EMAIL_REGEX = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
// Keep in step with validateEmailValue in packages/vscode-plugin/src/diagnostics-core.ts.
const EMAIL_DOMAIN_REGEX = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i;
const EmailDataType = createEnvGraphDataType(
  (settings?: {
    normalize?: boolean
    /** Allowed email domains. A bare string is treated as a single domain. */
    allowedDomains?: Array<string> | string
  }) => ({
    name: 'email',
    icon: 'iconoir:at-sign',
    typeDescription: 'standard email address',
    // A valid, unique address at the reserved `.invalid` TLD (RFC 2606).
    generatePlaceholder: (seed) => `${seed}@placeholder.invalid`,
    coerce(rawVal) {
      let val = coerceToTrimmedString(rawVal);
      if (val === undefined) return undefined;
      if (settings?.normalize) val = val.toLowerCase();
      return val;
    },
    validate(val) {
      if (!EMAIL_REGEX.test(val)) return new ValidationError('Value must be a valid email address');
      const rawAllowedDomains = settings?.allowedDomains;
      if (rawAllowedDomains === undefined) return true;
      const domains = _.isString(rawAllowedDomains) ? [rawAllowedDomains] : rawAllowedDomains;
      if (!Array.isArray(domains) || domains.some((domain) => !_.isString(domain))) {
        return new ValidationError('allowedDomains must be a domain name or an array of strings');
      }
      if (!domains.length) return new ValidationError('allowedDomains must not be empty');
      const normalizedDomains = domains.map((domain) => domain.trim().toLowerCase());
      if (normalizedDomains.some((domain) => domain.length > 253 || !EMAIL_DOMAIN_REGEX.test(domain))) {
        return new ValidationError('allowedDomains entries must be bare domain names');
      }
      // A quoted local part can contain @, so use the last one after checking the syntax.
      const domain = val.slice(val.lastIndexOf('@') + 1).toLowerCase();
      if (!normalizedDomains.includes(domain)) {
        return new ValidationError(`Email domain is not in allowed list: ${normalizedDomains.join(', ')}`);
      }
      return true;
    },
  }),
);

const IpAddressDataType = createEnvGraphDataType(
  (settings?: {
    version?: 4 | 6,
    normalize?: boolean,
  }) => ({
    name: 'ip',
    icon: 'iconoir:ip-address-tag',
    typeDescription: 'ip v4 or v6 address',
    coerce(rawVal) {
      let val = coerceToTrimmedString(rawVal);
      if (val === undefined) return undefined;
      if (settings?.normalize) val = val.toLowerCase();
      return val;
    },
    validate(val) {
      // default to v4
      const regex = settings?.version === 6 ? IP_V6_ADDRESS_REGEX : IP_V4_ADDRESS_REGEX;
      const result = regex.test(val);
      if (result) return true;
      return new ValidationError('Value must be a valid IP address');
    },
  }),
);

const PortDataType = createEnvGraphDataType(
  (settings?: {
    min?: number;
    max?: number;
  }) => ({
    name: 'port',
    icon: 'material-symbols:captive-portal', //! globe with arrow - not sure about this one
    typeDescription: 'valid port number between 0 and 65535',
    coercedType: 'int',
    coerce(rawVal) {
      if (_.isString(rawVal)) {
        rawVal = rawVal.trim();
        if (rawVal === '') return undefined;
        if (rawVal.includes('.')) throw new CoercionError('Port number must be an integer');
        if (rawVal.includes('e')) throw new CoercionError('Port number should be an integer, not in exponential notation');
      }
      const numVal = coerceToNumber(rawVal);
      // Unquoted schema values like 80.5 are already numbers after parse auto-coerce;
      // the string '.' check above does not cover that path.
      if (!Number.isInteger(numVal)) {
        throw new CoercionError('Port number must be an integer');
      }
      return numVal;
    },
    validate(val) {
      if (settings?.min !== undefined && val < settings?.min) {
        return new ValidationError(`Min value is ${settings?.min}`);
      }
      if (settings?.max !== undefined && val > settings?.max) {
        return new ValidationError(`Max value is ${settings?.max}`);
      }
      if (val < 0 || val > 65535) {
        return new ValidationError('Value must be a valid port number (0-65535)');
      }
      return true;
    },
  }),
);

const SEMVER_REGEX = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const SemverDataType = createEnvGraphDataType(
  (_settings?: {}) => ({
    name: 'semver',
    icon: 'simple-icons:semver',
    typeDescription: 'semantic version string',
    coerce: coerceToTrimmedString,
    validate(val) {
      const result = SEMVER_REGEX.test(val);
      if (result) return true;
      return new ValidationError('Value must be a valid semantic version string');
    },
  }),
);

// https://rgxdb.com/r/526K7G5W
const ISO_DATE_REGEX = /^(?:[+-]?\d{4}(?!\d{2}\b))(?:(-?)(?:(?:0[1-9]|1[0-2])(?:\1(?:[12]\d|0[1-9]|3[01]))?|W(?:[0-4]\d|5[0-2])(?:-?[1-7])?|(?:00[1-9]|0[1-9]\d|[12]\d{2}|3(?:[0-5]\d|6[1-6])))(?:[T\s](?:(?:(?:[01]\d|2[0-3])(?:(:?)[0-5]\d)?|24:?00)(?:[.,]\d+(?!:))?)?(?:\2[0-5]\d(?:[.,]\d+)?)?(?:[zZ]|(?:[+-])(?:[01]\d|2[0-3]):?(?:[0-5]\d)?)?)?)?$/;
const IsoDateDataType = createEnvGraphDataType({
  name: 'isoDate',
  icon: 'formkit:datetime',
  typeDescription: 'ISO 8601 date string with optional time and milliseconds',
  coerce: coerceToTrimmedString,
  validate(val) {
    // could add options for dateonly, time only, etc...
    const result = ISO_DATE_REGEX.test(val);
    if (result) return true;
    return new ValidationError('Value must be a valid ISO 8601 date string');
  },
});


// Validation leans on the runtime's own tz database via `Intl`, so we ship no zone list.
// Engines accept a few things that are not IANA names (UTC offsets like `+05:00`) and match
// names case-insensitively, while most consumers (e.g. the `TZ` env var on Linux) are
// case-sensitive, so we check both explicitly.
// NOTE: mirrored in packages/vscode-plugin/src/diagnostics-core.ts - keep them in sync.
let lowercaseTimeZoneLookup: Map<string, string> | undefined;
function findTimeZoneByCase(val: string): string | undefined {
  if (!lowercaseTimeZoneLookup) {
    lowercaseTimeZoneLookup = new Map();
    const zones = (Intl as any).supportedValuesOf?.('timeZone') as Array<string> | undefined;
    for (const zone of zones ?? []) lowercaseTimeZoneLookup.set(zone.toLowerCase(), zone);
  }
  return lowercaseTimeZoneLookup.get(val.toLowerCase());
}
/** returns an error message, or undefined if `val` is a correctly cased IANA time zone name */
function checkTimeZoneName(val: string): string | undefined {
  if (/^[+-]\d/.test(val)) return 'Value must be an IANA time zone name, not a UTC offset';
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: val }).resolvedOptions().timeZone;
  } catch {
    return `"${val}" is not a known IANA time zone`;
  }
  if (resolved === val) return;
  const correctCase = findTimeZoneByCase(val)
    ?? (resolved.toLowerCase() === val.toLowerCase() ? resolved : undefined);
  if (correctCase) {
    return correctCase === val ? undefined : `Time zone names are case-sensitive, did you mean "${correctCase}"?`;
  }
  // A legacy alias (e.g. `US/Eastern`) that the engine canonicalized to another zone. Engines
  // do not expose alias casing, but every segment of every IANA name starts with an uppercase
  // letter or digit, so a lowercase start is always wrong.
  if (val.split('/').some((segment) => /^[a-z]/.test(segment))) {
    return `Time zone names are case-sensitive, "${val}" is miscased (it is an alias of "${resolved}")`;
  }
}
const TimeZoneDataType = createEnvGraphDataType({
  name: 'timeZone',
  icon: 'mdi:map-clock-outline',
  typeDescription: 'IANA time zone name (e.g. `Europe/Madrid`)',
  coerce: coerceToTrimmedString,
  validate(val) {
    const error = checkTimeZoneName(val);
    return error ? new ValidationError(error) : true;
  },
});

// RFC 9562 versions 1-8 (captures the version digit), plus the special NIL and MAX UUIDs
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-([1-8])[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const MAX_UUID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const UuidDataType = createEnvGraphDataType(
  (settings?: {
    /** restrict to a single UUID version (1-8) */
    version?: number;
  }) => ({
    name: 'uuid',
    icon: 'mdi:identifier',
    typeDescription: settings?.version
      ? `UUIDv${settings.version} string per RFC 9562`
      : 'UUID string (v1-v8) per RFC 9562, including NIL and MAX',
    // A deterministic, unique, valid UUID derived from the seed (v4-shaped unless a version is set).
    generatePlaceholder: (seed) => {
      const hex = hexFromSeed(seed);
      const version = settings?.version ?? 4;
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${version}${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    },
    coerce: coerceToTrimmedString,
    validate(val) {
      if (settings?.version !== undefined) {
        // settings are runtime data, so guard against non-numbers (e.g. `version=true` would coerce to 1)
        const version = settings.version as unknown;
        if (!_.isNumber(version) || !Number.isInteger(version) || version < 1 || version > 8) {
          return new ValidationError('uuid `version` must be an integer from 1 to 8');
        }
        if (UUID_REGEX.exec(val)?.[1] === String(version)) return true;
        return new ValidationError(`Value must be a valid UUIDv${version} string`);
      }
      const lowerVal = val.toLowerCase();
      if (lowerVal === NIL_UUID || lowerVal === MAX_UUID || UUID_REGEX.test(val)) return true;
      return new ValidationError('Value must be a valid UUID string');
    },
  }),
);

// case is normalized by `coerce` below, so this only ever sees lowercase
const MD5_REGEX = /^[a-f0-9]{32}$/;
const Md5DataType = createEnvGraphDataType({
  name: 'md5',
  typeDescription: 'MD5 hash string',
  // A deterministic, unique, valid 32-hex string derived from the seed.
  generatePlaceholder: (seed) => hexFromSeed(seed).slice(0, 32),
  coerce(rawVal) {
    // Accept uppercase hex (common from tools) and normalize like typical hash handling
    return coerceToTrimmedString(rawVal)?.toLowerCase();
  },
  validate(val) {
    const result = MD5_REGEX.test(val);
    if (result) return true;
    return new ValidationError('Value must be a valid MD5 hash string');
  },
});


const VALID_DURATION_UNITS: ReadonlyArray<DurationUnit> = ['ms', 'seconds', 'minutes', 'hours', 'days', 'weeks'];

/**
 * Flexible duration type. Accepts human-readable strings ("1h", "30m", "500ms",
 * "2days") or bare numbers (interpreted as milliseconds), and outputs a number
 * in the unit specified by the `output` setting (default: `ms`).
 *
 * @example
 *   # @type=duration                       → "1h" coerces to 3600000
 *   # @type=duration(output="seconds")     → "1h" coerces to 3600
 *   # @type=duration(output="minutes")     → "1h" coerces to 60
 */
const DurationDataType = createEnvGraphDataType(
  (settings?: {
    /** Unit to output. Defaults to "ms". */
    output?: DurationUnit;
    /** Optional minimum duration, in the same input format (e.g. "1s"). */
    min?: string | number;
    /** Optional maximum duration, in the same input format. */
    max?: string | number;
  }) => ({
    name: 'duration',
    icon: 'mdi:timer-outline',
    typeDescription: 'flexible duration (accepts "1h", "30m", "500ms", "2days", etc. — outputs ms by default)',
    // can be fractional after unit conversion (e.g. "90s" output in minutes), so a general number
    coercedType: 'number',
    coerce(rawVal) {
      if (rawVal === undefined || rawVal === null) return undefined;
      const output = settings?.output ?? 'ms';
      if (!VALID_DURATION_UNITS.includes(output)) {
        throw new CoercionError(`Invalid duration output unit: "${output}" — valid: ${VALID_DURATION_UNITS.join(', ')}`);
      }
      try {
        const ms = parseDuration(rawVal as string | number);
        return convertDurationFromMs(ms, output);
      } catch (err) {
        throw new CoercionError((err as Error).message);
      }
    },
    validate(val) {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return new ValidationError('Duration must be a finite number');
      }
      const output = settings?.output ?? 'ms';
      if (settings?.min !== undefined) {
        const minMs = parseDuration(settings.min);
        const minInOutput = convertDurationFromMs(minMs, output);
        if (val < minInOutput) {
          return new ValidationError(`Duration must be at least ${settings.min}`);
        }
      }
      if (settings?.max !== undefined) {
        const maxMs = parseDuration(settings.max);
        const maxInOutput = convertDurationFromMs(maxMs, output);
        if (val > maxInOutput) {
          return new ValidationError(`Duration must be at most ${settings.max}`);
        }
      }
      return true;
    },
  }),
);


/// COMPOSITE DATA TYPES (array / object) ///////////////////////////////////////////////

/**
 * Run a nested type's validate() and normalize every possible outcome (throw, returned
 * error, returned array, `false`) into a flat list of ValidationErrors — mirrors the
 * handling in ConfigItem.resolve() so element validation behaves like item validation.
 */
async function runNestedValidate(type: EnvGraphDataType, val: any): Promise<Array<ValidationError>> {
  const asValidationError = (err: Error) => (
    err instanceof ValidationError ? err : new ValidationError(err.message, { err })
  );
  try {
    const result = await type.validate(val);
    if (result instanceof Error) return [asValidationError(result)];
    if (_.isArray(result)) return result.filter((e) => e instanceof Error).map(asValidationError);
    if ((result as any) === false) return [new ValidationError('validation failed with `false` return value')];
    return [];
  } catch (err) {
    if (_.isArray(err)) return err.filter((e) => e instanceof Error).map(asValidationError);
    if (err instanceof Error) return [asValidationError(err)];
    return [new ValidationError(`Unexpected non-error thrown during validation - ${err}`)];
  }
}

/** re-wrap a nested validation error with a positional prefix (array index / object key) */
function prefixValidationError(prefix: string, err: ValidationError): ValidationError {
  // keep the severity, so a nested warning (e.g. from `array(url)`) does not become an error
  return new ValidationError(`${prefix} ${err.message}`, { err, tip: err.tip, severity: err.severity });
}

const DEFAULT_ARRAY_SEPARATOR = ',';

export type ArrayDataTypeSettings = {
  /** minimum number of elements */
  minLength?: number;
  /** maximum number of elements */
  maxLength?: number;
  /** exact number of elements */
  isLength?: number;
  /** reject duplicate elements */
  unique?: boolean;
  /**
   * separator used both to split plain-string input (e.g. a process.env override)
   * and to join the value back into a string for process.env injection (default ",")
   */
  separator?: string;
  /**
   * how the value serializes back into process.env - "separator" (default) joins
   * elements with the separator; "json" emits a JSON array string. Composite element
   * types (arrays/objects) always use JSON regardless of this setting.
   */
  format?: 'separator' | 'json';
  /** element type instance - built from the first positional arg of `@type=array(...)` */
  element?: EnvGraphDataType;
  /** element type display name (e.g. `enum`) for messages/descriptions */
  elementTypeName?: string;
};

const ArrayDataType = createEnvGraphDataType((settings?: ArrayDataTypeSettings) => {
  const element = settings?.element ?? StringDataType();
  const elementTypeName = settings?.elementTypeName ?? element.name;
  const separator = settings?.separator ?? DEFAULT_ARRAY_SEPARATOR;
  // composite elements cannot round-trip through a separator-joined string
  const jsonOnly = settings?.format === 'json' || isCompositeCoercedType(element.coercedType);

  return {
    name: 'array',
    icon: 'tabler:brackets',
    typeDescription: `array of ${elementTypeName}`,
    coercedType: { arrayOf: element.coercedType ?? 'string' },
    coerce(rawVal) {
      let arr: Array<unknown>;
      if (Array.isArray(rawVal)) {
        arr = rawVal;
      } else if (_.isString(rawVal)) {
        const trimmed = rawVal.trim();
        if (trimmed === '') {
          // an empty/whitespace-only string means "missing value" - it never becomes an
          // empty array (the explicit `[]` literal is the only way to express one)
          return undefined;
        } else if (trimmed.startsWith('[')) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(trimmed);
          } catch (err) {
            return new CoercionError('Error parsing string starting with `[` as a JSON array', { err: err as Error });
          }
          if (!Array.isArray(parsed)) return new CoercionError('JSON-parsed string value is not an array');
          arr = parsed;
        } else {
          arr = trimmed.split(separator).map((part) => part.trim()).filter((part) => part !== '');
        }
      } else {
        return new CoercionError('Cannot coerce value to an array');
      }

      // coerce each element with the element type, collecting ALL failures (not just the first)
      const coerced: Array<unknown> = [];
      const elementErrors: Array<string> = [];
      for (let i = 0; i < arr.length; i++) {
        try {
          const result = element.coerce(arr[i]);
          if (result instanceof Error) throw result;
          // an element that coerces to missing (e.g. whitespace-only) is not a valid element
          if (result === undefined) throw new CoercionError('Value is empty');
          coerced.push(result);
        } catch (err) {
          elementErrors.push(`[${i}] ${(err as Error).message}`);
        }
      }
      if (elementErrors.length) {
        return new CoercionError(`Invalid array element(s): ${elementErrors.join('; ')}`);
      }
      return coerced;
    },
    async validate(val) {
      const arr = val as Array<unknown>;
      const errors: Array<ValidationError> = [];

      if (settings?.minLength !== undefined) {
        if (arr.length < settings.minLength) {
          errors.push(new ValidationError(`Array must have at least ${settings.minLength} element(s)`));
        }
      } else if (settings?.isLength === undefined && arr.length === 0) {
        // minLength defaults to 1 - an explicitly-empty array is usually a placeholder
        // to fill in, so it must be sanctioned deliberately
        errors.push(new ValidationError('Array must not be empty', { tip: 'set minLength=0 to allow an empty array' }));
      }
      if (settings?.maxLength !== undefined && arr.length > settings.maxLength) {
        errors.push(new ValidationError(`Array must have at most ${settings.maxLength} element(s)`));
      }
      if (settings?.isLength !== undefined && arr.length !== settings.isLength) {
        errors.push(new ValidationError(`Array must have exactly ${settings.isLength} element(s)`));
      }
      if (settings?.unique) {
        const seen = new Set<string | undefined>();
        for (let i = 0; i < arr.length; i++) {
          const key = JSON.stringify(arr[i]);
          if (seen.has(key)) errors.push(new ValidationError(`[${i}] duplicate value`));
          seen.add(key);
        }
      }

      for (let i = 0; i < arr.length; i++) {
        // a scalar element containing the separator would not survive the process.env
        // round-trip (the child would re-split it differently), so we reject it upfront
        if (!jsonOnly && String(arr[i]).includes(separator)) {
          errors.push(new ValidationError(
            `[${i}] value contains the "${separator}" separator and would not round-trip through process.env`,
            { tip: 'set format=json, or use a different separator' },
          ));
        }
        const elementErrors = await runNestedValidate(element, arr[i]);
        errors.push(...elementErrors.map((e) => prefixValidationError(`[${i}]`, e)));
      }

      return errors.length ? errors : true;
    },
    serialize(val) {
      const arr = val as Array<unknown>;
      if (jsonOnly) return JSON.stringify(arr);
      return arr.map((el) => element.serialize(el)).join(separator);
    },
  };
});

export type RecordDataTypeSettings = {
  /** value type instance - built from the first positional arg of `@type=record(...)` */
  values?: EnvGraphDataType;
  /** value type display name for messages/descriptions */
  valuesTypeName?: string;
  /** key validation type instance - built from the `keyType=...` option (e.g. `keyType=enum(a, b)`) */
  keyType?: EnvGraphDataType;
  /** minimum number of entries */
  entriesMinLength?: number;
  /** maximum number of entries */
  entriesMaxLength?: number;
  /** exact number of entries */
  entriesIsLength?: number;
};

const RecordDataType = createEnvGraphDataType((settings?: RecordDataTypeSettings) => {
  const valuesType = settings?.values;
  const keysType = settings?.keyType;

  let coercedType: CoercedType = 'object';
  if (valuesType || keysType) {
    coercedType = {
      recordOf: {
        ...keysType?.coercedType !== undefined ? { keys: keysType.coercedType } : {},
        ...valuesType ? { values: valuesType.coercedType ?? 'string' } : {},
      },
    };
  }

  return {
    name: 'record',
    icon: 'tabler:code-dots',
    typeDescription: valuesType
      ? `record of ${settings?.valuesTypeName ?? valuesType.name} values`
      : 'record (untyped object)',
    coercedType,
    coerce(rawVal) {
      let obj: Record<string, unknown>;
      if (_.isPlainObject(rawVal)) {
        obj = rawVal;
      } else if (_.isString(rawVal)) {
        const trimmed = rawVal.trim();
        if (trimmed === '') {
          // empty/whitespace-only string means "missing value" - never an empty object
          return undefined;
        } else if (trimmed.startsWith('{')) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(trimmed);
          } catch (err) {
            return new CoercionError('Error parsing string starting with `{` as a JSON object', { err: err as Error });
          }
          if (!_.isPlainObject(parsed)) return new CoercionError('JSON-parsed string value is not an object');
          obj = parsed as Record<string, unknown>;
        } else {
          return new CoercionError('Cannot coerce value to an object');
        }
      } else {
        return new CoercionError('Cannot coerce value to an object');
      }

      if (!valuesType) return obj;

      // coerce each value with the values type, collecting ALL failures
      const coerced: Record<string, unknown> = {};
      const valueErrors: Array<string> = [];
      for (const [key, value] of Object.entries(obj)) {
        try {
          const result = valuesType.coerce(value);
          if (result instanceof Error) throw result;
          // a value that coerces to missing (e.g. whitespace-only) would be dropped on serialization
          if (result === undefined) throw new CoercionError('Value is empty');
          coerced[key] = result;
        } catch (err) {
          valueErrors.push(`"${key}" ${(err as Error).message}`);
        }
      }
      if (valueErrors.length) {
        return new CoercionError(`Invalid object value(s): ${valueErrors.join('; ')}`);
      }
      return coerced;
    },
    async validate(val) {
      const obj = val as Record<string, unknown>;
      const errors: Array<ValidationError> = [];

      const entryCount = Object.keys(obj).length;
      if (settings?.entriesMinLength !== undefined) {
        if (entryCount < settings.entriesMinLength) {
          errors.push(new ValidationError(`Object must have at least ${settings.entriesMinLength} entry(s)`));
        }
      } else if (settings?.entriesIsLength === undefined && entryCount === 0) {
        // entriesMinLength defaults to 1 - see the array type's matching default
        errors.push(new ValidationError('Object must not be empty', { tip: 'set entriesMinLength=0 to allow an empty object' }));
      }
      if (settings?.entriesMaxLength !== undefined && entryCount > settings.entriesMaxLength) {
        errors.push(new ValidationError(`Object must have at most ${settings.entriesMaxLength} entry(s)`));
      }
      if (settings?.entriesIsLength !== undefined && entryCount !== settings.entriesIsLength) {
        errors.push(new ValidationError(`Object must have exactly ${settings.entriesIsLength} entry(s)`));
      }

      for (const [key, value] of Object.entries(obj)) {
        if (keysType) {
          // keys are always strings on the wire; run them through the key type's
          // coerce+validate (e.g. enum membership, string pattern)
          let keyErrors: Array<ValidationError>;
          try {
            const coercedKey = keysType.coerce(key);
            if (coercedKey instanceof Error) throw coercedKey;
            if (coercedKey === undefined) throw new ValidationError('Key is empty');
            // keys are stored as written, so a key that coercion would change (trimmed,
            // case-converted) would pass validation but not match lookups by the valid key
            if (_.isString(coercedKey) && coercedKey !== key) {
              throw new ValidationError(`Key must be written exactly as "${coercedKey}"`);
            }
            keyErrors = await runNestedValidate(keysType, coercedKey);
          } catch (err) {
            keyErrors = [err instanceof ValidationError ? err : new ValidationError((err as Error).message)];
          }
          errors.push(...keyErrors.map((e) => prefixValidationError(`"${key}" is not a valid key -`, e)));
        }
        if (valuesType) {
          const valueErrors = await runNestedValidate(valuesType, value);
          errors.push(...valueErrors.map((e) => prefixValidationError(`"${key}"`, e)));
        }
      }

      return errors.length ? errors : true;
    },
    // objects have no meaningful flat-string form, so they always serialize as JSON
    serialize: (val) => JSON.stringify(val),
  };
});

/**
 * Old type names still accepted (with a deprecation warning) and the name that replaced them.
 * TODO: drop in the next major.
 */
export const DEPRECATED_DATA_TYPE_ALIASES: Record<string, string> = {
  'simple-object': 'simpleObject',
};

export const BaseDataTypes: Array<EnvGraphDataTypeFactory> = [
  StringDataType,
  NumberDataType,
  BooleanDataType,
  SimpleObjectDataType,
  EnumDataType,
  EmailDataType,
  UrlDataType,
  DomainDataType,
  IpAddressDataType,
  PortDataType,
  SemverDataType,
  IsoDateDataType,
  TimeZoneDataType,
  UuidDataType,
  Md5DataType,
  DurationDataType,
  ArrayDataType,
  RecordDataType,
];
