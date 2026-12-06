# Phase 5 plan 5: where a trustworthy count can be taken on the request path

Goal: before the budgets plan is written, find where on the model request path the server can take a count the sandbox cannot misstate, and refuse at the limit.

Written 2026-12-05 at `a1ab43e`. Nothing in the repo or under `~/.p5s` was changed, and no gateway was started. Labels: **read** (file opened here), **fetched** (URL fetched here; docs pages were saved as Markdown so lines can be cited, in `/private/tmp/claude-501/s/462415502413/scratchpad/osdocs/`), **inferred**, **not checked**.

Docs base: `D = https://docs.nvidia.com/openshell/v0.1.11`. SDK base: `S = apps/server/node_modules/@ai-openshell/sdk/dist`.

## The finding that changes the plan

OpenShell 0.1.11 has an extension point the earlier research did not read: **supervisor middleware**. It is a gRPC service that the sandbox's supervisor calls for every allowed HTTP request and response to a selected host. It sees bodies, including streamed ones, is told which sandbox the call is for, can deny a request, and fails closed. So "enforced at the key proxy" can be built as the spec words it, with the key left where it is.

It is not free: a gRPC service, an API the docs call unstable, and a gateway that will not start without the service. Section 2 gives the plainer alternative, and section 5 compares.

## 1. What OpenShell 0.1.11's proxy sees and offers

| Claim | Label | Where |
|---|---|---|
| The proxy terminates TLS by default. `tls` unspecified means "Auto-detect TLS and terminate it when inspection is configured"; `skip` relays without inspection | read | `S/gen/sandbox_pb.d.ts:1299-1311`; fetched `D/how-it-works/policies/network-rules.md:123-127` |
| With a request protocol (`rest` in our profile) it reads each request: method, path, query. It can also rewrite placeholders inside request bodies (`request_body_credential_rewrite`) | read | `sandbox_pb.d.ts:338-342`, `:447-454` |
| The policy layer itself does not read response bodies, and nothing in the policy schema meters. No field for bytes, tokens, cost, quota or rate in the endpoint or rule types | read | `sandbox_pb.d.ts:318-460` (whole `NetworkEndpoint`). A word search of every `.d.ts` for usage, meter, budget, quota, rate limit found only page tokens and Google's error-detail types |
| The sandbox log line for an HTTP request is `ALLOWED METHOD url [policy engine]`. No byte count, status or duration | fetched | `D/observability/logging.md:53`, `:116`; agrees with `leak-rules.md:88` |
| Gateway Prometheus metrics are about the gateway's own API. "No metric carries a sandbox, channel, endpoint" label | fetched | `D/observability/gateway-metrics.md:186`, `:281-284` |
| The old managed inference route (one virtual endpoint that rewrote requests) is removed. "Native requests are no longer filtered or rewritten by a model-specific router" | fetched | `D/how-it-works/inference.md:238-240`, `:326-331` |
| **Supervisor middleware** inspects, blocks or changes requests and responses. Order: policy check, request middleware, credential injection, upstream, response middleware, sandbox | fetched | `D/extensibility/supervisor-middleware.md:26`, `:41-62` |
| Middleware never sees the credential. A header holding a placeholder is omitted from what the service receives | fetched | `supervisor-middleware.md:62`; `D/extensibility/supervisor-middleware/operations.md:133` |
| Every call carries `sandbox_id` ("Use it for authorization, persistence, and correlation"). Names can be reused, ids are the key | fetched | `operations.md:44` |
| A request hook can `deny`; the sandbox gets `403`, `error: middleware_denied`, with the service's reason code | fetched | `operations.md:68-72`, `:147` |
| Response bodies stream to the service in `DUPLEX` mode, 64 KiB chunks at most, no total size or duration limit. `text/event-stream` allows DUPLEX (only WHOLE_BODY is removed). "It flushes each server-sent event chunk" | fetched | `operations.md:96-101`, `:116`, `:253` |
| Compressed responses cannot be inspected, so OpenShell sends `Accept-Encoding: identity` upstream whenever a response stage may inspect the body | fetched | `operations.md:88`, `:113`; `supervisor-middleware.md:71` |
| HTTP hooks always fail closed. A dead or slow service blocks the traffic (`403 middleware_failed`); a DUPLEX stage that stalls 30 s fails | fetched | `operations.md:143-161`, `:254` |
| The service is registered in the gateway's TOML (`[[openshell.supervisor.middleware]]`), needs a gateway restart, and "The gateway does not start if a service is unavailable or incompatible" | fetched | `D/extensibility/supervisor-middleware/configure.md:32-48`, `:104` |
| It is attached per sandbox in policy, `network_middlewares`, by destination host. The field exists in the SDK's policy type | fetched, read | `configure.md:108-126`; `sandbox_pb.d.ts:48-56` |
| Transport is gRPC over `http://` or `https://`, reachable "from both the gateway and supervisors". Unix sockets are not supported for middleware | fetched | `D/extensibility/overview.md:90` |
| Calls carry a short-lived EdDSA JWT with `caller_kind` and `sandbox_id` claims when the gateway has JWT signing. Plain `http://` needs `allow_insecure_transport` and then has no caller proof | fetched | `overview.md:147-179` |
| "The middleware API is still evolving... Expect to update your service when you upgrade OpenShell." Legacy hooks go in 0.2.0 | fetched | `supervisor-middleware.md:88-90`, `:66` |
| The TypeScript SDK ships no generated types for the middleware service (only `openshell_pb`, `sandbox_pb`, `datamodel_pb`). It does depend on `@connectrpc/connect` and `@bufbuild/protobuf`, which can serve gRPC | read | `ls S/gen`; `@ai-openshell/sdk/package.json:47-51` |
| Gateway interceptors are control-plane only (API writes). Not a metering hook | fetched | `D/extensibility/gateway-interceptors.md:26` |
| **A provider profile whose endpoint is our own server is allowed.** Custom endpoints are a documented case, including `host.openshell.internal` for a service on the gateway host and "a reachable LAN/service hostname" | fetched | `inference.md:142-188`, `:207-210`, `:317-318` |
| The repo already does this: the real-sandbox test imports a profile whose endpoint is `host.openshell.internal:<port>` over plain HTTP, and the placeholder is swapped in `x-api-key` on the way | read | `apps/server/src/assistant/openshell.sandbox.ts:145-202`; result in `skills.md:72` |
| A private address is reachable when the endpoint names an exact hostname. Loopback, link-local and unspecified are never authorized. `allowed_ips` pins or widens | fetched, read | `network-rules.md:384-395`, `:424-427`; `sandbox_pb.d.ts:371-381` |
| An endpoint can be scoped to a path glob (`path`), so a rule can allow only `/v1/messages**` on a host | read | `sandbox_pb.d.ts:431-438` |

