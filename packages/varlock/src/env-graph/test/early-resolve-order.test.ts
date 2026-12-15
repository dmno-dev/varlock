import { describe, test } from 'vitest';
import outdent from 'outdent';
import { envFilesTest } from './helpers/generic-test';

/**
 * Tests that @import(enabled=...) and @disable(...) correctly resolve
 * variables that are set in gitignored files (.env, .env.local, .env.ENV, .env.ENV.local).
 *
 * The bug: early resolution of these directives happens before gitignored
 * files are loaded, so values from .env.local etc. are not available.
 */

describe('early resolve order - @import enabled with values from local files', () => {
  for (const file of ['.env', '.env.local', '.env.dev', '.env.dev.local']) {
    test(`import enabled condition resolves var set in ${file}`, envFilesTest({
      files: {
        '.env.schema': outdent`
          # @currentEnv=$APP_ENV
          # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
          # ---
          APP_ENV=dev
          AUTH_MODE=none
        `,
        [file]: 'AUTH_MODE=azure',
        '.env.azure': 'AZURE_CLIENT_ID=some-client-id',
      },
      expectValues: {
        AUTH_MODE: 'azure',
        AZURE_CLIENT_ID: 'some-client-id',
      },
    }));
  }

  test('import stays disabled when .env.local does NOT set the enabling value', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.local': 'AUTH_MODE=none',
      '.env.azure': 'AZURE_CLIENT_ID=some-client-id',
    },
    expectValues: {
      AUTH_MODE: 'none',
    },
    expectNotInSchema: ['AZURE_CLIENT_ID'],
  }));
});

