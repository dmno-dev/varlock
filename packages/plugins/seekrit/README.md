# @varlock/seekrit-plugin

Load secrets from a seekrit application environment in Varlock. Set `SEEKRIT_TOKEN` to an environment-bound service token in your shell or CI secret store, then add the plugin to your schema.

```sh
npm install @varlock/seekrit-plugin
```

```env-spec
# @plugin(@varlock/seekrit-plugin)
# @initSeekrit(token=$SEEKRIT_TOKEN)
# ---

# @type=seekritServiceToken @required @proxy=omit
SEEKRIT_TOKEN=

DATABASE_URL=seekrit()
PAYMENTS_KEY=seekrit("STRIPE_SECRET_KEY")
```

Use `@setValuesBulk(seekritBulk())` to load matching schema keys together. The bundled seekrit SDK decrypts the environment in the Varlock process and shares the result across lookups during that load.

The [provider guide](https://varlock.dev/plugins/seekrit/) covers installation, self-hosted endpoints, and bulk loading.
