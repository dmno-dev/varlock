# @varlock/digitalocean-secrets-plugin

[![npm version](https://img.shields.io/npm/v/@varlock/digitalocean-secrets-plugin.svg)](https://npmx.dev/package/@varlock/digitalocean-secrets-plugin) [![GitHub stars](https://img.shields.io/github/stars/dmno-dev/varlock.svg?style=social&label=Star)](https://github.com/dmno-dev/varlock) [![license](https://img.shields.io/npm/l/@varlock/digitalocean-secrets-plugin.svg)](https://github.com/dmno-dev/varlock/blob/main/LICENSE)

This package is a [Varlock](https://varlock.dev) [plugin](https://varlock.dev/guides/plugins/) that loads secrets from [DigitalOcean Secrets Manager](https://docs.digitalocean.com/products/secrets-manager/) into your configuration.

## Features

- Authenticate with a DigitalOcean personal access token or OAuth access token
- Auto-infer secret names from environment variable names
- Select individual keys using `#` syntax or the named `key` parameter
- Return a complete secret's key-value pairs as JSON
- Apply a configurable `namePrefix` to secret names
- Connect to multiple regions or teams with named plugin instances
- Cache complete secret responses with an optional `cacheTtl`
- Provide actionable errors for authentication, permissions, missing secrets, and missing keys

## Installation

In a JavaScript project with a `package.json` file, install the plugin:

```bash
npm install @varlock/digitalocean-secrets-plugin
```

Then register it without a version number:

```env-spec title=".env.schema"
# @plugin(@varlock/digitalocean-secrets-plugin)
```

When using the standalone binary, register a fixed version:

```env-spec title=".env.schema"
# @plugin(@varlock/digitalocean-secrets-plugin@0.1.0)
```

See the [plugin guide](https://varlock.dev/guides/plugins/#installation) for more information.

## Setup and authentication

Create a DigitalOcean personal access token with the `secret:read` scope, or use an OAuth access token with that scope. Then initialize the plugin with the token and the region containing your secrets.

```env-spec title=".env.schema"
# @plugin(@varlock/digitalocean-secrets-plugin)
# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN)
# ---

# @type=digitalOceanToken
DIGITALOCEAN_TOKEN=
```

The `digitalOceanToken` data type is sensitive and internal by default. Varlock uses the token to resolve secrets without injecting it into your application's environment. Set `@internal=false` if your application also needs the token at runtime.

The plugin reads `DIGITALOCEAN_TOKEN` or `DIGITALOCEAN_ACCESS_TOKEN` from the environment when `token` is omitted. You can therefore initialize it without wiring the token through the schema:

```env-spec title=".env.schema"
# @plugin(@varlock/digitalocean-secrets-plugin)
# @initDo(region=nyc3)
```

Wire the token through a configuration item when you need dynamic resolution, explicit typing, or different tokens for named instances.

### Multiple instances

Use named instances to read from multiple regions or use different tokens:

```env-spec title=".env.schema"
# @initDo(id=us, region=nyc3, token=$US_DIGITALOCEAN_TOKEN)
# @initDo(id=sg, region=sgp1, token=$SG_DIGITALOCEAN_TOKEN)
# ---

# @type=digitalOceanToken
US_DIGITALOCEAN_TOKEN=

# @type=digitalOceanToken
SG_DIGITALOCEAN_TOKEN=

US_DB_PASSWORD=doSecret(us, "app/database#password")
SG_DB_PASSWORD=doSecret(sg, "app/database#password")
```

## Reading secrets

The plugin adds the `doSecret()` resolver function. Each DigitalOcean secret contains a set of string key-value pairs.

For example, if `app/database` contains:

```json
{
  "host": "db.example.com",
  "password": "secret-value"
}
```

You can read individual values:

```env-spec title=".env.schema"
# Using # syntax
DB_HOST=doSecret("app/database#host")
DB_PASSWORD=doSecret("app/database#password")

# Or the named key parameter
DB_PORT=doSecret("app/database", key="port")
```

Read a complete secret as JSON text:

```env-spec title=".env.schema"
DATABASE_CREDENTIALS=doSecret("app/database")
```

The resolved value is:

```json
{"host":"db.example.com","password":"secret-value"}
```

Auto-infer the secret name from the configuration item name:

```env-spec title=".env.schema"
# Fetches the secret named DATABASE_URL and returns its values as JSON
DATABASE_URL=doSecret()
```

Use a named instance:

```env-spec title=".env.schema"
US_DATABASE_URL=doSecret(us, "app/database")
SG_DATABASE_URL=doSecret(sg, "app/database")
```

### Name prefixing

Use `namePrefix` to prepend a path or prefix to every secret name:

```env-spec title=".env.schema"
# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN, namePrefix="prod/")
# ---

# Fetches prod/DATABASE_URL
DATABASE_URL=doSecret()

# Fetches prod/app/database and selects the password key
DB_PASSWORD=doSecret("app/database#password")
```

Dynamic prefixes are also supported:

```env-spec title=".env.schema"
# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN, namePrefix="${ENV}/")
```

### Caching

Set `cacheTtl` to cache complete secret responses:

```env-spec title=".env.schema"
# @initDo(region=nyc3, token=$DIGITALOCEAN_TOKEN, cacheTtl="5m")
```

The plugin caches the complete values object and performs key selection afterward. Reading several keys from one secret therefore shares a cache entry. Caching is disabled by default. See the [caching guide](https://varlock.dev/guides/caching/) for cache mode behavior and CLI controls.

## Reference

### Root decorator

#### `@initDo()`

Initialize a DigitalOcean Secrets Manager plugin instance.

**Parameters:**

- `region: string` (required) - DigitalOcean region containing the secrets, such as `nyc3` or `sgp1`
- `token?: string` - DigitalOcean personal access token or OAuth access token with `secret:read`. Falls back to `DIGITALOCEAN_TOKEN` or `DIGITALOCEAN_ACCESS_TOKEN` in the environment
- `namePrefix?: string` - Prefix prepended to all secret names
- `cacheTtl?: string | number | false` - Cache resolved secret responses for the specified TTL, such as `"5m"`, `"1h"`, or `"forever"`
- `id?: string` - Instance identifier for multiple instances, defaulting to `_default`

### Resolver function

#### `doSecret()`

Fetch a secret from DigitalOcean Secrets Manager.

**Signatures:**

- `doSecret()` - Infer the secret name from the configuration item name and return all values as JSON
- `doSecret(secretId)` - Return all values from the named secret as JSON
- `doSecret(secretId#key)` - Return one selected value
- `doSecret(secretId, key="key")` - Return one selected value using the named parameter
- `doSecret(instanceId, secretId)` - Read from a named instance
- `doSecret(instanceId, secretId#key)` - Read one value from a named instance

The named `key` parameter takes precedence over `#key` syntax.

### Data type

#### `digitalOceanToken`

Represents a DigitalOcean personal access token or OAuth access token. This type is sensitive and internal by default.

```env-spec
# @type=digitalOceanToken
DIGITALOCEAN_TOKEN=
```

## DigitalOcean setup

1. Create a secret in DigitalOcean Secrets Manager and note its name and region.
2. Add one or more key-value pairs to the secret.
3. Create a personal access token with the `secret:read` scope on the team that owns the secret.
4. Inject the token into the environment where Varlock resolves configuration.

See [Secrets Manager documentation](https://docs.digitalocean.com/products/secrets-manager/) and [personal access token instructions](https://docs.digitalocean.com/reference/api/create-personal-access-token/).

## Troubleshooting

### Secret not found

- Verify the secret exists in the configured region.
- Check the complete name after applying `namePrefix`.
- Check that `doSecret()` uses the intended plugin instance.

### Authentication failed

- Verify the token is valid and has not expired.
- Set `DIGITALOCEAN_TOKEN` or `DIGITALOCEAN_ACCESS_TOKEN`, or pass `token` explicitly to `@initDo()`.

### Permission denied

- Ensure the token has the `secret:read` scope.
- Ensure the token belongs to the team that owns the secret.

### Missing key

- Check the key name in the secret's values.
- The error lists the keys returned by DigitalOcean.

### Rate limited

- Retry after the rate-limit window resets.
- Configure `cacheTtl` to reduce repeated API requests.

## Resources

- [DigitalOcean Secrets Manager API](https://docs.digitalocean.com/reference/api/reference/security/#security_get_secret)
- [DigitalOcean Secrets Manager features](https://docs.digitalocean.com/products/secrets-manager/details/features/)
- [`doctl secrets get`](https://docs.digitalocean.com/reference/doctl/reference/secrets/get/)
- [Varlock plugin guide](https://varlock.dev/guides/plugins/)
