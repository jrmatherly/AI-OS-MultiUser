# Decisions Log

Append-only record of meaningful decisions and why they were made. `/level-up` Phase 2 (Method interview) writes scoped automation specs here. You can also append manually whenever you decide something worth remembering.

**Format per entry:**

```
## YYYY-MM-DD — Short title

**Decision:** what was decided.

**Why:** the reasoning, constraints, and what would change your mind.

**Alternatives considered:** what else was on the table.

**Owner:** who's accountable.
```

Keep it terse. Future-you will thank present-you for capturing the *why*, not just the *what*.

---

## 2026-09-06 - Audit evidence and routing maintenance

**Decision:** Ship audit rubric v2 and a small /link skill. Audit scores working evidence across the Four Cs, checks operating-manual routing and freshness, and passes one concrete gap into /level-up. A selected repair can improve an existing workflow instead of creating another skill.

**Why:** File counts, configured keys, named rituals, and recent edits do not prove an operational AIOS. Source findability and freshness need explicit checks.

**Alternatives considered:** Keeping presence-based scoring or requiring a hot cache. Neither reliably establishes retrieval quality or successful execution.

## 2026-09-06 - Portable skills and automatic audit history

**Decision:** Ship all four skills for Claude Code and Codex, with bundled resources, matching operating manuals, and a script for regenerating Codex copies. Audit reports are saved automatically, preserve previous runs, and track findings across comparable inspections.

**Why:** Students need the same shared guidance when switching assistants and evidence of actual improvements over time. Intentional runtime adaptations, unknown verification, and confirmed defects are reported separately.

## 2026-09-06 - Portable 3D Brain skill

**Decision:** Add `/3d-brain` for Claude Code and Codex. Ask for a name and categories, map selected local folders, and scaffold a bundled, configurable application with spherical placement, Cinema, and interactive growth replay.

**Why:** Shipping the working renderer preserves the intended appearance and interactions across AIOS installations. A prose-only prompt would produce inconsistent recreations. User config and graph data remain local; the public package includes only code, documentation, dependency notices, and fictional test inputs.

## 2026-09-06 - Add ongoing context interviews

**Decision:** Adapt Herk-2's grill-me skill for the student kit and ship matching Claude/Codex packages. Save every answer to brainstorms/, preserve resumable Q&A history, and update canonical context only with confirmed facts during requested context-building sessions.

**Why:** Onboarding is an initial snapshot. Ongoing interviews capture changing priorities, decisions, and preferences while keeping tentative ideas distinct from current business facts.

## 2026-11-28 - One operating manual, enforced skill mirror

**Decision:** `AGENTS.md` is the single operating manual and `CLAUDE.md` holds only an `@AGENTS.md` import. `.claude/settings.json` adds two hooks (block edits to `.agents/skills/`, sync a skill to the mirror after each edit under `.claude/skills/`) and denies reading `.env` and `.env.local`. One path-scoped rule, `.claude/rules/skills.md`, covers skill authoring.

**Why:** When both files exist Claude Code reads only `CLAUDE.md`, so two hand-synced copies drift unseen. The generated mirror is a rule with no exceptions, which is what a hook is for. Would change if a runtime that reads neither file needs its own manual.

**Alternatives considered:** Keeping two identical manuals and checking for differences. It works but keeps the duplication.

**Consequence:** The hooks and the path rule apply in Claude Code only, and the hooks need `jq`. Codex reads `AGENTS.md` and the mirror, with nothing enforced.

## 2026-11-28 - 3D Brain hardening and limits

**Decision:** The 3D Brain server rejects API requests a browser marks as cross-site or same-site. Renderer dependencies are updated and the bundle rebuilt. The 12-category cap is removed, with colors generated past the palette. On wide screens the legend starts collapsed and scrolls, the smallest text is 11px, and `.mdx` files are read.

**Why:** A cross-site GET carries no `Origin` header, so the earlier check missed it. The pinned dompurify had published advisories. A larger AIOS passes 12 categories, and an open legend then covers the intro text.

## 2026-11-30 - Multi-user server, phase 1

**Decision:** Phase 1 of the multi-user server is built: a TypeScript server with Better Auth sign-in, organization, team and personal note scopes enforced in code and by row-level security, a personal space encrypted under a passphrase the server never sees, a web UI, Markdown import and export, an audit log, and a container image started with `./deploy/up.sh`. It runs on PostgreSQL in the container and on PGlite in tests.

**Why:** The kit has no place to enforce who may read what. Whoever holds the files can read all of them.

**Consequence:** The application runs as a single replica, because unlock state and its rate limits live in one process. The pepper in `deploy/secrets/` must be backed up with the database: a restore without it cannot open any personal space. Limits and what was never run are listed in `deploy/README.md` and the design's "Open and unverified".

## 2026-11-30 - Multi-user server, phase 2: the connector

