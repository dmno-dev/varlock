import {
  ParsedEnvSpecFunctionArgs, ParsedEnvSpecFunctionCall, ParsedEnvSpecKeyValuePair,
  ParsedEnvSpecStaticValue, ParsedEnvSpecObjectLiteral, ParsedEnvSpecArrayLiteral,
} from './classes';

// const EXPAND_VAR_REGEX_WITH_SIMPLE = /\$({([a-zA-Z_][a-zA-Z0-9_.]*)}|([a-zA-Z_][a-zA-Z0-9_]*))/g;
const EXPAND_VAR_BRACKETED_REGEX = /(?<!\\)\${([a-zA-Z_][a-zA-Z0-9_.]*)((:?-)([^}]+))?}/g;
const EXPAND_VAR_SIMPLE_REGEX = /(?<!\\)\$([a-zA-Z_][a-zA-Z0-9_]*)/g;

type ExecExpansionMatch = {
  index: number;
  0: string;
  1: string;
};

/**
 * Find `$(...)` expansions with balanced parentheses and quote awareness.
 * Unlike `/\$\(([^)]+)\)/g`, this does not stop at the first `)`.
 */
function findExecExpansions(str: string): Array<ExecExpansionMatch> {
  const results: Array<ExecExpansionMatch> = [];
  let i = 0;
  while (i < str.length) {
    // unescaped `$(`
    if (
      str[i] === '$'
      && str[i + 1] === '('
      && (i === 0 || str[i - 1] !== '\\')
    ) {
      const start = i;
      i += 2;
      let depth = 1;
      let inQuote: '"' | "'" | '`' | null = null;
      let escaped = false;
      const cmdStart = i;

      while (i < str.length && depth > 0) {
        const c = str[i];
        if (escaped) {
          escaped = false;
          i++;
          continue;
        }
        if (c === '\\' && inQuote !== "'") {
          escaped = true;
          i++;
          continue;
        }
        if (inQuote) {
          if (c === inQuote) inQuote = null;
        } else if (c === '"' || c === "'" || c === '`') {
          inQuote = c;
        } else if (c === '(') {
          depth++;
        } else if (c === ')') {
          depth--;
        }
        i++;
      }

      if (depth === 0) {
        results.push({
          index: start,
          0: str.slice(start, i),
          1: str.slice(cmdStart, i - 1),
        });
      }
      continue;
    }
    i++;
  }
  return results;
}

/**
 * Build a StaticValue from a slice of a string that has already been parsed.
 *
 * The slice is a piece of a larger string, so it is used exactly as is: it keeps the whitespace
 * next to a $ref (e.g. `drill -Q $HOST`), it is not unescaped a second time, and it is not coerced
 * (in `undefined$FOO` the text `undefined` is just text).
 */
function staticFromExpansionSlice(
  text: string,
  quote: '"' | "'" | '`' | undefined,
): ParsedEnvSpecStaticValue {
  const slice = new ParsedEnvSpecStaticValue({
    rawValue: quote ? `${quote}${text}${quote}` : text,
    quote,
    skipTrim: true,
  });
  slice.value = text;
  return slice;
}

/**
 * Build a StaticValue for the default in `${VAR:-default}`.
 * Unlike the text around an expansion, an unquoted default is a value of its own, so it is coerced like one.
 */
function staticFromExpansionDefault(
  text: string,
  quote: '"' | "'" | '`' | undefined,
): ParsedEnvSpecStaticValue {
  if (quote) return staticFromExpansionSlice(text, quote);
  return new ParsedEnvSpecStaticValue({ rawValue: text, skipTrim: true });
}


function expandExecs(staticVal: ParsedEnvSpecStaticValue, _opts?: {}) {
  if (typeof staticVal.value !== 'string') return staticVal;
  const quote = staticVal.data.quote;
  // single quoted strings are not expanded!
  if (quote === "'") return staticVal;

  const execMatches = findExecExpansions(staticVal.value);

  // if no matches - we just return the original value
  if (execMatches.length === 0) return staticVal;

  // otherwise, we expand the transform each match into `exec` fn calls
  // and return a concat with everything together
  let lastIndex = 0;
  const parts = [] as Array<ParsedEnvSpecStaticValue | ParsedEnvSpecFunctionCall>;
  for (const match of execMatches) {
    // extract text before exec -- ex: `pretext-$(exec command)`
    if (lastIndex < match.index) {
      const preText = staticVal.value.slice(lastIndex, match.index);
      parts.push(staticFromExpansionSlice(preText, quote));
    }

    // extract exec command
    const shellCmd = match[1];
    parts.push(new ParsedEnvSpecFunctionCall({
      name: 'exec',
      args: new ParsedEnvSpecFunctionArgs({
        values: [staticFromExpansionSlice(shellCmd, quote)],
      }),
    }));
    lastIndex = match.index + match[0].length;
  }
  // extract any remaining text after the last exec
  if (lastIndex < staticVal.value.length) {
    const postText = staticVal.value.slice(lastIndex);
    parts.push(staticFromExpansionSlice(postText, quote));
  }

  // if there's only one part, we can just return it (ex: `VAR=$(whoami)`)
  if (parts.length === 1) return parts[0];
  // otherwise we concat all the parts together
  return new ParsedEnvSpecFunctionCall({
    name: 'concat',
    args: new ParsedEnvSpecFunctionArgs({
      values: parts,
    }),
  });
}

