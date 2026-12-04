# Phase 5, plan 1: Session core — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Built on 2026-12-04, in pull request 39. Approved by the owner the same day and built task by task, each with its own review, then one whole-branch review. What building changed is written into the calls and tasks below, and the runs are in `docs/superpowers/research/phase-5/session-core.md`. Before it was built it was reviewed once by three reviewers: a fact-check against the code and the installed SDK types, an attacker's reading, and a check that each task can be built from its text. What they found is listed under "Review of 2026-12-04".

**Goal:** A signed-in member sends a question to the server and gets an answer streamed back from a Claude model that runs in a sandbox of their own, can read the organization's and their teams' notes through the policy layer, and can reach nothing else.

**Architecture:** The server runs the Claude Agent SDK in its own process, one run at a time per person. The SDK's `claude` process is started inside a sandbox through one small interface (`SandboxRuntime`), whose production implementation is OpenShell. The model credential lives in OpenShell and never in our server or the sandbox. Note tools run in the server's process as an in-process MCP server and call the same handlers the connector uses, so the sandbox needs no network path to the notes. There is no UI in this plan: the deliverable is an HTTP API that streams server-sent events.

**Tech Stack:** TypeScript as phases 1 to 4. New server dependencies, pinned exactly: `@anthropic-ai/claude-agent-sdk` 0.3.334, its two peers `@modelcontextprotocol/sdk` (1.x) and `@anthropic-ai/sdk`, and `@ai-openshell/sdk` 0.1.11. The Agent SDK brings the `claude` binary for the host's platform as an optional package of about 400 MB. OpenShell 0.1.11. Claude Code 2.1.334 in the sandbox image, the version the SDK bundles. Hono's `streamSSE` for the stream. PostgreSQL and PGlite, no migration.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", the whole "Owner decisions" table, "### Scopes and who may do what", "### Enforcement" and "### Assistant" before any task. The "Owner decisions" table is settled.

**Skeleton:** `docs/superpowers/plans/phase-5-assistant.skeleton.md`. Phase 5 is six plans and this is the first. Plans 2 to 6 each have a skeleton beside it.

**Research:** in `docs/superpowers/research/phase-5/`: `prototypes.md` (the four prototypes, run 2026-12-04), `model-and-mocks.md` (model access and test fakes, same day) and `scripts/`. `scripts/run.mjs` and `scripts/spawn.mjs` are the working shape of Tasks 5 and 7. They are throwaway: copy the shape, not the code.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## What this plan leaves out, on purpose

Each line is another plan's work. An implementer who finds one of these missing has found nothing wrong.

- **Personal notes and all writes.** The assistant's tools here are `list_notes`, `read_note` and `search_notes` on organization and team notes only. Plan 2 adds personal notes and writes together with the rules that make them safe.
- **Built-in tools.** No Bash, no file tools, no web tools, no skills. Plans 2 and 4.
- **Any screen.** Plan 3. An error's `message` here is for a developer, as the existing routes' are. The sentences a person reads are plan 3's and the owner's.
- **Stored conversations.** A conversation lives in its sandbox and ends with it. Plan 3 decides storage.
- **An audit row per tool call, and any record of network requests.** Plan 2, with the rules that need them. Here a turn writes one row with counts.
- **Spending limits and rate limits.** Plan 5. The run's turn count is recorded. Its cost is not, because the SDK's figure is a client-side estimate. Until plan 5, nothing bounds what a member spends on the organization's credential except the deadline on a turn. The guide says so.
- **Installing OpenShell, the Helm chart, standalone mode, Bedrock, Vertex, Foundry.** Plan 6. Here an operator points the server at a gateway they run.

## Why this plan is safe to merge before plan 2

The third anti-goal is an assistant that a planted instruction can use to move one person's private notes somewhere others can read. Four things hold here, each with a test:

1. **Nothing personal is readable.** The run's actor has two scopes, read on organization notes and read on team notes (Task 4).
2. **Nothing is writable and nothing runs.** The session has no built-in tool. The tool set is checked as an exact list, and a callback on the server refuses any tool but the three note tools (Task 5).
3. **The sandbox reaches the model's host only** (Task 8).
4. **A conversation does not outlive the access it was read under.** A sandbox is tied to its person's role and teams. When either changes, the sandbox and its conversations are gone (Task 6).

What a team note says does reach the model's endpoint, and whoever runs that endpoint can read it. The spec accepts this and the guide states it (Task 10).

## Checked for this plan (2026-12-04)

Read at commit `4b9c57b`. "Author" means the plan's author read or ran it. "Reviewer" means the fact-check reviewer read or ran it too. "Agent" means a research agent did and the author did not.

| Fact | Where |
|---|---|
| The Agent SDK's `spawnClaudeCodeProcess(options: SpawnOptions): SpawnedProcess` is synchronous. `SpawnedProcess` needs `stdin`, `stdout`, `killed`, `exitCode`, `kill(signal): boolean`, and `on`, `once` and `off` for the `exit` and `error` events | `sdk.d.ts` of 0.3.334, `:10631-10676` (author, reviewer) |
| `tools: []` turns the built-in tools off. `allowedTools` lists tools that run without a permission prompt. It does not restrict which tools exist | `sdk.d.ts:48`, `:1730-1736` (reviewer, author) |
| An in-process MCP server is `McpSdkServerConfigWithInstance`, made by `createSdkMcpServer`. Its `instance` is an `McpServer` of `@modelcontextprotocol/sdk` 1.x, which is not the repo's `@modelcontextprotocol/server` 2.4.0. The SDK's peers are `@anthropic-ai/sdk` >=0.93.0, `@modelcontextprotocol/sdk` ^1.29.0 and `zod` ^4 | `sdk.d.ts:8`, `:677`, `:1320-1350`; the SDK's `package.json` (reviewer, author) |
| The Agent SDK ships the `claude` binary, 2.1.334, in an optional package per platform, for example `@anthropic-ai/claude-agent-sdk-darwin-arm64/claude` | the SDK's `package.json` and the installed folder (reviewer, author) |
| The npm package `@anthropic-ai/claude-code` fills its binary in an install script, and this repo gates install scripts with `allowBuilds` | `npm view`; `pnpm-workspace.yaml:8` (reviewer) |
| OpenShell's `client.sandbox` has `create({ name, image })`, `waitReady(name, secs)`, `attachProvider`, `execInteractive`, `delete(name, { allowMissing })` and `waitDeleted`. `OpenShellClient.connect` takes `gateway`, `caCert`, `clientCert`, `clientKey` as Buffers | `@ai-openshell/sdk` 0.1.11 `client.d.ts:36`, `:1403-1444` (author, reviewer) |
| `execInteractive(name, command, { tty: false, workdir, environment, noLoginShell, signal })` ran a whole session. The prototypes called `create`, `attachProvider`, `waitReady` and `delete` through OpenShell's command-line tool, never through the SDK | `research/phase-5/scripts/run.mjs` (author, ran it) |
| A sandbox reaches no host until a provider is attached, and then only the profile's host, for the binaries the profile names. The sandbox holds a placeholder for the key | `prototypes.md` (author, ran it) |
| An in-process SDK MCP tool on the host is called by the sandboxed `claude` over the session's own stream | `research/phase-5/scripts/notes-through-policy.test.ts.txt` (author, ran it, PGlite) |
| Through the Agent SDK, one turn with one tool call makes one `HEAD /api/hello` and three `POST /v1/messages?beta=true`: a side call that offers 0 tools, the main call, and the call that carries the tool result. With default options the main call offers 12 built-in tools, and the MCP tool is deferred behind `ToolSearch` | `research/phase-5/scripts/mock-survey.mjs` (agent, and run again by the author, macOS, one run) |
| The connector's tools are registered by `registerTools(server, deps, actor)`. Each handler is wrapped by `tool(deps, name, input, fn)`. `canRead` requires `actor.scopes` to hold the scope's read scope: `notes:org:read` or `notes:team:read`. `advertised` is private to the file. `listInput` uses `.refine`, so it has no `.shape` | `apps/server/src/connector/tools.ts:59-64`, `:118`, `:198` (author, reviewer) |
| `KeyBus` is `dropSession(sessionId)` and `dropUser(userId)`. One `unlock` object is handed to `createAuth` and to `deps`, and `auth` is built before `deps` | `packages/core/src/keys/unlock-store.ts:2-5`; `apps/server/src/main.ts:39-44` (author, reviewer) |
| `dropUser` is called through `deps.keyBus` on removal (`membership.ts:110`, `:232`) and by the directory (`scim.ts:192`, `:284`), through Better Auth's copy on a password reset, a ban and a deleted user (`auth.ts:395`, `:998`), and directly on `deps.unlock` by purge and key rotation (`routes/admin.ts:197`, `routes/personal.ts:422`). `dropSession` is called when a session ends (`auth.ts:583`) | grep of `apps/server/src` (author) |
| Removing a person from a team writes an audit row and calls neither | `apps/server/src/auth/auth.ts:148-153` (author) |
| The actor is built per request by `requireMember(deps)`. A request that changes state must carry the server's own `Origin`, checked for every route outside `/api/auth/` | `apps/server/src/http/session.ts:99`; `app.ts:84-97` (author) |
| A bad body answers 400 `{ error: { code: "INVALID_INPUT", message: "The input is not valid: <fields>" } }` through `readBody(c, schema)` | `apps/server/src/http/errors.ts:69-89` (author, reviewer) |
| The kit gives `app`, `request(user, method, path, body)` with the user's cookies and the right `Origin`, `log.lines`, `log.text()`, `clock.advance`, `users`, `teams`, `callerOf`. It has no listening server. Its `Overrides` are `config` and `withMail` | `apps/server/src/testing/kit.ts:50-88`, `:469` (author, reviewer) |
| Shutdown is `stop` in `main.ts`. `close.ts` holds no `deps` | `apps/server/src/main.ts:86-94` (author, reviewer) |
| Variables are parsed with `parse(schema, env)` after `readEnv`, which also reads `<NAME>_FILE`. `isLocalhost` is in `config/env.ts` | `packages/core/src/config/config.ts:201-227`, `env.ts:34` (reviewer) |
| `testEnv` throws in CI when its variable is missing, and job `check` runs `pnpm test` with `CI` set and three `TEST_*` variables | `packages/core/src/testing/env.ts:13-17`; `.github/workflows/ci.yml:40-67` (author, reviewer) |
| `vitest.base.ts` sets `hookTimeout` and no `testTimeout` | `vitest.base.ts` (author) |
| With `pnpm --filter <pkg> test -- <path>` vitest ignores the path and runs every file. Without `--` it runs the one file | `vitest list` in `packages/core` (reviewer ran it, author ran it) |
| Audit types are the closed list `AUDIT_TYPES`. A row without `data.teamId` is read by owners and administrators only | `packages/core/src/audit/audit.ts:5-50`, `:91`; `0004_audit_log.ts:24-27` (author, reviewer) |
| Anthropic publishes no mock or test mode for the Agent SDK, and the gateway protocol page says to treat request headers and body fields as open lists | `model-and-mocks.md` (agent, read at source) |
| The SDK's `total_cost_usd` is a client-side estimate, and the docs say not to bill from it | `claude-code__agent-sdk__cost-tracking.md:15-23` (author) |

