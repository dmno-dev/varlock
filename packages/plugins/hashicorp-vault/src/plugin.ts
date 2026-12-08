import {
  type Resolver, type PluginCacheAccessor, plugin, resolveCacheTtl,
} from 'varlock/plugin-lib';
import { BUNDLED_ICONS } from './bundled-icons.gen';
import ky from 'ky';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getOidcToken } from '@env-spec/utils/oidc-tokens';

const { SchemaError, ResolutionError } = plugin.ERRORS;

const VAULT_ICON = 'simple-icons:vault';

plugin.name = 'vault';
const { debug } = plugin;
debug('init - version =', plugin.version);
// capture cache accessor while plugin proxy context is active
let pluginCache: PluginCacheAccessor | undefined;
try {
  pluginCache = plugin.cache;
} catch {
  // cache unavailable in this runtime context
}
plugin.icon = VAULT_ICON;
plugin.bundledIcons = BUNDLED_ICONS;
plugin.standardVars = {
  initDecorator: '@initHcpVault',
  params: {
    url: { key: 'VAULT_ADDR' },
    token: { key: 'VAULT_TOKEN', dataType: 'vaultToken' },
    namespace: { key: 'VAULT_NAMESPACE' },
  },
};

const FIX_AUTH_TIP = [
  'Verify your Vault credentials are configured correctly. Use one of the following options:',
  '  1. Provide a token explicitly via @initHcpVault(token=$VAULT_TOKEN)',
  '  2. Use AppRole auth via @initHcpVault(roleId=..., secretId=...)',
  '  3. Use JWT/OIDC auth via @initHcpVault(jwtRole=...) for deployed environments',
  '  4. Login via the vault CLI (vault login) - the ~/.vault-token file will be used automatically',
].join('\n');

interface CachedToken {
  token: string;
  expiresAt: number;
}

class VaultPluginInstance {
  private url?: string;
  private namespace?: string;
  private token?: string;
  private roleId?: string;
  private secretId?: string;
  private defaultPath?: string;
  private pathPrefix?: string;
  /** explicit KV v2 mount path (may contain multiple segments, e.g. `team-a/kv`) */
  private mount?: string;
  private jwtRole?: string;
  private jwtAuthPath?: string;
  private oidcToken?: string;
  private cachedToken?: CachedToken;
  /** in-flight login promise so concurrent callers share one auth request */
  private loginInFlight?: Promise<string>;
  private secretCache = new Map<string, Promise<Record<string, any>>>();
  /** optional cache TTL - when set, resolved values are cached */
  cacheTtl?: string | number;

  constructor(
    readonly id: string,
  ) {}

  setAuth(
    url?: any,
    namespace?: any,
    token?: any,
    roleId?: any,
    secretId?: any,
    defaultPath?: any,
    pathPrefix?: any,
    jwtRole?: any,
    jwtAuthPath?: any,
    oidcToken?: any,
    mount?: any,
  ) {
    this.url = url ? String(url).replace(/\/+$/, '') : undefined;
    this.namespace = namespace ? String(namespace) : undefined;
    this.token = token ? String(token) : undefined;
    this.roleId = roleId ? String(roleId) : undefined;
    this.secretId = secretId ? String(secretId) : undefined;
    this.defaultPath = defaultPath ? String(defaultPath) : undefined;
    this.pathPrefix = pathPrefix ? String(pathPrefix) : undefined;
    this.jwtRole = jwtRole ? String(jwtRole) : undefined;
    this.jwtAuthPath = jwtAuthPath ? String(jwtAuthPath) : 'jwt';
    this.oidcToken = oidcToken ? String(oidcToken) : undefined;
    const trimmedMount = mount ? String(mount).replace(/^\/+|\/+$/g, '') : '';
    this.mount = trimmedMount || undefined;
    debug(
      'vault instance',
      this.id,
      'set auth - url:',
      this.url,
      'hasToken:',
      !!this.token,
      'hasRoleId:',
      !!this.roleId,
      'jwtRole:',
      this.jwtRole,
      'namespace:',
      this.namespace,
      'defaultPath:',
      this.defaultPath,
      'pathPrefix:',
      this.pathPrefix,
      'mount:',
      this.mount,
    );
  }

