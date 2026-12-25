# Phase 5, plan 5: Budgets and usage (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Built on 2026-12-05 and 2026-12-06. Tasks 1 to 5a are on branch `phase-5-budgets`, pull request 50, merged as `f9a1a87`. Tasks 5b to 10 are on branch `phase-5-limit`, in 13 commits from `69a89c0` to `57f6c56`, then Task 11's record. Each place the build departed from this text has a note that begins "Corrected after the build", and the build's own calls are under "Calls the build made". The counts of the whole-suite run are in `docs/superpowers/research/phase-5/budgets.md`, "The build". The rest of this paragraph is the plan's status before the build. Draft, written 2026-12-05 and revised the same day after three reviews: an attacker's, a builder's and a fact-check. Each finding was checked against the code before it was applied. The code was read at `4c0ec08` for the draft and at `9de47ad` for the revision. The two hold the same files: `git diff --stat 4c0ec08 9de47ad` prints nothing. Run for the revision: `git diff --stat`, greps for callers, and one `node -e` line that printed `https://evil.example/v1/messages 56 55` (see "Checked for this plan"). Nothing else was run, because the meter does not exist yet. Every measurement here is the research record's, from two throwaway prototypes run once on one Apple Silicon Mac against a fake model. The reviews, with the cold review that followed, are `plan5-review-attacker.md`, `plan5-review-build.md`, `plan5-review-facts.md` and `plan5-review-cold.md` in `docs/superpowers/research/phase-5/budgets-reports/`. After the reviews the lead session priced Claude Haiku 5.5 by prompt length (call 6). The owner answered the three questions below on 2026-12-05 and chose subagent-driven execution. A cold review of the revision followed, and its fixes are in (Task 5a's Steps 5, 10 and 11, the price writes, two read policies, the guide's compose line and two Global Constraints).

**Goal:** A person's model spending stops at their monthly dollar limit, and an administrator sees who used what under the one organization key.

**Architecture:** The server runs a meter, a second HTTP listener on its own port. Every model request a sandbox makes goes to the meter and nowhere else. The meter checks the turn's token and the access key OpenShell injects, reads the person's spend and limit from the database, and either refuses or forwards the request to the model with the organization's key. It reads the token counts out of each response as the bytes pass, prices them from a price table, and writes one row per request to a usage table. A refusal at the limit ends the run with a code of its own, and a person at their limit is refused a new question before a sandbox starts. An administrator sets the default limit, each person's own limit and the prices on one page, which also shows each person's month.

**Tech Stack:** As plans 1 to 4. One migration, `0013_budgets`. The meter is `node:http` and `node:https`. No new dependency. The Agent SDK stays at 0.3.334.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", the whole "Owner decisions" table (settled), "### Assistant" and "Left to the builder" before any task. "Spend. Per-user budgets and usage attribution are enforced at the key proxy" now means this meter (`decisions/log.md`, 2026-12-05, "Plan 5: spend is counted and refused by a meter of our own"). That decision also supersedes one row of the table, "The assistant's model source", which says the key proxy holds the credential. Task 11 marks it.

**Skeleton:** `docs/superpowers/plans/completed/phase-5-5-budgets.skeleton.md`. This plan replaces it. Task 11 moved both to `plans/completed/`.

**Research:** `docs/superpowers/research/phase-5/budgets.md`. Read "The prototypes", "Checked again against current sources" and "What a meter of our own must refuse" before Task 4. Prototype B's code, about 90 lines of forwarder, is at `docs/superpowers/research/phase-5/scripts/budgets/proto-b/proto.mjs`, and prototype C's at `scripts/budgets/proto-c/`. Both are throwaway. The plan does not depend on them. **Plans 1 to 4 as built:** `docs/superpowers/plans/completed/2026-12-04-phase-5-session-core.md`, `completed/2026-12-04-phase-5-leak-rules.md`, `completed/2026-12-04-phase-5-chat.md`, `completed/2026-12-05-phase-5-skills.md`.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Answered by the owner on 2026-12-05

1. **The sentences.** Build them as drafted in "Sentences for the owner".
2. **The three calls stand.** A month is a calendar month by UTC (call 4). An answer a person stops is still charged, by an estimate when the model had not yet reported its use (call 10). A removed member's usage rows are kept, and a purge of their personal space does not delete them (call 18).
3. **TLS to the meter inside a cluster.** The meter can serve TLS, the server refuses a plain `http` meter address unless the gateway is on the same machine, and the chart gets the values. The first cluster run is plan 6's kind job. Routing the meter through the ingress was the other choice, and it was turned down because it puts an endpoint that holds the organization's key on the internet.

## What this plan leaves out, on purpose

- **OpenShell's supervisor middleware.** Owner decision, 2026-12-05. It is the fallback if "no new network path from the sandbox" ever outranks operator burden.
- **`maxBudgetUsd`.** Call 15.
- **Bedrock, Vertex and Foundry.** Plan 6. The meter speaks the Anthropic Messages protocol to one `https` upstream and sends the key in `x-api-key`.
- **Limits in tokens, and daily or weekly periods.** Owner decision, 2026-12-05.
- **A limit for a team or for the whole organization.** Not asked for.
- **A warning before the limit, and mail at the limit.** Not asked for.
- **Usage by skill or by conversation, and a cost on each answer.** The usage table holds a run id the meter makes for each turn. It links to no `assistant.turn` row and to no conversation, so either view needs that link added first. The `assistant.turn` audit row gains nothing.
- **Reading a request's body.** The meter never parses one (call 7). What that leaves open is in "What is not closed".
- **Reconciling with the provider's own cost report.** It needs an Admin API key and is 30 minutes to 24 hours late (research record).
- **The memory a conversation uses.** The skeleton notes it is not measured. It is not money.
- **The assistant in standalone mode.** Plan 6. "The desktop app" below says what this plan leaves it.
- **A real model.** No test calls one, as in plans 1 to 4.

## Why this is safe

This plan moves the organization's key into the server and gives every sandbox a network path to a listener the server runs. Each can open a hole.

1. **The key is still never in the sandbox.** The sandbox holds OpenShell's placeholder. OpenShell swaps it for the meter's access key, which buys nothing anywhere else. The model's key is added by the meter after the request has left the sandbox (Tasks 4, 5a and 10).
2. **The meter is not a relay to other hosts or other paths.** It serves `POST /v1/messages` and `POST /v1/messages/count_tokens` and nothing else. It compares the raw request path as a string and builds the forward only from the upstream in its configuration, so nothing in a request can name another host. It forwards only the request headers on a short list, and only the `anthropic-beta` values on a list taken from the pinned `claude`. So a sandbox cannot reach Batches, Files or the Admin API by path, and cannot add a header that routes or bills elsewhere (Task 4). It does not read a request's body: see "What is not closed".
3. **A request is refused unless it proves two things.** The access key shows it came through OpenShell's proxy from the `claude` binary. The turn token shows whose turn it is. A missing, unknown, doubled or ended token is refused, and so is anything without the key (Task 4).
4. **A token is worth one person's own turn.** It is 32 random bytes, made per turn, and dies the moment the turn ends for any reason. Each person has their own sandbox and one run at a time (`pool.ts:350-368`), so a stolen token spends only its own person's budget, and only while their turn runs (Tasks 4 and 5a).
5. **The count is taken outside the sandbox.** The meter reads `usage` from the model's own response bytes. It prices from the model the response names, never from the request (Tasks 3 and 4).
6. **A request the meter forwarded is charged unless the model answered an error.** A model with no price of its own is charged at a default set at the dearest shipped rate. A stream that ends without its final counts, a request abandoned before the model answered, and a 2xx answer whose usage cannot be read are each charged an estimate. The estimate has a floor by time, so hidden output does not make it small, and a turn's token is closed after three estimated answers (Tasks 1 and 4, call 10).
7. **The limit is read fresh for every model request, after the person's rows in progress are written.** The meter keeps no tally of money in memory. A request waits for the same person's usage rows that are still being written, so the answer just finished is in the sum it is checked against. A limit an administrator lowers reaches a running turn at its next request, and a restart loses nothing (Task 4).
8. **At most two requests are in flight for a turn.** A request takes its place in the count before the meter awaits anything, so a burst cannot pass the cap. A process that fires many requests just under the limit overshoots by two answers at most (Task 4).
9. **An ended turn cannot call the model again.** Ending a turn closes its token and cuts its requests in flight, whether or not the sandbox's process died. Until now a stopped turn's process was only known to be gone on the local sandbox and by one `ps` on a real one (`apps/server/src/assistant/sandbox.ts:14-17`).
10. **The meter logs nothing it carries.** No body, no header value, no token, no key. Its own lines hold a fixed sentence, an error's class name or a count. A person's note text passes through it, as it passes through the model's endpoint (Task 4).
11. **The listener is bounded.** It binds `127.0.0.1` unless a deployment says otherwise. It has a header timeout, a request timeout and a cap on connections. A refused request's body is read to a limit of size and time and then the socket is closed (Tasks 2 and 4).

### What is not closed

