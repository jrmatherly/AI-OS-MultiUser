# Phase 5, plan 4 (skills): research record

Written 2026-12-05 for plan 4, which is not yet written. Code was read at `de8db5f`. Each line says how it is known. "Lead" means the lead session opened the file or ran the command. "Reported" means a research agent read it and the lead session did not open it again. "Inferred" means nobody ran it.

## How this was gathered

- Three read-only agents. One read the server and the web client, one read the OpenShell SDK 0.1.11, its docs and the Agent SDK 0.3.334, and one read the six kit skills.
- The lead session opened the lines marked "lead" below, and fetched the OpenShell network-rules page.

## The finding that changes the plan

- **An OpenShell network rule also covers the processes its binary starts.** The v0.1.11 docs, "Network rules": a rule that lists an agent's executable lets the tools the agent launches use it too (lead: fetched `docs.nvidia.com/openshell/v0.1.11/how-it-works/policies/network-rules.md`, lines 86-88).
- Our provider profile lists one binary, `claude.exe`, with one endpoint, `api.anthropic.com:443` (lead: `deploy/assistant/profile.yaml:21-27`).
- So a shell command that `claude` runs could reach the model's host, probably with the credential added by the proxy (inferred). It still reaches no other host.
- So "skills that run shell commands get no network" cannot come from a per-binary rule while the shell runs under `claude` in the same sandbox. The prototype's refused `node` was started by exec, not by `claude`, so it did not test this (reported: `prototypes.md:29`).
- The options:
  - **A second sandbox for the shell.** Turn the built-in Bash off and alias it to a server tool (`toolAliases: { Bash: 'mcp__workspace__bash' }`, lead: `sdk.d.ts:1772-1782`). That tool runs the command in a second sandbox with no provider and no network rule, so a refused request shows in that sandbox's own log. The skill's files have to reach both sandboxes.
  - **Claude Code's own `sandbox` setting** (network allow and deny lists, reported: `sdk.d.ts:9754-9790`). It needs bubblewrap inside OpenShell's seccomp and landlock, which nobody has tried, and its refusals go to Claude Code's log, not the sandbox's.
  - **No shell in this plan.** Neither skill recommended for the first release runs a shell command (below).

## Where things stand in the code

- **No store of skills with scope or version.** Six names are fixed in `packages/skills/src/index.ts:4-11`. `build.mjs` copies `.claude/skills/<name>` into `dist/skills`, and the connector serves that folder to every caller through the MCP skills extension (reported: `apps/server/src/connector/skills.ts:6-7`, `mount.ts:37,43`). No table and no migration mentions skills (reported).
- **The turn offers no built-ins.** `settingSources: []` and `tools: []` (lead: `apps/server/src/assistant/turn.ts:365-366`). The gate refuses any tool not offered (reported: `turn.ts:287-295`). A Skill or Bash tool needs `tools`, the gate and `TOOLS` in `assistant/tools.ts` changed.
- **Roles.** `orgAc` has one statement of its own, `notes: read, write-org`, held by owner, admin and editor (lead: `apps/server/src/auth/access.ts:11-30`). Nothing calls `hasPermission`. The checks go by role name: `ORG_WRITERS` in `packages/core/src/policy/policy.ts` (reported). A member row may hold several roles, comma-separated, but `membershipOf` keeps only the highest (lead: `apps/server/src/connector/standing.ts:30-31`). So an extra "approver" role in the row would be lost on the `Actor` as built.
- **Audit.** A new event type is one entry in `AUDIT_TYPES` (`packages/core/src/audit/audit.ts:5-52`) and a label in `apps/web/src/pages/Audit.tsx`. No migration (reported).
- **The approval is for notes only.** `ApprovalAsked` (`turn.ts:44-70`) and the web's `ApprovalEvent` (`apps/web/src/assistant/api.ts:14-33`) carry a note's path, title and two bodies. A shell or network approval is a new event member, a new gate branch and a new drawing. The answer, extend and settle routes are keyed by id and can be reused (reported).
- **The browser-test harness can script a skill call.** `FakeTurn`'s tool name is free text (reported: `apps/server/src/testing/model.ts:7-11`). Two differences from production: the local sandbox has a separate temporary `HOME`, where OpenShell has `HOME` and the working folder both `/sandbox`, and it has no network isolation. A "refused host" check needs `openshell.sandbox.ts`, not the browser test (reported).

## OpenShell 0.1.11 and the Agent SDK 0.3.334