  private _cacheKeyIdentity?: string;
  /** short hash identifying which Vault server/namespace is being read, used to namespace cache keys */
  get cacheKeyIdentity() {
    // the secret value at a path is determined by server + namespace (+ explicit mount)
    // (the token only affects authorization, not which value lives at the path)
    // mount is only included when set, so existing cache keys stay valid
    const identityParts: Array<string | undefined> = [this.url, this.namespace];
    if (this.mount) identityParts.push(this.mount);
    this._cacheKeyIdentity ??= createHash('sha256')
      .update(JSON.stringify(identityParts))
      .digest('hex')
      .slice(0, 12);
    return this._cacheKeyIdentity;
  }

  async getVaultToken(): Promise<string> {
    // Check cached token (with 30s buffer)
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 30_000) {
      debug('Using cached Vault token');
      return this.cachedToken.token;
    }

    // 1. Explicit token
    if (this.token) {
      debug('Using explicitly provided Vault token');
      return this.token;
    }

    // Share one in-flight AppRole/JWT login across concurrent callers
    if (this.loginInFlight) {
      debug('Awaiting in-flight Vault login');
      return this.loginInFlight;
    }

    // 2. AppRole auth
    if (this.roleId && this.secretId) {
      this.loginInFlight = this.loginWithAppRole().finally(() => {
        this.loginInFlight = undefined;
      });
      return this.loginInFlight;
    }

    // 3. JWT/OIDC auth
    if (this.jwtRole) {
      this.loginInFlight = this.loginWithJwt().finally(() => {
        this.loginInFlight = undefined;
      });
      return this.loginInFlight;
    }

    // 4. Vault/OpenBao CLI token helper files
    for (const tokenFile of ['.vault-token', '.bao-token']) {
      try {
        const tokenPath = join(homedir(), tokenFile);
        const fileToken = (await readFile(tokenPath, 'utf-8')).trim();
        if (fileToken) {
          debug(`Using token from ~/${tokenFile}`);
          return fileToken;
        }
      } catch {
        debug(`Could not read ~/${tokenFile}`);
      }
    }

