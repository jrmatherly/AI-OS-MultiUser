# Phase 5, plan 5 (budgets and usage): research record

Written 2026-12-05 for plan 5, before the plan was written. The brief is `docs/superpowers/plans/completed/phase-5-5-budgets.skeleton.md`. The plan it led to is `docs/superpowers/plans/completed/2026-12-05-phase-5-budgets.md`, built on 2026-12-05 and 2026-12-06. "The build" below is that build's record. Code was read at `71a9d25`. Each line says how it is known. "Lead" means the lead session opened the file or ran the command. "Reported" means a research agent read, fetched or ran it and the lead session did not. "Measured" means an agent ran the bundled `claude` 0.3.334 in `-p` mode against a local fake model.

## How this was gathered

- The agents' full reports and the plan's four reviews are in `budgets-reports/`. The prototypes' sources are in `scripts/budgets/`, without the generated gRPC stubs or the VM image cache. Paths inside them that start `/private/tmp/` were a scratch folder that is gone.

- Three read-only agents. One read the server and the web client, one read the providers' and the Agent SDK's docs, and one read OpenShell 0.1.11's docs and SDK and the deploy files.
- The lead session opened `turn.ts:472-481`, `Chat.tsx:211-214`, and OpenShell's saved supervisor-middleware pages, including `configure.md:104`.
- Anthropic pages came from the local docs cache, synced between 2026-11-13 and 2026-12-04, not a fresh fetch. No live model call was made: there is no Console key.

## The finding that changes the plan

- **Every number the server sees today is the sandboxed process's own.** The server sets `ANTHROPIC_BASE_URL` in the process's environment and reads its stdout (reported: `turn.ts:189-195`). The only other count is OpenShell's request log per host and path, about four seconds late, with no tokens (reported: `network.ts`).
- **OpenShell's proxy meters nothing by itself.** It terminates TLS, reads method, path and query, and logs `ALLOWED METHOD url` with no bytes or status. Its metrics carry no sandbox label (reported: `sandbox_pb.d.ts:318-460`, OpenShell `observability/logging.md:53`, `gateway-metrics.md:186`).
- **OpenShell 0.1.11 has supervisor middleware.** The supervisor calls a gRPC service of ours for each request and response to a chosen host, after the network policy check and before credentials are injected. It can allow, deny or change either (lead: `extensibility/supervisor-middleware.md`, the sequence diagram). The service gets the sandbox's id and streams response bodies, SSE included, and the gateway fails closed (reported: `supervisor-middleware/operations.md:44,68-72,96-101,143-147`). "The gateway does not start if a service is unavailable or incompatible" (lead: `supervisor-middleware/configure.md:104`).
- So "enforced at the key proxy" can be built two ways: as middleware on OpenShell's proxy, or as a metering proxy of our own that OpenShell's proxy reaches.

## The options

| | Where the count is taken | Trust | Stop within one model turn | Cost |
|---|---|---|---|---|
| A. Session stream | The SDK's result message | The sandbox's own number. A killed run never reports its last call | Only with `maxBudgetUsd` inside the sandbox | Nothing new to run |
| B. Our own metering proxy | A listener of ours that forwards to the model with the real key and reads `usage` from each response | As trustworthy as the key path | Refuses the next request before forwarding. Overshoot is one response | A forwarder that streams SSE without buffering, a per-turn identity header, a new network path from the sandbox to something we run |
| C. Supervisor middleware | A gRPC service OpenShell calls per request and response | As trustworthy as the key path. Key and network picture unchanged | Denies the next request (403 to the sandbox) | A gRPC service with a proto not in the TS SDK, an API OpenShell calls "still evolving", registration in the operator's gateway TOML, gateway start coupled to ours, policy passed at sandbox create |
| D. Third-party gateway | LiteLLM, Portkey, Cloudflare, Envoy | Depends on the product | Yes, for LiteLLM | Its own database and user list. Hosted ones would see personal note text |

