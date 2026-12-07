# Credential proxy: protocols beyond HTTP/1.1

Research notes for `@proxy` / `varlock proxy`, and for the Cloudflare Workers outbound-gateway
design that compiles `@proxy` rules to a platform-side gateway. Status: research only. Nothing
here is implemented, and every syntax block below is a **proposal**.

Evidence labels used throughout:

- **[code]** verified by reading this repo at commit `658da7e3`. File paths and line ranges are
  given.
- **[probe]** verified by running a throwaway prototype in `research/proxy-protocols/`
  (Bun 1.4.2 and Node 26.14.0 on macOS). Raw output is in
  [`research/proxy-protocols/RESULTS.md`](../research/proxy-protocols/RESULTS.md).
- **[spec]** taken from an RFC, protocol doc, or library doc listed in [Sources](#6-sources).
- **[inferred]** my reasoning, not verified. Treat as a hypothesis.

---

## 1. Summary

The proxy today is an HTTP/1.1 request/response interceptor. Everything security-relevant
(policy, substitution guards, transforms, approval, response scrubbing, audit) runs in one
function, `processProxiedRequest`, which assumes one buffered request and one response
([code] `packages/varlock/src/proxy/runtime-proxy.ts:1326-1814`). Non-HTTP/1.1 traffic either
fails in confusing ways on matched hosts or tunnels through unseen on unmatched hosts.

The main findings:

1. **The current failure modes are worse than "unsupported".** A WebSocket upgrade to a matched
   host has its real secret injected into the handshake, the `Connection: Upgrade` header
   stripped, and is audited as `allow`; the client then gets a non-101 response
   ([probe] case A). An h2-only (gRPC) client gets a TLS alert on Node and an HTTP/1.1 `400` on
   Bun, with no audit entry in either case ([probe] case C). Fixing this is small and should
   ship first.
2. **WebSocket handshake injection is the best next protocol.** Credentials for server-side
   WebSocket clients usually travel on the upgrade request (header, query, or
   `Sec-WebSocket-Protocol`), which the existing pipeline already knows how to police. After a
   `101`, the proxy can splice bytes. Frames are not inspected, so response scrubbing does not
   cover them; that has to be stated plainly.
3. **SSE and other streamed responses already work**, and the proxy already scrubs
   uncompressed streamed text chunk by chunk, which the docs understate. The real gap is the
   other direction: request bodies are fully buffered with no size cap.
4. **gRPC needs HTTP/2 termination**, which is feasible (node:http2 server and client both
   work in Bun 1.4.2 for trailers and streaming bodies, [probe] case F) but is a large change:
   a second request pipeline for streams, header-only substitution, no body scrubbing.
5. **HTTP/3 should be an explicit non-goal.** A `CONNECT`-based proxy cannot carry QUIC, the
   sandboxes already block UDP, and clients fall back to TCP.
6. **Raw TCP credential protocols need a different product shape**: an explicit local listener
   per upstream (Cloud SQL Auth Proxy / pgbouncer style), not `HTTPS_PROXY`, because database
   clients do not speak HTTP proxies. For Postgres and MySQL the password never crosses the
   wire (SCRAM / challenge-response), so placeholder substitution is meaningless and the proxy
   must terminate authentication and re-originate it. Redis `AUTH` carries the password in
   cleartext inside TLS, so substitution is possible, but having the proxy authenticate
   upstream itself (Envoy's model) is cleaner.
7. **Host-level policy for any protocol is cheap and worth shipping alone**: audit passthrough
   tunnels (they are currently unlogged), evaluate host-only `block` rules at `CONNECT` time,
   and make rules port-aware (today a rule for `db.example.com` also captures
   `db.example.com:5432` and breaks it).

### Recommendation table

| Protocol / item | Feasibility | Approach | Effort | Key risk |
| --- | --- | --- | --- | --- |
| Legible failures for upgrade / h2 on matched hosts | **now** | Detect upgrade and ALPN mismatch, fail closed with a clear error and an audit decision | S | None worth noting |
| Host-level policy for all tunnels (audit, host-only `block` at CONNECT, `port=`) | **now** | Extend the CONNECT handler | S | Port matching changes current behavior for non-443 ports |
| SSE / streamed responses | **now** (works today) | Doc correction; stream request bodies when no body target or body-hashing transform applies; cap buffered bodies | S-M | Compressed streams stay unscrubbed |
| WebSockets, handshake injection | **next** | Run the upgrade request through the existing pipeline, relay the 101, splice bytes | M | Frames are not scrubbed; must be documented as a gap |
| WebSockets, message-level (first-message substitution, frame scrubbing) | **later** | Terminate and re-originate the WebSocket at the message level | L | Extension negotiation (permessage-deflate), framing bugs |
| gRPC / HTTP/2 | **later** | Offer `h2` via ALPN, terminate HTTP/2, per-stream policy, header-only substitution | L | Second pipeline to keep in lockstep with the first; no body scrubbing |
| HTTP/3 / QUIC | **non-goal** | Rely on TCP fallback; strip `Alt-Svc` on matched hosts | S | None (the fallback already happens) |
| Postgres | **later**, as a separate feature | Local listener; terminate client auth; SCRAM to upstream with the real password; splice after auth | L | The authenticated session is the capability; client must be repointed |
| Redis | **later** | Local listener; proxy issues `AUTH` upstream itself (Envoy model) and answers the child's `AUTH` locally | M | `CONFIG GET requirepass` and similar reflect the secret |
| MySQL | **later / maybe** | Like Postgres (terminate auth), more auth plugins to cover | L | Auth plugin variety, `COM_CHANGE_USER` |
| SMTP | **non-goal** for injection | Point users at HTTP email APIs; host-level policy only | - | SMTP is an exfiltration channel by design |
| MQTT | **non-goal** for now | Host-level policy only | - | Low demand; revisit with a user |

---

## 2. Current state of the proxy code (verified)

Paths are relative to `packages/varlock/src/proxy/` unless they start with `env-graph/`
(relative to `packages/varlock/src/`) or `plugins/` (relative to `packages/`). All entries in this
section are **[code]**.

### 2.1 Files and key abstractions

| File | What it does |
| --- | --- |
| `runtime-proxy.ts` (2195 lines) | The whole data plane: listener, CONNECT handling, per-host MITM servers, the request pipeline, substitution, transforms, response scrubbing, proxy env vars. Entry point `startLocalProxyRuntime` at 1228. |
| `policy.ts` | Rule matching and verdicts: `domainMatches` (48), `ruleMatchesFacts` (77), `evaluateProxyPolicy` (123), `getRequestScopedManagedItems` (178). `RequestFacts` (22) is `{ host, method, path }`; its comment (17-21) says it is "kept deliberately generic (a 'fact bag') so non-HTTP protocols and domain plugins can enrich it later". |
| `types.ts` | Rule and item types. `ProxySubstitutionTarget` (35-38), `parseProxySubstitutionTarget` (86-111, rejects bare `body` at 102-107), `PROXY_NEVER_AUTO_SUBSTITUTE_HEADERS` (67), transform scheme types (157-267), built-in scheme specs (405-409), `FORBIDDEN_TRANSFORM_HEADERS` incl. `upgrade` and `connection` (422-434), `ProxyRule` (580-624), `ProxyManagedItem` (626-640). |
| `request-target.ts` | Path canonicalization (`canonicalizeRequestTarget`, 79-121) and the post-substitution structure check (`substitutedPathKeepsStructure`, 131-137). |
| `request-transform.ts` | Built-in transform implementations (`hmac-sha256`, `hmac-sha512`, `http-basic`), registered in `BUILT_IN_TRANSFORM_SCHEMES` (180). Plugins add schemes via `registerProxyTransformScheme` (`env-graph/lib/plugins.ts:324`). |
| `cert-authority.ts` | Ephemeral CA and per-host leaf minting (`createEphemeralCa` 166, `createHostCert` 234). |
| `audit.ts` | `ProxyAuditDecision` (9-18) and `ProxyActivity` (26-50). Activity carries placeholder-form paths and key names, never values. |
| `tunnel.ts` | CONNECT-over-WebSocket tunnel for remote sandboxes (`attachTunnelServer`, 403). Contains a hand-written RFC 6455 server codec, and notes (28-33) that under Bun the server side delegates to Bun's built-in `ws`. This is the only WebSocket code in the proxy, and it is for reaching the broker, not for proxied traffic. |
| `sandbox-seatbelt.ts`, `sandbox-docker.ts` | Egress jails. Seatbelt denies all network except loopback (117-122); Docker puts the agent on an `--internal` network whose only exit is a socat forwarder to the proxy (header comment, 7-27). |
| `approval.ts`, `approval-grants.ts` | Request-bound approval gate and grants. |
| `env-graph/lib/decorators.ts` | `@proxy` option validation. Valid options: `domain, path, method, keys, block, approval, substituteIn, rules, transform` (396); rules-entry options (400). `@proxyConfig` accepts `egress` and `reload` (788-796). |
| `plugins/aws-sigv4/src/sigv4.ts` | The SigV4 plugin transform. Refuses `STREAMING-*` (aws-chunked) payloads with an explanatory error (143-156). |

### 2.2 Connection handling

- **Listener.** One plain `http.Server` (`runtime-proxy.ts:1935-1979`) handles absolute-form
  requests (plain `http://` through the proxy) and `CONNECT` (1981-2067).
- **CONNECT decision is host-only.** `hostMatchesProxyRules` checks the CONNECT host against
  every rule's `domain`, ignoring the port (195-197, called at 2011). Strict egress refuses an
  unmatched host here with a `403` and a `blocked-egress` audit entry (2012-2031).
- **Unmatched hosts are spliced raw** with `net.connect` and two pipes (2038-2047). No audit
  entry is written for these tunnels.
- **Matched hosts are MITM'd.** The CONNECT socket is piped to a per-host loopback
  `https.Server` holding a leaf minted from the session CA (1883-1920). That server advertises
  **`ALPNProtocols: ['http/1.1']` only** (1889) and has a `request` handler but **no `upgrade`
  handler**. Requests go to `handleInterceptRequest` (1816-1842), which canonicalizes the path
  and calls the shared pipeline. Since the MITM server is selected by host, not host:port, a
  CONNECT to a matched host on any port lands on an HTTPS server.

### 2.3 The request pipeline (`processProxiedRequest`, 1326-1814)

In order:

1. Internal control-plane host short-circuit (1331-1334).
2. Snapshot the hot-swappable policy so one request sees one policy (1340-1348).
3. Egress gate (strict mode, host-level) (1354-1362).
4. Policy verdict on `{host, method, path}`: `block` wins, then the most specific allow tier,
   with approval tie-break (1364-1384; `policy.ts:123-169`).
5. Items in scope for this request, with approval-gated keys withheld unless the approval gate
   will run (1390-1394).
6. Transform selection and conflict detection; a transform withheld by approval gating fails
   closed (1405-1443).
7. Cleartext guard: no injection or transform over non-TLS (1449-1455).
8. **Read the whole request body into memory** (`readBody`, 1457 and 1176-1182). There is no
   size cap.
9. Transform-credential leak guard: a consumed credential's placeholder on the wire fails
   closed (1469-1477).
10. "Uninjected placeholder" guard: a placeholder on a route that injects nothing is blocked
    with an explanation (1486-1497).
11. Substitution guards (`checkSubstitutionGuards`, 509-680, invoked 1510-1541): placement
    (fail closed off a named `body:<path>` / `query:<param>`), cardinality (one substitution
    per target per request), and "skip" (placeholders in untargeted surfaces are forwarded
    inert and audited as `skippedPlaceholders`).
12. Approval gate (1545-1564).
13. Substitution, per surface, leftmost-longest across all placeholders
    (`substitutePlaceholdersInSurface`, 751-766), with a path-structure check after
    substitution (1601-1609). Bodies are handled as latin1 byte strings (810-817, 1582-1588).
14. Header rewrite. `proxy-connection`, `connection`, and `proxy-authorization` are deleted
    (1655-1660). **`upgrade` is not deleted**, which is why the probe's upstream saw
    `Upgrade: websocket` without `Connection: Upgrade`.
15. Upstream identity verification on a separate TLS connection we control, with **ALPN
    `http/1.1`** (216-262, ALPN at 226), then the request is pinned to the verified IP
    (1675-1685, 1777-1797).
16. Transform application over the final outbound request (1694-1757).
17. Audit `allow` (1762-1771), then forward with `https.request` (1777-1813).

### 2.4 Response handling (`forwardUpstreamResponseWithRedaction`, 1073-1174)

- Scrub set is only the secrets this route sent, excluding non-sensitive items (1634-1643).
- Headers are always scrubbed when scrubbing is on (1094-1097).
- **Buffered path**: uncompressed, text-like, not `text/event-stream`, and `content-length`
  present and at most 2 MiB (948-991, `MAX_REDACT_BODY_BYTES` at 972). After scrubbing, a
  surviving real value fails closed with `502` (1142-1151).
- **Streaming path**: uncompressed, text-like, **no** `content-length` (SSE, chunked). Scrubbed
  chunk by chunk with `createScrubbingTransform` (1047-1071), which holds back only a trailing
  partial match (`pendingRealPrefixLen`, 1024-1038). There is no fail-closed check on this
  path, since earlier bytes are already sent.
- **Passthrough**: compressed, binary, `206` (1099-1104), or text with `content-length` over
  2 MiB. Only headers are scrubbed.
- The docs say scrubbing covers "only small, uncompressed text bodies"
  (`packages/varlock-website/src/content/docs/guides/proxy.mdx`, Limitations). The code also
  scrubs unbounded uncompressed text streams. The docs understate coverage; worth a fix.
- Response headers such as `Alt-Svc` are forwarded unchanged (`transformHeaders`, 920-936).

### 2.5 The brief's starting assumptions, checked against the code

| Claim (from the docs) | Verdict |
| --- | --- |
| Interception is HTTP/1.1 only; clients negotiate down via ALPN | **Confirmed.** MITM server and upstream verification both pin `http/1.1` (1889, 226). Clients that also offer `http/1.1` negotiate down; h2-only clients fail (2.6). |
| gRPC and WebSockets unsupported on matched hosts; unmatched hosts tunnel untouched | **Confirmed**, with the caveat that the WebSocket failure injects the secret first (2.6). |
| Injection requires verified public-TLS upstreams | **Confirmed** (1449-1455, 1675-1685). "Public" means the default trust store plus `https.globalAgent.options.ca` (231), which is also how the test harness trusts a local CA. |
| Scrubbing covers only small (<2 MB) uncompressed text; 206 passes through | **Partly wrong.** Also scrubs unbounded uncompressed text streams (1104-1127). 206 passthrough confirmed (1099-1104). |
| `substituteIn` targets, one substitution per target, fail closed on repeats, bare `body` is a schema error | **Confirmed** (`types.ts:86-111`, `runtime-proxy.ts:665-675`). Placeholders in untargeted surfaces are skipped (forwarded inert), not blocked. |
| Transforms `hmac-*`, `http-basic`, plugin `aws-sigv4` | **Confirmed** (`types.ts:405-409`, `request-transform.ts:180`, `plugins/aws-sigv4`). |
| Egress modes `permissive` (default) and `strict` | **Confirmed** (`types.ts:1`, `decorators.ts:792-796`). |
| "The proxy never asks clients for proxy authentication (no 407)" (`running.mdx`) | **Outdated for `--expose`**: non-loopback peers get `407` without the data-plane token (1936-1941, 2005-2009). Loopback is exempt, so the statement holds locally. |

### 2.6 What the probes showed about today's behavior

From `research/proxy-protocols/RESULTS.md` (**[probe]**):

| Case | Bun 1.4.2 | Node 26.14.0 |
| --- | --- | --- |
| A. WebSocket upgrade, matched host | Real secret injected into `Authorization`; `Connection` stripped, `Upgrade` kept; upstream answers as a plain GET; client gets `200` instead of `101`; audit says `allow, injected=TOKEN` | Same |
| B. WebSocket upgrade, unmatched host | Raw tunnel, `101` and frames pass; placeholder unsubstituted; no audit entry | Same |
| C. h2-only client, matched host | TLS succeeds with no ALPN; h2 preface gets `HTTP/1.1 400`; no audit entry | TLS alert 120 `no_application_protocol`; no audit entry |
| D. h2-only client, unmatched host | Raw tunnel, h2 end to end, works | Same |
| E. Manual writes on an upgrade socket (`https.Server` and `http.Server`) | Works (did not reproduce the quirk noted in `tunnel.ts:28-33`) | Works |
| F. node:http2 server + client, trailers and streaming body | Works | Works |

Case A matters for security reasoning: the secret only went to the verified, bound host, so
nothing leaked, but the audit log records a successful injected request that the client
experienced as a failure.

---

## 3. Per-protocol analysis

Each section answers: (1) where the credential travels, (2) what substitution or a transform
would look like, (3) interception mechanics, (4) security properties, (5) client compatibility,
(6) effort and risk.

### 3.1 WebSockets

**1. Where the credential travels.** Four patterns in practice [spec, see Sources]:

- **Upgrade request header** (`Authorization`, `X-Api-Key`, a vendor header). Used by
  server-side clients: OpenAI Realtime (`Authorization: Bearer`) and AssemblyAI streaming v3
  (`Authorization: <key>`, no `Bearer`).
- **Query string** on the upgrade URL. Common where browser clients must connect, because the
  WHATWG `WebSocket` constructor cannot set request headers (it only takes `url` and
  `protocols`).
- **`Sec-WebSocket-Protocol`** smuggling, also driven by the browser API limitation. Some put
  the key in clear (Deepgram: `Sec-WebSocket-Protocol: token, <key>`; OpenAI browsers:
  `openai-insecure-api-key.<key>`), which the default `header` target (or an explicit
  `header:sec-websocket-protocol`) already handles as a substring, since that header is not
  on the never-auto-substitute list (`types.ts:67`). Others encode it (Kubernetes:
  `base64url.bearer.authorization.k8s.io.<unpadded base64url token>`). varlock's own tunnel
  does the encoded form (`vlt_<base64url(token)>`, `tunnel.ts:35-39`). The server echoes the
  selected subprotocol, and the client fails if the echo was never offered (RFC 6455 4.2.2),
  so a substituted entry that the server selects comes back with the real value in a response
  header, where the existing header scrub turns it back into the placeholder the client
  offered [inferred from code + spec].
- **First message** after the handshake (for example Discord's gateway `IDENTIFY` payload
  carries the bot token in JSON). Some APIs instead mint a short-lived URL or ticket over a
  normal HTTPS call first (Slack Socket Mode's `apps.connections.open`), in which case the
  long-lived secret only ever travels on an ordinary HTTPS request and is already covered
  today.

The first three are handshake-time and map directly to existing `substituteIn` targets
(`header`, `header:<name>`, `query`, `query:<param>`). The fourth needs frame parsing.

The base64url-in-subprotocol pattern defeats plain substitution, the same way HTTP Basic does
(the child would send `base64url(placeholder)`, which never contains the placeholder as a
substring). That needs a transform, not a target [inferred].

**2. Substitution or transform syntax.** Phase 1 needs no new syntax: an upgrade request is an
HTTP request, and the existing targets apply to it. Two optional additions (proposals):

```env-spec
# PROPOSAL. Phase 1: no new options. The handshake is policed like any GET.
# @proxy(domain="api.openai.com", path="/v1/realtime")

# PROPOSAL. Rule-level protocol gate, so a rule can allow or deny upgrades explicitly.
# Default when omitted: see 4.1 and open question 1 (pass placeholder-free upgrades after
# policy, refuse ones that carry a placeholder until phase 1 ships).
# @proxy(domain="api.example.com", protocols=[http, websocket])

# PROPOSAL (phase 2). Message-level target, scoped like body:<path>: one substitution,
# only in the first client text message, only at the named JSON path.
# @proxy(domain="gateway.discord.gg", protocols=[websocket],
#        substituteIn=["ws.firstMessage:d.token"])
```

A `subprotocol-bearer` transform could compose the Kubernetes-style entry from the real token,
mirroring `http-basic` [inferred, proposal].

**3. Interception mechanics.**

- *Phase 1, handshake injection then splice.* Add an `upgrade` listener on the per-host MITM
  server. Run the upgrade request through the same pipeline steps 1-13 (policy, guards,
  approval, substitution) with an empty body. Forward it upstream with `Connection: Upgrade`
  and `Upgrade` preserved, on the verified, pinned connection. On an upstream `101`, scrub the
  response headers, write the `101` to the client, and splice the client TLS socket and the
  upstream TLS socket (both already terminated by the proxy). On a non-101, forward it like a
  normal response. Node's client side surfaces `101` as an `upgrade` event on the
  `ClientRequest` [spec: Node http docs]. The probes show manual writes on upgrade sockets work
  in Bun 1.4.2 and Node 26 ([probe] E), but the `tunnel.ts` comment says otherwise for some Bun
  condition, so this must be re-tested in the compiled binary.
- *Phase 2, message-level relay.* Terminate the WebSocket: be a WebSocket server to the child
  and a WebSocket client to the upstream, relaying messages. That gives per-message
  substitution and scrubbing, and lets the proxy decline `permessage-deflate` (or handle it in
  one place). The repo already has a minimal RFC 6455 server codec (`tunnel.ts`) and a history
  of `ws` packaging problems under ESM and Bun (`tunnel.ts:25-33`), so a dependency here is a
  real cost. Byte-level scrubbing of unparsed frames is not viable: replacing a value with a
  different-length placeholder breaks the frame length field, and client-to-server frames are
  masked [spec: RFC 6455 5.3].
- *Dependencies.* Phase 1 needs none. Phase 2 needs either the in-repo codec extended with a
  client side and fragmentation, or `ws` (with the packaging issues noted above).

**4. Security properties.**

- *Exfiltration surface.* Phase 1 substitutes only into the handshake, under the same
  one-per-target and placement guards as any request. After the `101`, placeholders in frames
  are forwarded inert, which matches today's "skip" semantics for untargeted surfaces. The
  real secret is never written into a frame by the proxy. The bound upstream can still echo the
  secret inside a frame; phase 1 does not catch that.
- *Response scrubbing.* Phase 1: headers only. Frames are not scrubbed, which is a regression
  in coverage compared to HTTP bodies, and must be documented. Phase 2: per-message scrubbing
  with the existing carry-over logic applied across fragments, after declining compression.
- *Block / strict egress.* Path and method rules apply to the handshake (always `GET`). Once
  upgraded, there is no further per-request policy: a long-lived socket is authorized once.
  Approval with `each=request` approves the connection, not each message [inferred].
- *Path canonicalization.* Applies unchanged, because the handshake is an HTTP request target.
- *Session lifetime vs policy reload.* `reconfigure` takes effect on the next request
  (`runtime-proxy.ts:2145-2151`); an established WebSocket would outlive a reload that revokes
  it. Phase 1 should close spliced sockets on reload when the rule no longer allows them
  [inferred, design choice].
- *Nothing makes WebSockets unsafe to support at the handshake level.* Message-level
  substitution (phase 2) is where the risk grows: a first-message JSON path is the same
  exfiltration-sensitive surface as `body:<path>`, and it should get the same fail-closed
  placement rule.

**5. Client compatibility.** Proxy support for `wss://` is per client, and mostly unverified.
A compatibility matrix test should confirm each row before the docs table changes:

| Client | Goes through `HTTPS_PROXY`? | Evidence |
| --- | --- | --- |
| `ws` (Node) | Only with an explicit `agent` | [spec] the client accepts any `http.request()` option; it does not read env vars itself |
| Node global `WebSocket` (undici) | Uses the global dispatcher, or an explicit `dispatcher` | [spec] undici docs. Node's built-in proxy docs (`NODE_USE_ENV_PROXY`) cover `fetch()` and `http(s).request()` and do not mention WebSocket, so env behavior is **unverified** |
| Bun `WebSocket` | Unverified | |
| Python `websockets`, Go `gorilla/websocket` | Unverified | Go has the macOS CA issue already in the table |
| curl `wss://` | Yes, via CONNECT [inferred] | |

Note that the `ws` client enables `permessage-deflate` by default [spec], which matters for
any message-level work (phase 2) but not for phase 1 splicing.

The doc table rows for WebSockets would change from "no on matched hosts" to "yes for
handshake-time credentials; frames are not scrubbed".

**6. Effort and risk.** Phase 1 is **M**: a new handler, a factored pipeline that can run
without a body and without forwarding, a splice, a reload hook, and tests. The main risk is the
Bun upgrade-socket behavior in the compiled binary. Phase 2 is **L**.

### 3.2 gRPC and HTTP/2

**1. Where the credential travels.** gRPC metadata is HTTP/2 headers; call credentials are
usually `authorization: Bearer ...` or a vendor key header such as Google's `x-goog-api-key`
(metadata as headers per the gRPC HTTP/2 spec; the specific header names are [inferred]). Per RPC, on the HEADERS frame. Substitution is meaningful, and the
existing header targets fit. Request transforms that sign the body are a poor fit for
streaming RPCs (the body is not known up front), and AWS event-stream signing (per-chunk
signatures) cannot be re-signed by a proxy, consistent with how the SigV4 plugin already
refuses `STREAMING-*` payloads ([code] `plugins/aws-sigv4/src/sigv4.ts:143-156`).

**2. Syntax.** No new syntax needed for headers. gRPC method names map onto `path`
(`/package.Service/Method`) and the method is always `POST`, so existing path rules already
express per-method policy:

```env-spec
# PROPOSAL. Existing options; only the protocol gate is new.
# @proxy(domain="api.example.com", protocols=[http, grpc],
#        path="/example.v1.Search/**", substituteIn=["header:authorization"])
```

Whether `grpc` should be its own protocol value or implied by `http` once HTTP/2 works is an
open question (section 5). Body targets (`body:<path>`) should be a schema error on a rule that
allows `grpc`, because a protobuf body has no JSON path and a stream has no end to wait for
[inferred, proposal].

**3. Interception mechanics.**

- The MITM server must offer ALPN `['h2', 'http/1.1']` and switch to
  `http2.createSecureServer({ allowHTTP1: true })` so HTTP/1.1 clients keep working.
- Each HTTP/2 stream becomes a request: run policy, guards, and approval on the HEADERS, then
  open a stream upstream on an `http2.connect` session to the verified, pinned IP with ALPN
  `h2`. Upstream identity verification must negotiate `h2` too; today it pins `http/1.1`
  (`runtime-proxy.ts:226`).
- Bodies must be streamed, not buffered: `readBody` (1176-1182) cannot work for client
  streaming or bidi RPCs.
- Trailers (`grpc-status`, `grpc-message`) must be forwarded, and `RST_STREAM` / `GOAWAY`
  propagated.
- Upstream sessions can be pooled per verified host and IP, but pooling interacts with policy
  reload and with "one verified connection per secret-bearing request" [inferred].
- If the upstream only speaks HTTP/1.1, an h2 client request must either be translated or
  refused. For gRPC, refuse.
- *gRPC-Web and Connect* (unary) are ordinary HTTP/1.1 POSTs and should already pass the
  current pipeline. Their binary bodies are not text-like, so they are not scrubbed
  [inferred, not probed].
- *Dependencies.* `node:http2` only. [probe] F shows Bun 1.4.2's node:http2 handles trailers
  and streaming bodies in a smoke test. Bun reports 94% of Node's http2 test suite passing,
  and `allowHTTP1` only landed in Bun 1.4.0 (Bun issue #15419), so the compiled binary needs
  Bun 1.4.0 or later for a combined h2 and HTTP/1.1 MITM server [spec]. Conformance under
  load is unknown.

**4. Security properties.**

- *Exfiltration surface.* Header-only substitution with the existing per-target cardinality,
  applied per stream. HPACK compression does not affect this, since the proxy works on decoded
  headers.
- *Response scrubbing.* Headers and trailers: yes. Bodies: no. gRPC messages are
  length-prefixed (5-byte prefix) and often compressed (`grpc-encoding`), so byte replacement
  breaks framing. Re-framing is possible for uncompressed messages, but the value is low.
- *Policy.* Per-stream path and method policy works naturally. Approval per stream could be
  noisy on a busy channel.
- *Pipeline divergence.* The real risk is two pipelines (HTTP/1.1 and HTTP/2) drifting apart
  on a guard. The pipeline should be refactored into a protocol-neutral "evaluate head" step and
  a protocol-specific "forward" step before HTTP/2 lands [inferred, design].

**5. Client compatibility.** gRPC clients do reach the proxy: grpc-js reads `grpc_proxy`,
then `https_proxy`, then `http_proxy`, and tunnels with `CONNECT` (only `http:` proxy URLs);
grpc-go supports CONNECT proxies via `HTTPS_PROXY` by default [spec]. Today they then hit the
h2 failure in [probe] C. CA trust is a separate problem: gRPC
C-core based clients (Python `grpcio`, Ruby, PHP, C#) read roots from
`GRPC_DEFAULT_SSL_ROOTS_FILE_PATH`, not `SSL_CERT_FILE` [unverified, from memory of the grpc
environment variables doc], so the injected env
(`runtime-proxy.ts:2117-2140`) would need that variable. grpc-js uses Node's TLS, so
`NODE_EXTRA_CA_CERTS` works. Go has the macOS keychain problem already in the table. Java gRPC
needs JVM flags, like other JVM clients.

**6. Effort and risk.** **L**. Must first factor the pipeline (see 3.2.4) and add streaming
request bodies (useful on its own, see 3.3). Incremental path: (a) ALPN-mismatch error and
audit (S, part of 4.1), (b) pipeline refactor (M), (c) HTTP/2 termination for unary calls with
header substitution (M), (d) streaming RPCs (M).

### 3.3 SSE and long-lived streaming responses

**1. Where the credential travels.** In the request headers of an ordinary HTTP request. SSE
(OpenAI, Anthropic streaming) is a normal POST whose response is `text/event-stream`
[spec: WHATWG HTML SSE]. Browser `EventSource` cannot set headers, but that matters only for
browsers.

**2. Syntax.** None needed.

**3. Mechanics, as built today [code].** Response streams with no `content-length` that are
uncompressed and text-like are piped through `createScrubbingTransform`
(`runtime-proxy.ts:1104-1127`). Chunks flow immediately except a trailing partial match. The
remaining gaps:

- **Request bodies are fully buffered with no size cap** (`readBody`, 1176-1182). A large
  upload or a streaming request body (chunked uploads, NDJSON request streams) is held in
  memory until the client finishes. This is both a memory risk and a functional limit.
- Compressed streams (`Content-Encoding: gzip` on an SSE stream) are not scrubbed, and the
  child controls `Accept-Encoding`.
- The streaming path has no fail-closed leak check (bytes already sent), unlike the buffered
  path's `findRealLeak` (1142-1151). This is inherent and acceptable, but it should be
  documented.
- Text bodies **with** a `content-length` above 2 MiB are passed through unscrubbed, even
  though the streaming scrubber could handle them [code, 1109-1115]. Scrubbing changes length,
  so the proxy would have to drop `content-length` and use chunked encoding for those
  responses, which is allowed in HTTP/1.1 [inferred].

**4. Security properties.** The substitution guarantees are unchanged (the credential is in
the request head). For streamed bodies, windowed matching already works; the window is the
longest real value. To close the compression gap the proxy could force
`Accept-Encoding: identity` on requests to matched hosts when scrubbing is wanted, at a
bandwidth cost [inferred, design choice].

**5. Client compatibility.** Same as HTTP today.

**6. Effort.** **S** for the docs correction and a request-body cap. **M** for streaming
request bodies when no `body:` target and no body-covering transform applies (hmac templates
with `{body}` and SigV4 need the full body). Caveat: several guards scan the whole body even
when it is not a substitution target: the transform-credential leak guard, the
uninjected-placeholder guard, and skipped-placeholder auditing all read `bodyText`
(`runtime-proxy.ts:1459-1497`). A streamed body would need those scans done incrementally
(the windowed matcher works for that), or the guarantee weakens to "headers and target only".

### 3.4 HTTP/3 and QUIC

**1-2. Credential and syntax.** Same as HTTP (headers); nothing new.

**3. Mechanics.** QUIC runs over UDP. An HTTP proxy reached via `CONNECT` carries TCP streams
only. Proxying UDP needs `CONNECT-UDP` (RFC 9298, MASQUE) or an HTTP/3 proxy, and terminating
QUIC would need a QUIC stack in Bun and Node [spec]. In practice:

- Clients that honor `HTTPS_PROXY` use TCP to the proxy, so they use HTTP/1.1 or HTTP/2
  through it. curl's manual says plainly that "curl cannot do HTTP/3 over any proxy" [spec].
- `Alt-Svc: h3=...` is a hint; RFC 9114 3.1 has clients fall back to TCP-based HTTP when
  QUIC fails [spec].
- Under `--sandbox` (seatbelt or docker), UDP to the internet is already blocked
  (`sandbox-seatbelt.ts:117-122`, `sandbox-docker.ts` header comment), so QUIC fails and clients
  fall back [code + inferred].
- Without a sandbox, a client that ignores the proxy (QUIC or otherwise) bypasses it entirely,
  carrying only placeholders.

**4. Security.** No new exposure. A small hardening: strip `Alt-Svc` from responses on matched
hosts so clients do not try to reach the upstream directly over QUIC, which would only fail
with placeholders but adds noise [inferred].

**5-6.** **Non-goal.** Effort for the `Alt-Svc` strip: **S**.

### 3.5 Raw TCP credential protocols

**Which three, and why.** Postgres, Redis, and MySQL. They are the credentials agents most
often hold after HTTP API keys (hosted Postgres from Supabase, Neon, RDS; Redis from Upstash
and ElastiCache; MySQL from PlanetScale and RDS), and they cover the three auth shapes that
matter: SCRAM (password never on the wire), cleartext-in-TLS (`AUTH`), and challenge-response
(`mysql_native_password`, `caching_sha2_password`). SMTP and MQTT get short notes: SMTP because
it is an exfiltration channel by nature and most senders have HTTP APIs, MQTT because demand is
low.

#### The shared shape: an explicit local listener

Database clients do not speak HTTP proxies. libpq has no HTTP or SOCKS proxy parameter
[spec]. node-postgres documents none either, though its connection accepts a custom `stream`,
which is a code-level hook rather than something env vars can reach [spec]. mysql2, ioredis,
and redis-py are assumed similar [inferred]. So `HTTPS_PROXY` never sees them,
and under `--sandbox` they simply fail to connect (no egress except the proxy port). The
workable model is the one Cloud SQL Auth Proxy, `tsh proxy db`, and pgbouncer use: the proxy
opens a loopback listener per upstream, and the child's connection string points at it. In the
child view, `DATABASE_URL` would become something like
`postgres://app:<placeholder>@127.0.0.1:15432/app` [inferred, design].

For the Docker sandbox, the socat forwarder relays one port today
(`sandbox-docker.ts:17-27`); it would need to relay each listener port too [inferred].

#### Postgres

**1. Where the credential travels.** After optional `SSLRequest` and TLS, the client sends a
`StartupMessage` (user, database), and the server picks the auth method. With
`SCRAM-SHA-256` (the default since Postgres 14), the client proves knowledge of the password
through a SASL exchange; **the password itself never crosses the wire**. `SCRAM-SHA-256-PLUS`
also binds the exchange to the TLS channel (`tls-server-end-point`). With `md5`, a salted hash
crosses. Only `password` (cleartext) auth sends the password itself [spec: Postgres protocol
docs, RFC 5802, RFC 7677].

So **placeholder substitution is not meaningful for Postgres.** A placeholder password would
produce a wrong SCRAM proof, and the proxy cannot fix a proof without the real password.

**2. What it would look like.** The proxy must **terminate and re-originate authentication**:

- To the child: act as a Postgres server on the loopback listener. Accept the child's startup
  and authenticate it against the placeholder (or with `trust` on loopback, since the
  placeholder is not a secret). The child never needs the real password.
- To the upstream: act as a client. Open TLS with full verification (same invariant as HTTPS),
  send the startup with the configured user and database, and complete SCRAM with the real
  password. Channel binding (`SCRAM-SHA-256-PLUS`) exists precisely to stop a TLS-terminating
  middlebox from forwarding the client's proof, so forwarding auth is impossible by design; but
  binding works naturally for the proxy's own upstream session, which it owns. pgbouncer notes
  that a plaintext password works for any backend auth method, which is the position varlock
  would be in [spec].
- After both sides reach `ReadyForQuery`, relay protocol messages (or bytes). The proxy has to
  reconcile `ParameterStatus` and `BackendKeyData` (the child got the proxy's; cancel requests
  arrive on a new connection and must be mapped). pgbouncer does exactly this.

This is a transform in varlock's vocabulary: the credential is consumed by the proxy and never
travels in placeholder form (compare `itemRole: 'consumed'`, `types.ts:146-163`).

```env-spec
# PROPOSAL. A protocol listener rule. Credentials are consumed, like transform= today.
# @proxy(protocol=postgres, upstream="db.abc.supabase.co:5432", listen=15432,
#        transform={scheme="postgres-auth", username=$PGUSER, password=$PGPASSWORD},
#        database=[app])
```

**3. Mechanics.** A Postgres protocol codec for startup, auth, and the handful of messages
needed to reach `ReadyForQuery`, plus `CancelRequest` handling. Postgres 17's direct TLS
(`sslnegotiation=direct`, ALPN `postgresql`) lets a client start TLS immediately, which also
makes SNI-based routing possible [spec]. Libraries: `pg-protocol` (the node-postgres codec) is
small; a hand-written codec for the startup phase is also reasonable [inferred].

**4. Security.**

- *Exfiltration surface.* The password never reaches the child or the wire in placeholder form.
  But **the authenticated session is the capability**: the agent can run any SQL the role
  allows, including reading data or (with enough privilege) creating roles. The protection is
  only "the agent cannot take the password elsewhere".
- *Reflection.* Postgres stores a SCRAM verifier, not the password, so SQL cannot read the
  password back from the server [spec]. Data in tables could contain anything; scrubbing
  query results is not worth attempting.
- *Policy.* Database and user allowlists at startup are cheap and meaningful. Statement-level
  policy (SQL parsing) should be an **explicit non-goal**: it is easy to bypass and it is what
  database roles are for. Envoy's Postgres filter only decodes for stats, which is a useful
  data point on where others drew the line [spec].
- *Block / strict egress.* Host and port level only.

**5. Client compatibility.** Any client that accepts a connection string works once pointed at
the listener. TLS between child and listener should be off on loopback (simplest), or use the
proxy CA (clients with `sslmode=verify-full` need the CA path via `PGSSLROOTCERT` or the URL).

**6. Effort.** **L**, and it is a new feature (listeners, child-view URL rewriting, protocol
codec), not an extension of the HTTP pipeline.

#### Redis

**1. Where the credential travels.** In cleartext RESP: `AUTH <password>` or
`AUTH <username> <password>` (ACL), or `HELLO 3 AUTH <username> <password>` [spec: Redis docs].
Over TLS for hosted Redis (`rediss://`). So the placeholder appears literally in the first
command, and **substitution is meaningful**.

**2. Syntax.** Two options. Substitution is possible, but Envoy's Redis proxy shows a cleaner
model: it keeps downstream and upstream authentication separate and "transparently issue[s]
AUTH commands upon connecting to upstream servers" [spec]. In varlock terms that is a
transform: the proxy answers the child's `AUTH <placeholder>` itself (checking it against the
placeholder), never forwards it, and sends the real `AUTH` on the upstream connection. The real
value is then only ever written by the proxy, once per connection, and a placeholder anywhere in
the child's traffic is never substituted. **Recommended: the transform form.**

```env-spec
# PROPOSAL (recommended). Proxy authenticates upstream itself; child's AUTH answered locally.
# @proxy(protocol=redis, upstream="us1-xyz.upstash.io:6379", listen=16379,
#        transform={scheme="redis-auth", username=$REDIS_USER, password=$REDIS_PASSWORD})

# PROPOSAL (alternative). Substitute only into the password argument of AUTH / HELLO ... AUTH.
# @proxy(protocol=redis, upstream="us1-xyz.upstash.io:6379", listen=16379,
#        substituteIn=["redis.auth"])
```

**3. Mechanics.** Local listener; RESP parsing on the client-to-server stream (RESP is simple
and cheap to parse, and pipelining means multiple commands per chunk). In the transform form,
intercept `AUTH` and the `AUTH` clause of `HELLO` and answer them locally; relay everything
else. In the substitution form, rewrite the password argument and its bulk-string length.
Upstream TLS with full verification either way.

**4. Security.**

- *Exfiltration.* In the transform form there is no substitution surface at all. In the
  substitution form, one substitution per `AUTH`/`HELLO` command, and placeholders elsewhere
  (`SET k <placeholder>`, `PUBLISH`) are relayed inert.
- *Reflection is a real problem.* `CONFIG GET requirepass` returns the password in plaintext to
  a sufficiently privileged user; `ACL GETUSER` returns hashes [unverified, from memory; not checked against redis.io in this pass].
  Server-to-client responses would need RESP-aware or windowed scrubbing (the existing
  `createScrubbingTransform` works on a byte stream, but bulk-string lengths must be rewritten,
  so it needs RESP framing). Alternatively, block `CONFIG` and `ACL` commands by default.
- *Policy.* A command denylist (`CONFIG`, `ACL`, `DEBUG`, `MODULE`) is cheap and useful.

**5. Clients.** Any client with a URL or host/port option. Most do not support HTTP proxies.

**6. Effort.** **M**. Smaller than Postgres because there is no auth state machine to
terminate.

#### MySQL

**1. Where the credential travels.** The server sends a Handshake v10 with a nonce; the client
answers with an auth response derived from the password and nonce
(`mysql_native_password`: SHA1 scramble; `caching_sha2_password`: SHA-256 scramble, with a
full-auth fallback that sends the password over TLS or RSA-encrypted on a cache miss).
`caching_sha2_password` is the default since 8.0, and MySQL 9.0 removed
`mysql_native_password`. An `SSLRequest` packet precedes TLS [spec: MySQL protocol docs]. So
**substitution is not meaningful**: the only cleartext path is a cache-miss fallback the
client does not control.

**2-3.** Terminate and re-originate auth, like Postgres (ProxySQL works this way). The proxy
must handle multiple auth plugins, `AuthSwitchRequest`, capability flags, and
`COM_CHANGE_USER` (which re-authenticates mid-session and must be intercepted or refused).

**4.** Same as Postgres: the session is the capability; no statement-level policy.

**6. Effort.** **L**. Lower priority than Postgres given the auth plugin variety.

#### SMTP (brief)

`AUTH PLAIN` sends `base64("\0user\0pass")`, and `AUTH LOGIN` sends base64 user and password
lines [spec: RFC 4954]. Like HTTP Basic, that needs a transform, not substitution. STARTTLS
(RFC 3207) means the proxy must handle the TLS upgrade on both sides; implicit TLS on 465
(RFC 8314) is simpler. The blocker is not mechanics: **an SMTP credential is a capability to
send arbitrary content to arbitrary recipients**, which is the exfiltration channel varlock is
trying to close. Recommend: **non-goal** for injection. Steer users to HTTP send APIs (which
already work, and where path and body rules can constrain what is sent). Host-level policy
still applies.

#### MQTT (brief)

The `CONNECT` packet carries username and password fields in cleartext (length-prefixed) inside
TLS [spec: MQTT 5.0], so substitution in the first packet is meaningful, similar to Redis. MQTT
5 enhanced auth can run SCRAM, which would need termination. MQTT over WebSockets would ride
the WebSocket work. Recommend: **non-goal for now**, revisit if a user asks.

---

## 4. Cross-cutting questions

### 4.1 Upgrades on matched hosts: a safe middle ground

**What users see today** ([probe] A and C): a WebSocket client fails with an
"unexpected server response" error (status 200, 400, or 426 depending on the upstream), and the
audit log says `allow` with the secret injected. A gRPC client fails during TLS (Node) or with a
`400` (Bun), with nothing in the audit log. Neither error mentions varlock.

**Can the proxy "tunnel untouched but refuse substitution"?** Not at the `CONNECT` stage: the
proxy only learns that a connection will be a WebSocket after it has terminated TLS and read
the request head. It can, however, do the equivalent after termination:

- **Upgrade request with no managed placeholder in it**: run policy (block, strict, approval),
  then forward the handshake and splice. This makes credential-less WebSockets on a matched
  host work (for example a public market-data socket on the same host as an authenticated REST
  API). The handshake is still audited.
- **Upgrade request carrying a managed placeholder, before phase 1 ships**: fail closed with a
  `501` and a message like "varlock credential proxy: WebSocket upgrades to api.example.com
  cannot carry injected secrets yet", audited with a new decision such as `blocked-protocol`.
  Do not inject. This replaces today's "inject, then break the handshake".
- **h2-only clients on matched hosts**: on Node, catch the `tlsClientError` for
  `no_application_protocol`; on Bun, catch the h2 connection preface
  (`PRI * HTTP/2.0`) in `clientError`. Audit `blocked-protocol` with a hint that the host has a
  rule and gRPC is unsupported. The two runtimes fail differently today, so both paths need a
  test [probe C].

A variant worth considering: peek at the TLS ClientHello's ALPN list before choosing MITM vs
raw tunnel. A client that offers only `h2` could be tunneled raw instead of failing. That keeps
gRPC working on a matched host that does not need injection for gRPC, but it means only
host-level policy applies to that connection, so it should be opt-in per rule (for example
`protocols=[http, grpc-passthrough]`) rather than automatic [inferred, proposal].

Effort: **S**. This is the recommended first change.

### 4.2 Policy without injection

Host-level policy already applies to every CONNECT tunnel in strict mode
(`runtime-proxy.ts:2011-2031`), whatever the protocol inside. What is missing, and worth
shipping on its own:

1. **Audit for passthrough tunnels** (2038-2047 write nothing). Record host, port, duration, and
   byte counts. Without this, strict mode's allowed tunnels and all permissive-mode tunnels are
   invisible.
2. **Host-only `block` rules at CONNECT.** A domain-only `block` rule is evaluated per HTTP
   request (1364-1384), after MITM. For a non-HTTP connection to that host, the MITM fails in
   some protocol-specific way and is not recorded as `deny`. Evaluate path-less, method-less
   block rules at CONNECT and refuse with `403`.
3. **Port-aware rules.** Rules ignore the port (195-197), so a rule for `db.example.com` sends
   `CONNECT db.example.com:5432` into an HTTPS MITM server, which breaks the connection. Add an
   optional `port=` (default: any, to keep current behavior for HTTPS on non-standard ports)
   and consider defaulting MITM to `443` plus explicitly listed ports [inferred, design].

This covers WebSocket, gRPC, and raw TCP clients that support CONNECT. Raw TCP clients that do
not (most database clients) are covered only by the sandbox, where they fail closed.

### 4.3 Workers outbound-gateway angle (reasoning only)

In the gateway model, the gateway receives a decoded `Request` for each `fetch()` and handles
`connect()` separately. No TLS interception, CA, or ALPN is involved. How each protocol maps
[inferred, platform facts per Sources]:

| Protocol | Maps cleanly? | Notes |
| --- | --- | --- |
| HTTP, SSE | Yes | The same pipeline as varlock's, minus TLS. The `Request.body` is a stream, so the gateway can stream bodies, which varlock's proxy cannot today. |
| WebSocket | Yes, at the handshake | A Worker opens a client WebSocket with `fetch()` and an `Upgrade: websocket` header, so the gateway sees the handshake as a `Request` and can apply header, query, and path substitution. Message-level work requires the gateway to terminate both sides with `WebSocketPair` and relay, which costs CPU and duration. |
| gRPC / HTTP/2 | Mostly no | The HTTP version is a transport detail hidden by `fetch()`. gRPC needs HTTP/2 end to end and trailers; Workers' fetch-backed `node:http` documents that trailing headers are not supported, and whether Worker `fetch()` uses h2 to origins is **unverified**. gRPC-Web and Connect unary carry trailers in the body, so they work as ordinary fetches [spec + inferred]. |
| HTTP/3 | Not applicable | Hidden by the platform. |
| Raw TCP via `connect()` | Host-level only, unless the gateway terminates the protocol | The gateway sees `host:port` and a byte stream (with `startTls()` for STARTTLS-style protocols). It can allow or deny by host and port. Injection means implementing Postgres or Redis auth in the gateway, exactly as in 3.5. Prior art: Hyperdrive stores the origin database credentials in its configuration and hands the Worker binding-provided connection details (`env.HYPERDRIVE.host`, `.user`, `.password`) for Postgres and MySQL. Whether those binding credentials differ from the origin password was not confirmed from the docs. Separately, Containers' outbound Workers (`outbound` / `outboundByHost`) are documented for plain HTTP only [spec]. |

Where the designs diverge, and what the shared rule syntax should do about it:

- **Rules should be written in protocol-semantic terms** (header, query, path, WebSocket
  handshake, WebSocket message, database auth), never in wire terms (ALPN, HTTP version,
  frames). Both implementations can honor semantic terms; only the local proxy can see wire
  terms.
- **The local proxy needs `port=` and listener configuration; the gateway needs neither** for
  HTTP. Keep listener settings (`listen=`) clearly local-only, and let the gateway ignore them
  or reject them with a clear error.
- **Body streaming** is natural in the gateway and absent in the local proxy. Rules that need a
  full body (`body:<path>`, transforms over `{body}`) should be declared as such, so both
  sides know when buffering is required.
- **Response scrubbing** can be stronger in the gateway (it sees decompressed bodies if it asks
  for them) but is still defense in depth. The shared contract should promise only "the
  secret is sent only to bound hosts at allowed targets", never "responses are scrubbed".

### 4.4 Syntax stability

Recommendations so the preview syntax does not paint itself into a corner (all proposals):

- Add **`protocols=[...]`** on rules as a closed enum (`http`, `websocket`, `grpc`), validated
  at schema load, defaulting to `[http]`. Unknown values are schema errors, so new protocols
  can be added without changing the meaning of existing schemas.
- Keep **`substituteIn` as `<surface>:<selector>`**, and reserve dotted surface names for
  non-HTTP surfaces (`ws.firstMessage:<path>`, `redis.auth`). The parser already rejects
  unknown locations (`types.ts:86-111`), so these can be added without ambiguity.
- Model **protocol auth handlers as transform schemes** (`postgres-auth`, `mysql-auth`,
  `smtp-auth`), reusing the consumed/wire item roles and the plugin registry. Do not invent a
  second credential concept.
- Put **raw TCP listeners in a separate decorator or a clearly separate rule shape**
  (`protocol=postgres`, `upstream=`, `listen=`) rather than overloading `domain` with ports or
  schemes. `domain` stays a host pattern.
- Do not expose HTTP versions or ALPN in the syntax. HTTP/2 support should be invisible to
  schema authors except through `grpc`.
- Keep `RequestFacts` the single policy input and extend it (`port`, `protocol`, maybe
  `wsSubprotocol`) rather than adding protocol-specific policy functions, as its comment
  already anticipates (`policy.ts:17-21`).

---

## 5. Roadmap and open questions

### 5.1 Prioritized roadmap

1. **Legible failures (S).** Upgrade on matched host: fail closed with `501` when a placeholder
   is present; pass through after policy when none is present. ALPN mismatch: audit
   `blocked-protocol` in both runtimes. Update the client compatibility table.
2. **Host-level policy for tunnels (S).** Audit passthrough tunnels, evaluate host-only `block`
   at CONNECT, add `port=`.
3. **Streaming and docs (S-M).** Correct the scrubbing docs; cap buffered request bodies;
   stream request bodies when nothing needs the full body; strip `Alt-Svc` on matched hosts.
4. **Pipeline refactor (M).** Split `processProxiedRequest` into protocol-neutral head
   evaluation and protocol-specific forwarding. Prerequisite for 5 and 6.
5. **WebSocket handshake injection (M).** Including close-on-reload and a compiled-binary test
   for upgrade sockets under Bun.
6. **HTTP/2 termination and gRPC (L)**, unary first, then streaming. Add
   `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH` to the injected env once verified.
7. **Local protocol listeners (L)**, starting with Redis (M, simplest auth) or Postgres (L,
   highest demand). Decide based on user demand.
8. **WebSocket message-level relay (L)**, only if a concrete API needs first-message auth.

A side finding outside this report's scope, worth a quick test: `TRACE` echoes the request,
including injected headers, as `message/http`, which `isTextLikeResponse`
(`runtime-proxy.ts:956-965`) does not treat as text, so a TRACE-enabled upstream would reflect
an injected secret unscrubbed [code + inferred, not probed]. Tailscale Aperture blocks TRACE
for this reason [spec]. Refusing `TRACE` on matched hosts is an S fix.

Explicit non-goals: HTTP/3 interception, SQL statement policy, SMTP credential injection,
scrubbing of gRPC bodies or unparsed WebSocket frames.

### 5.2 Open questions for the maintainers

1. Should an upgrade with no placeholder on a matched host be allowed by default, or require
   `protocols=[websocket]`? Allowing it is friendlier; requiring it is more explicit in strict
   mode.
2. Is "frames are not scrubbed" acceptable for phase 1 WebSockets, given that HTTP bodies are
   (partially) scrubbed? If not, phase 2 becomes a prerequisite.
3. Is `grpc` its own protocol value, or does it come for free with HTTP/2 support?
4. For local listeners, how should the child view of a connection-URL item be rewritten
   (host, port, password placeholder), and does that belong in `@proxy` or in a type-specific
   decorator for URL items?
5. Should rules become port-aware by default (MITM only `443` plus listed ports) at the cost of
   breaking HTTPS on non-standard ports for existing schemas, or stay port-agnostic with an
   opt-in `port=`?
6. Is the Bun upgrade-socket quirk in `tunnel.ts:28-33` still real? It did not reproduce on
   Bun 1.4.2 in a loopback probe. Test in the compiled binary over a real network.
7. Does Workers' gateway see `connect()` traffic at all in the intended design, and does it
   see WebSocket upgrades from `fetch()` as ordinary Requests? (Section 4.3 assumes yes for
   both; confirm with the platform team.)

### 5.3 How to answer the unknowns

- Bun upgrade sockets and HTTP/2 under load: extend `research/proxy-protocols/*.ts` to run
  against the `bun build --compile` binary, with large frames and many streams.
- Client proxy support for WebSocket libraries: a matrix test similar to the existing client
  compatibility checks, one script per client, pointing at a proxy with a matched host.
- gRPC CA env vars: run `grpcio` against the proxy with only `SSL_CERT_FILE` set, then with
  `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH`.

---

## 6. Sources

Fetched 2026-12-07 unless noted. "Unverified" items are listed at the end.

### Specs

- [RFC 6455, WebSocket](https://www.rfc-editor.org/rfc/rfc6455.html): handshake headers (4.1), subprotocol echo rule (4.2.2), client masking (5.1, 5.3). Basis for "byte-level frame scrubbing is not viable" and the subprotocol echo note.
- [RFC 7692, permessage-deflate](https://www.rfc-editor.org/rfc/rfc7692.html): negotiated in `Sec-WebSocket-Extensions`, RSV1 marks compressed messages. Why phase 2 must decline or handle compression.
- [RFC 8441](https://www.rfc-editor.org/rfc/rfc8441.html) and [RFC 9220](https://www.rfc-editor.org/rfc/rfc9220.html): WebSockets over HTTP/2 and HTTP/3 via extended CONNECT (`:protocol websocket`, `:status 200`). An h2 MITM would eventually see WebSockets this way too.
- [WHATWG WebSockets](https://websockets.spec.whatwg.org/): the browser constructor takes only `url` and `protocols`. Explains query-string and subprotocol credentials.
- [RFC 9113, HTTP/2](https://www.rfc-editor.org/rfc/rfc9113.html) and [RFC 7541, HPACK](https://www.rfc-editor.org/rfc/rfc7541.txt): ALPN `h2`, lowercase fields, connection-specific headers prohibited except `TE: trailers`.
- [gRPC over HTTP/2](https://raw.githubusercontent.com/grpc/grpc/master/doc/PROTOCOL-HTTP2.md): metadata as headers, `te: trailers` "used to detect incompatible proxies", status always in trailers, `-bin` metadata. Basis for header-only substitution and the trailers requirement.
- [gRPC-Web](https://raw.githubusercontent.com/grpc/grpc/master/doc/PROTOCOL-WEB.md): works over any HTTP version, trailers encoded in the body. Why gRPC-Web should already pass today.
- [WHATWG HTML, server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html): `text/event-stream`, `Last-Event-ID`, no custom headers on `EventSource`.
- [RFC 9114, HTTP/3](https://www.rfc-editor.org/rfc/rfc9114.html): `Alt-Svc` discovery and TCP fallback (3.1). [RFC 9298, CONNECT-UDP](https://www.rfc-editor.org/rfc/rfc9298.html): what a proxy would need to carry QUIC. Together the basis for the HTTP/3 non-goal.
- [Postgres message flow](https://www.postgresql.org/docs/current/protocol-flow.html), [message formats](https://www.postgresql.org/docs/current/protocol-message-formats.html), [SASL/SCRAM](https://www.postgresql.org/docs/current/sasl-authentication.html), [libpq connection parameters](https://www.postgresql.org/docs/current/libpq-connect.html): SSLRequest, SCRAM and channel binding, direct SSL with ALPN `postgresql` (PG 17), no proxy parameter in libpq.
- [MySQL connection phase](https://dev.mysql.com/doc/dev/mysql-server/latest/page_protocol_connection_phase.html) and [caching_sha2_password](https://dev.mysql.com/doc/refman/8.4/en/caching-sha2-pluggable-authentication.html): server-first handshake, AuthSwitchRequest, cache-miss cleartext over TLS, native password removed in 9.0.
- [Redis AUTH](https://redis.io/docs/latest/commands/auth/), [HELLO](https://redis.io/docs/latest/commands/hello/), [redis URI scheme](https://www.iana.org/assignments/uri-schemes/prov/redis): where the Redis password travels.
- [RFC 4954 SMTP AUTH](https://www.rfc-editor.org/rfc/rfc4954.html), [RFC 3207 STARTTLS](https://www.rfc-editor.org/rfc/rfc3207.html), [RFC 8314 implicit TLS](https://www.rfc-editor.org/rfc/rfc8314.html): AUTH PLAIN is base64 (transform, not substitution); STARTTLS complexity.
- [MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html): CONNECT username/password fields, enhanced auth, MQTT over WebSocket uses binary frames and subprotocol `mqtt`.

### Vendor docs (where credentials travel)

- [OpenAI Realtime over WebSocket](https://developers.openai.com/api/docs/guides/realtime-websocket): `Authorization: Bearer` server-side, `openai-insecure-api-key.<key>` subprotocol in browsers.
- [Deepgram, Sec-WebSocket-Protocol](https://developers.deepgram.com/docs/using-the-sec-websocket-protocol): `token, <key>` subprotocol for client-side connections.
- [AssemblyAI universal streaming](https://www.assemblyai.com/docs/speech-to-text/universal-streaming): key in `Authorization` with no `Bearer` prefix.
- [Kubernetes websocket auth source](https://raw.githubusercontent.com/kubernetes/kubernetes/master/staging/src/k8s.io/apiserver/pkg/authentication/request/websocket/protocol.go): `base64url.bearer.authorization.k8s.io.` prefix. The encoded case that needs a transform.
- [Discord gateway](https://docs.discord.com/developers/events/gateway): token inside the Identify payload (`d.token`). The first-message case.
- [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode): app token on an HTTP call that returns a ticketed wss URL. Already covered today.
- [Anthropic streaming](https://platform.claude.com/docs/en/build-with-claude/streaming), [OpenAI streaming](https://developers.openai.com/api/docs/guides/streaming-responses): SSE over ordinary POSTs.

### Runtime and library docs

- [Node http](https://nodejs.org/api/http.html): `connect` and `upgrade` events (upgrades are ignored unless listened for, matching [probe] A), built-in env proxy support covering `fetch()` and `http(s).request()`. [Node CLI](https://nodejs.org/api/cli.html): `NODE_USE_ENV_PROXY`.
- [Node http2](https://nodejs.org/api/http2.html): `allowHTTP1`, ALPN mismatch fails the handshake (matching [probe] C on Node), `enableConnectProtocol` for RFC 8441.
- [Node QUIC](https://nodejs.org/api/quic.md): early development behind `--experimental-quic`. One more reason HTTP/3 termination is out of reach.
- [Bun Node compatibility](https://bun.com/docs/runtime/nodejs-compat) and [oven-sh/bun#15419](https://github.com/oven-sh/bun/issues/15419): node:http2 client and server implemented (94% of Node's suite), `allowHTTP1` landed in Bun 1.4.0.
- [undici WebSocket](https://raw.githubusercontent.com/nodejs/undici/main/docs/docs/api/WebSocket.md), [undici EnvHttpProxyAgent](https://raw.githubusercontent.com/nodejs/undici/main/docs/docs/api/EnvHttpProxyAgent.md): WebSocket uses a dispatcher (global by default); env proxy needs explicit registration.
- [ws API](https://raw.githubusercontent.com/websockets/ws/master/doc/ws.md): client takes `http.request()` options (so `agent`), `handleUpgrade` for `noServer` mode, client deflate on by default.
- [grpc-node env vars](https://raw.githubusercontent.com/grpc/grpc-node/master/doc/environment_variables.md) and [grpc-js http_proxy.ts](https://raw.githubusercontent.com/grpc/grpc-node/master/packages/grpc-js/src/http_proxy.ts): proxy precedence and CONNECT tunneling. [grpc-go proxy doc](https://raw.githubusercontent.com/grpc/grpc-go/master/Documentation/proxy.md): CONNECT via `HTTPS_PROXY` by default.
- [node-postgres client](https://node-postgres.com/apis/client) and [connection.js](https://raw.githubusercontent.com/brianc/node-postgres/master/packages/pg/lib/connection.js): no proxy option, but a custom `stream` is accepted.
- [curl man page](https://curl.se/docs/manpage.html) and [curl HTTP/3](https://curl.se/docs/http3.html): no HTTP/3 over a proxy; fallback timings.

### Prior art

- [mitmproxy protocols](https://docs.mitmproxy.org/stable/concepts/protocols/) and [modes](https://docs.mitmproxy.org/stable/concepts/modes/): h2, WebSocket (with compression) and raw TCP/UDP interception; HTTP/3 only in reverse/local/WireGuard modes. Shows the full-coverage end state and its cost (a dedicated library per protocol).
- [Envoy postgres_proxy](https://www.envoyproxy.io/docs/envoy/latest/configuration/listeners/network_filters/postgres_proxy_filter): decodes for stats, can terminate SSL, RBAC on user and database, no credential injection. Where a mature proxy drew the line on Postgres.
- [Envoy Redis](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/other_protocols/redis): separate downstream and upstream auth, proxy issues upstream `AUTH`. The model recommended for Redis here.
- [Envoy credential_injector](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/credential_injector_filter): HTTP `Authorization` injection with overwrite semantics. The HTTP analogue of varlock's transforms.
- [Smokescreen](https://github.com/stripe/smokescreen): CONNECT proxy doing host ACLs only, with report/enforce modes. Evidence that host-level policy without injection is a useful product on its own.
- [PgBouncer config](https://www.pgbouncer.org/config.html): terminates client auth and re-authenticates to the server; SCRAM pass-through limits. The model for Postgres.
- [ProxySQL password management](https://proxysql.com/documentation/password-management/): authenticates clients before routing and holds backend credentials. The model for MySQL.
- [HashiCorp Boundary credential management](https://developer.hashicorp.com/boundary/docs/concepts/credential-management): injection only for SSH and RDP targets, brokering for TCP. Shows how narrow injection usually is outside HTTP.
- [Teleport Postgres access](https://goteleport.com/docs/enroll-resources/database-access/enrollment/self-hosted/postgres-self-hosted/) (from search summaries): database service terminates the protocol and uses short-lived certs instead of stored passwords. An alternative to password injection where the database supports cert auth.
- [Tailscale Aperture](https://tailscale.com/docs/aperture/configuration) (from search summaries): HTTP credential injection with placeholder keys; blocks `TRACE` to avoid reflecting injected credentials. Source of the TRACE side finding.
- Cloudflare: [TCP sockets `connect()`](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/), [WebSocket client via fetch](https://developers.cloudflare.com/workers/examples/websockets/), [Workers node:http (no trailers)](https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/), [Containers outbound Workers](https://developers.cloudflare.com/changelog/post/2026-03-26-outbound-workers/), [Hyperdrive Wrangler commands](https://developers.cloudflare.com/hyperdrive/reference/wrangler-commands/) and [Hyperdrive MySQL changelog](https://developers.cloudflare.com/changelog/post/2025-04-08-hyperdrive-mysql-support/). Basis for the Workers table in 4.3.

### Not verified

- Whether Worker `fetch()` uses HTTP/2 to origins or can act as a gRPC client.
- Whether Hyperdrive's binding password differs from the origin password.
- `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH` for gRPC C-core clients.
- Redis `ACL GETUSER` output and `CONFIG GET requirepass` behavior per version.
- Env-var proxy behavior for Node's global `WebSocket`, Bun `WebSocket`, Python `websockets`, Go WebSocket libraries.
- Deepgram's server-side header format; AssemblyAI's temporary-token transport.
- StrongDM's approach (docs now redirect elsewhere).