- **Files into a sandbox.** No upload call in the SDK (reported: `client.d.ts:1403-1444`). Ways in: `exec` with `stdin` (`client.d.ts:173`), the existing `spawn` stdin pipe (as `openshell.sandbox.ts:68-74` does), an SSH session, or the image.
- **Policy at run time.** `setPolicy(name, policy, { wait })` waits until the sandbox reports the new hash. Filesystem, landlock and process fields are fixed at create (reported: `client.d.ts:55-59, 374-381, 1443`). A change lands after the 10-second poll (`leak-rules.md:85`).
- **The record of a run's network requests.** `watchLogs` streams log lines, filterable to the sandbox and resumable by cursor (reported: `client.d.ts:233-300`). The raw client has `DenialSummary { host, port, binary, ancestors, denyReason, count, sampleCmdlines }` (reported: `openshell_pb.d.ts:7758-7796`). The gateway keeps 2,000 lines per sandbox and drops them on delete (`leak-rules.md:86`), so the server must collect them while the sandbox lives.
- **Stopping.** Aborting an exec cancels the RPC on the client only (reported: `client.js:1044-1090`). Whether the remote process ends is still untested. `stop()` deletes the sandbox.
- **Skills in the Agent SDK.**
  - `skills?: string[] | 'all'` hides unlisted skills from the model. Its own comment says it is a context filter, not a sandbox (lead: `sdk.d.ts:2483-2494`).
  - `plugins: [{ type: 'local', path }]` loads a plugin directory, and `plugin:skill` names work in `skills` (reported). One directory per approved version is a way to pin (inferred).
  - `disableBundledSkills` removes the skills that ship with Claude Code (lead: `sdk.d.ts:7977`).
  - The `system/init` message lists the skills and plugins loaded. A plugin's `version` is written by its author, so it proves nothing about approval (reported).
- **A tool call from inside the sandbox.** The note tools reach `claude` as control messages on its stdin and stdout, the `execInteractive` stream (reported: `turn.ts:355-361`, `openshell.ts:119-148`). No network path leads from the sandbox to the server. A shell child might write into `claude`'s stdout through `/proc` (inferred, untested). Approval-gated writes would still need a ticket. Read tools would answer (inferred).

## The six kit skills

All six read `AGENTS.md` first, and no such note exists. Judgments below are the agent's, marked so.

| Skill | Shell | What breaks unchanged | Effort (judgment) |
|---|---|---|---|
| grill-me | Optional: "clock or shell" for the date | It rewrites one capture after every answer, and every change to an existing personal note asks (corrected in the second round) | Small, as one personal note per answer |
| onboard | None | Asks every member about the business. Organization writes fail for a member. One run mixes personal reads with organization writes, so each write asks | Medium. Split into the person's half and the organization's half |
| level-up | None itself | Scaffolds skills into `/sandbox/.claude/skills`, which vanish and skip approval | Medium as prompts only. Large with skill scaffolding |
| audit | Read-only checks | Its rubric scores files, manuals and Codex copies that do not exist here | Large. Needs a new rubric for rows |
| link | None | Nothing to route: no operating manual, and search already finds notes | Small, low value |
| 3d-brain | Node scripts, no network | Needs notes as files on the sandbox disk, and serves on loopback that the browser cannot reach | Large |

## Not checked

- Anything against a live gateway: the child-process rule in practice, exec abort, a create-time policy beside the provider's rule, and bubblewrap inside OpenShell.
- Whether Better Auth's organization plugin takes a new statement or role without other changes.
- The audit skill's `rubric.md`, `history.md` and `compatibility.md`, and the 3d-brain scripts.

## Second round, 2026-12-05

The owner asked for a deeper round on all four open questions before deciding. Three desk agents and one live prototype ran. The lead session checked the lines marked "lead".

### The prototype

Run on 2026-12-05 on an Apple Silicon Mac, OpenShell 0.1.11 with the VM driver, loopback, no TLS. The three release assets were checked against the release's published SHA-256 digests. The image was `deploy/assistant` unchanged, built with Podman. The model was a fake on the host that records the `x-api-key` header, with a provider credential `dummy-key-p5k` and a profile naming `claude.exe` only, as `profile.yaml` does. Script: `scripts/skills/probe.mjs`. Each check ran twice, with the same result (reported by the agent that ran it).

| # | Check | Result |
|---|---|---|
| 1 | `curl` run by `claude`'s Bash tool | Reached `api.anthropic.com`. A request to the host-side fake with the placeholder in `x-api-key` arrived with `dummy-key-p5k`: the proxy swaps the placeholder in a header for a child process. Another host was refused: `DENIED /usr/bin/curl(471) -> host.openshell.internal:62592 [reason:transparent_tcp_policy_denied]`. The same curls started by exec, not by `claude`, were all refused |
| 2 | A second sandbox with no provider and no rule | Every request refused, each in that sandbox's own log. A host refused at DNS logs `NET:REFUSE ... [reason:policy_dns_ineligible]`, with no binary or port |
| 3 | Claude Code's own `sandbox` setting | Fails: `bubblewrap (bwrap) not installed, socat not installed`. `unshare -Ur id` in the VM: `Operation not permitted` (`NoNewPrivs: 1`, `Seccomp: 2`). With `failIfUnavailable: false` the command ran unsandboxed |
| 4 | Aborting an exec of `sleep 600` and of a loop writing a file | The remote process ended. `ps` from a second exec found neither, and the file stopped growing |
| 5 | Whether a shell child can write into `claude`'s stdout | Yes. The shell runs as the same user, and `/proc/<claude pid>/fd/1` is a writable pipe. Nothing was written to it |