- **Note text now passes through the server's meter in the clear.** The server already holds every note and every unlocked key, so a server compromise costs what it cost before. The meter's listener is new code that parses bytes a sandbox chose.
- **The meter does not read a request's body, so what the Messages API can do with a body is not stopped.** A hostile process can ask the provider for a server tool, such as web search or web fetch, in an ordinary request, and text can leave by the provider's network. This is not new: the profile admitted the whole of `api.anthropic.com` to the sandbox before (`deploy/assistant/profile.yaml:21-27`). Dropping `anthropic-beta` values that are not on the list closes the provider features that need one. The attacker's review names remote MCP servers, files read by id and code execution as such features. That is the review's recollection of the provider's features, not fetched here. An operator can turn web search off for the organization in the provider's Console (from the review, not checked).
- **The meter is reachable by anything that can reach its port.** On a single host it binds `127.0.0.1` by default, which a sandbox reaches as `host.openshell.internal` on the Mac and on CI's Docker driver, as the real-sandbox script's fake model is reached today (`testing/model.ts:137`, `openshell.sandbox.ts:56`). In a cluster it binds every address and the chart's policy names the peers. Both keys are still needed to get past the first check.
- **The overshoot is real.** A person can pass their limit by the answers in flight when they cross it, two at most. One answer can be as large as the model's output cap.
- **A cut stream's charge is an estimate.** It can be over or under the provider's bill. It leans high: three characters to a token, and never less than 300 tokens for each second the request ran. A person who stops a slow answer pays more than the text they saw.
- **A turn on a flaky connection can end early.** Three estimated answers close a turn's token and the turn ends with the ordinary sentence. An honest `claude` cuts a stream only when the turn is ending or a stream has stalled (Claude Code's error page, "Automatic retries", local docs cache fetched 2026-12-03).
- **Some of the provider's charges are not in the table.** Fast mode is charged at twice the row and United States inference at 1.1 times, from the pricing page. Priority Tier, and tokens the provider reports outside `usage` (the beta `iterations` entries for compaction), are not modelled. Claude Haiku 5.5's two tiers are shipped, but an administrator's own row for it has one set of rates and loses them (call 6). The Mythos models are not shipped, so they are charged at the default row, which is above Mythos 5.2's list price. Opus 4.1 and Opus 4 list at 15 and 75 dollars, above the default row's 10 and 50. They are retired except on Bedrock and Google-managed Vertex, so this matters only once plan 6 adds those providers (pricing page, the same cache).
- **Corrected after the build.** An administrator's own row for a shipped model that has a `long` tier keeps the shipped `long` tier. It no longer loses the two tiers (call 28; read in `priceFor`, `packages/core/src/budget/prices.ts`, at `57f6c56`). An own row typed under a dated name, such as `claude-haiku-5-5-20261001`, at first got no `long` tier, because `priceFor` found the tier by the own row's exact name (from Task 7's second review). The fix after the branch review finds the shipped row by the same name match a served name uses. The test's dated case failed with the fix removed (run on 2026-12-06).
- **Prices go stale.** No provider publishes prices a program can read. The shipped list says the day it was checked, and an administrator's own row wins.
- **The header lists depart from Claude Code's gateway guide.** The guide says to pass `anthropic-*` request headers and `anthropic-beta` values through unchanged, because a gateway pinned to a list strips the next capability on the release that introduces it (`https://code.claude.com/docs/en/llm-gateway-protocol.md`, "Request headers" and "Forward as open lists", cache fetched 2026-12-03). This meter pins both on purpose, because stripping `anthropic-workspace-id`, `anthropic-user-profile-id` and unlisted beta values is the safety point. What may break: a later Agent SDK release whose `claude` sends a new `anthropic-*` header or beta value loses that capability here. `claude` is pinned by the SDK version, and Task 5a's test fails when the pinned `claude` sends a value the list lacks, so a bump has to look. A real model may still draw a value the fake does not ("Not covered").
- **A wrong meter key is silent in the log.** Check 2 refuses it with `403` and logs nothing, so a request a hostile process forges cannot fill the log. The turn ends `MODEL`.
- **Corrected after the build.** Three more lines are open, each from a task's review and none fixed. With the chart's meter on and `networkPolicy` off, the meter binds `0.0.0.0` and no policy names its peers, which is half of call 27 (Task 9). An upstream that fails before its headers charges nothing, as "Forwarding" asks, and 256 connections without a key can fill the listener (Task 4). The Usage page's count of answers cut off counts estimated rows, and the count of answers counts runs, so the sentence can overstate (Task 7).
- **A dead meter still fails slowly for some causes.** If the sandbox cannot reach the meter at all, the turn ends within 30 seconds with a line in the log (call 16). If the meter's upstream is down, `claude` retries for about three minutes or until the turn's time limit.
- **A real model.** Nothing here shows a real provider's `usage` frames or a real bill. The counts were equal to `claude`'s own in a prototype against a fake.

## Checked for this plan (2026-12-05)

Read at `4c0ec08` by the drafting agent, and again at `9de47ad` for the revision, unless a row says otherwise. "Research" means `docs/superpowers/research/phase-5/budgets.md`, where each line says how it was known. "Docs cache" means `~/.claude-code-docs/cache/`, fetched 2026-12-03 by its own `.meta` files. A row that was run says so.

| Fact | Where |
|---|---|
| A turn's process gets three variables: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and, when `cfg.modelBaseUrl` is set, `ANTHROPIC_BASE_URL` | `apps/server/src/assistant/turn.ts:189-195` |
| Every ending goes through `end`, which emits one `done` or `error`. An `error` aborts `kill`, which ends the process. `stop` takes `"STOPPED"` or `"TIMEOUT"`. `end` logs every error code but `STOPPED` | `turn.ts:169-186` |
| After `end`, the generator's loop returns and its `finally` runs before a reader that is pulling events sees anything more. So a close in `finally` hides a missing close in `end` from any test that reads the events | `turn.ts:169-178`, `:488-506` |
| The turn passes `settingSources: []` and a `settings` object with no `apiKeyHelper`. It notes the `init` message as `started` | `turn.ts:394-409`, `:440` |
| The `error` event's codes are `MODEL`, `SANDBOX`, `STOPPED` and `TIMEOUT`, declared in the server and again in the page | `turn.ts:81`; `apps/web/src/assistant/api.ts:47` |
| From the result message the turn keeps `subtype`, `is_error`, `session_id` and `num_turns`. Any result that is not a success becomes `MODEL` | `turn.ts:474-479` |
| `runTurn` has three callers: the pool's `events`, one helper in `turn.test.ts` and one in the real-sandbox script | `apps/server/src/assistant/pool.ts:308`; `turn.test.ts:196`; `openshell.sandbox.ts:263` |
| `createPool` has seventeen callers: `main.ts:73`, `testing/kit.ts:272`, `openshell.sandbox.ts:518`, `pool.test.ts:97`, `:278`, `:572`, `:591`, `:616`, `:633`, `:1377`, `:1493`, `chats.test.ts:113`, `:124`, `assistant/skills.test.ts:89`, `leak.test.ts:165`, `routes/assistant.test.ts:72`, `routes/skills.test.ts:152` | `grep -rn "createPool(" apps packages`, run for the revision |
| `apps/server/tsconfig.json` includes all of `src`, so `openshell.sandbox.ts` is typechecked. Only `tsconfig.build.json` excludes it | Both files |
| One run per person: `begin` throws `BusyError` when `p.run` is set. `begin` is synchronous by design | `pool.ts:350-368` |
| The pool's `Outcome` is derived from the event's codes, and the `assistant.turn` row holds `turns`, `tools`, `refused`, `outcome` and `personal`. The pool has no run id | `pool.ts:135`, `:227-245`; `grep -n "runId\|randomUUID" pool.ts` finds nothing (builder's review) |
| `POST /api/assistant/turns` awaits `told` only for a question with personal notes on a secure request. An ordinary question awaits nothing before `pool.start`. A thrown error class is mapped to an `HttpError` through `REFUSALS` | `apps/server/src/http/routes/assistant.ts:44-63`, `:112-133` |
| The page maps a refusal's code to a sentence in `REFUSED`, and an unknown code falls to "That did not work. Try again." | `apps/web/src/assistant/Chat.tsx:76-81`, `:406`; `apps/web/src/copy.ts:214` |
| An ending is drawn as `ANSWER_ENDED[e.code]`, so a code not in the map draws an empty alert. The skeleton says otherwise and is wrong | `Chat.tsx:210-215`; `copy.ts:206-211` |
| `useAssistant` reads `GET /api/assistant` once | `apps/web/src/assistant/useAssistant.ts:9-29` |
| The local sandbox of the tests sets `ANTHROPIC_BASE_URL` to the fake model's address and `ANTHROPIC_API_KEY` to `test-key`, after the turn's own variables | `apps/server/src/testing/assistant.ts:85-93` |
| The fake model reports `input_tokens: 1` and `output_tokens: 1`, names its model `fake`, answers a request with no tool as a side call, sends `x-should-retry: false` with its errors, records each main call's headers, and listens on `127.0.0.1`. Its `text` turn already takes `delayMs`, a wait before anything is sent | `apps/server/src/testing/model.ts:7-24`, `:34-48`, `:77-95`, `:123-127`, `:137` |
| Nine places build a local sandbox on a fake model and may run a turn: `turn.test.ts:186`, `assistant/skills.test.ts:88`, `leak.test.ts:168`, `pool.test.ts:93`, `:1380`, `chats.test.ts:109`, `routes/assistant.test.ts:71`, `routes/skills.test.ts:151`, `testing/e2e-assistant.ts:13`. A tenth, `kit.test.ts:102`, starts a local sandbox to place files and spawns no `claude` | `grep -rn "localSandbox(" apps`, run for the revision |
| `testing/model.test.ts:16`, `:118` and `:143` spawn `claude -p` in a local sandbox with no turn. They are the fake's and the sandbox's own tests | The same grep |
| The kit builds its pool inside the synchronous `makeBareDeps`, from overrides fixed before any database exists. `makeKit` is async. Each test file's own `setup` then replaces `deps.assistant` with a pool on its own fake model. The kit-built pool runs a turn in one test | `testing/kit.ts:96-101`, `:271-276`, `:290-294`, `:558-569`; `pool.test.ts:53-59`, `:88-104`, `:126-135` |
| `@aios/server/testing` exports `dist/testing/kit.js` only, and `kit.ts` re-exports the `FakeTurn` type | `apps/server/package.json:7-16`; `testing/kit.ts:39` |
| `sql` and `withOwnerTx` come from `@aios/core/testing` | `packages/core/src/testing/index.ts:3` |
| Three tests end a turn by a deadline of 1 or 2 seconds | `turn.test.ts:351`; `pool.test.ts:511`, `:666` |
| `buildDeps(config, db, log, runtime?)` makes the pool. `run` calls `loadConfig`, listens on `PORT` with no host, so on every address, and its stop handler ends the pool before the database closes | `apps/server/src/main.ts:39-81`, `:84-141` |
| `standalone.ts` and three tests call `buildDeps` with three arguments | `apps/server/src/standalone.ts:152`; `http/app.test.ts:87`, `:854`, `:894` |
| A test that needs a closed database opens a second one and closes it | `http/app.test.ts:156-177` |
| `ASSISTANT_MODEL_BASE_URL` must be an `https` origin with no path. `isSecureUrl` takes `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`. `readEnv` reads `NAME` or the file `NAME_FILE` names. A failed parse names variables and no value | `packages/core/src/config/assistant.ts:33-37`, `:50`; `config/env.ts:15-48`, `:52-63` |
| `loadMigrationConfig` never parses the assistant: it is `toConfig(parse(migrationSchema, env))`. Only `loadConfig` adds `assistant`. The server passes its full `Config` to the in-process migration. The draft's row said otherwise and was wrong | `packages/core/src/config/config.ts:204-218`; `main.ts:93-97` |
| The notice names the host of `cfg.modelBaseUrl`, or `api.anthropic.com` | `packages/core/src/notice/notice.ts:17-20` |
| The latest migration is `0012_skills`. A table's shape to copy is `0011_assistant_notice`. Both catalog allowlists name every table | `packages/core/src/db/migrate.ts:25-41`; `migrations/0011_assistant_notice.ts:5-25`; `db/catalog.test.ts:31-47`; `apps/server/src/auth/auth.test.ts:468-484` |
| `app.purge_personal` deletes a person's notes, keys and notice row | `0011_assistant_notice.ts:26-46` |
| The advisory lock keys in use are 7301001, 7301002, 7301003, 7301016 and 7301017 | `migrate.ts:42`; `testing/engines.ts:189`; `audit/audit.ts:136`; `keys/user-keys.ts:61`; `skills/skills.ts:54` |
| `withUser` runs a transaction as `aios_app` with the person's id set, and checks no membership. `audited` runs a change and its audit row in one transaction | `packages/core/src/db/tx.ts:16-45`; `apps/server/src/http/routes/personal.ts:234-256` |
| `appendAudit` takes one lock every audit write shares, and should come last in its transaction. Audit types are a closed list. A member cannot read their own audit rows. The audit insert policy is `with check (true)` | `audit.ts:5-58`, `:168-185`; `migrations/0004_audit_log.ts:21-26` |
| The audit page's labels are the `LABELS` record, and it draws only data keys on `FIELDS` | `apps/web/src/pages/Audit.tsx:10-63`, `:66-90` |
| `adminRoutes` registers `.use("/api/admin/*", requireFreshSession(deps), requireAdmin)`, and it is mounted on the root app. So every `/api/admin/*` route mounted after it passes both guards first, as the escrow route relies on. Both guards answer 404 to anyone else. The members route lists members and removed people with names | `apps/server/src/http/routes/admin.ts:60`, `:94-164`; `http/app.ts:137-142`; `http/session.ts:101-122` |
| A thrown error class becomes a status through `NOTE_ERRORS`, where `ForbiddenError` is 403 | `apps/server/src/http/errors.ts:137-146` |
| The skills routes answer 404 while the assistant is off, after the member gate | `apps/server/src/http/routes/skills.ts:73-80` |
| Pages are registered in `main.tsx` and linked in `Shell.tsx`. The Skills link shows when the assistant is on. `useDirectory` gives members and removed people | `apps/web/src/main.tsx:60-65`; `apps/web/src/pages/Shell.tsx:97-131`; `pages/Members.tsx:37-56` |
| The profile sends the credential in `x-api-key` to `api.anthropic.com:443`, for the `claude` binary only | `deploy/assistant/profile.yaml:12-27` |
| The chart's container and policy name port 8787 only. Its Service exposes port 80 with `targetPort: http`, the container's 8787. Its `env` admits twelve names and no `ASSISTANT_*`. Its check renders with helm 4.3.2 and no cluster | `deploy/chart/templates/deployment.yaml:62-64`, `service.yaml`, `networkpolicy.yaml:16-29`, `values.schema.json:33-50`, `check.mjs:1-27` |
| `compose.yaml` publishes one port, the proxy's, and passes no `ASSISTANT_*` variable | `deploy/compose.yaml:1`, `:10-32`, `:105` |
| The deploy guide says the server never holds the model credential, and names the test `the process is given three variables, no key and no server path` | `deploy/README.md:566`; `turn.test.ts:284` |
| The real-sandbox script points a profile of its own at a fake on `host.openshell.internal`, listening on `127.0.0.1`, with credential `sandbox-test-key`. It builds its configuration by hand. CI gives it a gateway at `http://127.0.0.1:8080` | `apps/server/src/assistant/openshell.sandbox.ts:52-58`, `:117-209`; `.github/workflows/ci.yml:131` |
| The browser tests' assistant server takes its settings from `ASSISTANT_ENV`, and the desktop tests keep a copy. Both servers are `testing/e2e-assistant.ts`, which calls `run` | `apps/web/e2e/global-setup.ts:17-45`; `apps/desktop/e2e/server.ts:15-23`; `testing/e2e-assistant.ts:1-14` |
| The desktop app's standalone test asserts no TCP socket is listening | `apps/desktop/e2e/standalone.spec.ts:197` |
| `openssl` is on this Mac | `command -v openssl`, run 2026-12-05 for the draft: OpenSSL 4.1.1 |
| The forwarder counted the same tokens as `claude`'s own result, added about 0.12 ms at the median on loopback, and passed a byte in 3 ms | Research, prototype B, measured there |
| `ANTHROPIC_CUSTOM_HEADERS` reached the forwarder on every model request. With `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` there were no side calls in `-p` mode | Research, prototype B, measured there |
| `429` with `x-should-retry: false` stopped `claude` after one request with our text. `429` without it was retried nine times over two minutes. In every case the result was `subtype: "success"`, `is_error: true` | Research, prototype B, measured there |
| A `403` stopped `claude` after one request with no retry, and `claude` showed "Failed to authenticate" | Research, prototype C, "Deny" (`budgets.md:86`), measured there with OpenShell's own 403. Prototype B read the same text for its 403 (`:77`) |
| Claude Code retries a `401` or `403` only while an `apiKeyHelper` script supplies the credential. It re-sends a dropped connection up to ten times, and a stalled stream at most once | Claude Code's error page, "Automatic retries", docs cache `claude-code__errors.md:616-636`. No prototype sent a `401` |
| Killing `claude` mid-stream closed the forwarder's connection within 6 ms. With nothing listening, `claude` retried ten times and failed after about 178 s | Research, prototype B, measured there |
| Through OpenShell a custom header reached a host-side endpoint unchanged, the placeholder was swapped, and the stream stayed incremental. The sandbox asks for `gzip, deflate, br, zstd` | Research, prototype B on prototype C's gateway, measured there |
| Claude Code documents a gateway's spend-limit refusal as `429` with `error.type: billing_error` and `x-should-retry: false` | Research, "Checked again against current sources"; docs cache `claude-code__errors.md:629` |
| Claude Code's gateway guide says to forward `anthropic-version` and `anthropic-beta` unchanged, to treat headers as open lists, and to pass `retry-after`, `x-should-retry` and `anthropic-ratelimit-unified-*` back | Docs cache `claude-code__llm-gateway-protocol.md:116-124`, `:165-182` |
| `message_delta.usage` counts are cumulative and may restate input counts. The 5-minute and 1-hour cache-write split, `speed` and `inference_geo` come on `message_start` only | Research, "Checked again against current sources", and the validation report it rests on |
| Thinking is billed as output tokens, and when streaming the count appears only on the final `message_delta` | Extended-thinking page, docs cache `docs__en__build-with-claude__extended-thinking.md:295` |
| The list prices, per million tokens. Fast mode is twice the standard rate on Fable 5.2, Mythos 5.2, Opus 5.5 and Opus 5, three of which are shipped here. United States inference is 1.1 times on 4.6 and later. Haiku 5.5 is priced by prompt length, which counts input, cache reads and cache writes. Models from 4.6 on, except Haiku 5.5, take a full context window at the standard rate | `https://platform.claude.com/docs/en/about-claude/pricing`, docs cache `docs__en__about-claude__pricing.md:18-37`, `:174`, `:188-208`, `:253-257`. The fact-check fetched the live page on 2026-12-05 and found all eleven shipped rows equal to it. The research record holds no price table |
| The API ids of the current models. A response from a model before the 4.6 generation, such as Opus 4.5 or Haiku 4.5, names a dated id | The `claude-api` skill's model table, cached 2026-11-03; models overview, quoted by the fact-check, fetched 2026-12-05 |
| OpenShell's network policy takes method and path rules for a `rest` endpoint | Scratchpad `osdocs/how-it-works_policies_network-rules.md:111-132`, `:264-293` (v0.1.11) |
| `new URL("//evil.example/v1/messages", "https://api.anthropic.com")` is `https://evil.example/v1/messages`. `Math.ceil(50 * 1.1)` is 56 and `Math.ceil(50 * 11 / 10)` is 55 | `node -e`, run by the lead session and again for this revision |

Not checked:

- Side calls under `query()`, which the server uses, as against the `-p` mode the prototypes ran. The fake answers one with zero tokens after Task 2.
- A tool turn of several requests refused partway, on either sandbox. Task 5b and Task 10 run it.
- That `claude` reports `init` before its first model request under `query()`. If it comes after, the turn's count is already above zero and the timer of call 16 does nothing.
- How OpenShell's supervisor is given a private certificate authority.
- Whether a provider profile's endpoint can be limited to a path. The policy form takes paths (the table above). The profile's YAML form was not checked, and the meter checks the path itself.
- Whether `host.openshell.internal` resolves on OpenShell's Kubernetes driver. Task 2's rule does not depend on it.
- Whether OpenShell's gateway logs the variables of an exec, which now hold the turn's token. The token dies with the turn.
- How OpenShell handles a request target such as `//host/path`, and whether it changes a refusal's headers.
- A real provider's `usage` frames, and the provider behaviour the attacker's review rests on for hidden thinking, large server-tool answers and beta features.

**Corrected after the build.** Two lines above are now known, and the rest stand. A tool turn refused partway was run on both sandboxes: `a turn that crosses the limit ends with LIMIT before its next model request` in `turn.test.ts` (checked here, in the whole server run), and "a person at their limit is stopped in a real sandbox, and claude does not ask again" on OpenShell 0.1.11's VM driver (from `budgets.md`, "Task 10 on the Mac", not run again here). On that driver OpenShell passed `/v1/files` and `//other.example/v1/messages` to the meter, and the meter answered `404` (from the same record). Whether OpenShell changes a refusal's headers was not read.

## Decided by the owner on 2026-12-05

Both are in `decisions/log.md`. Do not reopen them.

1. **A limit is dollars per calendar month.** A person has no limit until an administrator sets the default or that person's own. Spend is recorded from the start either way. A person sees their own spend and what is left. Administrators see everyone's.
2. **A meter of our own counts and refuses.** It refuses with `429`, `error.type: billing_error` and `x-should-retry: false`. Each turn carries a token in `ANTHROPIC_CUSTOM_HEADERS`. OpenShell swaps a placeholder for the meter's access key.

## Calls made in this plan

The owner did not decide these. Each is open to correction.

1. **The meter is a second listener in the server process, on its own port (8788 by default).** It needs the live turns, which are in the pool's memory, and the chart already runs one replica with `Recreate` (`deployment.yaml:8-11`). A sidecar would need a shared store for tokens and a second thing to deploy. The server already holds every person's unlocked keys, so holding one model key does not change what a compromise of it costs. Its own port keeps the application's routes out of a sandbox's reach.
2. **The meter reads the database before every model request and keeps no tally of money.** One read of the person's month and limit, and one write after the answer. The read waits for the same person's writes still in progress, which the meter holds as one promise per person. A model call takes seconds, so neither is felt. Nothing has to be invalidated when an administrator changes a limit.
3. **Money is whole micro-dollars everywhere but the screen.** Costs and limits are integers of millionths of a dollar. A rate is micro-dollars for a million tokens, so 0.125 dollars is 125,000. A cost is rounded up to the next micro-dollar. The page turns dollars into micro-dollars and back.
4. **A month is a calendar month by UTC.** The page shows the day it starts again in the reader's own time zone.
5. **Limits live in one table, set on the Usage page.** A row per person, and the row whose user id is empty is the default for everyone. No environment variable sets a limit, so a change is audited and needs no restart. The decision log's "an administrator" is read as the web role, the same one the usage page is for.
6. **Prices are a list that ships with the server, and an administrator's own rows win.** `SHIPPED_PRICES` in `@aios/core` holds the list prices checked on 2026-12-05, so a release can correct them with no migration. A served model matches a row when its name is the row's name, or the row's name followed by `-` or `@` and eight digits. Names are compared as strings: no regular expression is built from a name an administrator typed. Anything else is charged at the row with the empty name, "any other model", which ships at the dearest shipped rate of each kind. So a new model, a Bedrock id and a misspelt row are all charged at the default until an administrator prices them, and the page names them. Claude Haiku 5.5 is priced by prompt length, and the meter can tell the tiers apart, because a response's input, cache-read and cache-write counts sum to the prompt length. So its shipped row carries a `long` part for prompts over 100,000 tokens. Charging every request at the dearer tier would have stopped a person at about a fifth of their real spend. An administrator's own row has one set of rates, so an own row for Haiku 5.5 loses the two tiers. **Corrected after the build.** It does not lose them: an own row for a shipped model keeps that model's shipped `long` tier (call 28). The shorter tier's cache rates are the standard multipliers of its input rate (1.25, 2 and 0.1), the same as every other row. Task 1 checks them against the pricing page.
7. **The meter prices from the response and does not parse a request's body.** The response says which model, speed and place served it. Fast mode costs twice the row, United States inference 1.1 times, and each web search 10,000 micro-dollars. These three are constants, not settings. The multipliers are applied as whole numbers, 2 and 11 over 10, because `Math.ceil(50 * 1.1)` is 56.
8. **At most two requests in flight for a turn.** A request takes its slot in the same tick it is checked, before the meter awaits anything, and gives it back when it settles or is refused later. A third gets a `429` with `rate_limit_error` and `retry-after: 1`, which `claude` waits out and sends again. A cap needs no knowledge of a request's size. A reservation would need the meter to parse each body.
9. **No stream is cut at the limit.** The answer that crosses the limit is finished and paid for, and the next request is refused. That is "within one model turn". Cutting mid-stream would need an estimate of a running stream's cost and would have `claude` send the request again.
10. **What a cut, abandoned or unreadable answer costs.** Every one of these rows is marked estimated.
    - A stream that ends after `message_start` and before `message_delta` is charged the input and cache counts it reported, at the model it named. Its output is the largest of the placeholder, one token for every three characters of text it carried, and the time floor.
    - A request the meter forwarded whose sender went away, or whose turn closed, before any usage could be read is charged one input token for every three bytes of its body and the time floor as output, at the "any other model" row. The deployment's own model is not used: a request may name a dearer one, and the meter does not read it.
    - A 2xx answer that ended by itself with no readable usage is charged one input token for every three bytes of the request and one output token for every three bytes of the answer, at the "any other model" row.
    - **Corrected after the build.** A whole JSON body counts as the model's answer only when its `usage.output_tokens` is a valid count. Any other 2xx JSON body is charged by the line above (call 29).
    - The time floor is 300 output tokens for each second from the forward to the cut. A stream that hides its thinking carries a summary or nothing while the provider bills the thinking as output, and the count comes only on the final frame (extended-thinking page). Text alone would let a sender who chooses when to drop pay almost nothing. 300 a second is a guess at a rate no shipped model passes. It is not measured. One answer against a real key shows the rate, and the constant is one line.
    - A turn with three estimated rows while it is still open has its token closed. Its next request is refused and the turn ends with `MODEL`. An honest `claude` cuts a stream only when the turn is ending or a stream has stalled, and re-sends a stalled one at most once.
11. **The meter forwards only listed request headers.** `content-type`, `accept`, `user-agent`, `anthropic-version`, `anthropic-beta`, and any header whose name begins `x-claude-code-`, `x-stainless-` or `x-app`. It sets `host`, `x-api-key` and `accept-encoding: identity` itself. This departs from Claude Code's gateway guide, which asks for `anthropic-*` headers to pass as an open list. "What is not closed" says what may break and what catches it.
12. **What each refusal answers.** A wrong path or method is `404`. A missing or wrong access key or token is `403` with `permission_error`. A body over 32 MiB is `413`. A budget that cannot be read is `503`. Each carries `x-should-retry: false` and a body in the provider's error shape. The limit is the owner's `429`. The in-flight cap is the one refusal `claude` is meant to retry. `403` and not `401`, because `403` is the status a prototype measured: `claude` stopped after one request. Claude Code's error page treats the two alike and retries either only with an `apiKeyHelper`, which a turn never has. No prototype sent a `401`. Task 5b pins the `403` with a test against the bundled `claude`, and calls 10 and 21 rest on the same test. No person reads this refusal: the turn ends with `MODEL`'s sentence. **Corrected after the build.** The `403` stands. `claude does not ask again after the meter's 403` passed: `claude` sent one request, and the count was still one 5 seconds later (from Task 5b's report; the test passed again in this record's whole server run). Task 5b's Step 6 was not needed.
13. **`budget.reached` is written at the crossing.** The usage row that takes a person from under their limit to it, or over, writes the audit row in the same transaction, under a lock on the person. So it is written once per crossing, whether or not another request follows. A limit lowered below what is already spent writes none: the row for the change records it.
14. **Four audit types:** `budget.limit` (a person's limit set, changed or removed, with `before` and `after`), `budget.default` (the same for the default), `budget.reached` (with `month`, `limit` and `spent`) and `budget.price` (a price set or removed). The audit page shows each row's label and whose it is. The amounts are in the audit API's answer only.
15. **`maxBudgetUsd` is not used.** It is the sandboxed process's own estimate from Claude Code's bundled price table. It could stop a run at a figure that disagrees with our record, and then a person told they reached their limit would see money left. The meter's refusal stops `claude` at the same request with no second price list.
16. **A turn whose model requests never reach the meter ends early.** A timer starts when `claude` reports it has started, its `init` message. If no request with the turn's token has arrived when it fires, the turn ends with `MODEL` and one log line, `assistant: no model request reached the meter`. The timer is 30 seconds, or half the turn's time limit if that is less, and never under 5 seconds. Without it a wrong meter address holds every answer for about three minutes and says nothing. The 5-second floor keeps the timer from beating a test's 1-second deadline on a slow machine.
17. **`ASSISTANT_MODEL_BASE_URL` now names the meter's upstream.** It keeps its rule, an `https` origin, and its default, Anthropic's API. So the notice a person agreed to still names the host their text ends at, and nobody is asked again. The sandbox's own base URL is the new `ASSISTANT_METER_URL`.
18. **Usage rows are kept.** They hold no text. A removed member's rows stay, and `app.purge_personal` is not changed.
19. **A new question at the limit is `429 ASSISTANT_LIMIT`,** checked in the route before `pool.start`. For an ordinary question this is the route's first database read: `told` is awaited only for a question with personal notes. `begin` stays synchronous.
20. **An ending the page does not know reads as `MODEL`'s sentence.** This fixes the empty alert for every later code too.
21. **A usage row that cannot be written ends the turn's token.** The next request is refused and the turn ends with `MODEL`. Spend that cannot be recorded stops at one answer. This rests on `claude` not asking again after a `403`, which Task 5b pins.
22. **The chart gains what the meter itself needs, and the guide says compose waits for plan 6.** The meter's port, a policy rule, the two keys' Secret and a TLS Secret, all behind `assistant.meter.enabled`, checked by rendering only. The chart's `env` learns the `ASSISTANT_*` names. Installing OpenShell and a first run on a cluster stay plan 6's.
23. **Every test that runs a turn goes through a meter.** One helper puts a meter between the local sandbox and the fake model, so plans 1 to 4's tests also show the meter breaks nothing. The three tests of `testing/model.test.ts` run `claude -p` with no turn and stay on the fake directly: they test the fake and the local sandbox.
24. **The two keys are read like the pepper.** They sit beside `AssistantConfig`, not in it, and only `loadConfig` reads them. `loadMigrationConfig` reads no `ASSISTANT_*` variable today and must not start, so the migration container never mounts the model's key. Task 9's check on the init container enforces it for the chart.
25. **Only listed `anthropic-beta` values are forwarded.** The list, `BETAS`, is what the pinned `claude` sends for each shipped model name, captured in Task 5a. A value not on it is dropped and the request still goes. The first drop in a turn logs `assistant: anthropic-beta values not forwarded: <n>`, a count and no value. A test fails when the pinned `claude` sends a value the list lacks, so an Agent SDK bump cannot strip a capability silently. This departs from the gateway guide ("What is not closed").
26. **Only listed response headers reach the sandbox.** `content-type`, `request-id`, `retry-after` and `x-should-retry`. The rest, `anthropic-organization-id` and the `anthropic-ratelimit-*` headers among them, tell a member the organization's id and how much of its allowance everyone together has left. The gateway guide asks for the `anthropic-ratelimit-unified-*` headers so that `claude` can show plan usage to a claude.ai login, which a turn does not have.
27. **The meter binds one address, `127.0.0.1` by default.** `ASSISTANT_METER_HOST` changes it. The main listener binds every address, and a key-holding port should not follow it onto a LAN over plain HTTP. The chart sets `0.0.0.0`, where its policy names the peers.

### Calls the build made

The build made these on 2026-12-05 and 2026-12-06. The owner has not decided them, and each is open to correction. Each is a `Ruling:` line of the build's ledger, or a ruling of the pre-flight scan beside it, unless the line names another source. The ledger is `.superpowers/sdd/2026-12-05-phase-5-budgets/progress.md` and the scan is `preflight.md` in the same folder. That folder is in the build's worktree and is not committed. "Read" means Task 11 read it in the code at `57f6c56`. "Checked here" means the named test passed in Task 11's whole-suite run. It is read as passed because the default reporter named no failure for it and it is not conditionally skipped: that reporter names only failures.

28. **An own price row keeps the shipped `long` tier.** This changes call 6. As planned, an administrator who pressed Save on Haiku 5.5's shown rates would have made an own row with one tier, and every prompt over 100,000 tokens would then be charged a fifth of its list price. The spec's goal, that spend stops at the limit, outranks call 6's accepted loss. The cost if this is wrong: an administrator cannot set a cheaper `long` rate for Haiku 5.5, so its long prompts are charged at the shipped rate. From Task 7's review. Each kind of the long tier is the larger of the own rate and the shipped long rate, so an own rate above the shipped long one never makes a long prompt cheaper than a short one (from the branch review). Checked here: `an own price for a model with a long tier keeps the shipped long tier` and `an own price above the shipped long rate charges a long prompt at the own rate` in `packages/core/src/budget/prices.test.ts`. **Changed on 2026-12-25.** The larger-of rule is gone. A long rate is the own rate in the shipped proportion of long to short, so a cheaper or dearer own price reaches long prompts too (`an own price moves the long rates in the shipped proportion, kind by kind`, which replaces the second test named here; `decisions/log.md`, 2026-12-25).
29. **A JSON answer with no output count is charged by size.** Task 3's text read any JSON body as started and final, so a 2xx body with no `usage` would have cost nothing. Call 10 outranks that sentence. The cost if this is wrong: an error-shaped 2xx answer is charged by its size. From Task 3's review. Checked here: `a JSON answer with no readable usage reads as not started` in `apps/server/src/assistant/meter-usage.test.ts`.
30. **The pre-flight scan's twelve rulings were adopted as written.** The scan read this plan against the code before Task 1 and found twelve conflicts, C1 to C12. Each ruling is in a "Corrected after the build" note in the task it touches.
31. **`removePrice` refuses anyone but an owner or an administrator with `ForbiddenError`.** The interface names only `NotFoundError`. The refusal matches `setLimit` and `setPrice` and the table's own policy. Task 1 also gained one test the plan does not list, for `removePrice`, `listPrices` and `listLimits`, because a new behaviour needs a test that fails without it. From Task 1's review. Read in `packages/core/src/budget/budget.ts` and `budget.test.ts`.
32. **`monthRange` is right for the years 0 to 99.** `Date.UTC` reads those years as 1900 to 1999, so the month `0050-01` gave January 1950, and the usage route takes any `YYYY-MM`. The function now sets the year with `setUTCFullYear`. Brought into Task 7 from Task 1's deferred list. Checked here: `a month before the year 100 starts in that year, not in the 1900s` in `budget.test.ts`.
33. **`GET /api/admin/usage` sends the default limit once.** `listLimits` includes the default's row. The route sends that row as `defaultLimit` and leaves it out of `limits`. From the scan, pair 6. Read in `apps/server/src/http/routes/usage.ts`.
34. **The Usage page's total is the sum in micro-dollars, rounded up once.** It is not the sum of the rows' rounded amounts: three rows of 2 micro-dollars show `$0.01` each and a total of `$0.01`. From the scan, C11. Read in `apps/web/src/pages/Usage.tsx`.
35. **The chat page keeps one copy of what `GET /api/assistant` says.** `Chat.tsx` held a second copy, `fresh`, that would have hidden every reload after a person agreed to the notice. It is gone. From the scan, C10. Checked here: `after agreeing to the notice, the line is still read again when an answer ends` in `apps/web/src/assistant/Chat.test.tsx`.
36. **A refusal for the limit that arrives before the page has read the assistant shows a sentence with no day.** "You have reached your spending limit for this month." It is the first sentence of the approved one, and the owner has not read it standing alone. Before the fix that case showed "That did not work. Try again." From Task 6's review. Checked here: `a refusal for the limit before the assistant was read says so without a day` in `Chat.test.tsx`.
37. **An amount is typed as plain digits.** The page refuses `1e3`, `0x10`, `.5` and `5.` as a bad amount. A person types `0.5`. From Task 7's review, with two more fixes in the same round: tests for page behaviours that had none, and a month chosen while an earlier month's answer is still arriving. Read in `Usage.tsx`.
38. **Words the build added that are not in "Sentences for the owner".** "unknown user" for a person the directory does not know, as the audit page says. A label for each price field that a screen reader speaks, such as "Input, Any other model". The day the prices were checked and the month names are written by the browser's locale, such as "5 December 2026". A model with no price of its own gets a row in the price table, filled with the rates for any other model, so an administrator can price it. From Task 7's report. The owner has not read these.
39. **Four departures in the browser tests.** The scripted `list_notes` call takes `{ scope: "org" }`, because the tool refuses `{}` before its handler runs. The refusal after asking again is found by its text, because the page then holds two alerts, one for each event. `personalUser` has a name of its own for each test, so a Usage row can be found by name. The Usage page's empty header cell became an empty `td`, which axe asked for. From Task 8's report, each accepted by its review. Read in `apps/web/e2e/assistant.spec.ts` and `fixtures.ts`.
40. **Six fixes from the review of pull request 50.** A key that holds a control character, or white space at either end, is refused when the configuration loads, because Node throws on such a header value (read in `packages/core/src/config/assistant.ts`). A request Node cannot send is answered `502`, frees its slot and records nothing, where before the slot leaked and every later request of the turn got `429`. The log line for a usage row that was not written names the user and the run. A test covers a turn closed while its request waits for the person's row. The meter forwards a request's `content-length`, where before the upload went chunked. A chunked upload was never tried against a real provider. One false comment in `openshell.sandbox.ts` was fixed. The review also asked to hold the merge until Task 5b. That was turned down: no limit could be set on `main` before Task 7's page existed, and the guide marks the assistant as not finished. From the ledger's `LAND` lines. Checked here for two: `a request Node cannot send is answered 502, frees its slot and records nothing` and `a turn closed while a request waits for the person's row is not forwarded` in `meter.test.ts`.
41. **The lead session, not a task's agent, edits `.claude/rules/server.md` and pushes.** The lead added each row after the task's review (C3). At Task 5a's Step 11 the lead pushed and opened pull request 50, because CI runs on a pull request and not on a push to a branch (C6).
42. **The real-sandbox probe sends the placeholder key.** Job `assistant-sandbox` failed once on `1c0d51f`: the `curl` in "the sandbox reaches the model's host and no other" sent no `x-api-key`, and the meter refused it at check 2. It now sends `$ANTHROPIC_API_KEY`, as `claude` does. From `budgets.md`, "The real-sandbox script after Task 5a".
43. **Task 10's Step 2 ran during the build, and its CI run waits for the last push.** The build machine is the owner's Apple Silicon Mac, so the step did not wait for him. The cost: the Docker driver's result arrives after the pull request opens.
44. **The real-sandbox checks cannot pass when their tool does not run.** The search for the model's key must first find the placeholder's prefix with the same `grep`. It also reads `/proc/[0-9]*/environ`. The `curl` to the model's own port must exit 7 or 28, and the `ps` must exit 0. From Task 10's review. From `budgets.md`, "Task 10 on the Mac", not run again here.
45. **The owner replaced the build's last step on 2026-12-06.** After Task 11 the lead runs a code review over the whole branch, applies the fixes that hold, then commits, pushes and opens the pull request. From the ledger, 10:26. The minors each task's review deferred are listed in the spec, "Open and unverified", "From phase 5's budgets build", for that review to sort.

## The desktop app

- **Connect mode** shows the server's own pages, so the chat's new sentences and the Usage page arrive with no change to the app (plan 3's design, read in `2026-12-04-phase-5-chat.md`, beside this file).
- **Standalone mode has no assistant yet,** so no meter is made and no second port opens. `the switch is off on first run and no TCP socket is listed` (`apps/desktop/e2e/standalone.spec.ts:197`) is the guard. Migration `0013_budgets` runs on PGlite there as every migration does, and its tables stay empty.
- **What this leaves plan 6.** The meter listens on TCP, which standalone must not open by default. A person alone on a Mac with their own key has no administrator, so the limit and the page need an answer there. The meter still earns its place as what keeps the key out of the sandbox.

## Global Constraints

- The database is reached only through `withUser` or `withSystem`. `kysely` is imported only in `packages/core/src/db` and `packages/core/src/testing`. A test that needs raw SQL takes `sql` and `withOwnerTx` from `@aios/core/testing`.
- Every suite that touches the database runs on PostgreSQL and PGlite through `forEachEngine` or `forEachServerEngine`. **Corrected after the build.** One test runs on PGlite only, Task 5a's beta test, because it asserts nothing about a table (C7).
- No prompt text, model output, note text, request or response body, header value, turn token, access key or model key is written to the server log or the audit log. A user id, a run id, a model's name, token counts, micro-dollars, an error's class name and a count may be.
- A turn's process is given four variables and no key: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `ANTHROPIC_BASE_URL` and `ANTHROPIC_CUSTOM_HEADERS`.
- The header a turn's token travels in is `x-aios-turn`. The refusal at the limit is status `429`, `error.type` `billing_error`, header `x-should-retry: false`.
- Money in code and in the database is integer micro-dollars. A limit is 0 to 1,000,000,000,000. A cost is computed in whole numbers, never by a floating-point multiplier.
- Dependencies are pinned to exact versions. This plan adds none.
- Copy follows AGENTS.md "Voice": short sentences, no em dashes. New sentences live in `apps/web/src/copy.ts` and are the ones in "Sentences for the owner", as the owner leaves them. The four audit labels go in the `LABELS` record of `apps/web/src/pages/Audit.tsx`.
- A test file that starts a `claude` process sets one `testTimeout` of 120,000 ms for the file. Of the new files, `usage.test.ts` (Task 7) runs turns and sets it. `meter.test.ts` starts no `claude`. Every existing file this plan adds a turn to already sets it (`turn.test.ts:40`, `pool.test.ts:39`, `routes/assistant.test.ts:37`).
- One agent runs tests at a time, because the suites share one test database.
- Server tests read core's built output. Run `pnpm --filter @aios/core build` after a change to core. PostgreSQL tests need `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres`.
- Every task ends with `RTK_DISABLED=1 pnpm typecheck` and `RTK_DISABLED=1 pnpm lint` passing. A task that adds or changes a test file under `apps/server/src/assistant/` also runs `pnpm --filter @aios/core test src/repo-rules.test.ts`.
- A change to `.claude/rules/server.md` that a task names is made by the lead session after it reviews that task, not by the task's agent. **Corrected after the build.** This constraint outranked the three Files lists and steps that told a task's agent to edit the file (C3, call 41). Typecheck covers `openshell.sandbox.ts`.
- A new behaviour gets a test that fails when the behaviour is removed. Remove it once and see the test fail. Where a test can only fail on PostgreSQL, because PGlite has one connection, the step says so.
- Tests below are given as a name and what it asserts. Write each as one `it` or `test` with that name.

## Review Focus

Inputs the spec implies and a person will meet. Each has its test in the task named.

1. **A limit set or lowered while a person's answer is being written.** The turn's next model request is refused and the answer ends with `LIMIT` (Tasks 4 and 5b).
2. **The last day of the month.** Spend at 23:59:59 UTC counts in the old month, and a person refused then can ask a second later (Tasks 1 and 6).
3. **An answer the person stops while the model is still writing.** It is charged, as an estimate, and the request at the model is closed (Tasks 4, 5b and 10).
4. **A model with no price of its own.** A new model name, a dated snapshot and a cloud provider's id each get a price, never zero, and the page names the ones charged at the default (Tasks 1 and 7).
5. **A person who has left.** Their usage is still on the month's page under their name (Task 7).
6. **A page that was open when the server was updated.** An ending code it does not know reads as a sentence, not an empty alert (Task 6).
7. **A wrong meter address in a deployment.** The answer ends within 30 seconds, the person reads the ordinary sentence, and the log says why without the address (Task 5b). A wrong meter key ends the answer at its first request with the same sentence and no log line of its own, which "What is not closed" names.

## Sentences for the owner

These are the sentences to build. `{…}` is filled in by the page. An amount is written like `$4.20`. What is used is rounded up to the cent and what is left is rounded down.

| Where | Sentence |
|---|---|
| An answer stopped at the limit | You have reached your spending limit for this month, so the assistant stopped this answer. |
| Asking at the limit, and under the box at the limit | You have reached your spending limit for this month. You can ask again on {day}, or ask an administrator to raise your limit. |
| Under the box, with a limit | You have used {used} of your {limit} for this month. {left} is left. It starts again on {day}. |
| Under the box, with no limit | You have used {used} this month. |
| An ending the page does not know | The assistant could not finish this answer. Try again. (as `MODEL` reads today) |
| Navigation, page heading | Usage |
| Under the heading | What the assistant has cost for each person this month, at the prices below. A person whose use reaches their limit gets no more answers until the next month. A month starts on the 1st, by UTC. |
| Month picker | Month |
| Columns | Person · Used · Limit · Answers |
| A limit, in the table | No limit · {amount}, the default · {amount}, their own |
| A person who has left | {name}, no longer a member |
| Total | Total for {month}: {amount} |
| Estimated use | 1 answer was cut off before the model reported its use, so its cost is an estimate. · {n} answers were cut off before the model reported their use, so their cost is an estimate. |
| Default limit form | Default limit for everyone, in dollars a month · Save · Remove the default |
| A person's limit form | Limit for {name}, in dollars a month · Save · Use the default |
| After a change | Everyone's default limit is now {amount}. · There is no default limit now. · {name}'s limit is now {amount}. · {name} now has the default limit. |
| A bad amount | A limit is a number of dollars from 0 to 1,000,000. |
| Prices heading | Prices |
| Under it | In dollars for each million tokens. A change applies to answers from now on, not to what is already recorded. |
| Price columns | Model · Input · Output · Cache read · Cache write, 5 minutes · Cache write, 1 hour |
| Where a price is from | It came with the server, checked on {date}. · Set here. |
| The default row | Any other model |
| A model with no price | {model} has no price of its own, so its use is charged at the price for any other model. |
| Price buttons | Save · Use the price that came with the server |
| A bad price | A price is a number of dollars from 0 to 1,000,000. |
| Audit labels | Spending limit set · Default spending limit set · Spending limit reached · Model price set |

One line is read by `claude` and by no person: the meter's refusal says "This person has reached their spending limit for this month."

---

### Task 1: The store: usage, limits and prices

**Files:**
- Create: `packages/core/src/db/migrations/0013_budgets.ts`, `packages/core/src/budget/prices.ts`, `packages/core/src/budget/prices.test.ts`, `packages/core/src/budget/budget.ts`, `packages/core/src/budget/budget.test.ts`
- Modify: `packages/core/src/db/migrate.ts`, `packages/core/src/db/schema.ts`, `packages/core/src/index.ts`, `packages/core/src/db/catalog.test.ts:31-47`, `apps/server/src/auth/auth.test.ts:468-484` (the grants allowlist), `packages/core/src/policy/policy.ts`, `packages/core/src/audit/audit.ts` (`AUDIT_TYPES` gains the four types of call 14), `apps/web/src/pages/Audit.tsx` (four labels in `LABELS`, after `"assistant.network"`; `FIELDS` unchanged), `apps/web/src/pages/audit-line.test.ts`

**Interfaces:**
- Produces, exported from `@aios/core`:

```ts
// policy.ts
export function decideBudget(actor: Actor): boolean; // owner or administrator

// budget/prices.ts
/** Micro-dollars for a million tokens of each kind. */
export type Rates = { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number };
/** `model` "" is every model with no row of its own. `long` only on shipped rows: past `above` prompt tokens (input, cache read and both cache writes) the request is charged at `long.rates`. */
export type Price = Rates & { model: string; long?: { above: number; rates: Rates } };
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number };
/** What one response says it served. `model` null when no response named one. */
export type Served = { model: string | null; tokens: Tokens; fast: boolean; usInference: boolean; webSearches: number };
export const SHIPPED_PRICES: readonly Price[];
export const PRICES_CHECKED = "2026-12-05";
export const WEB_SEARCH_MICROS = 10_000;
/** The row for a served name, an own row before a shipped one, else the "" row. Pure. */
export function priceFor(model: string | null, own: readonly Price[]): Price;
/** Whole micro-dollars, rounded up. Pure. */
export function costOf(served: Served, price: Price): number;

// budget/budget.ts
export const DEFAULT_LIMIT = ""; // the user id of the default's row
export const MAX_MICROS = 1_000_000_000_000;
export class BudgetInputError extends Error { constructor(readonly field: "limit" | "model" | keyof Rates) }
/** "2026-12" and its first and next first instants, by UTC. Pure. */
export function monthOf(ms: number): { month: string; start: Date; end: Date };
export function monthRange(month: string): { start: Date; end: Date } | undefined; // undefined unless YYYY-MM
/** `limit` is the person's own, else the default, else null. `own` says which. */
export type Standing = { month: string; spent: number; limit: number | null; own: boolean; resetsAt: Date };
export function standing(trx: Tx, userId: string, now: number): Promise<Standing>;
/** Writes one row priced now. When it takes the person from under their limit to it, appends `budget.reached`, whose log line goes to `onLine`. Resolves with the standing after. */
export function recordUsage(trx: Tx, row: { userId: string; runId: string; served: Served; estimated: boolean }, now: number, onLine?: (line: string) => void): Promise<Standing>;
/** `userId` DEFAULT_LIMIT sets the default. null removes the row. Resolves with what was there. ForbiddenError, BudgetInputError. */
export function setLimit(trx: Tx, actor: Actor, userId: string, limit: number | null): Promise<{ before: number | null }>;
export function listLimits(trx: Tx): Promise<{ userId: string; limit: number }[]>; // the default's row included
/** Every shipped model and every own row, an own row winning, by name, "" last. */
export function listPrices(trx: Tx): Promise<(Price & { shipped: boolean })[]>;
export function setPrice(trx: Tx, actor: Actor, price: Rates & { model: string }): Promise<void>; // ForbiddenError, BudgetInputError
export function removePrice(trx: Tx, actor: Actor, model: string): Promise<void>; // NotFoundError with no own row
/** The rows the caller may read, summed by person, and the served names charged at the "" row. */
export function usageByMonth(trx: Tx, month: { start: Date; end: Date }): Promise<{ people: { userId: string; spent: number; answers: number; estimated: number; tokens: Tokens }[]; unpriced: string[] }>;
```

- **The shipped prices,** in dollars for a million tokens, to be written as micro-dollars. Source: `https://platform.claude.com/docs/en/about-claude/pricing`, read in the docs cache fetched 2026-12-03 and matched row for row against the live page by the fact-check on 2026-12-05. Ids from the `claude-api` skill's model table. Task 11 copies this table into the research record, which has none.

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
| `claude-haiku-5-5`, prompts up to 100,000 tokens (call 6) | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| `claude-haiku-5-5`, `long` above 100,000 prompt tokens | 0.50 | 0.625 | 1 | 0.05 | 2.50 |
| `claude-haiku-4-5` | 1 | 1.25 | 2 | 0.10 | 5 |
| `""` (any other model) | 10 | 12.50 | 20 | 1 | 50 |

- `priceFor` matches a row when the served name equals the row's `model`, or begins with it and the rest is `-` or `@` followed by exactly eight digits. It compares strings and builds no regular expression from a row's name. Own rows are tried first, then shipped ones, then the own `""` row, then the shipped `""` row. A null name goes straight to the `""` rows.
- `costOf` first picks the rates: `price.long.rates` when the price has `long` and the served input, cache-read and both cache-write counts sum to more than `price.long.above`, else the price's own. Then it works in whole numbers, in `BigInt`, because tokens times a rate an administrator set can pass 2^53. It sums each kind's tokens times its rate, multiplies by 2 when `fast` and by 11 when `usInference`, and divides once, by 1,000,000 or by 10,000,000 when `usInference`, rounding up. Then it adds `WEB_SEARCH_MICROS` for each web search. It returns a number.
- `standing` sums `cost_micros` where `user_id` is the person and `at` is in the month of `now`. Read the sum as text and turn it into a number, as `audit.ts:253-256` does for `seq`.
- `recordUsage` takes `pg_advisory_xact_lock(BUDGET_LOCK, hashtext(<user id>))` first, with `BUDGET_LOCK = 7_301_018`, which no other lock uses ("Checked for this plan"). It then reads the own price rows and the standing, inserts the row with `at` set from `now`, and appends the audit row last, as `appendAudit` asks. The audit row's actor and subject are the person, and its data is `{ month, limit, spent }` with `spent` the figure after the row.
- `setLimit` and `setPrice` refuse a value that is not a whole number from 0 to `MAX_MICROS`, and `setPrice` a model name over 200 characters or with a control character. Both write with one insert-or-update. `setLimit` with null and `removePrice` delete.
- **Corrected after the build.** Five things differ from the text above and from Step 1. `budget.test.ts` seeds its five members in the file, as `packages/core/src/skills/skills.test.ts` seeds its owner, because core has no kit and cannot import the server's (C1). `priceFor` gives an own row the shipped `long` tier of the model with the same name (call 28). `removePrice` also throws `ForbiddenError`, and one more test covers `removePrice`, `listPrices` and `listLimits` (call 31). `monthRange` sets the year with `setUTCFullYear` (call 32). `costOf` and `recordUsage` take whole tokens only, so every estimate is rounded up before it is recorded (from Task 1's report). Five minors from Task 1's review are open and are in the spec.

- [ ] **Step 1: Write the failing tests.** In `prices.test.ts`, with no database:
  - "a served name matches its row exactly or with a date after it, and nothing looser": `claude-sonnet-5-5`, `claude-sonnet-5-5-20261001` and `claude-sonnet-5-5@20261001` get Sonnet 5.5's row. `claude-haiku-4-5-20251001` gets Haiku 4.5's row. `claude-sonnet-5-6`, `claude-sonnet-5-5-fast`, `claude-sonnet-5-5-2026100`, `anthropic.claude-sonnet-5-5`, `fake` and null get the `""` row.
  - "an administrator's row wins over the shipped one, and their default over the shipped default".
  - "a row's name is compared as text": with own rows named `.*` and `claude(`, `claude-sonnet-5-5` still gets the shipped row, nothing throws, and a model served as `.*` gets the `.*` row.
  - "the shipped default is at least every shipped row, kind by kind".
  - "the cost is the tokens at their rates, rounded up to a whole micro-dollar": 1,000 input, 200 output, 4,000 cache read and 500 five-minute cache-write tokens at `claude-sonnet-4-6`'s row cost 9,075. One input token at `claude-haiku-5-5`'s row costs 1.
  - "Haiku 5.5 is charged by the prompt's length": 100,000 input tokens at `claude-haiku-5-5`'s row cost 10,000, and 100,001 cost 50,001. 90,000 input and 10,001 cache-read tokens are charged at the `long` rates. Remove the `long` branch once: the 100,001 case fails.
  - "fast doubles the cost, United States inference adds a tenth, and each web search adds 10,000": the 9,075 above is 18,150 fast, 9,983 with United States inference, 19,965 with both, and 29,075 with two searches.
  - "a multiplier never adds a micro-dollar of its own": 500 input tokens at `claude-haiku-5-5`'s row cost 50, and 55 with United States inference, not 56.
  - "a cost past 2^53 in its working is still exact": 2,000,000 output tokens at a rate of `MAX_MICROS` cost 2,000,000,000,000.

  In `budget.test.ts`, on both engines, with the kit's five members:
  - "a row is recorded for the person and the run at today's price, and a later price does not change it".
  - "a person reads their own rows, an administrator everyone's, and a member nobody else's": through `usageByMonth` and `standing`.
  - "the database refuses a usage row for someone else, and any change to a row": as bob, an insert with alice's id fails. As the owner, an update and a delete of a row fail. Written with the transaction's own query builder, so the file imports no `kysely`.
  - "with no limit anywhere the standing has none, the default applies to everyone, a person's own limit wins, and removing it brings the default back".
  - "only an owner or an administrator sets a limit or a price, in code and in the database": an editor's `setLimit` and `setPrice` reject with `ForbiddenError`, and the same writes made around the code fail or change no row.
  - "spend counts within the UTC month": rows at `2026-12-31T23:59:59Z` and `2027-01-01T00:00:00Z`. The standing at the first instant holds the first row only and `resetsAt` of `2027-01-01T00:00:00Z`. At the second it holds the second only.
  - "reaching the limit writes one budget.reached row, at the crossing and not again": limit 10,000, rows of 6,000, 6,000 and 1. One audit row after the second, with `spent` 12,000, and none after the third.
  - "a row recorded while another for the same person is not yet committed waits for it, and one budget.reached row is written": limit 10,000. The test opens a transaction with `withUser`, records 6,000 in it, and holds it open. A second `recordUsage` of 6,000, started then, has not resolved 200 ms later. The test lets the first go. Exactly one audit row, with `spent` 12,000. Without the lock, PostgreSQL finishes the second at once and writes no audit row. PGlite has one connection, so it passes there either way.
  - "a limit lowered below what is spent writes no budget.reached row".
  - "usage by month sums each person's rows, counts their answers by run, counts the estimated rows, and names the models with no price of their own".
  - "each bad input is refused by its field": a limit of -1, 1.5 and 1,000,000,000,001, a rate of -1, a model name with `\n` and one of 201 characters.
  - "a database at 0012 that holds a note takes 0013": built as "a database at 0011 that holds a note takes 0012" builds its older database (`packages/core/src/skills/skills.test.ts:605`), with `until: "0012_skills"`. The note still reads, `standing` gives no limit and no spend, and `public.aios_migrations` holds `latestMigration`.

  In `audit-line.test.ts`: "a budget row shows its label and whose it is, and no amount".
- [ ] **Step 2: Run them.** `pnpm --filter @aios/core test` and `pnpm --filter @aios/web test src/pages/audit-line.test.ts`. Expected: FAIL, nothing exists.
- [ ] **Step 3: Write the migration.** Register it in `migrate.ts`, add the three tables to `schema.ts` and to both allowlists: `assistant_usage` with `SELECT` and `INSERT`, `assistant_limits` and `model_prices` each with `SELECT`, `INSERT`, `UPDATE` and `DELETE`.

```sql
create table app.assistant_usage (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  run_id uuid not null,
  at timestamptz not null,
  model text check (length(model) <= 200),
  input_tokens bigint not null check (input_tokens >= 0),
  output_tokens bigint not null check (output_tokens >= 0),
  cache_read_tokens bigint not null check (cache_read_tokens >= 0),
  cache_write_5m_tokens bigint not null check (cache_write_5m_tokens >= 0),
  cache_write_1h_tokens bigint not null check (cache_write_1h_tokens >= 0),
  cost_micros bigint not null check (cost_micros >= 0),
  estimated boolean not null
);
create index assistant_usage_user_at on app.assistant_usage (user_id, at);
create table app.assistant_limits (
  user_id text primary key, -- '' is the default for everyone
  limit_micros bigint not null check (limit_micros between 0 and 1000000000000),
  set_by text not null,
  set_at timestamptz not null default now()
);
create table app.model_prices (
  model text primary key check (length(model) <= 200 and model !~ '[[:cntrl:]]'), -- '' is any other model
  input_micros bigint not null check (input_micros between 0 and 1000000000000),
  output_micros bigint not null check (output_micros between 0 and 1000000000000),
  cache_read_micros bigint not null check (cache_read_micros between 0 and 1000000000000),
  cache_write_5m_micros bigint not null check (cache_write_5m_micros between 0 and 1000000000000),
  cache_write_1h_micros bigint not null check (cache_write_1h_micros between 0 and 1000000000000),
  set_by text not null,
  set_at timestamptz not null default now()
);
```

  Row-level security enabled and forced on all three, written as `0011_assistant_notice.ts:13-25` writes its policies. The usage insert policy names no membership, so a row for a person removed mid-run is still recorded.

```sql
create policy assistant_usage_read on app.assistant_usage for select
  using (user_id = (select app.current_user_id())
    or (select app.org_roles()) && array['owner', 'admin']);
create policy assistant_usage_insert on app.assistant_usage for insert
  with check (user_id = (select app.current_user_id()));
grant select, insert on app.assistant_usage to aios_app;

create policy assistant_limits_read on app.assistant_limits for select
  using ((select app.current_user_id()) is not null and user_id in ((select app.current_user_id()), '')
    or (select app.org_roles()) && array['owner', 'admin']);
create policy assistant_limits_insert on app.assistant_limits for insert
  with check (set_by = (select app.current_user_id())
    and (select app.org_roles()) && array['owner', 'admin']);
create policy assistant_limits_update on app.assistant_limits for update
  using ((select app.org_roles()) && array['owner', 'admin'])
  with check (set_by = (select app.current_user_id())
    and (select app.org_roles()) && array['owner', 'admin']);
create policy assistant_limits_delete on app.assistant_limits for delete
  using ((select app.org_roles()) && array['owner', 'admin']);
grant select, insert, update, delete on app.assistant_limits to aios_app;
```

  `app.model_prices` takes the same four policies as `assistant_limits`, with its read policy `using ((select app.current_user_id()) is not null)`: a price is no secret to a person, and a late row for a removed person must still find it.
- [ ] **Step 4: Write `decideBudget`, `prices.ts`, `budget.ts`, the four audit types and their labels.**
- [ ] **Step 5: Run** both suites on both engines. Expected: PASS, the catalog suite included. "a database at 0012 that holds a note takes 0013" is the run against a database that already holds data, which `.claude/rules/server.md` asks for.
- [ ] **Step 6: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/migrate-all.test.ts src/http/app.test.ts src/auth/auth.test.ts` on both engines. Expected: PASS, with `/readyz` answering on `0013_budgets`.
- [ ] **Step 7: Remove each behaviour once.** Drop the lock from `recordUsage`: "a row recorded while another for the same person is not yet committed waits for it" fails on PostgreSQL. Have `priceFor`'s fallback return a row of zero rates: "a served name matches its row" fails, because the row it expects for `fake` is the shipped default with its rates. Multiply by `1.1` in `costOf`: "a multiplier never adds a micro-dollar of its own" fails. Drop `decideBudget` from `setLimit`: the code half of "only an owner or an administrator" fails and the database half still passes. Use the row's own `now()` for `at`: "spend counts within the UTC month" fails. Put each back.
- [ ] **Step 8: Commit.**

### Task 2: The settings, and a fake model that reports usage

**Files:**
- Modify: `packages/core/src/config/assistant.ts`, `packages/core/src/config/assistant.test.ts`, `packages/core/src/config/config.ts`, `packages/core/src/config/config.test.ts`, `apps/server/src/testing/model.ts`, `apps/server/src/testing/model.test.ts`, `apps/server/src/testing/assistant.ts` (the new constant only), `apps/server/src/testing/e2e-assistant.ts`, `apps/web/e2e/global-setup.ts`, `apps/desktop/e2e/server.ts`
- Modify, to keep typecheck passing: every hand-built `AssistantConfig`, which gains `meterUrl`, `meterHost` and `meterPort`. `grep -rn "approvalSeconds:" apps packages` finds them. The whole objects are at `turn.test.ts:95`, `assistant/skills.test.ts:45`, `leak.test.ts:59`, `openshell.test.ts:33`, `chats.test.ts:49`, `pool.test.ts:50`, `routes/assistant.test.ts:48`, `routes/skills.test.ts:35`, `openshell.sandbox.ts:207`, `packages/core/src/config/assistant.test.ts:35` and `packages/core/src/notice/notice.test.ts:109`.

**Interfaces:**
- Produces:

```ts
// AssistantConfig gains
/** The meter's address as a sandbox reaches it. Every turn's ANTHROPIC_BASE_URL. */
meterUrl: string;
/** The address the meter binds. */
meterHost: string;
/** The port the meter listens on. */
meterPort: number;
/** Paths to the PEM files the meter serves TLS with. Absent means plain HTTP. */
meterTls?: { cert: string; key: string };
// modelBaseUrl stays, and now names the meter's upstream. Absent means https://api.anthropic.com.

// Config gains, beside `assistant`
/** Set exactly when `assistant` is. `model` is the organization's credential. `meter` is what OpenShell puts in x-api-key. */
assistantKeys?: { model: string; meter: string };
// MigrationConfig omits it, as it omits the pepper.

// testing/assistant.ts
/** 32 characters or more. From Task 5a, what the local sandbox gives claude as ANTHROPIC_API_KEY. */
export const TEST_METER_KEY: string;

// testing/model.ts
export type FakeUsage = { input: number; output: number; cacheRead?: number; cacheWrite?: number };
// the `tool` and `text` variants of FakeTurn gain `usage?: FakeUsage`; `text` also gains `gapMs?: number`; `hang` gains `usage?: FakeUsage`
// FakeModel gains
/** Answers begun and not ended whose connection is still open. */
open(): number;
```

| Variable | Rule |
|---|---|
| `ASSISTANT_METER_URL` | Required with the assistant on. An origin with no path. `https`, or `http` when the host is `localhost`, `127.0.0.1` or `[::1]`. `http://host.openshell.internal` is taken only when the host of `ASSISTANT_OPENSHELL_URL` is one of those three, so the gateway and its sandboxes are on this machine |
| `ASSISTANT_METER_HOST` | The address the meter binds. Default `127.0.0.1` |
| `ASSISTANT_METER_PORT` | 1 to 65,535, default 8788 |
| `ASSISTANT_METER_TLS_CERT`, `ASSISTANT_METER_TLS_KEY` | Paths. Both or neither |
| `ASSISTANT_METER_KEY` or `ASSISTANT_METER_KEY_FILE` | Required with the assistant on. At least 32 characters. Read by `loadConfig` only |
| `ASSISTANT_MODEL_KEY` or `ASSISTANT_MODEL_KEY_FILE` | Required with the assistant on. Read by `loadConfig` only |

- The fake's `message_start` reports `input_tokens`, `cache_creation_input_tokens` and `cache_read_input_tokens` from `usage`, with `output_tokens: 1`, and its `message_delta` reports `output_tokens`. With no `usage` a main call reports 1 and 1 as today. A side call reports 0 and 0, so a test's sums are the scripted ones. `gapMs` waits after `message_start` and before the rest. The existing `delayMs` waits before anything is sent and is unchanged.
- **The two e2e servers.** From this task `loadConfig` needs the meter's address and both keys whenever the assistant is on, and both e2e servers turn it on. So this task gives them what they need, and Task 8 does not. `e2e-assistant.ts` sets `process.env.ASSISTANT_METER_KEY` to `TEST_METER_KEY` and `process.env.ASSISTANT_MODEL_KEY` to `e2e-model-key` before it calls `run`, when they are not set. That keeps the key in one place: the web and desktop packages cannot import a value from `@aios/server/testing` without loading `kit.js`. `global-setup.ts` gains `PORTS.assistantMeter: 8795`, which is free (`global-setup.ts:17-25`), and `ASSISTANT_ENV` gains `ASSISTANT_METER_URL: http://127.0.0.1:8795` and `ASSISTANT_METER_PORT: 8795`. `apps/desktop/e2e/server.ts` gains the same two with a free port for each run, taken as it takes the model's port. Until Task 5a nothing listens there and nothing asks.

- [ ] **Step 1: Write the failing tests.** In `assistant.test.ts`:
  - "the meter's address is an origin, https anywhere and http only on this machine": `http://127.0.0.1:8788` parses. `http://host.openshell.internal:8788` parses with `ASSISTANT_OPENSHELL_URL` of `https://127.0.0.1:8080` and throws with `https://gateway.example.com`. `http://meter.example.com` and `https://meter.example.com/v1` throw. Each failure names `ASSISTANT_METER_URL` and holds no value.
  - "with the assistant on, the meter's address is required".
  - "the meter binds 127.0.0.1 unless told otherwise".
  - "the meter's certificate and key come together or not at all".
  - "the model base URL is still an https origin": the existing three cases, unchanged.

  In `config.test.ts`:
  - "with the assistant on, both keys are required, and a meter key under 32 characters is refused": each failure names its variable and holds no value.
  - "a key is read from its file".
  - "with the assistant off, no key is read".
  - "a migration reads neither key nor its file": with the assistant on and `ASSISTANT_MODEL_KEY_FILE` naming a file that does not exist, `loadMigrationConfig` succeeds and its result has no `assistantKeys`. This one passes before any change, because `loadMigrationConfig` reads no `ASSISTANT_*` variable today (`config.ts:214-218`). It is a guard, and Step 6 shows it can fail.

  In `model.test.ts`:
  - "a scripted turn reports the usage it was given, a turn with none reports 1 and 1, and a side call reports none": read the frames with `fetch`.
  - "a gap holds the rest of the answer back": the first frame arrives at once and `message_stop` after `gapMs`.
  - "open counts a hung answer until its connection closes".
- [ ] **Step 2: Run** `pnpm --filter @aios/core test src/config` and `RTK_DISABLED=1 pnpm --filter @aios/server test src/testing/model.test.ts`. Expected: FAIL, but for the guard named above.
- [ ] **Step 3: Write the settings and the fake's changes.** `parseAssistantKeys(env)` lives in `assistant.ts` and is called by `loadConfig`, never by `loadMigrationConfig`.
- [ ] **Step 4: Give every hand-built `AssistantConfig` a `meterUrl` of `http://127.0.0.1:1`, a `meterHost` of `127.0.0.1` and a `meterPort` of 0.** Task 5a gives the ones that run a turn a real address. Change the two e2e servers and `e2e-assistant.ts` as above.
  - **Corrected after the build.** One of the eleven objects is not hand-built. The one in `packages/core/src/config/assistant.test.ts` is the expected result of `parseAssistant`, so it holds what the parser returns: the fixture's `ASSISTANT_METER_URL`, `meterHost` `127.0.0.1` and `meterPort` 8788 (C2; read there). `testing/assistant.ts` also gained `TEST_MODEL_KEY` in Task 5a (C9). The fake's `tool` answer takes `gapMs` too, a type-only change made in Task 5b (read in `apps/server/src/testing/model.ts`).
- [ ] **Step 5: Run** both again, then `RTK_DISABLED=1 pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Show the guard can fail.** Call `parseAssistantKeys` from `loadMigrationConfig` once: "a migration reads neither key nor its file" fails. Put it back.
- [ ] **Step 7: Build, then start the browser tests' assistant server once:** `pnpm -w turbo run build --filter=@aios/web --filter=@aios/server`, then from `apps/web` `pnpm exec playwright test --project=assistant`. Expected: PASS as before this task. It shows the server still starts with the assistant on. The desktop tests' copy is run in Task 8.
- [ ] **Step 8: Commit.**

### Task 3: Reading usage out of a response

**Files:**
- Create: `apps/server/src/assistant/meter-usage.ts`, `apps/server/src/assistant/meter-usage.test.ts`

**Interfaces:**
- Consumes: `Served` and `Tokens` from Task 1.
- Produces:

```ts
export const CHARS_PER_TOKEN = 3;
export type Reading = {
  served: Served;
  /** `message_start`, or a whole JSON body, was read. */
  started: boolean;
  /** `message_delta`, or a whole JSON body, was read, so the counts are the model's own. */
  final: boolean;
};
/** Fed the bytes of one response in any chunking. Never throws: bytes it cannot read count nothing. */
export function usageReader(contentType: string | undefined): { push(chunk: Buffer): void; read(): Reading };
```

- A `text/event-stream` response is read frame by frame. A frame ends at a blank line, with `\n` or `\r\n` line ends. Only `message_start`, `message_delta` and `content_block_delta` frames are parsed.
- From `message_start.message`: `model`, and from its `usage` the input, cache-read and cache-write counts, `cache_creation.ephemeral_1h_input_tokens`, `speed` and `inference_geo`. `fast` is `speed === "fast"`. `usInference` is `inference_geo === "us"`.
- From each `message_delta.usage`: `output_tokens` always, and `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` and `server_tool_use.web_search_requests` when present. The last `message_delta` wins.
- `cacheWrite1h` is the one-hour count from `message_start`. `cacheWrite5m` is the final cache-write total less that, and never below 0.
- While not `final`, `output` is the larger of the placeholder from `message_start` and the characters of every `text_delta`, `thinking_delta` and `input_json_delta` seen, divided by `CHARS_PER_TOKEN` and rounded up. The meter adds the time floor of call 10. The reader knows no clock.
- Any other content type is kept, up to 8 MiB, and parsed once as JSON by `read()`: `model` and `usage` as above, `started` and `final` both true. A body over 8 MiB, or one that does not parse, reads as not started, and the meter charges it by its size (Task 4). A single stream frame over 8 MiB is dropped and its length counted as characters.
- **Corrected after the build.** A whole JSON body sets `started` and `final` only when its `usage.output_tokens` is a valid count. Any other JSON body reads as not started, and the meter charges it by its size, as call 10 asks (call 29; read in `meter-usage.ts`). The added test is `a JSON answer with no readable usage reads as not started`. `read()` parses a JSON body once, so the meter calls it after the response ends (from Task 3's review).

- [ ] **Step 1: Write the failing tests,** with no database and no HTTP:
  - "a stream's counts are the same whatever the chunking": one recorded stream of seven frames, fed whole, byte by byte, and split at every offset, gives one reading.
  - "input and cache counts come from message_start unless message_delta restates them, and output from the last message_delta": 2,679 at the start and 10,682 at the end reads 10,682.
  - "the cache-write split, the speed and the place come from message_start".
  - "a stream with no message_delta is an estimate from the text it carried": 300 characters across a `text_delta`, a `thinking_delta` and an `input_json_delta` read as 100 output tokens, `started` true and `final` false.
  - "a stream that ends before message_start reads as not started".
  - "a JSON answer is read whole".
  - "a body that is not JSON, and one over 8 MiB, read as not started".
  - "a frame that is not JSON, a ping and an unknown event count nothing and break nothing".
  - "CRLF line ends are read as LF".
  - "web searches are counted".
  - "a frame over 8 MiB is dropped and the rest is still read".
- [ ] **Step 2: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/assistant/meter-usage.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write `usageReader`.**
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 4: The meter

**Files:**
- Create: `apps/server/src/assistant/meter.ts`, `apps/server/src/assistant/meter.test.ts`
- Modify: `.claude/rules/server.md`

**Interfaces:**
- Consumes: `standing`, `recordUsage`, `withUser` from `@aios/core`; `usageReader` and `CHARS_PER_TOKEN` from Task 3.
- Produces:

```ts
export const TURN_HEADER = "x-aios-turn";
export const MAX_IN_FLIGHT = 2;
export const MAX_BODY_BYTES = 33_554_432;
/** Estimated rows a turn may have while it is open. */
export const MAX_ESTIMATED = 3;
/** The time floor of a cut answer's output. */
export const CUT_TOKENS_PER_SECOND = 300;
/** The anthropic-beta values the pinned claude sends. Empty until Task 5a fills it. */
export const BETAS: readonly string[];
export type MeterTurn = {
  /** The header's value: 32 random bytes in base64url. */
  token: string;
  /** Made by `open` with randomUUID(). */
  runId: string;
  /** How many requests have named this turn. */
  seen(): number;
  /** Ends the token. Its requests in flight are cut and settled, and later ones refused. Safe to call twice. Does not call `onLimit`. */
  close(): void;
};
export type Meter = {
  /** A new token for one turn of `userId`. `onLimit` is called once, before the first refusal for the limit is answered. */
  open(userId: string, onLimit: () => void): MeterTurn;
  /** Resolves with the port it listens on. */
  listen(port: number, host: string, tls?: { cert: string; key: string }): Promise<number>; // tls: paths to PEM files, as cfg.meterTls holds
  /** Closes every turn, then the listener and its connections. */
  close(): Promise<void>;
};
export function createMeter(
  deps: Pick<ServerDeps, "db" | "log" | "now">,
  opts: { upstream: string; modelKey: string; meterKey: string; betas: readonly string[] },
): Meter;
```

**The path.** The path is `req.url` up to its first `?`, taken as text. It must equal `/v1/messages` or `/v1/messages/count_tokens`, byte for byte. Nothing resolves `req.url` as a URL, here or in the forward: `new URL("//evil.example/v1/messages", upstream)` names `evil.example`, and the organization's key would follow it ("Checked for this plan").

**What a request meets, in this order.** Every refusal but the fifth carries `x-should-retry: false`. Every refusal carries `connection: close`, and its body is `{"type":"error","error":{"type":<type>,"message":<a fixed sentence>}}`. Checks 1 to 5 await nothing.

1. Not `POST`, or a path that is not one of the two: `404 not_found_error`. A request target that is a full URL, and `CONNECT`, are refused here too.
2. `x-api-key` is not `opts.meterKey`: `403 permission_error`. Compare the SHA-256 of each with `timingSafeEqual`.
3. `x-aios-turn` does not name a live turn: `403 permission_error`. The live turns are a map from the SHA-256 of a token to its turn. Node joins a header sent twice with a comma, which names no turn.
4. A `content-length` over `MAX_BODY_BYTES`: `413 request_too_large`. A body with no length is cut at the limit and the request refused the same way.
5. The turn's slot. If `MAX_IN_FLIGHT` requests of this turn hold a slot: `429 rate_limit_error` with `retry-after: 1` and no `x-should-retry` header. Otherwise the request takes a slot now, in this tick. It gives the slot back when it settles, or when check 6 or 7 refuses it.
6. Wait for this person's usage rows that are still being written. If the turn was closed meanwhile: `403`, as check 3. Then read their standing. If it cannot be read: `503 api_error`, and one log line `assistant: budget not read: <error class>`.
7. The standing has a limit and `spent >= limit`: call `onLimit` once for the turn, then `429 billing_error` with the sentence under "Sentences for the owner".
8. Otherwise forward.

**A refused request's body** is read and thrown away, up to `MAX_BODY_BYTES` and for at most 5 seconds, and then the socket is destroyed. The body is read so that the sender can read the refusal: a socket destroyed with a body unread may reset the connection first, and `claude` re-sends a dropped connection up to ten times (inferred from TCP's behaviour and Claude Code's error page, not run). **The listener** sets `headersTimeout` to 10,000 ms, `requestTimeout` to 60,000 ms and `maxConnections` to 256. `requestTimeout` bounds how long a request may take to arrive, not how long an answer may stream. A forwarded request lives no longer than its turn, because closing the turn cuts it.

**Forwarding.**
- To the host and port of `opts.upstream`, with `path` the request's own `req.url`, which check 1 has shown to be one of the two paths and an optional query. By `node:https`, or `node:http` when the upstream is `http`, which only a test's is.
- Request headers: only those of call 11, with `anthropic-beta` cut down to the values in `opts.betas`, in their order. Then `host` of the upstream, `x-api-key: opts.modelKey` and `accept-encoding: identity`. The first value dropped in a turn logs `assistant: anthropic-beta values not forwarded: <n>`, once for the turn. The body is piped as it arrives and its bytes counted.
- Response: the status, and only the headers of call 26. Each chunk is written to the sender first, its bytes counted, and then given to a `usageReader`, when the status is 2xx and the path is `/v1/messages`.
- The upstream cannot be reached, or fails before its headers: `502 api_error` with no `x-should-retry` header, and nothing recorded.
- The sender goes away, or the turn is closed: destroy the upstream request at once.

**Settling,** once per forwarded request, when the response ends, the sender goes away or the turn closes, whichever is first. The floor is the seconds from the forward to this moment, by `deps.now`, times `CUT_TOKENS_PER_SECOND`, rounded up.
- `count_tokens`, or an upstream status that is not 2xx: no row.
- The meter cut the request for its size: the upstream request is destroyed and no row is written. The model never had a whole request.
- The reading is `final`: a row with `estimated` false.
- The reading is `started` and not `final`: a row from the reading, with output the larger of the reading's and the floor, `estimated` true.
- The reading is not `started`, and the sender went away or the turn closed before the response ended: a row with `model` null, input tokens of the request's bytes divided by `CHARS_PER_TOKEN` and rounded up, output the floor, `estimated` true.
- The reading is not `started` and a 2xx response ended by itself: a row with `model` null, input from the request's bytes and output from the response's bytes, each divided by `CHARS_PER_TOKEN` and rounded up, `estimated` true, and one log line `assistant: an answer carried no usage`.
- A row is written with `withUser(deps.db, userId, (trx) => recordUsage(...))`. The write is chained onto the person's promise of writes in progress, which check 6 awaits. When the reader has seen the stream's last event, or the upstream's response ends, whichever is first, the meter starts the write, and so joins that promise, before it passes that chunk on. So a sender cannot have the whole answer and ask again before the wait exists. The audit line it may give goes to `deps.log` after the commit.
- If the write rejects: log `assistant: usage row not written: <error class>` and close the turn (call 21). Its next request is refused by check 3 or check 6.
- The third estimated row of a turn that is still open: log `assistant: turn closed after 3 estimated answers` and close the turn. Rows settled because the turn closed do not count.

- [ ] **Step 1: Write the failing tests** in `meter.test.ts`, on both engines. The upstream is a `createServer` the test writes, which records what it received and answers what the test tells it. Requests are made with `fetch`, or with `node:http.request` where a test needs a raw path or a raw socket, because `fetch` normalizes a path. Each test makes a meter with `betas: ["a"]`, opens a turn for a kit member and closes the meter after.
  - "a request with no access key, a wrong one, no token, an unknown token, a token sent twice or a closed turn's token is refused, and nothing reaches the model": six requests, each `403` with `permission_error` and `x-should-retry: false`, and the upstream saw none.
  - "any path or method but the two is refused": `GET /v1/models`, `POST /v1/messages/batches`, `POST /v1/files`, `POST /v1/organizations/api_keys`, `GET /v1/messages`, and raw requests whose targets are `http://other.example/v1/messages`, `//other.example/v1/messages`, `/v1/messages/../files`, `/v1/messages/`, `/V1/messages` and `/v1/messages%2Fbatches`. Each `404`, and the upstream saw none.
  - "the model gets the organization's key and only the listed headers": the request sends `authorization`, `cookie`, `x-anything`, `anthropic-user-profile-id`, `anthropic-workspace-id`, `x-forwarded-host`, a forged `host: other.example`, `accept-encoding: gzip`, `anthropic-beta: a,b`, `anthropic-version` and `x-claude-code-session-id`. The upstream sees `x-api-key` equal to the model key, `accept-encoding: identity`, its own `host`, `anthropic-version` and the session id as sent, `anthropic-beta: a`, and none of `x-aios-turn`, `authorization`, `cookie`, `x-anything`, the two `anthropic-` routing headers or `x-forwarded-host`. The log has `assistant: anthropic-beta values not forwarded: 1` once across two such requests, and no `b`.
  - "the sandbox gets only the listed response headers": the upstream answers with `anthropic-organization-id`, `anthropic-ratelimit-requests-remaining`, `request-id`, `retry-after` and `x-should-retry`. The sender sees the last three and `content-type`, and neither of the first two.
  - "the query string reaches the model": `/v1/messages?beta=true`.
  - "a stream passes through as it arrives": the upstream writes `message_start`, waits 500 ms, writes the rest. The reader has the first frame under 200 ms after it was written.
  - "a finished answer's tokens are recorded for the person and the run, at the price of the model the answer names": one row equal to the upstream's `usage`, the turn's `runId`, the cost `costOf` gives, `estimated` false.
  - "a non-streamed answer is recorded too".
  - "a person at their limit is refused with the status claude does not retry, and the turn is told once": status `429`, `error.type` `billing_error`, `x-should-retry: false`, `onLimit` called once across two refused requests, and the upstream saw neither.
  - "a limit set during a turn refuses the turn's next request": one request served, `setLimit` to what is spent, the next refused.
  - "the answer that crosses the limit is finished, and the next request is refused".
  - "a request that arrives while the last answer's row is being written waits for it": a limit below the first answer's cost. Once the upstream has the first request, the test takes the person's lock by calling `recordUsage` with a row of no tokens inside a `withUser` transaction it keeps open. Then the upstream ends the first answer. A second request, sent then, has no answer 300 ms later. The test lets its transaction go. The second request is `429` with `billing_error`, and the upstream saw one. Without the wait, PostgreSQL forwards the second. PGlite has one connection, so it passes there either way.
  - "ten requests sent in the same tick: the model sees two": the upstream holds its answers. Eight are `429` with `rate_limit_error`.
  - "a third request at once is told to wait, and that is not the limit": with two held open, the third is `429` with `rate_limit_error`, `retry-after: 1`, no `x-should-retry` header, and `onLimit` was not called. After one of the two ends, a new request is served.
  - "a stream the sender abandons is closed at the model and charged an estimate": the upstream sees its connection close within a second, and the row holds the reported input, the output estimated from the text, and `estimated` true.
  - "a cut stream is charged for the time it ran, however little it carried": the upstream sends `message_start` and nothing more. The test advances the kit's clock 10 seconds and aborts. The row's output is 3,000.
  - "closing a turn cuts its requests in flight, settles them, and refuses the token after": and `onLimit` was not called.
  - "a request abandoned before the model answered is charged by its size and its time, at the price for any other model": a 3,000-byte body, the clock advanced 2 seconds, aborted while the upstream holds its answer back. A row of 1,000 input and 600 output tokens, `model` null, at the `""` row's rates.
  - "an answer with no readable usage is charged by its size": a 2xx answer with content type `application/json` whose 6,000 bytes do not parse, to a 3,000-byte request. A row of 1,000 input and 2,000 output tokens, `estimated` true, and the log has `assistant: an answer carried no usage`.
  - "three estimated answers close the turn": three streams abandoned one after another. After the third, the log has `assistant: turn closed after 3 estimated answers` and the next request is `403`. In a second turn, which the test closes with two requests in flight after one abandoned stream, three estimated rows are written and no such line is logged: rows settled by a close do not count.
  - "an error from the model passes through unchanged and costs nothing": a `500` with a canary in its body arrives as sent, with no row and no canary in the log.
  - "a model that cannot be reached is a 502 the sender may retry".
  - "count_tokens is forwarded and writes no row".
  - "a body over 32 MiB is refused": by its `content-length`, and by a chunked body that runs past the limit.
  - "a refused request with an endless body is closed": a raw socket with no access key writes 1 MiB chunks without end. It reads a `403`, and the socket is closed before 40 MiB were written.
  - "nothing of a request, an answer, a token or a key is in the log": canaries in the request body, a request header, an `anthropic-beta` value, the response body, the token and both keys, across a served, a refused and an abandoned request. No log line and no audit row holds any.
  - "a usage row that cannot be written ends the turn's token": once the upstream has the request, the test adds `check (false) not valid` to `app.assistant_usage` with `withOwnerTx`, and drops it in `onTestFinished`. The answer ends. The log has `assistant: usage row not written`, and the next request is `403` and does not reach the upstream.
  - "a budget that cannot be read forwards nothing": the meter is made on a second database that the test has closed, as `http/app.test.ts:156-177` makes one. `503`, the log has `assistant: budget not read`, and the upstream saw none.
  - "the meter serves TLS when given a certificate": make a key and a self-signed certificate for `localhost` in a temporary folder with `openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost`, listen with them, and a request by `node:https.request` with that certificate as `ca` is served. `fetch` cannot be given a certificate authority without undici's `Agent`, and undici is not a dependency (`apps/server/package.json`). `openssl` is on this Mac ("Checked for this plan") and on GitHub's Ubuntu runners (not checked here).
  - "the meter listens on the address it is given": listening on `127.0.0.1`, the server's `address()` says so.
  - "closing the meter ends every turn and frees the port".
  - **Corrected after the build.** The tests differ from this list in five places. "a finished answer's tokens are recorded…" also asserts `seen()`: 0 after `open`, 0 after a request refused at check 2, and 1 after one served request, counted at check 3 (C4). "the meter listens on the address it is given" does not read `address()`, which `Meter` does not have. It shows that a meter on `127.0.0.1` refuses a connection to `::1`, and that one on `::1` takes it where the machine can bind `::1` (read in `meter.test.ts`). Two tests were added after the review of pull request 50 (call 40). The meter forwards `content-length`, which call 11's list does not name (call 40). The line for a row that was not written is `assistant: usage row not written for user <id>, run <id>: <error class>` (read in `meter.ts`).
- [ ] **Step 2: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/assistant/meter.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write `createMeter`.** One request handler, the turn map, the per-person promise and the settle function. No framework: the handler pipes, as prototype B's forwarder does.
- [ ] **Step 4: Run it again** on both engines. Expected: PASS.
- [ ] **Step 5: Remove each guard once.** Take the path from `new URL(req.url, opts.upstream).pathname` and forward to that URL: "any path or method" fails at `//other.example/v1/messages`. The header list, forwarding all but four named headers: "the model gets the organization's key and only the listed headers" fails at `x-anything`. The beta list: the same test fails at `anthropic-beta`. The slot taken at the forward and not at check 5: "ten requests sent in the same tick" fails. The wait in check 6: "a request that arrives while the last answer's row is being written" fails on PostgreSQL. The floor: "a cut stream is charged for the time it ran" fails. The upstream destroy on close: "a stream the sender abandons" fails. `accept-encoding: identity`: the header test fails. Put each back.
- [ ] **Step 6: Add two rows to `.claude/rules/server.md`.** "The meter forwards two paths, to its configured upstream, with the listed headers and beta values. It never resolves a request's target as a URL" enforced by the two tests named above. "The meter logs no body, header value, token or key" enforced by "nothing of a request, an answer, a token or a key is in the log", with the note that nothing finds a new log line.
  - **Corrected after the build.** The lead added the rows after the review, in `1c82289` (C3).
- [ ] **Step 7: Commit.**

### Task 5a: Every turn goes through the meter

This task is plumbing. A turn's requests pass the meter and are recorded. Nothing ends a turn for the limit yet: Task 5b does.

**Files:**
- Modify: `apps/server/src/assistant/turn.ts`, `apps/server/src/assistant/pool.ts`, `apps/server/src/deps.ts`, `apps/server/src/main.ts`, `apps/server/src/assistant/meter.ts` (`BETAS`), `apps/server/src/testing/assistant.ts`, `apps/server/src/testing/kit.ts`, `apps/server/src/testing/e2e-assistant.ts`, `apps/server/src/assistant/openshell.sandbox.ts`, `http/app.test.ts`, `.claude/rules/server.md`, and every caller in the table below
- Not changed: `apps/server/src/standalone.ts`. It calls `buildDeps` with three arguments and has no assistant. `testing/model.test.ts`, whose three tests run `claude -p` with no turn (call 23). `testing/kit.test.ts`, which runs no turn.

**Interfaces:**
- Consumes: `Meter`, `MeterTurn`, `TURN_HEADER`, `BETAS`, `createMeter` from Task 4. `TEST_METER_KEY` from Task 2.
- Produces:

```ts
// turn.ts: runTurn's input gains
/** The meter this turn's model requests go through. */
meter: Meter;

// pool.ts
export function createPool(deps: ServerDeps, cfg: AssistantConfig, runtime: SandboxRuntime, meter: Meter): AssistantPool;

// deps.ts: ServerDeps gains
/** Set when the assistant is configured. main.ts listens on it and closes it. */
meter?: Meter;

// main.ts
export function buildDeps(config: Config, db: Db, log: (line: string) => void, test?: { runtime?: SandboxRuntime; upstream?: string }): ServerDeps;
export function run(test?: (config: Config) => { runtime: SandboxRuntime; upstream: string }): Promise<void>;

// testing/assistant.ts
/** A meter listening on 127.0.0.1 in front of `model`, with TEST_METER_KEY and BETAS, and the address to put in a test's `meterUrl`. */
export function testMeter(deps: Pick<ServerDeps, "db" | "log" | "now">, model: { url: string }): Promise<Meter & { url: string }>;

// testing/kit.ts: Overrides gains
/** The address the kit's own meter forwards to. Without it the kit's meter forwards to a closed port, which suits a kit whose pool runs no turn. */
assistantUpstream?: string;
```

**In `runTurn`.**
- Open the turn first: `const metered = input.meter.open(actor.userId, () => {})`. Task 5b gives the callback its work.
- The process's variables become four: the two of today, `ANTHROPIC_BASE_URL: cfg.meterUrl`, and `ANTHROPIC_CUSTOM_HEADERS` of `` `${TURN_HEADER}: ${metered.token}` ``. `cfg.modelBaseUrl` no longer reaches the sandbox.
- `end` closes `metered` when the event is an error, in the same step that aborts `kill`. The generator's `finally` closes it for every other ending. The close in `end` matters while nobody is pulling events: `finally` runs only when the reader comes back.

**In the pool.** `createPool` takes the meter and passes it to `runTurn` at `pool.ts:308`. Nothing else changes.

**In `main.ts`.** With `config.assistant`, `buildDeps` makes the meter with `upstream` of `test?.upstream ?? cfg.modelBaseUrl ?? "https://api.anthropic.com"`, the two keys of `config.assistantKeys` and `BETAS`, sets `deps.meter`, and gives it to `createPool`. `run` listens on `cfg.meterPort` and `cfg.meterHost` with `cfg.meterTls` after the main listener and logs `meter listening on port <n>`. A port that cannot be bound stops the start. The stop handler closes the meter after the pool has stopped.

**In the tests' kit.**
- The local sandbox sets `ANTHROPIC_BASE_URL` to the turn's own value when it has one, else the fake model's address, and `ANTHROPIC_API_KEY` to `TEST_METER_KEY`.
- `makeBareDeps` no longer builds the pool. It is synchronous and has no database to give a meter, and its two other callers pass no assistant (`sso.test.ts:844`, `bootstrap.test.ts:32`). `makeKit`, which is async, builds it: with `config.assistant` and `assistantRuntime` set, it awaits `testMeter(deps, { url: overrides.assistantUpstream ?? "http://127.0.0.1:1" })`, sets `deps.meter`, and makes the pool on `{ ...config.assistant, meterUrl: meter.url }`. `forEachServerEngine` closes `kit.deps.meter` in an `afterAll`.
- `e2e-assistant.ts` calls `run(() => ({ runtime: sandboxes, upstream: model.url }))`.

**Every caller, and what it is given.** Typecheck fails until each is changed.

| Caller | Gets |
|---|---|
| `turn.test.ts:186-196` (`start` and `turnOf`) | `start` makes `testMeter(get().deps, model)` and closes it with the model. `turnOf` passes it as `meter` and its `url` as `meterUrl` |
| `pool.test.ts:88-104` (`setup`), `chats.test.ts:103-119` (`setup`), `assistant/skills.test.ts:83-95`, `leak.test.ts:153-175`, `routes/assistant.test.ts:63-83` (`setupOn`), `routes/skills.test.ts:147-158`, `pool.test.ts:1376-1385` | Each makes a `testMeter` on its fake model, puts its `url` in the configuration, passes the meter to `createPool`, closes it where it closes the model, and returns `meter` and the configuration |
| `pool.test.ts:278`, `:1493` | They wrap a `setup`'s runtime, which runs `claude`. Each passes that `setup`'s configuration and meter, not the bare `testAssistantConfig`, whose `meterUrl` is a closed port |
| `pool.test.ts:572`, `:591`, `:616`, `:633`, `chats.test.ts:124` (`bare`) | A runtime that runs no `claude`. Each passes the kit's own meter, `get().deps.meter` |
| `pool.test.ts:126` ("the kit builds a pool from its assistant config and runtime") | The file makes one fake model at its top level, `kitModel`, closes it in an `afterAll`, and passes `assistantUpstream: kitModel.url` beside `assistantRuntime` at `:1746`. The test scripts `kitModel`, points `current` at a local sandbox on it, and also asserts a usage row for alice. It is renamed below |
| `testing/kit.ts:272` | Moves to `makeKit`, as above |
| `main.ts:73` | As above |
| `openshell.sandbox.ts:263`, `:518` | The script's own meter, below |

**The real-sandbox script.** It is typechecked, so it changes here, and it is run in Task 10 and by CI's job `assistant-sandbox` at the next push. Its setup makes a real meter with `createMeter`: upstream the fake model, model key `sandbox-model-key`, access key the script's `KEY` made 32 characters long, and `BETAS`. The meter listens on `127.0.0.1`, as the fake does. The script's profile names `host.openshell.internal` and the meter's port, the configuration's `meterUrl` is that address, and its `turn` helper and its `createPool` pass the meter. The fake keeps its own port, which the profile no longer admits. The existing tests that name the fake's port for an allowed request now name the meter's, and the test that the credential is a placeholder now expects the fake to have seen the model key.

- [ ] **Step 1: Write the failing tests.** In `turn.test.ts`:
  - Rename "the process is given three variables, no key and no server path" to "the process is given four variables, no key and no server path". The four names are exact. `ANTHROPIC_BASE_URL` is the configuration's `meterUrl`. `ANTHROPIC_CUSTOM_HEADERS` is `x-aios-turn: ` and 43 base64url characters. Neither key is in any spawn's variables or command.
  - "a turn's usage is recorded for its person and its run": a tool turn with `usage` of 1,000 and 200, then a text with 2,000 and 300. The person's rows sum to 3,000 in and 500 out under one run id, and the turn ends `done`.
  - "each turn has a token of its own, and the first turn's is refused once it ended": a second, resumed turn carries a different value, and a `fetch` to the meter with the first is `403`.
  - "every ending closes the turn's token": after `done`, after a timeout and after a `MODEL` error, a `fetch` with that turn's token is `403`.
  - "a stop closes the turn's token and its request at the model before anyone reads the ending": a `{ hang: true }` turn. The test reads events until the fake has the request, then aborts and pulls no more. Within two seconds the fake's `open()` is 0 and a `fetch` with the token is `403`. Only then does it read the ending, `STOPPED`.
  - "the bundled claude sends no anthropic-beta value the meter drops, for any shipped model": one `it.each` case for each name in `SHIPPED_PRICES` but `""`, so each has its own time limit, on PGlite only, since it reads no table. A text turn with `cfg.model` that name. No log line begins `assistant: anthropic-beta values not forwarded`.

  In `pool.test.ts`: rename the test at `:126` to "the kit builds a pool and a meter, and its turn is recorded". After the turn, `get().deps.meter` is defined and alice has a usage row.

  In `http/app.test.ts`: "with the assistant configured buildDeps makes a meter, and without it none".
- [ ] **Step 2: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/assistant/turn.test.ts src/assistant/pool.test.ts src/http/app.test.ts`. Expected: FAIL.
- [ ] **Step 3: Change `turn.ts`, `pool.ts`, `deps.ts` and `main.ts`.**
- [ ] **Step 4: Change the kit, the local sandbox, every caller in the table and the real-sandbox script.** Where a test looked for `test-key` it now looks for `TEST_METER_KEY` (`turn.test.ts:343`).
- [ ] **Step 5: Fill `BETAS`.** For one run of the whole server suite, have the meter collect every `anthropic-beta` value it receives, and print the union at the end, so skills, resumed and tool turns count, not only the beta test's text turns. The meter sees side calls too, which the fake's `requests` does not list. Write the union as `BETAS`, sorted, and record the list and the `claude` version in `docs/superpowers/research/phase-5/budgets.md` under "The build". Remove the collecting line. If the list holds a value that names remote MCP servers, files or code execution, stop and tell the owner before listing it. Then keep a guard: `testMeter` records each value it drops, and the kit's `afterAll` fails the file when any was dropped, so a turn of any kind that sends a new value fails the suite.
- [ ] **Step 6: Run the whole server suite** on both engines: `RTK_DISABLED=1 pnpm --filter @aios/server test`. Expected: PASS. Every test of plans 1 to 4 that runs a turn now runs it through the meter. The tests that look for `UPSTREAM_CANARY` are the check that the meter passes an error's body on and logs none of it.
- [ ] **Step 7: Build, then run the browser tests' assistant project:** `pnpm -w turbo run build --filter=@aios/web --filter=@aios/server`, then from `apps/web` `pnpm exec playwright test --project=assistant`. Expected: PASS. This is where the built server first listens on the meter.
- [ ] **Step 8: Remove each behaviour once.** The `metered.close()` in `end`: "a stop closes the turn's token and its request at the model before anyone reads the ending" fails, and "every ending closes the turn's token" still passes, because `finally` closes it for a reader. The `metered.close()` in `finally`: "every ending closes the turn's token" fails after `done`. One value out of `BETAS`: the beta test fails. Put each back.
- [ ] **Step 9: Change the row of `.claude/rules/server.md`** that names the turn's options, so it also says a turn's process is given four variables and no key, enforced by the renamed test. Add a row: "`BETAS` holds every `anthropic-beta` value the pinned `claude` sends. An Agent SDK bump re-runs the capture" enforced by the beta test.
- [ ] **Step 10: Delete `a base URL in the configuration reaches the process`** (`turn.test.ts:309`). The process's base URL is now the meter's, which the renamed variables test covers.
- [ ] **Step 11: Commit, push the branch, and read job `assistant-sandbox` of workflow `CI`.** The real-sandbox script changed here with no gateway to run it. It must pass before Task 5b starts. Record the run's id in the research record under "The build".

**Corrected after the build.** Where Task 5a differs from the text above:

- **Step 10 ran in Step 1.** `a base URL in the configuration reaches the process` fails from Step 3 on, so it was deleted with the rename and not after Step 6 (C5; the test is gone from `turn.test.ts`, read there).
- **The beta test "asserts nothing about a table".** The text says it "reads no table", which is wrong: each of its turns goes through the meter, which reads a standing and writes a row. It still runs on PGlite only, because what `claude` sends does not depend on the engine (C7; read in `turn.test.ts`). It is one `it.for` case for each of the 14 shipped names.
- **`TEST_MODEL_KEY`.** `testing/assistant.ts` gained it beside `TEST_METER_KEY`. `testMeter` uses it, and the variables test and the log test look for both constants (C9; read there).
- **`BETAS` holds eight values,** captured from `claude` 2.1.334. None names remote MCP servers, files or code execution (from `budgets.md`, "The build"). The guard records each log line that counts a drop, so a failure says how many values were dropped and not which (from Task 5a's review; read in `testing/assistant.ts`).
- **"The build" in `budgets.md`.** No Files list named the file, and it had no such heading. This task added it (C8).
- **The placeholder test keeps the two assertions.** `the credential is a placeholder in the sandbox` asserts the placeholder's pattern and the model key at the fake. Task 10's first test does not repeat them (C12).
- **Step 11.** The lead pushed and opened pull request 50 (C6, call 41). Job `assistant-sandbox` failed once, 11 of 12, on the probe of call 42, and then passed 12 of 12, in runs `47614295624` and `47614672979` (from `budgets.md`). Pull request 50 was reviewed and merged with Tasks 1 to 5a, as `f9a1a87`, with the six fixes of call 40. Task 5b started on a new branch, `phase-5-limit`, from `main` at `733953b`.
- **The rows of `.claude/rules/server.md`** were added by the lead (C3).

### Task 5b: The limit ends a turn, and a silent meter

**Files:**
- Modify: `apps/server/src/assistant/turn.ts`, `turn.test.ts`, `pool.test.ts`

**Interfaces:**
- Consumes: Task 5a's `metered`, and `onLimit` from Task 4.
- Produces: the `error` event's code gains `"LIMIT"` (`turn.ts:81`). `stop` takes `"LIMIT"` beside the two it takes today.

**In `runTurn`.**
- The callback given to `open` becomes `() => stop("LIMIT")`. It runs before the meter answers its refusal, so `LIMIT` is the turn's ending before `claude`'s own result for that refusal can arrive as `MODEL`.
- `end` does not log `LIMIT` as a failed turn, as it does not log `STOPPED`.
- **The silent meter (call 16).** Where the `init` message is noted (`turn.ts:440`), start one timer of `Math.min(30_000, Math.max(5_000, cfg.turnSeconds * 500))` ms. When it fires with `metered.seen() === 0`, log `assistant: no model request reached the meter` and end with `MODEL`. Clear it in `finally`. The three tests with a deadline of 1 or 2 seconds end by `TIMEOUT` first, because the timer is never under 5 seconds.

**In the pool.** Nothing changes: `Outcome` follows the event's codes, so a `LIMIT` ending is written to the `assistant.turn` row as it is.

- [ ] **Step 1: Write the failing tests.** In `turn.test.ts`:
  - "a turn that crosses the limit ends with LIMIT before its next model request": a limit below the first answer's cost. The events hold the tool's line and end `{ type: "error", code: "LIMIT" }`. The fake's `requests` has one entry. One `budget.reached` row is written. No child process is left. The log has no `assistant turn failed` line.
  - "a limit set while an answer is being written ends it at its next model request".
  - "a stopped turn is still charged for the answer it cut": a `{ hang: true, usage: { input: 5000, output: 0 } }` turn, aborted. A row with 5,000 input tokens and `estimated` true, and the fake's `open()` is 0 within two seconds.
  - "a turn whose usage cannot be recorded ends with MODEL": the test adds `check (false) not valid` to `app.assistant_usage` with `withOwnerTx` before the turn and drops it in `onTestFinished`. A tool turn then a text. The turn ends `MODEL`, the fake's `requests` has one entry, and the log has `assistant: usage row not written`. It ends by `claude`'s own result after the meter's `403`, so it also needs the next test to hold.
  - "a turn whose model requests never reach the meter ends early and says why": `meterUrl` at a closed port and `turnSeconds` 10. The turn ends `MODEL`, not `TIMEOUT`, the log has `assistant: no model request reached the meter`, and no log line holds the address.
  - "claude does not ask again after the meter's 403": `meterUrl` at a `createServer` the test writes, which counts requests and answers each `403` with `permission_error` and `x-should-retry: false`. The turn ends `MODEL`. The server counted one `POST /v1/messages`, and still one 5 seconds later. This pins what calls 10, 12 and 21 rest on to the bundled `claude`.

  In `pool.test.ts`: "a run stopped at the limit is written as LIMIT, and the person is free to be refused next": the `assistant.turn` row's `outcome` is `LIMIT`, and `p.run` is clear.
- [ ] **Step 2: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/assistant/turn.test.ts src/assistant/pool.test.ts`. Expected: FAIL.
- [ ] **Step 3: Change `turn.ts`.**
- [ ] **Step 4: Run the whole server suite** on both engines. Expected: PASS, the three short-deadline tests among them (`turn.test.ts:351`, `pool.test.ts:511`, `:666`).
- [ ] **Step 5: Remove each behaviour once.** The `stop("LIMIT")` callback: "a turn that crosses the limit" ends `MODEL` and fails. The meter's close of a turn whose row was not written (Task 4): "a turn whose usage cannot be recorded" has two entries in `requests` and fails. The timer: "a turn whose model requests never reach the meter" fails. Put each back.
  - **Corrected after the build.** One file changed that the list does not name: `apps/server/src/testing/model.ts`, a type-only change. When the limit refuses a request, `onLimit` closes the turn inside check 7, and that close settles no row for the refused request, which was never forwarded. That holds by reading `meter.ts`, and no test counts the rows (from Task 5b's review, open).
- [ ] **Step 6: If "claude does not ask again after the meter's 403" fails,** stop and write what the server counted in `budgets.md` under "The build". Call 12's status is then wrong for this `claude`. Try `401` with `authentication_error`, keep the one this test passes with, and say which in the record. If neither passes, tell the owner: calls 10 and 21 then need the meter to end the turn itself.
  - **Corrected after the build.** The test passed, so this step did nothing. `claude` sent one request, and the test's server still counted one 5 seconds later (from Task 5b's report; the test passed again in this record's whole server run). Call 12's `403` stands.
- [ ] **Step 7: Commit.**

### Task 6: A refusal at the limit, and a person's own usage

**Files:**
- Modify: `apps/server/src/http/routes/assistant.ts`, `apps/server/src/http/routes/assistant.test.ts`, `apps/web/src/assistant/api.ts`, `apps/web/src/assistant/useAssistant.ts`, `apps/web/src/assistant/Chat.tsx`, `apps/web/src/assistant/Chat.test.tsx`, `apps/web/src/copy.ts`, `apps/web/src/copy.test.ts`

**Interfaces:**
- Consumes: `standing` from Task 1.
- Produces:
  - `POST /api/assistant/turns` answers `429` with code `ASSISTANT_LIMIT` when the caller's standing has a limit and `spent >= limit`. The check comes right after the body is read, before `told`, and nothing is started. For an ordinary question it is the first thing the route awaits (`routes/assistant.ts:112-121`).
  - `GET /api/assistant` gains `budget: { month: string; spent: number; limit: number | null; resetsAt: string }`, in micro-dollars, with `resetsAt` an ISO instant.
  - `api.ts`: `AssistantInfo` gains `budget`. `ChatEvent`'s error code gains `"LIMIT"`.
  - `useAssistant` also returns `reload(): void`, which reads `GET /api/assistant` again and keeps the old value until the new one arrives.
  - `copy.ts`: `ANSWER_ENDED.LIMIT`, `limitReached(resetsAt: string): string`, `usageLine(budget): string`, and `dollars(micros: number, round: "up" | "down"): string`.

- On the page: `REFUSED` cannot hold the limit's sentence, because it names a day, so the catch at `Chat.tsx:406` checks for `ASSISTANT_LIMIT` first. The ending at `Chat.tsx:213` becomes `ANSWER_ENDED[e.code] ?? ANSWER_ENDED.MODEL`, typed so the lookup admits a code the page does not know. The line under the box is `usageLine`, or `limitReached` when `spent >= limit`. The page calls `reload` when a turn ends and when a turn is refused for the limit, so the line is never older than the last answer. The day is `new Date(resetsAt)` written with the reader's own locale as a day and a month.

- [ ] **Step 1: Write the failing tests.** In `routes/assistant.test.ts`, on both engines:
  - "a person at their limit is refused a new question, and no sandbox starts": `429`, code `ASSISTANT_LIMIT`, and the runtime's `started` is unchanged.
  - "a person under their limit, and a person with no limit, are not refused".
  - "another person's spend does not refuse this one".
  - "the second after the month ends the same person is not refused": with the kit's clock.
  - "GET /api/assistant says what the person has used, their limit and when it starts again".
  - "a turn stopped at the limit reaches the chat's stream as LIMIT": through the route, with a scripted crossing.

  In `Chat.test.tsx`:
  - "an ending the page does not know reads as an answer that could not finish": an `error` event with code `NEW` draws `ANSWER_ENDED.MODEL`'s sentence and no empty alert.
  - "an answer stopped at the limit says so".
  - "a refusal for the limit names the day it starts again".
  - "under the box it says what was used, of what, and what is left", and "with no limit it says what was used".
  - "the line is read again when an answer ends".

  In `copy.test.ts`: "dollars rounds what was used up and what is left down": 4,195,001 micro-dollars is `$4.20` up and `$4.19` down, and 5 is `$0.01` up.
- [ ] **Step 2: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/http/routes/assistant.test.ts` and `pnpm --filter @aios/web test src/assistant/Chat.test.tsx src/copy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the route's check and the answer's `budget`.**
- [ ] **Step 4: Write the copy and the page's changes.**
- [ ] **Step 5: Run both again.** Expected: PASS.
- [ ] **Step 6: Remove the route's check once.** "a person at their limit is refused a new question" fails. Put it back. Remove the `?? ANSWER_ENDED.MODEL` once, and the unknown-ending test fails. Put it back.
  - **Corrected after the build.** `Chat.tsx` keeps one copy of the assistant's information. `fresh` is gone, and the page calls `reload()` where it set `fresh` (C10, call 35). Three tests were added: `after agreeing to the notice, the line is still read again when an answer ends`, `a refusal for the limit before the assistant was read says so without a day` (call 36) and `at the limit, under the box it names the day it starts again`. `copy.ts` gained `LIMIT_REACHED`. The day is shown in the reader's own time zone, as call 4 asks, so west of UTC the start of a month reads as the last day of the month before (from Task 6's report). The month-end test restores the kit's clock (Task 6's review, minor 6; read in `the second after the month ends the same person is not refused`, `apps/server/src/http/routes/assistant.test.ts`).
- [ ] **Step 7: Commit.**

### Task 7: The administrator's routes and the Usage page

**Files:**
- Create: `apps/server/src/http/routes/usage.ts`, `apps/server/src/http/routes/usage.test.ts`, `apps/web/src/pages/Usage.tsx`, `apps/web/src/pages/Usage.test.tsx`
- Modify: `apps/server/src/http/app.ts` (mount after `adminRoutes`), `apps/server/src/http/errors.ts` (`[BudgetInputError, 400, "INVALID_INPUT"]` in `NOTE_ERRORS`), `apps/web/src/main.tsx` (`{ path: "/usage", element: <Usage /> }` beside `/audit`), `apps/web/src/pages/Shell.tsx` (a `Usage` link inside the administrators' block, shown when the assistant is on), `apps/web/src/copy.ts`

**Interfaces:**
- Consumes: Task 1's functions and `audited`.
- **The guards.** The routes add none of their own for the session or the role. Every path below begins `/api/admin/`, and `adminRoutes` already runs `requireFreshSession` and `requireAdmin` for every such path mounted after it (`admin.ts:60`, `app.ts:137-142`). So a request meets the fresh session, then the administrator check, then this file's one gate: 404 while the assistant is off. Every refusal is 404 but the signed-out 401.
- Produces:

| Route | Body | Answers |
|---|---|---|
| `GET /api/admin/usage?month=YYYY-MM` | | `{ month, defaultLimit: number \| null, people: { userId, spent, answers, estimated, tokens }[], limits: { userId, limit }[], unpriced: string[] }`. `month` defaults to the current one. A month that is not `YYYY-MM` is `400 INVALID_INPUT` |
| `PUT /api/admin/usage/default-limit` | `{ limit: number \| null }` | `204`. Audit `budget.default`, no subject, data `{ before, after }` |
| `PUT /api/admin/usage/limits/:userId` | `{ limit: number \| null }` | `204`. `404` when no user has that id, read through Better Auth's adapter before the transaction, as `admin.ts:174` does. Audit `budget.limit`, subject the person, data `{ before, after }` |
| `GET /api/admin/prices` | | `{ checked: PRICES_CHECKED, prices: (Price & { shipped: boolean })[] }` |
| `PUT /api/admin/prices` | a `Rates & { model }`, no `long` | `204`. Audit `budget.price`, no subject, data the price |
| `DELETE /api/admin/prices` | `{ model: string }` | `204`, or `404` with no own row. Audit `budget.price`, data `{ model, removed: true }` |

- A `BudgetInputError` is `400 INVALID_INPUT`, through `NOTE_ERRORS`. Every answer carries `cache-control: no-store`, as the members route does.
- **The page.** It reads the usage, the prices and `useDirectory()`. It lists every member, and every other person who has a row this month, named from the directory's `removed` list. A person the directory does not know reads "unknown user", as the audit page does. Amounts are typed in dollars and sent as micro-dollars, `Math.round(dollars * 1_000_000)`. A month picker offers the current month and the eleven before it. Anyone but an owner or an administrator, and anyone with the assistant off, gets the not-found page, as `Skills.tsx` does.

- [ ] **Step 1: Write the failing tests.** In `usage.test.ts`, on both engines, with a kit, a fake model and a `testMeter`. The file sets `testTimeout` to 120,000 ms, because it runs turns.
  - "the usage page's numbers are the sum of the recorded rows": two turns for alice and one for bob with scripted `usage`, run through the pool. For each person `spent` equals the sum of `cost_micros` of their rows read as the owner, `answers` is 2 and 1, and the token sums are the scripted ones.
  - "a member and an editor get 404 and a signed-out request 401", for all six routes.
  - "with the assistant off an administrator gets 404", for all six routes, in a second kit with no assistant configured.
  - "setting, changing and removing a limit each write one audit row with before and after, and need a fresh session": and a stale session writes none.
  - "the default limit is set and removed the same way".
  - "a limit for someone who is not a user is 404, and an amount that is not a whole number of micro-dollars from 0 to the maximum is 400".
  - "a price set here prices the next answer, and not a row already recorded".
  - "removing a price brings the shipped one back, and removing one that was never set is 404".
  - "a past month is read by name, and a bad month is 400".
  - "a removed member's usage is still listed": remove bob after his turn, and the month still holds his row.
  - "a model with no price of its own is named": the fake's `fake` is in `unpriced` until a price for it is set.
  - "no amount and no model name is in the server log but the audit lines": the log's lines are the audit rows' own and hold no request body.

  In `Usage.test.tsx`, rendered as `Skills.test.tsx` renders its page:
  - "it lists each member with what they used and their limit, the default or their own".
  - "a person who has left is listed under their name".
  - "saving a person's limit sends micro-dollars, and Use the default sends null".
  - "a bad amount shows its sentence and sends nothing".
  - "a model with no price of its own is named above the prices".
  - "estimated answers are counted in one sentence".
  - "someone who is not an administrator gets the not-found page".
- [ ] **Step 2: Run** `RTK_DISABLED=1 pnpm --filter @aios/server test src/http/routes/usage.test.ts` and `pnpm --filter @aios/web test src/pages/Usage.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Write the routes and mount them.**
- [ ] **Step 4: Write the page, its route and its link.**
- [ ] **Step 5: Run both again,** then the whole web unit suite. Expected: PASS.
- [ ] **Step 6: Remove each gate once.** Mount the usage routes before `adminRoutes` in `app.ts`: "a member and an editor get 404" fails, because a member's read answers 200 and a write answers `403`, which is how `ForbiddenError` is mapped (`errors.ts:143`). Put it back. Remove the file's assistant-off gate: "with the assistant off an administrator gets 404" fails with 200. Put it back. Removing a `requireAdmin` of the file's own would show nothing, because the file has none.
  - **Corrected after the build.** With the usage routes mounted before `adminRoutes`, the test fails with `500`, not with 200 and `403`. No gate has set the actor, so the handler throws before it reads anything. The routes fail closed (from Task 7's report and review, not run again here).

**Corrected after the build.** Where Task 7 differs from the text above:

- `GET /api/admin/usage` sends the default limit as `defaultLimit` and leaves it out of `limits` (call 33).
- The total is the sum of `people[].spent` in micro-dollars, rounded up once, and "it lists each member…" has that case (C11, call 34).
- `monthRange` was fixed here (call 32), and `priceFor` keeps a shipped `long` tier (call 28). The second is the review's one Important finding.
- An amount is typed as plain digits (call 37). The page has words that "Sentences for the owner" does not (call 38).
- In `usage.test.ts` only the first test runs turns through the pool. The price, past-month, removed-member and unpriced tests record rows with `recordUsage`, the function the meter calls (from Task 7's report).
- An error answer carries no `cache-control: no-store`. The text asks for it on every answer (from Task 7's review, open).
- [ ] **Step 7: Commit.**

### Task 8: The proof in a browser

**Files:**
- Modify: `apps/web/e2e/assistant.spec.ts`, `apps/web/e2e/fixtures.ts` if a helper is missing. The servers' settings were changed in Task 2.

**Interfaces:**
- Consumes: the `script` and `offered` fixtures, `personalUser`, `signInAs`, and Task 5a's `e2e-assistant.ts`. `offered()` has one entry for each main request that reached the model.

**Who and what.** Every test shares one server and one database, so a limit or a price a test sets stays. No test sets the default limit. A test that sets a limit sets it for `personalUser`, who is new for each test (`fixtures.ts:86`), so no test reads another's person. A test may set a price for the model `fake`, which changes only what other tests' answers cost, and no other person has a limit. Set it to 1 dollar for a million tokens of every kind, so 20,000 input tokens cost 2 cents.

- [ ] **Step 1: Write the browser tests,** each tagged `@assistant`:
  - "a person at their limit is stopped within one model turn and refused a new question": the owner sets the price of `fake` and a limit of 1 cent for `personalUser`, through the API. `personalUser` asks. The script is `{ tool: "mcp__notes__list_notes", input: {}, usage: { input: 20000, output: 0 } }`, then `{ text: "never sent" }`. The page shows "It looked at the list of notes.", then the sentence for an answer stopped at the limit, and never "never sent". `offered()` has one entry. The line under the box is the limit's sentence with a day. Asking again shows that sentence as the alert, and `offered()` still has one entry.
  - "the usage page shows what the recorded answers cost": the owner sets the price of `fake`. This test's own `personalUser`, with no limit, asks, and the script is `{ text: "ok", usage: { input: 20000, output: 0 } }`. The owner opens Usage. That person's row reads `$0.02`, "No limit" and 1 answer. The total is the sum of the amounts in the rows shown.
  - "an administrator sets a person's limit on the page and takes it away again": as `admin`, for a `personalUser`, driving the form. The row reads the amount as their own, then "No limit".
  - "a person with a limit sees what is left under the box".
  - "a member has no Usage entry and gets 404 from its routes": as `bob`.
  - "the Usage page has no accessibility violations".
  - Tagged for `main`: "with the assistant off there is no Usage entry".
- [ ] **Step 2: Build, then run** the `assistant` and `main` projects on both engines: `pnpm -w turbo run build --filter=@aios/web --filter=@aios/server`, then from `apps/web` `pnpm exec playwright test --project=assistant` and `--project=main`, once as is and once with `E2E_ENGINE=postgres` and `E2E_PG_URL` set. Expected: PASS, plans 3 and 4's tests included, each through the meter.
- [ ] **Step 3: Run the desktop app's tests:** `pnpm --filter @aios/desktop e2e`. Expected: PASS, with `the switch is off on first run and no TCP socket is listed` among them.
- [ ] **Step 4: Remove the meter's check of the limit once,** the seventh in Task 4's list. The first test fails: "never sent" is shown. Put it back.
  - **Corrected after the build.** Five things differ from Step 1 (call 39 for the first four). The scripted tool input is `{ scope: "org" }`, not `{}`. After asking again, the refusal is found by its text among two alerts. `personalUser` has a name of its own. `Usage.tsx` changed: its empty header cell is an empty `td`. The second test compares the page's total with `dollars` of the sum of `people[].spent` read from `GET /api/admin/usage` as the owner, not with the sum of the amounts on the page (C11). Counts at this task, from its report: the `assistant` project 66 passed on each engine, `main` 116 passed and 17 skipped on each, the desktop app 116 passed and 1 skipped.
- [ ] **Step 5: Commit.**

### Task 9: The profile, the chart and the guide

**Files:**
- Modify: `deploy/assistant/profile.yaml`, `deploy/chart/values.yaml`, `deploy/chart/values.schema.json`, `deploy/chart/templates/deployment.yaml`, `deploy/chart/templates/service.yaml`, `deploy/chart/templates/networkpolicy.yaml`, `deploy/chart/templates/_helpers.tpl`, `deploy/chart/check.mjs`, `deploy/README.md` ("Configuration" and "The assistant (not finished)"), `deploy/KUBERNETES.md`
- Not changed: `deploy/compose.yaml`. It passes no `ASSISTANT_*` variable today and still passes none. The guide says the assistant stays off in compose until plan 6.

**The profile.** Its id becomes `aios-meter` and its name "AI OS model meter". The credential is described as the meter's access key and still travels in `x-api-key` from `ANTHROPIC_API_KEY`. The one endpoint is `host.openshell.internal`, port 8788, with a comment that a deployment whose sandboxes reach the server by another name writes that name and port here, and that it must be the host and port of `ASSISTANT_METER_URL`. `binaries` is unchanged. The header comment's two commands change to match, still marked as not run. No path rule is added. OpenShell's network policy takes path rules, but whether a provider profile's YAML does was not checked, and the meter refuses every other path itself.

**The chart,** all behind `assistant.meter.enabled`, false by default:

| Value | Does |
|---|---|
| `assistant.meter.port` (8788) | A second container port named `meter`, a second Service port named `meter` with that number and `targetPort: meter`, and `ASSISTANT_METER_PORT` and `ASSISTANT_METER_HOST: 0.0.0.0` for the app container. The Service's first port stays 80 to `http` |
| `assistant.meter.from` (required when enabled) | NetworkPolicy peers admitted to the meter's port and no other. The ingress controller's peers are not admitted to it |
| `assistant.meter.tlsSecretName` (required when enabled) | A `kubernetes.io/tls` Secret mounted in the app container only, with `ASSISTANT_METER_TLS_CERT` and `ASSISTANT_METER_TLS_KEY` naming its two files |
| `secrets.assistant` (required when enabled) | A Secret with keys `assistant_model_key` and `assistant_meter_key`, mounted in the app container only, with `ASSISTANT_MODEL_KEY_FILE` and `ASSISTANT_METER_KEY_FILE` naming them |

The schema's `env` admits the plain names: `ASSISTANT_OPENSHELL_URL`, `ASSISTANT_PROVIDER`, `ASSISTANT_IMAGE`, `ASSISTANT_MODEL`, `ASSISTANT_MODEL_BASE_URL`, `ASSISTANT_MODEL_OPERATOR`, `ASSISTANT_IDLE_SECONDS`, `ASSISTANT_MAX_SANDBOXES`, `ASSISTANT_TURN_SECONDS`, `ASSISTANT_PERSONAL_NOTES`, `ASSISTANT_APPROVAL_SECONDS` and `ASSISTANT_METER_URL`. It does not admit either key's name, so a key reaches a pod only from the Secret. The gateway's three certificate paths stay out: mounting them is plan 6's.

- [ ] **Step 1: Write the failing checks** in `check.mjs`, each a named assertion on a render:
  - "with the meter off nothing about it is rendered": the minimal render holds no `8788` and no `ASSISTANT_`.
  - "with the meter on the app container, the Service and the policy each gain the meter's port, and the init container gains neither key": the init container's variables hold no `ASSISTANT_MODEL_KEY_FILE` and no `ASSISTANT_METER_KEY_FILE`, and it mounts no `assistant` volume. This is what keeps the model's key out of the migration container (call 24).
  - "the meter's rule admits only its own peers, on its own port": the rule for 8788 lists `assistant.meter.from` and not the ingress namespace, and the rule for 8787 is as before.
  - "the meter on without its peers, its Secret or its certificate fails with a sentence that names what is missing": three renders.
  - "env takes the assistant's plain settings and refuses a key's name": `env.ASSISTANT_MODEL=x` renders, `env.ASSISTANT_MODEL_KEY=x` fails the schema.
- [ ] **Step 2: Run** `node deploy/chart/check.mjs`. Expected: FAIL on the new checks. It needs helm 4.3.2 and refuses any other (`check.mjs:22-26`).
- [ ] **Step 3: Change the chart and the profile.**
- [ ] **Step 4: Run it again.** Expected: `chart ok`.
- [ ] **Step 5: Write the guide.** In `deploy/README.md`, each statement saying how it is known:
  - The new settings of Task 2's table, in the table at `:485-496`, and the new meaning of `ASSISTANT_MODEL_BASE_URL`.
  - "The model credential": the server holds it now, as `ASSISTANT_MODEL_KEY` or its file, and OpenShell holds the meter's access key. The sentence at `:566` that the server never holds the credential is replaced, with the renamed test.
  - The steps at `:542-560`: the provider is made from `aios-meter` and holds `ASSISTANT_METER_KEY`'s value. The profile's host and port are the meter's.
  - A new part, "Spending limits": where limits and prices are set, that nobody has a limit until one is set, what a person sees, and what the meter refuses. What each of its log lines means: `assistant: no model request reached the meter`, `assistant: budget not read`, `assistant: usage row not written`, `assistant: an answer carried no usage`, `assistant: turn closed after 3 estimated answers` and `assistant: anthropic-beta values not forwarded`. That a restart of the server cuts answers in flight as it did before. That the meter binds `127.0.0.1` unless `ASSISTANT_METER_HOST` says otherwise, and that its port must be reachable from the sandboxes and from nothing else.
  - What the meter does not stop: a server tool asked for in a request's body. An operator who wants web search off turns it off for the organization in the provider's Console (from the attacker's review, marked not checked).
  - The audit log: an `assistant.network` row now names the meter's host and port, not the model's, because it is read from the sandbox's own log (`pool.ts:159`).
  - Upgrades: a new Agent SDK version re-runs Task 5a's beta test, and a `not forwarded` line in the log after an upgrade means the list is behind.
  - TLS: on one host the address may be `http://host.openshell.internal:<port>` when the gateway's address is local. Anywhere else it must be `https`, and the certificate must chain to a root OpenShell's supervisor trusts. Marked not run, with "Answered by the owner", item 3.
  - Compose: the assistant stays off in compose until plan 6. From inside the container the gateway's address is not local, so Task 2's rule needs an `https` meter address, and how OpenShell trusts the meter's certificate is not known.
  - In `deploy/KUBERNETES.md`: the four values, marked rendered and not run on a cluster.
  - **Corrected after the build.** Built as written. Four things the text does not say (from Task 9's report and review). `assistant.meter.from` is required when the meter is on even with `networkPolicy` off, where it does nothing. The chart renders with `env.ASSISTANT_OPENSHELL_URL` set and the meter off, and the server then stops at start for want of its keys. The `aios-meter` profile was not linted or imported with `openshell`. The schema lets `assistant.meter.port` be 8787, the main port. The lead added the row in `.claude/rules/server.md` (`f2befd8`).
- [ ] **Step 6: Commit.**

### Task 10: What only a real sandbox proves

**Files:**
- Modify: `apps/server/src/assistant/openshell.sandbox.ts`. `.github/workflows/ci.yml` only if job `assistant-sandbox` needs a longer timeout than its 20 minutes.

**Who can run this task.** Step 1 is writing, and any implementer can do it. Step 2 needs a running OpenShell gateway on an Apple Silicon Mac, which is the owner's machine. The script throws at once without `OPENSHELL_URL` (`openshell.sandbox.ts:39-40`). Step 4 needs a pushed branch and a CI run. An implementer without the gateway writes the tests, runs typecheck and lint, and stops before Step 2 with the task marked as waiting for the owner's machine.

**The setup** was changed in Task 5a, where typecheck needed it: the script's turns already go through a real meter. If job `assistant-sandbox` has run since that push, read it before Step 1. Its twelve tests of plan 4 passing there is the first sign that the token and the key pass OpenShell.

- [ ] **Step 1: Write the tests,** after the script's existing ones:
  - "the turn's token and the meter's key pass OpenShell, and the model's key never enters the sandbox": after one turn with scripted `usage`, the person has a usage row with those tokens, which shows the meter took both. The fake's request has `x-api-key` equal to the model key and no `x-aios-turn`. In the sandbox, `printenv ANTHROPIC_API_KEY` matches the placeholder's pattern, and `grep -r` for the model key under `/sandbox` and in `/proc/self/environ` finds nothing.
  - "an answer with a pause in it passes OpenShell and the meter": a text turn with `gapMs` of 5,000 ends `done`, and its row has the scripted tokens and `estimated` false.
  - "a stopped answer closes the request at the model": a `{ hang: true }` turn with `usage`, aborted. The fake's `open()` is 0 within 10 seconds, and the row is an estimate with the scripted input.
  - "a person at their limit is stopped in a real sandbox, and claude does not ask again": a limit the first answer crosses. The events end `LIMIT`, the fake's `requests` has one entry 20 seconds later, and `ps` through the script's `exec` shows no `claude`.
  - "a request from the sandbox to the model's own port is refused": `curl` to the fake's port through `exec` fails, and the fake's `seen` did not grow.
  - "a request from the sandbox to another path of the meter is refused": `curl` through `exec` to `/v1/files` and to `//other.example/v1/messages` on the meter's address gets `404` or is refused by OpenShell, and the fake's `seen` did not grow. Write down which, since how OpenShell treats such a target is not known.
- [ ] **Step 2 (the owner's machine): Run** `OPENSHELL_URL=<gateway> pnpm --filter @aios/server test:sandbox` on an Apple Silicon Mac. Expected: PASS, the twelve tests of plan 4 and these six.
- [ ] **Step 3: If a test fails,** write what was seen in `docs/superpowers/research/phase-5/budgets.md` under "The build", then act by what it is.
  - The header did not arrive, or the key was not swapped: stop and tell the owner. The prototype saw both pass, so the profile or the gateway differs from it.
  - The paused answer ended `MODEL`: OpenShell or the meter held the stream. Read the meter's own timing for the first frame, and write both figures down before changing anything.
  - The fake's connection stayed open after a stop: the meter did not see the sandbox's side close. The token's close still cuts it (Task 5a), so read whether `close()` ran.
  - `claude` asked again after the refusal: read the refusal's status and headers as the sandbox received them. OpenShell may have changed them.
- [ ] **Step 4 (CI): Push the branch and read job `assistant-sandbox`.** Expected: PASS on the Docker driver. Record both runs in `budgets.md`.
  - **Corrected after the build.** Not run yet. The job runs at the last push, which the lead makes after the branch's review (call 43).

**Corrected after the build.** Where Task 10 differs from the text above, each line from `budgets.md`, "Task 10 on the Mac", and not run again for this record:

- **Step 2 ran during the build,** on the owner's Mac, with OpenShell 0.1.11's VM driver (call 43). Run 1 passed 17 of 18. Runs 2 to 4 passed 18 of 18.
- **Run 1's failure was the test's.** "a stopped answer closes the request at the model" expected 0 output tokens on the estimate. The row had 1, the placeholder the fake sends on `message_start`. The test now checks the input and `estimated`, as Step 1 asks.
- **The first test does not repeat the placeholder's pattern or the `x-api-key` assertion** (C12). Its search for the model's key has a positive control and reads every process's environment it may read (call 44). The control shows that `grep` ran and read `/proc/self/environ`. It does not show that `grep` read `/sandbox` (from Task 10's second review, open).
- **Other paths of the meter.** OpenShell passed `/v1/files` and `//other.example/v1/messages` to the meter, and the meter answered `404`. Step 1 asked which it would be.
- **"does not ask again"** is seen at the fake, which had one request 20 seconds later. A retry would stop at the meter, and the test does not count the meter's refusals (from Task 10's review, open).
- `.github/workflows/ci.yml` did not change. The job keeps its 20 minutes.
- [ ] **Step 5: Commit.**

### Task 11: The record

**Files:**
- Modify: `deploy/README.md` (the first paragraph of "The assistant (not finished)": five of six plans are built), `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md` ("### Assistant", where "Spend" and "Model key" say what was built; the "Owner decisions" row "The assistant's model source", which gains a note that the 2026-12-05 decision moved the credential from the sandbox's key proxy to the server's meter; "Calls made in this design"; "Phases"; "Open and unverified"), `docs/superpowers/research/phase-5/budgets.md` ("The build", the price table with the pricing page's address and the day it was read, and what the reviews in `budgets-reports/` changed), `docs/superpowers/plans/phase-5-assistant.skeleton.md` and `phase-5-6-deployment.skeleton.md` (what plan 5 leaves them: "The desktop app" above, the TLS question, the chart's values that no cluster has run, and that the meter assumes one server process), `decisions/log.md` (one entry for what the build decided), `.claude/rules/server.md` (a row for any rule here that a test now enforces and a later change could break)
- Move: this plan and `phase-5-5-budgets.skeleton.md` to `docs/superpowers/plans/completed/`

- [ ] **Step 1: Run the whole suite** once on each engine, one suite at a time: `pnpm --filter @aios/core test`, `pnpm --filter @aios/skills test`, `RTK_DISABLED=1 pnpm --filter @aios/server test`, `pnpm --filter @aios/web test`, the web e2e, the desktop e2e, and `node deploy/chart/check.mjs`. Record the counts and any failure with its cause in `budgets.md`.
- [ ] **Step 2: Write the record.** Each statement says how it is known: checked here, from review, inferred from a named document, or not run. Carry "What is not closed" and "Not covered" into the spec's "Open and unverified". The note beside the "Owner decisions" row records a decision the owner already made and reopens nothing. Correct the skeleton's two errors where the spec or the umbrella repeats them: the empty alert, and the "0.0197 dollars" figure whose source is unknown.
- [ ] **Step 3: Correct this plan** wherever the build departed from it, each correction beginning "Corrected after the build", and list every call the build made.
- [ ] **Step 4: Move the plan and the skeleton, and commit.**

**Corrected after the build.** Task 11 did not edit `.claude/rules/server.md` (C3). The lead had added rows for Tasks 4, 5a, 5b, 6, 7 and 9, and Task 11's report proposes the rest. `deploy/README.md` already said that five of six plans are built, from Task 9, so only its two paths to this plan changed. The skeleton's two errors, the empty alert and the "0.0197 dollars" figure, are repeated in neither the spec nor the umbrella (checked here with `grep`), so nothing was corrected there. The skeleton itself is kept as it was written.

## Done when

- A person at their limit is refused a new run, and a run in progress stops within one model turn of crossing it, tested with the fake model reporting known usage: "a turn that crosses the limit ends with LIMIT before its next model request" and "a person at their limit is refused a new question, and no sandbox starts", on both engines, and in a browser "a person at their limit is stopped within one model turn and refused a new question".
- An administrator's usage page matches the sum of the recorded runs: "the usage page's numbers are the sum of the recorded rows" on both engines, and "the usage page shows what the recorded answers cost" in a browser.
- The count is not the sandbox's own: "a finished answer's tokens are recorded for the person and the run, at the price of the model the answer names", which reads the model's bytes outside any sandbox.
- The key is not in the sandbox and the meter is not a relay: "the process is given four variables, no key and no server path", "any path or method but the two is refused" and "the model gets the organization's key and only the listed headers".
- A hostile sender cannot pass the cap, race the check or make a cut answer cheap: "ten requests sent in the same tick: the model sees two", "a request that arrives while the last answer's row is being written waits for it" on PostgreSQL, "a cut stream is charged for the time it ran, however little it carried" and "three estimated answers close the turn".
- A limit set, changed and reached are each in the audit log: "setting, changing and removing a limit each write one audit row with before and after" and "reaching the limit writes one budget.reached row, at the crossing and not again".
- On a real sandbox the token and the stream pass OpenShell to the meter: Task 10's six tests, on the Mac and in job `assistant-sandbox`.
- The whole suite passes on both engines, with typecheck, lint and the chart's check.

**Corrected after the build.** Where each line stood on 2026-12-06 at `57f6c56`. "Checked here" means Task 11's whole-suite run, whose table is in `docs/superpowers/research/phase-5/budgets.md`, "The whole suite".

- Line 1: holds. The two server tests passed on both engines, and the browser test passed on both (checked here).
- Line 2: holds. Checked here, on both engines and in a browser on both.
- Line 3: holds (checked here).
- Line 4: holds (checked here). The first test also looks for both keys, by C9.
- Line 5: holds, with one flaw in a test that is not on the line. The four named tests passed in every run, read from a reporter that names only failures. `a stopped turn is still charged for the answer it cut` failed once in four whole server runs, because it stops the turn before the meter has read `message_start` (inferred, in the same record). After the branch review the test asserts one estimated row with a cost above 0 and no longer pins the amount, so either order passes.
- Line 6: holds (checked here).
- Line 7: holds on the Mac, and is not run in CI yet. The six tests passed in runs 2 to 4 on OpenShell 0.1.11's VM driver (from the same record, not run again here). Job `assistant-sandbox` runs them at the branch's last push.
- Line 8: holds on the fourth try. The server suite passed whole once in four runs on a busy machine. The 13 failures of the other three were on PostgreSQL, 12 of them timeouts in files this plan did not change, and every failing file passed alone. The web unit suite passed on its second run, after one chance failure in a phase 4 test. Core, skills, both browser suites on both engines, the desktop suites, the chart's check, typecheck and lint each passed once (checked here).

## Not covered

- A real model and a real bill. No test shows a provider's `usage` frames, that the header list and `BETAS` are enough for a real provider, or that a month's rows equal the provider's invoice. `BETAS` is what `claude` sends for each shipped model name against a fake. A real model, or a model name that is not on the shipped list, may draw a value that is then dropped, and the count in the log is the sign. Settled by one answer against a real credential with the log read after, then a month's comparison with the provider's cost report.
- What the provider bills for hidden thinking, a large server-tool answer and a dropped non-streamed request. The estimate rules rest on the attacker's review and one line of the extended-thinking page. A real key settles each.
- Kubernetes. The chart's meter values are rendered and never run. How OpenShell's supervisor trusts the meter's certificate is not known. Plan 6's kind job is the first run.
- The compose stack with the assistant on. Not run, as for plans 1 to 4.
- That OpenShell passes each chunk of a stream as it arrives. The prototype measured it once. Task 10 shows that an answer with a five-second pause completes and that a stop closes the request at the model.
- Side calls under `query()`. If Claude Code makes them, each is forwarded and recorded like any request. How many there are in a real turn is not measured.
- Tokens the provider reports outside `usage`, and Priority Tier ("What is not closed").
- More than one server process. The live turns are in one process's memory, so a meter in another process would refuse a turn's token. This plan assumes one process, as plans 1 to 4 did for the pool.
- Whether Claude Code ever has more than two requests in flight in an ordinary turn. If it does, the third waits a second and is sent again, and nothing here counts how often.
- How often an honest turn has three cut answers. If a deployment's link to the model drops streams, turns end with `MODEL` and the log line says why.
- The meter under load. The prototype measured about 0.12 ms on loopback with no database read. The read and the write per request are not measured, nor is the listener at its 256 connections.
- That a refused sender always reads its refusal. The body is read before the socket closes for that reason, and no test resets a connection to see what `claude` does.
- A server restart during an answer. The answer is cut, as before. The request in flight at the model is charged only if the meter settled it before the process ended.
- A person whose limit an administrator lowers below what they have spent. They are refused at their next request, and no `budget.reached` row is written (call 13).
- The Usage page read aloud with a screen reader. axe is run.
- The Usage page with thousands of people. It lists every member on one page.

**Corrected after the build.** Three lines above changed, and the rest stand. "A tool turn of several requests refused partway" is no longer open: it ran on both sandboxes. "That OpenShell passes each chunk of a stream as it arrives" is as the line says, and Task 10 ran: a 5-second pause completed and a stop closed the request at the model, on the VM driver. "A real model and a real bill" gained one fact: `claude` 2.1.334 sent eight `anthropic-beta` values against the fake, and none was dropped for any shipped model name. Every line is carried into the spec, "Open and unverified", "From phase 5's budgets build", with the minors the tasks' reviews deferred.

## Self-review

Run on 2026-12-05 by the drafting agent against the skeleton, the two decisions and the research record, and again by the revising agent after the three reviews were applied.

- **Coverage.** Usage per person and per run: Tasks 1 and 4. The price table and unknown models: Task 1. The default limit and a person's own: Tasks 1 and 7. The meter and its refusals: Task 4. The key's move, the profile, the chart and TLS: Tasks 2, 5a and 9. `LIMIT` and `ASSISTANT_LIMIT`, with copy and the skeleton's empty alert: Tasks 5b and 6. The run timeout against a dead meter: call 16 and Task 5b. `maxBudgetUsd`: call 15, left out. The administrator's page and a person's own usage: Tasks 6 and 7. The audit events: Tasks 1 and 7. The fake's usage: Task 2. The real sandbox: Tasks 5a and 10. Standalone: "The desktop app". The decision log's "the meter must refuse every path but model calls, any token that is missing, ended or reused, and any upstream named by the request": Task 4's first three checks and "The path".
- **Review findings.** The attacker's four high and five medium findings each have a rule in Task 4 or Task 5a and a test that fails without it: the slot, the wait, the floor and the three-estimate close, the path, the unreadable answer, the beta list, the bounded listener, the three rewritten tests, and the `""` row for an abandoned request. The builder's blockers: the kit's own meter and every caller (Task 5a's table), the split into 5a and 5b, the e2e settings in Task 2, the listen host, the run id, the timer's floor and the failing-insert recipe. The fact-check's corrections are in "Checked for this plan", calls 6, 11, 12, 19, 23 and 24, and Tasks 2, 7, 9 and 11.
- **Step scan.** Each test is a name and its assertions with the plan's values. Each code step names its file and signature. Three steps decide by a run and say so: Task 5a's Step 5 fills `BETAS` from a capture, Task 5b's Step 6 says what to do if the bundled `claude` asks again after a `403`, and Task 10's Step 3 lists what each failure means.
- **Names.** `Served`, `Tokens`, `Rates`, `Price`, `Standing`, `Meter`, `MeterTurn`, `TURN_HEADER`, `BETAS`, `MAX_ESTIMATED`, `CUT_TOKENS_PER_SECOND`, `testMeter`, `TEST_METER_KEY` and `assistantUpstream` are each defined in one task's Interfaces and used under that name after. `open` takes the user id and `onLimit` in Tasks 4, 5a and 5b. `listen` takes the port, then the host, then TLS in Tasks 4 and 5a. `createMeter` takes no `model`: nothing is priced at the deployment's model any more.
- **Review Focus.** Seven inputs, each with a test in the task named. The hostile inputs the attacker's review found are in "Done when", not there: a person does not meet them.
- **A gap left open on purpose.** Task 9's guide and chart name a certificate OpenShell must trust and cannot say how. The owner left it to plan 6 ("Answered by the owner", item 3), and it is in "Not covered".
- **Proportion.** The plan is several times the skeleton's length, as plan 4's was (936 lines), and the reviews added to it. Its code blocks are two SQL blocks and signatures. No function body is written out.
