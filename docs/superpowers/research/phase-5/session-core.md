# Phase 5 session core: spikes

Task 1 of `docs/superpowers/plans/completed/2026-12-04-phase-5-session-core.md`. Run on 2026-12-04 on an Apple Silicon Mac (macOS, arm64) unless a row says otherwise. Each result is one run, except Step 2, which was run twice with the same result. The scripts are in `scripts/session-core/` and are throwaway.

Versions: `@anthropic-ai/claude-agent-sdk` 0.3.334 with Claude Code 2.1.334, `@anthropic-ai/sdk` 1.16.0, `@modelcontextprotocol/sdk` 1.32.2, `@ai-openshell/sdk` 0.1.11, OpenShell 0.1.11, zod 4.6.7. The three npm pins are the ones in `apps/server/package.json`.

| Step | What was run | What happened |
|---|---|---|
| 1 | `step1-two-calls.mjs`: the hand-written fake (`step1-fake.mjs`), `query` with `tools: []` and one MCP tool, one scripted call to `read_note` then a final text | Passed. 3 POSTs: a title side call with `tools: []`, then 2 main calls offering `DeferredToolPlaceholder` and `mcp__notes__read_note`. The handler ran once and the final text arrived. "No tools means a side call" holds. The main call's `messages` hold a `role: "system"` entry after the user prompt |
| 2 | `step2-tool-set.mjs`: `tools: []`, a scripted `tool_use` for `Bash` that creates a file | Passed. The main call offers exactly `DeferredToolPlaceholder` and `mcp__notes__read_note`. The `init` message's `tools` is `["mcp__notes__read_note"]`. None of Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, Task or Skill is in either list. Bash answered "No such tool available" and the file was not created. `disallowedTools` is not needed. With three note tools the placeholder's position in the list moved between runs |
| 3 | `step3-notes-tool.test.ts.txt`, copied into `apps/server/src`, type-checked and run with vitest | Passed through the "if" branch. zod 4.6.7 shapes are accepted. A handler typed `Promise<CallToolResult>` from `@modelcontextprotocol/server` 2.4.0 fails `tsc` (TS2345: `structuredContent` is `unknown` there and an object or undefined in `@modelcontextprotocol/sdk` 1.32.2). A cast to the SDK's `CallToolResult` at the `tool()` line type-checks, and the handler ran |
| 4 | `step4-lifecycle.mjs` against a VM-driver gateway (`step4-gateway.toml`, no sign-in, loopback): `delete` with `allowMissing`, `waitDeleted`, `create`, `attachProvider`, `waitReady(120)`, `execInteractive` running `printf "[%s]\n"` on `it's "a b" ; echo INJECTED`, `delete`, `delete` again | Passed. Every call succeeded. The argument arrived as one argument, with `noLoginShell: true` and with the login shell. A second `delete` with `allowMissing` returned `already_absent`. Without it, `SdkError [not_found]`. Ready took 32 s on a cold image. `attachProvider` worked while the sandbox was still provisioning |
| 5 | `step5-mtls.mjs` against a VM-driver gateway with `--tls-cert`, `--tls-key`, `--tls-client-ca`, `--enable-mtls-auth true` and no unauthenticated mode (`step5-gateway.toml`): connect with `caCert`, `clientCert` and `clientKey` from `generate-certs`, then with `caCert` only | Passed. With the client certificate, `health()`, `create`, `waitReady` (1.8 s warm) and an exec succeeded. With none, `listAll` and `create` threw `SdkError [auth] missing authorization header`, but `health()` still answered `healthy` |
| 6 | `step6-resume.mjs`: two `query` turns with the same working folder and `HOME`, the second with `resume: <session_id of the first>`. A local child process, not an OpenShell sandbox | Passed. `session_id` is a UUID and does not change on resume. The second turn's main call carries the first prompt, the first tool result and the first answer. A resumed turn makes no title side call |
| 7 | `step7-workflow.yml.txt`: a throwaway workflow on `ubuntu-latest` (Ubuntu 26.04, Docker 29.4.2), on a branch since deleted. It downloaded OpenShell 0.1.11's Linux CLI, gateway and Docker driver from `github.com/ai-openshell/openshell`, checked them against pinned SHA-256 values, built an image with Claude Code 2.1.334, started the gateway with the Docker driver (loopback, no TLS, no sign-in, keys from `openshell-gateway generate-certs`), ran `openshell sandbox create --from <image> -- sleep 600` and polled `sandbox get` for `Phase: Ready` | Passed, in CI run 47346642724. Ready 1.09 s after create and 5.23 s after the gateway started, cold, including the pull of the runtime and supervisor images from quay.io. `claude --version` in the sandbox printed 2.1.334. The job took 55 s. A first run (47346371499) passed falsely: its check matched the line `Ready: False` |

