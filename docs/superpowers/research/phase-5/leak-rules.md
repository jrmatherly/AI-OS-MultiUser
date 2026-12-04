# Phase 5 leak-prevention rules: research

For plan 2 (`docs/superpowers/plans/phase-5-2-leak-rules.skeleton.md`). Read on 2026-12-04 at `7262a31`. Nothing here was run: every line is read from the file named. No plan is written yet, and the proposed calls below are not approved.

## What the code and the two SDKs say

| Fact | Where |
|---|---|
| The run's tools are the connector's three read tools, built by `readTools(deps, actor)`. `canRead` refuses every personal target, and `assistantActor` cuts the scopes to the two read scopes | `apps/server/src/connector/tools.ts:62-68`, `:212`; `apps/server/src/assistant/tools.ts:18-25` |
| The connector's `create_note` and `update_note` are written inline in `registerTools`. They are not in a list the assistant can reuse, as the read tools are | `connector/tools.ts:360-399` |
| A personal read needs the person's key. `listNotes`, `getNote`, `createNote` and `searchPersonal` take it as an argument. The key is held per session in the unlock store and fetched with `deps.unlock.get(callerOf(actor))` | `packages/core/src/notes/repo.ts:416-470`, `search.ts:86`; `apps/server/src/http/routes/personal.ts:71-90` |
| The unlock store drops an idle key in its own sweep and tells nobody | `packages/core/src/keys/unlock-store.ts` |
| Purge and key rotation call `deps.unlock.dropUser`, not `deps.keyBus.dropUser`, so the assistant's wrapper never hears them | `http/routes/admin.ts:197`, `routes/personal.ts:422`; the wrapper is `withAssistant` in `assistant/pool.ts:254-267` |
| A run's access is compared only when a turn starts. A person's sandbox entry holds its conversations and lives until the sandbox stops | `assistant/pool.ts:162-217` |
| `canUseTool` is async, is given an abort signal, and the SDK sets no deadline on it. It is called for the note tools because `allowedTools` is not set | `sdk.d.ts:236-250` of `@anthropic-ai/claude-agent-sdk` 0.3.334; plan 1's call 8 |
| The session has no built-in tool (`tools: []`), so nothing in the sandbox can make a request or write a file on the model's word | `assistant/turn.ts:128`; plan 1, Task 5's exact-set test |
| OpenShell can change a running sandbox: `detachProvider`, and `setPolicy` with `wait`, which polls until the new policy's hash is seen (default limit 60 s). `setPolicy` cannot add the static fields, which are fixed when the sandbox is created | `@ai-openshell/sdk` 0.1.11 `client.d.ts:57-59`, `:374-381`, `:1437-1443` |
| OpenShell has `watchLogs(name)`. What it reports about a refused or allowed request is not read | `client.d.ts:1432` |
| `notes.tier` already allows `automation`. No route or screen writes it | `packages/core/src/db/migrations/0002_notes.ts:39`; grep of `apps` |
| A turn ends 300 s after it starts (`ASSISTANT_TURN_SECONDS`), whatever it is waiting for | `assistant/turn.ts:93` |
| The audit types are a closed list, with `assistant.turn` the only assistant type | `packages/core/src/audit/audit.ts:5-50` |

## The skeleton's research items