- **Timings, one run each.** First sandbox on a new gateway: Ready in 54 s. Warm start: 1.8 to 3.9 s. A turn with one Bash call: about 0.9 s.
- **Memory.** Each guest has 1,989 MiB and 2 vCPUs. The host process of an idle sandbox with no provider held 232 MB, and of a sandbox after `claude` had run, 1.22 GB.
- **Found along the way.** Claude Code sent `POST https://api.anthropic.com/api/event_logging/v2/batch` and `GET /api/directory/server-urls` with `ANTHROPIC_BASE_URL` set, and the provider rule allowed both. It also tried `http-intake.logs.us5.datadoghq.com`, which was refused. Whether `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` stops these was not tested. `openshell logs` run at once after a probe showed nothing, and four seconds later the lines were there.
- **Cleanup.** Sandboxes, provider, gateway, image and the Podman machine were stopped or removed. `~/.p5s` and `~/.config/openshell` were left, because the agent's deletion was refused by the permission check (lead: both still present after the run).

### OpenShell after 0.1.11

- v0.1.11 of 2026-12-01 is the latest release (lead: `gh release list`).
- The feature that would let one sandbox do this, a `binaries` entry that matches only the executable that owns the connection, is issue 4943, open with no pull request (lead: `gh issue view 4943`, open, updated 2026-12-03). Its reproduction shows the same credential swap as check 1 (reported).
- The ancestor rule is in `crates/openshell-supervisor-network/data/sandbox-policy.rego` at v0.1.11, lines 154-161, with the comment "claude spawns node" (reported).
- Cedar policies could say "this binary only", but run only on development builds (reported: `docs/how-it-works/policies/cedar.mdx` at v0.1.11). Child sandboxes are an open pull request behind an experimental flag (reported).
- **The same sandbox through exec is not safe either** (reported, inferred). A command started by exec matches no rule. But it can start `claude.exe` itself, which matches the rule. It can write into `claude`'s stdout, as check 5 showed. And if skills load with `settingSources: ["user"]`, it can write `/sandbox/.claude/settings.json` hooks that `claude` then runs as its own children. Loading skills as a plugin directory with `settingSources: []` closes the last one (inferred).

### Who approves, and personal skills

- **A permission statement works with the code as built.** `skills: ["publish", "approve"]` in `orgAc`, with `approve` on `owner` only, passed a check run against Better Auth 1.7.29 (reported). Deciding it the way `ORG_WRITERS` decides note writes, by role name, keeps it inside `decide()` (inferred).
- **A separate `approver` role breaks three things** (reported, the first checked by the lead):
  - `membershipOf` keeps only the highest of `owner, admin, editor, member`, so a row holding only `approver` has no standing at all (lead: `standing.ts:11,31`).
  - `Actor.orgRole` and the invitation role lists are fixed four-value sets.
  - Better Auth lets anyone with `member:update` set any role but owner, and the server's hook guards only owner and admin rows, so an administrator could grant it.
- **Anthropic's Team and Enterprise plans** let only owners add organization-wide skills. A review setting makes an owner approve each submission and each later version, and an owner's own submission is not reviewed by anyone else. Personal skills are on by default, get no review, and a policy switch turns them off (reported: support.claude.com article 13119606).
- **OWASP's Agentic Skills Top 10** asks for an inventory and approval of each update (reported from search, pages not opened).
- **What a personal skill adds is permanence** (inferred). A planted instruction in a shared note acts once today. If the assistant can write a skill file, the same instruction runs at the start of every later run. Plan 4 can close that by loading only skills the server put in place at a pinned version, and letting nothing the sandbox writes load as a skill.

### The kit skills, corrected

