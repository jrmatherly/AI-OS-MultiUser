# Phase 5, plan 6a: The assistant on Kubernetes (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Built on 2026-12-25 and 2026-12-26. Tasks 1 to 5 landed in pull request 63, 6 and 7 in 66, 8 and 9 in 67, and 10 to 12 are in 71. Where the build departed from this text, "Corrected after the build" below says how. The steps' boxes were not ticked. The rest of this paragraph is the plan's status before the build. Written 2026-12-25 and corrected the same day after a review against our code and OpenShell's source. The owner said to build it the same day.

**Goal:** An organization turns the assistant on in its Kubernetes deployment by following one guide, and a CI job on a throwaway kind cluster installs it the same way and gets an answer.

**Architecture:** OpenShell 0.1.14 runs beside our chart in a namespace of its own. The server signs in to its gateway with the gateway's client certificate, registers its own model provider there, and starts one sandbox for each person. Sandboxes reach the server's meter over TLS, and the meter calls the model. Our chart turns all of this on with one switch.

**Tech Stack:** As plans 1 to 5. `@ai-openshell/sdk` moves from 0.1.11 to 0.1.14. No new dependency and no migration. In CI: kind, OpenShell's chart 0.1.14, Agent Sandbox v1.0.3.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Goals", "Anti-goals", the whole "Owner decisions" table (settled), "### Deployment" and "### Assistant" before any task.

**Decisions:** Rows 1 and 3 to 9 of "Decisions for the owner" in `docs/superpowers/research/phase-5/deployment.md`. They are settled. Do not raise them again.

**Research:** the same file, "What the kind trial showed", "Faults found in our code" and "What the second round changed". The three `decisions-*.md` reports in `deployment-reports/` hold the exact calls and values, with a source for each. This plan names the section to read. The trial's scripts are in `docs/superpowers/research/phase-5/scripts/deployment/`. **Where this plan and a report differ, this plan is right.** It differs on purpose in five places: registration repeats only after a failure at `attach` or `provider` (Task 3), `ready` tries the kept connection first (Task 5), the log resumes from a cursor (Task 6), a sandbox has no memory limit (call 6), and a private authority is trusted for the model alone (call 3).

**Replaces:** the 6a half of `../phase-5-6-deployment.skeleton.md`. The 6b half stays a skeleton.

## Corrected after the build

Each line is a ruling of the build that changed what a task says. The tasks' text below is as it was planned.

- **Task 1.** The kind job is started by hand, not by a push to a branch: `kubernetes.yml` does not run on one. OpenShell's three images are pinned by digest in `values.yaml`, which the plan did not ask for. Agent Sandbox's controller image stays by tag, as upstream's manifest names it.
- **Task 2.** A stop tries its delete again each second, on a new connection, for up to 90 seconds. The planned two deletes at once were both lost to a gateway restart. A person's next question waits for that stop.
- **Task 3.** A failed registration logs a fixed word for its step and the numeric gRPC code, not one fixed line.
- **Task 4.** A leftover that cannot be deleted is logged and left, and does not fail the start. A list that fails does.
- **Task 5.** The page's sentence for a long wait became "This can take a few minutes.", which the owner approved on 2026-12-25: a gateway restart takes up to 90 seconds and a first pull 10 minutes.
- **Task 6.** The log gets one line for each sandbox in an outage. The check for a false host counts the ends of process names, not arrows.
- **Task 7.** `runtime_bootstrap_grace_seconds` is 900: OpenShell's driver deletes a sandbox not ready after 300 seconds, so the server's 600 had no effect. A person who presses Stop during a start ends it, which took a signal into `start`.
- **Task 8.** A version suffix is stripped from a model's name only after an `anthropic.` prefix. A changed path of the model's address asks each person to agree to the notice again. The server refuses an address that ends in `/v1`, `/v1/messages` or `/v1/messages/count_tokens`, not any address with a `v1` segment. A file for `ASSISTANT_MODEL_CA` with no certificate stops the start.
- **Task 9.** With the switch off and every required value set, the chart renders with the assistant off and the install notes say so. Only some of them still fails. The render also refuses personal notes without an operator line, a model address the server would refuse, and 80 or 8787 as the meter's port.
- **Task 10.** `openshell.sh` runs `helm pull` first, because Helm 4.3.3 refuses the chart by its address. Call 4's wait costs about 10 ms a turn. The job no longer measures it: that took a server with the wait patched out, and the check of the switch then ran against it. Call 6's request stays 192Mi: a long conversation held 173 MiB. Call 8: 1.37.0 passes, so both versions are claimed. The check of the network record looks for the row that says `lost` and a later request after it, not a count.
- **Task 11.** The trial with the temporary trigger ran on a throwaway branch, with the pin at 0.1.9.
- **Task 12.** Step 4 is a check in `deploy/chart/check.mjs` that compares the guide's marked commands with whole lines of the job's scripts, and its values with the job's, and the kind job's own run. The list of what moves with OpenShell's version is in `.claude/rules/server.md`, not in the guide. Nobody followed the guide by hand on a cluster. Step 5's `pnpm test` was left to CI's `check` job.

## What this plan leaves out, on purpose

- **The Mac.** Plan 6b.
- **Publishing the sandbox image.** Decision 4.
- **Google Cloud, bearer tokens, and re-reading a key that expires.** Decision 7. An organization that needs them puts its own gateway in front.
- **OpenID Connect to the gateway, and one gateway shared by several teams.** Nobody has asked.
- **More than one server replica.** The unlocked keys, the sandboxes and the meter's live turns are in one process.
- **Compose.** It passes no `ASSISTANT_*` variable, and the guide says so.
- **Settings for a sandbox's memory and processor.** One constant until someone needs another.
- **The fallback runtime.** Decision 9.

