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
  fs.unlinkSync(path.join(PLUGIN_PATH, 'package.json'));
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