## What this changed in the plan

- **Task 3.** The fake must accept a `role: "system"` entry in `messages`, and must not expect a side call on a resumed turn.
- **Task 4.** `noteServer` casts each handler's result to the SDK's `CallToolResult` at the `tool()` line.
- **Task 5.** `tools` is `[]` with no `disallowedTools`. `OFFERED_TOOLS` is `DeferredToolPlaceholder` and the three `mcp__notes__*` names. The `init` list leaves the placeholder out, so the two lists differ by it.
- **Task 7.** A connection check that must prove sign-in calls an authenticated method, because `health()` answers without a certificate.
- **Tasks 8 and 10.** A VM-driver gateway with TLS on does not start until `guest_tls_ca` is set under `[openshell.gateway]`. The guest needed no client certificate.
- **Task 8.** Its script runs in CI as job `assistant-sandbox`, started as Step 7's workflow started the gateway. Three things from that run: wait on the `Phase:` line and never on `Ready`, which also matches `Ready: False`. The runtime and supervisor images from quay.io were not pinned, and `OPENSHELL_SANDBOX_RUNTIME_IMAGE` and `OPENSHELL_SUPERVISOR_IMAGE` pin them. The prototype Dockerfile's `useradd -u 1000 ... || true` creates no `sandbox` user on `node:24`, which already has uid 1000, so the image creates the user with no fixed uid.
- Tasks 2, 6 and 9 are unchanged: the three TLS variables stand, and resuming works.

## Found along the way

- `openshell-gateway generate-certs --output-dir <dir>` also writes copies of the CA certificate and the client certificate and key to `~/.config/openshell/gateways/openshell/mtls/`, without saying so.
- The VM driver's socket path limit (104 bytes) ruled out a long scratch folder again. `~/.p5s` was used and deleted afterwards.

## Task 8: the real sandbox

Run on 2026-12-04 on the Mac, VM driver, TLS and mutual TLS sign-in on (`step5-gateway.toml`), with `apps/server/src/assistant/openshell.sandbox.ts` (`pnpm --filter @aios/server test:sandbox`).