1. **Indirect personal content.** Every personal tool goes through the server, so the mark is set when any of them returns anything of the person's: a body, a search snippet, a title or path in a listing. Text the person types cannot be told apart from any other prompt and is not marked.
2. **Where the mark lives.** On the person's sandbox entry in the pool. A conversation can be resumed and carries what earlier turns read, so a mark per turn would be lost on the next one. It ends when the sandbox does.
3. **Removing network mid-run.** Not needed in this plan. With no built-in tool the sandbox reaches the model's host and nothing else, marked or not, and plan 1's real-sandbox test covers that. It becomes real in plan 4, when a skill may be given network. `detachProvider` would cut the model too, so plan 4's choice is `setPolicy` with `wait`, or a second sandbox. The 10-second delay seen in the prototypes is why this needs a run on a gateway before plan 4 relies on it.
4. **The model's host.** Once personal notes are readable, their text goes to the model's endpoint. With `ASSISTANT_MODEL_BASE_URL` set, that is a gateway the organization runs, and whoever runs it can log it. `deploy/README.md:505` already says so for shared notes. The umbrella skeleton accepts it for personal content (`phase-5-assistant.skeleton.md:70`).
5. **Confirmation and its default.** The approval is `canUseTool` waiting on the person. No answer has to mean refused. The turn's 300-second deadline currently runs while it waits.
6. **Bash, Write, Edit.** They stay off. Plan 4 turns them on with skills.
7. **Purge and key rotation.** Two one-line changes to call `deps.keyBus.dropUser`. An idle lock needs its own check, because the unlock store tells nobody.
8. **What a reused sandbox keeps.** With no file tool the model writes nothing itself. Claude Code keeps the conversation under `/sandbox`, which is why the mark belongs to the sandbox.

## Not checked

- Anything on a running gateway: `setPolicy` mid-run, how long a change takes to bite, what `watchLogs` reports.
- Whether Claude Code, with no tools, writes anything under `/sandbox` beyond the conversation.
- How the SDK behaves when `canUseTool` waits for minutes: whether the model call or the process times out by itself.

## Second round, 2026-12-04: what bears on the owner's decisions

Three research agents ran, and each line below says how it is known. "Read here" means the author opened the file. "Agent" means an agent reported it and the author did not open the source. OpenShell's source was not reached: that agent was still waiting on a permission prompt when this was written.

### Approvals

