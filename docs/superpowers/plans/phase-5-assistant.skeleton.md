# Phase 5: Assistant (skeleton)

**Status:** Skeleton, kept as the umbrella for phase 5. It records what the phase builds and what is already decided. It is not an implementation plan.

**The four prototypes ran on 2026-12-04 and passed.** Their results and limits are in `docs/superpowers/research/phase-5/prototypes.md`. Where a line below says a finding is "reported" or that nothing was run, that file is the newer record.

**Phase 5 is six plans, built in this order** (the owner's choice, 2026-12-04). One pull request per plan. Each later plan is written when its turn comes.

| # | Plan | Where |
|---|---|---|
| 1 | Session core: the sandbox interface, OpenShell, the key proxy, the Agent SDK per person, note tools, audit, a streaming API | Built 2026-12-04 on branch `phase-5-session-core`. The plan is `completed/2026-12-04-phase-5-session-core.md` |
| 2 | Leak-prevention rules, and the phase's "planted instruction" proof | Built 2026-12-04 on branch `phase-5-leak-rules`. The plan is `completed/2026-12-04-phase-5-leak-rules.md` |
| 3 | Chat in the web UI and the desktop app | Built 2026-12-05 on branch `phase-5-chat`. The plan is `completed/2026-12-04-phase-5-chat.md` |
| 4 | Skills: the kit's skills, approval, pinned versions | Built 2026-12-05 on branch `phase-5-skills`. The plan is `completed/2026-12-05-phase-5-skills.md` |
| 5 | Budgets and usage | `phase-5-5-budgets.skeleton.md` |
| 6 | Deployment: OpenShell on Kubernetes, the Mac standalone install, other model sources | `phase-5-6-deployment.skeleton.md` |

**Plan 1 as built.** A member's question is answered over a streaming HTTP API by a Claude model in an OpenShell sandbox of their own, which reads organization and team notes through three tools and reaches the model's host only. No screen, no personal notes, no writes, no built-in tools, no spending limit. The guide is `deploy/README.md`, "The assistant (not finished)". What is proven and what is open is in the spec, under "Phases" and "Open and unverified". Under "Known from research" below, "No part of this design has been run end to end" no longer holds for plan 1's part: it ran against a real sandbox with the model faked.

**Plan 2 as built.** The assistant has ten note tools in place of three. It can create and change organization and team notes, and every such write waits on the server for the person's answer, sent as an `approval` event on the turn's stream and answered on `POST /api/assistant/approvals/<id>`. The server writes only against a one-time ticket for the exact change approved. Five more tools read and write the person's personal notes. They are built and tested, and no deployment can offer them: the server refuses to start with `ASSISTANT_PERSONAL_NOTES=true` until plan 3 adds the screen that tells a person where their text goes. A sandbox in which a personal tool has run is marked, and a lock, an expired key, a purge or a key rotation stops it. A team removal or a role change stops the person's run at once. Still no screen, no built-in tools, no network beyond the model and no spending limit. The first "Done when" line below has its test, `apps/server/src/assistant/leak.test.ts`, with the model faked and a local process for the sandbox. The first rule under "Already decided" is built as the approval and the mark only: a run has no network beyond the model to lose, so taking network away mid-run is plan 4's. What ran, what is open, the sentences the owner has still to read and one decision that is his are in `docs/superpowers/research/phase-5/leak-rules.md`, "The build", and in the spec under "Open and unverified".

**Plan 3 as built.** A member opens Assistant in the web UI, or in the desktop app connected to a server, and asks. The page shows the model's tool calls as plain sentences and the answer as it arrives. A run no longer belongs to the request that started it: the pool keeps each person's conversations in memory on their own record, any window of that person reads one from a sequence number, and a reload shows the same answer. A conversation is forgotten with its sandbox, and nothing of it is stored (the owner's decision). An answer is built from the Markdown parser's tokens with no HTML injected, and nothing in it can be clicked but a link to a note in this app. A waiting change is drawn outside the transcript as a line diff of plain text, with tabs, gaps of spaces and line breaks marked and counted, and its time can be extended once. Plan 2's refusal is lifted: a deployment can set `ASSISTANT_PERSONAL_NOTES=true` with `ASSISTANT_MODEL_OPERATOR`, and a person's notes are read only after that person agreed to a notice that names the host and shows the operator's line. The server keeps what each person was shown, in migration `0011_assistant_notice`. A person can save an answer as a personal note of their own. Standalone mode has no Assistant entry until plan 6. Still no skills, no built-in tools, no network beyond the model and no spending limit.

The second and third "Done when" lines of this plan's skeleton, and the first line below, each have a browser test in `apps/web/e2e/assistant.spec.ts`, with the model faked and a local process for the sandbox. "A help desk user with no setup gets a useful answer on first use" is shown only as far as a faked model can show it: the page needs no setup. No real model has answered. This plan reversed three things plans 1 and 2 built: a dropped connection no longer ends a run or refuses a waiting change, a question is answered with JSON and read on a separate stream, and a sandbox that cannot start is an `error` event, not a 503. Under "To research before planning" below, "Idle sandboxes" and "Streaming the assistant's output to the browser, and resuming a session after a reload" are answered by this build. What ran, what was not run and what is open are in `docs/superpowers/research/phase-5/chat.md`, "The build", and in the spec under "Open and unverified", "From phase 5's chat build". No screen has been read aloud with a screen reader: that check is the owner's.

**Plan 4 as built.** The assistant runs three skills that come with the server: `grill-me`, `onboard` and `onboard-organization`. A skill is one text with a name and a one-line description, kept in the database as versions that never change. Owners, administrators and editors send a version on the **Skills** page, and only an owner approves one, turns one down or stops a skill. At the start of every turn the server reads the skills in use and writes them into the person's sandbox as a plugin folder it composes itself. The turn gets the `Skill` tool and no other built-in tool. Nothing the sandbox writes loads as a skill, a setting or a hook. A stop or a new version ends the conversations that loaded the old text. Each sandbox's own log of network requests is written to the audit log as `assistant.network` rows. It has no shell, no personal skills and no team skills (the owner's decisions of 2026-12-05). The guide is `deploy/README.md`, "The assistant (not finished)", under **Skills** and **The network record**.

The proofs, with the model faked: `a member's change does not alter another member's run` in `apps/server/src/assistant/skills.test.ts` and `the database refuses the same change made around the code` in `packages/core/src/skills/skills.test.ts`, on PGlite and PostgreSQL, and ten browser tests in `apps/web/e2e/assistant.spec.ts`, in which each shipped skill completes once. On a real sandbox, the twelve tests of `apps/server/src/assistant/openshell.sandbox.ts` passed twice on an Apple Silicon Mac with OpenShell 0.1.11's VM driver. No real model has picked or followed a skill. The counts and what was not run are in `docs/superpowers/research/phase-5/skills.md`, "The build". What is open is in the spec, "Open and unverified", "From phase 5's skills build".

Three lines below no longer hold as written. "The kit's skills running in the assistant" lists six, and two run, as three texts. "Skills that run shell commands get no network by default" has nothing to apply to, because no skill can run a shell command. That rule and its proof moved to `later-not-yet-scheduled.skeleton.md`, "A shell for the assistant's skills". "Audit events for assistant tool calls and network access" is built for skills and for the network record.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, sections "Assistant" and "Prototypes required before phase 5 is planned".
**Research so far:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Who runs the assistant", "Sandboxing the assistant" and "Threat model".
**Depends on:** Phases 1 and 2. Phase 3 for the standalone assistant on a Mac.

## Goal

Staff open the web UI or desktop app and work with a built-in assistant that runs the kit's skills, with nothing for them to set up.

## What will be built

- A chat interface in the web UI and desktop app.
- The Claude Agent SDK running per signed-in user. The server keeps the session, hooks and permission callbacks. The model process itself runs inside a sandbox.
- One small sandbox interface: start an isolated process, hand back its input and output, tear it down.
  - **Kubernetes:** OpenShell, through its Helm chart.
  - **macOS Apple Silicon, standalone:** OpenShell with its lightweight virtual machine, which needs no container runtime.
  - **Windows, standalone:** none yet. Windows uses the assistant through an organization's server.
- The model key held outside the sandbox and injected into outbound requests, so the assistant never holds it.
- Model providers: Anthropic's API, Bedrock, Vertex and Foundry.
- **Organization key:** set once by the administrator. Staff configure nothing.
- **Standalone:** the user enters their own key, kept in the operating system's secure storage, or connects the app to an organization's server.
- Notes reach the sandbox through the phase 1 policy layer, not a mounted folder.
- The kit's skills running in the assistant: onboard, audit, grill-me, link, level-up and 3d-brain, adapted where a skill assumes one person and a folder of files.
- Skill approval: publishing or changing a skill in a shared scope needs an approver permission, and versions are pinned.
- Per-user spending limits and usage tracking.
- Audit events for assistant tool calls and network access.
- Onboarding on a Mac that downloads the sandbox files itself and verifies their checksums.

## Already decided

- Mac first for the standalone assistant, using OpenShell. Windows later.
- Podman is the container runtime wherever one is needed. Never Docker Desktop.
- Intel Macs are unsupported for the standalone assistant.
- On Windows, virtualization with its admin step and restart is a stated requirement where a sandbox is needed.
- A user may not sign in with their own Claude account. The organization holds the key, or the user brings their own.

**Rules that prevent one person's private notes leaking through the assistant.** Shared notes are untrusted input, since anyone who can write them can plant instructions.

- A run that has read personal content loses network access beyond the model, and loses writes to organization and team scopes, unless the user confirms each action.
- Writes to a shared scope are shown as a diff for the user to approve.
- A write into the Automation folder needs the same confirmation as a person moving a note there by hand.
- Skills that run shell commands get no network by default.

## Known from research

- The Agent SDK starts a bundled process per session and needs about 1 GiB of memory per agent. It loads skills from the file system. Its `spawnClaudeCodeProcess` option lets the server start that process inside a sandbox (reported).
- The SDK cannot use non-Claude models, so there is no fully offline assistant (checked at source).
- OpenShell supports Kubernetes and Apple Silicon. It refuses Intel Macs and has no supported route on Windows (checked at source).
- OpenShell keeps the model key in a provider and substitutes it at its proxy (reported). Its TypeScript SDK has no file-transfer call, which is why notes go through the policy layer.
- OpenShell is pre-1.0 and at the CNCF's entry tier. Pin its release.
- Its sandbox blocks the user namespaces that Claude Code's own inner sandbox needs, so that inner sandbox stays off (reported).
- Whoever controls the model key proxy can see personal content the assistant sends to the model.
- No part of this design has been run end to end.

## Prototypes that must pass before the plan is written

1. The Agent SDK's process running inside an OpenShell sandbox, driven through the TypeScript SDK's interactive exec. Pass: one full session with a skill that runs a shell command.
2. The model key injected at the proxy while the sandbox holds only a placeholder. Pass: the model answers, and the key is absent from the sandbox's environment and memory.
3. OpenShell's virtual machine driver on an Apple Silicon Mac, installed from release files with no Homebrew. Pass: a sandbox reaches ready.
4. Notes served into the sandbox through the policy layer. Pass: a request for another user's note is refused.

## Done when

- A planted instruction in a team note cannot move a personal note to a shared scope or to the network.
- A help desk user with no setup gets a useful answer on first use.
- A user's spending stops at their limit.

## To research before planning

- How "a run has read personal content" is tracked reliably, and what the confirmation looks like without wearing users down.
- Memory and start time per sandbox, and how many sessions one node can hold. OpenShell's virtual machine uses a fixed 2 GiB.
- Idle sandboxes: when they are stopped, and what a user sees on return.
- How each kit skill changes for many users. For example, who may run onboarding for the organization, and what an audit measures.
- A fallback if OpenShell proves unsuitable. Anthropic's guidance lists hardened containers, gVisor and virtual machines behind a key-injecting proxy.
- Streaming the assistant's output to the browser, and resuming a session after a reload.
- Cost attribution under one organization key.