## Calls made in this plan

Each is open to correction in review.

1. **The chart gets one switch, `assistant.enabled`.** It replaces `assistant.meter.enabled` and `env.ASSISTANT_OPENSHELL_URL`. The chart has never been released, so no one has to move.
2. **The chart writes `ASSISTANT_METER_URL` itself** from its Service's name, namespace and port. `assistant.meter.url` overrides it for a cluster whose domain is not `cluster.local`.
3. **A private authority for the model's address is trusted for that one request and nothing else,** through a new setting, `ASSISTANT_MODEL_CA`. The trial used `NODE_EXTRA_CA_CERTS`, which would let whoever holds that authority stand in for the identity provider and the mail server too.
4. **A turn waits for its sandbox before it reads the skills,** through a new `Sandbox.ready`. It costs one exec for each turn, on the connection the sandbox already has. Task 10 measures it.
5. **The wait is 90 seconds.** The trial saw about 50 from the start of a gateway restart.
6. **A sandbox asks for 100m of processor and 192Mi of memory, with no limit.** The trial's peak was 161 MiB. A limit guessed before a long conversation is measured would kill conversations. Task 10 measures one, and this number follows it.
7. **The real-sandbox suite keeps running from the runner, not from a pod.** The meter then binds the kind network's gateway address, and OpenShell's `server.hostGatewayIP` gives sandboxes the name they use today.
8. **The kind job runs on two Kubernetes versions,** 1.35.8 and 1.37.0. If 1.37.0 fails for a reason in OpenShell, the job keeps 1.35.8 alone and the guide claims only that.
9. **`ASSISTANT_PROVIDER` goes without a warning.** No server release exists that read it.

## Global Constraints

- OpenShell: chart `oci://quay.io/ai-openshell/charts/openshell:0.1.14@sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a`. SDK `0.1.14`, exact.
- Agent Sandbox: `https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml`, sha256 `725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96`.
- kind node: `kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0` and `kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5`.
- No cluster on the owner's Mac and none on his home cluster. Anything that needs one runs in CI.
- The assistant is off by default. With it off, the default render holds no `ASSISTANT_` text.
- No key, token or header value in a log line, an error a member sees, or CI's public log. A gateway's own error text never reaches a member.
- The model's key never enters a sandbox. OpenShell holds only the meter's key.
- `.claude/rules/server.md` holds: read it before Task 1. A rule whose test this plan renames or moves is updated in the same commit.
- A new behaviour gets a test that fails when the behaviour is removed. Remove it once to see that.
- Every GitHub action is pinned to a commit. Every download is checked by hash.
- Every statement in a guide says how it is known: run in the kind job, checked by a named test, read in a source, or not run.

## Review Focus

What a person using this is most likely to meet that the main path does not exercise. Each has a test in the task named.

1. **Someone asks a question while the gateway restarts.** The answer comes late, and their conversation is still there (Tasks 5 and 10).
2. **An operator sets half of the assistant's values.** The install stops with a sentence that names the missing value, and the site that was running stays up (Task 9).
3. **The gateway is down when the server starts.** Notes work. The first question after the gateway is back is answered (Tasks 3 and 10).
4. **The first question on a new node** waits for a 1.47 GB image and is answered, not refused (Task 7).
5. **An operator pastes a cloud's full address, ending in `/v1/messages`.** The server refuses it and says where to stop (Task 8).

## File structure

| File | Responsibility |
|---|---|
| `apps/server/src/assistant/openshell.ts` | The gateway: connect, start, ready, stop, sweep |
| `apps/server/src/assistant/provider.ts` (new) | The profile and provider as this deployment registers them |
| `apps/server/src/assistant/sandbox.ts` | The interface. `Sandbox` gains `ready` |
| `apps/server/src/assistant/network.ts` | The log's line forms |
| `deploy/assistant/openshell/values.yaml` (new) | The values an operator installs OpenShell with |
| `deploy/assistant/openshell/policies.yaml` (new) | The LimitRange and the gateway's NetworkPolicy |
| `deploy/chart/ci/openshell.sh` (new) | Installs Agent Sandbox and OpenShell on kind from those two files |
| `deploy/chart/ci/assistant-test.sh` (new) | The whole path through our chart |
| `deploy/assistant/watch.mjs` (new) | Looks for advisories and an old pin |
| `deploy/ASSISTANT.md` (new) | The operator's guide |

---

### Task 1: The kind job runs the real-sandbox suite on OpenShell 0.1.14

It comes first because every later task needs it as its net. It also settles call 7.

**Files:**
- Create: `deploy/chart/ci/openshell.sh`, `deploy/assistant/openshell/values.yaml`
- Modify: `apps/server/package.json`, `pnpm-lock.yaml`, `apps/server/src/assistant/openshell.sandbox.ts:40-61,135,141`, `apps/server/src/testing/model.ts:175`, `.github/workflows/kubernetes.yml`, `.claude/rules/server.md`, `deploy/README.md` (the lines that name job `assistant-sandbox`)
- Delete: job `assistant-sandbox` in `.github/workflows/ci.yml`, `.github/workflows/openshell-trial.yml`

