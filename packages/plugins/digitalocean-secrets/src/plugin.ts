import {
  type Resolver, type PluginCacheAccessor, plugin, resolveCacheTtl,
} from 'varlock/plugin-lib';
import { BUNDLED_ICONS } from './bundled-icons.gen';
import { lookupJsonKey } from './json-key';
import { createInstanceRegistry } from './instance-registry';
import {
  DigitalOceanApiError, fetchDigitalOceanSecretValues,
} from './digitalocean-api';

import { createHash } from 'node:crypto';

const { SchemaError, ResolutionError } = plugin.ERRORS;

const DIGITALOCEAN_ICON = 'simple-icons:digitalocean';

plugin.name = 'digitalocean';
const { debug } = plugin;
debug('init - version =', plugin.version);
plugin.icon = DIGITALOCEAN_ICON;
plugin.bundledIcons = BUNDLED_ICONS;

// capture cache accessor while the plugin proxy context is active
// (the `plugin` proxy is only valid during module initialization, not during resolve())
let pluginCache: PluginCacheAccessor | undefined;
try {
  pluginCache = plugin.cache;
} catch {
  // cache not available (e.g., no encryption key)
}

plugin.standardVars = {
  initDecorator: '@initDo',
  params: {
    token: {
      key: ['DIGITALOCEAN_TOKEN', 'DIGITALOCEAN_ACCESS_TOKEN'],
      dataType: 'digitalOceanToken',
    },
  },
};

const FIX_AUTH_TIP = [
  'Verify your DigitalOcean token is configured correctly:',
  '  1. Set DIGITALOCEAN_TOKEN or DIGITALOCEAN_ACCESS_TOKEN',
  '  2. Provide a token explicitly via @initDo(token=$DIGITALOCEAN_TOKEN, ...)',
  '  3. Use a personal access token or OAuth access token with the secret:read scope',
].join('\n');

class DigitalOceanPluginInstance {
  private region?: string;
  private token?: string;
  private namePrefix?: string;
  /** optional cache TTL - when set, resolved values are cached */
  cacheTtl?: string | number;

  constructor(
    readonly id: string,
  ) {
  }

  private _cacheKeyIdentity?: string;
  /** short hash identifying which token and region is being read, used to namespace cache keys */
  get cacheKeyIdentity() {
    // the token identifies the team and is hashed, never stored raw in the key
    this._cacheKeyIdentity ??= createHash('sha256')
      .update(JSON.stringify([this.region, this.token]))
      .digest('hex')
      .slice(0, 12);
    return this._cacheKeyIdentity;
  }

  setAuth(
    region?: any,
    token?: any,
    namePrefix?: any,
  ) {
    this.region = region ? String(region) : undefined;
    this.token = token ? String(token) : undefined;
    this.namePrefix = namePrefix ? String(namePrefix) : undefined;
    debug(
      'digitalocean instance',
      this.id,
      'set auth - region:',
      this.region,
      'hasToken:',
      !!this.token,
      'namePrefix:',
      this.namePrefix,
    );
  }

  applyNamePrefix(name: string): string {
    if (this.namePrefix) {
      return this.namePrefix + name;
    }
    return name;
  }

  private async fetchSecret(secretId: string): Promise<string> {
    if (!this.region) {
      throw new SchemaError('DigitalOcean region is required', {
        tip: 'Set region in the @initDo() decorator',
      });
    }
    if (!this.token) {
      throw new SchemaError('DigitalOcean token is required', {
        tip: FIX_AUTH_TIP,
      });
    }

    try {
      const values = await fetchDigitalOceanSecretValues({
        secretId,
        region: this.region,
        token: this.token,
      });
      return JSON.stringify(values);
    } catch (err) {
      if (err instanceof DigitalOceanApiError) {
        const apiDetail = err.apiMessage ? `DigitalOcean says: ${err.apiMessage}` : undefined;
        if (err.status === 400) {
          throw new ResolutionError(`Invalid request for secret "${secretId}"`, {
            tip: [
              `Verify the secret name and region "${this.region}"`,
              'Secret names begin with a letter and may contain letters, numbers, dots, hyphens, underscores, and slashes',
              apiDetail,
            ].filter(Boolean).join('\n'),
          });
        }
        if (err.status === 401) {
          throw new ResolutionError('DigitalOcean authentication failed', {
            tip: [FIX_AUTH_TIP, apiDetail].filter(Boolean).join('\n'),
          });
        }
        if (err.status === 403) {
          throw new ResolutionError(`Permission denied accessing secret "${secretId}"`, {
            tip: [
              'Ensure the token has the secret:read scope',
              'Ensure the token has access to the team that owns the secret',
              apiDetail,
            ].filter(Boolean).join('\n'),
          });
        }
        if (err.status === 404) {
          throw new ResolutionError(`Secret "${secretId}" not found in region "${this.region}"`, {
            tip: [
              'Verify the secret exists in DigitalOcean Secrets Manager',
              'Check the secret name and region, including any configured namePrefix',
              apiDetail,
            ].filter(Boolean).join('\n'),
          });
        }
        if (err.status === 429) {
          throw new ResolutionError(`Rate limited while fetching secret "${secretId}"`, {
            tip: 'Try again later or configure cacheTtl in @initDo() to reduce API requests',
          });
        }
        throw new ResolutionError(err.message);
      }

      const errorMessage = err instanceof Error ? err.message : String(err);
      throw new ResolutionError(`DigitalOcean Secrets Manager error: ${errorMessage}`);
    }
  }