    throw new SchemaError('No Vault authentication found', {
      tip: FIX_AUTH_TIP,
    });
  }

  private async loginWithJwt(): Promise<string> {
    if (!this.url) throw new SchemaError('Vault URL is required for JWT auth');

    // Get OIDC token - either explicit or auto-detected from platform
    let jwt: string | undefined = this.oidcToken;
    if (!jwt) {
      const result = await getOidcToken();
      jwt = result?.token;
    }

    if (!jwt) {
      throw new SchemaError('JWT/OIDC auth configured but no token available', {
        tip: [
          'Ensure you are running in an environment that provides OIDC tokens:',
          '  - Vercel (VERCEL_OIDC_TOKEN)',
          '  - GitHub Actions (requires id-token: write permission)',
          '  - Fly.io, GCP Cloud Run, GitLab CI',
          'Or provide an explicit token via @initHcpVault(oidcToken=...)',
        ].join('\n'),
      });
    }

    try {
      const headers: Record<string, string> = {};
      if (this.namespace) headers['X-Vault-Namespace'] = this.namespace;

      const authPath = this.jwtAuthPath || 'jwt';
      const response = await ky.post(`${this.url}/v1/auth/${authPath}/login`, {
        json: { role: this.jwtRole, jwt },
        headers,
      }).json<{ auth: { client_token: string; lease_duration: number } }>();

      const clientToken = response.auth.client_token;
      const leaseDuration = response.auth.lease_duration;

      this.cachedToken = {
        token: clientToken,
        expiresAt: Date.now() + (leaseDuration * 1000),
      };

      debug('Successfully authenticated with JWT/OIDC');
      return clientToken;
    } catch (err: any) {
      let errorMessage = 'JWT/OIDC authentication failed';
      let errorTip: string | undefined;

      if (err.response) {
        const status = err.response.status;
        if (status === 400) {
          errorMessage = 'JWT login failed - invalid token or role';
          errorTip = [
            'Verify your JWT auth configuration:',
            '  - jwtRole: Must match a role configured in Vault\'s JWT auth method',
            '  - The JWT token must satisfy the role\'s bound claims',
            `  - Auth path: auth/${this.jwtAuthPath || 'jwt'}`,
          ].join('\n');
        } else if (status === 403) {
          errorMessage = 'JWT login denied - token does not meet role requirements';
          errorTip = 'Check the bound_claims and bound_audiences on the Vault JWT role';
        } else {
          errorMessage = `JWT login failed (HTTP ${status})`;
        }
      } else if (err.message) {
        errorMessage = `JWT login error: ${err.message}`;
      }

      throw new SchemaError(errorMessage, { tip: errorTip });
    }
  }

  private async loginWithAppRole(): Promise<string> {
    if (!this.url) throw new SchemaError('Vault URL is required for AppRole auth');

    try {
      const headers: Record<string, string> = {};
      if (this.namespace) headers['X-Vault-Namespace'] = this.namespace;

      const response = await ky.post(`${this.url}/v1/auth/approle/login`, {
        json: { role_id: this.roleId, secret_id: this.secretId },
        headers,
      }).json<{ auth: { client_token: string; lease_duration: number } }>();

      const clientToken = response.auth.client_token;
      const leaseDuration = response.auth.lease_duration;

      this.cachedToken = {
        token: clientToken,
        expiresAt: Date.now() + (leaseDuration * 1000),
      };

      debug('Successfully authenticated with AppRole');
      return clientToken;
    } catch (err: any) {
      let errorMessage = 'AppRole authentication failed';
      let errorTip: string | undefined;

      if (err.response) {
        const status = err.response.status;
        if (status === 400) {
          errorMessage = 'AppRole login failed - invalid role_id or secret_id';
          errorTip = [
            'Verify your AppRole credentials:',
            '  - role_id: The UUID of the AppRole role',
            '  - secret_id: A valid secret ID for the role',
            'Generate a new secret_id: vault write -f auth/approle/role/<role>/secret-id',
          ].join('\n');
        } else if (status === 403) {
          errorMessage = 'AppRole login denied - insufficient permissions';
          errorTip = 'Ensure the AppRole auth method is enabled and the role exists';
        } else {
          errorMessage = `AppRole login failed (HTTP ${status})`;
        }
      } else if (err.message) {
        errorMessage = `AppRole login error: ${err.message}`;
      }

      throw new SchemaError(errorMessage, { tip: errorTip });
    }
  }

  /** @internal telemetry: which auth method this instance is configured for (fixed enum, never raw values) */
  get telemetryAuthMethod(): 'token' | 'approle' | 'jwt' | 'cli_file' {
    if (this.token) return 'token';
    if (this.roleId && this.secretId) return 'approle';
    if (this.jwtRole) return 'jwt';
    return 'cli_file';
  }

  /** @internal telemetry: whether a namespace is configured (HCP/enterprise vs OSS) — boolean only, never the namespace string */
  get telemetryUsesNamespace() { return this.namespace != null; }

  buildPath(explicitPath?: string): string {
    let basePath: string;
    if (explicitPath) {
      basePath = explicitPath;
    } else if (this.defaultPath) {
      basePath = this.defaultPath;
    } else {
      throw new ResolutionError('No path specified and no defaultPath configured', {
        tip: 'Either provide a path argument to vaultSecret() or set defaultPath in @initHcpVault()',
      });
    }

    if (this.pathPrefix) {
      const prefix = this.pathPrefix.replace(/\/+$/, '');
      const path = basePath.replace(/^\/+/, '');
      return `${prefix}/${path}`;
    }
    return basePath;
  }

  fetchSecretData(secretPath: string): Promise<Record<string, any>> {
    // Deduplicate concurrent fetches for the same path
    const cached = this.secretCache.get(secretPath);
    if (cached) {
      debug(`Using cached fetch for: ${secretPath}`);
      return cached;
    }

    const promise = this._fetchSecretData(secretPath);
    this.secretCache.set(secretPath, promise);
    // Clear cache entry on failure so retries can try again
    promise.catch(() => this.secretCache.delete(secretPath));
    return promise;
  }

  private async _fetchSecretData(secretPath: string): Promise<Record<string, any>> {
    if (!this.url) {
      throw new SchemaError('Vault URL is required');
    }

    const token = await this.getVaultToken();

    // Split path into mount and secret path for KV v2 API
    // e.g., "secret/apple/music" -> mount="secret", kvPath="apple/music"
    // If an explicit mount is configured, the whole path is inside that mount
    // e.g., mount="team-a/kv", "myapp/config" -> kvPath="myapp/config"
    // API endpoint: GET /v1/{mount}/data/{kvPath}
    const slashIdx = secretPath.indexOf('/');
    let mount: string;
    let kvPath: string;
    if (this.mount) {
      mount = this.mount;
      kvPath = secretPath.replace(/^\/+|\/+$/g, '');
    } else if (slashIdx === -1) {
      mount = secretPath;
      kvPath = '';
    } else {
      mount = secretPath.substring(0, slashIdx);
      kvPath = secretPath.substring(slashIdx + 1);
    }

    const apiUrl = kvPath
      ? `${this.url}/v1/${mount}/data/${kvPath}`
      : `${this.url}/v1/${mount}/data`;

    // full path for messages, including an explicit mount if configured
    const displayPath = this.mount ? [mount, kvPath].filter(Boolean).join('/') : secretPath;

    const headers: Record<string, string> = { 'X-Vault-Token': token };
    if (this.namespace) headers['X-Vault-Namespace'] = this.namespace;

    try {
      debug(`Fetching secret: ${displayPath}`);

      const response = await ky.get(apiUrl, { headers })
        .json<{ data: { data: Record<string, any>; metadata: any } }>();

      const secretData = response.data?.data;
      if (!secretData) {
        throw new ResolutionError('Secret data is empty');
      }

      return secretData;
    } catch (err: any) {
      if (err instanceof ResolutionError) throw err;

      let errorMessage = 'Failed to fetch secret';
      let errorTip: string | undefined;

      if (err.response) {
        const status = err.response.status;

        if (status === 404) {
          errorMessage = `Secret at path "${displayPath}" not found`;
          errorTip = [
            'Verify the secret exists in Vault:',
            this.mount
              ? `  vault kv get -mount=${mount} ${kvPath}`
              : `  vault kv get ${secretPath}`,
            '',
            'Common issues:',
            this.mount
              ? `  - The mount point may be wrong (configured mount="${mount}")`
              : '  - The mount point may be wrong (first path segment). For multi-segment mounts, set mount= in @initHcpVault()',
            '  - The secret path may not exist',
            '  - KV v1 secrets use a different API format',
          ].join('\n');
        } else if (status === 403) {
          errorMessage = `Permission denied for path "${displayPath}"`;
          errorTip = [
            'Ensure your token has the correct policy. Required capability: read',
            'Example policy:',
            `  path "${mount}/data/${kvPath || '*'}" {`,
            '    capabilities = ["read"]',
            '  }',
          ].join('\n');
        } else if (status === 401) {
          errorMessage = 'Vault authentication failed';
          errorTip = [
            'Your token may be expired or invalid',
            FIX_AUTH_TIP,
          ].join('\n');
        } else if (status === 503) {
          errorMessage = 'Vault server is sealed or unavailable';
          errorTip = 'Check that the Vault server is running and unsealed';
        } else {
          try {
            const errorBody = await err.response.json();
            const errors = errorBody.errors?.join('; ') || '';
            errorMessage = `Vault error (HTTP ${status}): ${errors || err.message}`;
          } catch {
            errorMessage = `Vault error (HTTP ${status})`;
          }
        }
      } else if (err.message) {
        errorMessage = `Network error: ${err.message}`;
        errorTip = 'Verify the Vault URL is correct and the server is reachable';
      }

      throw new ResolutionError(errorMessage, {
        tip: errorTip,
      });
    }
  }

  /** extract a value from fetched secret data - a specific key, the single value, or the full JSON blob */
  extractValueFromSecretData(secretData: Record<string, any>, jsonKey?: string): string {
    // If a JSON key is specified, extract it
    if (jsonKey) {
      if (!(jsonKey in secretData)) {
        throw new ResolutionError(`Key "${jsonKey}" not found in secret`, {
          tip: `Available keys: ${Object.keys(secretData).join(', ')}`,
        });
      }
      return String(secretData[jsonKey]);
    }

    // No key specified: if single key, return its value; otherwise return JSON
    const keys = Object.keys(secretData);
    if (keys.length === 1) {
      return String(secretData[keys[0]]);
    }
    return JSON.stringify(secretData);
  }

  async getSecret(secretPath: string, jsonKey?: string): Promise<string> {
    const secretData = await this.fetchSecretData(secretPath);
    return this.extractValueFromSecretData(secretData, jsonKey);
  }
}