Not checked: the middleware proto itself (`proto/supervisor_middleware.proto` on GitHub), whether the VM or Docker driver's supervisor can reach a service on the gateway host and by what address, whether `network_middlewares` may be set by `setPolicy` after create or only at create, and whether the counts survive Claude Code's own retries. All four are prototype items (section 4).

**What the middleware count would be worth (inferred).** The supervisor is "on the trusted side of the boundary" (fetched, `D/about/architecture.md:47`, `:56-57`). It is the same component that holds the real key. A sandbox that could make the supervisor miscount could also take the key, so the count is as trustworthy as the key path the product already rests on.

## 2. A metering proxy of our own

The sandbox's `ANTHROPIC_BASE_URL` points at an endpoint we run. It forwards to the model host with the real key and reads `usage` from each response.

**What exists today (read).**

- `turn.ts:189-195`: the process's whole environment is three variables, `ANTHROPIC_BASE_URL` among them when `cfg.modelBaseUrl` is set. The server sets it per spawn.
- `packages/core/src/config/assistant.ts:33-37`, `:50`: `ASSISTANT_MODEL_BASE_URL` must be an `https` origin with no path.
- `deploy/assistant/profile.yaml:21-27`: the credential goes in `x-api-key` to `api.anthropic.com:443`, for the `claude` binary only.
- `openshell.ts:100-102`: every person's sandbox attaches the one provider `cfg.provider`. There is no policy passed at create.
- `deploy/README.md:202`, `:459`: `compose.yaml` and the chart pass no `ASSISTANT_*` variable, and the operator runs the gateway. A grep of `compose.yaml`, `values.yaml` and the templates for `assistant`, `openshell` and `anthropic` found nothing.
- `deploy/chart/templates/networkpolicy.yaml:4`, `:17`: ingress to the server is allowed only from the ingress controller's peers. There is no egress rule.

