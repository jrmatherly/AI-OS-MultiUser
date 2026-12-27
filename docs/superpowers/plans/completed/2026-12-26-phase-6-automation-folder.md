# Phase 6, plan 2: The Automation folder (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Approved by the owner on 2026-12-26, with the six points and the sentences below. Built on 2026-12-27 with superpowers:subagent-driven-development. Reviewed twice against the code on 2026-12-26, for privacy and for whether it can be built, and changed for what held up.

**Goal:** A person puts chosen personal notes in a folder that their scheduled runs can read while they are signed out, and is told who else can then read them.

**Architecture:** A folder note is a personal note of tier `automation`, sealed under a key of its own. That key is stored twice: wrapped by the server's secret, for runs, and sealed under the person's own key, for their pages. Moving a note seals all its revisions again under the other key. A run gets three more tools that only read, and an answer that used the folder opens only while the person's space is unlocked.

**Tech Stack:** As plan 1. One migration, `0015_automation`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Goals", "Anti-goals", "Owner decisions" (settled) and "Scheduled and background runs" before any task.

**Research:** `docs/superpowers/research/phase-6/cadence.md`, findings 6 and 7, and "Plan 2: moving a note between two keys". `scripts/automation-move.mjs` there runs the move and the two races below on PostgreSQL.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## For the owner: what this plan decides

Your decisions of 2026-12-26 and the design left six points open. The owner approved these with the plan on 2026-12-26.

1. **What "follows the recovery setting" means.** The folder opens on the person's pages only while their personal space is unlocked, and comes back with that space, by recovery codes or custodians. No extra share is made. The setting cannot protect the folder from whoever holds the database and the server's secret, and the page says so.
2. **An answer that used the folder opens only while the personal space is unlocked.** Otherwise someone with only a session, such as an administrator who reset the password, could schedule "print my Automation folder" and read the answer. The cost is a passphrase before such an answer. The other way is to open it like any other answer. The unlock hides the text and not how a run ended, how long it took or what it cost. Whoever writes the prompt could steer those, a few bits for each run, and each run leaves an audit row.
3. **A note moves with its history.** Its older versions are sealed under the folder's key too, and the question says so. A folder note that is deleted is sealed under the person's own key again.
4. **The folder can be turned off at any time, without the passphrase.** The server's copy of the key is deleted. The notes stay the person's, and no run reads them. A backup made while the folder was on still opens what is in it, later changes included, until the note is moved out or the person replaces their key. The page says so.
5. **When someone leaves, the server's copy of the key is deleted at once.** The notes stay sealed until an administrator purges them, as other personal notes do. The design says that leaving "destroys the Automation key". Destroying both copies would lose the notes of someone who comes back.
6. **An import never writes into the folder.** A file whose path a folder note has is refused, with the reason in the import's list. The design asks for a confirmation before text goes into the folder, and an import has none.

The owner approved the sentences under "Sentences for the owner" too.

## What this plan leaves out, on purpose

- **The part that waits for an unlock, and other personal notes in a run.** Plan 3.
- **A choice for each schedule of whether it reads the folder.** The person chooses by what is in it.
- **A tool that moves a note, or makes one in the folder.** The assistant can neither widen what runs read nor suggest it with a button.
- **More than one folder, or sharing one.**
- **The desktop app's standalone mode.** It has no assistant, so no folder.
- **The connector.** It opens no personal note, and no folder note.
- **A mark on search results.** The note's own page has one.

## Global Constraints

- The database is reached only through `withUser` or `withSystem`. Every suite that touches it runs on both engines through `forEachEngine` or `forEachServerEngine`.
- A run writes nothing, reaches no network beyond the model, and delivers only to its person's own list.
- No title, path or text of a folder note is in the server log, an audit row, a mail, or anything an administrator is sent. The one count is the total of an import or an export, which has an audit row today.
- A vault note is never opened, moved or counted. Every reader names the tiers it opens.
- No new dependency. New sentences are the ones in "Sentences for the owner", in `apps/web/src/copy.ts`. Short sentences, no em dashes.
- A test file that starts `claude` sets `testTimeout` to 120,000 ms. Whole suites run one at a time, one package at a time, under `lockf -k .claude/worktrees/suite.lock`. After a change to core run `pnpm --filter @aios/core build`.
- Every task ends with `pnpm typecheck` and `pnpm lint` passing, and each new behaviour's test is seen to fail once with the behaviour removed.
- `.claude/rules/server.md` is edited by the lead session after it reviews the task, not by the task's agent.

## Calls made in this plan

1. **The folder is in one of four states,** worked out in one place, `folderStateOf` in `apps/server/src/http/routes/folder.ts`, and every page goes by it:

   | State | When | A run reads it |
   |---|---|---|
   | `unavailable` | Scheduled runs or `ASSISTANT_PERSONAL_NOTES` are off | no |
   | `off` | The server has no copy of the key | no |
   | `agree` | It has one, and the notice has changed since the person agreed | no |
   | `on` | It has one, and the person agreed to the notice of now | yes |

   In every state a person can read, edit, export, delete and move out what is there. A note goes in only in `on`. Someone with no personal space reads `off`, so a first schedule still offers them the card, and the link leads through set-up.