function expandRefs(staticVal: ParsedEnvSpecStaticValue, mode: 'simple' | 'bracketed') {
  if (typeof staticVal.value !== 'string') return staticVal;
  const quote = staticVal.data.quote;
  if (quote === "'") return staticVal;

  const varMatches = Array.from(staticVal.value.matchAll(mode === 'simple' ? EXPAND_VAR_SIMPLE_REGEX : EXPAND_VAR_BRACKETED_REGEX));
  if (varMatches.length === 0) return staticVal;

  let lastIndex = 0;
  const parts = [] as Array<any>;
  for (const match of varMatches) {
    // extract text before exec
    if (lastIndex < match.index) {
      const preText = staticVal.value.slice(lastIndex, match.index);
      parts.push(staticFromExpansionSlice(preText, quote));
    }

    // extract var
    const varName = match[1];
    let defaultOperator: string | undefined; // ex: ":-" or "-"
    let defaultVal: string | undefined; // currently not doing any fancy parsing on this, will just be a string
    if (mode === 'bracketed') {
      // TODO: do we want to support different behaviour based on the operator?
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      defaultOperator = match[3];
      defaultVal = match[4];
    }
    const refFnCall = new ParsedEnvSpecFunctionCall({
      name: 'ref',
      args: new ParsedEnvSpecFunctionArgs({
        values: [new ParsedEnvSpecStaticValue({ rawValue: varName })],
      }),
    });
    if (defaultVal) {
      parts.push(new ParsedEnvSpecFunctionCall({
        name: 'fallback',
        args: new ParsedEnvSpecFunctionArgs({
          values: [refFnCall, staticFromExpansionDefault(defaultVal, quote)],
        }),
      }));
    } else {
      parts.push(refFnCall);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < staticVal.value.length) {
    const postText = staticVal.value.slice(lastIndex);
    parts.push(staticFromExpansionSlice(postText, quote));
  }

  // if only a single part, just return it (ex: `VAR=${OTHERVAR}`)
  if (parts.length === 1) return parts[0];
  // otherwise, concat all the parts together
  return new ParsedEnvSpecFunctionCall({
    name: 'concat',
    args: new ParsedEnvSpecFunctionArgs({
      values: parts,
    }),
  });
}


type ParsedEnvSpecValueNode = ParsedEnvSpecStaticValue
| ParsedEnvSpecFunctionCall | ParsedEnvSpecFunctionArgs | ParsedEnvSpecKeyValuePair
| ParsedEnvSpecObjectLiteral | ParsedEnvSpecArrayLiteral;

/**
 * helper used by expansion to recursively expand values
 * */
function expandHelper(
  val: ParsedEnvSpecValueNode,
  expandStaticFn: (staticVal: ParsedEnvSpecStaticValue) => ParsedEnvSpecValueNode,
): ParsedEnvSpecValueNode {
  // if function call, expand each arg
  if (val instanceof ParsedEnvSpecFunctionCall) {
    const fnName = val.name;
    // expand each arg, and then flatten unnecessery nested concat fns
    const newConcatArgs = [] as Array<ParsedEnvSpecValueNode>;
    val.data.args.values.forEach((v) => {
      const expandedArg = expandHelper(v, expandStaticFn);
      // special case for concat so we flatten unnecessery nested concat fns
      if (
        fnName === 'concat'
        && expandedArg instanceof ParsedEnvSpecFunctionCall
        && expandedArg.name === 'concat'
      ) {
        newConcatArgs.push(...expandedArg.data.args.values);
      } else {
        newConcatArgs.push(expandedArg);
      }
    });

    return new ParsedEnvSpecFunctionCall({
      name: fnName,
      args: new ParsedEnvSpecFunctionArgs({
        values: newConcatArgs as any,
        _location: val.data.args.data._location,
      }),
      _location: val.data._location,
    });
  } else if (val instanceof ParsedEnvSpecFunctionArgs) {
    // expand each arg
    const newArgs = val.data.values.map((v) => expandHelper(v, expandStaticFn));
    return new ParsedEnvSpecFunctionArgs({
      values: newArgs as any,
      _location: val.data._location,
    });
  } else if (val instanceof ParsedEnvSpecObjectLiteral) {
    // expand each entry's value
    const newValues = val.data.values.map((v) => expandHelper(v, expandStaticFn));
    return new ParsedEnvSpecObjectLiteral({
      values: newValues as any,
      _location: val.data._location,
    });
  } else if (val instanceof ParsedEnvSpecArrayLiteral) {
    // expand each element
    const newValues = val.data.values.map((v) => expandHelper(v, expandStaticFn));
    return new ParsedEnvSpecArrayLiteral({
      values: newValues as any,
      _location: val.data._location,
    });
  // if key-value pair, expand value
  } else if (val instanceof ParsedEnvSpecKeyValuePair) {
    const expandedVal = expandHelper(val.value, expandStaticFn);
    if (expandedVal instanceof ParsedEnvSpecKeyValuePair) throw new Error('Nested key-value pair found in concat');
    return new ParsedEnvSpecKeyValuePair({
      key: val.key,
      val: expandedVal as any,
    });
  } else if (val instanceof ParsedEnvSpecStaticValue) {
    // here we actually do the expansion on string values

    // skip expansion if value is number/boolean/etc
    if (typeof val.value !== 'string') return val;
    // skip expansion on single-quoted strings
    if (val.data.quote === "'") return val;

    return expandStaticFn(val);
  }
  throw new Error('Unknown value type');
}

/**
 * takes in a value node and runs expansion (execs, refs) according to options
 * returns a new value node with all expansions applied
 * */
export function expand(
  val: ParsedEnvSpecValueNode,
  // TODO: add options to enable/disable specific expansion types and handling
  _opts?: {},
): ParsedEnvSpecValueNode {
  // TODO: add options
  let expandedVal = val;
  expandedVal = expandHelper(expandedVal, (v) => expandExecs(v));
  expandedVal = expandHelper(expandedVal, (v) => expandRefs(v, 'simple'));
  expandedVal = expandHelper(expandedVal, (v) => expandRefs(v, 'bracketed'));
  return expandedVal;
}