**Decision:** Phase 2 is built and merged. A person's own AI client signs in to the server over OAuth and reaches `/mcp`, where it reads and writes only the organization and team notes that person may access. Personal notes are never available to a connected app. Skills reach clients through a generated Claude Code plugin and the MCP skills extension, with no MCP prompts. A client identifies itself with a metadata document on a listed host (default `claude.ai`) or is pre-registered in deployment configuration. Dynamic registration stays off. Hosted clients are documented only.

**Why:** People already work in an AI client. The connector brings the shared notes there under the same access rules as the web UI, so nobody copies files to a laptop to use them.

**Alternatives considered:** MCP prompts for skills. Dynamic client registration for clients with no metadata document, such as Cursor: any program could then register itself and appear on the consent page under a name of its choosing.

**Consequence:** Every connection shows the consent page, and no consent is stored. Access tokens last five minutes and cannot be revoked, so a removed member's app can keep working for up to five minutes. A removal, a password change or a reset ends the person's connections. Proven on 2026-11-30 with Claude Code 2.1.332 in a container. No other client has been run. What is unrecorded or never run is listed in `deploy/CONNECTOR.md` and the design's "Open and unverified".

## 2026-12-01 - Multi-user server, phase 3: the desktop app

**Decision:** Phase 3 is built and released as the desktop app 0.1.3, for macOS on Apple Silicon and for Windows. One Electron app has two modes. Standalone runs the same server inside the app on PGlite for one person, with no sign-in screen and no open TCP port. Connect signs in to an organization's server through the system browser. macOS builds are signed and notarized from the first release and update themselves, with a window that shows what changed and installs nothing until the person says so. Windows builds are unsigned and updated by hand. A backup carries the server's secret under a backup key shown once.

**Why:** A person without a coding agent needs something to open. The same server in both modes keeps one codebase and one set of access rules.

**Alternatives considered:** Signing Windows builds now. Every route warns about a new publisher at first, so none meets "no warning" on day one, and signing is a later task.

**Consequence:** In connect mode the notes window shows pages the organization's server serves, so the app adds no protection there beyond a browser's. No person has installed the app on Windows. Single sign-on from the app has run against a stand-in only. Limits and what was never run are listed in `deploy/DESKTOP.md` and the design's "Open and unverified".

## 2026-12-01 - Phase 4 choices

**Decision:** Eleven choices for phase 4 (hardening) are made and recorded in the design's "Owner decisions" table, each marked "phase 4". Only an owner may add or change an identity provider. A person a directory pushes becomes a member at once. The server image is published publicly. Custodians never recover a departed member's space, an administrator may not be a custodian, a person who wrote notes before escrow may refuse it and export first, and purge stays by hand. The vault key is never stored on the server in any form, a browser only shows that vault notes exist, a recovery key the person keeps is required before the first vault note, and an organization may turn the vault off. The phase is planned as four plans in the order Kubernetes, identity, recovery, vault.

**Why:** The phase 4 research left these open, and no plan could be written without them. Each takes the option that keeps the plainest promise to the person whose notes they are.

**Consequence:** Escrow gives an organization no way to produce a leaver's personal notes, and a lost vault recovery key with every device gone loses those notes for good. The research is in `docs/superpowers/research/phase-4/`.

## 2026-12-03 - Escrow: administrators can see who joined and who refused

**Decision:** Phase 4 recovery is built and merged (pull request 32). The audit log keeps naming who joined and who refused recovery through custodians, and owners and administrators read it. The page tells each person so beside Join and Refuse. The Members page still shows counts only. The secret-sharing library stays at `shamir-secret-sharing` 0.0.4.

**Why:** Hiding the name would hide nothing. The person's own named unlock or set-up row sits beside the join or refusal, and an administrator who knows the roster can watch the counts change. An administrator also needs to know who is not covered yet. Telling the person is the honest version of the promise.

**Alternatives considered:** Audit rows without the person, and no row at all. Both leave the choice findable and remove a record. Another secret-sharing library: five were looked at, and none is both maintained and audited.

**Consequence:** Someone who refuses can be asked why by an administrator. No audit covers the library as published: version 0.0.4 undoes one audit fix and returns to the scheme as Shamir gave it. The findings are in `docs/superpowers/plans/2026-12-03-phase-4-recovery.md`, "After the merge".

## 2026-12-03 - The vault: what the server holds and how a person gets back in

**Decision:** Phase 4's vault is built on branch `phase-4-vault`, not yet pushed or merged. The owner approved these calls of the vault plan on 2026-12-03. The server holds one check value per person, derived one way from the vault key, so a device can tell a right key from a wrong one. The vault recovery key is the vault key itself, written with a four-bit check, and a person with the vault open may see it again after the vault passphrase. A person may delete their own vault and start again, and is mailed where mail is set up. A deleted vault note can be restored for 30 days, and a deleted vault cannot. The vault locks when the system locks the screen, sleeps or switches user, and keeps unsaved text, with no idle timer. With the vault turned off, people keep unlock, read, export and delete of the vault notes they have. A packaged app quits when started with a remote-debugging switch. The same pull request carries the recovery pages' copy, every row as approved and row h refused.