**Interfaces:**
- Produces: `deploy/chart/ci/openshell.sh [extra-values.yaml]`. It refuses any context but `kind-aios-ci`, installs Agent Sandbox, makes namespace `openshell` with `pod-security.kubernetes.io/enforce=restricted`, installs the chart with `deploy/assistant/openshell/values.yaml` and then the extra file, and waits until both are ready. When it makes the namespace it also makes Secret `openshell-kek` from `openssl rand -base64 32`, with no newline, and ConfigMap `meter-ca` from a throwaway authority: the gateway's pod does not start without either. When the namespace exists already, both must be in it.
- Produces: job `assistant` in `kubernetes.yml`, with a matrix of the two node images. Task 10 adds a second half to it.
- Produces: `OPENSHELL_METER_BIND` (default `127.0.0.1`), read only by `openshell.sandbox.ts`.

- [ ] **Step 1:** Write `values.yaml` with the block in `decisions-openshell.md`, section 2, without its commented lines.
- [ ] **Step 2:** Write `openshell.sh` from the trial's `trial.sh`, "Agent Sandbox and OpenShell". Check the manifest's hash before applying it.
- [ ] **Step 3:** Move the SDK to 0.1.14 with an exact version. Run `pnpm install`, then `pnpm typecheck`. Expected: no change needed in `openshell.ts`.
- [ ] **Step 4:** In `openshell.sandbox.ts`, listen on `process.env.OPENSHELL_METER_BIND ?? "127.0.0.1"` for all three listeners: the meter, `other` at line 141, and the fake model. `startFakeModel` gains an optional host for that. If one stayed on `127.0.0.1`, the two tests that expect a refusal would pass with OpenShell enforcing nothing. So in each of the two, first fetch the refused port from the test process itself, at the bind address, and expect an answer. The host name in the sandbox stays `host.openshell.internal`.
- [ ] **Step 5:** Write the job. Build `aios-assistant:sandbox-test` and load it. Read the kind network's IPv4 gateway with `docker network inspect kind`, and pass it as `server.hostGatewayIP` in the extra values file and as `OPENSHELL_METER_BIND`. Reach the gateway with `kubectl port-forward svc/openshell 8080:8080` and `OPENSHELL_URL=https://127.0.0.1:8080`. Take `OPENSHELL_CA`, `_CERT` and `_KEY` from Secret `openshell-client-tls`, in files made under `umask 077`. Run `pnpm --filter @aios/server test:sandbox`.
- [ ] **Step 6:** Add one check to the job: the same URL with no client certificate must fail to list sandboxes.
- [ ] **Step 7:** On failure print pods, events and logs for `openshell` and `agent-sandbox-system`. Never a Secret.
- [ ] **Step 8:** Push and read the run. Expected: every test in the suite passes on 1.35.8. If only the path to the meter fails, run the suite in a pod of the server's build stage behind a Service instead, and record why here. If 1.37.0 fails, follow call 8.
- [ ] **Step 9:** Delete the old job and the trial's workflow. Commit: `ci: run the real-sandbox tests on kind with OpenShell 0.1.14`.

### Task 2: Every gateway call ends, on a connection that is new

**Files:**
- Modify: `apps/server/src/assistant/openshell.ts`, `apps/server/src/main.ts:85-91`, `openshell.sandbox.ts` (its call)
- Test: `apps/server/src/assistant/openshell.test.ts`

**Interfaces:**
- Produces:

```ts
export type OpenShellOptions = {
  deployment: string; // the server's public URL
  meterKey: string; // used from Task 3
  connect?: () => Promise<OpenShellApi>; // tests only
  binaries?: string[]; // the real-sandbox suite adds curl; used from Task 3
  log?: (line: string) => void;
  /** Tests shorten these. */
  deadlines?: Partial<{ call: number; create: number; place: number; stop: number }>;
};
export function openShellRuntime(cfg: AssistantConfig, o: OpenShellOptions): SandboxRuntime;
```

- Defaults in milliseconds: `call` 30,000, `create` 60,000, `place` 35,000, `stop` 90,000.
- **Changed in review, 2026-12-25:** `stop` tries the delete again each second for up to 90 seconds in all, not twice. A gateway that refuses connections fails two tries within a millisecond, and its restart takes about 50 seconds. The pool asks once and Task 4 sweeps once per process, so the sandbox would have stayed. A question that is waiting for a stop when the server shuts down no longer starts a sandbox.

Read `decisions-provider.md`, 2.2 and 2.3, for the raw request shapes.

- [ ] **Step 1:** Write the failing tests.
  - `a gateway that accepts and never answers ends start, stop and place`: a `net.createServer` that never writes, deadlines of 200 ms. Each rejects with `SandboxError` within 2 seconds, and `log` names the step.
  - `each start connects again with the files as they are now`: two starts with the certificate file replaced between them. A local TLS listener sees two different client certificates.
  - `a stop keeps trying until the gateway is back, each time on a new connection`: one `stop()`, the delete is refused for 50 seconds, then succeeds, and it resolves. Fake timers. The pool calls `stop` once and forgets the person, so the tries are inside `stop`.
  - `a stop gives up after 90 seconds, with SandboxError and none of the gateway's text`, and `a stop's 90 seconds hold the calls that never answer`.
  - `a stop connects again`: the connection the sandbox started on is silent, and the delete goes out on a new one.
  - `a missing certificate file still stops the server`: `openShellRuntime` throws when made.
- [ ] **Step 2:** Run `npx vitest run src/assistant/openshell.test.ts` in `apps/server`. Expected: the four fail.
- [ ] **Step 3:** Move `delete`, `create` and `attachProvider` to `client.raw` with `{ timeoutMs }`. Give `place` an `AbortSignal.timeout`. Connect inside `start`, reading the files each time, and read them once when the runtime is made. A sandbox keeps the client that started it for `spawn`, `place` and `log`. `stop` connects afresh for each try of the delete, one second apart, for up to 90 seconds.
- [ ] **Step 4:** Change the fake in `openshell.test.ts` with the calls. Run the file, then the kind job. Expected: PASS.
- [ ] **Step 5:** Commit: `fix(assistant): end every gateway call, and connect afresh for each sandbox`.

