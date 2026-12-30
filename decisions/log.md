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

**Consequence:** Someone who refuses can be asked why by an administrator. No audit covers the library as published: version 0.0.4 undoes one audit fix and returns to the scheme as Shamir gave it. The findings are in `docs/superpowers/plans/completed/2026-12-03-phase-4-recovery.md`, "After the merge".

## 2026-12-03 - The vault: what the server holds and how a person gets back in

**Decision:** Phase 4's vault is built on branch `phase-4-vault`, not yet pushed or merged. The owner approved these calls of the vault plan on 2026-12-03. The server holds one check value per person, derived one way from the vault key, so a device can tell a right key from a wrong one. The vault recovery key is the vault key itself, written with a four-bit check, and a person with the vault open may see it again after the vault passphrase. A person may delete their own vault and start again, and is mailed where mail is set up. A deleted vault note can be restored for 30 days, and a deleted vault cannot. The vault locks when the system locks the screen, sleeps or switches user, and keeps unsaved text, with no idle timer. With the vault turned off, people keep unlock, read, export and delete of the vault notes they have. A packaged app quits when started with a remote-debugging switch. The same pull request carries the recovery pages' copy, every row as approved and row h refused.

**Why:** No wrap of the vault key may be stored on the server (2026-12-01), so the only recovery key there can be is the key. The check value is what stops a second computer making a second key, and lets a typed key be called right or wrong. Without a delete, a person who lost the key and every computer could never have a vault again.

**Alternatives considered:** Storing nothing derived from the key. Moving the key between computers through a relay. An idle timer. A device key that signs every vault request, which would stop a session-holder deleting notes. Each is left out for now.

**Consequence:** Whoever runs the server, or holds a person's session, can delete vault notes or the vault and cannot read them. A vault recovery key that leaks stays good, since no key rotation is built. Windows, a second real computer, a pod and the vault window in a packaged build were never run. The guide is `deploy/VAULT.md`. What building changed is in `docs/superpowers/plans/completed/2026-12-03-phase-4-vault.md`, "Revision after building".

## 2026-12-04 - The vault window's wording

**Decision:** The owner answered the ten wording questions the vault's build left him (pull request 37, merged as `be85849`). The `BUSY` error, the stale alert, the session-ended dialog's detail, the recovery form's heading and its line, the "Tags, separated by commas" label and a "Back" link on the recovery form and on "Delete this vault" take his text. Seven errors that said "not saved" or "the vault did not open" where something else failed now say what did fail. Headings, the other labels, "a new note" and the desktop's one-note line stay as built.

**Why:** Each sentence should name what failed and what is still there. A page with no way back left a person closing the window.

**Alternatives considered:** A side-by-side layout for the stale alert. He kept the layout and changed the sentence.

**Consequence:** Built on branch `vault-wording`. The answers, one line each, are in `docs/superpowers/plans/completed/2026-12-03-phase-4-vault.md`, "Answered on 2026-12-04". The desktop end-to-end suite, vault tests included, passed on `windows-latest` in CI run 47266938680. A person at a Windows computer has still not run it.

## 2026-12-04 - Phase 5 is six plans, and where the assistant's model comes from

**Decision:** Phase 5 is built as six plans in this order: session core, leak-prevention rules, chat, skills, budgets, deployment. The organization's model credential is held by the sandbox's key proxy, never by the server, with an optional base URL for an organization's own Anthropic-compatible gateway. Tests fake the model with a small server in the repo's own test folder.

**Why:** The four prototypes passed on 2026-12-04, so the phase could be planned. One plan for all of it could not be reviewed, and its later parts would be planned before their research. On the model, the owner deferred to the research: a gateway behind a base URL is Anthropic's documented route, and its terms bar routing a product's requests through subscription-plan credentials. On the fake, Anthropic publishes none, four were run, and Claude Code needs one endpoint.

**Alternatives considered:** The chat before the leak rules. Anthropic's API only, with no base URL. A real model in CI. The package `@copilotkit/aimock`, the only maintained fake found.

**Consequence:** A real deployment needs a Console key or a cloud provider's credential, and the owner has neither yet. No test calls a real model. The plan is `docs/superpowers/plans/completed/2026-12-04-phase-5-session-core.md`, the skeletons of plans 2 to 6 are beside it, and the research is `docs/superpowers/research/phase-5/`.

## 2026-12-04 - Plan 1 of phase 5 is built

**Decision:** The session core is built on branch `phase-5-session-core`: a member's question is answered over a streaming HTTP API by a Claude model in an OpenShell sandbox of their own, which reads organization and team notes and reaches the model's host only. Building changed six things in the plan. `allowedTools` was dropped. The sandbox name was shortened to `aios-` and 14 hex characters. A failed upstream call and the upstream body it quotes are both guarded. A start never begins over that person's own pending stop. A turn nobody reads is ended. The real-sandbox script runs in CI as job `assistant-sandbox`.

**Why:** Each came from running the code or from a review of it. The SDK never calls the server's `canUseTool` for a tool that `allowedTools` names, so the server's refusal was not in the path of the three note tools. OpenShell refuses a sandbox name over 19 characters, and the first real run failed at every start on a name of 37. The SDK reports a 401, 429 or 500 from the model as a success result with an error flag, and puts the upstream body in an assistant message. A person's sandbox has one name, so a new start that overlapped the old stop would have its sandbox deleted by that stop. A turn that was never read kept its person busy and wrote no audit row. OpenShell reached Ready on a GitHub runner in a spike, so the script did not have to stay a by-hand run.