Each line is reported unless marked. The agent that read the proxy path judged B the smallest design that meets both "a count the sandbox cannot misstate" and "stop within one model turn" with parts we control (inferred).

### Option B in more detail (reported)

- The key moves from OpenShell into the meter. OpenShell still swaps a placeholder, now for the meter's access key, so "the key is never in the sandbox" holds.
- "Only the model host is reachable" becomes "only the meter is reachable". The meter should listen on its own port, not the server's API port.
- Which person a request belongs to: a per-turn token the server sets in `ANTHROPIC_CUSTOM_HEADERS` (Claude Code's gateway guide). The same token gives usage per run.
- It must not buffer, must pass SSE pings, must abort the upstream request when the process is killed, and must refuse with a status Claude Code does not retry. The prototypes below settle which.
- The chart needs an ingress rule for the meter's port. No egress rule stops the server reaching the model (`networkpolicy.yaml:4,17`).
- The real-sandbox test already points a profile at a host-side fake over `host.openshell.internal` (`openshell.sandbox.ts:145-202`), so a profile whose endpoint is ours is a known case.

## What the providers offer (reported, fetched)

- **The API's `usage` is the billing basis.** Each response carries input, output, cache-write and cache-read tokens. In a stream they come on `message_start` and `message_delta`.
- **The SDK's dollar figure is an estimate.** Its docs call `total_cost_usd` and `costUSD` "client-side estimates, not authoritative billing data", priced from a table bundled at build time (`code.claude.com/docs/en/agent-sdk/cost-tracking`).
- **Anthropic's reports cannot split one key by person.** They group by API key, workspace and model. `metadata.user_id` is not a grouping. They are 30 minutes to 24 hours late and need an Admin API key.
- **No native per-person cap fits a shared Console key.** Caps are per organization and per workspace, monthly, in dollars. The Admin API can make workspaces (up to 1,000) but not API keys.
- **Anthropic's Claude apps gateway is a precedent for enforcing at the proxy.** Per-user daily, weekly or monthly dollar caps, metered from each response, 429 at the cap, unknown models priced at $5/$25 per million tokens so they are never free, a floor estimate when a stream ends without usage. Its sign-in is per developer, so it does not fit a server-run sandbox as it is (inferred).
- **Bedrock** returns tokens per request. Its per-user budgets only alert (preview). **Vertex** has no usage interface. **LiteLLM** has dollar budgets per key, user, team or end user over any period.
- **Prices** have no machine-readable source: the Models API has none. Cache read costs 0.1, 0.05 or 0.025 of the input rate depending on the model, so it needs its own column. Keeping prices current means a rate table an administrator edits, or the SDK's bundled table, checked against Anthropic's cost report.
- **Units in practice.** Every per-person cap found in seven products is in money, and monthly is the one period all of them offer. Tokens appear only as per-minute rates. A sample, not a survey.

## What the server does today (reported unless marked)

- **Usage is dropped.** From the result message the server keeps `subtype`, `is_error`, `session_id` and `num_turns` (lead: `turn.ts:474-479`). Cost, `usage`, `modelUsage` and per-message usage are never read.
- **A resumed turn reports the conversation's total (measured).** A second turn reported `total_cost_usd` 0.04, the first turn's 0.022 plus its own 0.018. `usage` was this turn only. Every later turn of a chat resumes (`turn.ts:435`), so adding up `total_cost_usd` per turn double-counts.
- **A stopped or timed-out run reports nothing.** `end()` kills the process (`turn.ts:169-178`), so no result message arrives.
- **Per-message output counts need partial messages (measured).** `assistant` messages carry the right `input_tokens` and a placeholder `output_tokens: 1`. The real count comes on `message_delta`, which needs `includePartialMessages: true`.
- **`maxBudgetUsd` stops within one model turn (measured).** With a budget of 0.001 and a first response of 0.006, the process stopped before the next request with `error_max_budget_usd`. On a resume it counts only this call's spend. Today that ending shows as `MODEL` (`turn.ts:476-478`). It runs inside the sandbox, so it is a backstop, not the control (inferred).
- **Dollars in tests are not real (measured).** The fake's model names price at Claude Code's fallback rate (`costBasis: "unknown"`). Tokens pass through exactly, so tests should assert tokens.
- **The fake reports 1 and 1 tokens** (`apps/server/src/testing/model.ts:46,83`). An optional `usage` on `FakeTurn` is enough, and `/script` in `e2e-assistant.ts` passes it through.
- **Where a refusal goes.** `POST /api/assistant/turns` already awaits before `pool.start` (`routes/assistant.ts:117-121`). Refusals map in `REFUSALS` (`routes/assistant.ts:44-60`) and `REFUSED` (`Chat.tsx:76-81`). One run per person (`pool.ts:368`), so a person's tally has one writer.
- **The audit log is a poor ledger.** Writes are best-effort, there is no index on type, time or actor, and a member cannot read their own rows (`0004_audit_log.ts:24-26`). A usage table of its own is cleaner. The next migration is `0013`.
- **No settings table exists.** Every assistant setting is an environment variable in `parseAssistant` (`packages/core/src/config/assistant.ts:42-104`). A default limit fits there. A per-person limit needs a table.
- **Admin pages** take their guards from `routes/admin.ts:60`, live in `apps/web/src/pages`, and are registered in `main.tsx:61-65` and linked in `Shell.tsx:117-132`.

## Corrections to the skeleton

- An ending code the page does not know shows an empty alert, not "That did not work. Try again." (lead: `Chat.tsx:213`, `ANSWER_ENDED[e.code]`). Only an unknown refusal code falls back.
- "One session reported 0.0197 dollars over four turns" is not in `docs/superpowers/research/phase-5/` (reported: grep). Its source is unknown.

## The prototypes, run 2026-12-05

Two throwaway prototypes, each run once on this Mac, with the bundled `claude` 0.3.334 and a fake Messages endpoint that streams SSE with known `usage`. No real model: there is no Console key. Each line is reported unless marked. The lead session read prototype C's logs for the deny, the down service and the gateway's start error.

### B: a forwarder of our own (measured)

- **Counting.** About 90 lines between `claude` and the fake. It counted input, output, cache-write and cache-read tokens exactly as the fake sent them, and equal to the result message's `usage` on a first and a resumed turn.
- **Streaming.** No buffering: a byte the fake sent at 0.544 s reached `claude` at 0.547 s. Added latency on loopback, 200 requests: about 0.12 ms at the median and 0.21 ms at p95. A floor, not a cluster figure.
- **Identity.** `ANTHROPIC_CUSTOM_HEADERS` reached the forwarder on every model request. With `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, which `turn.ts` sets, there were no side calls. Without it, one `GET /api/hello` came with no header.
- **Refusal.** `429` without `x-should-retry: false` was retried nine times over two minutes. `429` with it, and `402` with or without it, stopped after one request with our text in the result. `403` read "Failed to authenticate". `413` was replaced by Claude Code's own text. `400` was sent six times. In every case the result was `subtype: "success"`, `is_error: true`, so the server must know it refused from its own tally.
- **Kill.** Killing `claude` mid-stream closed the forwarder's connection within 6 ms, and the forwarder aborted the upstream request. The partial response counted real input and cache tokens and a placeholder output of 1.
- **Meter down.** `claude` retried ten times and failed after about 178 s, so a dead meter holds a turn for three minutes unless the server's run timeout is shorter.
- **Through OpenShell** (on prototype C's gateway). A custom header reached a host-side endpoint unchanged, the placeholder was swapped for the key, and SSE stayed incremental. The sandbox asks for `gzip, deflate, br, zstd`, so a meter must ask its upstream for `identity` or decompress before it reads `usage`.

### C: OpenShell supervisor middleware (measured)

- **Contract.** `proto/supervisor_middleware.proto` at tag `v0.1.11` of `ai-openshell/openshell`, 1,205 lines, Apache-2.0, with no types in the TypeScript SDK. A Python gRPC service built from it received a real `claude` turn's request and its streamed response, each chunk about 2 ms after the fake wrote it, and counted the same tokens as the result's `usage`.
- **Identity.** The `sandbox_id` the service received equals the `SandboxRef.id` the server gets from `sandbox.create`. The sandbox cannot forge it.
- **Deny.** Over the limit, the next turn sent one request and stopped, with no retry. The sandbox always gets `403 {"error":"middleware_denied",...,"reason_code":"budget_exceeded"}` (lead: `deny-run.txt`), and `claude` shows "Failed to authenticate". The service cannot choose the status, headers or body (lead: proto lines 508-531).
- **Policy.** `sandbox.setPolicy` with `networkMiddlewares` took effect on a running sandbox in about 1.7 s. The base from `getConfig` must drop the `_provider_*` policies or the call is refused. The SDK's `wait: true` timed out though the policy applied; the cause was not found. Passing a policy at create replaced the default one and left `/bin`, `/lib` and `/proc` out.
- **Latency.** About 1 to 1.5 ms per request, measured from inside the sandbox with `curl`.
- **Fail closed.** With the service killed, every request got `403 middleware_failed`, `middleware_unavailable` (lead: `down-run.txt`), which `claude` shows the same as a deny. Killing it mid-stream cut the answer. With the service down, the gateway does not start (lead: `gw-nomw.log`). The gateway also asks the service to validate config at every policy create or update (reported: `configure.md:240`), so the service must be up for each sandbox create.
- **Operations.** Registration is in the operator's gateway TOML and needs a gateway restart. Plain http needs `allow_insecure_transport`, which turns off the caller proof, so JWT signing must be on or anything reaching the port can forge usage. `HttpHooks` came in 0.1.9 on 2026-11-12, and the docs say "Expect to update your service when you upgrade OpenShell" (reported).

## Checked again against current sources, 2026-12-05 (reported)

- OpenShell 0.1.11 (2026-12-01) is the latest release. No 0.2.0 is scheduled. `network_middlewares` can change on a running sandbox for services already registered.
- The Agent SDK's latest is 0.3.337, against the repo's 0.3.334. Nothing between them changes cost reporting, headers or retries.
- Claude Code documents a gateway's spend-limit refusal as `429` with `error.type: billing_error` and `x-should-retry: false`, which it does not retry. Prototype B's `429` with the header stopped after one request (measured).
- In a stream, `message_delta.usage` counts are cumulative. The 5-minute and 1-hour cache-write split, `service_tier`, `speed` and `inference_geo` come only on `message_start`, so a meter keeps both.
- Claude Code re-sends a dropped stream up to ten times, so a meter that cuts a stream will see the request again and must refuse it then.
- Anthropic's Claude apps gateway is ruled out by its docs: sign-in always runs the browser device flow, with no service token. Its design is still the one to copy.
- Anthropic's User Profiles (`anthropic-user-profile-id`) attribute requests per end customer in the Analytics API, 4 to 24 hours late and with no cap. Useful for reconciling, not for enforcing.
- The prices match the live pricing page. No native per-person cap exists for a shared Console key.

## What a meter of our own must refuse (B; reported, from the leak rules and the spec)

- A request with a missing, unknown, ended or reused turn token, or without the access key OpenShell injects.
- Any path but `POST /v1/messages` and `count_tokens`, so no Batches, Files or Admin calls.
- An upstream named by the request. The meter overwrites credential and routing headers.
- It also prices from the model the response says it served, caps or reserves streams near the limit, charges an estimate for an abandoned stream, caps body size and time, and never logs bodies. The hop from the sandbox to the meter carries note text, so it needs TLS in a cluster.

## Comparison and recommendation

| | B: our meter | C: OpenShell middleware |
|---|---|---|
| Count | Equal to the result's `usage` (measured) | Equal to the result's `usage` (measured) |
| Who the request is for | A per-turn token in the sandbox's environment | `sandbox_id` from the supervisor, unforgeable |
| Refusal `claude` reads | `429 billing_error`, our text, no retry | Fixed `403`, "Failed to authenticate" |
| Added latency | About 0.1 to 0.2 ms on loopback | About 1 to 1.5 ms |
| When our service is down | Turns fail after about 3 minutes of retries | Turns refused at once. The gateway will not start and sandboxes cannot be created |
| Contract | Claude Code's documented gateway protocol | `HttpHooks`, two releases old, "expect to update" |
| Operator work | One more listener, an ingress rule and TLS in the chart | Gateway TOML, start order, JWT keys |
| New network path from the sandbox | Yes, to the meter | No |

Recommendation (inferred, the lead's): **B**. Both count the same tokens. B gives `claude` a clean, documented refusal, and keeps our service out of the gateway's start and every sandbox's creation, on a documented and stable contract. C's one clear advantage is identity the sandbox cannot forge. Under B a stolen token can only spend its own person's budget, since each person has their own sandbox, as long as the meter refuses ended and reused tokens. C is the fallback if the owner puts "no new network path from the sandbox" above operator burden.

## Still not checked

- A tool turn of several requests denied partway, and how a cut stream is charged under either option.
- The Docker driver and Kubernetes addressing for C, and JWT signing.
- Side calls when the server runs `query()` rather than the `-p` CLI. The order of `message_delta` and a tool call on the pipe.
- Real Anthropic usage frames and prices: no Console key. Google Cloud and Foundry.

## The build

### `BETAS`, captured 2026-12-06 (Task 5a, measured)

- The pinned `claude` is 2.1.334, bundled by `@anthropic-ai/claude-agent-sdk` 0.3.334 (`claude --version` on the darwin-arm64 binary).
- For one run of the whole server suite on both engines, the meter appended every `anthropic-beta` value it received to a file. Every turn of the suite went through the meter: text, tool, skill, resumed and stopped turns, side calls, and the beta test's text turn under each of the 14 shipped model names. The union had 11 values. Three came from `meter.test.ts`'s own requests (`a`, `b`, `beta-canary-0e12`) and are not `claude`'s. The other eight are `BETAS`, sorted:
  - `claude-code-20250219`
  - `context-management-2025-06-27`
  - `effort-2025-11-24`
  - `interleaved-thinking-2025-05-14`
  - `mid-conversation-tool-changes-2026-07-01`
  - `per-turn-control-2026-07-01`
  - `thinking-display-updates-2026-08-18`
  - `thinking-token-count-2026-05-13`
- None names remote MCP servers, files or code execution.
- The values were drawn against the fake model. A real model, or a model name not on the shipped list, may draw another; the meter then drops it and logs the count.

### The real-sandbox script after Task 5a (CI job `assistant-sandbox`)

- First run, on `1c0d51f`: 11 of 12 passed. "the sandbox reaches the model's host and no other" failed, `curl` exit 22, because its probe sent no `x-api-key`. The meter refused it at check 2 before OpenShell had a placeholder to swap. Run `47614295624`.
- The probe now sends `$ANTHROPIC_API_KEY`, the sandbox's placeholder, as `claude` does. Second run, on `2583c69`: 12 of 12 passed in 2 min 15 s. Run `47614672979`.

### Task 10 on the Mac, 2026-12-06

Runs 1 to 3 at `f2befd8` plus this task's six tests, run 4 at `de05196` plus the review's fixes, on the owner's Apple Silicon Mac. OpenShell 0.1.11 from `~/.p5s/bin`, VM driver, loopback `127.0.0.1:17670`, TLS off and unauthenticated (`~/.p5s/gateway.toml`). Gateway: `nohup ~/.p5s/bin/openshell-gateway --config ~/.p5s/gateway.toml > ~/.p5s/gateway-t10.log 2>&1 &`. Image: `docker build -t aios-assistant:sandbox-test deploy/assistant` on OrbStack. Suite: `OPENSHELL_URL=http://127.0.0.1:17670 pnpm --filter @aios/server test:sandbox --reporter=verbose`. Run 1 put a `--` before `--reporter=verbose`, and vitest then used its default reporter.

| Run | Result | Cold start | Suite |
|---|---|---|---|
| 1 | 17 passed, 1 failed: "a stopped answer closes the request at the model" | 23.8 s | 122.5 s |
| 2 | 18 passed | 1.8 s | 112.3 s |
| 3 | 18 passed | 1.8 s | 100.7 s |
| 4, after the review's fixes | 18 passed | 1.8 s | 100.5 s |

- **Run 1's failure was the test's.** It expected the cut answer's row to have 0 output tokens. The row had 1: an estimate takes the larger of `message_start`'s output count, which the fake sends as 1, and the time floor. The input, 6,543, and `estimated` were as scripted, and the fake's connection closed within the 10 seconds. The test now checks the input and `estimated` only, as the plan asks.
- **The header and the key.** Both passed OpenShell in all four runs: the meter wrote the turn's row, and the fake saw the model key and no `x-aios-turn`. `grep` for the model key under `/sandbox` and in `/proc/self/environ` found nothing. From run 4 the search also reads `/proc/[0-9]*/environ`, and the same search must first find the placeholder's prefix, so it cannot pass without grep running. Pointed once at the prefix instead of the key, the test failed: it found `/proc/self/environ` and one other process's environment. Environments of processes the sandbox user does not own are not readable, and their errors are dropped.
- **The pause.** A 5-second gap after `message_start` ended `done` with the scripted tokens and `estimated` false, in all four runs.
- **The limit.** The events ended `LIMIT`, the fake had one request 20 seconds later, and `ps` showed no `claude`.
- **The model's own port.** `curl` to the fake's port from the sandbox failed, and the fake received nothing. From run 4 the test requires exit 7 or 28, refused or timed out, so a missing `curl` (127) fails it. The `ps` in the limit test must also exit 0.
- **Other paths of the meter.** `/v1/files` and `//other.example/v1/messages` both reached the meter and got its `404`, in runs 2 to 4. OpenShell passed both to the meter rather than refusing them. The fake received nothing. Run 1 did not print which.
- **CI's timeout** stays at 20 minutes. The longest local suite was 122.5 s; the six tests add about 27 s, most of it the limit test's 20-second wait and the 5-second pause.
- **Not checked here.** Job `assistant-sandbox` on the Docker driver: the lead pushes at the end. Why run 1's cold start took 23.8 s and the later ones 1.8 s: the image and VM state were cold, not looked into.

### The shipped prices (Task 1, recorded by Task 11)

In dollars for a million tokens. The source is `https://platform.claude.com/docs/en/about-claude/pricing`. The plan's author read it in the local docs cache fetched 2026-12-03. The plan's fact-check fetched the live page on 2026-12-05 and found every row equal to it (from `budgets-reports/plan5-review-facts.md`, not fetched again here). The code holds the same figures as micro-dollars: Task 11 printed `SHIPPED_PRICES` from the built `@aios/core` at `57f6c56` and compared each row with this table. `PRICES_CHECKED` is `2026-12-05`.

| `model` | Input | Cache write, 5 min | Cache write, 1 h | Cache read | Output |
|---|---|---|---|---|---|
| `claude-fable-5-2` | 8 | 10 | 16 | 0.20 | 40 |
| `claude-fable-5-1` | 10 | 12.50 | 20 | 0.25 | 50 |
| `claude-fable-5` | 10 | 12.50 | 20 | 1 | 50 |
| `claude-opus-5-5` | 4 | 5 | 8 | 0.20 | 20 |
| `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-opus-4-5` | 5 | 6.25 | 10 | 0.50 | 25 |
| `claude-sonnet-5-5` | 2 | 2.50 | 4 | 0.10 | 10 |
| `claude-sonnet-5` | 2 | 2.50 | 4 | 0.20 | 10 |
| `claude-sonnet-4-6` | 3 | 3.75 | 6 | 0.30 | 15 |
| `claude-haiku-5-5`, prompts up to 100,000 tokens | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| `claude-haiku-5-5`, above 100,000 prompt tokens | 0.50 | 0.625 | 1 | 0.05 | 2.50 |
| `claude-haiku-4-5` | 1 | 1.25 | 2 | 0.10 | 5 |
| `""`, any other model | 10 | 12.50 | 20 | 1 | 50 |

- Fast mode is charged at twice the row, United States inference at 1.1 times, and each web search adds 0.01 dollars (read in `packages/core/src/budget/prices.ts`).
- An administrator's own row for Haiku 5.5 keeps the shipped rates above 100,000 prompt tokens. The plan had it lose them (the plan's call 28). Changed on 2026-12-25: the own row now scales them, and Opus 5.6 and Sonnet 5.6 have rows this table lacks (`decisions/log.md`).
- No real bill has been compared with these rows.