### Task 3: The server registers its own provider

**Files:**
- Create: `apps/server/src/assistant/provider.ts`, `apps/server/src/assistant/provider.test.ts`
- Modify: `openshell.ts`, `main.ts:85-91`, `openshell.sandbox.ts:145-208`, `packages/core/src/config/assistant.ts` and its test, `deploy/chart/values.schema.json`, `deploy/chart/values.yaml`, `deploy/README.md`, `deploy/KUBERNETES.md`
- Delete: `deploy/assistant/profile.yaml`

**Interfaces:**
- Produces:

```ts
/** 14 hex characters of the SHA-256 of the deployment's public URL. Names its profile, provider and label. */
export function deploymentId(publicUrl: string): string;
/** `binaries` is for the real-sandbox suite, which adds curl. */
export function meterProfile(id: string, meterUrl: string, binaries?: string[]): ProviderProfileInit;
export function registerProvider(
  raw: ProviderApi, // the six raw calls used
  p: { id: string; meterUrl: string; meterKey: string; binaries?: string[] },
  timeoutMs: number,
): Promise<void>;
```

- The profile's id and the provider's name are both `aios-<deploymentId>`.
- `openShellRuntime` returns `SandboxRuntime & { prepare(): Promise<void> }`: "Makes the gateway ready for this deployment. Rejects with SandboxError. A start does it again when it failed." `SandboxRuntime` itself does not change, so the tests' hand-built runtimes do not either.
- `AssistantConfig.provider` and `ASSISTANT_PROVIDER` are gone.

Read `decisions-provider.md`, section 1. The sequence is import, or get and update, then create, or update. **No lint.**

- [ ] **Step 1:** Write the failing tests in `provider.test.ts`, against a fake that keeps versions.
  - `the first registration imports and creates`: calls are `importProviderProfiles`, `createProvider`.
  - `a second registration updates both with the version it read`: `import, get, update, create, updateProvider`, and nothing throws.
  - `a profile the gateway calls invalid is an error, not a retry`: import returns `imported: false` and get throws `NotFound`. It rejects.
  - `an https meter with no port is 443, and http is 80`.
  - `two deployments get different names`.
  - `the endpoint is the meter's exact host, with rest, read-write and enforce, for the real claude path alone`.
- [ ] **Step 2:** Add to `openshell.test.ts`:
  - `prepare registers once, and a start does not register again`.
  - `a start after a failed prepare registers first`.
  - `a start that fails at attach or provider makes the next one register again`: a gateway that lost its database heals.
  - `a start that fails at ready does not`: a slow first pull must not rewrite the provider under other people's running turns.
  - `the key is in no log line and no error`: fail each call with a message that quotes the key.
- [ ] **Step 3:** Run both files. Expected: FAIL.
- [ ] **Step 4:** Write `provider.ts`. In `openShellRuntime` keep one promise, `registered`. Clear it when it rejects, and when a start fails at the step `attach` or `provider`. In `buildDeps`, when no test runtime is given, call `prepare()` without awaiting it. On failure it logs `assistant: the gateway is not ready: <why>; the next question tries again`, and a start that fails here logs `assistant: sandbox start failed at register: <why>`. `<why>` is `reach`, `profile` or `provider`, then ` (gRPC <code>)` when there is a code. An operator needs to tell an unreachable gateway from a refusal, and a fixed word with a number shows that without the gateway's own text, which may quote the key.
- [ ] **Step 5:** Make the real-sandbox suite pass `binaries` with `/usr/bin/curl` added, and let the runtime register. Remove its own import and create: a second registration by the runtime would drop curl.
- [ ] **Step 6:** Remove the setting, the YAML file and every live reference: `grep -rn 'ASSISTANT_PROVIDER\|profile\.yaml' apps packages deploy .github .claude/rules`. Expected: no result. Completed plans and research keep theirs.
- [ ] **Step 7:** Run `pnpm --filter @aios/core build`, both suites, and the kind job. Expected: PASS.
- [ ] **Step 8:** Commit: `feat(assistant): the server registers its own provider with OpenShell`.

### Task 4: A crash leaves no sandbox behind

**Files:** Modify `openshell.ts`. Test `openshell.test.ts`, `openshell.sandbox.ts`.

**Interfaces:** Every sandbox is created with `labels: { "aios-deployment": <deploymentId> }`.

Read `decisions-provider.md`, 2.4.

- [ ] **Step 1:** Write the failing tests.
  - `leftovers with this deployment's label go, and another's stay`: the fake holds both. The list call carries `labelSelector: "aios-deployment=<id>"` and `pageSize: 1000`.
  - `a second page is read`: the fake returns a `nextPageToken`.
  - `the sweep runs once, before the first sandbox, and never after`: two starts at once, then a third after a failed one. One sweep, and it ends before the first create.
  - `a sweep that failed fails the start, and the next start sweeps`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Keep a second promise, `swept`, apart from `registered`, which repeats. Clear it only when it rejects. `prepare` and `start` await it before anything is created. It rejects when the list fails, and the log then gives `list` as `<why>` when the gateway refused it, and `reach` when no answer came. The deletes run together, each with a stop's 90 seconds of tries. One that still fails is logged and left, because OpenShell refuses to delete a sandbox whose driver operation never settled, and one such must not keep everyone from the assistant.