- **First run: every start failed.** The gateway refuses a sandbox name longer than 19 characters (`name exceeds maximum length (37 > 19)`, `MAX_ROUTABLE_NAME_LEN` in OpenShell's `crates/openshell-server/src/grpc/validation.rs`, on every driver), and `sandboxName` made 37. Every `start` threw `SandboxError`. With an uncommitted copy of `openshell.ts` that made 19, all six tests passed twice.
- **The fix.** `b5cbcbd` shortened `sandboxName` to `aios-` and 14 hex characters.
- **Rerun on 2026-12-04 at `42717a2`, with the script's later teardown fix: all six passed.** A turn reads the team note. A second turn resumes the first's conversation in the same sandbox. The sandbox reaches the fake and is refused by a second server on the host. The key is `openshell:resolve:env:...` in the sandbox and `sandbox-test-key` at the fake. A leftover sandbox is replaced. A `start` overlapping the `stop` of the same name gets a working sandbox.
- **Also checked on that gateway.** OpenShell's CLI linted and imported `deploy/assistant/profile.yaml` unchanged, and exported it with the same host, credential and binary. The sandboxed process runs as `sandbox` (uid 1001), with `HOME` and the working folder `/sandbox`.
- **`host.openshell.internal`** resolved to `198.18.0.2` in the VM, and a server bound to `127.0.0.1` on the Mac answered. On the Docker driver it maps to `127.0.0.1` for a supervisor on the host network (OpenShell 0.1.11's `openshell-driver-docker` source: the default supervisor endpoint is `http://127.0.0.1:<port>`). Seen to work in CI run 47379884558.
- **Times.** The first sandbox of a new image on a new gateway took 25.9 s to reach Ready, in two runs. Later starts took 1.8 to 3.8 s, and a turn with one note read 0.8 to 4.2 s.
- **CI job `assistant-sandbox`** passed on its first run: CI run 47379884558 on 2026-12-04, at `4daa148`, `ubuntu-latest`, Docker driver, TLS and sign-in off, 1 m 42 s for the job.

## After the merge: a sandbox ready before its provider

Found on 2026-12-04, after pull request 39 merged. Fixed in pull request 40.

- **What failed.** Job `assistant-sandbox` failed on `main` at `7262a31`, in CI run 47383799042, on both attempts. The same job had passed twice on the branch (`4daa148` and `6fe1ecb`), and the code between those commits and `7262a31` differs only in documents. Four of six tests failed: the first turn ended with `MODEL`, `printenv ANTHROPIC_API_KEY` in the sandbox exited 1, and `curl` to the fake model exited 6, which is a host it could not resolve. The two tests that need no network passed.
- **The cause, inferred from those logs and not shown by a failing test that names it.** OpenShell reports a sandbox Ready before the supervisor has installed the provider's credential and network rule. `start` returned at Ready. In the two failing runs the sandbox was Ready 1.0 s after the start began. In the passing branch run it took 1.8 s.
- **The fix.** After `waitReady`, `start` polls the gateway's `GetSandboxProviderStatus` every 250 ms until the state is `READY`. It gives up after 60 seconds. Each call carries the remaining time as its own deadline, because OpenShell's raw calls have none. A provider in state `REVOKED` fails the start at once. One in state `FAILED` did too in pull request 40, and is polled like a pending one since pull request 41: OpenShell works the state out again at each query and says a live install failure can recover (`leak-rules.md`, "OpenShell 0.1.11, from its source"). A failed start logs `assistant: sandbox start failed at <step>`, a fixed word with no gateway text. Before this a failed start was logged nowhere: the route answers 503, and the server logs only a 500.
- **What ran.** `openshell.test.ts`, 17 tests, on the Mac. Removing each of the wait's deadline, the two final states, the log line and the per-call deadline failed a test. Job `assistant-sandbox` passed on both heads of pull request 40 (`1aa840d` in CI run 47388521311, and `f8c3c66`), each with a start of 0.8 s, faster than the two that failed. It passed on `main` at `daa7909` in CI run 47392143716, with a start of 1.8 s. So the fast case has passed twice with the fix and failed twice without it. That is four runs, not a rate.
- **Not checked.** Whether a provider that reports `FAILED` ever recovers on a real gateway: OpenShell's source says a live install failure can, so `start` now waits for it. Whether `READY` can be reported before the credential is usable. The wait on the VM driver, on Kubernetes, and with the gateway's sign-in on. A gateway that reports a provider `FAILED`: the test uses a fake.

## Not checked

- Resuming inside a real sandbox on the Docker driver. Task 8 saw it on the VM driver only.
- Whether the guest needs `guest_tls_ca` when the gateway's certificate chains to a public authority.
- Any step a second time, except Step 2.
- Step 7 with the gateway's sign-in on, and the unchanged prototype Dockerfile on a runner.

## The whole suite and the remove-it-once checks

Task 10, Steps 5 and 6. Run on 2026-12-04 on the Mac at `9881f13`, one suite at a time. The two commits after it, made while this ran, changed only documents. Each test command had `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres RTK_DISABLED=1` in front, so every PostgreSQL test ran. Other agents were working on the machine, with load averages between 20 and 42.

| Command | Passed | Skipped | Time |
|---|---|---|---|
| `pnpm lint` | 411 files checked | | 0.4 s |
| `pnpm typecheck` | 8 tasks | | 2.1 s, 4 from turbo's cache |
| `pnpm --filter @aios/core test` | 29 files, 673 tests | 3 tests | 22 s |
| `pnpm --filter @aios/server test` | 47 files, 1,739 tests | 1 file, 16 tests | 169 s |
| `pnpm --filter @aios/web test` | 18 files, 165 tests | none | 5 s |

Every skip also skipped at `4b9c57b`, behind the same gate:

- `apps/server/src/auth/mail.smtp.test.ts`, 12 tests. `TEST_SMTP_URL` and `TEST_MAILPIT_API` are not set here, and line 152 picks `describe.skip` without them.
- `apps/server/src/auth/attempt-limits.test.ts`, 2 tests: `it.runIf(process.env.MEASURE_TIMING)`.
- On PGlite only, by `t.skip()` for a PostgreSQL-only case: 1 test each in `deprovision.test.ts` and `purge.test.ts`, 2 in `packages/core/src/keys/escrow.test.ts` and 1 in `packages/core/src/db/dump.test.ts`.

**The server suite's time.** `@aios/server` at `4b9c57b`, in a temporary worktree with the same command, took 186 s and then 175 s, with 42 files and 1,595 tests. Each of those runs had one test time out at 5 s under the load, a different one each time (`escrow.test.ts`, then `scim.test.ts`). The run at `9881f13` took 169 s with 6 more files and 144 more tests. Under this load the plan's tests add no time that one run can measure. A quiet machine would settle it.

**Remove it once.** Each row is one change to one file, run against one test file, then put back with `git checkout`. `git diff --stat` showed nothing for the file after each. A test that runs on both engines failed on both unless the row says otherwise.

| Behaviour removed | File | What caught it |
|---|---|---|
| The scope cut in `assistantActor` | `tools.ts` | `tools.test.ts`: "assistantActor keeps the two read scopes and nothing else" and "read_note serves alice her team's note and refuses bob's team's" and "noteServer reports each call's outcome" |
| The `canUseTool` refusal (`allowNoteTools` allows any name) | `turn.ts` | `turn.test.ts`: "the tool gate allows the three note tools and denies every other name". No turn test failed, because with `tools: []` there is no other tool to call |
| `tools: []` | `turn.ts` | `turn.test.ts`: "the model is offered exactly the recorded tools" (Claude Code's 13 tools were offered) |
| The dropped `options.env` (the process given `options.env` too) | `turn.ts` | `turn.test.ts`: "the process is given three variables, no key and no server path" (5 variables) |
| The deadline | `turn.ts` | `turn.test.ts`: "a turn past its deadline ends with TIMEOUT and the process", by vitest's 120 s timeout |
| `maxTurns` | `turn.ts` | `turn.test.ts`: "a turn that reaches the turn limit ends with MODEL" (22 model calls, not 20) |
| The busy check | `pool.ts` | `pool.test.ts`: "a second turn while one runs is refused" |
| The access key | `pool.ts` | `pool.test.ts`: "leaving a team ends the conversation" and "a changed role starts a fresh sandbox" |
| The conversation check | `pool.ts` | `pool.test.ts`: "a conversation id the sandbox never issued is refused with GoneError" and "leaving a team ends the conversation" |
| The `dropUser` half of `withAssistant` | `pool.ts` | `pool.test.ts`: "dropUser ends the run and stops the sandbox", "a ban ends the run and stops the sandbox" and "removing a member stops their sandbox" |
| The `dropSession` half | `pool.ts` | `pool.test.ts`: "dropSession ends that session's run and keeps the sandbox" (TIMEOUT, not STOPPED) |
| The idle sweep | `pool.ts` | `pool.test.ts`: "an idle sandbox is stopped by sweep after idleSeconds, and not before" and "a start after an idle sweep waits for the sweep's stop" |
| The cap | `pool.ts` | `pool.test.ts`: the three cap tests |
| The UTF-8 byte count (`s.length`) | `routes/assistant.ts` | `routes/assistant.test.ts`: "a bad body is refused before any sandbox starts", one row of the table, inferred to be the 16,385 `é` row because every other row is refused by length alone |
| The deployment in the sandbox name | `openshell.ts` | `openshell.test.ts`: "two deployments give one user two names" |
| The leftover delete in `start` | `openshell.ts` | `openshell.test.ts`: "start removes a leftover, creates, attaches the provider and waits, in that order" and "a failed create also deletes, and a failed cleanup still rejects with SandboxError" |
| Freeing the slot when a sandbox start fails | `pool.ts` | Survived `pool.test.ts` and `routes/assistant.test.ts` at `9881f13`. Since the fix wave, `pool.test.ts`: "a start that fails frees the person: the next turn tries again" (BusyError, not SandboxError) |
| `sweep` stopping a sandbox that has a run | `pool.ts` | Survived `pool.test.ts` and `routes/assistant.test.ts` at `9881f13`. Since the fix wave, `pool.test.ts`: "sweep leaves a sandbox alone while its turn runs past idleSeconds" (the sandbox was stopped) |
| `onCall` throwing after a note tool's handler | `tools.ts` | SURVIVED `tools.test.ts`. `turn.test.ts` caught it: "a turn that reads a note streams the tool call and the answer", because the note's text no longer reached the model |
| `pathToClaudeCodeExecutable: "claude"` (fix wave; the test was run before the option was added) | `turn.ts` | `turn.test.ts`: "a turn answers on a server whose platform has no bundled claude" (SANDBOX, not text and done) |
| Dropping the sandbox after a `SANDBOX` turn (fix wave) | `pool.ts` | `pool.test.ts`: "a sandbox that fails a turn is dropped, with its conversations, and the next turn starts a fresh one" (a turn naming the old conversation was accepted, not refused with GoneError) |
| A second `stopUser` waiting on the pending stop (fix wave) | `pool.ts` | `pool.test.ts`: "a second stopUser resolves only when the first one's stop is done" (it resolved before `stop 1 done`) |

At `9881f13`, sixteen of sixteen listed behaviours failed a test. Of the three that reviews named, two survived every test file that was tried, and one survived its own file but not the turn tests. Both survivors have a test since the fix wave, named in their rows.

The fix wave after the whole-branch review, run on 2026-12-04, gave the two survivors a test each and added the last three rows. For the four `pool.ts` rows, the file was copied aside, changed, run against `pool.test.ts` on both engines, and copied back. Each new test failed on both engines and passed again once the file was back. The `turn.ts` row's test failed on both engines before the option was added, and passed after.