### What the plan's reviews changed

Each line is inferred from the plan's "Status" and "Self-review" and from the reports' names in `budgets-reports/`. The reports were not read again for this record.

- **The attacker's review** (`plan5-review-attacker.md`): four high and five medium findings. Each became a rule in the meter and a test that fails without it. A request takes its slot before the meter awaits anything. A request waits for the same person's rows still being written. A cut answer has a floor by time, and three estimated answers close a turn. The path is compared as text and never resolved as a URL. An answer with no readable usage is charged by size. Only listed `anthropic-beta` values are forwarded. The listener has timeouts and a cap on connections. An abandoned request is charged at the row for any other model.
- **The builder's review** (`plan5-review-build.md`): the kit builds its own meter and every caller of `createPool` is named, Task 5 was split into 5a and 5b, the e2e servers' settings moved to Task 2, and the meter got a listen host, a run id, the timer's 5-second floor and the recipe for a failing insert.
- **The fact-check** (`plan5-review-facts.md`): corrections to the plan's calls 6, 11, 12, 19, 23 and 24 and to Tasks 2, 7, 9 and 11. It matched the eleven price rows against the live pricing page.
- **The cold review** (`plan5-review-cold.md`): Task 5a's Steps 5, 10 and 11, the price writes, two read policies, the guide's line on compose and two Global Constraints.
- **The pre-flight scan,** run before Task 1, found twelve more conflicts between the plan and the code. Its rulings are in the plan's "Corrected after the build" notes, marked C1 to C12. The scan itself is in the build's worktree and is not committed.