**What would change.**

| Thing | Today | With our proxy |
|---|---|---|
| Real model key | In OpenShell's provider store | In the meter's environment (a server secret or a sidecar's). OpenShell holds a second, low-value secret: the meter's own access key |
| Profile endpoint | `api.anthropic.com:443` | The meter's host and port, ideally with `path: /v1/messages**` |
| `ANTHROPIC_BASE_URL` | Unset, or the organization's gateway | The meter's origin. The organization's gateway, if any, becomes the meter's upstream |
| Network path sandbox to server | None (`skills.md:41`) | One: the meter's port. This is new attack surface on whatever process hosts it |
| Server egress | Database only | Also the model host. The chart has no egress rule, so nothing blocks it (read) |
| Chart ingress | Ingress controller only | The gateway's supervisors need a `from` peer for the meter's port |
| Config rule | `https` origin, no path | Unchanged if the token travels in a header. A token in the path would need the rule loosened |

**Do the leak-prevention properties hold?**

- *The key is never in the sandbox*: holds, and is stronger (inferred). The model key no longer enters OpenShell at all. The sandbox holds a placeholder for the meter's key, swapped by OpenShell as today (read: the test's profile does exactly this to a host-side server, `openshell.sandbox.ts:157-175`).
- *Only the model host is reachable*: becomes "only the meter is reachable". It holds by the same per-binary rule. What is lost is "the sandbox has no network path to anything we run". Put the meter on its own port that serves two routes and nothing else, not on the application's port.
- *Whoever runs the model endpoint can log bodies* (`leak-rules.md:28`): the meter is now such a place. It must not log or keep bodies, and `.claude/rules/server.md` wants a test for that.

**Which person a request belongs to.** Three ways, best first:

1. **A per-turn token in a header.** The server mints a random token per turn and sets `ANTHROPIC_CUSTOM_HEADERS` in the process's environment. Claude Code sends those headers on every request (fetched: `https://code.claude.com/docs/en/llm-gateway-protocol.md`, "Claude Code also sends any headers from `ANTHROPIC_CUSTOM_HEADERS`"). The meter maps token to person and run. A sandbox knows only its own token, so it can bill only itself, and a token dies with its turn. This gives usage per run for free. Not checked: that OpenShell's `rest` preset passes an unknown header through.
2. **A per-person OpenShell provider** with its own credential (`client.raw.createProvider` exists, read `openshell.sandbox.ts:186-194`). The sandbox cannot even see its identity. Costs a provider per person and the 10-second propagation (`prototypes.md:31`).
3. **`x-claude-code-session-id`**, which Claude Code sends by itself (fetched, same page, header table). Chosen inside the sandbox, so it is a label, not proof.