  async getSecret(secretId: string, jsonKey?: string): Promise<string> {
    const secretValue = await this.fetchSecret(secretId);
    return this.extractJsonKeyFromSecret(secretValue, jsonKey);
  }

  extractJsonKeyFromSecret(secretValue: string, jsonKey?: string): string {
    if (!jsonKey) return secretValue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(secretValue);
    } catch (err) {
      throw new ResolutionError(`Failed to parse secret values as JSON: ${err instanceof Error ? err.message : String(err)}`, {
        tip: 'Ensure the secret values are valid JSON when extracting a specific key',
      });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
      || Object.values(parsed).some((value) => typeof value !== 'string')) {
      throw new ResolutionError('Secret values are not a flat key/value map of strings');
    }
    const result = lookupJsonKey(parsed as Record<string, string>, jsonKey);
    if (!result.found) {
      throw new ResolutionError(`Key "${jsonKey}" not found in secret values`, {
        tip: `Available keys: ${result.availableKeys.join(', ')}`,
      });
    }
    return result.value;
  }
}

const pluginInstances = createInstanceRegistry<DigitalOceanPluginInstance>();

/** @internal telemetry: whether the schema references DigitalOcean Secrets Manager */
let usedSecretsManager = false;

plugin.registerRootDecorator({
  name: 'initDo',
  description: 'Initialize a DigitalOcean plugin instance for the doSecret() resolver',
  isFunction: true,
  async process(argsVal) {
    const objArgs = argsVal.objArgs;
    if (!objArgs) throw new SchemaError('Expected some args');

    // Validate id is static
    if (objArgs.id && !objArgs.id.isStatic) {
      throw new SchemaError('Expected id to be static');
    }
    const id = String(objArgs?.id?.staticValue || '_default');
    if (pluginInstances[id]) {
      throw new SchemaError(`Instance with id "${id}" already initialized`);
    }

    if (!objArgs.region) {
      throw new SchemaError('Region parameter is required');
    }
    pluginInstances[id] = new DigitalOceanPluginInstance(id);

    return {
      id,
      regionResolver: objArgs.region,
      tokenResolver: objArgs.token,
      namePrefixResolver: objArgs.namePrefix,
      cacheTtlResolver: objArgs.cacheTtl,
    };
  },
  async execute({
    id,
    regionResolver,
    tokenResolver,
    namePrefixResolver,
    cacheTtlResolver,
  }) {
    const region = await regionResolver.resolve();
    const token = await tokenResolver?.resolve()
      || process.env.DIGITALOCEAN_TOKEN
      || process.env.DIGITALOCEAN_ACCESS_TOKEN;
    const namePrefix = await namePrefixResolver?.resolve();
    pluginInstances[id].setAuth(
      region,
      token,
      namePrefix,
    );
    const cacheTtl = await resolveCacheTtl(cacheTtlResolver);
    if (cacheTtl !== undefined) {
      pluginInstances[id].cacheTtl = cacheTtl;
    }
  },
});

plugin.registerDataType({
  name: 'digitalOceanToken',
  sensitive: true,
  internal: true,
  typeDescription: 'DigitalOcean personal access token or OAuth access token for Secrets Manager',
  docs: [
    {
      description: 'Creating a DigitalOcean personal access token',
      url: 'https://docs.digitalocean.com/reference/api/create-personal-access-token/',
    },
    {
      description: 'DigitalOcean API token scopes',
      url: 'https://docs.digitalocean.com/reference/api/scopes/',
    },
  ],
});

