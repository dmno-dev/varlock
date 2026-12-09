import { describe, it } from 'vitest';
import outdent from 'outdent';
import { envFilesTest } from './helpers/generic-test';

describe('@disable root decorator', () => {
  it('skips loading config items from a disabled data source', envFilesTest({
    envFile: outdent`
      # @disable=true
      # ---
      FOO=bar
    `,
    expectNotInSchema: ['FOO'],
  }));
  it('does not disable data source when @disable is false', envFilesTest({
    envFile: outdent`
      # @disable=false
      # ---
      FOO=bar
    `,
    expectValues: {
      FOO: 'bar',
    },
  }));
  it('disables data source with just @disable (no value)', envFilesTest({
    envFile: outdent`
      # @disable
      # ---
      FOO=bar
    `,
    expectNotInSchema: ['FOO'],
  }));

  it('value must resolve to boolean', envFilesTest({
    envFile: outdent`
      # @disable=badvalue
      # ---
      FOO=bar
    `,
    expectError: true,
  }));

  // the @disable condition early-resolves its dependencies before the source's
  // other root decorators are processed, which used to crash on @defaultSensitive
  describe('conditional @disable combined with @defaultSensitive', () => {
    const envFile = outdent`
      # @disable=not($VARLOCK_IS_CI)
      # @defaultSensitive=false
      # ---
      # @internal
      VARLOCK_IS_CI=
      EXAMPLE=hello
    `;
    it('disables the source when the condition is true', envFilesTest({
      envFile,
      overrideValues: { VARLOCK_IS_CI: 'false' },
      expectNotInSchema: ['EXAMPLE'],
    }));
    it('loads items as non-sensitive when the condition is false', envFilesTest({
      envFile,
      overrideValues: { VARLOCK_IS_CI: 'true' },
      expectValues: { EXAMPLE: 'hello' },
      expectSensitive: { EXAMPLE: false },
    }));
    it('works with inferFromPrefix', envFilesTest({
      envFile: outdent`
        # @disable=not($VARLOCK_IS_CI)
        # @defaultSensitive=inferFromPrefix(PUBLIC_)
        # ---
        # @internal
        VARLOCK_IS_CI=
        PUBLIC_FOO=hello
        SECRET_FOO=shh
      `,
      overrideValues: { VARLOCK_IS_CI: 'true' },
      expectSensitive: { PUBLIC_FOO: false, SECRET_FOO: true },
    }));
  });
});
