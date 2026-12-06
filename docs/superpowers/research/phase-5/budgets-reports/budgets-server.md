# Phase 5 plan 5 (budgets and usage): server and web code as it stands

Goal: know what the server and the page do today, so the plan for budgets is written on facts.

Repo `/Users/jason/dev/AI-OS-MutliUser`. HEAD is `a1ab43e` (branch `docs-sandbox-ci-times`), one commit above `main` `71a9d25`. That commit changes one line of `docs/superpowers/research/phase-5/skills.md` (read, `git diff --stat main HEAD`), so the code is main's.

Labels: **read** = I opened it. **measured** = I ran it. **inferred** = reasoned, not checked.

The measurements come from two scripts I wrote outside the repo: `/private/tmp/claude-501/s/462415502413/scratchpad/proto/usage.mjs` and `/private/tmp/claude-501/s/462415502413/scratchpad/proto/usage2.mjs`. Each runs the bundled `claude` 0.3.334 (`claude -p --output-format stream-json`) against a local fake Messages API that reports token counts I chose. They drive the CLI directly, not `query()`. That `query()` hands the same lines to the server is inferred.

## 1. Where the stream is read, and what is kept

- **read** One place reads it: the `for await (const m of query(...))` loop, `apps/server/src/assistant/turn.ts:377-481`. `runTurn` is called only from `events` in `apps/server/src/assistant/pool.ts:308`.
- **read** What the loop looks at:
  - `system`/`init`: sets `started` only (`turn.ts:440`).
  - `assistant`: text blocks become `text` events, `tool_use` blocks named `Skill` are tracked (`turn.ts:441-452`). `m.message.usage`, `m.message.id`, `m.message.model` are not read.
  - `user`: `tool_result` blocks of tracked `Skill` calls, which write `skill.run` (`turn.ts:453-473`).
  - `result`: `subtype`, `is_error`, `session_id`, `num_turns` (`turn.ts:474-479`). `total_cost_usd`, `usage`, `modelUsage`, `duration_ms`, `duration_api_ms`, `stop_reason`, `permission_denials` are dropped.
  - Every other message type is ignored. `includePartialMessages` is not set, so no `stream_event` arrives.
- **read** Any non-success result becomes `{type:"error", code:"MODEL"}` (`turn.ts:476-478`). That covers `error_max_turns` and would cover `error_max_budget_usd`.
- **read** SDK version: `"@anthropic-ai/claude-agent-sdk": "0.3.334"` exact, `apps/server/package.json:27`; lockfile `pnpm-lock.yaml:468`. Types at `node_modules/.pnpm/@anthropic-ai+claude-agent-sdk@0.3.334_@anthropic-ai+sdk@1.16.0_zod@4.6.7__@modelcontex_90ecce51bd1edde8a839493391dfe733/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (below `sdk.d.ts`).
- **read** What `sdk.d.ts` says:
  - `SDKResultSuccess` `:6535-6650`, `SDKResultError` `:6445-6470`. Error subtypes: `error_during_execution | error_max_turns | error_max_budget_usd | error_max_structured_output_retries` (`:6447`).
  - `total_cost_usd: number` (`:6456`, `:6636`): cumulative estimate for the `query()` call, "An estimate, not a billing statement". A resumed session "continues from the total its transcript saved ... so the first result already carries the earlier turns" (`:6454`).
  - `usage: NonNullableUsage` (`:6458-6460`): "MAIN AGENT LOOP ONLY ... Prefer modelUsage for token/cost accounting".
  - `modelUsage: Record<string, ModelUsage>` (`:6462-6464`): every model call in the query pipeline, cumulative, also carried across a resume. `ModelUsage` (`:1576-1608`): `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `costUSD`, `canonicalModel?`, `provider?`, `costBasis?: 'list' | 'managed' | 'unknown'`. `'unknown'` means no price matched and "costUSD is a guess at the default model's rate" (`:1606`).
  - `num_turns: number` (`:6451`, `:6630`).
  - `SDKAssistantMessage` (`:4008-4011`): one message per finished content block; on those "message.usage is not final — the turn's stop reason and total usage arrive on the result message".
  - `Options.maxBudgetUsd?: number` (`:2083-2087`): the query stops when exceeded, with an `error_max_budget_usd` result. `Options.includePartialMessages` (`:2017`) turns on `stream_event` (`:6243`), which carries the raw `message_start` and `message_delta`.
  - Managed-settings `modelPricing` (`:7927`) reprices every figure, `total_cost_usd` and `maxBudgetUsd` included, at an organization's own rates. "Only honored from managed settings" or a host application that manages the provider.