2. **It is opt-in.** Turning it on needs an unlocked space and the notice of where personal text goes, the one the chat uses.
3. **When the notice changes, runs go on without the folder** until the person agrees again. The Scheduled page says so. Skipping the run would lose the part that needs no folder.
4. **Locking the space, signing out and a new personal key do not stop a run that reads the folder.** The decision of 2026-12-04 on locking is for a chat, which uses the person's own key. Turning the folder off refuses the run's next read. A run that has read the folder already goes on, and its answer stays behind the unlock.
5. **A new personal key makes a new folder key.** An old personal key opens the old folder key, and custodians may have held one.
6. **A run's read holds the person's personal lock.** Without it a key replacement can commit between the key and the text, and the text does not open (run, `automation-move.mjs`).
7. **A save chooses its key after it has the lock,** from the row as it is then. Today a save that waited for a move fails with an error and changes nothing (run, the same script). It has to succeed under the new key.
8. **One path, one note, over both tiers.** An import refuses a path that a folder note has, and saves the rest.
9. **Turning the folder on and off is in the audit log. Moving a note is not:** an administrator would learn when and how often. Agreeing to the notice there writes the same `assistant.notice` row as in the chat.
10. **The chat reads folder notes like other personal notes,** while the space is unlocked and personal notes are on. A change to one asks, as today, and the approval says who else may read the note.
11. **The context card is offered on the Scheduled page** to a person with exactly one schedule and an empty folder. No dismissal is stored: a second schedule or a first note ends the offer. A session without the passphrase learns whether the folder is empty, and not how many notes it holds.
12. **A stale settings page is refused, also when it would stop all schedules.** The page then shows the settings of now, and one more press stops them.

## Data

Migration `packages/core/src/db/migrations/0015_automation.ts`, run as `aios_owner`.