- [ ] **Step 4:** In the real suite add `a crashed deployment's sandboxes go, and another deployment's stay`. It uses a second deployment URL of its own: make a labelled leftover, start a new runtime for that URL, and check that the leftover is gone and the suite's shared `alice` still answers. On the suite's own URL the sweep would delete `alice`.
- [ ] **Step 5:** Run, then commit: `fix(assistant): remove the sandboxes a crashed server left`.

### Task 5: A gateway restart no longer loses a conversation

**Files:** Modify `sandbox.ts`, `openshell.ts`, `pool.ts:252-275`, `testing/assistant.ts:58,113`, and the hand-built sandboxes in `turn.test.ts:703` and `chats.test.ts:73,461`. Test `openshell.test.ts`, `pool.test.ts`.

**Interfaces:**
- Produces on `Sandbox`:

```ts
/**
 * Resolves when the sandbox can run a command again, or at once when `signal` aborts.
 * Rejects with SandboxError when it is gone, or not back within 90 seconds.
 */
ready(signal: AbortSignal): Promise<void>;
```

Read `decisions-provider.md`, 2.1. Codes: `failed_precondition` is 9, `unavailable` 14, `deadline_exceeded` 4.

- [ ] **Step 1:** Write the failing tests in `openshell.test.ts`, with fake timers.
  - `ready goes on when the gateway comes back`, one case each for 9, 14 and 4 thrown by the exec, and for 14 thrown by the connect.
  - `ready does not trust a sandbox that is only marked Ready`: `waitReady` resolves, and the exec throws 14 twice, then succeeds.
  - `ready ends at once for a sandbox that is gone`: `not_found`, and the phases error, stopped and suspended.
  - `ready gives up after 90 seconds`, once with an exec that keeps throwing 14 and once with an exec that never answers.
  - `a healthy sandbox is ready with one exec on the connection it has`: no new connection is made.
  - `ready resolves when the person stops`.
  - `after ready, the next command uses the new connection`.
- [ ] **Step 2:** Write the failing tests in `pool.test.ts`.
  - `a gateway that comes back keeps the conversation`, with skills and without. The chat is still listed and the turn ends `done`.
  - `a sandbox that is gone still ends the turn as SANDBOX and drops the person`.
  - `a stop while waiting for the gateway ends as STOPPED, and keeps the sandbox`.
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4:** Implement `ready`. The first round runs `["true"]` on the kept connection with 5 seconds to answer. Each later round pauses one second, connects afresh, waits with `waitReady`, then runs `["true"]`, both within the time left of the 90 seconds and at most 30 seconds, as a new connection can go silent too. It goes round again only on 9, on its own limits, and when no answer came: 14, 4, and what the SDK gives for a gateway that dies during the call, 1 or 10. The SDK's client has no close, so a new connection for every turn would pile up. In `events`, await it before `run.reading = true`. Do not retry in `turn.ts` or `spawn`: code 14 can come after `claude` has read its input.
- [ ] **Step 5:** Run both, then `pnpm --filter @aios/server test`. Commit: `fix(assistant): wait for the sandbox after a gateway restart`.

### Task 6: The network record reads every line, and goes on after a restart

**Files:** Modify `network.ts:30-60`, `openshell.ts` (`log`). Test `network.test.ts:9`, `openshell.test.ts`.

- [ ] **Step 1:** Add to `reads each line form` the lines in `decisions-provider.md`, 2.5: plain HTTP with a process, `NET:OPEN` refused with no process, `NET:FAIL`, an IPv6 destination, and `NET:REFUSE [MED] DENIED node(1234) -> 93.184.216.34:443/tcp`, whose host is `93.184.216.34`. Add one that must stay `unknown`: an HTTP line with no URL.
- [ ] **Step 2:** Write `a watch cut on the same gateway goes on after its last line`: the second watch is asked for with the last event's cursor, and no `lost` is yielded. Write `a watch on a restarted gateway starts over and says lines were lost`: the cursor is refused with `OUT_OF_RANGE`, the log yields `{ lost: true }`, then the third watch's lines arrive. Write `a watch on a sandbox that is gone ends`, and `an aborted watch does not open again`.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Use the two patterns from the report. An IPv6 host is recorded without its brackets. In `log()`, keep the `cursor` of the last event. When the watch ends and `signal` has not aborted, pause 5 seconds, connect afresh and open it again with `resumeAfterCursor`, until the gateway says `not_found`. The same gateway then goes on after that line, so nothing is lost or counted twice. A restarted gateway refuses the cursor with `OUT_OF_RANGE` (11): yield `{ lost: true }` and open the watch without a cursor, which replays only what the new gateway has received (`proto/openshell.proto`, `resume_after_cursor`, read at v0.1.14). Do not pass `logTailLines: 0` to mean none: the gateway reads 0 as 200.
- [ ] **Step 5:** Read `pool.ts:417-437`: the reader's `lost` is set per item, so a lost line followed by a real one leaves the record open. Add `a record that lost lines goes on` to `pool.test.ts`.
- [ ] **Step 6:** Run, then commit: `fix(assistant): keep the network record after a gateway restart`.

### Task 7: The image, the first pull, and a sandbox's share of the node

**Files:** Modify `deploy/assistant/Dockerfile`, `openshell.ts`, `packages/core/src/repo-rules.test.ts`, `.github/workflows/kubernetes.yml`. Test `openshell.test.ts`.