- **measured** (`usage.mjs`, `usage2.mjs`):
  - Tokens in the result equal what the model's responses reported. Run A: responses of 1000/200 and 2000/300 tokens gave `usage` 3000 in, 500 out, and the same in `modelUsage`.
  - **A resume carries the conversation's total.** Run B resumed A with one 4000/100 response: `usage` was 4000/100 (this turn), `modelUsage` was 7000/600 and `total_cost_usd` 0.04 (A's 0.022 plus this turn's 0.018). The server resumes every later turn of a chat (`turn.ts:435`), so summing `total_cost_usd` across turns counts earlier turns again. A turn's cost is this result's total minus the last total of the same conversation, or it is computed from `usage`.
  - Per-message usage is half there. Each `assistant` message had the right `input_tokens` and `output_tokens: 1`, the placeholder from `message_start`. With `--include-partial-messages`, a `stream_event` `message_delta` carried the real output count (222) and arrived after the `assistant` message.
  - Price depends on the model's name. `claude-sonnet-4-5`: `costBasis: "list"`, 3000 in + 500 out = 0.0165. `claude-test`: `costBasis: "unknown"`, same tokens = 0.022. The tests use `claude-test` (`apps/server/src/assistant/turn.test.ts:90`) and `e2e-model` (`apps/web/e2e/global-setup.ts:41`), so dollars in tests come from Claude Code's fallback rate and can move with an SDK bump. Token counts cannot.
  - No side call was made in `-p` mode. Under `query()` there are side calls (the fake's own comment, `apps/server/src/testing/model.ts:99-104`); whether they show in `modelUsage` under a second model key was not measured.
- Not found: the "0.0197 dollars over four turns" the skeleton cites. `grep -i "0.0197\|total_cost\|cost_usd"` over `docs/superpowers/research/phase-5/` finds only `scripts/run.mjs:97`, which prints the cost, and `model-and-mocks.md:17`, which says the docs say not to bill end users from it.

## 2. How a run ends, and where to stop one at a limit

**read** Every ending goes through `end()` in `turn.ts:169-178`, which emits exactly one `done` or `error`. An `error` also aborts `kill`, which kills the sandboxed process at once (`turn.ts:173-174`, `:388`).

| Ending | Where | Code the page gets |
|---|---|---|
| Time limit | `createBudget(cfg.turnSeconds*1000, () => stop("TIMEOUT"))`, `turn.ts:183`; paused while an approval waits, `turn.ts:325`, `:336`; clock in `approval.ts:148-180` | `TIMEOUT` |
| 20 model steps | `maxTurns: 20`, `turn.ts:437`; the SDK returns `error_max_turns`, mapped at `turn.ts:476-478` | `MODEL` |
| Stop by the person | `DELETE /api/assistant/run` → `pool.stopRun`, `routes/assistant.ts:200-203`, `pool.ts:590-592`; ending a chat, `pool.ts:567-573` | `STOPPED` |
| Access change | `onAccessChange: revokeAssistant(...)`, `main.ts:58`, fired at `auth/auth.ts:995` → `pool.revoke`, `pool.ts:575-579` | `STOPPED`, chats removed |
| Session or user dropped, key gone | `stopSession` `pool.ts:605-610`, `stopUser` `:599-603`, `checkKey` `:594-597`, `sweep` `:612-619`, all through `drop` `:167-203` | `STOPPED` |
| Skill changed | `skillChanged`, `pool.ts:621-629`: aborts `run.abort`, sandbox kept unless the skill had loaded | `STOPPED` |
| Model or sandbox failure | `turn.ts:485`; skills not read or placed, `pool.ts:276-277`, `:303-304` | `MODEL` / `SANDBOX` |

All the pool's stops are one mechanism: `run.abort.abort()` → `signal` → `onAbort` → `stop("STOPPED")` (`turn.ts:184-186`). `stop` takes only `"STOPPED" | "TIMEOUT"` (`turn.ts:179`).

**read, and it matters:** a run that ends in `STOPPED` or `TIMEOUT` never yields a result message. `end()` sets `ended` and kills the process, so the server has no usage for that run today, and with usage read only from the result it would record zero for a run that spent. The pool's `finish` writes `turns: 0` for those (`pool.ts:260`, `:328`).

Is there a point between model steps where the server sees usage before the next request?

- **read** For note tools, yes. They run in the server's process: `noteServer` is an SDK MCP server (`turn.ts:412-432`), and each call passes `gate` (`canUseTool`, `turn.ts:292-354`) and `admit`/`onCall` (`turn.ts:416-423`). The model's next request waits on the tool's answer. **inferred:** the `assistant` message of that step is on the same pipe ahead of the tool call, so the loop has seen its `input_tokens` by then. Its final output count is not there without partial messages (measured above).
- **inferred** For a `Skill` call, no. `Skill` is Claude Code's own tool and runs in the sandbox. `gate` would refuse it (`offered` leaves it out, `turn.ts:199`, `:298-306`) and the skills tests pass, so `canUseTool` is not asked for it. The server only watches those messages go by.
- A step with no tool call is the last step: the run ends by itself.

Three hooks, smallest first:

1. **`maxBudgetUsd: <what the person has left>`** in the options at `turn.ts:379-438`. **measured:** with a budget of 0.001 and a first response costing 0.006, the process stopped after that response and before the next request (the fake saw one request), with `subtype: "error_max_budget_usd"`, `total_cost_usd: 0.006` and a full `modelUsage` (its `usage` was zeroed). That is "within one model turn" for one option and one new mapping at `turn.ts:474-479`. **measured:** on a resume it counts only this call's spend (a resume with budget 0.01 on a conversation already at 0.0165 ran to the end). Limits: dollars only, and it is the sandboxed process that enforces and reports it.
2. **Count in the loop and call a new `stop("LIMIT")`.** Add each step's usage at the `assistant` branch (`turn.ts:441`), or at `message_delta` with `includePartialMessages: true`, and stop when over. It kills the process at once and works in tokens or dollars. It is also the only way to have a number for a run that ends `STOPPED` or `TIMEOUT`. Widen `stop`'s type and the `error` code union (`turn.ts:81`, `:179`).
3. **Refuse in `admit`** (`turn.ts:423`) when over: a sure point before the next request, for note-tool steps only.

`skillChanged` is the model for "abort one run, keep the sandbox": for a limit, a `pool.limitReached(userId)` like `stopRun` (`pool.ts:590-592`) would do it, but the ending would read `STOPPED` unless the reason is passed down. Stopping inside `runTurn` (hook 1 or 2) needs no pool change.

One run per person: `begin` throws `BusyError` when `p.run` is set (`pool.ts:368`). So a person's tally has one writer at a time.

## 3. Refusals and endings as the page sees them

- **read** A refusal to start: `pool.start` throws, and the route maps the error class to an `HttpError` through `REFUSALS`, `apps/server/src/http/routes/assistant.ts:44-63`: `ASSISTANT_BUSY` 409, `CONVERSATION_FULL` 409, `CONVERSATION_GONE` 410, `ASSISTANT_FULL` 503, `ASSISTANT_SANDBOX` 503. The route is `POST /api/assistant/turns`, `:112-133`.
- **read** The page maps the code to a sentence in `REFUSED`, `apps/web/src/assistant/Chat.tsx:76-81`, used at `:405-407`. An unknown code falls to `failure(e)` → `OTHER_FAILURE` ("That did not work. Try again."), `Chat.tsx:91-94`, `apps/web/src/copy.ts:214`. 410 is handled apart (`Chat.tsx:87`, `:402-403`).
- **read** An ending: the `error` event's codes are `MODEL | SANDBOX | STOPPED | TIMEOUT`, declared in `turn.ts:81` and again in `apps/web/src/assistant/api.ts:47`. Sentences are `ANSWER_ENDED`, `copy.ts:206-211`, rendered at `Chat.tsx:211-215` as `ANSWER_ENDED[e.code]`.
- **read** A correction to the skeleton: an unknown **ending** code does not show "That did not work". `ANSWER_ENDED[e.code]` is `undefined` for a code not in the map, so the alert paragraph renders empty. Only an unknown **refusal** code gets the fallback. A page loaded before the server is updated would show an empty alert for `LIMIT`.
- **read** `begin` is synchronous by design ("every refusal, then the record and the run", `pool.ts:350-354`) and `pool.start` returns at once. A limit check that reads the database is async, so it belongs in the route before `pool.start`, where `told(...)` is already awaited (`routes/assistant.ts:117-121`), or the pool must hold a tally in memory, which a restart or a dropped `Person` loses.

What a LIMIT refusal touches: a new error or a direct `HttpError` in `routes/assistant.ts` (429 or 402 with a code such as `ASSISTANT_LIMIT`), one line in `REFUSED` (`Chat.tsx:76`), one sentence in `copy.ts`, `routes/assistant.test.ts`, and a browser test in `apps/web/e2e/assistant.spec.ts`.

What a LIMIT ending touches: the union at `turn.ts:81` and `api.ts:47`, `stop`'s type or the result mapping in `turn.ts`, `Outcome` in `pool.ts:135` (derived, follows), `ANSWER_ENDED` in `copy.ts:206` (typed `as const`, so the compiler finds the gap), and tests in `turn.test.ts`, `pool.test.ts`, `chats.test.ts`. `chats.ts` stores the ending as it comes (`chats.ts:196-204`). The desktop app's connect mode shows the same web page (skeleton, plan 3), so it has no copy of its own: `grep` for `ANSWER_ENDED|TIMEOUT` under `apps/desktop/src` finds nothing.

## 4. Audit rows, an admin page, config, migrations

- **read** `assistant.turn` is written once per turn in `finish`, `pool.ts:227-245`: `data: { turns, tools, refused, outcome, personal }`, `actorId` the person. `turns` is the SDK's `num_turns` and stays 0 unless the run ended `done` (`pool.ts:326-329`). A run never iterated writes zeros and `STOPPED` (`pool.ts:248-249`).
- **read** `skill.run` is written in `turn.ts:466-472`: `data: { name, version, sha256 }`.
- **read** Both go through `deps.audit(...).catch(() => deps.log("assistant: audit row not written"))`. A failed write is logged and the row is lost.
- **read** The audit log: `app.audit_log (seq, at, type, actor_id, subject_id, data jsonb, prev_hash, hash)`, `packages/core/src/db/migrations/0004_audit_log.ts:8-17`. Hash-chained, one writer at a time behind an advisory lock (`packages/core/src/audit/audit.ts:185`). No index on `type`, `at` or `actor_id`. Read policy: owner or admin, or a team member for rows with `data.teamId` (`0004:24-26`). Types are a closed list, `audit.ts:5-56`; the Audit page labels each in `apps/web/src/pages/Audit.tsx:54-62` and shows only whitelisted data keys (`Audit.tsx:66-90`), so `turns`, `tools` and `outcome` are not shown today.
- Summing from audit rows:
  - An admin can: `select actor_id, sum((data->>'x')::numeric) ... where type = 'assistant.turn' and at >= ... group by actor_id` runs on both engines (**inferred**, PGlite is PostgreSQL; not run). It is a scan of the whole log with no index.
  - A member cannot read their own rows (`audit_read`), so the limit check for a member cannot read the audit log through `withUser`. It would need `withSystem` or a definer function.
  - The row is best-effort. A limit that rests on a row that may not be written undercounts.
  - So a small table of its own, for example `app.assistant_usage`, fits both the check and the page: own-row read for the person, all rows for owner and admin, insert by the server. The audit row can carry the same numbers for the record. "The page matches the sum of the recorded runs" is then one table summed two ways.
- **read** Migrations: the latest is `0012_skills`, `packages/core/src/db/migrate.ts:36`. The next is `0013`. The shape to copy is `packages/core/src/db/migrations/0011_assistant_notice.ts`: table, `enable` and `force row level security`, policies on `app.current_user_id()`, grant to `aios_app`. A new table must be added to `appGrants` in `packages/core/src/db/catalog.test.ts:31-47` and to `packages/core/src/db/schema.ts`, or `catalogSuite` fails. `0011` also adds its table to `app.purge_personal`; whether a purged person's usage rows stay is a call for the plan.
- **read** Admin pages: routes under `/api/admin/*` get `requireFreshSession(deps), requireAdmin` from one `.use` (`apps/server/src/http/routes/admin.ts:60`). Guards are in `apps/server/src/http/session.ts:99-122` (`requireMember`, `requireFreshSession`, `requireOwner`, `requireAdmin`, `requireWriter`). A change with an audit row uses `audited(deps, actor, type, fn, data)`, `apps/server/src/http/routes/personal.ts:235`, used by the notice route (`routes/assistant.ts:103-109`). Pages are `apps/web/src/pages/*.tsx`, registered in `apps/web/src/main.tsx:61-65`, linked in `apps/web/src/pages/Shell.tsx:117-132`, sentences in `copy.ts`. `Members.tsx` and `Audit.tsx` are the nearest to copy.
- **read** Settings: there is no settings table. The tables `aios_app` holds are listed at `catalog.test.ts:31-47`, none of them general. Every assistant setting is an environment variable parsed by `parseAssistant`, `packages/core/src/config/assistant.ts:42-104`, with the `seconds(min, max, fallback)` helper at `:39-40`, documented in the table at `deploy/README.md:487-490`. "A default an administrator sets" is one more `ASSISTANT_*` variable for nothing new, or a table if it must change without a restart. The per-person override needs a table either way.
- **read** New audit types (limit set, changed, reached) go in `AUDIT_TYPES` (`audit.ts:5-56`) and `Audit.tsx:54-62`.

## 5. The fake model

- **read** It is a real HTTP server speaking the Messages API as server-sent events, `apps/server/src/testing/model.ts`. The tests run the real bundled `claude` against it (`apps/server/src/testing/assistant.ts:33-140`, `turn.test.ts:39-40`). The browser tests script it over `POST /script` (`apps/server/src/testing/e2e-assistant.ts:16-21`, `apps/web/e2e/fixtures.ts:56-64`).
- **read** It reports fixed usage today: `usage: { input_tokens: 1, output_tokens: 1 }` in `message_start` (`model.ts:46`) and `usage: { output_tokens: 1 }` in `message_delta` (`model.ts:83`). `FakeTurn` (`model.ts:7-11`) has no usage field.
- **measured** `claude` passes a fake's numbers through exactly (section 1). So the change is small: an optional `usage` on the `tool` and `text` variants of `FakeTurn`, used in `messageStart` and the `message_delta` of `answer`. The `/script` endpoint passes the JSON through unchanged, so the browser tests get it with no further change. Side calls answer through the same `answer` (`model.ts:126-129`) and would count 1/1 each.
- For "tested with the fake model reporting known usage": assert on tokens. Dollars for `claude-test` and `e2e-model` are priced at Claude Code's fallback rate (`costBasis: "unknown"`, measured), which the server does not control.

## 6. Is the server in the path of the model request?

No.

- **read** The server only sets where the sandboxed process sends: `ANTHROPIC_BASE_URL: cfg.modelBaseUrl` in the process's env when configured (`turn.ts:189-195`), else Anthropic's API. It then reads the process's stdout through the SDK (`SandboxedClaude`, `turn.ts:111-132`).
- **read** `ASSISTANT_MODEL_BASE_URL` must be an `https` origin with no path (`isOrigin`, `config/assistant.ts:33-37`, `:50`). The key is held by the OpenShell provider named by `ASSISTANT_PROVIDER` and attached to the sandbox (`apps/server/src/assistant/openshell.ts:102-106`). It goes only to the host the provider's profile names (`deploy/README.md:560`).
- **read** The only other thing the server gets about model traffic is OpenShell's log of the sandbox's requests: host, port, path and allowed/denied counts per destination, written as `assistant.network` rows (`apps/server/src/assistant/network.ts:1-21`, `pool.ts:154-161`). No tokens and no bodies. Lines arrive about four seconds late (`network.ts:24-25`).
- **inferred** That log is the one count that does not come from the sandboxed process: allowed requests to `/v1/messages` per run could be checked against the steps the process reports. It is a cross-check, not a meter.
- **inferred** A metering proxy of our own would be a new `https` origin the sandbox can reach, named in the provider's profile, and the server would need a way to tell which person a request belongs to. Nothing in the code does any of that today.

## What I did not check

- `query()` against the fake: the measurements used the CLI's `-p` mode.
- Whether side calls under `query()` appear in `modelUsage`, and under which model key.
- The order of `message_delta` and the tool call on the pipe, which decides whether hook 2 can have a step's output count before the next request.
- The SQL sum over `audit_log` on PGlite.
- The desktop app's standalone mode.
