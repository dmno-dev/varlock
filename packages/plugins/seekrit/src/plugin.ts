import {
  DEFAULT_API_URL, interpolateSecrets, Seekrit, SeekritApiError, SeekritCryptoError, SeekritReferenceError,
} from '@seekrit/sdk';
import { plugin, ResolutionError, SchemaError } from 'varlock/plugin-lib';

plugin.name = 'seekrit';
plugin.standardVars = {
  initDecorator: '@initSeekrit',
  params: { token: { key: 'SEEKRIT_TOKEN', dataType: 'seekritServiceToken' } },
};

plugin.registerDataType({
  name: 'seekritServiceToken',
  typeDescription: 'A seekrit service token bound to an application environment',
  sensitive: true,
  internal: true,
});

let client: Seekrit | undefined;
let snapshot: Promise<Record<string, string>> | undefined;

plugin.registerRootDecorator({
  name: 'initSeekrit',
  isFunction: true,
  process(args) {
    const { token, apiUrl } = args.objArgs ?? {};
    if (!token || args.arrArgs?.length || Object.keys(args.objArgs ?? {}).some((key) => key !== 'token' && key !== 'apiUrl')) {
      throw new SchemaError('Use @initSeekrit(token=$SEEKRIT_TOKEN) with an optional apiUrl');
    }
    return { token, apiUrl };
  },
  async execute(args) {
    if (client) throw new SchemaError('Define @initSeekrit once per active schema');
    const token = await args.token.resolve();
    const apiUrl = args.apiUrl ? await args.apiUrl.resolve() : DEFAULT_API_URL;
    if (typeof token !== 'string' || !token) throw new ResolutionError('A seekrit service token is required');
    if (typeof apiUrl !== 'string' || !URL.canParse(apiUrl) || !/^https?:\/\//i.test(apiUrl)) {
      throw new ResolutionError('seekrit apiUrl must be an HTTP or HTTPS URL');
    }
    client = new Seekrit({ token, apiUrl, interpolate: false });
  },
});

async function loadValues(source: Seekrit) {
  try {
    const values = await source.resolve();
    // seekrit stores managed agent login files alongside secrets. Exclude them
    // before expanding references, as the seekrit CLI does for env exports.
    const env = Object.fromEntries(Object.entries(values).filter(([, value]) => !value.startsWith('{"kind":"seekrit.agent-login/')));
    return interpolateSecrets(env).values;
  } catch (err) {
    // Server response bodies can contain arbitrary text. Report the failure
    // without including response contents or credential material in diagnostics.
    if (err instanceof SeekritApiError) throw new ResolutionError(`seekrit returned HTTP ${err.status}`);
    if (err instanceof SeekritCryptoError || err instanceof SeekritReferenceError) {
      throw new ResolutionError(`Could not resolve the seekrit environment (${err.code})`);
    }
    throw new ResolutionError('Could not load the seekrit environment. Check the API URL and connectivity.');
  }
}

function readValues() {
  if (!client) throw new ResolutionError('Initialize the provider with @initSeekrit(token=$SEEKRIT_TOKEN)');
  snapshot ??= loadValues(client);
  return snapshot;
}

plugin.registerResolverFunction({
  name: 'seekrit',
  label: 'Read a seekrit secret',
  impliesSensitive: true,
  argsSchema: { type: 'array', arrayMaxLength: 1 },
  process() {
    const name = this.arrArgs?.[0];
    // Other provider plugins also infer the name from the enclosing config item.
    const itemKey = (this as unknown as { parent?: { key?: string } }).parent?.key;
    if (!name && !itemKey) throw new SchemaError('Supply a secret name when seekrit() is used outside a config item');
    return { name, itemKey };
  },
  async resolve({ name, itemKey }) {
    const key = name ? await name.resolve() : itemKey;
    if (typeof key !== 'string' || !key) throw new ResolutionError('seekrit requires a secret name');
    const values = await readValues();
    if (!Object.hasOwn(values, key)) throw new ResolutionError(`No secret named ${key} in this seekrit environment`);
    return values[key];
  },
});

plugin.registerResolverFunction({
  name: 'seekritBulk',
  label: 'Load a seekrit environment',
  impliesSensitive: true,
  argsSchema: { type: 'array', arrayMaxLength: 0 },
  async resolve() { return JSON.stringify(await readValues()); },
});