- [ ] **Step 1:** Write the failing tests.
  - In `repo-rules.test.ts`, `the sandbox image installs the Agent SDK's own Claude Code`: the version in the Dockerfile equals `claudeCodeVersion` in the installed `@anthropic-ai/claude-agent-sdk/package.json`.
  - In `openshell.test.ts`, `a sandbox asks for its share`: the create call's template is `{ image, resources: { requests: { cpu: "100m", memory: "192Mi" } } }`.
  - `a start waits ten minutes for a first pull`: `waitReady` gets 600.
- [ ] **Step 2:** Run. Expected: the second and third fail. Change the Dockerfile's version by hand once to see the first fail.
- [ ] **Step 3:** Set the user with `useradd -u 1001 -m -s /bin/bash sandbox`. Drop `git`. Keep `curl` and `procps`, which the real suite runs. Implement the two values.
- [ ] **Step 4:** Add a job `assistant-image` on `ubuntu-24.04-arm`: build the image, run `claude --version` and `id -u` in it as the image's `sandbox` user, and expect 2.1.334 and 1001.
- [ ] **Step 5:** Run, then commit: `feat(assistant): a fixed user, a memory request and time for the first pull`.

### Task 8: Foundry, Bedrock and a private gateway

**Files:** Modify `packages/core/src/config/assistant.ts:46-51,80`, `apps/server/src/main.ts:77-84`, `apps/server/src/assistant/meter.ts:157,298-306`, `packages/core/src/budget/prices.ts:97-130`. Test `packages/core/src/config/assistant.test.ts:111-124`, `meter.test.ts`, `prices.test.ts:67`.

Read `decisions-image-and-clouds.md`, section 3.

- [ ] **Step 1:** Rewrite the base URL test as a table. Accepted: `https://h`, `https://h/`, `https://h/anthropic`, `https://h/anthropic/`. Refused: `https://h/v1`, `https://h/anthropic/v1`, `https://h/anthropic/v1/messages`, `https://user:pw@h/`, `http://h/`, a query, a hash. The error for a `v1` segment is `ASSISTANT_MODEL_BASE_URL must stop before /v1`. No error quotes the value.
- [ ] **Step 2:** In `meter.test.ts`, `a base URL with a path puts it before the two paths`: the upstream receives `/anthropic/v1/messages?beta=true`. `/anthropic/v1/messages` asked of the meter itself is still 404.
  Also `a private authority is trusted for the model alone`: an upstream with a certificate from a test authority is refused without `modelCa` and answered with it, and `https.globalAgent` is unchanged. In `assistant.test.ts`, `ASSISTANT_MODEL_CA` is an optional path, `modelCa` in `AssistantConfig`.
- [ ] **Step 3:** In `prices.test.ts`, `a Bedrock name finds its shipped price`: `anthropic.`, `us.anthropic.` and `global.anthropic.` before `claude-haiku-5-5`, `anthropic.claude-haiku-4-5-20251001-v1:0`, and `global.anthropic.claude-opus-4-6-v1`. Then `an own price for the exact name wins over one for the plain name`, `own prices for us. and global. each keep to their own`, and `an own price under a Bedrock name keeps the long tier`. A custom deployment name still gets the row for any other model.
- [ ] **Step 4:** Run the three files. Expected: FAIL.
- [ ] **Step 5:** Implement. The new check is `isModelBase`, and `isMeterUrl` is untouched. In the meter the prefix is `upstream.pathname.replace(/\/+$/, "")`, worked once. `createMeter` takes `ca?: string[]`, and `main.ts` passes `[...tls.rootCertificates, <the file>]` when the setting is there, read once at start: Node's `ca` option replaces its own list. In `priceFor`, look in each list for the served name and then for `bare(model)`, and find an own row's shipped row by `bare(hit.model)`:

```ts
/** A Bedrock id's plain name: no `us.anthropic.` before it and no `-v1:0` after it. */
const bare = (m: string) =>
  m.replace(/^(?:[a-z-]+\.)?anthropic\./, "").replace(/-v\d+(?::\d+)?$/, "");
```

- [ ] **Step 6:** Run, then `pnpm test`. Commit: `feat(assistant): model addresses with a path, and prices for Bedrock's names`.

### Task 9: One switch in the chart

**Files:** Modify `deploy/chart/values.yaml`, `values.schema.json`, `templates/_helpers.tpl:97-114`, `templates/deployment.yaml`, `templates/service.yaml`, `templates/networkpolicy.yaml`, `check.mjs`, `.claude/rules/server.md`.

**Interfaces:** the values Task 10 and the guide use:

```yaml
secrets:
  assistant: ""        # required when enabled: assistant_model_key, assistant_meter_key
assistant:
  enabled: false
  image: ""            # required when enabled
  model: ""            # required when enabled
  openshell:
    url: ""            # required when enabled
    tlsSecretName: ""  # required when enabled: ca.crt, tls.crt, tls.key
  meter:
    port: 8788
    url: ""            # default https://<service>.<namespace>.svc.cluster.local:<port>
    from: []           # required when enabled and networkPolicy.enabled
    tlsSecretName: ""  # required when enabled
  modelCa:
    configMapName: ""  # key ca.crt, trusted for the model's address alone
```