**Alternatives considered:** Keeping `allowedTools` and trusting the tool list alone. A name of 19 hex characters with no prefix. Running the real-sandbox script by hand on the owner's Mac only.

**Consequence:** The name keeps 56 bits of its hash. The credential must be a Console API key or a cloud provider's, and a proxy backed by subscription-plan logins may not serve a deployment's users, so no test calls a real model until there is such a credential. The CI job had not run when this was written. The assistant has no screen and no spending limit, and is for trusted members until plans 3 and 5. What is proven, what is not, and the limits the reviews found are in `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Open and unverified". The operator's guide is `deploy/README.md`, "The assistant (not finished)". The plan is `docs/superpowers/plans/completed/2026-12-04-phase-5-session-core.md`, and the runs are in `docs/superpowers/research/phase-5/session-core.md`.

## 2026-12-04 - Plan 2 of phase 5: what the assistant may write, and when it asks

**Decision:** The assistant gains ten note tools in place of three. Every write to an organization or team note asks the person, each time, with no "always allow". The server writes such a note only against a one-time ticket made when the person approved that exact change, so the approval does not rest on the sandboxed process asking first. A new personal note does not ask, a change to an existing one does, and a personal note the assistant wrote is recorded as written by it. An approval waits five minutes, and no answer is a refusal. It shows the change as a diff, with every link's full address and any character that does not print made visible. Reading personal notes is off unless a deployment turns it on, and the server refused to start with it on until plan 3 added the record that a person was told where their text goes. Locking the personal space stops a run that has read personal notes at once, and the key's idle expiry and the end of the session stop it within 30 seconds. A run that read only shared notes goes on. A removal from a team or a changed organization role stops that person's run at once. A member gets 404 when the assistant is switched off. A person stopping their own run is not logged as a failure. The record of a run's network requests is built in plan 4, with skills, and until then a run can make no request beyond the model.

**Why:** Shared notes are untrusted input, since anyone who can write one can plant instructions. A ticket for the exact change is the server's own check, where a prompt to the process could be skipped by a process that misbehaves. Asking every time keeps one approval from covering later writes a planted note asks for. A run that read only shared notes holds nothing the lock protects.

**Alternatives considered:** An "always allow" for shared writes. Trusting the sandboxed process to ask before a write. Stopping every run on lock, including runs that read only shared notes.

**Consequence:** Built on branch `phase-5-leak-rules` and merged as pull request 43, `682a999`. The proof is `apps/server/src/assistant/leak.test.ts`, with the model faked and a local process for the sandbox. Still open and the owner's: whether the server keeps its dependency on `marked` 18.3.0 for the list of links on an approval (call 21; both sides in `docs/superpowers/research/phase-5/leak-rules.md`, "One decision for the owner"). The plan is `docs/superpowers/plans/completed/2026-12-04-phase-5-leak-rules.md`.

## 2026-12-05 - Plan 3 of phase 5: the chat

**Decision:** A member talks to the assistant on a chat page in the web UI and in the desktop app's connect mode. A conversation is kept in the server's memory only, while the person's sandbox lives. Nothing is written to the database or a backup. The screen says when a conversation will be forgotten, a person can save an answer as a personal note of their own, and a person can end one conversation. The approval screen draws whitespace: each tab and each run of two or more spaces in an added line is marked with a count, and one sentence totals them, while the server sends the text as it is. `showHidden` also marks a literal `⟦`, so a hidden character and its mark written out never look the same. The notice before the assistant first reads a personal note names the host the server sends text to and one line the administrator writes naming who operates the model (`ASSISTANT_MODEL_OPERATOR`, required with personal notes on). It always says the receiver may keep the text, and the server keeps what each person was shown, with agreeing in the audit log. An answer is built as elements from the Markdown parser's tokens, with no injected HTML and no library, behind a guard that turns an answer that is too long, too deep or too indented into plain text. The one address that can be clicked is exactly `/notes/<id>`, at most ten in an answer, labelled with the note's real title. A waiting approval is drawn outside the transcript, in a region of its own, and each turn has a heading the page writes that says who is speaking. A person can extend an approval's time once, for another full limit.

**Why:** Storing conversations would put people's text, personal notes included, in the database and its backups. A planted note could hide text in whitespace or in a written-out mark that looks like the real one. A person should know where their text goes before it goes, and an organization should be able to show who agreed to what. Text in an answer is written by a model that may have read a planted note, so nothing in it may act like a control or a link out, and nothing in it may stand where the real buttons stand. Five minutes is short for a long change, and one extension keeps the limit.

**Alternatives considered:** Keeping conversations in the database. Marking whitespace in `showHidden` on the server. Rendering answers with a library and a sanitizer. Allowing every link in an answer, or none. Drawing the approval inside the transcript.

**Consequence:** Built on branch `phase-5-chat` and merged as pull request 45, `de8db5f`. Each of its three "Done when" lines has a browser test in `apps/web/e2e/assistant.spec.ts`, with the model faked and a local process for the sandbox, so the proof does not show that only the model received the text. Migration `0011_assistant_notice` holds what each person was shown. A deployment can now set `ASSISTANT_PERSONAL_NOTES=true` with `ASSISTANT_MODEL_OPERATOR`. Still open: the owner's VoiceOver check of the chat, an approval and the notice (`docs/superpowers/research/phase-5/chat.md`, "Read aloud"). The plan is `docs/superpowers/plans/completed/2026-12-04-phase-5-chat.md`, and what the build decided without the owner is in its "Calls made in this plan" and "Calls the build made".

## 2026-12-05 - Plan 4 of phase 5: who approves skills, which ship, and no shell yet

**Decision:** Only an owner approves a skill in a shared scope, through a permission statement on the owner role. Owners, administrators and editors may submit a version, an owner's own skill needs no second person, and the audit row names the author and the approver. The first kit skills in the assistant are grill-me and onboard: grill-me saves one personal note per answer, onboard's own half writes the person's notes, and its organization half runs only for those who may write organization notes, each write approved. level-up and audit come later, and link and 3d-brain are not shipped. Plan 4 has no shell. When a shell arrives it runs in a second sandbox with no network. There are no personal skills in plan 4: only skills the server put in place, approved and pinned, load, and nothing the sandbox writes loads as a skill.

**Why:** A live run on 2026-12-05 showed that a command `claude` starts reaches the model's host with the organization's key swapped in, and can write into `claude`'s own message pipe, so the same sandbox cannot keep a shell off the network. Claude Code's own sandbox does not start inside OpenShell. A second sandbox with no network refused every request and logged each one. OpenShell's fix for this is an open issue with no pull request. A separate approver role would break the server's role handling in three places, and Anthropic's own plans let only owners approve organization skills. Neither first-release skill needs a shell. A skill the assistant could write would let a planted instruction run at the start of every later run.

**Alternatives considered:** A grantable approver permission, or owners and administrators. All six kit skills, level-up as prompts, or grill-me alone. A second sandbox for the shell in this plan, Claude Code's own sandbox, or running the shell through exec in the same sandbox. Personal skills in plan 4.

**Consequence:** The skeleton's "Done when" line about a refused host moves to the plan that adds a shell. Plan 4 still builds the record of a run's network requests, from the sandbox's log. Plan 4 must also stop Claude Code's own calls to `api.anthropic.com`, which the run saw get through with a base URL set. Both first-release skills need a deployment's personal-notes switch on. The research and the run are in `docs/superpowers/research/phase-5/skills.md`, and the decisions are in the spec's table and `docs/superpowers/plans/completed/phase-5-4-skills.skeleton.md`.

## 2026-12-05 - Plan 4 of phase 5 approved: shipped skills load at first start, and the glob 7 alert is dismissed

**Decision:** Plan 4 (skills) is approved as written. The two skills that come with the server, grill-me and onboard, are in use from the first start, on the same trust as the server's own code. An owner can stop either one or approve a changed version. onboard ships as two skills, `onboard` and `onboard-organization`, so a member is never shown the organization's half. Dependabot alert 21 (`glob` 7) is dismissed as a tolerable risk.

**Why:** Making each shipped skill wait for an owner's approval adds a setup step to every deployment, which the spec's first anti-goal warns against. For `glob`, no safe fix exists: `glob` 14 breaks `@electron/asar` and `rimraf` 2, and `electron-builder` 26.18.0 is the latest release. `glob` 7 reaches this repo only through the desktop build tools, on paths the repo controls, and the flaw needs braces in the build's root or working folder.

**Alternatives considered:** Shipped skills that wait until an owner approves each once. Leaving the `glob` alert open.

**Consequence:** The build starts with Task 1 of `docs/superpowers/plans/completed/2026-12-05-phase-5-skills.md`. Look at the `glob` alert again when a newer `electron-builder` drops `glob` 7.

## 2026-12-05 - Plan 4: the server keeps the main thread on no agent

**Decision:** Every assistant turn passes `agent: ""` in its flag settings, so a plugin `settings.json` in the placed skills folder cannot run the turn as a plugin agent. The Task 4 test that plants a `settings.json` and an agent in that folder stays as the plan wrote it, and is the guard on each Claude Code release.

**Why:** Task 4 found that a plugin `settings.json` naming an agent takes the main thread, and no switch in the plan stopped it. Runs on Claude Code 2.1.334 showed a planted agent can only narrow the tools, never widen them, change the model, reach the system prompt or start hooks or MCP. With `agent: ""` every request was byte-identical to a turn with nothing planted. `managedSettings.agent` did not block it.

**Alternatives considered:** `agent: "claude"`, Claude Code's built-in main agent, which measured the same. No block, with the gap recorded under "What is not closed".

**Consequence:** The meaning of `""` is not documented. If a Claude Code release changes it, the folder test fails and the turn's settings must change. The finding is in the plan's "Checked for this plan" table.

## 2026-12-05 - Plan 4 of phase 5 built: what the build decided about skills

**Decision:** Plan 4 is built as approved, with these calls made during the build. The owner has not decided them. A skill counts as loaded by a conversation when the model calls it, not when the call's result comes back. Three cases count every skill the run was given as loaded: a call the server cannot match to a name, a prompt the person typed that begins with `/`, and a run that ends without finishing. Approving the version that is already in use ends no conversation. The limit of five waiting versions and the limit of 50 names each hold under two requests at once, through database locks. A shipped skill that a later release drops stops counting toward the 50. A stopped shipped skill with no version of its own shows the shipped description on the Skills page. The review of the shipped version shows one button to bring it back, not two. Skill names in a sentence are joined as English joins a list. `minimatch` 9 and 10 are overridden to 11.0.10, not the plan's 11.0.8.

**Why:** A stop or a new version must end every conversation that holds the old text. A run stopped between a skill's call and its result holds it, and so can a run whose call the server could not read, so the build errs toward ending a conversation that did not load the skill. The reviews of Task 1 and Task 4 found each gap. Approving a version twice changes no text, so nothing needs to end. 11.0.10 was the newest `minimatch` 11 when the override was written.

**Alternatives considered:** Counting a skill as loaded only on a successful result, as the plan first wrote it. Ending conversations on every approval. No locks, with the limits checked by a count alone.

**Consequence:** Built on branch `phase-5-skills`, pull request 46. A person may lose a conversation to an owner's decision about a skill their conversation never loaded, when their run was cut short or they typed a `/` prompt. The full list is in `docs/superpowers/plans/completed/2026-12-05-phase-5-skills.md`, "Calls the build made", calls 38 to 55. The suite counts and what was not run are in `docs/superpowers/research/phase-5/skills.md`, "The build". Still open and the owner's: one run of each shipped skill against a real model, and the calls above.

## 2026-12-05 - Plan 5: a budget is dollars per month, unlimited until set, and people see their own

**Decision:** A person's budget limit is in dollars per calendar month. A new person has no limit until an administrator sets the default or that person's own limit, and spend is recorded from the start either way. A person sees their own spend for the month and what is left. Administrators see everyone's. Where spend is counted is the next entry.

**Why:** Every per-person cap in the seven products sampled is in money, and monthly is the one period all of them offer (`docs/superpowers/research/phase-5/budgets.md`). No limit by default keeps a deployment from needing a setup step before anyone can use the assistant, which the spec's first anti-goal warns against.

**Alternatives considered:** Tokens per month. Several periods at once (daily, weekly and monthly). A fixed starting cap. Showing spend only at the limit, or only to administrators.

**Consequence:** Plan 5 needs a price table an administrator can edit, since no provider publishes prices a program can read. The wording a person reads at their limit is still the owner's to approve in the plan.

## 2026-12-05 - Plan 5: spend is counted and refused by a meter of our own

**Decision:** The sandbox's model requests go to a meter the server runs, which forwards them to the model with the organization's key, counts the tokens in each response, and refuses a person's next request with `429`, `error.type: billing_error` and `x-should-retry: false` once they are over their limit. Each turn carries a token, set in `ANTHROPIC_CUSTOM_HEADERS`, that says whose turn it is. OpenShell keeps swapping a placeholder, now for the meter's access key.

**Why:** Both a meter of our own and OpenShell's supervisor middleware counted the same tokens as the run's own `usage` and stopped the next request, measured in throwaway prototypes on 2026-12-05. Only the meter can send the refusal Claude Code documents for a spend limit and does not retry. The middleware's refusal is a fixed 403 that `claude` reads as "Failed to authenticate", its interface is two releases old and expected to change, and with it down the gateway does not start and no sandbox can be created (`docs/superpowers/research/phase-5/budgets.md`).

**Alternatives considered:** OpenShell's supervisor middleware, which keeps identity the sandbox cannot forge and adds no network path. Counting from the session stream, which is the sandbox's own number. A third-party gateway such as LiteLLM.

**Consequence:** The sandbox gains a network path to the meter. The meter must refuse every path but model calls, any token that is missing, ended or reused, and any upstream named by the request, and the hop needs TLS in a cluster. A dead meter holds a turn for about three minutes of retries unless the server's run timeout is shorter. The spec's "enforced at the key proxy" now means this meter.

## 2026-12-05 - Plan 5: the owner's answers before the build

**Decision:** The sentences a person reads at their limit and on the Usage page are built as drafted in `docs/superpowers/plans/completed/2026-12-05-phase-5-budgets.md`. A month is a calendar month by UTC. An answer a person stops is still charged, by an estimate when the model had not yet reported its use. A removed member's usage rows are kept and not purged. The meter can serve TLS, and its first run in a cluster is plan 6's. The plan is built subagent-driven.

**Why:** The estimate leans high on purpose, so a process that drops streams cannot dodge the limit. Usage rows hold no text and are the organization's spending record. How OpenShell's supervisor trusts a private certificate authority is not known, and plan 6 owns the first cluster run.

**Alternatives considered:** Months by the organization's time zone. Deleting usage on purge. Routing the meter through the ingress on the public name, which puts an endpoint that holds the organization's key on the internet. Building in this session with one review at the end.

**Consequence:** The plan's "Answered by the owner" section records these. The build starts at Task 1 once the plan is on `main`.

## 2026-12-06 - The server keeps `marked`, bounded

**Decision:** `apps/server` keeps its dependency on `marked`, at the web's version, to list the links on an approval (plan 2, call 21). Its parse gets two bounds: a body over 1 MiB is refused before the approval is built, and the parse runs in a worker thread with a 1-second deadline, a timeout or a throw refusing the write. Both packages move to 18.4.0 at the next routine bump.

**Why:** The list must agree with what the page renders, and the regular expressions it replaced disagreed in each of three review rounds. Unbounded, the parse is a denial of service: about 1,000 levels of nested list in a 1 MiB body hold the server for 4 seconds (measured), and recent releases keep fixing quadratic inputs. A worker with a deadline bounded the same input at 1 second with the main thread free (measured).

**Alternatives considered:** Keeping it unbounded. Removing it and returning to the regular expressions, as plan 2 was approved. Listing links in the browser, which needs the raw body there. Another parser for web and server.

**Consequence:** The bound is not built yet. Until it is, a member who can steer the model can stall the server for seconds per approval. The research and the scripts are in `docs/superpowers/research/phase-5/marked.md`.

## 2026-12-06 - The bound on `marked` is built

**Decision:** As decided earlier the same day, an approval's link list is parsed in a worker thread stopped after 1 second, after a body over 1 MiB is refused. A timeout or a throw refuses the write.

**Why:** The entry "The server keeps `marked`, bounded".

**Alternatives considered:** One long-lived worker instead of one per read, which saves the 30 ms start but must be restarted after every timeout.

**Consequence:** The research note's "Built" section and the spec's call 21 say what was built. A worker has no memory limit yet.

## 2026-12-06 - Plan 5: what the build decided

**Decision:** Plan 5 is built as planned, with the changes its "Calls the build made" lists as calls 28 to 45 (`docs/superpowers/plans/completed/2026-12-05-phase-5-budgets.md`). Two of them change what a person is charged. An administrator's own price for a model keeps that model's shipped rates for long prompts, where the plan had it lose them. A 2xx JSON answer with no output count is charged by its size, where the plan's text read it as free. The `403` the meter answers for a bad key or token stands: the bundled `claude` did not ask again.

**Why:** The spec's goal is that spending stops at the limit. As planned, an administrator who pressed Save on Claude Haiku 5.5's shown price would have had every long prompt charged a fifth of its list price, and a person could then pass their limit in real money. Each ruling and its reason is a `Ruling:` line in the build's ledger, `.superpowers/sdd/2026-12-05-phase-5-budgets/progress.md`, with the pre-flight rulings C1 to C12 in `preflight.md` beside it. That folder is in the build's worktree and is not committed, so the plan's list is the kept copy.

**Alternatives considered:** Leaving call 6 as written and warning on the page, which needs a sentence the owner has not read. Holding pull request 50 until the limit could end a turn, turned down because no limit could be set on `main` before the Usage page existed.

**Consequence:** An administrator cannot set a cheaper rate for Haiku 5.5's long prompts. An own price typed under a dated model name keeps the long-prompt rate too, fixed after the branch review. The owner has not decided calls 28 to 45 and has not read the sentence of call 36 or the words of call 38. The branch's review sorted the minors each task's review deferred, and those still open are in the spec, "Open and unverified", "From phase 5's budgets build". Job `assistant-sandbox` has not run the six new real-sandbox tests on the Docker driver.

## 2026-12-25 - An own price for Haiku 5.5 scales its long-prompt price

**Decision:** When an administrator sets their own price for a model with a dearer price for long prompts, each long rate is their rate times the shipped long rate over the shipped short one. Only Claude Haiku 5.5 has one, and it is five times for all five kinds. This replaces the larger-of rule in plan 5's call 28. Claude Opus 5.6 and Claude Sonnet 5.6 get shipped prices, and every shipped row was checked against the pricing page on this day.

**Why:** An own price is there for a rate that differs from the list, such as a negotiated discount or the 10% a cloud's regional endpoint adds. The larger-of rule charged long prompts at the list price in both cases: too much with a discount, and too little with a markup, so a person could pass their limit in real money. Saving the shown price still changes nothing. The two 5.6 models had no row, so they were charged at the price for any other model: 2.5 times the list price for Opus 5.6's input and output, and 5 times for Sonnet 5.6's.

**Alternatives considered:** Five more price fields for long prompts, which needs a migration, a wider form and new words. Keeping the larger-of rule with a sentence on the page, which explains the wrong charge and does not fix it.

**Consequence:** An organization whose discount covers only one of the two tiers cannot enter that. The scaling needs a name that matches a shipped row, so an own price under a Bedrock id, such as `anthropic.claude-haiku-5-5`, gets no long-prompt price. Plan 6, which adds the cloud providers, has to settle that. The Usage page still does not say that long prompts cost more, and a sentence there needs the owner's approval.

## 2026-12-25 - Plan 6 is split, Kubernetes first

**Decision:** Plan 6 of phase 5 (deploying the assistant) becomes two plans. The Kubernetes half comes first, on OpenShell 0.1.14, and the Mac half after it. Before the Kubernetes plan is written, a trial on a throwaway kind cluster in CI shows whether that release starts a sandbox there and answers through our meter.

**Why:** The Mac half has no maintained driver: OpenShell 0.1.12 is the last release with one. OpenShell stopped testing kind after 0.1.13, so only a run of our own shows whether it still works there (`docs/superpowers/research/phase-5/deployment.md`).

**Alternatives considered:** One plan for both halves, which would hold Kubernetes back until a Mac driver is released.

**Consequence:** The assistant in standalone mode waits. The other decisions that belong to the Mac half are listed in the research record.

## 2026-12-25 - Plan 6a: how the assistant is deployed on Kubernetes

**Decision:** The assistant stays off by default, and the chart gets one switch for it. We publish no sandbox image: an organization builds ours from the Dockerfile. OpenShell 0.1.14 and Agent Sandbox v1.0.3 go beside our chart, in a namespace of their own, from our guide. The server registers its own model provider in OpenShell. The guide claims Microsoft Foundry and Amazon Bedrock by static key, labelled "not run". OpenShell is bumped monthly, and within two working days of an advisory on a path we use, which a daily workflow looks for. For an unfixed escape or key leak, the assistant is turned off the same day, and four conditions say when to start building a replacement. The full text is decisions 3 to 9 in `docs/superpowers/research/phase-5/deployment.md`.

**Why:** The owner asked for the research and for its confirmed recommendations to stand as decisions. Two differ from the first recommendations. A public image would redistribute Claude Code to anyone, which Anthropic's terms do not cover, and a public GitHub package cannot be made private again. The old trigger for leaving OpenShell counted 14 days from an advisory, and every advisory so far came after its fix.

**Alternatives considered:** A public image once Anthropic answers. OpenShell as a dependency of our chart. An operator registering the provider by hand. Weekly bumps.

**Consequence:** An organization needs a registry of its own and a cluster administrator once. `ASSISTANT_PROVIDER` and `deploy/assistant/profile.yaml` go away. The questions to Anthropic about who the key serves and about sign-in methods still need an answer before the assistant is released.

## 2026-12-26 - Plan 6a is built: what the owner decided on the way

**Decision:** Three things the owner told the build on 2026-12-25. Build the Kubernetes plan now, with the two tasks suggested with it: keeping text whose save fails late (pull request 61) and a recording of the desktop app's windows when a test fails (pull request 62). Keep the logs of CI runs 51831651232, 51810654157 and 51809274811, which show the first eight characters of turn tokens that are dead: "if the logs are useful, keep them". The page's sentence for a long wait is "This can take a few minutes."

**Why:** The logs are useful. The first shows that the tests of what a sandbox is refused can fail, and it is the source of the line `deploy/chart/check.mjs` tests CI's log filter against. The other two back the research record. The old sentence promised half a minute, and a gateway restart takes up to 90 seconds and a first image pull up to ten minutes.

**Alternatives considered:** Deleting the three logs once the plan's pull requests were merged, which the owner chose first and then replaced.

**Consequence:** Eight characters of each dead token stay public until GitHub expires the logs. The plan is built, in pull requests 63, 66, 67 and 71, and is at `docs/superpowers/plans/completed/2026-12-25-phase-5-kubernetes-assistant.md`. Still the owner's alone: one real answer with a key of his (run B in `docs/superpowers/research/phase-5/deployment.md`), and the two questions to Anthropic there, before the assistant is opened to an organization.

## 2026-12-26 - Phase 6: how scheduled runs work

**Decision:** The owner approved the five choices and the defaults in `docs/superpowers/research/phase-6/cadence.md`, "For the owner". Three plans: schedules and the inbox, then the Automation folder, then finish on unlock. The desktop scheduler, the tray and the login item follow plan 5.6b. Schedules run on time only, daily at most. Prompts and answers are stored, sealed under a key for each person that the server's secret wraps. No run starts until an administrator has set a monthly limit for background runs, and each run has a limit of its own. Unlocking makes the part that needs private notes ready, and one click starts it.

**Why:** A run has to read its prompt and write its answer while the person is away, so nothing only the person can open would do. A copy of the database alone shows nothing. Runs that nobody watches need a limit before they start, not after. Starting work on private notes at every unlock would send them to the model when a person only wanted to read one.

**Alternatives considered:** Prompts and answers in plain text, the record's first version, which every later backup would keep. Answers sealed to a key only the person's passphrase opens, which protects little more and shows nothing while locked. Starting the second part at unlock by itself.

**Consequence:** This departs from two earlier decisions. Of 2026-12-04, that nothing of a conversation is written to the database or a backup: a schedule's prompt and final answer now are, sealed. And "finish on next unlock" now waits for a click. Whoever holds the database and the server's secret can read prompts and answers. The $1 for one run is a guess until a real model has been measured.

## 2026-12-26 - Phase 6, plan 1: what the build decided

**Decision:** Schedules and their answers are built as planned (`docs/superpowers/plans/completed/2026-12-26-phase-6-schedules.md`), with these rulings on the way.

- A schedule that is due and waiting keeps its time when only its name, prompt or mail box changes.
- A run started by hand never takes the place of a due one, so a run is unique by schedule, kind and due time.
- The answer is the text after the last tool result, where the plan said the last tool call. A refused call sends no event, so a step would have been stored.
- Deleting a schedule stops its run. The plan did not say.
- Mail goes for a finished run, a failed one and the failure that pauses a schedule. A skipped or interrupted run sends none.
- When the end of a run could not be stored, no audit row or mail says that it ended.
- The hourly sweep and the clean-up at start run on every server, also with the assistant off, so answers go after the kept days whatever is switched off.
- A prompt or a name of only spaces is refused.
- Administrators see "This person paused it." and only "Skipped" or "Stopped" where the reason speaks to the person as "you". The owner approved both.
- The chart refuses a value of `ASSISTANT_BACKGROUND_RUNS` outside 0 to 16.

**Why:** Each closes a case where a person would lose a run, pay for one that keeps nothing, or have more stored than they were told. The chart checks this one number because it is the switch an operator turns, and a server that refuses to start is the whole site down.

**Alternatives considered:** Letting a deleted schedule's run finish, which costs money and stores nothing. Mail for skipped runs, for which no sentence is approved.

**Consequence:** Turning scheduled runs off by the variable and on again starts one missed run for each schedule, while lifting the administrator's stop starts none. The guide says so. On a cluster, the kind job has shown a run started by hand, by a signed-in owner, with a fake model (run 52006020287). Not shown there: the timer, a due schedule or a signed-out owner, which the server's own tests cover. Not shown anywhere: what a run costs with a real model. The $1 for one run stays a guess.

## 2026-12-26 - Phase 6, plan 1: the sentences the build lacked

**Decision:** The owner asked for these after the merge.

- A run that needs more than 20 steps says "It needed more than the 20 steps a run may take." It counts toward the pause, as before.
- All schedules says "Settings saved." after a save.
- A save that shortens the kept days asks first: "Saving deletes answers older than {n} days. This cannot be undone."
- Each time in the Answers list, and on an answer's page, is followed by its time zone.
- "Answers" as the list's heading, and "after 1 day" for one kept day, stay.

**Why:** "The model did not answer." was untrue for a prompt that asked for too much, and told nobody what to change. The rest told a person or an administrator less than they needed.

## 2026-12-26 - Phase 6, plan 2 approved: the Automation folder

**Decision:** The owner approved the plan (`docs/superpowers/plans/2026-12-26-phase-6-automation-folder.md`), its six points and its sentences, and a build with a fresh agent for each task.

- The folder's key has two copies: one that the server's secret wraps, for runs, and one sealed under the person's own key. So "follows the recovery setting" means that the folder comes back with the personal space.
- An answer that used the folder opens only while the personal space is unlocked.
- A note moves with its earlier versions, and a deleted one goes back under the person's own key.
- The folder can be turned off without the passphrase.
- When someone leaves, the server's copy of the key is deleted, and the notes stay until a purge.
- An import never writes into the folder.

**Why:** Someone with a session and no passphrase, such as an administrator who reset a password, must not read the folder through a schedule. Someone who comes back must not find their notes lost.

**Alternatives considered:** Opening such an answer like any other, which saves a passphrase each time. Destroying both copies of the key when someone leaves, as the design's words suggest. A schedule that reads the folder only if its prompt was saved while unlocked, which would close a leak of a few bits for each run.

**Consequence:** Whoever holds the database and the server's secret can read the folder, and a backup made while it was on opens later changes too, until a note is moved out or the person replaces their key. The pages say so. The plan also carries the fix for a settings page left open, as its Task 1.

## 2026-12-27 - Phase 6, plan 2: what the build decided

**Decision:** The Automation folder is built as planned (`docs/superpowers/plans/2026-12-26-phase-6-automation-folder.md`), on the branch `phase-6-automation-folder`, with these rulings on the way.

- Turning the folder off asks first. The approved sentence about backups needed a place.
- Any personal tool that answers marks the run as having read the folder, an empty search too. Its answer then waits for the unlock.
- A move leaves no audit row, as planned. The server's request log keeps its line for it, with the note's id, as for any request about a note.

**Why:** The mark errs to the closed side. Administrators do not read the request log, and whoever runs the server can read the folder anyway.

**Alternatives considered:** Hiding a move from the request log, which was built and undone (`0d8eafd`).

**Consequence:** One thing the plan did not say, and nobody chose: turning scheduled runs or personal notes off for the whole server stops every run reading a folder, and leaves the server's copies of the folder keys in the database until each person turns their folder off. Whoever holds the database and the server's secret still reads those folders. The guide says so (`deploy/ASSISTANT.md`, "The Automation folder"). It is the owner's to keep or change. Not run: a run that reads the folder on a cluster, a real model, and a recovery with notes in the folder.

## 2026-12-27 - Phase 6, plan 2: three answers before the merge

**Decision:** The owner settled the three points the build of the Automation folder left open.

- The personal settings say "Notes in your Automation folder can also be opened by whoever runs the server." while the server has a copy of the folder's key. That includes a folder that waits for a new agreement, and one left on when the feature was switched off for everyone.
- Switching scheduled runs or personal notes off for the whole server keeps the server's copies of the folder keys.
- One agreement to the notice of where personal text goes serves both the chat and the folder. Agreeing to a changed notice in the chat lets scheduled runs read the folder again.

**Why:** The settings said that only the passphrase and the recovery codes open the notes, which a folder makes untrue. Deleting the keys would make every member turn their folder on again after a brief switch-off. The notice is the same text about the same address in both places.

**Alternatives considered:** Deleting the copies on a switch-off. A separate agreement for the folder, which needs a column in migration `0015`.

**Consequence:** Whoever holds the database and the server's secret still reads the folders after a switch-off, until each member turns theirs off or moves the notes out. The chat asks for no passphrase, so someone with only a signed-in session can agree for the person. They still cannot read a personal note, or an answer that used the folder.

## 2026-12-29 - Privacy sentences about the folder and the custodians

**Decision:** The owner approved new words for sentences that said more than is true.

- The folder's introduction says whoever runs the server can read the folder at any time, and that scheduled runs cannot read the other personal notes while the person is away.
- Turning the folder off, off and not available all say that a backup made while it was on also opens later changes, and that moving a note out keeps later changes closed.
- With too few custodians left, and when joining fails because recovery is not active, the pages say who can let the person back in, not who can open the notes.

**Why:** Whoever controls the server could read the other personal notes too. A note moved out stays readable in an old backup. A folder's notes open for whoever runs the server, so "only your passphrase and your recovery codes" was untrue.

**Consequence:** "While you are away" stays true once plan 3 lets a person start a run that reads their other notes.

## 2026-12-29 - Two more sentences about the Automation folder

**Decision:** The owner approved both after the review of the entry above.

- The folder's introduction says whoever runs the server can read the notes at any time until the person turns the folder off.
- Moving a note out says that it becomes one of the other personal notes, which scheduled runs cannot read while the person is away.

**Why:** Turning the folder off deletes the server's copy of the key. "Only you will be able to read it" was untrue: whoever controls the server could read a personal note outside the vault, and so could the custodians of a person who joined recovery.

## 2026-12-29 - Phase 6, plan 3 approved: finish on unlock

**Decision:** The owner approved the plan (`docs/superpowers/plans/2026-12-29-phase-6-finish-on-unlock.md`), its seven points and its sentences, and a build with a fresh agent and a review for each task.

- A box on each schedule, off at first, lets a second part read the person's other personal notes. Vault notes stay out.
- The second part is a new answer beside the first, sealed under the person's own key.
- Locking the space, or its idle time, stops it. What was written is dropped, and it can be started again.
- Only the newest answer of a schedule can be finished.
- It counts as a scheduled run and sends no mail. Its failure does not count toward the pause.
- An administrator sees that it ran, when and at what cost, and in the audit log whether a lock ended it.

**Why:** The model cannot say which private notes it is missing, so the person does. Text from private notes must not be stored where the server can read it at any time.

**Alternatives considered:** Storing the second answer like the first. A run that holds the space open for someone who has walked away. Leaving these runs out of the administrators' list, where the costs would then not add up.

**Consequence:** Three sentences about the Automation folder gain "while you are away", since a second part reads folder notes also when the folder is off.

## 2026-12-29 - Phase 6, plan 3: what the build decided

**Decision:** Finish on unlock is built as planned (`docs/superpowers/plans/completed/2026-12-29-phase-6-finish-on-unlock.md`), on the branch `phase-6-finish-plan`. These rulings were made while building, by the lead session. None is the owner's decision, and each is the owner's to keep or change.

- A finished second part counts only while it has its text. An answer that a key replacement emptied can be finished again.
- The second part gets the first answer only when it reads as every team the first did. Otherwise it ends with "Your access changed." and no sandbox starts.
- When the person's lock is held as the answer is stored, the store is tried a second time before the run ends as locked. A personal export holds that lock too. A stop between the two tries is heard, and so is one while a try waits: it undoes the store, for a first part too.
- Nothing can be finished for someone without a personal space, also when their schedule has the box ticked through the API.
- The end of a run watched on its page is said with "Done". "One of your schedules is running. Try again when it has finished." goes once none is running. Both use words already approved.

**Why:** The first three close a case where a person would pay for an answer and lose it, or be told an untrue reason, or where text made in a team would reach someone just taken off it. The fourth keeps the page from offering an unlock that cannot be. The last two filled places the plan gave no sentence for.

**Alternatives considered:** Counting an emptied second answer as finished, which leaves the person with neither the answer nor the click. Ending the run as locked at the first busy lock, as the plan said.

**Consequence:** Only a lock during the commit that stores an answer comes too late to undo it: the answer is there, sealed under the person's key, at their next unlock. The unlock page has no way back to the answer but the navigation. Not run: a real model, so how well it merges the two parts and what a second part costs are not known, and a second part on a cluster, where the kind job runs a first part alone. Each is in the design, "Open and unverified", "From phase 6's finish-on-unlock build", with what would settle it.

## 2026-12-29 - Phase 5, plan 6b: the five open decisions for the Mac

**Decision:** The owner accepted the recommendations on record for decisions 2 and 10 to 13 (`docs/superpowers/research/phase-5/deployment.md`, "Decisions for the owner").

- The Mac runs OpenShell v0.1.12. We build and prove on it, and do not release widely on it.
- The app carries e2fsprogs, with its source on the same release.
- Two local ports, behind a switch that is off at first and names both.
- A person alone is asked for a spending limit when they enter their key, with "no limit" as a choice.
- Usage and Skills show when the assistant is on. The person approves their own skills.

**Why:** v0.1.12 is the last release with a driver for the Mac, and it gets no fixes. Two critical advisories are open in it, on paths we do not use (inferred).

**Alternatives considered:** Waiting for a maintained driver. The app's own part is needed with any driver.

**Consequence:** The build can be finished and still wait on OpenShell before a wide release.

## 2026-12-30 - Phase 5, plan 6b: the macOS sandbox, not OpenShell

**Decision:** The owner asked for more research before approving the Mac plan, and for its confirmed findings to be written in as our decisions. He then chose the macOS sandbox over OpenShell v0.1.12. The plan holds the thirteen decisions (`docs/superpowers/plans/2026-12-30-phase-5-mac-assistant.md`). This replaces "Mac first, using OpenShell" and, of the entry of 2026-12-29 above, the OpenShell version, the disk tools and the second port.

**Why:** The assistant has no shell, file or web tool, so there is one process to hold. 135 tests, which run the real Claude Code against a fake model, passed under a profile that denies everything but one folder and one local port. No release of OpenShell since v0.1.12 has a driver for the Mac, and none is dated.

**Alternatives considered:** OpenShell v0.1.12 behind a hidden switch, with a public base image and three safeguards off. Both, with the image published for a later shell. Apple's `container`, which needs macOS 26 and an administrator.

**Consequence:** The sandbox shares the Mac's kernel, so it holds a malicious Claude Code less well than a virtual machine. Apple calls the command deprecated. The app is to check at each launch that it still refuses a file and a port (Task 2, not built). The owner has to agree to Anthropic's Commercial Terms, if that is not done, and ask whether our sandbox restricts Claude Code's sign-in and whether our public packages may carry the Agent SDK's JavaScript. He also has to ask whether a meter on the person's own Mac, which forwards their requests with their own key, "intermediates" their use, which the terms forbid. Until the first and the last of these are answered the assistant stays hidden on the Mac.

## 2026-12-30 - Our packages carry no Claude Code

**Decision:** The builds of the server image and the desktop app remove the Agent SDK's own copy of Claude Code, and fail if a file over 50 MB is left.

**Why:** The server never starts it, and we have no written yes from Anthropic to publish it. The next release of either would have. None so far has.

**Consequence:** The image goes from 1.16 GB to 555 MB, and the staged app from 560 MB to 177 MB. This does not settle the licence question: the Agent SDK's JavaScript has the same licence text and still ships in both. It is one of the questions for Anthropic.
