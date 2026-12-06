# Phase 5 plan 5 (budgets): validation of the research against current sources

Goal: help the owner choose where plan 5 counts model spend and enforces a per-person monthly dollar limit (option B, our own metering proxy, or option C, OpenShell supervisor middleware). This file checks `docs/superpowers/research/phase-5/budgets.md`, `budgets-providers.md` and `budgets-proxy.md` against sources read on 2026-12-05. Read-only: no repo file changed, nothing run against a gateway or a model.

Labels: **fetched** = read today over the network (`gh` against the public repo, npm, or WebFetch of the live page). **cache** = the local Anthropic docs cache `~/.claude-code-docs/cache/`, file date given; three pages were compared with the live page and matched. **read** = a file in the repo or the scratchpad. **inferred** = my reasoning.

Not checked: whether OpenShell's `rest` proxy passes an unknown request header through (the other agents' prototype settles it); what `claude` 2.1.334 actually does on each refusal status (documented behaviour only, below); the live copies of `llm-gateway-protocol`, `errors` and `env-vars` (cache dated 2026-12-03 to 12-05, not re-fetched); OpenShell's unreleased `main` beyond commit titles; Google Cloud and Foundry.

## 1. OpenShell

| Claim | Label | Source |
|---|---|---|
| The repo is `ai-openshell/openshell` (the old `NVIDIA/OpenShell` name redirects), Apache-2.0 | fetched | `gh api repos/NVIDIA/OpenShell` returns `full_name: ai-openshell/openshell`, `license: Apache-2.0` |
| **0.1.11 is still the latest release**, published 2026-12-01. Releases are weekly (0.1.8 on 11-10, 0.1.9 on 11-17, 0.1.10 on 11-24). `main` is 45 commits ahead of the tag. `@ai-openshell/sdk` latest on npm is 0.1.11 | fetched | `gh release list -R NVIDIA/OpenShell`; `gh api repos/ai-openshell/openshell/compare/v0.1.11...main`; `npm view @ai-openshell/sdk` |
| No 0.2.0 date exists. Milestones stop at 0.1.8 and none is named 0.2.0 | fetched | `gh api repos/ai-openshell/openshell/milestones?state=all` |
| The streaming `HttpHooks` service that option C needs is three weeks old: added in 0.1.9 by PR #4359 (merged 2026-11-12), which also deprecated `EvaluateHttpRequest` and `HttpResponsePreReturn` "removed in 0.2.0", and made a middleware selector with a port fail validation | fetched | v0.1.9 release notes; `gh api .../commits?path=proto/supervisor_middleware.proto` |
| **The proto is published**: `proto/supervisor_middleware.proto`, 1,205 lines at tag `v0.1.11`, last changed 2026-11-12. Services `SupervisorMiddleware` (`Describe`, `ValidateConfig`, deprecated `EvaluateHttpRequest`, `EvaluateWebSocketSession`) and `HttpHooks` (`EvaluateHttpRequestHook`, `EvaluateHttpResponseHook`, both bidirectional streams). A copy is at `/private/tmp/claude-501/s/462415502413/scratchpad/val/supervisor_middleware.proto` | fetched | `gh api repos/ai-openshell/openshell/contents/proto/supervisor_middleware.proto?ref=v0.1.11` |
| The TypeScript SDK repo (`ai-openshell/sdk-typescript`, v0.1.11) has no middleware types: the only hit for `supervisor_middleware` is the policy field in `src/gen/sandbox_pb.ts` | fetched | `gh api search/code` |
| `RequestContext` carries `request_id`, `sandbox_id`, `originating_process`, `sandbox` (name) and `workspace`. The proto says to use `sandbox_id` for "authorization, persistence, durable correlation, and identity" and names only for display | fetched | proto lines 1062-1081 |
| **`network_middlewares` can change on a live sandbox.** The policy table lists it as applied "While the sandbox runs". "You can add, remove, or reconfigure built-in middleware and external services already registered with the gateway. Apply the change with `openshell policy set`." Registering a new service still needs the gateway TOML and a restart | fetched | `docs/how-it-works/policies/overview.mdx:33` and `manage-policies.mdx:207` at `v0.1.11`; read `osdocs/extensibility_supervisor-middleware_configure.md:239-243` |
| The gateway asks the service to validate its `config` whenever a policy is created or updated, so the service must be up for every sandbox create, not only at gateway start | read | `configure.md:240` |
| A request `deny` is always `403 Forbidden`, `error: middleware_denied`, plus an optional `reason_code` of at most 64 bytes. The service cannot choose the status, the headers or the body | fetched, read | proto lines 512-531; `operations.md:147` |
| 0.1.11 itself: "Policy reloads and credential changes no longer close every open connection; open connections are re-checked against the new rules" (#5361). Nothing else in 0.1.10 or 0.1.11 touches middleware or credential injection | fetched | v0.1.11 and v0.1.10 release notes |
| 0.1.8: a static credential without placement metadata resolves only in `Authorization`. `x-api-key` needs an explicit placement. The repo's profile already declares `auth_style: header`, `header_name: x-api-key` | fetched, read | v0.1.8 notes (#4886); `deploy/assistant/profile.yaml:15-19` |
| On `main` after the tag: "fix(middleware): preserve HTTP request failure causes (#4145)" and "feat(observability): describe credential preparation outcomes (#6164)". Titles only | fetched | compare output |

What this means (inferred). Option C's contract is the newest part of OpenShell, has one release of history behind the hooks it would use, and its maintainers say it will change. The proto being public and Apache-2.0 removes "a proto not in the TS SDK" as a blocker: it can be generated with the `@bufbuild` tools the SDK already depends on. The live-update answer removes one of the "not checked" items in `budgets.md:70` in C's favour.

## 2. Claude Code and the Agent SDK

| Claim | Label | Source |
|---|---|---|
| The repo pins `@anthropic-ai/claude-agent-sdk` 0.3.334 (Claude Code 2.1.334). npm latest is 0.3.337, published 2026-12-04 | read, fetched | `apps/server/package.json:27`; `npm view` |
| 2.1.335 to 2.1.337 change nothing about cost reporting, `maxBudgetUsd`, custom headers or retries. The gateway items are sign-in and display fixes | cache | `changelog.md` (2026-12-04), lines 1-440 |
| `ANTHROPIC_CUSTOM_HEADERS`: `Name: Value`, newline-separated, needs 2.1.227 or later. Sent on every request, and a custom header replaces a built-in one of the same name. The approval dialog applies only when the value arrives through server-managed, project or local settings, not through the process environment | cache | `claude-code__env-vars.md:144` (2026-12-05); `llm-gateway-protocol.md:131,358`; `llm-gateway-connect.md:275-294` |
| Gateway contract: serve `/v1/messages` (and optionally `/count_tokens`), forward `anthropic-beta` and `anthropic-version` verbatim, never buffer, pass `ping` events, forward error bodies unmodified | cache | `llm-gateway-protocol.md:43,70-73,175` (2026-12-03) |
| A body that ends after a content block has started but before the final `message_delta` is treated as a dropped connection, and dropped connections are re-issued within the retry budget (up to 10 tries) | cache | `llm-gateway-protocol.md:71`; `errors.md:618-624` (2026-12-05) |
| `x-should-retry` is honoured: "`true` marks the response retryable and `false` marks it not retryable", as "one input" | cache | `llm-gateway-protocol.md:181` |
| **The documented no-retry refusal is a `429` with `error.type: billing_error` and `x-should-retry: false`.** "Temporary 429 throttles [are retried], but not a gateway's spend-limit `429`, which isn't a throttle". Version floors: 2.1.239 for the spend-limit case, 2.1.311 for `x-should-retry` on 429 and 529. The pinned 2.1.334 has both. The SDK's assistant-message error enum includes `billing_error` | cache | `errors.md:629,699-701,1141-1152`; `claude-apps-gateway-spend-limits.md:52`; `agent-sdk__typescript.md:1746` |
| An unrecognised `400` or `422` can be retried up to twice when earlier thinking blocks are present, unless `CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE=1` (2.1.334 or later) | cache | `llm-gateway-protocol.md:253-270` |
| A `401` or `403` is retried only when an `apiKeyHelper` supplies the credential, and then within the full retry budget. The repo uses an `ANTHROPIC_API_KEY` placeholder, not a helper | cache, read | `errors.md:636`; `profile.yaml:15` |
| `maxBudgetUsd` stops "when the client-side cost estimate reaches this USD value. The estimate can pass this value". It counts only the call's own spend. Unchanged | cache | `agent-sdk__typescript.md:572`; `cost-tracking.md:75` |
| With a custom base URL the routing hint headers (`x-claude-code-request-class` and others) are off unless `CLAUDE_CODE_GATEWAY_HINT_HEADERS=1`. `x-claude-code-session-id` is always sent. `GET /v1/models` discovery is off by default | cache | `llm-gateway-protocol.md:125,133-141,335-338` |

## 3. Messages streaming usage, prices, native per-person features

Usage in a stream (cache: `docs__en__api__messages__create.md` and `...beta__messages__create.md`, both 2026-12-04; the streaming page fetched live today and identical to the cache on these lines):

- `message_start.message.usage` is the full `Usage` object: `input_tokens`, `output_tokens` (a placeholder, 1 to 3 in the examples), `cache_creation_input_tokens`, `cache_read_input_tokens`, `cache_creation.ephemeral_5m_input_tokens` and `.ephemeral_1h_input_tokens`, `server_tool_use.web_search_requests` and `.web_fetch_requests`, `service_tier`, `speed`, `inference_geo`, `output_tokens_details.thinking_tokens`.
- `message_delta.usage` is the smaller `MessageDeltaUsage`: `output_tokens` (always), and nullable `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens_details`, `server_tool_use`. Each is described as "The cumulative number of ...". The page's warning reads "The token counts shown in the `usage` field of the `message_delta` event are *cumulative*."
- **The 5-minute and 1-hour cache-write split, `service_tier`, `speed` and `inference_geo` are not in `message_delta`.** They price differently (1.25x and 2x input, the fast-mode rate, the 1.1x US multiplier), so a meter has to keep them from `message_start` and take the final counts from the last `message_delta`.
- Claude Code posts to `/v1/messages?beta=true`. The beta delta usage adds `iterations` and `fallback_credit`. "A `compaction` entry's tokens are not included in the top-level `usage` fields", so a meter that sees `iterations` must add its compaction entries. Whether Claude Code 2.1.334 ever triggers server-side compaction was not checked.
- In the simple examples `message_delta.usage` is `{"output_tokens": 15}` only. In the server-tool example it restates input and cache counts with new values (2,679 at start, 10,682 at the end). So: use the delta's input counts when present, else the start's.

Prices (fetched live today, `https://platform.claude.com/docs/en/about-claude/pricing.md`): the table in `budgets-providers.md` section 4 is correct row for row. Missing from it and now confirmed: Fable 5.1 ($10, $12.50, $20, $0.25, $50), Fable 5 ($10, $12.50, $20, $1, $50), Opus 4.8, 4.7, 4.6 and 4.5 at the Opus 5 rates, fast mode (Fable 5.2 $16/$80, Opus 5.5 $8/$40, Opus 5 $10/$50), web search $10 per 1,000 searches, web fetch free, Sonnet 5's $2/$10 now permanent. Haiku 5.5's higher rate applies per request when the prompt (input plus cache reads plus cache writes) is over 100,000 tokens. No machine-readable price source appeared.

Native per-person enforcement (cache, dates given):

- Still none for a Console organization's shared key. The Spend Limits API "is available to Claude Enterprise organizations only" (`manage-claude__spend-limits-api.md`). The per-user usage report covers "Only usage attributable to a seat user", Enterprise only (`analytics__usage__list_by_user.md`). Per-user monthly limits exist only in the Claude Code workspace, whose keys are minted at sign-in (`manage-claude__workspaces.md:34-37`, 2026-12-03). "Can the Admin API create API keys? No." (`manage-claude__admin-api.md:1849`, 2026-11-30).
- **New to the research: User Profiles and the `anthropic-user-profile-id` request header.** A `uprof_` id sent on each request attributes it in the Analytics API (`group_by[]=user_profile_id`, `user_profile_ids` filter). It is built for safety enforcement per end customer ("a company gets a single one rather than one for each person in it"), needs a separate organization for end-customer traffic, carries no spend cap, and the reports are 4 to 24 hours late (`manage-claude__user-profiles__attribute-requests.md`, 2026-12-04; `analytics__usage__list.md:164,310`). It is a reconciliation aid at most, and it must be stamped outside the sandbox. It does not make enforcement native.

## 4. Anthropic's Claude apps gateway

- Self-hostable: yes. "a self-hosted service", "included in the `claude` binary", run with `claude gateway --config gateway.yaml`, needs PostgreSQL and an OIDC identity provider (fetched live today, `https://code.claude.com/docs/en/claude-apps-gateway.md`; cache `claude-apps-gateway-deploy.md:250-251`).
- **It cannot sit behind a server-run sandbox with one service identity.** "There is no service-token flow for unattended pipelines. Gateway sign-in always runs the browser device flow" (fetched live, line 487). Caps are keyed on the signed-in user's own session JWT, and "The gateway has no user directory" (cache, `spend-limits.md:142`). There is no per-person header. Each person would have to complete a device sign-in inside their own sandbox, and the token would then live in the sandbox.
- Licence and cost: "no separate license or per-seat fee. The gateway is part of the `claude` binary" (cache, `deploy.md:58`). The binary is Anthropic's proprietary software under its commercial terms, not open source (inferred; no licence page was read). Its client protocol may break: "indefinite backwards compatibility isn't guaranteed" (fetched live).
- So `budgets.md:44` is right, and stronger than "does not fit as it is (inferred)": the docs rule it out. Its value is as the design to copy: check before each `/v1/messages`, meter after each response, `429 billing_error` with `x-should-retry: false`, an unknown-model price so nothing is free, a floor estimate for a stream that ends without usage.

## 5. Security of option B

The threat model in the repo's own words:

- The model key "lives outside the sandbox and is injected into outbound requests" (spec, `2026-11-28-multi-user-aios-design.md:442`). Prototype 2 found the real key 0 times in the sandbox's environment, memory and files (`prototypes.md:12`).
- The network is "closed by default, and opened per binary" (`prototypes.md:29`). The deployed profile names one host and one binary, `claude` (`deploy/assistant/profile.yaml:21-26`).
- "The session has no built-in tool (`tools: []`), so nothing in the sandbox can make a request or write a file on the model's word" (`leak-rules.md:16`). As built in plan 4, "no skill can run a shell command yet" (spec line 451). So today the only thing that speaks on the wire is our image's `claude`. The hostile actor is a later skill with a shell, a compromised image, or a `claude` bug. Shared notes are untrusted input (spec line 446).
- "A run that has read personal content loses network access beyond the model" (spec line 448). Whoever runs the model endpoint "can log it" (`leak-rules.md:28`). The sandbox has no network path to anything we run: notes travel over stdio (`prototypes.md:33`).
- A stopped run's process once made one more model call that re-sent a personal note. The fix kills the process (`leak-rules.md:117`).
- A policy change takes up to 10 seconds to reach a sandbox (`leak-rules.md:85`).

What B changes (inferred from the above and the two research files):

1. The sandbox gains a network path to a listener we run. That listener parses bytes the sandbox chose, in or beside the process that holds every person's unlock keys.
2. The identity token is in the sandbox (`ANTHROPIC_CUSTOM_HEADERS` is in the process's environment). The model key never was. Anything in the sandbox can read it and replay it.
3. Every request body, personal note text included, now passes through our code in clear.
4. The real model key moves from OpenShell's store into our process.

What a hostile process in the sandbox could send, and what the meter must do:

| It sends | The meter must |
|---|---|
| Its own token on requests of its own making | Accept that this bills only its own person. Bind the token to one person and one turn, compare in constant time, and refuse it the moment the turn ends or is stopped |
| No token, an unknown token, another turn's token, or two token headers | Refuse. Never count a request as unattributed and forward it |
| A request without the access key OpenShell injects | Refuse. That key is the proof the request came through the supervisor and from the `claude` binary. Anything else on the cluster or host network that reaches the port lacks it |
| Any path other than `POST /v1/messages` and `/v1/messages/count_tokens` (Batches at half price and off the stream, Files, Models, Admin, a full URL, `CONNECT`) | Refuse by allowlist. The upstream host is fixed in config and never taken from the request, or the meter is an open relay holding the organization's key |
| Its own `x-api-key`, `Authorization`, `anthropic-workspace-id`, `anthropic-user-profile-id`, `Host`, `anthropic-beta` values | Overwrite the credential and routing headers. Forward `anthropic-beta` and `anthropic-version` as Claude Code's guide requires |
| A dearer model, `speed: "fast"`, `service_tier`, `inference_geo: "us"`, a huge `max_tokens` | Either allow only the configured models, or price what the response says was served (`model`, `speed`, `service_tier`, `inference_geo` on `message_start`). Never price from the request |
| Many requests at once when the person is near the limit | Reserve before forwarding, or cap streams in flight per token. Otherwise each passes the pre-check and the overshoot is one response times the number in flight |
| A stream it abandons before `message_delta`, or a slow reader | Charge the input counts seen on `message_start` plus an output estimate, abort the upstream request, and put a deadline on idle downstream writes |
| `stream: false` | Read `usage` from the JSON body as well |
| Oversized or malformed bodies and headers, slow uploads | Cap sizes and time. Do not parse the body beyond what pricing needs. Prefer to parse only the response |
| Anything, hoping it is logged | Never log or store bodies or the token, and have a test for it, as `.claude/rules/server.md` asks of the model path |

Also B: the test profile reaches the fake model over plain HTTP (`openshell.sandbox.ts:145-202`). In a cluster the hop from the supervisor to the meter would carry note text, so it needs TLS or a stated reason it does not. `ASSISTANT_MODEL_BASE_URL` already requires `https` (`packages/core/src/config/assistant.ts:33-37`).

What C changes instead (inferred): nothing new is reachable from the sandbox, the key stays where prototype 2 proved it, and identity is `sandbox_id`, which the supervisor supplies and the sandbox cannot forge or replay. The new surface is a gRPC listener that the gateway and every supervisor call. With `allow_insecure_transport` it has "no caller proof" (`budgets-proxy.md` section 1, from `overview.md:147-179`), so it needs the gateway's JWT signing turned on, or anything that reaches its port can report forged usage for any sandbox. It also sees every body, so the no-logging duty is the same.

## Corrections to the existing research

1. `budgets.md:34` and `budgets-proxy.md` ("a 4xx other than 400/422/429"): wrong about 429. The documented refusal that Claude Code does not retry is `429` with `error.type: billing_error` and `x-should-retry: false`. It is also the one the SDK names (`billing_error`). Source: cache `errors.md:629,699-701,1141`, `claude-apps-gateway-spend-limits.md:52`.
2. `budgets.md:24` (C: "Denies the next request (403 to the sandbox)") is right but incomplete: the 403's status and body are fixed by OpenShell, so C cannot send the documented spend-limit refusal. A `403` is retried only with an `apiKeyHelper`, which the repo does not use. What `claude` prints for it is still a prototype item.
3. `budgets.md:70` ("whether `network_middlewares` can be set after a sandbox is created"): it can. Source: `manage-policies.mdx:207` at `v0.1.11`.
4. `budgets.md:70` and `:24` ("the middleware proto", "a proto not in the TS SDK"): the proto is public at `proto/supervisor_middleware.proto`, Apache-2.0. The TS SDK still has no types for it.
5. `budgets-proxy.md` section 2 ("`message_delta` the output count (inferred, not fetched today)") and `budgets.md:40`: confirmed and sharpened. The delta's counts are cumulative, and the cache-write split, `service_tier`, `speed` and `inference_geo` are on `message_start` only. Beta `iterations` compaction tokens sit outside the top-level counts.
6. `budgets.md:44` (apps gateway "does not fit ... (inferred)"): now sourced. "There is no service-token flow for unattended pipelines."
7. `budgets-proxy.md` cites `github.com/NVIDIA/OpenShell`-era facts under the name OpenShell without the org: the repo is `ai-openshell/openshell`. 0.1.11 remains the latest, as `leak-rules.md:90` says.
8. `budgets.md:43` is still right, with one addition: User Profiles (`anthropic-user-profile-id`) give per-customer attribution in Anthropic's reports, late and without a cap.
9. `budgets.md:9` ("not a fresh fetch"): the pricing, streaming and apps-gateway pages were fetched live today and match the cache.

## What bears on the choice between B and C

- **For B: the refusal.** Only B can answer with the documented no-retry `429 billing_error`. C's deny is a fixed 403. In both, our own code knows it refused and can end the run with its own code, so this matters for clean behaviour inside `claude`, not for correctness.
- **For B: stability.** B rests on Claude Code's gateway protocol page, which is long, versioned and written for third parties. C rests on hooks added on 2026-11-12, with the legacy pair going in 0.2.0 and a warning to "Expect to update your service when you upgrade OpenShell", on a project that releases weekly.
- **For C: identity and exposure.** C's identity comes from the supervisor. B's is a bearer token readable inside the sandbox, safe only while it is scoped to one person and one turn. C adds no path from the sandbox to our code and leaves the key where it was proved absent. B's meter has eleven refusals to get right (the table above), each needing a test.
- **For C: fewer unknowns than the research said.** The proto is public and middleware can be attached to a running sandbox.
- **Against C, unchanged:** registration is in the gateway's TOML, the gateway will not start without the service, and the service must also be up at every policy create or update.
- **Neither is replaced by anything Anthropic ships.** No per-person cap exists for a shared Console key, and the apps gateway has no service identity.
- A middle path the documents do not cost (inferred, not verified): B with identity from a per-person OpenShell provider credential instead of a header token (`budgets-proxy.md` section 2, way 2). It removes the replayable token from the sandbox at the price of one provider per person and the 10-second propagation.
