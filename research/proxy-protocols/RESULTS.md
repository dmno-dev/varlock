# Probe results (2026-12-07)

Throwaway prototype backing `docs-research/proxy-protocols.md`. `probe.ts` runs the real
`startLocalProxyRuntime` against a local TLS upstream (HTTP/1.1 + h2, completes WebSocket
upgrades). The rule is `domain=127.0.0.1`; `localhost` is the same upstream but unmatched.

Commands:

```bash
bun run research/proxy-protocols/probe.ts
bun build research/proxy-protocols/probe.ts --target=node --outfile=/tmp/varlock-probe/probe.mjs && node /tmp/varlock-probe/probe.mjs
```

## A. WebSocket upgrade to a matched host (Bun 1.4.2 and Node 26.14.0, identical)

- The MITM server has no `upgrade` listener, so the upgrade arrives as an ordinary request.
- The proxy deletes `Connection` (hop-by-hop) but forwards `Upgrade: websocket`, and it
  **substitutes the real secret into `Authorization`**. The audit log records `allow`,
  `injected=TOKEN`.
- The upstream sees a plain `GET` (no `Connection: Upgrade`), answers 200, and the client
  gets `HTTP/1.1 200 OK` instead of `101`. A WebSocket client then fails with an
  "unexpected server response" error. Real WebSocket servers typically answer 400/426 here.
- Net: the secret is delivered to the bound host, the handshake fails, and the audit log
  says the request was allowed. No leak beyond the bound host, but a confusing failure.

## B. WebSocket upgrade to an unmatched host

- Raw CONNECT tunnel, bytes untouched: `101 Switching Protocols` and the first frame arrive.
- Placeholder reaches the upstream unsubstituted. No audit entry is written for the tunnel.

## C. h2-only client (what gRPC needs) to a matched host

- **Node:** TLS handshake fails with alert 120 `no_application_protocol`.
- **Bun:** handshake succeeds with no ALPN selected; the client's h2 preface then gets
  `HTTP/1.1 400 Bad Request`.
- No audit entry in either runtime (the request never parses).

## D. h2-only client to an unmatched host

- Tunnel passes through; h2 negotiated end to end; request succeeds with the placeholder
  unsubstituted.

## E. Can the server take over an upgrade socket? (`upgrade-socket-probe.ts`, `plain-upgrade-probe.ts`)

`packages/varlock/src/proxy/tunnel.ts` (header comment, around lines 28-33) says Bun's node:http
"silently drops manual writes on upgrade sockets", which is why the tunnel delegates to Bun's
built-in `ws` under Bun. WebSocket handshake injection needs exactly those manual writes.

- Bun 1.4.2, `https.Server` (what the MITM uses): `upgrade` fires, a manual `101` write and
  later raw writes reach the client.
- Bun 1.4.2, plain `http.Server`: same, works.
- Node 26.14.0, `https.Server`: works.

So the quirk did not reproduce on loopback with Bun 1.4.2. It may predate a Bun fix or depend
on conditions this probe does not hit (large writes, real network latency, the compiled
`bun build --compile` binary). Re-test in the compiled binary before relying on it.

## F. node:http2 basics in Bun (`h2-trailers-probe.ts`, plus the upstream in `probe.ts`)

An h2-terminating MITM needs a working `node:http2` server and client in the compiled (Bun)
binary, including trailers (`grpc-status`) and streaming request bodies.

- Bun 1.4.2 and Node 26.14.0 both: `http2.createSecureServer` + `http2.connect` carried a
  client-streaming POST (three spaced writes) and response trailers
  (`grpc-status`, `grpc-message`) correctly.
- The `probe.ts` upstream (`createSecureServer({ allowHTTP1: true })`) served h2 and
  HTTP/1.1 upgrades on one port under Bun.

This is a smoke test, not a conformance check: flow control under load, GOAWAY, RST_STREAM
propagation, many concurrent streams, and `bun build --compile` were not exercised.
