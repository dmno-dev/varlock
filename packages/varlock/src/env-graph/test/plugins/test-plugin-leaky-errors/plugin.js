const { plugin, ResolutionError } = require('varlock/plugin-lib');

// simulates a plugin forwarding an underlying library error that echoes its credential,
// e.g. Node's fetch rejecting a malformed `Authorization: Bearer <token>` header
const state = {};

plugin.name = 'test-plugin-leaky-errors';
plugin.registerRootDecorator({
  name: 'initLeaky',
  isFunction: true,
  useFnArgsResolver: true,
  process(argsVal) {
    return { tokenResolver: argsVal.objArgs?.token, failResolver: argsVal.objArgs?.failInit };
  },
  async execute({ tokenResolver, failResolver }) {
    state.token = await tokenResolver?.resolve();
    if (await failResolver?.resolve()) {
      const err = new Error(`Headers.append: "Bearer ${state.token}" is an invalid header value.`);
      err.tip = `token was ${state.token}`;
      throw err;
    }
  },
});

plugin.registerResolverFunction({
  name: 'leakyResolutionError',
  resolve() {
    throw new ResolutionError(`request failed with Bearer ${state.token}`, {
      tip: `check token ${state.token}`,
    });
  },
});

plugin.registerResolverFunction({
  name: 'leakyPlainError',
  resolve() {
    throw new TypeError(`Headers.append: "Bearer ${state.token}" is an invalid header value.`);
  },
});

// fetch aborts/timeouts reject with a DOMException, whose `message` is a read-only getter
plugin.registerResolverFunction({
  name: 'leakyDomExceptionCause',
  resolve() {
    const cause = new DOMException(`aborted request with Bearer ${state.token}`, 'AbortError');
    throw new ResolutionError(`request failed with Bearer ${state.token}`, { err: cause });
  },
});

plugin.registerResolverFunction({
  name: 'cleanDomExceptionCause',
  resolve() {
    const err = new ResolutionError('request timed out');
    err.cause = new DOMException('The operation timed out.', 'TimeoutError');
    throw err;
  },
});