### The 403 (Task 5b, from its report)

`claude does not ask again after the meter's 403` passed against the bundled `claude` 2.1.334. The test's server counted one `POST /v1/messages`, and still one 5 seconds later. So the plan's call 12 stands, and its Step 6 for Task 5b, which tries `401`, did nothing.

### The whole suite, 2026-12-06 (Task 11, run here)

One Apple Silicon Mac, at `57f6c56`, after `pnpm -w turbo run build`. One suite at a time, with the model faked and every sandbox a local process. `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres` runs every database test on PGlite and on PostgreSQL in the same run. The machine was busy throughout: another project's tests and typecheck ran beside these, and `uptime` read a load average between 6 and 23.

| Suite | Command | Result |
|---|---|---|
| Core | `TEST_PG_URL=… pnpm --filter @aios/core test` | 800 passed, 3 skipped, 33 files |
| Skills | `pnpm --filter @aios/skills test` | 21 passed |
| Server, run 1 | `TEST_PG_URL=… RTK_DISABLED=1 pnpm --filter @aios/server test` | 8 failed, 2,388 passed, 30 skipped |
| Server, run 2 | the same | 1 failed, 2,395 passed, 30 skipped |
| Server, run 3 | the same | 4 failed, 2,392 passed, 30 skipped |
| Server, run 4 | the same | 2,396 passed, 30 skipped, 58 files and 1 skipped, 217 s |
| Web unit, run 1 | `pnpm --filter @aios/web test` | 1 failed, 310 passed, 5 skipped |
| Web unit, run 2 | the same | 311 passed, 5 skipped |
| Web browser, PGlite | `pnpm --filter @aios/web e2e` | 218 passed, 17 skipped |
| Web browser, PostgreSQL | the same with `E2E_ENGINE=postgres` and `E2E_PG_URL` | 218 passed, 17 skipped |
| Desktop unit | `pnpm --filter @aios/desktop test` | 297 passed |
| Desktop browser | `pnpm --filter @aios/desktop e2e` | 116 passed, 1 skipped |
| Chart | `node deploy/chart/check.mjs` | `chart ok` |