## Calls made in this plan

The owner did not decide these. Each is open to correction.

1. **The server never holds the model credential.** An operator creates the provider and its profile in OpenShell with OpenShell's own tool, and the server's configuration names that provider.
2. **The assistant is off unless `ASSISTANT_OPENSHELL_URL` is set.** Off, every assistant route answers a member 404, as a route that does not exist. As built, the member check runs first, so a signed-out request gets 401 and a signed-in person with no member row 403, as on the owner and administrator routes.
3. **One sandbox per person, one run at a time per person.** A second request while one runs is refused.
4. **A sandbox is tied to the access it started under:** the person's organization role and their team ids. A turn whose actor differs stops that sandbox and starts a fresh one. This is what ends a conversation when a person leaves a team, which locks nothing today.
5. **A conversation exists only in the sandbox that made it.** A request that names a conversation its sandbox does not hold answers 410. So does one whose sandbox was stopped for any reason.
6. **Locking a person stops their sandbox.** One wrapper around the key bus is built before Better Auth and handed to both, so a removal, a ban, a password reset, a deleted user and a directory deactivation all end the run. `dropSession` ends a run that session started and leaves the sandbox. Purge and key rotation call `deps.unlock` directly and do not pass through the wrapper: they concern the personal space, which this plan cannot read. Plan 2's skeleton records them.
7. **A sandbox stops after 600 seconds idle, at most 4 run at once, and a turn ends after 300 seconds.** All three are settings. A fourth limit is fixed in the code: a turn ends after 20 model turns (`maxTurns`).
8. **The tools are an allowlist at both ends.** `tools: []` removes the built-in tools, a test pins the exact set the model is offered, and a `canUseTool` callback on the server refuses every tool that is not one of the three. `allowedTools` is not set: building Task 5 showed the SDK never calls `canUseTool` for a tool that `allowedTools` names, so with it the server's callback was not in the path of the three note tools.
9. **The sandboxed process gets three variables and nothing from the SDK's own environment:** `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and, when set, `ANTHROPIC_BASE_URL`.
10. **The model endpoint is a setting with a default.** `ASSISTANT_MODEL_BASE_URL` is optional and defaults to Anthropic's API.
11. **Tests use a fake model server, never a real one.** Anthropic promises no stable contract for a fake, so a Claude Code release can change what it sends while the fake still passes. Two guards: the Claude Code version is the one the pinned SDK bundles, and the fake reads only the fields it needs. A scheduled test against a real model would catch drift the fake cannot. It is not in this plan, because there is no credential to run it with.
12. **A test runtime that is not a sandbox.** Most tests run the SDK's bundled `claude` as a child process of the test, through the same `SandboxRuntime` interface. Only Task 8 uses OpenShell.
13. **A sandbox's name mixes in the deployment's public URL,** so two deployments that share a gateway and hold the same user ids, such as a staging copy restored from a backup, never touch each other's sandboxes.

## Decided by the owner on 2026-12-04

He deferred both to the research and its recommendation (`docs/superpowers/research/phase-5/model-and-mocks.md`).

- **The model source.** The organization's credential is held by OpenShell, and an optional base URL may point at an organization's own Anthropic-compatible gateway. The guide says the credential must be a Console API key or a cloud provider's, and that a proxy backed by subscription-plan logins may not serve a deployment's users (`claude-code__legal-and-compliance.md`, line 55). Bedrock, Vertex and Foundry stay in plan 6. This is a row in the spec's "Owner decisions".
- **The test fake.** A hand-written server in the repo's own test folder. No package.

## Review of 2026-12-04

Each finding was checked at its source by the author before it changed the plan.

| Finding | From | What changed |
|---|---|---|
| A person removed from a team could resume a conversation that holds that team's notes | attacker | Calls 4 and 5, Task 6's access key and its test |
| Ban, password reset and deleted user lock through Better Auth's copy of the key bus, which a wrapper around `deps.keyBus` misses | attacker, fact-check, coverage | Call 6, Task 6's wiring and its ban test |
| The tool test listed forbidden names, so a new tool would pass | attacker | Call 8, Task 5's exact-set test and `canUseTool` |
| No limit on a turn's time | attacker | Call 7, `ASSISTANT_TURN_SECONDS`, `TIMEOUT` |
| The fake's errors had no body, so the log test could not see an upstream body leak | attacker | Task 3's canary and Task 5's test |
| `conversation` took any string and becomes a command argument | attacker | Task 9: a UUID |
| Sandbox names collide across deployments that share a gateway | attacker | Call 13, Task 7 |
| Every test command ran the whole suite | fact-check | All commands, with no `--` |
| The 400 body was not the house shape | fact-check, coverage | Task 9 uses `readBody` |
| The SDK's MCP server type and its `McpServer` are not the repo's | fact-check | Task 4 uses `createSdkMcpServer` and `tool`, with raw shapes |
| `@anthropic-ai/claude-code` as a dev dependency needs a gated install script | fact-check | Tests use the SDK's bundled binary |
| A switched-on suite would break job `check` | fact-check, coverage | Task 8 is its own script, outside `pnpm test` |
| Shutdown is in `main.ts`, not `close.ts`. The kit cannot take a runtime. `main.ts` was wired before the runtime existed | fact-check, coverage | Tasks 6 and 7 |
| Test helpers that exist nowhere. The idle timer had no mechanism. Several behaviours had no test | coverage | Task 3's helpers, Task 6's `sweep`, added tests, Task 10 Step 6 |
| The fake's rule for a side call could misfire with the built-in tools off | coverage | Task 1 Step 1 and Task 3 |