- [ ] **Step 1:** Write the failing checks in `check.mjs`.
  - `with the assistant off nothing about it is rendered`: no `ASSISTANT_`, no `meter`, no assistant volume.
  - `with the assistant on, each required value is named when it is missing`, one case for each.
  - `assistant settings with the assistant off fail the render`: `env.ASSISTANT_IDLE_SECONDS` alone, `secrets.assistant` alone and `assistant.openshell.url` alone.
  - `env refuses what the assistant's values set`: `ASSISTANT_OPENSHELL_URL`, `ASSISTANT_IMAGE`, `ASSISTANT_MODEL`, `ASSISTANT_METER_URL`.
  - `the gateway's certificate reaches the app container and not the init container`, as a folder with no `subPath`.
  - `the meter's address is the Service's full name, or the one given`.
  - `the model's authority is mounted and named only when set`.
  - `a value the server would refuse fails the render`: an `http://` gateway or meter address, and an image with no tag or with `latest`. With one replica and `Recreate`, a server that refuses to start is the whole site down.
- [ ] **Step 2:** Run `node deploy/chart/check.mjs`. Expected: the new checks fail.
- [ ] **Step 3:** Implement. The two address values and the image get a pattern in `values.schema.json`. An image may carry a digest in place of a tag. Rename the helper to `aios.assistant.required`. Every sentence follows the shape of today's three: the value, "is required when assistant.enabled is true", and what it is.
- [ ] **Step 4:** Update the two chart rows in `server.md`. Run `check.mjs` and `pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(chart): one switch for the assistant, with the gateway's certificate`.

### Task 10: The whole path on kind

**Files:** Create `deploy/chart/ci/assistant-test.sh`, `deploy/chart/ci/assistant-values.yaml`, `deploy/assistant/openshell/policies.yaml`, and the fake model's files, moved from the trial's folder. Modify `.github/workflows/kubernetes.yml`, `openshell.sh`.

**Interfaces:** Consumes the values of Task 9 and `openshell.sh`.

**Do not copy the trial's `aios-values.yaml` or `aios-patch.yaml`.** The first uses `assistant.meter.enabled`, and puts `ASSISTANT_OPENSHELL_URL`, `ASSISTANT_METER_URL`, `ASSISTANT_IMAGE` and `ASSISTANT_MODEL` under `env`. The chart now refuses all of them. Use `assistant.enabled`, `assistant.openshell.url`, `assistant.image` and `assistant.model`, and leave the meter's address to the chart. `assistant.openshell.tlsSecretName` and `assistant.modelCa.configMapName` replace the patch.

- [ ] **Step 1:** Write `policies.yaml` from `decisions-openshell.md`, section 2.
  - A LimitRange with `defaultRequest` 50m and 64Mi and no limit.
  - A NetworkPolicy that selects only the gateway's pod and admits TCP 8080 from the server's pod in namespace `aios` and from pods in `openshell` labelled `openshell.ai/boundary-role: supervisor`.
- [ ] **Step 2:** Write `assistant-test.sh` from `trial.sh`. It patches nothing and runs no `provider.mjs`. Its checks:

| Check | Expected |
|---|---|
| The server starts with the gateway scaled to zero (`kubectl -n openshell scale statefulset/openshell --replicas=0`) | Ready, and notes are served. Scale it back, then ask: answered. OpenShell must be installed first, because its install makes the certificate our pod mounts |
| A cold question, then a second in the same conversation | Both answered |
| A second start of the server, nothing changed | A question is answered |
| `unparsed` and `lost` in the audit rows | 0 and false |
| A pod labelled as a supervisor, the workload pod, a pod elsewhere | Reaches the meter, does not, does not |
| The same three against the gateway's 8080 | Reaches, does not, does not |
| Every pod in `openshell` | Quality of service `Burstable`, under enforced `restricted` |
| A question asked at once after the gateway restarts, same conversation | Answered. With `onboard-organization` in use, and again as a member with no skill |
| A question under way when the gateway restarts | Ends with its error, and the next one in that conversation is answered |
| A record written after a restart | Holds the later request |
| The server is killed | No sandbox of its own is left after the next question |
| Four people ask at once | Four answers |
| One person's start fails while another's turn runs | The running turn ends `done` |

- [ ] **Step 3:** Print measurements, each on a line that begins `MEASURED:`. The exec that `ready` adds, from ten warm turns with and without it. Memory for one person after 30 turns of 20 KB each. Memory for four at once.
- [ ] **Step 4:** Run it in job `assistant` after the suite, on both versions. Uninstall OpenShell and delete its namespace between the halves: neither the suite's `hostGatewayIP` nor a Secret its install left may be in this one.
- [ ] **Step 5:** Push and read the log. Set the request of call 6 from the long conversation's figure, rounded up to 64Mi, and record the figures in `deployment.md` under a new heading, "What plan 6a measured".
- [ ] **Step 6:** Break it once in each of three ways and see it fail: remove `ready` from the pool, remove the sweep, drop the gateway's NetworkPolicy. Record the three runs.
- [ ] **Step 7:** Commit: `test(assistant): install and ask on kind, with a restart and a crash`.

### Task 11: Something notices an advisory

**Files:** Create `deploy/assistant/watch.mjs`, `.github/workflows/openshell-watch.yml`.

**Interfaces:** `node deploy/assistant/watch.mjs` prints one line for each finding and exits 0, or 1 when it could not find out. `--self-test` runs its asserts. `unfixed(advisories, pin)` returns the advisories whose affected range holds the pin.