const pluginInstances: Record<string, VaultPluginInstance> = {};

plugin.registerRootDecorator({
  name: 'initHcpVault',
  description: 'Initialize a HashiCorp Vault plugin instance for vaultSecret() resolver',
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

    // url is required
    if (!objArgs.url) {
      throw new SchemaError('url parameter is required', {
        tip: 'Provide your Vault server URL: @initHcpVault(url="https://vault.example.com:8200")',
      });
    }

    pluginInstances[id] = new VaultPluginInstance(id);

    return {
      id,
      cacheTtlResolver: objArgs.cacheTtl,
      urlResolver: objArgs.url,
      namespaceResolver: objArgs.namespace,
      tokenResolver: objArgs.token,
      roleIdResolver: objArgs.roleId,
      secretIdResolver: objArgs.secretId,
      defaultPathResolver: objArgs.defaultPath,
      pathPrefixResolver: objArgs.pathPrefix,
      jwtRoleResolver: objArgs.jwtRole,
      jwtAuthPathResolver: objArgs.jwtAuthPath,
      oidcTokenResolver: objArgs.oidcToken,
      mountResolver: objArgs.mount,
    };
  },
  async execute({
    id,
    cacheTtlResolver,
    urlResolver,
    namespaceResolver,
    tokenResolver,
    roleIdResolver,
    secretIdResolver,
    defaultPathResolver,
    pathPrefixResolver,
    jwtRoleResolver,
    jwtAuthPathResolver,
    oidcTokenResolver,
    mountResolver,
  }) {
    const url = await urlResolver.resolve();
    const namespace = await namespaceResolver?.resolve();
    const token = await tokenResolver?.resolve();
    const roleId = await roleIdResolver?.resolve();
    const secretId = await secretIdResolver?.resolve();
    const defaultPath = await defaultPathResolver?.resolve();
    const pathPrefix = await pathPrefixResolver?.resolve();
    const jwtRole = await jwtRoleResolver?.resolve();
    const jwtAuthPath = await jwtAuthPathResolver?.resolve();
    const oidcToken = await oidcTokenResolver?.resolve();
    const mount = await mountResolver?.resolve();
    pluginInstances[id].setAuth(
      url,
      namespace,
      token,
      roleId,
      secretId,
      defaultPath,
      pathPrefix,
      jwtRole,
      jwtAuthPath,
      oidcToken,
      mount,
    );
    const cacheTtl = await resolveCacheTtl(cacheTtlResolver);
    if (cacheTtl !== undefined) {
      pluginInstances[id].cacheTtl = cacheTtl;
    }
  },
});