Written down, not built here: the model endpoint and a compromised gateway each see what a run reads (the guide, Task 10), and purge and key rotation bypass the wrapper (plan 2's skeleton).

Lines of attack that led nowhere, per the attacker: cross-site requests, which the global `Origin` check covers; another person's conversation id; test code reaching production.

## Global Constraints

- The database is reached only through `withUser` or `withSystem`. `kysely` is imported only in `packages/core/src/db` and `packages/core/src/testing`.
- Every suite that touches the database runs on PostgreSQL and PGlite through `forEachServerEngine`.
- A variable that switches a suite on is read through `testEnv`, listed in `TEST_ENV` and passed by `turbo.json` with `CI`. This plan adds none.
- Dependencies are pinned to exact versions. npm on the owner's machine refuses a package published less than 2 days ago. Never bypass that.
- No prompt text, model output, note body or upstream response body is written to the server log or the audit log. Paths are logged with no body, as today. An error is logged by its code only.
- A reader of personal notes filters to `tier = 'standard'`. This plan adds no reader of personal notes.
- A test file that starts a `claude` process sets one explicit `testTimeout` of 120,000 ms for the file. CI is about five times slower than the owner's Mac.
- Run one test file with `pnpm --filter @aios/server test <path>`, with no `--` before the path.
- OpenShell is pinned to 0.1.11 and never `latest`.
- One pull request for the plan. Commits are signed. Never touch volumes `aios_*`, `deploy/secrets/`, `deploy/.env` or the `ever-local-*` containers. Tests use `aios-test-pg` on OrbStack, one suite at a time.
- A new behaviour gets a test that fails when the behaviour is removed. Remove it once to check.

## Review Focus

Each line names its test and the task that owns it.

1. **Two requests at once from one person** (two tabs, a double click). Expected: the second is refused with 409 and the first is untouched. Task 6, "a second turn while one runs is refused".
2. **The browser goes away mid-answer.** Expected: the run is aborted, the `claude` process ends, and the person can start a new turn at once. Task 9, "a dropped connection ends the run".
3. **The person is removed, banned or moved out of a team.** Expected: a removal or a ban ends the run at once with `STOPPED` and the sandbox is stopped within 5 seconds. After a team removal the next turn starts in a fresh sandbox, and the old conversation answers 410. Task 6, "a ban ends the run and stops the sandbox" and "leaving a team ends the conversation".
4. **The model or the gateway fails:** a 401, a 429, a 500, a gateway that is down, a sandbox that never becomes ready, a turn that never ends. Expected: one `error` event with a code, no stack, and no key, prompt or upstream body in the log. Task 5, "a failing model ends the turn with MODEL" and "a turn past its deadline ends with TIMEOUT". Task 9, "a sandbox that cannot start answers 503".
5. **A prompt that is empty, not a string, or larger than 32,768 bytes, counted as UTF-8.** Expected: 400 naming the field, and no sandbox is started. Task 9, "a bad body is refused before any sandbox starts".

---

## File structure

| File | Responsibility |
|---|---|
| `packages/core/src/config/assistant.ts` | Parses the `ASSISTANT_*` variables into `AssistantConfig` |
| `apps/server/src/assistant/sandbox.ts` | The `SandboxRuntime`, `Sandbox` and `SandboxProcess` types. No implementation |
| `apps/server/src/assistant/openshell.ts` | `SandboxRuntime` on OpenShell |
| `apps/server/src/assistant/tools.ts` | The assistant's in-process MCP server, built from the connector's read handlers |
| `apps/server/src/assistant/turn.ts` | One turn: the Agent SDK's `query`, mapped to `AssistantEvent`s |
| `apps/server/src/assistant/pool.ts` | One sandbox per person, one run at a time, the access key, idle stop, the cap, the key-bus wrapper |
| `apps/server/src/http/routes/assistant.ts` | The three routes and the event stream |
| `apps/server/src/connector/tools.ts` | Modified: the three read tools become a table both callers register |
| `apps/server/src/testing/model.ts` | The fake model server |
| `apps/server/src/testing/assistant.ts` | `localSandbox`, `claudeBinary`, `collect`, `sseEvents` |

---

### Task 1: Spikes

Nothing here ships. Each spike is a script under `docs/superpowers/research/phase-5/scripts/session-core/`, and each result is one row in a new file `docs/superpowers/research/phase-5/session-core.md` saying what was run and what happened. Where a spike's result changes a later task, change that task's text in this plan in the same commit, before the task starts.

- [ ] **Step 1: The fake, and the two kinds of call.** Take the hand-written server from `scripts/mock-survey.mjs` (the branch its `hand` argument selects) into a script of its own. Point `query` at it with `tools: []`, one MCP tool made with `createSdkMcpServer` and `tool`, a scripted call to that tool and a final text. Record the full body of every `POST /v1/messages`. Pass: the handler runs, the text arrives, and the side call differs from the main call by offering no tools while the main call offers at least one. If the main call offers no tools either, record another field that tells them apart, and change the rule in Task 3 to it.
- [ ] **Step 2: The tool set.** From Step 1's recording, write down the exact list of tool names the main call offers and the `tools` of the `init` message. Then script a `tool_use` for `Bash` with a command that creates a file. Pass: neither list holds Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, Task or Skill, and the file is not created. If `tools: []` leaves any of them, add `disallowedTools` with those names and record that Task 5 needs both. The recorded list is the value of `OFFERED_TOOLS` in Task 5.
- [ ] **Step 3: The SDK's tool helper with the repo's zod.** In `apps/server`'s own dependency tree (zod 4.6.7), build `createSdkMcpServer({ name: "notes", version: "0.0.0", tools: [tool("read_note", "…", { id: z.string() }, handler)] })` where `handler` returns a `CallToolResult` typed from `@modelcontextprotocol/server` 2.4.0. Pass: it type-checks and the handler runs in Step 1's turn. If the result types do not line up, the handler's result is cast at that one line, and Task 4 says so.
- [ ] **Step 4: The sandbox lifecycle through the SDK.** On the owner's Mac, against a gateway with the VM driver as in `prototypes.md`: `sandbox.delete(name, { allowMissing: true })`, `waitDeleted`, `create({ name, image })`, `attachProvider`, `waitReady(name, 120)`, one `execInteractive` that echoes its arguments, `delete`. Pass an argument holding a space, a quote and a `;`. Pass: each call succeeds, a second `delete` of a missing sandbox does not throw, and the argument arrives as one argument. If an argument is split or run by a shell, Task 7 quotes each argument and its test asserts it.
- [ ] **Step 5: Gateway sign-in from a server.** With the gateway's unauthenticated mode off, connect `OpenShellClient` with `caCert`, `clientCert` and `clientKey` read from the files `openshell-gateway generate-certs` wrote. Pass: `health()` and `sandbox.create` succeed, and a connection with no certificate is refused. If mutual TLS does not work from the SDK, try the gateway's token, and replace the three `ASSISTANT_OPENSHELL_*` TLS variables in Task 2 with the one that works.
- [ ] **Step 6: Resuming.** Run one turn, read `session_id` from its `init` message, and run a second turn in the same sandbox with `resume: <that id>`. Pass: the second turn's main call carries the first turn's messages, and `session_id` is a UUID. If resuming fails, remove `conversation` from Tasks 5, 6 and 9: every turn is then a new conversation, and call 5 and its 410 go with it.
- [ ] **Step 7: OpenShell on a GitHub runner.** In a throwaway workflow on a branch, on `ubuntu-latest`: download OpenShell 0.1.11's Linux release files, verify their checksums, start the gateway with the Docker driver, create a sandbox from an image with Claude Code 2.1.334, and wait for `Ready`. Pass: `Ready` within 5 minutes. If it passes, Task 8's script runs in CI in a job named `assistant-sandbox`. If it fails, Task 8's script is run by hand on the owner's Mac, and the spec says so under "Open and unverified". Delete the throwaway workflow either way.
- [ ] **Step 8: Commit** the scripts and `session-core.md`.

---

### Task 2: Configuration

**Files:**
- Create: `packages/core/src/config/assistant.ts`
- Modify: `packages/core/src/config/config.ts` (the `Config` type and `loadConfig`), `packages/core/src/index.ts`
- Test: `packages/core/src/config/assistant.test.ts`

**Interfaces:**
- Produces:

```ts
export type AssistantConfig = {
  /** The OpenShell gateway. https, or http when the host is a loopback address. */
  gatewayUrl: string;
  /** Paths to the PEM files the server presents to the gateway. */
  tls?: { ca: string; cert: string; key: string };
  /** The OpenShell provider that holds the model credential. */
  provider: string;
  /** The sandbox image, with a tag or digest. `latest` is refused. */
  image: string;
  model: string;
  /** Set on the sandboxed process as ANTHROPIC_BASE_URL. Absent means Anthropic's API. */
  modelBaseUrl?: string;
  idleSeconds: number;
  maxSandboxes: number;
  turnSeconds: number;
};
// Config gains: assistant?: AssistantConfig
```

| Variable | Rule | Default |
|---|---|---|
| `ASSISTANT_OPENSHELL_URL` | Absent turns the assistant off and every other `ASSISTANT_*` variable is ignored | none |
| `ASSISTANT_OPENSHELL_CA`, `_CERT`, `_KEY` | All three or none | none |
| `ASSISTANT_PROVIDER` | Non-empty | `model` |
| `ASSISTANT_IMAGE` | Required when the assistant is on. No tag, or the tag `latest`, is refused | none |
| `ASSISTANT_MODEL` | Required when the assistant is on | none |
| `ASSISTANT_MODEL_BASE_URL` | An `https` URL with no path beyond `/` | none |
| `ASSISTANT_IDLE_SECONDS` | Integer, 60 to 86,400 | `600` |
| `ASSISTANT_MAX_SANDBOXES` | Integer, 1 to 64 | `4` |
| `ASSISTANT_TURN_SECONDS` | Integer, 30 to 3,600 | `300` |

- [ ] **Step 1: Write the failing tests** in `assistant.test.ts`: one `it` per row of the table, each asserting the parsed value or a `ConfigError` whose message names the variable. Include by name: "an absent URL gives no assistant and ignores a bad ASSISTANT_IMAGE", "two of the three TLS paths is refused", "an image tagged latest is refused", "an image with no tag is refused", "an http gateway is refused unless its host is 127.0.0.1, [::1] or localhost", "a base URL with a path is refused".
- [ ] **Step 2: Run** `pnpm --filter @aios/core test src/config/assistant.test.ts`. Expected: FAIL, the module does not exist.
- [ ] **Step 3: Implement** `parseAssistant(env): AssistantConfig | undefined` with a zod schema and the file's existing `parse(schema, env)`, and call it from `loadConfig` after `readEnv`, so each variable also reads from `<NAME>_FILE`. Use `isLocalhost` from `config/env.ts`.
- [ ] **Step 4: Run** the same command, then `pnpm --filter @aios/core test src/config/config.test.ts`. Expected: both PASS.
- [ ] **Step 5: Commit.**

---

### Task 3: The fake model and the test runtime

**Files:**
- Create: `apps/server/src/assistant/sandbox.ts`, `apps/server/src/testing/model.ts`, `apps/server/src/testing/assistant.ts`
- Modify: `apps/server/package.json` (`@anthropic-ai/claude-agent-sdk` 0.3.334 and its two peers, at the exact versions pnpm resolves, written into `session-core.md`)
- Test: `apps/server/src/testing/model.test.ts`

**Interfaces:**
- Produces, in `assistant/sandbox.ts`:

```ts
import type { Readable, Writable } from "node:stream";

export type SandboxProcess = {
  stdin: Writable;
  stdout: Readable;
  /** Resolves with the exit code. Never rejects. */
  exit: Promise<number>;
  kill(): void;
};

export type Sandbox = {
  /** Starts a command inside the sandbox. `env` is everything the process gets beyond the sandbox's own. Returns at once. */
  spawn(command: string[], opts: { env: Record<string, string>; signal?: AbortSignal }): SandboxProcess;
  /** Tears the sandbox down. Safe to call twice. */
  stop(): Promise<void>;
};

export type SandboxRuntime = {
  /** Resolves when the sandbox can run a command. Rejects with SandboxError. */
  start(userId: string): Promise<Sandbox>;
};

export class SandboxError extends Error {}
```

- Produces, in `testing/model.ts`:

```ts
/** In every error body the fake sends. No log line and no event may hold it. */
export const UPSTREAM_CANARY = "upstream-canary-5f1c";

export type FakeTurn =
  | { tool: string; input: Record<string, unknown> }
  | { text: string }
  | { status: 401 | 429 | 500 }
  | { hang: true }; // sends message_start, then nothing

export type FakeModel = {
  url: string;
  /** One entry per main call, oldest first. Side calls are not listed. */
  requests: { body: { model: string; messages: unknown[]; tools: { name: string }[] }; headers: Record<string, string> }[];
  close(): Promise<void>;
};

/**
 * Answers each main call with the next of `turns`, streamed. A main call is a
 * POST /v1/messages whose body offers at least one tool (Task 1 Step 1 may
 * replace this rule). Any other POST /v1/messages is Claude Code's own side
 * call: it gets the text "ok" and uses up no turn. A main call past the end of
 * `turns` answers 500. An error's body is {"error":{"message":UPSTREAM_CANARY}}.
 */
export function startFakeModel(turns: FakeTurn[]): Promise<FakeModel>;
```

- Produces, in `testing/assistant.ts`:

```ts
/** The `claude` the Agent SDK bundles for this platform: require.resolve of `@anthropic-ai/claude-agent-sdk-<platform>-<arch>/claude`. */
export function claudeBinary(): string;

/** Runs `claude` as a child process with a temporary HOME, ANTHROPIC_BASE_URL at the fake and ANTHROPIC_API_KEY=test-key. */
export function localSandbox(model: FakeModel): SandboxRuntime & {
  started: string[];   // user ids, in order
  stopped: string[];
  spawns: { command: string[]; env: Record<string, string> }[];
  live(): number;      // child processes still running
};

export function collect<T>(it: AsyncIterable<T>): Promise<T[]>;

/** Reads a text/event-stream response to its end. */
export function sseEvents(res: Response): Promise<{ event: string; data: unknown }[]>;
```

`localSandbox.spawn` records the command and env it was given, then runs it with `command[0]` replaced by `claudeBinary()`.

- [ ] **Step 1: Write the failing test** in `model.test.ts`, with `testTimeout` 120,000 for the file:

```ts
const run = async (model: FakeModel, prompt: string) => {
  const sandbox = await localSandbox(model).start("u1");
  const p = sandbox.spawn(["claude", "-p", prompt, "--output-format", "stream-json", "--verbose"], { env: {} });
  p.stdin.end();
  const out = await text(p.stdout);
  return { out, code: await p.exit };
};

it("a scripted tool turn reaches claude, and the main calls are recorded", async () => {
  const model = await startFakeModel([{ tool: "Read", input: { file_path: file } }, { text: "done reading" }]);
  const { out, code } = await run(model, "read it");
  expect(code).toBe(0);
  expect(out).toContain("done reading");
  expect(model.requests).toHaveLength(2);
  expect(JSON.stringify(model.requests[1].body.messages)).toContain("contents of a");
});

it("a scripted 429 fails the run, and its body carries the canary", async () => {
  const model = await startFakeModel([{ status: 429 }]);
  expect((await run(model, "hi")).code).not.toBe(0);
  const again = await fetch(`${model.url}/v1/messages`, { method: "POST", body: '{"tools":[{"name":"x"}],"messages":[]}' });
  expect(await again.text()).toContain(UPSTREAM_CANARY);
});

it("a call that offers no tools gets ok and uses up no turn", async () => { /* POST with tools: [] twice, then a main call still gets turns[0] */ });
it("a path other than POST /v1/messages answers 404", async () => { /* HEAD /api/hello, GET /v1/models */ });
```

- [ ] **Step 2: Run** `pnpm --filter @aios/server test src/testing/model.test.ts`. Expected: FAIL, the module does not exist.
- [ ] **Step 3: Implement** `startFakeModel` as a `node:http` server on port 0. A streamed answer is, in order: `message_start`, `content_block_start`, one `content_block_delta`, `content_block_stop`, `message_delta` with `stop_reason` `tool_use` or `end_turn`, `message_stop`. A tool call's input is one `input_json_delta` holding the JSON text. It reads `tools` and `messages` from the body and ignores every other field and header. `messages` can hold a `role: "system"` entry after the user's prompt, so the fake assumes no order of roles, and a resumed turn makes no side call (Task 1 Steps 1 and 6). The working shape is `research/phase-5/scripts/session-core/step1-fake.mjs`. Then implement the four helpers.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit.**

---

### Task 4: The assistant's note tools

**Files:**
- Modify: `apps/server/src/connector/tools.ts`
- Create: `apps/server/src/assistant/tools.ts`
- Test: `apps/server/src/assistant/tools.test.ts`. The connector's existing tests (`tools-read.test.ts`, `tools-write.test.ts`) must pass unchanged.

**Interfaces:**
- Produces, in `connector/tools.ts`:

```ts
export type NoteTool = {
  name: "list_notes" | "read_note" | "search_notes";
  description: string;
  /** The full check, `.refine` included. The handler applies it. */
  input: z.ZodType;
  /** The fields alone, for a caller that needs a raw shape. */
  shape: z.ZodRawShape;
  /** Already wrapped by `tool`, so it answers a bad input and an unknown error itself. */
  handler: (args: unknown) => Promise<CallToolResult>;
};
export function readTools(deps: ServerDeps, actor: Actor): NoteTool[];
```

`registerTools` registers `readTools(deps, actor)` with `advertised(input)` as today, then its own remaining tools. The connector's behaviour does not change.

- Produces, in `assistant/tools.ts`:

```ts
export const NOTE_TOOLS = ["mcp__notes__list_notes", "mcp__notes__read_note", "mcp__notes__search_notes"] as const;

/** The actor a run acts as: the member, with exactly `notes:org:read` and `notes:team:read`, and client "assistant". */
export function assistantActor(actor: Actor): Actor;

/** `outcome` is "ok", or "refused" when the result has isError. Fires after each handler returns. */
export function noteServer(
  deps: ServerDeps,
  actor: Actor,
  onCall: (name: NoteTool["name"], outcome: "ok" | "refused") => void,
): McpSdkServerConfigWithInstance;
```

`noteServer` is `createSdkMcpServer({ name: "notes", version: "0.0.0", tools })`, with one SDK `tool(name, description, shape, handler)` per entry of `readTools(deps, actor)`. The SDK checks the arguments against `shape`, and the handler checks them again against `input`. The handler's result is cast to the SDK's `CallToolResult` at the `tool()` line and nowhere else: `@modelcontextprotocol/server` 2.4.0 types `structuredContent` as `unknown`, and the SDK's `@modelcontextprotocol/sdk` 1.32.2 wants an object or undefined (Task 1 Step 3).

- [ ] **Step 1: Write the failing tests** in `tools.test.ts`, under `forEachServerEngine`. Seed as `tools-read.test.ts` does: alice an editor in t1, bob a member in t2, one organization note, a t1 note whose body holds `aliceteamword`, a t2 note whose body holds `bobteamword`, and one personal note of alice's holding `canarypersonal`, written after `setupPersonal` and `unlockAs`.

```ts
const handlerOf = (user: TestUser, name: NoteTool["name"]) =>
  readTools(deps, assistantActor(user.actor)).find((t) => t.name === name)!.handler;

it("read_note serves alice her team's note and refuses bob's team's", async () => {
  expect((await handlerOf(alice, "read_note")({ id: t1Note })).isError).toBeFalsy();
  const refused = await handlerOf(alice, "read_note")({ id: t2Note });
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused)).not.toContain("bobteamword");
});

it("read_note refuses the caller's own personal note", async () => {
  expect((await handlerOf(alice, "read_note")({ id: alicePersonal })).isError).toBe(true);
});

it("search_notes returns no personal hit", async () => {
  const r = await handlerOf(alice, "search_notes")({ query: "canarypersonal" });
  expect(r.structuredContent).toEqual({ hits: [] });
});

it("list_notes of another team is refused", async () => {
  expect((await handlerOf(alice, "list_notes")({ scope: "team", teamId: teams.t2 })).isError).toBe(true);
});

it("the assistant has exactly three tools", () => {
  expect(readTools(deps, assistantActor(alice.actor)).map((t) => t.name)).toEqual(["list_notes", "read_note", "search_notes"]);
});

it("assistantActor keeps the two read scopes and nothing else", () => {
  const a = assistantActor({ ...alice.actor, scopes: ["notes:write", "notes:personal:read"], client: "x" });
  expect(a.scopes).toEqual(["notes:org:read", "notes:team:read"]);
  expect(a.client).toBe("assistant");
});

it("noteServer reports each call's outcome", async () => { /* call the registered handlers for t1Note then t2Note: onCall saw ["read_note","ok"], ["read_note","refused"] */ });
```

Use the scope strings the file's `READ_SCOPE` holds. If they differ from the two written here, the file is right and this plan is wrong.

- [ ] **Step 2: Run** `pnpm --filter @aios/server test src/assistant/tools.test.ts`. Expected: FAIL, `readTools` is not exported.
- [ ] **Step 3: Implement.** Move the three read tools' definitions in `connector/tools.ts` into `readTools`, unchanged, with each one's raw shape beside its schema, and have `registerTools` loop over it. Then write `assistant/tools.ts`.
- [ ] **Step 4: Run** the same command, then `pnpm --filter @aios/server test src/connector/tools-read.test.ts` and `src/connector/tools-write.test.ts`. Expected: all PASS.
- [ ] **Step 5: Commit.**

---

### Task 5: One turn

**Files:**
- Create: `apps/server/src/assistant/turn.ts`
- Test: `apps/server/src/assistant/turn.test.ts`

**Interfaces:**
- Consumes: `Sandbox` (Task 3), `noteServer`, `assistantActor`, `NOTE_TOOLS` (Task 4), `AssistantConfig` (Task 2).
- Produces:

```ts
export type AssistantEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: "list_notes" | "read_note" | "search_notes"; ok: boolean }
  | { type: "done"; conversation: string; turns: number }
  | { type: "error"; code: "MODEL" | "SANDBOX" | "STOPPED" | "TIMEOUT" };

/**
 * The tools the model is offered, as Task 1 Step 2 recorded them:
 * "DeferredToolPlaceholder" (Claude Code's own, never callable) and the three
 * NOTE_TOOLS. Their order moves between runs, so compare sorted.
 */
export const OFFERED_TOOLS: readonly string[];

export function runTurn(
  deps: ServerDeps,
  cfg: AssistantConfig,
  sandbox: Sandbox,
  actor: Actor,
  input: { prompt: string; conversation?: string; signal: AbortSignal },
): AsyncIterable<AssistantEvent>;
```

A turn always ends with exactly one `done` or one `error`, and yields nothing after it. `conversation` is the SDK's session id. `runTurn` never throws:

| What happened | Event |
|---|---|
| The `result` message has subtype `success` | `done` |
| Any other `result` subtype, the turn limit included, or an error thrown by `query` after `init` | `error` `MODEL` |
| The process could not start, or exited before `init` | `error` `SANDBOX` |
| `input.signal` aborted | `error` `STOPPED` |
| `cfg.turnSeconds` passed, by a real timer | `error` `TIMEOUT` |

On `STOPPED` and `TIMEOUT` the process is killed. A failure is logged as one line, `assistant turn failed: <code>`, with nothing from the error.

The options passed to `query`, each a decision:

| Option | Value |
|---|---|
| `spawnClaudeCodeProcess` | An adapter from `sandbox.spawn(["claude", ...options.args], { env, signal: options.signal })` to `SpawnedProcess`: an `EventEmitter` with `stdin`, `stdout`, `killed`, `exitCode`, `kill(signal): boolean`, emitting `exit` when `SandboxProcess.exit` resolves. `options.command` is dropped: it is a path on the server. `options.env` is dropped whole |
| `env` given to `spawn` | `CLAUDE_CODE_ENTRYPOINT: "sdk-ts"`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1"`, and `ANTHROPIC_BASE_URL: cfg.modelBaseUrl` when set. Nothing else |
| `env` | `{}` |
| `cwd` | `/sandbox` |
| `model` | `cfg.model` |
| `settingSources` | `[]` |
| `tools` | `[]`. Task 1 Step 2 found `disallowedTools` is not needed |
| `mcpServers` | `{ notes: noteServer(deps, assistantActor(actor), onCall) }` |
| `allowedTools` | Not set. A tool it names skips `canUseTool`, and the SDK warns `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` (found while building this task) |
| `canUseTool` | `allowNoteTools`, exported and tested on its own. Allows a name in `NOTE_TOOLS`. Denies every other name. It is asked about every tool call |
| `resume` | `input.conversation` when given |
| `abortController` | One that aborts on `input.signal` and on the deadline |
| `maxTurns` | `20` |

Events from `query` and from `onCall` go through one queue, in the order they happen: a `tool` event is queued when its handler returns.

- [ ] **Step 1: Write the failing tests** in `turn.test.ts`, under `forEachServerEngine`, with `testTimeout` 120,000 for the file. `turn(turns, opts?)` is a local helper that starts `startFakeModel(turns)` and `localSandbox`, collects `runTurn` as alice, and returns `{ events, model, runtime }`. Seed the notes as Task 4 does.

```ts
it("a turn that reads a note streams the tool call and the answer", async () => {
  const { events, model } = await turn([{ tool: "mcp__notes__read_note", input: { id: t1Note } }, { text: "The note says quokka." }]);
  expect(events).toEqual([
    { type: "tool", name: "read_note", ok: true },
    { type: "text", text: "The note says quokka." },
    { type: "done", conversation: expect.stringMatching(UUID), turns: 2 },
  ]);
  expect(JSON.stringify(model.requests[1].body.messages)).toContain("aliceteamword");
});

it("a refused read is a tool event with ok false, and the other team's text never reaches the model", async () => {
  const { events, model } = await turn([{ tool: "mcp__notes__read_note", input: { id: t2Note } }, { text: "I could not read it." }]);
  expect(events[0]).toEqual({ type: "tool", name: "read_note", ok: false });
  expect(JSON.stringify(model.requests)).not.toContain("bobteamword");
});

it("the model is offered exactly the recorded tools", async () => {
  const { model } = await turn([{ text: "hi" }]);
  expect(model.requests[0].body.tools.map((t) => t.name).sort()).toEqual([...OFFERED_TOOLS].sort());
});

it("a scripted call to a tool outside the three does nothing", async () => {
  const { events } = await turn([{ tool: "Bash", input: { command: `touch ${marker}` } }, { text: "ok" }]);
  expect(existsSync(marker)).toBe(false);
  expect(events.filter((e) => e.type === "tool")).toEqual([]);
});

it("the process is given three variables, no key and no server path", async () => {
  const { runtime } = await turn([{ text: "hi" }]);
  expect(runtime.spawns[0].env).toEqual({ CLAUDE_CODE_ENTRYPOINT: "sdk-ts", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  expect(runtime.spawns[0].command[0]).toBe("claude");
  expect(runtime.spawns[0].command.join(" ")).not.toContain(process.cwd());
});

it("a base URL in the configuration reaches the process", async () => { /* cfg.modelBaseUrl set: spawns[0].env.ANTHROPIC_BASE_URL equals it */ });

it("a second turn with the first's conversation carries the first's messages", async () => { /* same sandbox, conversation from the first done event: the second turn's requests hold the first prompt */ });

it.each([401, 429, 500] as const)("a failing model (%i) ends the turn with MODEL", async (status) => {
  const { events } = await turn([{ status }], { prompt: "promptcanary" });
  expect(events).toEqual([{ type: "error", code: "MODEL" }]);
  expect(kit.log.text()).not.toMatch(/promptcanary|test-key/);
  expect(kit.log.text()).not.toContain(UPSTREAM_CANARY);
  expect(JSON.stringify(events)).not.toContain(UPSTREAM_CANARY);
});

it("a turn past its deadline ends with TIMEOUT and the process", async () => {
  const { events, runtime } = await turn([{ hang: true }], { cfg: { turnSeconds: 2 } });
  expect(events).toEqual([{ type: "error", code: "TIMEOUT" }]);
  await vi.waitFor(() => expect(runtime.live()).toBe(0), { timeout: 5_000 });
});

it("an aborted signal ends the turn with STOPPED and the process", async () => { /* { hang: true }, abort after 500 ms: [{ type: "error", code: "STOPPED" }], live() reaches 0 */ });

it("a process that cannot start ends the turn with SANDBOX", async () => { /* a Sandbox whose spawn returns a process that exits 1 at once: [{ type: "error", code: "SANDBOX" }] */ });

it("a turn that reaches the turn limit ends with MODEL", async () => { /* 21 scripted read_note calls: the last event is { type: "error", code: "MODEL" } and model.requests has 20 entries */ });
```

- [ ] **Step 2: Run** `pnpm --filter @aios/server test src/assistant/turn.test.ts`. Expected: FAIL, the module does not exist.
- [ ] **Step 3: Implement `runTurn`** and fill `OFFERED_TOOLS` from `session-core.md`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit.**

---

### Task 6: The pool

**Files:**
- Create: `apps/server/src/assistant/pool.ts`
- Modify: `packages/core/src/audit/audit.ts` (one audit type), `apps/server/src/deps.ts` (`assistant?: AssistantPool`), `apps/server/src/testing/kit.ts`
- Test: `apps/server/src/assistant/pool.test.ts`

**Interfaces:**
- Consumes: `SandboxRuntime`, `SandboxError` (Task 3), `runTurn`, `AssistantEvent` (Task 5).
- Produces:

```ts
export class BusyError extends Error {}  // this person has a run in progress
export class FullError extends Error {}  // maxSandboxes are in use and none can be stopped
export class GoneError extends Error {}  // the conversation is not in this person's sandbox

export type AssistantPool = {
  /** Throws BusyError, FullError, GoneError or SandboxError before yielding anything. */
  turn(actor: Actor, input: { prompt: string; conversation?: string; signal: AbortSignal }): Promise<AsyncIterable<AssistantEvent>>;
  /** Aborts the person's run and stops their sandbox. Resolves when it is stopped. */
  stopUser(userId: string): Promise<void>;
  /** Aborts a run that this session started. The sandbox stays. */
  stopSession(sessionId: string): void;
  /** Stops every sandbox idle for cfg.idleSeconds, by deps.now. */
  sweep(): Promise<void>;
  /** Stops everything. A turn after it throws SandboxError. */
  stopAll(): Promise<void>;
};

export function createPool(deps: ServerDeps, cfg: AssistantConfig, runtime: SandboxRuntime): AssistantPool;

/**
 * A KeyBus that passes both calls to `bus`, and also stops the person's sandbox
 * on dropUser and their session's run on dropSession. `pool` is read at each
 * call, so the wrapper can be built before the pool is.
 */
export function withAssistant(bus: KeyBus, pool: () => AssistantPool | undefined): KeyBus;
```

Rules, each pinned by a test:

- **Access key.** A sandbox records `orgRole` and the sorted `teamIds` of the actor that started it. A turn whose actor's differ stops that sandbox and its conversations, then starts a fresh one.
- **Conversations.** The pool keeps, per sandbox, the ids of the `done` events it yielded. A turn that names any other id throws `GoneError`.
- **One run per person.** A person is marked busy before the sandbox starts, and unmarked when the turn's iterable ends or is abandoned.
- **The cap.** A person with no sandbox, at `maxSandboxes`: the longest-idle sandbox with no run is stopped to make room. If every sandbox has a run or is starting, `FullError`. Starts are counted against the cap from the moment they begin, so two people at once cannot both pass it.
- **Idle.** `createPool` sets an unref'd interval of 30 seconds that calls `sweep()`. Tests call `sweep()` themselves after `clock.advance`.
- **Audit.** Add `"assistant.turn"` to `AUDIT_TYPES`. Each turn that started writes one row when it ends: `actorId` the member, `data: { turns: number, tools: number, refused: number, outcome: "done" | "MODEL" | "SANDBOX" | "STOPPED" | "TIMEOUT" }`. No `teamId`, so only owners and administrators read it. No prompt, no answer, no note id.

Wiring in `kit.ts`: `Overrides` gains `assistantRuntime?: SandboxRuntime`. `makeBareDeps` builds the kit's recording `keyBus`, wraps it as `withAssistant(keyBus, () => deps.assistant)`, hands the wrapped bus to `createAuth` and to `deps`, and after `deps` exists sets `deps.assistant = createPool(deps, config.assistant, overrides.assistantRuntime)` when both are given. `Kit["keyBus"]` stays the recording bus, so existing tests read `droppedUsers` as before.

- [ ] **Step 1: Write the failing tests** in `pool.test.ts`, under `forEachServerEngine` with `{ config: { assistant: testAssistantConfig }, assistantRuntime: runtime }`, and `testTimeout` 120,000 for the file. `runtime` is `localSandbox(model)`. `pool` is `kit.deps.assistant`.

```ts
it("a second turn while one runs is refused", async () => {
  const first = await pool.turn(alice.actor, { prompt: "a", signal });
  await expect(pool.turn(alice.actor, { prompt: "b", signal })).rejects.toBeInstanceOf(BusyError);
  expect((await collect(first)).at(-1)?.type).toBe("done");
});

it("two people run at once, each in their own sandbox", async () => { /* runtime.started is [alice.id, bob.id] */ });
it("a person's second turn reuses their sandbox", async () => { /* runtime.started holds alice.id once */ });

it("an idle sandbox is stopped by sweep after idleSeconds, and not before", async () => {
  await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
  clock.advance(599_000); await pool.sweep();
  expect(runtime.stopped).toEqual([]);
  clock.advance(1_000); await pool.sweep();
  expect(runtime.stopped).toEqual([alice.id]);
});

it("at the cap the longest-idle sandbox makes room", async () => { /* maxSandboxes 1: bob's turn stops alice's sandbox, runtime.stopped is [alice.id] */ });
it("at the cap with every sandbox busy the turn is refused with FullError", async () => { /* alice's turn hangs; bob's rejects */ });
it("two people starting at once at a cap of one: one runs, one gets FullError", async () => { /* Promise.allSettled of both turns */ });

it("leaving a team ends the conversation", async () => {
  const events = await collect(await pool.turn(alice.actor, { prompt: "read it", signal })); // script reads t1Note
  const { conversation } = events.at(-1) as { conversation: string };
  await kit.request(kit.users.admin, "POST", "/api/auth/organization/remove-team-member", { teamId: teams.t1, userId: alice.id });
  const now = { ...alice.actor, teamIds: [] };
  await expect(pool.turn(now, { prompt: "again", conversation, signal })).rejects.toBeInstanceOf(GoneError);
  expect(runtime.stopped).toEqual([alice.id]);
  await collect(await pool.turn(now, { prompt: "again", signal }));
  expect(JSON.stringify(model.requests.at(-1))).not.toContain("aliceteamword");
});

it("a changed role starts a fresh sandbox", async () => { /* the same actor with orgRole "member": runtime.started holds alice.id twice */ });
it("a conversation id the sandbox never issued is refused with GoneError", async () => { /* a random UUID */ });

it("dropUser ends the run and stops the sandbox", async () => {
  const events = collect(await pool.turn(alice.actor, { prompt: "a", signal })); // script: { hang: true }
  kit.deps.keyBus.dropUser(alice.id);
  expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
  await vi.waitFor(() => expect(runtime.stopped).toEqual([alice.id]), { timeout: 5_000 });
  expect(runtime.live()).toBe(0);
  expect(kit.keyBus.droppedUsers).toContain(alice.id); // the wrapper still passes the call on
});

it("a ban ends the run and stops the sandbox", async () => {
  const events = collect(await pool.turn(alice.actor, { prompt: "a", signal })); // script: { hang: true }
  await kit.request(kit.users.admin, "POST", "/api/auth/admin/ban-user", { userId: alice.id });
  expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
  await vi.waitFor(() => expect(runtime.stopped).toEqual([alice.id]), { timeout: 5_000 });
});

it("removing a member stops their sandbox", async () => { /* removeMember, called as membership.test.ts calls it: runtime.stopped is [alice.id] */ });
it("dropSession ends that session's run and keeps the sandbox", async () => { /* dropSession(alice.actor.sessionId): STOPPED, runtime.stopped stays [], a new turn reuses the sandbox */ });
it("dropSession of another session leaves the run alone", async () => { /* the turn still ends with done */ });
it("stopAll stops every sandbox, and a turn after it is refused with SandboxError", async () => {});

it("a completed turn writes one assistant.turn row with counts and no text", async () => {
  await collect(await pool.turn(alice.actor, { prompt: "promptcanary", signal })); // script: read t1Note, read t2Note, text
  const rows = await storedAuditRows(kit, "assistant.turn");
  expect(rows).toMatchObject([{ actorId: alice.id, data: { turns: 3, tools: 2, refused: 1, outcome: "done" } }]);
  expect(JSON.stringify(rows)).not.toMatch(/promptcanary|aliceteamword/);
});

it("an abandoned turn frees the person and writes its row", async () => { /* break out of the for-await after the first event: a new turn is not Busy, and the row's outcome is STOPPED */ });
```

- [ ] **Step 2: Run** `pnpm --filter @aios/server test src/assistant/pool.test.ts`. Expected: FAIL, the module does not exist.
- [ ] **Step 3: Implement** `createPool` and `withAssistant`, add the audit type, and wire the kit.
- [ ] **Step 4: Run** the same command, then `pnpm --filter @aios/core test src/audit/audit.test.ts`, then `pnpm --filter @aios/server test src/auth/membership.test.ts` to see the kit's bus still records drops. Expected: all PASS.
- [ ] **Step 5: Commit.**

---

### Task 7: The OpenShell runtime, and the server's own wiring

**Files:**
- Create: `apps/server/src/assistant/openshell.ts`
- Modify: `apps/server/package.json` (`@ai-openshell/sdk` 0.1.11), `apps/server/src/main.ts`
- Test: `apps/server/src/assistant/openshell.test.ts`

**Interfaces:**
- Consumes: `SandboxRuntime`, `SandboxError` (Task 3), `AssistantConfig` (Task 2), `createPool`, `withAssistant` (Task 6).
- Produces:

```ts
export type OpenShellSandboxApi = Pick<
  OpenShellClient["sandbox"],
  "create" | "waitReady" | "attachProvider" | "execInteractive" | "delete" | "waitDeleted"
>;

/** `deployment` is the server's public URL. `client` is for tests; without it the runtime connects from `cfg`. */
export function openShellRuntime(cfg: AssistantConfig, deployment: string, client?: OpenShellSandboxApi): SandboxRuntime;

export function sandboxName(deployment: string, userId: string): string;
```

Decisions:
- `sandboxName` is `aios-` followed by the first 14 hex characters of the SHA-256 of `deployment + "\n" + userId`, 19 characters in all. OpenShell 0.1.11 refuses a sandbox name longer than 19 characters (`MAX_ROUTABLE_NAME_LEN`), which Task 8 found when the first real `start` failed on a 37-character name. 56 bits is enough: a collision makes two people's starts delete each other's sandbox and shares nothing, and at 10,000 users its chance is under one in a billion.
- `start`: `delete(name, { allowMissing: true })` and `waitDeleted(name, 60)`, which removes a sandbox an earlier server process left. Then `create({ name, image: cfg.image })`, `attachProvider(name, cfg.provider)`, `waitReady(name, 120)`. Any failure deletes the sandbox and throws `SandboxError` with no message from the cause.
- `spawn`: `execInteractive(name, command, { tty: false, workdir: "/sandbox", environment: env, noLoginShell: true, signal })`, adapted to `SandboxProcess`. It returns at once and connects the streams when the call resolves. The sandbox's stderr is discarded.
- `stop`: `delete(name, { allowMissing: true })`. A second call does nothing.
- With no `client`, connect with `OpenShellClient.connect({ gateway, caCert, clientCert, clientKey })`, reading the three PEM files once at start (Task 1 Step 5: mutual TLS works). `health()` answers without a certificate, so it proves nothing about sign-in. This plan adds no startup check: a certificate the gateway refuses shows as `SandboxError` on the first turn.

Wiring in `main.ts`, by the same pattern as the kit's in Task 6: when `config.assistant` is set, build `withAssistant(unlock, () => deps.assistant)` before `createAuth` and hand it to `createAuth` and to `deps.keyBus`. After `deps` exists, set `deps.assistant = createPool(deps, config.assistant, openShellRuntime(config.assistant, config.publicUrl))`. In `stop`, call `deps.assistant?.stopAll()` before the server closes, and do not wait more than the existing grace period for it. `main.ts` has no test today and gets none here.

- [ ] **Step 1: Write the failing tests** in `openshell.test.ts`, against a recording fake of the six methods, whose `calls` are `[method, ...arguments]`:

```ts
it("start removes a leftover, creates, attaches the provider and waits, in that order", async () => {
  await openShellRuntime(cfg, "https://a.example", fake).start("user-1");
  const name = sandboxName("https://a.example", "user-1");
  expect(fake.calls).toEqual([
    ["delete", name, { allowMissing: true }],
    ["waitDeleted", name, 60],
    ["create", { name, image: cfg.image }],
    ["attachProvider", name, cfg.provider],
    ["waitReady", name, 120],
  ]);
});

it("the name is aios- and 14 hex characters, at most 19 in all, and holds no user id", () => {
  expect(sandboxName("https://a.example", "user-1")).toMatch(/^aios-[0-9a-f]{14}$/);
});
it("two deployments give one user two names", () => {
  expect(sandboxName("https://a.example", "u")).not.toBe(sandboxName("https://b.example", "u"));
});
it("a sandbox that never becomes ready is deleted, and start rejects with SandboxError and no cause text", async () => { /* waitReady rejects with new Error("upstream text"): the last call is delete, and the SandboxError's message does not contain "upstream text" */ });
it("spawn passes the command, the env and no tty, and pipes both ways", async () => { /* execInteractive got (name, ["claude","-p"], { tty: false, workdir: "/sandbox", environment: { A: "1" }, noLoginShell: true }); a write to stdin reaches the session, a stdout chunk from the session reaches stdout */ });
it("spawn returns before execInteractive resolves", async () => { /* execInteractive resolves later; a write made before then arrives after */ });
it("kill cancels the exec, and exit resolves", async () => {});
it("an exec that fails to start resolves exit with a non-zero code", async () => {});
it("stop twice deletes once and does not throw", async () => {});
```

- [ ] **Step 2: Run** `pnpm --filter @aios/server test src/assistant/openshell.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `openShellRuntime` and `sandboxName`, and wire `main.ts`.
- [ ] **Step 4: Run** the same command, then `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.**

---

### Task 8: A real sandbox

One script, outside `pnpm test`, so it adds no variable to `TEST_ENV` and cannot break job `check`.

**Files:**
- Create: `deploy/assistant/Dockerfile` (Node 24 and `@anthropic-ai/claude-code@2.1.334`, as `research/phase-5/scripts/Dockerfile`), `deploy/assistant/profile.yaml` (the provider profile: one endpoint, the `claude` binary's real path in the image, the credential sent as `x-api-key`)
- Create: `apps/server/src/assistant/openshell.sandbox.ts` and `apps/server/vitest.sandbox.config.ts`, which merges `vitest.base.ts` and includes only `src/**/*.sandbox.ts`
- Modify: `apps/server/package.json`: a script `test:sandbox`, `vitest run --config vitest.sandbox.config.ts`
- Task 1 Step 7 passed (CI run 47346642724), so: a job `assistant-sandbox` in `.github/workflows/ci.yml` that starts the gateway as `research/phase-5/scripts/session-core/step7-workflow.yml.txt` did and runs `pnpm --filter @aios/server test:sandbox`. The release files are checked against the SHA-256 values that file pins. The job waits on the `Phase: Ready` line, never on the word `Ready`. It pins the runtime and supervisor images with `OPENSHELL_SANDBOX_RUNTIME_IMAGE` and `OPENSHELL_SUPERVISOR_IMAGE`. The image creates its `sandbox` user with no fixed uid, because `node:24` already has uid 1000

The script reads `OPENSHELL_URL` and the three certificate paths from the environment and fails, never skips, when `OPENSHELL_URL` is missing. It starts the fake model on the host, imports a profile whose endpoint is `host.openshell.internal` at the fake's port, and creates a provider whose credential is `sandbox-test-key`. A VM-driver gateway with TLS on needs `guest_tls_ca` under `[openshell.gateway]` before it starts (Task 1 Step 5, `step5-gateway.toml`).

- [ ] **Step 1:** "a turn through OpenShell reads a team note": Task 5's first assertion, with `openShellRuntime`.
- [ ] **Step 2:** "the sandbox reaches the model's host and no other": from inside the sandbox, a request to the fake succeeds and a request to a second server on the host is refused.
- [ ] **Step 3:** "the credential is a placeholder in the sandbox": the sandboxed process's `ANTHROPIC_API_KEY` starts with `openshell:resolve:env:`, and the fake's recorded `x-api-key` header is `sandbox-test-key`.
- [ ] **Step 4:** "a sandbox left by an earlier process is replaced": create a sandbox of the same name by hand, then `start`.
- [ ] **Step 5: Run** it. Expected: PASS, in CI or on the owner's Mac. Record the run id or the date in `session-core.md`. Check that `packages/core/src/repo-rules.test.ts` still passes with the second vitest config.
- [ ] **Step 6: Commit.**

---

### Task 9: The routes

**Files:**
- Create: `apps/server/src/http/routes/assistant.ts`
- Modify: `apps/server/src/http/app.ts` (add the routes after `connectorRoutes`, and add `/api/assistant` to `NO_STORE`)
- Test: `apps/server/src/http/routes/assistant.test.ts`

**Interfaces:**
- Consumes: `AssistantPool`, `BusyError`, `FullError`, `GoneError` (Task 6), `SandboxError` (Task 3), `AssistantEvent` (Task 5), `sseEvents` (Task 3).
- Produces three routes, all behind `requireMember(deps)`, all 404 when `deps.assistant` is undefined:

| Route | Answer |
|---|---|
| `GET /api/assistant` | 200 `{ "available": true }` |
| `POST /api/assistant/turns`, body `{ "prompt": string, "conversation"?: string }` | 200 `text/event-stream`. Each `AssistantEvent` is one event whose `event` is its `type` and whose `data` is its JSON. The stream closes after `done` or `error` |
| `DELETE /api/assistant/session` | 204, after `stopUser` resolves |

The body is read with `readBody` and this schema: `prompt` a string that is not empty after trimming and at most 32,768 bytes as UTF-8, `conversation` an optional UUID.

| Refusal | Status, `error.code`, `error.message` |
|---|---|
| A bad body | 400 `INVALID_INPUT`, `readBody`'s own message |
| `BusyError` | 409 `ASSISTANT_BUSY`, "A turn is already running" |
| `GoneError` | 410 `CONVERSATION_GONE`, "That conversation is gone" |
| `FullError` | 503 `ASSISTANT_FULL`, "No sandbox is free" |
| `SandboxError` | 503 `ASSISTANT_SANDBOX`, "The sandbox did not start" |

These four are thrown as `HttpError` in the route. A failure after the stream has opened is an `error` event, never a status. When the request's connection closes, the turn's signal is aborted.

- [ ] **Step 1: Write the failing tests** in `assistant.test.ts`, under `forEachServerEngine` with the same overrides as Task 6, and `testTimeout` 120,000 for the file:

```ts
const turns = (user: Pick<TestUser, "headers"> | null, body: unknown) => kit.request(user, "POST", "/api/assistant/turns", body);

it("a member's turn streams tool, text and done, and nothing after", async () => {
  const res = await turns(alice, { prompt: "what does it say" }); // script: read t1Note, text
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  expect(res.headers.get("cache-control")).toBe("no-store");
  const events = await sseEvents(res); // resolves only when the stream closes
  expect(events.map((e) => e.event)).toEqual(["tool", "text", "done"]);
  expect(events[2].data).toMatchObject({ type: "done", turns: 2 });
});

it.each([
  [{}, "prompt"],
  [{ prompt: 5 }, "prompt"],
  [{ prompt: "  " }, "prompt"],
  [{ prompt: "a".repeat(32_769) }, "prompt"],
  [{ prompt: "é".repeat(16_385) }, "prompt"], // 32,770 bytes in 16,385 characters
  [{ prompt: "a", conversation: "not-a-uuid" }, "conversation"],
])("a bad body is refused before any sandbox starts", async (body, field) => {
  const res = await turns(alice, body);
  expect(res.status).toBe(400);
  const { error } = await res.json();
  expect(error.code).toBe("INVALID_INPUT");
  expect(error.message).toContain(field);
  expect(runtime.started).toEqual([]);
});

it("a prompt of exactly 32,768 bytes is accepted", async () => { /* status 200 */ });
it("a second turn while one runs answers 409 ASSISTANT_BUSY", async () => { /* the first hangs */ });
it("an unknown conversation answers 410 CONVERSATION_GONE", async () => { /* a random UUID */ });
it("a sandbox that cannot start answers 503", async () => { /* a runtime whose start rejects with new SandboxError("upstream text"): 503 ASSISTANT_SANDBOX, and neither the body nor kit.log.text() holds "upstream text" */ });

it("a dropped connection ends the run", async () => {
  const server = serve({ fetch: kit.app.fetch, port: 0 }); // @hono/node-server
  const { port } = server.address() as AddressInfo;
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/assistant/turns`, {
    method: "POST", signal: ac.signal, body: JSON.stringify({ prompt: "a" }), // script: { hang: true }
    headers: { ...Object.fromEntries(alice.headers), origin: kit.deps.config.publicUrl, "content-type": "application/json" },
  });
  await res.body!.getReader().read();
  ac.abort();
  await vi.waitFor(() => expect(runtime.live()).toBe(0), { timeout: 5_000 });
  expect((await turns(alice, { prompt: "b" })).status).toBe(200);
  server.close();
});