- `canUseTool` may wait without limit. "The callback can stay pending indefinitely. Execution remains paused until your callback returns." (read here: the Agent SDK's user-input page, in the local docs cache). The SDK's types say permission prompts "have no park deadline" (read here: `sdk.d.ts:236-245`).
- A session has no timeout of its own (read here: the hosting page, "Known limitations"). A hook callback times out after 600 seconds by default (agent). So the wait belongs in `canUseTool`, not in a hook.
- The docs' own answer for a person who may take longer than the process can stay up is a `PreToolUse` hook that returns `defer`, which ends the turn so it can resume later (read here: the same page). The hooks page limits it to one tool call in the turn (agent). Not found: whether it works for an in-process MCP tool.
- A tool approved at an earlier step, by a mode or an allow rule, never reaches `canUseTool` (read here: the permissions page, line 94). So an "always allow" stored as an SDK allow rule takes the server's check out of the path. If the owner ever wants "always allow", the server has to keep the choice itself and still run `canUseTool`.
- Anthropic reports that people accept 93% of permission prompts, and names approval fatigue as the reason it built a classifier (agent: Anthropic's engineering post on auto mode, 2026-03-25). The design-patterns paper (arXiv 2506.08837) says confirmations can "pose a safety risk themselves" with tired reviewers (agent).
- No standard says how long an approval should wait. Shipping libraries refuse on timeout, with limits from 30 seconds to 7 days (agent, from search summaries).

### The approved write as a way out

- The literature's named gap in "cut the network once private data is read" is that an approved write is itself a channel: text hidden in a link's address, in characters that do not print, or in an image address (agent: arXiv 2506.08837 sections 4.3.3 and 4.4, and the "lethal trifecta" post of 2025-06-16).
- In this app images are closed: the renderer replaces each image with its alt text, and the content security policy allows images from the app's own origin only (read here: `apps/web/src/markdown/render.ts:52`, `apps/server/src/http/app.ts:49`).
- Links are open: an `https:` address survives rendering (read here: `render.ts:6`). The connector is open too: another member's own client reads a shared note's raw text and may fetch what it names.
- So the diff a person approves has to show every link's full address and any character that does not print. No test or rule covers this today.

### Where personal text goes

- The models named Fable and Mythos 5.x are "Covered Models" and require 30-day retention wherever they are offered. For other models, conversation content is not retained by default (read here: the platform's API and data retention page, lines 20, 45 and 161).
- Zero data retention is arranged per organization and covers Anthropic's own platform only. Bedrock, Vertex and Foundry follow their own terms (agent).
- Anthropic does not train on prompts sent under commercial terms (agent: the data-usage page).
- A gateway named by `ASSISTANT_MODEL_BASE_URL` receives each request body. No page says so in one sentence; it follows from the gateway protocol page (inferred).
- So which model `ASSISTANT_MODEL` names decides whether a person's private text is kept for 30 days at the provider.

### The plan 1 items

- A person removed from a team loses that team's notes at once, in a run already in flight too: the row policies read team membership at each query (read here: `packages/core/src/db/migrations/0002_notes.ts:27`). The run keeps only what it had read. An earlier note in this session said such a run could go on reading for up to 300 seconds. That was wrong.
- A changed organization role and a team removal both pass through one place, `orgChange` in `apps/server/src/auth/auth.ts:139-160`, which knows the person's id. Stopping the run there is one call.

### Not checked in this round

- OpenShell on a running gateway. Its source was read afterwards: see the next section.
- The docs cache against the live pages.
- The papers themselves. Each was reported by an agent, some from abstracts or search summaries.

### OpenShell 0.1.11, from its source

An agent read a shallow clone of tag `v0.1.11` and ran nothing from it. Lines marked "read here" the author opened in that clone too. Paths are OpenShell's.

- **Provider states.** `WITHHELD` comes from a withheld or expired credential, and `FAILED` from a failed credential install, policy activation or process install, an unsupported supervisor, or a sandbox with no policy. Every other reason is `PENDING` (read here: `crates/openshell-server/src/grpc/provider_readiness.rs:476-487`). The status is worked out again at each query, and OpenShell's own comment says "Live installation failures can recover without changing the desired revision" (read here: `config_update_operation.rs:338-340`). So neither `WITHHELD` nor `FAILED` is final by itself.
- **What that means for `start`.** Pull request 40 failed a start at once on `FAILED`, so a live install failure that would have recovered failed the start. The pull request after it polls `FAILED` for the 60 seconds and fails at once only on `REVOKED`. No run has shown a `FAILED` that recovered, or one that did not. Polling `WITHHELD` for 60 seconds is right: it clears only when the credential's configuration changes.
- **A policy change reaches a sandbox by polling,** every 10 seconds by default (`OPENSHELL_POLICY_POLL_INTERVAL_SECS`; read here: `crates/openshell-supervisor/src/lib.rs:1693-1696`). Push is a gateway option that is off by default (agent). This is the 10 seconds the prototypes saw. Nothing promises a shorter time.
- **An open connection is cut** when a new policy no longer allows it (agent: `opa/revalidation.rs:20-25`).
- **A policy with no network rule still leaves the provider's host open,** because provider rules are added on top. A stricter policy can be applied to a running sandbox. Only a detach closes the provider's host (agent: `crates/openshell-policy/src/compose.rs:70-90`).
- **The logs are not an audit record.** A network event names allowed or denied, the binary, and the host and port, with no byte count. The gateway keeps 2,000 lines per sandbox in memory, loses them when the sandbox is deleted or the gateway restarts, and may drop events under load (read here: `docs/observability/accessing-logs.mdx:54`). OpenShell's own answer for keeping them is OTLP export.
- **For plan 4.** A run that needs network should start without it and never rely on taking it away mid-run: up to 10 seconds pass first. A record of a run's requests has to be read by the server while the sandbox lives, or exported by the operator.
- **Releases.** 0.1.11 is the latest, published 2026-12-01. No issue reports a sandbox Ready before its provider (agent).
- Not checked: the time to apply with push on, and what the gateway's own OCSF file holds per sandbox.