describe('early resolve order - import in env-specific file with values from local files', () => {
  test('import in .env.ENV can be enabled by a value in .env.ENV.local', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.dev': outdent`
        # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
        # ---
      `,
      '.env.dev.local': 'AUTH_MODE=azure',
      '.env.azure': 'AZURE_CLIENT_ID=some-client-id',
    },
    expectValues: {
      AUTH_MODE: 'azure',
      AZURE_CLIENT_ID: 'some-client-id',
    },
  }));

  test('import in .env.ENV stays disabled when .env.ENV.local does not set the enabling value', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.dev': outdent`
        # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
        # ---
      `,
      '.env.dev.local': 'AUTH_MODE=none',
      '.env.azure': 'AZURE_CLIENT_ID=some-client-id',
    },
    expectValues: {
      AUTH_MODE: 'none',
    },
    expectNotInSchema: ['AZURE_CLIENT_ID'],
  }));
});

describe('early resolve order - @disable with values from local files', () => {
  for (const file of ['.env', '.env.local', '.env.dev', '.env.dev.local']) {
    test(`@disable condition resolves var set in ${file}`, envFilesTest({
      files: {
        '.env.schema': outdent`
          # @currentEnv=$APP_ENV
          # @import(./.env.azure)
          # ---
          APP_ENV=dev
          AUTH_MODE=none
        `,
        [file]: 'AUTH_MODE=azure',
        '.env.azure': outdent`
          # @disable=not(eq($AUTH_MODE, "azure"))
          # ---
          AZURE_CLIENT_ID=some-client-id
        `,
      },
      expectValues: {
        AUTH_MODE: 'azure',
        AZURE_CLIENT_ID: 'some-client-id',
      },
    }));
  }

  test('file stays disabled when .env.local does NOT set the enabling value', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.azure)
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.local': 'AUTH_MODE=none',
      '.env.azure': outdent`
        # @disable=not(eq($AUTH_MODE, "azure"))
        # ---
        AZURE_CLIENT_ID=some-client-id
      `,
    },
    expectValues: {
      AUTH_MODE: 'none',
    },
    expectNotInSchema: ['AZURE_CLIENT_ID'],
  }));
});

describe('early resolve order - error when later file redefines early-resolved item', () => {
  test('error when env-specific file redefines the @currentEnv item', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
        ITEM1=val-from-schema
      `,
      '.env.dev': 'APP_ENV=staging',
    },
    expectError: true,
  }));

  test('error when imported file redefines item used in @import enabled condition', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.local': 'AUTH_MODE=azure',
      '.env.azure': outdent`
        AUTH_MODE=none
        AZURE_CLIENT_ID=some-client-id
      `,
    },
    expectError: true,
  }));

  test('error when imported file redefines item used in @disable condition', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.azure)
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.local': 'AUTH_MODE=azure',
      '.env.azure': outdent`
        # @disable=not(eq($AUTH_MODE, "azure"))
        # ---
        AUTH_MODE=none
        AZURE_CLIENT_ID=some-client-id
      `,
    },
    expectError: true,
  }));

  test('no error when imported file defines a different item (not the early-resolved one)', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.local': 'AUTH_MODE=azure',
      '.env.azure': 'AZURE_CLIENT_ID=some-client-id',
    },
    expectValues: {
      AUTH_MODE: 'azure',
      AZURE_CLIENT_ID: 'some-client-id',
    },
  }));

  test('no error when imported file sets the same value as early-resolved', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.azure, enabled=eq($AUTH_MODE, "azure"))
        # ---
        APP_ENV=dev
        AUTH_MODE=none
      `,
      '.env.local': 'AUTH_MODE=azure',
      '.env.azure': outdent`
        AUTH_MODE=azure
        AZURE_CLIENT_ID=some-client-id
      `,
    },
    expectValues: {
      AUTH_MODE: 'azure',
      AZURE_CLIENT_ID: 'some-client-id',
    },
  }));

  test('no error when env-specific file sets the same value as early-resolved @currentEnv item', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
        ITEM1=val-from-schema
      `,
      '.env.dev': outdent`
        ITEM1=val-from-dev
        APP_ENV=dev
      `,
    },
    expectValues: {
      ITEM1: 'val-from-dev',
      APP_ENV: 'dev',
    },
  }));

  test('no error when later file only adds decorators to early-resolved item (no value)', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
        ITEM1=val-from-schema
      `,
      '.env.dev': outdent`
        # ---
        # @required
        APP_ENV=
        ITEM1=val-from-dev
      `,
    },
    expectValues: {
      ITEM1: 'val-from-dev',
      APP_ENV: 'dev',
    },
  }));
});

// A process env override beats every file, so a file value can never contradict a decision made from it.
// These schemas load fine without the override, and used to fail only once it was set (typically in CI or prod).
describe('early resolve order - process env override on an early-resolved item', () => {
  test('imported file restating the env flag default is fine when the flag is overridden', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # @import(./.env.shared)
        # ---
        APP_ENV=dev
        WHICH=none
      `,
      '.env.shared': outdent`
        APP_ENV=dev
        SHARED=1
      `,
      '.env.prod': 'WHICH=prod',
    },
    overrideValues: { APP_ENV: 'prod' },
    expectValues: { APP_ENV: 'prod', WHICH: 'prod', SHARED: 1 },
  }));

  test('env-specific file setting another flag value is fine when the flag is overridden', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
        WHICH=none
      `,
      '.env.prod': outdent`
        APP_ENV=staging
        WHICH=prod
      `,
    },
    overrideValues: { APP_ENV: 'prod' },
    expectValues: { APP_ENV: 'prod', WHICH: 'prod' },
  }));

  test('imported file restating an item used in an @import enabled condition is fine when it is overridden', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @import(./.env.feat, enabled=not(eq($FEATURE, "off")))
        # ---
        FEATURE=on
      `,
      '.env.feat': outdent`
        FEATURE=on
        FEAT_ITEM=1
      `,
    },
    overrideValues: { FEATURE: 'beta' },
    expectValues: { FEATURE: 'beta', FEAT_ITEM: 1 },
  }));

  test('still an error without the override', envFilesTest({
    files: {
      '.env.schema': outdent`
        # @currentEnv=$APP_ENV
        # ---
        APP_ENV=dev
      `,
      '.env.dev': 'APP_ENV=staging',
    },
    expectError: true,
  }));
});