- **The 17 browser skips** are the specs that need Keycloak, which skip when `E2E_OIDC_ISSUER` is unset (from Task 8's report; the count is the same here).
- **The server's failures were 13 in three runs, in different tests each time, all on PostgreSQL.** Every file that failed passed when run alone straight after: `deprovision.test.ts`, `providers.test.ts` and `vault.test.ts` after run 1 (123 passed), `migrate-all.test.ts` after run 2 (6 passed), and `turn.test.ts`, `provider.test.ts`, `deprovision.test.ts` and `desktop.test.ts` after run 3 (235 passed).
  - **Twelve were timeouts.** Eleven tests passed the default 5-second test limit, and one, in `migrate-all.test.ts`, lost its PostgreSQL connection to the 5-second connect limit. They are in files plan 5 did not change (`git diff --stat e7e181b..HEAD` on the six files prints nothing). The cause is taken to be the machine's load (inferred: they moved between runs, passed alone and did not recur in run 4).
  - **One is a race in a plan 5 test.** In run 3, `a stopped turn is still charged for the answer it cut` in `turn.test.ts` found a row with 1,577 input tokens where it expects the scripted 5,000. The test stops the turn as soon as the fake model has begun its answer. It does not wait for the meter to read `message_start`. When the stop comes first, the meter charges the request by its size, which is what the plan's call 10 asks for a request abandoned before any usage was read. So the meter did what it should and the test's wait is too early (inferred from the test and the row; not reproduced, and not fixed here, because this task changes no code). It passed in runs 1, 2 and 4 and alone.
- **The web unit failure** was `a share from another split rebuilds a wrong key with no error` in `apps/web/src/crypto/escrow.test.ts`: "shares must contain unique values but a duplicate was found". The test joins one share from each of two splits, and the two carried the same coordinate by chance (inferred from the library's error, not read in its code). The file is from phase 4 and plan 5 did not touch it. It passed in the second run.
- **Plan 5's named tests.** In the two browser runs each of the six tests under "spending limits", and `with the assistant off there is no Usage entry`, shows as passed in the log. In the desktop run `the switch is off on first run and no TCP socket is listed` passed. The server and core runs use the default reporter, which names only failures: apart from the one race above, no plan 5 test is among them.
- **Not run for this record:** the real-sandbox script (`test:sandbox`), which needs the OpenShell gateway. Its four runs are above. CI's job `assistant-sandbox` has not run the six new tests.
- `RTK_DISABLED=1 pnpm typecheck`, `RTK_DISABLED=1 pnpm lint` and `pnpm --filter @aios/core test src/repo-rules.test.ts` passed after the record was written (7 of 7 for the last).