**Why:** No wrap of the vault key may be stored on the server (2026-12-01), so the only recovery key there can be is the key. The check value is what stops a second computer making a second key, and lets a typed key be called right or wrong. Without a delete, a person who lost the key and every computer could never have a vault again.

**Alternatives considered:** Storing nothing derived from the key. Moving the key between computers through a relay. An idle timer. A device key that signs every vault request, which would stop a session-holder deleting notes. Each is left out for now.

**Consequence:** Whoever runs the server, or holds a person's session, can delete vault notes or the vault and cannot read them. A vault recovery key that leaks stays good, since no key rotation is built. Windows, a second real computer, a pod and the vault window in a packaged build were never run. The guide is `deploy/VAULT.md`. What building changed is in `docs/superpowers/plans/2026-12-03-phase-4-vault.md`, "Revision after building".

## 2026-12-04 - The vault window's wording

**Decision:** The owner answered the ten wording questions the vault's build left him (pull request 37, merged as `be85849`). The `BUSY` error, the stale alert, the session-ended dialog's detail, the recovery form's heading and its line, the "Tags, separated by commas" label and a "Back" link on the recovery form and on "Delete this vault" take his text. Seven errors that said "not saved" or "the vault did not open" where something else failed now say what did fail. Headings, the other labels, "a new note" and the desktop's one-note line stay as built.

**Why:** Each sentence should name what failed and what is still there. A page with no way back left a person closing the window.

**Alternatives considered:** A side-by-side layout for the stale alert. He kept the layout and changed the sentence.

**Consequence:** Built on branch `vault-wording`. The answers, one line each, are in `docs/superpowers/plans/2026-12-03-phase-4-vault.md`, "Answered on 2026-12-04". The desktop end-to-end suite, vault tests included, passed on `windows-latest` in CI run 47266938680. A person at a Windows computer has still not run it.

## 2026-12-04 - Phase 5 is six plans, and where the assistant's model comes from

**Decision:** Phase 5 is built as six plans in this order: session core, leak-prevention rules, chat, skills, budgets, deployment. The organization's model credential is held by the sandbox's key proxy, never by the server, with an optional base URL for an organization's own Anthropic-compatible gateway. Tests fake the model with a small server in the repo's own test folder.

**Why:** The four prototypes passed on 2026-12-04, so the phase could be planned. One plan for all of it could not be reviewed, and its later parts would be planned before their research. On the model, the owner deferred to the research: a gateway behind a base URL is Anthropic's documented route, and its terms bar routing a product's requests through subscription-plan credentials. On the fake, Anthropic publishes none, four were run, and Claude Code needs one endpoint.

**Alternatives considered:** The chat before the leak rules. Anthropic's API only, with no base URL. A real model in CI. The package `@copilotkit/aimock`, the only maintained fake found.

**Consequence:** A real deployment needs a Console key or a cloud provider's credential, and the owner has neither yet. No test calls a real model. The plan is `docs/superpowers/plans/2026-12-04-phase-5-session-core.md`, the skeletons of plans 2 to 6 are beside it, and the research is `docs/superpowers/research/phase-5/`.

## 2026-12-04 - Plan 1 of phase 5 is built

**Decision:** The session core is built on branch `phase-5-session-core`: a member's question is answered over a streaming HTTP API by a Claude model in an OpenShell sandbox of their own, which reads organization and team notes and reaches the model's host only. Building changed six things in the plan. `allowedTools` was dropped. The sandbox name was shortened to `aios-` and 14 hex characters. A failed upstream call and the upstream body it quotes are both guarded. A start never begins over that person's own pending stop. A turn nobody reads is ended. The real-sandbox script runs in CI as job `assistant-sandbox`.

**Why:** Each came from running the code or from a review of it. The SDK never calls the server's `canUseTool` for a tool that `allowedTools` names, so the server's refusal was not in the path of the three note tools. OpenShell refuses a sandbox name over 19 characters, and the first real run failed at every start on a name of 37. The SDK reports a 401, 429 or 500 from the model as a success result with an error flag, and puts the upstream body in an assistant message. A person's sandbox has one name, so a new start that overlapped the old stop would have its sandbox deleted by that stop. A turn that was never read kept its person busy and wrote no audit row. OpenShell reached Ready on a GitHub runner in a spike, so the script did not have to stay a by-hand run.

**Alternatives considered:** Keeping `allowedTools` and trusting the tool list alone. A name of 19 hex characters with no prefix. Running the real-sandbox script by hand on the owner's Mac only.

**Consequence:** The name keeps 56 bits of its hash. The credential must be a Console API key or a cloud provider's, and a proxy backed by subscription-plan logins may not serve a deployment's users, so no test calls a real model until there is such a credential. The CI job had not run when this was written. The assistant has no screen and no spending limit, and is for trusted members until plans 3 and 5. What is proven, what is not, and the limits the reviews found are in `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Open and unverified". The operator's guide is `deploy/README.md`, "The assistant (not finished)". The plan is `docs/superpowers/plans/2026-12-04-phase-5-session-core.md`, and the runs are in `docs/superpowers/research/phase-5/session-core.md`.