- [ ] **Step 1:** Write the self-test with the five published advisories as data. Pin 0.1.11 finds the two critical ones. Pin 0.1.14 finds none. A range it cannot read counts as a finding. An OpenShell pin more than 30 days behind the newest release is a finding. Agent Sandbox is checked for advisories only: it is held at the version OpenShell tests. An API answer that is not a list exits 1, not silence. Each title holds the pin: `GHSA-… affects OpenShell 0.1.14`, `OpenShell 0.1.14 is behind 0.1.16`.
- [ ] **Step 2:** Implement it with `fetch` and no dependency. Pins: the SDK's version in `apps/server/package.json`, and Agent Sandbox's in `openshell.sh`.
- [ ] **Step 3:** Write the workflow: daily and by hand, `contents: read` and `issues: write`. It opens one issue for each finding, and none when an issue written by `github-actions[bot]`, open or closed, already has that exact title. Only that author counts: the repository is public, and anyone could open and close an issue to silence an advisory. Text from an advisory goes in by environment variable, never into a shell line. Run `--self-test` in job `render` too.
- [ ] **Step 4:** GitHub runs a workflow by hand only once it is on the default branch. So add a temporary `push` trigger for this branch and an env line that sets the pin to 0.1.11. See two advisory issues and one for the old pin, close them, push again and see none. Then remove the trigger and the line in the same task.
- [ ] **Step 5:** Commit: `ci: open an issue for an OpenShell advisory on our version`.

### Task 12: The guide and the record

**Files:** Create `deploy/ASSISTANT.md`. Modify `deploy/KUBERNETES.md` ("The assistant"), `deploy/README.md` ("The assistant (not finished)", "On your gateway"), the spec (Phases, Deployment, the Assistant table, "Open and unverified"), `deployment.md`, `phase-5-6-deployment.skeleton.md`, `decisions/log.md`.

- [ ] **Step 1:** Write `ASSISTANT.md` in this order. What you need, with the Kubernetes versions the job ran, and a warning for a cluster that already runs Agent Sandbox. Build and push the image. Make the certificates and Secrets, with every command. Install Agent Sandbox and OpenShell from the two files. Install or upgrade our chart. Check that it works. Turn it off. Upgrade: the order, and that old sandboxes must go. Rotate each key. Model sources. When something fails.
- [ ] **Step 2:** The model sources table has Anthropic, Foundry, Bedrock and your own gateway, each with its base URL, model id, key and price note. Foundry and Bedrock are marked **not run**, with the list in `decisions-image-and-clouds.md`, end of section 3. Include AWS's warning about long-lived keys, the 1.1 rule for regional prices, and where Opus 5.6 on Foundry keeps text. That report says the personal-notes notice does not change with the address's path. It does now: a changed path asks each person again.
- [ ] **Step 3:** State plainly: the client certificate administers the whole gateway, so nothing else may share it. A namespace in GitOps needs `openshell-kek`. Our chart refuses a misspelled value (`assistant.enabld` fails the render, run on 2026-12-25). Whether OpenShell's chart warns of one is not checked: check it before the guide says so. Turn the assistant off the same day for an unfixed escape. After turning it off, check that the gateway lists no sandbox: a server that was killed, or that stopped while the gateway was away, leaves its sandboxes there, and one with the assistant off never sweeps them (read in `pool.ts` and `main.ts`).
- [ ] **Step 4:** Follow the guide from its text alone in the kind job: `assistant-test.sh` uses the guide's files and the same commands. Where they differ, change the guide.
- [ ] **Step 5:** Move this plan to `plans/completed/` with its "Corrected after the build" notes. Run `pnpm lint` and `pnpm test`. Commit: `docs: deploying the assistant on Kubernetes`.

## Done when

- Job `assistant` passes on kind, installed from the guide's own files with nothing patched: a sandbox ready, a session answered, a gateway restart survived, a crash cleaned up.
- With the assistant off, the render holds nothing of it, and nothing else in the product changes.
- With no key set, the install stops and says which value is missing.
- `ASSISTANT_PROVIDER`, `profile.yaml`, `openshell-trial.yml` and job `assistant-sandbox` are gone.

## Not covered

- **A real model.** Run B in `deployment.md` needs the owner's key with a $1 limit. Until it runs, the forwarded headers, the beta list and the token counts are unproven against a real provider.
- **The two open questions to Anthropic,** in `deployment.md`. The assistant should not be released to an organization before they are answered.
- **Foundry and Bedrock,** which nobody has called.
- **Managed clusters, OpenShift, service meshes, and Kubernetes versions the job does not run.**
- **An arm64 cluster.** The image is built and started on arm64, not run under OpenShell there.
- **A sandbox that lives for hours.**

## Self-review

- **Coverage.** The skeleton's 6a items: OpenShell and the settings that join the two (Tasks 1, 3, 9, 12), the CI job (1, 10), the image (7), model sources (8), the guide (12). Each fault in `deployment.md`: restart (5), pending calls (2), a process as a host and plain HTTP (6), a crash (4), a renewed certificate (2), the user (7), the first pull (7), Bedrock's price (8). The second round's: the silent connection (2), the record after a restart (6), a failed stop (2), the open gateway port (10), the supervisor's request (10).
- **Decisions.** 3 is Task 9, 4 is Task 7, 5 is Tasks 1, 10 and 12, 6 is Task 3, 7 is Task 8, 8 is Task 11, 9 is Tasks 10 and 12.
- **Order.** Tasks 2 to 6 build on each other in `openshell.ts` and run one after another. 7, 8 and 11 stand alone after 1. 10 needs all before it but 11.
- **Review.** Fifteen findings from a review on 2026-12-25 are in the text. The ones that would have stopped a step: the certificate our pod needs before the gateway exists (10), the profile the runtime would overwrite (3), the shared sandbox the sweep would delete (4), refusals that pass with nothing enforced (1), and a replay that counts twice (6).
- **Names.** `deploymentId`, `meterProfile`, `registerProvider`, `prepare` and `ready` are each defined in one task and used under that name after.