plugin.registerResolverFunction({
  name: 'doSecret',
  label: 'Fetch secret from DigitalOcean Secrets Manager',
  argsSchema: {
    type: 'mixed',
    arrayMinLength: 0,
  },
  process() {
    usedSecretsManager = true;
    let instanceId: string;
    let secretIdResolver: Resolver;
    let keyResolver: Resolver | undefined;

    // Check for named 'key' parameter
    if (this.objArgs?.key) {
      keyResolver = this.objArgs.key;
    }

    if (!this.arrArgs || this.arrArgs.length === 0) {
      // DigitalOcean secrets are always key/value sets, so inferring the secret name
      // from the item key would only ever return a JSON blob. Require an explicit name.
      throw new SchemaError('doSecret() requires a secret name', {
        tip: [
          'DigitalOcean secrets hold multiple key/value pairs, so pass the secret name and the key to select',
          'e.g. doSecret("app/database#password") or doSecret("app/database", key="password")',
        ].join('\n'),
      });
    } else if (this.arrArgs.length === 1) {
      instanceId = '_default';
      secretIdResolver = this.arrArgs[0];
    } else if (this.arrArgs.length === 2) {
      if (!(this.arrArgs[0].isStatic)) {
        throw new SchemaError('Expected instance id to be a static value');
      } else {
        instanceId = String(this.arrArgs[0].staticValue);
      }
      secretIdResolver = this.arrArgs[1];
    } else {
      throw new SchemaError('Expected 1 or 2 args');
    }

    if (!Object.values(pluginInstances).length) {
      throw new SchemaError('No DigitalOcean plugin instances found', {
        tip: 'Initialize at least one DigitalOcean plugin instance using the @initDo root decorator',
      });
    }

    // Make sure instance id is valid
    const selectedInstance = pluginInstances[instanceId];
    if (!selectedInstance) {
      if (instanceId === '_default') {
        throw new SchemaError('DigitalOcean plugin instance (without id) not found', {
          tip: [
            'Either remove the `id` param from your @initDo call',
            'or use `doSecret(id, secretId)` to select an instance by id.',
            `Possible ids are: ${Object.keys(pluginInstances).join(', ')}`,
          ].join('\n'),
        });
      } else {
        throw new SchemaError(`DigitalOcean plugin instance id "${instanceId}" not found`, {
          tip: [`Valid ids are: ${Object.keys(pluginInstances).join(', ')}`].join('\n'),
        });
      }
    }

    return {
      instanceId, secretIdResolver, keyResolver,
    };
  },
  async resolve({
    instanceId, secretIdResolver, keyResolver,
  }) {
    const selectedInstance = pluginInstances[instanceId];

    const secretIdWithKey = await secretIdResolver.resolve();
    if (typeof secretIdWithKey !== 'string') {
      throw new SchemaError('Expected secret ID to resolve to a string');
    }

    // Parse the secret ID for key extraction (using # syntax)
    let secretId: string;
    let jsonKey: string | undefined;
    const hashIndex = secretIdWithKey.indexOf('#');
    if (hashIndex !== -1) {
      secretId = secretIdWithKey.substring(0, hashIndex);
      jsonKey = secretIdWithKey.substring(hashIndex + 1);
    } else {
      secretId = secretIdWithKey;
    }

    // Named 'key' parameter takes precedence over # syntax
    if (keyResolver) {
      const keyValue = await keyResolver.resolve();
      if (typeof keyValue !== 'string') {
        throw new SchemaError('Expected key parameter to resolve to a string');
      }
      jsonKey = keyValue;
    }

    // Apply namePrefix
    const finalSecretId = selectedInstance.applyNamePrefix(secretId);

    // check cache if cacheTtl is configured and cache is available
    if (selectedInstance.cacheTtl !== undefined && pluginCache) {
      // store the full secret payload, then apply key extraction per lookup.
      // This avoids cache collisions between doSecret("x#foo") and doSecret("x#bar").
      const cacheKey = `doSecret:${instanceId}:${selectedInstance.cacheKeyIdentity}:${finalSecretId}`;
      const fullSecretValue = await pluginCache.getOrSet(
        cacheKey,
        selectedInstance.cacheTtl,
        async () => await selectedInstance.getSecret(finalSecretId),
      );
      if (typeof fullSecretValue !== 'string') {
        throw new ResolutionError('Cached DigitalOcean secret value has unexpected type (expected string)');
      }
      return selectedInstance.extractJsonKeyFromSecret(fullSecretValue, jsonKey);
    }

    const secretValue = await selectedInstance.getSecret(finalSecretId, jsonKey);
    return secretValue;
  },
});

// Anonymous, non-sensitive usage signals. Strictly sanitized before send.
plugin.registerTelemetryAttributes(() => {
  const instances = Object.values(pluginInstances);
  return {
    // standard attributes
    instance_count: instances.length,
    cache_enabled: instances.some((i) => i.cacheTtl != null),
    // custom attributes
    uses_secrets_manager: usedSecretsManager,
  };
});