| Table | Columns |
|---|---|
| `app.automation_keys` | `user_id` text primary key, `own` bytea (48 bytes: the key sealed under the person's own, with its tag), `own_nonce` bytea (12 bytes), `server` bytea null (60 bytes, `pepperWrap`), `created_at` timestamptz default now() |
| `app.schedule_runs` | gains `read_folder` boolean not null default false |

- Row-level security is forced. A person reads their own row. Insert and update need their own id and `app.is_member()`, in `with check` and not in `using`, as `schedules` has it. Grants to `aios_app`: `SELECT, INSERT, UPDATE`.
- `app.schedules_clear` and `app.schedules_sweep` are replaced: as in `0014`, and they also set `server` to null, the first for the person, the second for anyone with no member row. Each does it after its schedule locks. In `schedules_clear` that is before the shared `purge` text, whose last statement sets the count.
- `app.purge_personal` is replaced: as in `0014`, and it deletes the row after `purge` has the schedule locks. The other order can deadlock with the sweep, which holds every schedule before it changes a key.

**Associated data.** `own` is sealed with `automation-key:own:v1:<userId>`, and `server` is wrapped with `automation-key:v1:<userId>`. A folder note's revisions keep `noteAad` as it is. The keys differ, so a revision sealed for one tier does not open in the other.

## Files

| File | Responsibility |
|---|---|
| `packages/core/src/keys/folder-key.ts` | The folder key's two copies: read, make, replace |
| `packages/core/src/keys/reseal.ts` | Seals a set of revisions again under another key, a page at a time. Moved out of `rotateUserKey` |
| `packages/core/src/notes/folder.ts` | On, off, and what is stored about the folder |
| `packages/core/src/notes/repo.ts` | Every reader and writer picks the key by the note's tier, and `moveNote` |
| `apps/server/src/http/routes/folder.ts` | The folder's state and its routes |
| `apps/web/src/pages/AutomationFolder.tsx` | The folder's page, and turning it on and off |

## Review Focus

Inputs the spec implies and a person will meet. Each has its test in the task named.

1. **A person saves a note in one tab while they move it in another.** The save lands, under the key of where the note now is (Task 3).
2. **A person replaces their key, or recovers, with notes in the folder.** Their pages and their runs both still read them (Task 3).
3. **A person who has forgotten their passphrase wants runs to stop reading the folder.** Turning it off needs no passphrase (Tasks 2 and 5).
4. **Someone with a session and no passphrase asks a schedule for the folder's text.** The answer does not open (Tasks 4 and 5).
5. **A planted instruction in a team note tells a run to copy the folder somewhere.** It has no tool that writes, and the text goes only into the person's own answer (Task 4).

## Sentences for the owner

`{…}` is filled in by the page.

| Where | Sentence |
|---|---|
| Navigation, heading | Automation folder |
| Under the heading | This folder is for notes that your scheduled runs may read while you are away. Whoever runs the server can read them too. Your other personal notes stay closed to both. |
| Off, the button | Turn on the Automation folder |
| Under that button | Nothing is in it until you put it there. |
| On, the button | Turn off the Automation folder |
| Turning it off | Scheduled runs will stop reading these notes. The notes stay here. Backups made while it was on can still open them, and what you change in them later. Move a note out to end that. |
| Off, with notes in it | Scheduled runs do not read these notes now. Backups made while the folder was on can still open them. Move a note out to end that. |
| Where it is not available, with notes in it | Your organization has turned this off, and scheduled runs do not read these notes now. Backups made while the folder was on can still open them. Move a note out to end that. |
| When the notice changed | Scheduled runs do not read your Automation folder now, because where your personal notes go has changed. |
| Its link, on Scheduled | Read what changed |
| A note put in while it is off | The Automation folder is off. Turn it on first. |
| Nothing in it | No notes in the folder yet. |
| On a note, the buttons | Move to the Automation folder · Move out of the Automation folder |
| Moving in, the question | Move "{title}" to the Automation folder? |
| Under it | Your scheduled runs will read it while you are away. Whoever runs the server will be able to read it and its earlier versions. |
| Moving out, the question | Move "{title}" out of the Automation folder? |
| Under it | Only you will be able to read it, while your personal space is unlocked. Backups made while it was in the folder still hold a copy that the server can open. |
| The question's buttons | Move · Cancel |
| On a folder note and its editor, while on | In the Automation folder. Your scheduled runs and whoever runs the server can read this note. |
| The same, in the other states | In the Automation folder. Scheduled runs do not read this note now. Whoever runs the server may still be able to. |
| In an approval | This note is in your Automation folder. Your scheduled runs and whoever runs the server may read it. |
| A file an import refused | Your Automation folder has a note at this path |
| Scheduled, under the heading, with the folder on | The assistant can answer a prompt on a schedule while you are away. It reads organization notes, your teams' notes and your Automation folder, and changes nothing. |
| The offer, heading | Tell your schedules about you |
| The offer | A short note about your role and priorities makes answers fit you better. We have a draft for you to change. |
| The offer's link | Write the note |
| An answer behind the unlock | This answer used your Automation folder. Unlock your personal space to read it. |
| Settings changed meanwhile | Someone changed these settings while this page was open. Yours were not saved. The settings below are the ones in use now. |
| Audit labels | Turned on their Automation folder · Turned off their Automation folder |

**The draft card.** Path `about-me.md`, title `About me and my priorities`, body:

```markdown
## My role

What I do, and who I do it for.

## This quarter

1. The most important thing.
2. The next one.

## What I want from a summary

- What needs a decision from me, first.
- Short sentences.
```

The line the server puts before a prompt, read by the model alone, gains for a run with the folder: "You can also read the notes this person put in their Automation folder, with the personal note tools."

---

### Task 1: A stale settings page is refused

Stands alone. All schedules sends all four settings as it last read them, so a page left open undoes another administrator's change and can shorten the kept days without asking.

**Files:**
- Modify: `packages/core/src/schedules/settings.ts`, `settings.test.ts`, `packages/core/src/index.ts`, `apps/server/src/http/routes/schedules.ts`, `schedules.test.ts`, `apps/server/src/http/errors.ts`, `apps/web/src/pages/ScheduleAdmin.tsx`, `ScheduleAdmin.test.tsx`, `apps/web/src/copy.ts`
- Modify, callers: `packages/core/src/budget/budget.test.ts`, `apps/server/src/assistant/background.test.ts`, `meter.test.ts`, `apps/web/e2e/assistant.spec.ts` (three PUTs), `deploy/chart/ci/fake-model/ask.mjs`

**Interfaces:**
- Produces:
  - `class StaleSettingsError extends Error {}`, answered as `409 SETTINGS_CHANGED`.
  - `setScheduleSettings(trx: Tx, actor: Actor, next: ScheduleSettings, was: ScheduleSettings, now?: number): Promise<{ before: ScheduleSettings }>`. Under the row lock it already takes, it compares `before` with `was` and throws when any of the four differs. The input and role checks stay before it.
  - The PUT's body gains `was`, a strict object of the same four fields. It is required.

- [ ] **Step 1: Write the failing tests.**
  - `settings.test.ts`, both engines: "a save on settings that have changed is refused and changes nothing": save A over the defaults, then save B with `was` the defaults. B rejects with `StaleSettingsError`, and `scheduleSettings` equals A.
  - `schedules.test.ts`: "a stale settings page is answered 409, writes no audit row and stops no run".
  - `ScheduleAdmin.test.tsx`: "settings that changed meanwhile are shown, with a sentence, and nothing typed is sent again": the PUT answers 409 and the second GET holds `keepDays: 30`. The alert has the sentence, the field shows 30, and there is one PUT. "a refused save whose reload fails does not say that the settings below are in use". "each save sends the settings the page last read": the second save's `was` is what the first stored.
- [ ] **Step 2: Run** `npx vitest run src/schedules/settings.test.ts` in `packages/core`, `src/http/routes/schedules.test.ts` in `apps/server` and `src/pages/ScheduleAdmin.test.tsx` in `apps/web`. Expected: FAIL.
- [ ] **Step 3: Write it.** On `SETTINGS_CHANGED` the page calls `load()`, which gains a boolean result, and sets the sentence only when it is true. After a failed reload the settings below are old, and the reload's own error stays. The browser tests and `ask.mjs` read `GET /api/admin/schedules` and send its `settings` as `was`.
- [ ] **Step 4: Run Step 2 again,** then the `schedules` browser tests on PGlite. Expected: PASS.
- [ ] **Step 5: Commit** `fix(schedules): a settings page left open cannot undo a newer change`.

### Task 2: The folder's key, on and off

**Files:**
- Create: `packages/core/src/db/migrations/0015_automation.ts`, `packages/core/src/keys/folder-key.ts`, `packages/core/src/notes/folder.ts`, `packages/core/src/notes/folder.test.ts`
- Modify: `packages/core/src/db/migrate.ts`, `schema.ts`, `catalog.test.ts`, `packages/core/src/index.ts`, `packages/core/src/audit/audit.ts` (`personal.folder-on`, `personal.folder-off`), `apps/web/src/pages/Audit.tsx` (`LABELS`), `packages/core/src/schedules/runs.test.ts` (the clear and the sweep), `apps/server/src/auth/auth.test.ts` (its own copy of the exact grants, near line 490)

**Interfaces:**
- Consumes: `seal`, `open`, `pepperWrap`, `pepperUnwrap`, `confirmKey`, `lockPersonalSpace`.
- Produces:

```ts
// keys/folder-key.ts. Imports nothing from user-keys.ts, which imports it in Task 3.
export function ownFolderKey(trx: Tx, userId: string, dek: Buffer): Promise<Buffer | undefined>; // undefined without a row
export function serverFolderKey(trx: Tx, pepper: Buffer, userId: string): Promise<Buffer | undefined>; // undefined while off
export function saveFolderKey(trx: Tx, pepper: Buffer, userId: string, dek: Buffer, key: Buffer, on: boolean): Promise<void>; // inserts or replaces both copies

// notes/folder.ts
export function turnFolderOn(trx: Tx, pepper: Buffer, userId: string, dek: Buffer): Promise<boolean>; // whether it was off
export function turnFolderOff(trx: Tx, userId: string): Promise<boolean>; // whether it was on
export function folderStored(trx: Tx, userId: string): Promise<{ key: boolean; empty: boolean }>; // whether the server has a copy, and whether no live note is in it
```

- `turnFolderOn` calls `confirmKey` first, makes a key only when the person has no row, and changes nothing when it is on. Turned on again after an off, it wraps the same key.
- `turnFolderOff` takes the personal lock and no key. Off when it is off changes nothing.

- [ ] **Step 1: Write the failing tests,** on both engines, in `folder.test.ts` unless named.
  - "turning the folder on needs the person's key, and makes one key however often it is pressed": a wrong key rejects with `WrongKeyError`, and `serverFolderKey` returns the same bytes after a second on.
  - "the person's copy opens under their key alone, and the server's under the pepper alone, each for that person alone": a copy moved to another person's row rejects with `DecryptError`.
  - "off deletes the server's copy and keeps the person's, and needs no key".
  - "off and on again gives the same key", so notes sealed before still open.
  - "a person's row is theirs alone": another member, no user, and an administrator see none and change none.
  - "a write by someone who has left is refused", for on and off.
  - `runs.test.ts`: "a clear and a sweep delete the server's copy of a leaver's folder key and leave their own", and "a purge deletes the row". "a purge and a sweep at once do not deadlock" (PostgreSQL only).
  - `catalog.test.ts`: the table, its policies and grants, and the three replaced functions.
- [ ] **Step 2: Run** `npx vitest run src/notes/folder.test.ts src/schedules/runs.test.ts src/db/catalog.test.ts` in `packages/core`, and after a core build `src/auth/auth.test.ts` in `apps/server`. Expected: FAIL.
- [ ] **Step 3: Write the migration and the two files.** Take the bodies of the three functions from `0014_schedules.ts` as they are, and add the lines under "Data".
- [ ] **Step 4: Run Step 2 again,** then the migration once on a database that holds data from `0014`. Expected: PASS, and every run's `read_folder` is false.
- [ ] **Step 5: Commit** `feat(core): a key for the Automation folder, held twice`.

### Task 3: Notes in the folder

**Files:**
- Create: `packages/core/src/keys/reseal.ts`
- Modify: `packages/core/src/notes/repo.ts`, `search.ts`, `packages/core/src/transfer/import.ts`, `apps/server/src/http/routes/transfer.ts`, `apps/web/src/pages/Transfer.tsx` (`REASONS`), `packages/core/src/keys/user-keys.ts` (`rotateUserKey`), `packages/core/src/transfer/export.ts`, `packages/core/src/index.ts`
- Test: `folder.test.ts`, `packages/core/src/notes/vault-refusal.test.ts`, `packages/core/src/keys/user-keys.test.ts`, `packages/core/src/transfer/export.test.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces:

```ts
// keys/reseal.ts
export function resealRevisions(trx: Tx, ownerId: string,
  which: { tier: "standard" | "automation" } | { noteId: string }, from: Buffer, to: Buffer): Promise<void>;

// notes/repo.ts
/** The person's key opens both tiers. `folder` alone opens the folder's notes and writes nothing. */
export type DekSource = Buffer | (() => Buffer | undefined) | { folder: Buffer };
// NoteSummary and NoteView gain `automation?: true`, on a folder note alone.
export class FolderOffError extends Error {}
// createNote's input gains `automation?: true`: FolderOffError while the server has no copy of the key.
// personalHeads and searchPersonal take the keys by tier in place of a Buffer.
// saveByPath and runImport also answer `refused: string[]`, the paths a folder note has.
export function moveNote(trx: Tx, actor: Actor, id: string, to: "automation" | "standard", dek: DekSource | undefined): Promise<NoteView>;
```

- `personalHeads`, `openHeads`, `headNonces`, `searchPersonal` and `exportScope` cover the tiers they have a key for, and never `vault`. Without `headNonces` an import would make a second note at a folder note's path. The route adds `refused` to the import's rejected files with the reason `automation`, and to its count in the audit row. The key for a row is picked by the `tier` that the same statement read. `getNote` and `getRevision` read the tier and the text in one statement, so a move between two statements cannot part them.
- A write with `{ folder }` rejects with `LockedError`.
- `updateNote` takes the lock and then picks the key by the tier its own update returns (call 7).
- `moveNote`: `NotFoundError` for a note that is not the actor's own, is shared, deleted or a vault note. Into the folder it throws `FolderOffError` while the server has no copy of the key, and out it always works. Under the lock it seals every revision again and sets the tier, in the caller's transaction. No new revision, and `updated_at` stays. To where the note already is, it changes nothing.
- `deleteNote` on a folder note first does what `moveNote` does out of the folder, in the same transaction. A deleted note cannot be moved later, so it would stay open to the server.
- `rotateUserKey` seals the standard notes under `newDek`. With a folder key row it also makes a new folder key, seals the folder's notes under it, and saves both copies, the server's only when it has one now (call 5).

- [ ] **Step 1: Write the failing tests,** on both engines.
  - The people of `vault-refusal.test.ts`, and most of `user-keys.test.ts`, have no member row, and the new table's policies need one. These tests insert it for the owner, and delete it again before a purge.
  - "a note moves in and out with every revision, and opens under one key alone": after the move in, read the rows as the owner and open each of three revisions under the folder's key, and see each refuse the person's. The reverse after the move out.
  - "a deleted, shared, vault or other person's note does not move", each `NotFoundError`, with the rows byte for byte the same.
  - "nothing moves in while the folder is off, and a note moves out".
  - "the person's list, search, read, save, delete, history and export cover the folder, and the vault stays out": the cases of `vault-refusal.test.ts`, with a folder note beside the vault note. The list marks it `automation`.
  - "the folder's key opens the folder and nothing else, and writes nothing": with `{ folder }`, a list, a search and a read find the folder note, a standard note's id is `NotFoundError`, and `createNote`, `updateNote`, `deleteNote` and `moveNote` reject.
  - "a path is one note's over both": a create and an edit that would take a folder note's path reject with `PathTakenError`. "an import refuses a folder note's path, saves the rest and changes no folder note". "a deleted folder note opens under the person's key alone".
  - "a save that waited for a move lands under the new key" (PostgreSQL only, as `automation-move.mjs` section 2): the save resolves, and revision 2 opens under the folder's key.
  - `user-keys.test.ts`: "a new personal key makes a new folder key, and both the person and the server open every folder note": also with the folder off, when `server` stays null, and with a deleted folder note. The old folder key opens none.
- [ ] **Step 2: Run** `npx vitest run src/notes src/keys src/transfer` in `packages/core`. Expected: FAIL.
- [ ] **Step 3: Move the paging loop of `rotateUserKey` into `reseal.ts`,** and run `user-keys.test.ts` unchanged but for the new test. Expected: the old ones PASS.
- [ ] **Step 4: Write the rest.**
- [ ] **Step 5: Run Step 2 again,** then the whole core suite. Expected: PASS.
- [ ] **Step 6: Commit** `feat(core): personal notes move in and out of the Automation folder`.

### Task 4: A run reads the folder

**Files:**
- Create: `apps/server/src/http/routes/folder.ts`, with `folderStateOf` alone
- Modify: `apps/server/src/assistant/tools.ts`, `turn.ts`, `background.ts`, `packages/core/src/schedules/runs.ts`, `packages/core/src/db/schema.ts`, `apps/server/src/connector/tools.ts` (`REFUSALS`), `apps/server/src/http/routes/schedules.ts` (the answer's route), `apps/web/src/pages/test-schedules.tsx` (its `Run`)
- Test: `tools.test.ts`, `turn.test.ts`, `background.test.ts`, `runs.test.ts`, `routes/schedules.test.ts`
- Tests that say the opposite today and change: `tools.test.ts`, "the read set is the three shared read tools…", which loops `personal` over both values. `turn.test.ts`, "a read-only turn with personal notes or skills throws…", which keeps its skills half, and the approval compared with `toEqual`, which gains `automation: false`. Row 26 of `server.md` names the first two.

**Interfaces:**
- Consumes: `serverFolderKey`, `folderStored`, `lockPersonalSpace`, `noticeFacts`, `wasTold`, `DekSource`.
- Produces:
  - `type FolderState = "unavailable" | "off" | "agree" | "on"` and `folderStateOf(deps, trx, userId): Promise<{ state: FolderState; key: boolean; empty: boolean }>` (call 1).
  - `toolNames(personal: boolean, readOnly = false)`: with both, the three shared read tools and `list_personal_notes`, `read_personal_note`, `search_personal_notes`.
  - `runTurn` accepts `readOnly` with `personal`, and still throws for `readOnly` with `skills`. With both, the personal tools take the folder's key and not the session's: each call opens one transaction, takes `lockPersonalSpace`, reads `serverFolderKey` afresh, passes `{ folder }` and zero-fills the key. No key: `LockedError`, which the model reads as a refusal. `REFUSALS` gains `PersonalBusyError`, "Your notes are busy. Try again.", for a read that waited too long for the lock. Their descriptions say "Notes the person put in their Automation folder." in place of "The person's own private notes."
  - `ApprovalAsked` gains `automation: boolean`, and `approvalOf` sets it for a folder note.
  - `finishRun`'s `end` with outcome `done` gains `readFolder?: boolean`, false when absent. `RunView` does not show it.
  - `openAnswer(trx, pepper, userId, runId, teamIds, now, unlocked: () => boolean)`. For a run with `read_folder` it calls `unlocked` and throws `LockedError` on false, before it marks anything as opened. For any other run it does not call it, since reading the key keeps the space open longer.
  - `GET /api/schedules/runs/:run` answers `423 PERSONAL_LOCKED` for such an answer. It is now under `requireFreshSession`, with `unlocked` from `withKey`.

**In `answer` of `background.ts`,** in the transaction that reads the prompt: the folder is offered when `folderStateOf` says `on` and not empty. `runTurn` then gets `personal: true` and `onPersonal`, which marks the run as one that read the folder.

- [ ] **Step 1: Write the failing tests.**
  - `tools.test.ts`: "a read-only server with the folder registers six read tools and no other".
  - `turn.test.ts`: "a read-only turn with the folder reads a folder note, and a standard note's id is not found".
  - `background.test.ts`, both engines:
    - "a run reads the folder with its owner signed out": no session exists, the scripted model lists and reads the folder note, and the run ends `done` with `read_folder` true. This is the plan's own test.
    - "a run with an empty folder, one that is off, or personal notes off is offered no personal tool".
    - "a run whose owner has not agreed to the notice of now goes without the folder".
    - "turning the folder off refuses the run's next read, and moving a note out hides it".
    - "a run's read waits for the person's lock" (PostgreSQL only): another transaction holds `lockPersonalSpace`, the tool call has not settled after 200 ms, and it opens the note once the lock is free. Without the lock the call settles at once, so the test fails.
    - "locking the space does not end a run that read the folder".
    - "a planted instruction to write the folder's text to a team note is refused, and the text is in the person's answer alone".
    - Extend "no prompt, name or answer is in the log, an audit row or a mail" with a canary in the folder note's path, title and body.
  - `runs.test.ts`: "an answer that used the folder opens only while unlocked, and a refusal leaves it unread".
  - `routes/schedules.test.ts`: "an answer that used the folder is 423 while locked and opens after an unlock, and another answer opens either way".
- [ ] **Step 2: Run** those five files. Expected: FAIL.
- [ ] **Step 3: Write it.**
- [ ] **Step 4: Run again,** with `pool.test.ts` and `leak.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(assistant): scheduled runs read the Automation folder`.

### Task 5: The routes

**Files:**
- Create: `apps/server/src/http/routes/folder.test.ts`
- Modify: `apps/server/src/http/routes/folder.ts`, `apps/server/src/http/app.ts`, `apps/web/src/pages/test-schedules.tsx` (its `Listing`), `errors.ts` (`FolderOffError`: `409 FOLDER_OFF`), `routes/notes.ts`, `routes/schedules.ts`, their tests, `apps/server/src/auth/deprovision.test.ts`, `membership.test.ts`

**Interfaces:**

| Route | Answers |
|---|---|
| `GET /api/personal/automation` | `{ state, key, empty, notice }`. `key` is whether the server has a copy of the folder's key, in every state. `notice` as `GET /api/assistant` has it. Needs no unlocked space |
| `POST /api/personal/automation` `{ version }` | `204`. Records the notice and turns the folder on, in one transaction, in the states `off` and `agree` alike. `404` in `unavailable`, `409 NOTICE_CHANGED`, `409 PERSONAL_NOT_CONFIGURED`, `423` while locked. Audit `assistant.notice` when this version was not agreed to before, and `personal.folder-on` when it was off |
| `DELETE /api/personal/automation` | `204`, locked or not, in every state. Audit `personal.folder-off` when it was on |
| `POST /api/notes/:id/move` `{ to: "automation" \| "standard" }` | The note. Into the folder `404` in `unavailable` and `409 FOLDER_OFF` in `off` and `agree`. `404` for a locked space, as `GET /api/notes/:id` answers. No audit row |
| `POST /api/notes` | gains `automation: true`, for the personal scope alone, else `400`. The same refusals as a move in |
| `GET /api/schedules` | gains `folder: { state, key, empty }` |

- The first three are under `/api/personal/*`, whose gate asks for HTTPS and a session read from the database. Mount them after `personalRoutes`.

- [ ] **Step 1: Write the failing tests,** on both engines.
  - "the folder is not there with scheduled runs off, and with personal notes off", each on `POST` and on a move in, and "a note that is in the folder then still opens, saves, exports, moves out and is deleted".
  - "turning it on asks for the notice of now and an unlocked space", "a changed notice closes it until the person agrees again, and agreeing keeps the key", and "turning it off works while locked". "someone with no personal space reads off and empty, and cannot turn it on".
  - "a session alone cannot read the folder": with the space locked, the list is 423, the note is 404, and the answer of a run that read it is 423. Then unlock, and all three open.
  - "another person's folder, note and answer are 404", for a member and an administrator, and "a connector token opens no folder note".
  - "on and off are one audit row each, a second press is none, a move is none, agreeing leaves the row the chat leaves, and no row holds a title, a path or a note's id".
  - "removing a member deletes the server's copy of their folder key": in `membership.test.ts` by an administrator, in `deprovision.test.ts` by the directory.
- [ ] **Step 2: Run** `npx vitest run src/http/routes/folder.test.ts src/http/routes/notes.test.ts src/http/routes/schedules.test.ts src/auth/deprovision.test.ts src/auth/membership.test.ts` in `apps/server`. Expected: FAIL.
- [ ] **Step 3: Write the routes.**
- [ ] **Step 4: Run again,** then the whole server suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): routes for the Automation folder`.

### Task 6: The pages

**Files:**
- Create: `apps/web/src/pages/AutomationFolder.tsx`, `AutomationFolder.test.tsx`
- Modify: `apps/web/src/main.tsx` (`/personal/automation`, `/personal/automation/new`), `PersonalNotes.tsx` (the link), `NoteList.tsx`, `NoteView.tsx`, `NoteEdit.tsx`, `apps/web/src/notes.ts` (`automation?: true` on `Note` and on the personal `Scope`), `Schedules.tsx`, `ScheduleAnswer.tsx`, `apps/web/src/assistant/Approval.tsx`, `apps/web/src/assistant/api.ts`, `apps/web/src/copy.ts`, `apps/web/src/styles.css`, `apps/web/e2e/assistant.spec.ts`

**Interfaces:**
- Consumes: Task 5's routes, `Notice`, `PersonalUnlock`, `focusOnMount`, `lockedOut`.
- The folder's page sits inside `PersonalNotes`, so setup and unlock come first. The Scheduled page needs neither, so "Turn off the Automation folder" is there too, in `on` and `agree`.
- `PersonalNotes` reads `GET /api/personal/automation` once it is unlocked and hands the state to its pages, so the folder's page, a note and the editor say the same.
- In `off` and `agree` the folder's page shows `Notice`, and agreeing sends the one POST. `Notice` gains an optional `agree` label for `off`. In `agree` its sentence stands above.
- The personal list shows the other notes, and the folder's page shows the folder's. The link, and the page, are there unless the folder is `unavailable` and empty. Then the page is the not-found page. In `unavailable` with notes, "Turn off" stays until the server's copy of the key is gone.
- "Move to the Automation folder" shows in `on` alone. "Move out" always shows on a folder note. `FOLDER_OFF`, which a second tab can still bring, has its sentence.
- A folder note, its editor and the folder's page carry the sentence in a `notice` box with a border and an icon, so the mark is not by colour alone.
- Moving asks in the page, as fewer kept days do on All schedules: the heading takes the focus, and Cancel gives it back.
- `/personal/automation/new` opens the editor with the scope `{ scope: "personal", automation: true }`, which `post` sends as it is. A text kept after a failed save keeps its scope, so it goes back into the folder. As `NoteNew` does, the page looks for a kept text first, and only then shows the folder's page when the state is not `on`. With `?draft=card` the editor starts with the draft card.
- On a 423 the answer page reads `GET /api/personal/status` and returns the sentence and then `PersonalUnlock` in place of its own `<main>`, since `PersonalUnlock` has a `<main>` and a heading that takes the focus. Its `reload` reads the status and the answer again.

- [ ] **Step 1: Write the failing unit tests.**
  - "the folder is turned on after the notice, and off without a passphrase".
  - "each state of the folder has its page, and a note in it says whether runs read it": all four, with and without notes.
  - "a changed notice shows on the folder's page and on Scheduled, and agreeing opens the folder again".
  - "the folder is turned off from Scheduled".
  - "moving asks first, names who can read the note, and Cancel sends nothing", both ways.
  - "a folder note is marked in its page and its editor, and is on the folder's page and not in the personal list".
  - "the offer shows with one schedule and an empty folder, also with no personal space, and not with two, with a note, or in `unavailable`".
  - "the draft card can be changed and is saved in the folder", and "a card whose save failed after the person left is saved in the folder when they return".
  - "an answer behind the unlock shows its sentence and no text". Opening it with the passphrase is a browser test, since no unit test mounts `PersonalUnlock`.
  - "an approval for a folder note says who may read it".
  - `Schedules.test.tsx`'s "each state, outcome and reason has its sentence" stays complete.
- [ ] **Step 2: Run** `npx vitest run src/pages src/assistant` in `apps/web`. Expected: FAIL.
- [ ] **Step 3: Write the sentences and the pages.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Write the browser tests,** tagged `@assistant`: "a person makes a schedule, writes the card, signs out, and reads an answer that used it after they unlock": the run is started by the clock, as in "a schedule started by the clock is answered while its owner is signed out". "a note moves in and out, and is marked while it is in". "the folder's pages have no accessibility violations". Run the `assistant` project on both engines. Expected: PASS.
- [ ] **Step 6: Look at each page** at 1366 and 390 pixels wide, in a running app. Nothing overflows, and moving a note works by keyboard.
- [ ] **Step 7: Commit** `feat(web): the Automation folder`.

### Task 7: The guides and the record

**Files:**
- Modify: `deploy/ASSISTANT.md` (section 10: what a run reads, and the table of who can read what), `deploy/README.md` (the backup rows for `personal_key_pepper`, "Personal notes and the notice"), `deploy/KUBERNETES.md` (the two pepper steps), `deploy/RECOVERY.md` (line 395, which says the folder is not built), the design (the phase table, "Scheduled and background runs", "Open and unverified": the stale settings line goes), `docs/superpowers/plans/phase-6-cadence.skeleton.md`, `decisions/log.md`
- The lead changes `.claude/rules/server.md`: row 23 names the two tiers a reader may open, row 26 the six read tools, and new rows cover the key's two copies, the lock around a run's read, the unlock before an answer, the leaver's key, the lock order of the purge, the import's refusal and the stale settings.

- [ ] **Step 1: Write the guides.** What the folder needs: scheduled runs on and `ASSISTANT_PERSONAL_NOTES`. Who can read it: the person, and whoever holds the database and `personal_key_pepper`, now or from a backup. A backup made while the folder was on opens what is in the folder later too, until the note is moved out or the person replaces their key.
- [ ] **Step 2: Check each statement** against the code or a test, and name which, as the guides do. Run `node deploy/chart/check.mjs`. Expected: `chart ok`.
- [ ] **Step 3: Push and run** `gh workflow run kubernetes.yml --ref <branch>`, because Task 1 changed `ask.mjs`. Expected: PASS on both versions.
- [ ] **Step 4: Update the design and the skeleton,** and move this plan to `completed/` when it is merged.
- [ ] **Step 5: Commit** `docs: the Automation folder, for whoever deploys it`.

## Done when

- A schedule runs with its owner signed out and uses a note they put in the folder (Tasks 4 and 6).
- It reads organization and team notes, the folder, and nothing else, and writes nothing (Tasks 3 and 4).
- A session without the passphrase reads neither the folder's text nor an answer that used it (Tasks 4 and 5).
- Moving a note asks first and names who can then read it (Task 6).
- A recovered or replaced personal key still opens the folder, for the person and for their runs (Task 3).
- Turning the folder off, and leaving the organization, each delete the server's copy of the key (Tasks 2 and 5).
- A vault note is still opened by no server code (Task 3).
- A settings page left open cannot undo a newer change (Task 1).

## Not covered

- **Whoever holds the database and the server's secret reads the folder,** now or from a backup made while it was on. The page and the guide say so.
- **What a run shows besides its text.** A session without the passphrase sees each run's outcome, reason and time, and administrators see its cost, steps and tool calls. A prompt can steer those by what it reads. It is slow, and each run has an audit row.
- **The unlock before an answer is a check in the server,** not encryption. The answer is sealed under the schedule key, as every answer is.
- **An answer from before the folder was turned off** still quotes what the run read, until the kept days are over.
- **A planted instruction can spoil an answer** that used the folder. It cannot write, reach a host or leave the person's own list.
- **The folder on a cluster.** The kind job runs a schedule without it. The folder is read in the server and not in the sandbox, so the server's tests cover it.
- **What a real model does with the card,** and what a run then costs.
