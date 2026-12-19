import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  afterAll, afterEach, beforeAll, describe, expect, test, vi,
} from 'vitest';
import { pluginTest } from 'varlock/test-helpers';

const PLUGIN_PATH = fileURLToPath(new URL('../dist-test/', import.meta.url));
const testRequire = createRequire(path.join(PLUGIN_PATH, 'plugin.cjs'));
const send = vi.fn();
const originalModules = new Map<string, NodeJS.Module | undefined>();

class MockClient {
  send = send;
}

class MockCommand {}

beforeAll(() => {
  if (!fs.existsSync(path.join(PLUGIN_PATH, 'plugin.cjs'))) {
    throw new Error('dist-test/plugin.cjs is missing. Run `bun run build:test` first (or use `bun run test:ci`)');
  }
  fs.writeFileSync(
    path.join(PLUGIN_PATH, 'package.json'),
    JSON.stringify({ exports: { './plugin': './plugin.cjs' } }),
  );

  const sdkMocks = {
    '@aws-sdk/client-secrets-manager': {
      SecretsManagerClient: MockClient,
      GetSecretValueCommand: MockCommand,
    },
    '@aws-sdk/client-ssm': {
      SSMClient: MockClient,
      GetParameterCommand: MockCommand,
    },
    '@aws-sdk/credential-providers': {
      fromNodeProviderChain: () => async () => ({}),
    },
  };
  for (const [moduleName, exports] of Object.entries(sdkMocks)) {
    const modulePath = testRequire.resolve(moduleName);
    originalModules.set(modulePath, testRequire.cache[modulePath]);
    const mockModule = new Module(modulePath);
    mockModule.filename = modulePath;
    mockModule.loaded = true;
    mockModule.exports = exports;
    testRequire.cache[modulePath] = mockModule;
  }
});

afterEach(() => {
  send.mockReset();
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(path.join(PLUGIN_PATH, 'package.json'), { force: true });
  for (const [modulePath, original] of originalModules) {
    if (original) testRequire.cache[modulePath] = original;
    else delete testRequire.cache[modulePath];
  }
});

describe.each([
  { service: 'Secrets Manager', resolver: 'awsSecret("my-secret")' },
  { service: 'Parameter Store', resolver: 'awsParam("/my-parameter")' },
])('$service authentication errors', ({ resolver }) => {
  test.each([
    { auth: 'named profile', params: ', profile=my-sso-profile' },
    { auth: 'explicit credentials', params: ', accessKeyId=test-key, secretAccessKey=test-secret' },
    { auth: 'default chain', params: '' },
  ])('preserves the SDK message with $auth', async ({ params }) => {
    const sdkMessage = 'The SSO session associated with this profile has expired. '
      + 'To refresh this SSO session run aws sso login --profile my-sso-profile.';
    send.mockRejectedValue(Object.assign(new Error(sdkMessage), { name: 'CredentialsProviderError' }));

    const graph = await pluginTest({
      schema: [
        `# @plugin(${PLUGIN_PATH})`,
        `# @initAws(region=ap-southeast-2${params})`,
        '# ---',
        `SECRET=${resolver}`,
      ].join('\n'),
      expectValues: { SECRET: Error },
    })();

    const errors = graph!.configSchema.SECRET.errors.filter((err) => !err.isWarning);
    expect(errors).toHaveLength(1);
    const message = params ? 'Authentication failed with provided credentials' : 'Authentication failed';
    expect(errors[0].message).toBe(`${resolver.split('(')[0]}(): ${message}`);
    expect(errors[0].tip).toContain(sdkMessage);
    expect(errors[0].tip).toContain(params
      ? 'Verify that your AWS credentials are valid and have the required permissions'
      : 'Verify your AWS credentials are configured correctly');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  { service: 'Secrets Manager', resolver: 'awsSecret("my-secret")' },
  { service: 'Parameter Store', resolver: 'awsParam("/my-parameter")' },
])('$service authentication error detection', ({ resolver }) => {
  const resolverName = resolver.split('(')[0];

  async function getError(sdkError: Error) {
    send.mockRejectedValue(sdkError);
    const graph = await pluginTest({
      schema: [
        `# @plugin(${PLUGIN_PATH})`,
        '# @initAws(region=ap-southeast-2, profile=my-sso-profile)',
        '# ---',
        `SECRET=${resolver}`,
      ].join('\n'),
      expectValues: { SECRET: Error },
    })();
    const errors = graph!.configSchema.SECRET.errors.filter((err) => !err.isWarning);
    expect(errors).toHaveLength(1);
    return errors[0];
  }

  test('treats an expired SSO token (TokenProviderError) as an auth error', async () => {
    const sdkMessage = 'The SSO session token associated with profile=my-sso-profile was found but it is expired.';
    const err = await getError(Object.assign(new Error(sdkMessage), { name: 'TokenProviderError' }));
    expect(err.message).toBe(`${resolverName}(): Authentication failed with provided credentials`);
    expect(err.tip).toContain(sdkMessage);
  });

  test('treats a generic error mentioning credentials as an auth error', async () => {
    const sdkMessage = 'Could not load credentials from any providers';
    const err = await getError(new Error(sdkMessage));
    expect(err.message).toBe(`${resolverName}(): Authentication failed with provided credentials`);
    expect(err.tip).toContain(sdkMessage);
  });

  test('omits an empty SDK message from the tip', async () => {
    const err = await getError(Object.assign(new Error(''), { name: 'CredentialsProviderError' }));
    expect(err.tip).toBe('Verify that your AWS credentials are valid and have the required permissions');
  });
});

describe.each([
  { service: 'Secrets Manager', resolver: 'awsSecret("my-secret")', label: 'secret "my-secret"' },
  { service: 'Parameter Store', resolver: 'awsParam("/my-parameter")', label: 'parameter "/my-parameter"' },
])('$service request timeout', ({ resolver, label }) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('aborts a request that never answers', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    // like the SDK's http handler: wait until the signal aborts, then reject with an AbortError
    send.mockImplementation((_command, options?: { abortSignal?: AbortSignal }) => new Promise((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('Request aborted'), { name: 'AbortError' }));
      if (options?.abortSignal?.aborted) abort();
      else options?.abortSignal?.addEventListener('abort', abort);
    }));

    const graph = await pluginTest({
      schema: [
        `# @plugin(${PLUGIN_PATH})`,
        '# @initAws(region=ap-southeast-2, profile=my-sso-profile)',
        '# ---',
        `SECRET=${resolver}`,
      ].join('\n'),
      expectValues: { SECRET: Error },
    })();

    const errors = graph!.configSchema.SECRET.errors.filter((err) => !err.isWarning);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe(`${resolver.split('(')[0]}(): Timed out fetching ${label} after 30s`);
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
  });
});