it("a signed-out request is refused as every member route is", async () => { /* null user: the status GET /api/me gives a signed-out request */ });
it("a signed-in person with no member row is refused", async () => { /* mallory: the status GET /api/me gives her */ });
it("a request from another origin is refused", async () => { /* kit.app.request with alice's cookies and Origin https://evil.example: 403 BAD_ORIGIN */ });
it("DELETE stops the caller's sandbox and not another person's", async () => { /* alice and bob each have one: after alice's DELETE, runtime.stopped is [alice.id] */ });
it("GET /api/assistant answers available", async () => {});
it("the log holds the path and no prompt", async () => { /* prompt "promptcanary": kit.log.text() contains "/api/assistant/turns" and not "promptcanary" */ });
```

And one more `forEachServerEngine` block with no overrides:

```ts
it.each([["GET", "/api/assistant"], ["POST", "/api/assistant/turns"], ["DELETE", "/api/assistant/session"]])(
  "with the assistant off %s %s answers 404", async (method, path) => {
    expect((await kit.request(alice, method, path, { prompt: "a" })).status).toBe(404);
  });
```

- [ ] **Step 2: Run** `pnpm --filter @aios/server test src/http/routes/assistant.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `assistantRoutes(deps)` with `streamSSE` from `hono/streaming`. If `streamSSE` sets its own `Cache-Control`, the route sets `no-store` after it: the first test decides.
- [ ] **Step 4: Run** the same command, then `pnpm --filter @aios/server test src/http/app.test.ts` and `src/http/canary.test.ts`. Expected: all PASS.
- [ ] **Step 5: Commit.**