plugin.registerDataType({
  name: 'vaultToken',
  sensitive: true,
  internal: true,
  typeDescription: 'HashiCorp Vault authentication token',
  docs: [
    {
      description: 'Vault Tokens',
      url: 'https://developer.hashicorp.com/vault/docs/concepts/tokens',
    },
  ],
});

plugin.registerResolverFunction({
  name: 'vaultSecret',
  label: 'Fetch secret from HashiCorp Vault KV v2',
  argsSchema: {
    type: 'mixed',
    arrayMinLength: 0,
    arrayMaxLength: 2,
  },
  process() {
    let instanceId: string;
    let secretRefResolver: Resolver | undefined;
    let keyResolver: Resolver | undefined;
    let returnJson = false;

    // Check for named 'key' parameter
    if (this.objArgs?.key) {
      keyResolver = this.objArgs.key;
    }

    // Check for named 'raw' flag - returns full secret as JSON blob instead of extracting a key
    if (this.objArgs?.raw) {
      if (!this.objArgs.raw.isStatic || this.objArgs.raw.staticValue !== true) {
        throw new SchemaError('Expected raw=true');
      }
      if (keyResolver) {
        throw new SchemaError('Cannot use raw=true with key= parameter', {
          tip: 'Remove the key= parameter, or remove raw=true',
        });
      }
      returnJson = true;
    }

    // Get the item key for auto-inferring the JSON key
    const parent = (this as any).parent;
    const itemKey = parent?.key || '';

    if (!this.arrArgs || this.arrArgs.length === 0) {
      instanceId = '_default';
    } else if (this.arrArgs.length === 1) {
      instanceId = '_default';
      secretRefResolver = this.arrArgs[0];
    } else if (this.arrArgs.length === 2) {
      if (!(this.arrArgs[0].isStatic)) {
        throw new SchemaError('Expected instance id to be a static value');
      } else {
        instanceId = String(this.arrArgs[0].staticValue);
      }
      secretRefResolver = this.arrArgs[1];
    } else {
      throw new SchemaError('Expected 0, 1, or 2 args');
    }

    if (!Object.values(pluginInstances).length) {
      throw new SchemaError('No Vault plugin instances found', {
        tip: 'Initialize at least one Vault instance using the @initHcpVault() root decorator',
      });
    }

    // Make sure instance id is valid
    const selectedInstance = pluginInstances[instanceId];
    if (!selectedInstance) {
      if (instanceId === '_default') {
        throw new SchemaError('Vault plugin instance (without id) not found', {
          tip: [
            'Either remove the `id` param from your @initHcpVault call',
            'or use `vaultSecret(id, secretRef)` to select an instance by id.',
            `Possible ids are: ${Object.keys(pluginInstances).join(', ')}`,
          ].join('\n'),
        });
      } else {
        throw new SchemaError(`Vault plugin instance id "${instanceId}" not found`, {
          tip: [`Valid ids are: ${Object.keys(pluginInstances).join(', ')}`].join('\n'),
        });
      }
    }

    return {
      instanceId, secretRefResolver, keyResolver, itemKey, returnJson,
    };
  },
  async resolve({
    instanceId, secretRefResolver, keyResolver, itemKey, returnJson,
  }) {
    const selectedInstance = pluginInstances[instanceId];

    // Resolve the secret ref (path, possibly with #KEY syntax)
    let secretRef: string | undefined;
    if (secretRefResolver) {
      const resolved = await secretRefResolver.resolve();
      if (typeof resolved !== 'string') {
        throw new SchemaError('Expected secret reference to resolve to a string');
      }
      secretRef = resolved;
    }

    // Parse for explicit JSON key using # syntax
    // e.g., "secret/path#KEY_NAME" -> path="secret/path", explicitKey="KEY_NAME"
    let secretPath: string;
    let explicitKey: string | undefined;
    if (secretRef) {
      const hashIndex = secretRef.indexOf('#');
      if (hashIndex !== -1) {
        secretPath = secretRef.substring(0, hashIndex);
        explicitKey = secretRef.substring(hashIndex + 1);
      } else {
        secretPath = secretRef;
      }
    } else {
      // No path arg — will use defaultPath via buildPath
      secretPath = '';
    }

    // Validate conflicting options
    if (returnJson && explicitKey) {
      throw new SchemaError('Cannot use raw=true with #KEY syntax', {
        tip: 'Remove the #KEY from the path, or remove raw=true',
      });
    }

    // Determine the JSON key to extract:
    // 1. Named 'key' parameter takes highest precedence
    // 2. Explicit #KEY in path
    // 3. json=true skips key extraction entirely
    // 4. Default: use the item key name
    let jsonKey: string | undefined;
    if (keyResolver) {
      const keyValue = await keyResolver.resolve();
      if (typeof keyValue !== 'string') {
        throw new SchemaError('Expected key parameter to resolve to a string');
      }
      jsonKey = keyValue;
    } else if (explicitKey) {
      jsonKey = explicitKey;
    } else if (!returnJson) {
      jsonKey = itemKey || undefined;
    }

    // Build the full path using pathPrefix/defaultPath
    const fullPath = selectedInstance.buildPath(secretPath || undefined);

    // check cache if cacheTtl is configured and cache is available
    if (selectedInstance.cacheTtl !== undefined && pluginCache) {
      // store the full secret data object per path, then extract per lookup
      // (avoids collisions between different #KEY lookups on the same path)
      const cacheKey = `hcpVault:${instanceId}:${selectedInstance.cacheKeyIdentity}:${fullPath}`;
      const secretData = await pluginCache.getOrSet(
        cacheKey,
        selectedInstance.cacheTtl,
        async () => await selectedInstance.fetchSecretData(fullPath),
      );
      if (!secretData || typeof secretData !== 'object') {
        throw new ResolutionError('Cached Vault secret payload has unexpected type (expected object)');
      }
      return selectedInstance.extractValueFromSecretData(secretData, jsonKey);
    }

    return await selectedInstance.getSecret(fullPath, jsonKey);
  },
});

