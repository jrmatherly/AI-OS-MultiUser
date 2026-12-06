# Phase 5, plan 4: Skills (skeleton)

**Status:** Replaced. The plan this skeleton led to is `2026-12-05-phase-5-skills.md`, beside it in this folder. The owner approved it on 2026-12-05 and it was built the same day. This file is kept as the record of what was known before the plan was written. Five things below did not come out as written here:

- "The kit's skills, adapted": six are listed. Two were adapted, as three texts: `grill-me`, `onboard` and `onboard-organization`.
- "Skills that run shell commands get no network by default." No skill can run a shell command. The rule and its "Done when" line are in `../later-not-yet-scheduled.skeleton.md`, "A shell for the assistant's skills".
- "One store of skills and not two." There are two. The database holds the skills a deployment can change, which the assistant runs. The kit's six stay as files in the release for a person's own AI client (the plan's call 1).
- "Not tried, and this plan's to try: whether a process inside the sandbox can send a tool call of its own." Not tried. Nothing in the plan runs such a process. The line moved with the shell. The other half was tried: a stopped turn's `claude` process was gone on a real sandbox.
- "A skill's shell command ran inside the sandbox" and "a skill under `/sandbox/.claude/skills` loaded only with `settingSources` including `"user"`" describe the prototype. As built, `settingSources` stays `[]` and skills load from a plugin folder the server writes.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant" (the last rule), and the owner decision "Skills through the connector (2026-11-30)".
**Umbrella:** `../phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`.
**Depends on:** plan 1. Plan 2 for the no-network rule on skills that run shell commands. Phase 2 already serves skills to a person's own AI client (`apps/server/src/connector/skills.ts`).

## Goal

The built-in assistant runs the kit's skills, and a skill in a shared scope cannot be changed by one member to run code in every other member's assistant.

## What will be built

- Skills delivered into a run's sandbox from the server's store, at a pinned version.
- Skill approval: publishing or changing a skill in a shared scope needs an approver permission. A change is a new version, and a run uses the approved one.
- Skills that run shell commands get no network by default.
- The kit's skills, adapted where a skill assumes one person and a folder of files: onboard, audit, grill-me, link, level-up and 3d-brain.
- Audit events for publishing, approving and running a skill.

## Already decided

- Skills in a shared scope are code that every member's assistant will run. Publishing or changing one needs an approver permission, versions are pinned, and skills that run shell commands get no network by default (spec).
- The 3D brain stays a kit skill. It is not rebuilt as a product view (spec, non-goals).

## Known from the prototypes

- The Agent SDK loads skills from the file system. In the sandbox `HOME` and the working folder are both `/sandbox`, and a skill under `/sandbox/.claude/skills` loaded only with `settingSources` including `"user"`.
- A skill's shell command ran inside the sandbox, and the permission callback for it fired on the host.
- The sandbox image carries Claude Code's own built-in skills. The session listed about twenty of them.

## What plan 3 leaves this plan

Plan 3 was built on 2026-12-05 (`2026-12-04-phase-5-chat.md`, in this folder). Each line is read from that plan or its code unless it says otherwise.

- **A run outlives its request.** The pool starts a turn and any reader follows its log (`apps/server/src/assistant/pool.ts`, `chats.ts`). A skill that runs for minutes needs no open connection. It still ends at `ASSISTANT_TURN_SECONDS` and at 20 steps of the model.
- **A tool call is one sentence on the page.** `apps/web/src/assistant/tools.ts` has two sentences for each of the ten note tools and one pair for any other name, "It used a tool." and "It could not use a tool.". A skill or a built-in tool shows as that pair until this plan gives it words. The words are the owner's.
- **An approval is for a note.** The approval event and the screen carry a note's path, title and two bodies (`apps/web/src/assistant/Approval.tsx`). A confirmation for a shell command or a network request is a new kind of event and a new drawing, in the same region outside the transcript.
- **The answer renderer makes no link** but one to `/notes/<id>`. If a skill's output should link anywhere else, that is a new decision for the owner, against his decision of 2026-12-04.
- **The browser-test server.** `apps/server/src/testing/e2e-assistant.ts` runs the real server with a scripted model and a local process for the sandbox, and the Playwright project `assistant` drives it. The third "Done when" line below can use it. The fixture `offered()` returns the tool names the model was offered.
- **The mark and the log.** A sandbox in which a personal tool ran is marked, and a session with its personal space locked reads nothing from that sandbox's conversations. A skill that reads personal notes must set the same mark, or its output reaches a locked window.
- **Not tried, and this plan's to try:** whether a process inside the sandbox can send a tool call of its own (open from plan 2), and whether OpenShell ends the remote process when a run is stopped.

## To research before planning

- How a skill's files reach the sandbox. OpenShell's TypeScript SDK had no file-transfer call when the research was written, and the command-line tool has `sandbox upload`. Check the SDK at the pinned release. Writing the files through an exec's standard input worked in the prototype.
- Which of Claude Code's built-in skills and tools should be off for staff.
- How each kit skill changes for many people. Who may run onboarding for the organization. What an audit measures when the knowledge is rows in a database and not files. Where grill-me saves its answers.
- Who the approver is: a role, a permission an owner grants, or the owner alone.
- How phase 2's skill store and the Claude Code plugin relate to this one, so there is one store of skills and not two.
- Whether a person may have personal skills, and whether those need approval.

## Decided by the owner on 2026-12-05

After two research rounds and a live prototype (`docs/superpowers/research/phase-5/skills.md`). They are in the spec's table.

- **Approver:** the owner only, through a permission statement on the owner role. Owners, administrators and editors may submit a version.
- **First kit skills:** grill-me and onboard. level-up and audit later. link and 3d-brain are not shipped.
- **No shell in plan 4.** A shell arrives later, in a second sandbox with no network. The "Done when" line about a refused host moves with it.
- **No personal skills in plan 4.** Only skills the server put in place load.

## Done when

- A member without the approver permission changes a shared skill, and every other member's next run still uses the approved version.
- Moved by the owner's decision of 2026-12-05 to the plan that adds a shell: a shell-running skill's request to any host is refused, shown in the sandbox's own log.
- Each shipped kit skill completes once in a browser test with the fake model.
