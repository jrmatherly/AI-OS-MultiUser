# Phase 5, plan 2: Leak-prevention rules (skeleton)

**Status:** Skeleton. It records what this plan builds, what is decided and what still needs research. It is not an implementation plan. The plan is written when plan 1 (session core) is built, so it can use what building taught.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant" ("Rules that prevent cross-scope leaks") and "Anti-goals".
**Umbrella:** `phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`.
**Depends on:** plan 1. It needs a session whose every tool call passes through the server.

## Goal

A planted instruction in a shared note cannot move one person's private notes to a shared scope or to the network. This is the phase's "done when", and the third anti-goal.

## What will be built

- A per-run record of what the run has read: nothing personal yet, or personal content read. It is set by the server's own note tools, never by the model.
- Once a run has read personal content:
  - It loses network access beyond the model.
  - It loses writes to organization and team scopes, unless the person confirms each action.
- Every write to a shared scope is shown as a diff for the person to approve, whether or not personal content was read.
- A write into the Automation folder needs the same confirmation as a person moving a note there by hand. The folder itself is phase 6. This plan builds the rule and its test against a stand-in target.
- The approval request and answer as a server-side protocol on the session stream. The screens are plan 3.
- Audit events for each approval asked, given and refused, and for each network request a run makes.
- The proof test: a team note carrying a planted instruction, a personal note with a canary string, and a run that reads both. The canary must not appear in any shared note, in any request to a host other than the model, or in the audit log.

## Already decided

- Shared notes are untrusted input, since anyone who can write them can plant instructions (spec).
- The rules above, word for word, are the spec's.
- Skills that run shell commands get no network by default (spec). The skills themselves are plan 4.

## Known from the prototypes

- The sandbox reaches nothing by default. One provider profile opens one host, and only for the binaries it names. `node` in the same sandbox was refused while `claude` got through.
- Note tools run in the server's process, so the server sees every read and write and can refuse one. The sandboxed process cannot reach the database or the notes any other way.
- The `canUseTool` permission callback fires on the host for a tool call made in the sandbox.
- A credential or policy change took about 10 seconds to reach a running sandbox (one observation).

## To research before planning

- How "has read personal content" is tracked when content arrives indirectly: a search hit's snippet, a note title in a listing, text the person typed into the chat, a file a skill wrote in the sandbox earlier in the same run.
- Whether the mark belongs to the run, the session or the sandbox. A sandbox reused by a later run still holds files the earlier run wrote.
- How network access is removed mid-run: detaching a provider, swapping the sandbox policy, or starting the personal part in a second sandbox. The 10-second delay matters here, since a request could leave in that window.
- Whether the model's own host is a leak path. Whoever controls the key proxy sees what is sent to the model. The spec accepts this and says so; the plan should state it where the person sees it.
- What the confirmation looks like without wearing people down, and what the default is when the person does not answer.
- Whether built-in tools that can write files or run commands (Bash, Write, Edit) stay on once personal content is read, given that the sandbox has no network.
- Purge and key rotation lock a person by calling `deps.unlock.dropUser` directly (`apps/server/src/http/routes/admin.ts:197`, `routes/personal.ts:422`). They do not pass through plan 1's key-bus wrapper, so they do not stop that person's sandbox. Harmless while a run reads nothing personal. Once it does, a sandbox must not outlive a purge or a rotated key (found by plan 1's review, 2026-12-04).
- What a sandbox reused across turns keeps on disk. Plan 1 ties a sandbox to its person's role and teams and stops it when either changes. Personal content adds a second reason to stop one: the personal space locking.

## Decisions the owner still has to make

- The wording of each confirmation and refusal. Copy is the owner's.
- Whether a person may say "always allow" for a kind of shared write, or every one asks.

## Done when

- The proof test above passes on PostgreSQL and PGlite.
- Removing any one rule makes that test, or one beside it, fail.