plugin.registerResolverFunction({
  name: 'vaultToken',
  label: 'HashiCorp Vault client token',
  impliesSensitive: true,
  argsSchema: {
    type: 'array',
    arrayMaxLength: 1,
  },
  process() {
    // Optional positional arg = instance id
    let instanceId = '_default';
    if (this.arrArgs?.length) {
      if (!this.arrArgs[0].isStatic) {
        throw new SchemaError('Expected instance id to be a static value');
      }
      instanceId = String(this.arrArgs[0].staticValue);
    }

    if (!Object.values(pluginInstances).length) {
      throw new SchemaError('No Vault plugin instances found', {
        tip: 'Initialize at least one Vault instance using the @initHcpVault() root decorator',
      });
    }

    const selectedInstance = pluginInstances[instanceId];
    if (!selectedInstance) {
      if (instanceId === '_default') {
        throw new SchemaError('Vault plugin instance (without id) not found', {
          tip: [
            'Either remove the `id` param from your @initHcpVault call',
            'or use `vaultToken(id)` to select an instance by id',
            `Possible ids are: ${Object.keys(pluginInstances).join(', ')}`,
          ].join('\n'),
        });
      } else {
        throw new SchemaError(`Vault plugin instance id "${instanceId}" not found`, {
          tip: [`Valid ids are: ${Object.keys(pluginInstances).join(', ')}`].join('\n'),
        });
      }
    }

    return { instanceId };
  },
  async resolve({ instanceId }) {
    return pluginInstances[instanceId].getVaultToken();
  },
});

// Anonymous, non-sensitive usage signals. Strictly sanitized before send.
plugin.registerTelemetryAttributes(() => {
  const instances = Object.values(pluginInstances);
  const authMethods = new Set(instances.map((i) => i.telemetryAuthMethod));
  return {
    // standard attributes
    instance_count: instances.length,
    cache_enabled: instances.some((i) => i.cacheTtl != null),
    // custom attributes
    auth_token: authMethods.has('token'),
    auth_approle: authMethods.has('approle'),
    auth_jwt: authMethods.has('jwt'),
    auth_cli_file: authMethods.has('cli_file'),
    uses_namespace: instances.some((i) => i.telemetryUsesNamespace),
  };
});