**Can it refuse the next request?** Yes (inferred from HTTP). The meter answers before forwarding, so a person over the limit gets no further model call: that is "stops within one model turn", since the turn that crosses the limit is the last one paid for. The overshoot is bounded by one response (`max_tokens` output plus that request's input). The status matters: Claude Code retries some failures. The guide says `x-should-retry: false` "marks it not retryable", and that an unrecognized `400` or `422` may be retried once or twice when earlier thinking blocks are present (fetched, same page, "Retry unchanged, then without earlier thinking"). So the refusal should be a 4xx other than 400/422/429 with `x-should-retry: false`, and the prototype confirms the count of calls. The server also learns of the refusal directly (the meter is ours) and can end the run with a code of its own instead of `MODEL`.

**Streaming and latency (fetched from the same guide unless marked).**

- Serve `/v1/messages` (Claude Code posts to `/v1/messages?beta=true`) and optionally `/v1/messages/count_tokens`. Forward `anthropic-beta` and `anthropic-version`, and error bodies unmodified.
- Never buffer: "If your gateway buffers a response until it is complete, Claude Code stalls." Pass SSE `ping` events through, or the idle watchdog aborts during long thinking.
- Usage is in the stream: `message_start` carries input and cache token counts, and `message_delta` the output count (inferred from Anthropic's streaming format, not fetched today). Read them from the bytes as they pass. Ask upstream for `identity` encoding so they are readable.
- A response that ends before the final `message_delta` has no final output count. The meter must charge an estimate or the last seen count for a cut stream. A killed process (`turn.ts` kills on stop, timeout and error, `leak-rules.md:117`) must abort the upstream request, or the provider keeps generating and billing.
- Cost: one more hop on the gateway host or cluster network, a few milliseconds against a multi-second model call (inferred, not measured). If it lives in the server process, long streams share its event loop, and a server restart cuts every answer in flight, which a restart already does.
- Price: tokens are exact, dollars need a price table per model. Under an organization's own gateway or Bedrock the price is unknown, which argues for a limit in tokens or for an operator-set price.

**Where it runs.** In the server process on a second listener (least to deploy, and it shares the per-person state the limit needs), or as a sidecar (isolates the new inbound surface and the model key from the process that holds people's note keys, at the price of a second service and a shared store). Inferred. The server already holds every person's unlock keys, so adding one model key does not change what a server compromise costs.

## 3. Third-party gateways with per-user budgets

| Product | Fit | Cost | Label |
|---|---|---|---|
| **LiteLLM proxy** | Budgets per key, user and team (`max_budget`, `budget_duration`), reserved before the call and settled after. Each person would need a LiteLLM key or user, created through its admin API | A Python service and its own PostgreSQL: "Every budget on this page is enforced against spend read from the database." Over-budget examples show 400, 401 and 429 bodies, so the status is not one fixed code. A second user directory to keep in step with ours. Must be kept current with Claude Code's betas | fetched `https://docs.litellm.ai/docs/proxy/users` |
| **Portkey** | Cost or token limits on a provider integration or key, weekly or monthly reset. A reached limit expires the key | Budget limits are "Enterprise" and select "Pro". Hosted by default, so prompts, personal notes included, pass through a third party. Self-hosting with budgets: the page does not say | fetched `https://portkey.ai/docs/product/ai-gateway/virtual-keys/budget-limits` |
| **Cloudflare AI Gateway** | Per-user limits by a metadata key, 429 over the limit | "Spend limits are deprecated" in favour of Policies. Hosted only. Same third-party exposure of note text | fetched `https://developers.cloudflare.com/ai-gateway/features/spend-limits/` |
| **Envoy AI Gateway** (now "Agent Router") | Token limits per user from an `x-tenant-id` header, charged after each response, 429 after | Kubernetes, Envoy Gateway and Redis. The page covers the OpenAI schema; Anthropic's native `/v1/messages` is not mentioned. No use on the Mac desktop install. The docs moved to another domain by redirect | fetched `https://theagentrouter.ai/docs/capabilities/traffic/usage-based-ratelimiting` (redirected from `aigateway.envoyproxy.io`) |
| **What OpenShell suggests** | Nothing for budgets. Its answer for content control on the path is supervisor middleware (section 1) | | fetched, section 1 |

Common to all four (inferred): none knows our people, so each needs a per-person credential or header minted by our server, which is the same identity work as section 2, plus a product to run, version and explain to an operator. Claude Code's own docs treat a gateway as the place for "Cost controls: enforce budgets and rate limits in one place" (fetched `https://code.claude.com/docs/en/llm-gateway`), so an organization that already runs one may set its own limits there. The product could support that case by doing nothing: `ASSISTANT_MODEL_BASE_URL` already points at such a gateway. It cannot attribute by person unless our server sends a header the gateway keys on, which `ANTHROPIC_CUSTOM_HEADERS` would also provide.

## 4. What a small prototype could settle

The gateway at `~/.p5s` was not touched. `lsof` showed no listener on 17670 when checked, so it appears to be down (read: `lsof -nP -iTCP:17670`, no output; not proof). `~/.p5s/gateway.toml` has no middleware registration (read).

**Prototype A, our own proxy. Needs no gateway change.** It reuses the pattern of `openshell.sandbox.ts`.

1. A 60-line Node forwarder on the host: accepts `/v1/messages`, checks a header token, pipes to the existing fake model (`startFakeModel`), reads `usage` from the SSE bytes as they pass.
2. Make the fake model report known usage in `message_start` and `message_delta`. Plan 5's first "Done when" line needs this anyway (`phase-5-5-budgets.skeleton.md:39`).
3. Import a profile whose endpoint is `host.openshell.internal:<forwarder port>`, set `ANTHROPIC_CUSTOM_HEADERS` in the turn's environment, run one turn.
4. Settles: the custom header arrives through OpenShell; the placeholder is swapped; the counted tokens equal the fake's; SSE is not held back (time to first event with and without the forwarder); what Claude Code does on a refusal of each candidate status with `x-should-retry: false` (how many calls arrive after it, and what the SDK's result message says); a killed process closes the forwarder's inbound connection so it can abort upstream.
5. Steps 1, 2 and the refusal and kill questions need no OpenShell at all: the test kit's local sandbox runs a real `claude` against the fake model (`turn.test.ts`). Only "the header and the stream pass through OpenShell's proxy" needs a gateway, and CI's `assistant-sandbox` job has one.

**Prototype B, supervisor middleware. Needs a gateway of its own.** It must edit the gateway TOML and restart, so it cannot use `~/.p5s` as it stands. Use a second scratch folder and another port, started from the same release files.

1. Generate the service from `proto/supervisor_middleware.proto` (tag `v0.1.11`) and serve `Describe`, `ValidateConfig` and `HttpHooks` with Connect on plain HTTP/2.
2. Register it with `allow_insecure_transport = true`, attach it by `network_middlewares` to the fake model's host at sandbox create.
3. Settles: by what address a VM or Docker supervisor reaches a host service; that DUPLEX delivers the SSE uncompressed and the count matches; that `sandbox_id` equals `SandboxRef.id` from `create`; what `claude` does on `403 middleware_denied`; added time to first event; what a stopped service does to a running turn; that the gateway refuses to start without the service, which decides the start order of the stack.

**Not settled by any prototype here:** real Anthropic usage numbers and price tables (no Console key, `prototypes.md:39`), Kubernetes, and how the middleware contract changes in 0.2.0.

## 5. The options side by side

| | A. Count from the session stream | B. Our own metering proxy | C. OpenShell supervisor middleware | D. Third-party gateway |
|---|---|---|---|---|
| Who produces the number | The sandboxed `claude` (`total_cost_usd`, `modelUsage` on the result; read, `sdk.d.ts:6454-6464`) | Our code, outside the sandbox, from the provider's bytes | Our code, called by the trusted supervisor | Their code |
| Can the sandbox misstate it | Yes in principle. Today the run has no shell and no file tool, so nothing in it can act but our image's `claude` (read, `phase-5-5-budgets.skeleton.md:50`; inferred) | No | No, while the supervisor holds | No |
| Refuses the next model call | Only by the server killing the run after a message arrives. A killed or crashed process never sends its result, so its last call goes uncounted unless each assistant message's usage is read | Yes, before forwarding | Yes, `deny` before credentials | Yes |
| Key location | OpenShell (unchanged) | Our meter | OpenShell (unchanged) | The gateway |
| New network path from the sandbox | None | To the meter's port | None from the sandbox; supervisor and gateway to the service | To the gateway |
| New moving parts | None | One HTTP listener, about 100 to 200 lines, and an identity token | A gRPC service, generated proto, gateway TOML and policy at create, JWT check, start order | A product, its store, a second user list |
| Works on the Mac desktop install | Yes | Yes | Yes if the supervisor can reach the service (prototype B) | LiteLLM yes with a database; the others no or hosted |
| Risk of breakage on upgrade | SDK field changes | Claude Code's gateway contract (documented) | OpenShell's middleware API, stated as unstable | The product's lag behind Claude Code |
| Matches the spec's "at the key proxy" | No | Yes, by making our proxy the key proxy | Yes, literally | Yes |

The SDK also has `maxBudgetUsd` per `query()` (read, `sdk.d.ts:2087`, `:6454`). It is enforced inside the sandbox, so it is a cheap per-run cap to add under any option, not the limit itself.

**Judgment (inferred).** B is the smallest design that gives a count the sandbox cannot touch and a refusal before the spend, with parts we control and can test without a gateway. C is the truest reading of the spec and keeps the key and the network picture as they are, but it ties the product to an unstable gRPC contract and to gateway configuration the operator owns, which `deploy/README.md:459` says we do not manage. A alone does not meet "a number the sandbox could not misstate", but it is the right first slice for recording usage per run and for the administrator's page, and it is what B and C fall back on for the per-run breakdown. D is for an organization that already runs one, and needs nothing built beyond an attribution header.