---

### Task 10: The record, and the whole suite

**Files:**
- Modify: `deploy/README.md`, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, `docs/superpowers/plans/phase-5-assistant.skeleton.md`, `decisions/log.md`
- Move: this plan to `docs/superpowers/plans/completed/` when the pull request merges, as earlier plans were

- [ ] **Step 1: `deploy/README.md`.** A section "The assistant (not finished)" with:
  - The table of `ASSISTANT_*` variables from Task 2.
  - The commands an operator runs against their gateway to import `deploy/assistant/profile.yaml` and create the provider.
  - The owner's decision on the model source, in the words of "Decided by the owner" above.
  - These statements, each saying how it is known. The server never holds the model credential (Task 5's and Task 8's tests). The assistant reads organization and team notes only (Task 4's tests). Whoever runs the model's endpoint can read every note a run reads (by design, spec "Assistant"). Whoever controls the gateway can act as any person with a run in progress, and holds the credential and the conversations (inferred from the design, not tested). Nothing limits a member's spending yet but the deadline on a turn, so the assistant is for trusted members until plan 5 (by design). There is no screen for it yet.
- [ ] **Step 2: The spec.** In "Phases", say plan 1 of phase 5 was built, and name the proof tests and the CI run. In "Calls made in this design", add this plan's thirteen calls under "Assistant, from the phase 5 session-core plan". In "Open and unverified", add what Task 8 could not run, and that no test calls a real model because there is no credential to run one with.
- [ ] **Step 3: The umbrella skeleton.** Mark plan 1 built and name this file's new place.
- [ ] **Step 4: `decisions/log.md`.** One entry: plan 1 of phase 5 is built, with what building changed.
- [ ] **Step 5: Run everything**, one suite at a time: `pnpm lint`, `pnpm typecheck`, then `pnpm --filter @aios/core test`, `pnpm --filter @aios/server test`, `pnpm --filter @aios/web test`. Expected: all PASS, with no suite skipped that ran before this plan. Note how much longer `@aios/server`'s suite takes than at `4b9c57b`.
- [ ] **Step 6: Remove each behaviour once** and see its test fail, then put it back: the scope cut in `assistantActor`, the `canUseTool` refusal, `tools: []`, the dropped `options.env`, the busy check, the access key, the conversation check, the `dropUser` half of the wrapper, the `dropSession` half, the idle sweep, the cap, the deadline, `maxTurns`, the UTF-8 byte count, the sandbox name's deployment part, the leftover delete in `start`. Record the sixteen results in `session-core.md`.
- [ ] **Step 7: Commit**, push, and open the pull request.

---

## Done when

- A member's request to `POST /api/assistant/turns` streams an answer that used a team note, on PostgreSQL and PGlite, with the model faked.
- A request for another team's note, or for a personal note, is refused inside the run, and its text never reaches the model.
- The model is offered exactly the recorded tools, and a call to any tool but the three does nothing.
- The sandboxed process is given no credential, shown by Task 5's test, and by Task 8's against a real sandbox.
- Removing or banning a member ends their run and stops their sandbox. Leaving a team ends their conversations.
- With `ASSISTANT_OPENSHELL_URL` unset, the server behaves as it did before this plan.

## Not covered by any test here

- A real model. No test calls one.
- `main.ts`'s wiring and the shutdown call. `main.ts` has no test today.
- Kubernetes, and OpenShell's VM driver in CI.
- More than a handful of sandboxes at once, and memory under load.
- Long conversations: compaction, and what Claude Code writes in `/sandbox` over many turns.
- A gateway that misbehaves on purpose.