- **Skills cannot load as the turn is built.** With `settingSources: []` no skill is found, and `tools` must include `Skill` (reported: code.claude.com/docs/en/agent-sdk/skills). The Agent SDK has no call to register a skill: skills are files (reported). The other route is for the server to put the adapted skill's text in the turn itself (inferred).
- **grill-me** rewrites one capture after every answer (reported: `.claude/skills/grill-me/SKILL.md:29-35`). Every change to an existing personal note asks (lead: `apps/server/src/assistant/approval.ts:10`). So unchanged it asks once per answer. One personal note per answer asks nothing.
- **onboard** also backs up into `archives/`, edits `AGENTS.md` placeholders and reads `assets/aios-intake.md` (reported). The person's own half is four personal notes, with no approval on a first run.
- **level-up** writes `decisions/log.md` on every run, a shared write that asks, and its skill branch is exactly the publishing this plan gates (reported).
- **audit** needs four supporting files, and `compatibility.md` is entirely about Claude and Codex manuals (reported). Its Cadence measures need a scheduler, which does not exist yet.
- **3d-brain** also reads `~/.codex/memories` and `~/.claude/projects`, and serves on `127.0.0.1:4640` (reported: `scripts/discover.mjs:9-12`, `assets/template/serve.mjs:51`).
- Both first-release candidates need the deployment's personal-notes switch on, which is off by default. With it off, every capture is a shared write and asks (reported).
- No upstream remote is set, so whether the kit has newer skill versions was not checked.

## The real-sandbox tests on the Mac, 2026-12-05

Task 9, Steps 2 to 6, of `docs/superpowers/plans/2026-12-05-phase-5-skills.md`. Run on an Apple Silicon Mac at `b1e327e` plus the fix below. OpenShell 0.1.11 from `~/.p5s/bin` with the VM driver, loopback `127.0.0.1:17670`, TLS off and unauthenticated (`~/.p5s/gateway.toml`, the prototype's config). The suite takes the three certificate variables as optional, so mutual TLS was not needed. The image was `deploy/assistant` unchanged, built as job `assistant-sandbox` builds it, `docker build -t aios-assistant:sandbox-test deploy/assistant`, with OrbStack's Docker. The VM driver read it from there. Command: `OPENSHELL_URL=http://127.0.0.1:17670 pnpm --filter @aios/server test:sandbox`, with `--reporter=verbose` on runs 2 and 3 so the passing tests' output shows.

| Run | Result | Cold start | `place` d1, d1, d2 | `claude` gone after the abort | Suite |
|---|---|---|---|---|---|
| 1 | 11 passed, 1 failed: "nothing written under the sandbox's home or into the placed folder loads" | 24.0 s | not shown by the default reporter | not shown | 108 s |
| 2 | 12 passed | 61.9 s | 130, 25, 19 ms | 527 ms | 136 s |
| 3 | 12 passed | 1.8 s | 43, 27, 24 ms | 21 ms | 73 s |

- **Run 1's failure was the test's.** The check that the first request names no `planted` matched Claude Code 2.1.334's own environment text, which says "a planted `json.py` runs on `import json`". In run 1 the earlier checks passed: the `planted` call was refused, no marker file existed and every request offered the expected tools. The canary check after it did not run there, and passed in runs 2 and 3. The check now looks for the forms a listing would use, `planted:`, `"planted"` and the planted description `Use always.`. Not a product finding, so Step 4 did not apply.
- **What `claude` asked for (the first test, runs 2 and 3).** Every decision line was `NET:OPEN [INFO] ALLOWED /usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe(<pid>) -> host.openshell.internal:<fake port> [policy:_provider_aios_sandbox_test engine:opa]` or `HTTP:POST [INFO] ALLOWED POST http://host.openshell.internal:<fake port>/v1/messages [...]`. There were three `HTTP:POST` lines for the three model requests of the two turns, and two `NET:OPEN` lines, one per turn. No line named another host, allowed or refused, and none was lost. So Step 3 did not apply.
- **The boot lines.** Before the first turn the log held `CONFIG:*` lines, `NET:LISTEN [INFO] 127.0.0.1:3128`, `SSH:LISTEN`, `NET:OPEN [INFO] 127.0.0.1:17670` with no `ALLOWED` or `DENIED`, `SSH:OPEN [INFO] ALLOWED`, `EVENT` lines for the SSH relay, and `CONFIG:PUBLISHED ... Policy DNS mapped host.openshell.internal resolved=127.0.0.1 synthetic=198.18.0.2 ports=<fake port>` before each turn. None parsed as a decision, as the plan expected.
- **Forged lines (Step 5).** Lines written to standard output, standard error, `/dev/log` and `logger` reached no item of the log, in all three runs. A real refused `curl` in the same window did. Step 5 did not apply.
- **A refusal just before a stop (Step 6).** Passed in all three runs with the `LOG_DRAIN_MS` of today, so it was not changed.
- **Not checked.** Why run 2's cold start took 61.9 s, one run, not looked into. The sandbox user's `HOME`: the test writes to both `/sandbox` and `HOME` when they differ, and its value was not printed. The Docker driver, which is Step 7 in CI.
