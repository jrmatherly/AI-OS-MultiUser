# Phase 6, plan 1: Schedules and the inbox (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Built and merged on 2026-12-26, in pull request 74. What the build decided beyond this text is in `decisions/log.md`, "Phase 6, plan 1: what the build decided" and the entry after it. The steps' boxes were not ticked. Approved by the owner on 2026-12-26.

**Goal:** A person schedules a prompt, and its answer, drawn from organization and team notes, waits for them in a private list in the app, written while they are signed out.

**Architecture:** A schedules table holds each prompt, sealed. A tick in the server claims what is due in one SQL statement and hands each run to a small runner. The runner has its own sandboxes, beside the pool that serves live chats, gives the run tools that only read, and seals the answer. The meter counts and limits what background runs spend.

**Tech Stack:** As the phase 5 plans. One migration, `0014_schedules`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Goals", "Anti-goals", "Owner decisions" (settled), "Assistant" and "Scheduled and background runs" before any task.

**Research:** `docs/superpowers/research/phase-6/cadence.md`. Its findings 2 to 10 are the reasons for most calls below. `scripts/claim-one-each.mjs` there holds the claim's SQL as this plan uses it, run on both engines, `scripts/lock-order.mjs` shows the two deadlocks the lock order below avoids, and `scripts/lib.mjs` has the row policies and the start-up function.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Decided by the owner on 2026-12-26

The five choices and the defaults of the research record, "For the owner", all as recommended. What binds this plan:

1. Three plans: this one, then the Automation folder, then finish on unlock. The desktop scheduler, the tray and the login item follow plan 5.6b.
2. Time only: daily, on chosen weekdays, or weekly.
3. Prompts and answers are stored, sealed under a key for each person that the server's secret wraps. The run's steps are never stored.
4. No run starts until an administrator has set a monthly limit for background runs. Each run has a limit of its own, $1 until measured.
5. The defaults: off by a deploy-time switch, every member may schedule, five active schedules, read-only, no skills, one catch-up, pauses, 30 days.

## What this plan leaves out, on purpose

- **Personal notes, the Automation folder and the draft context card.** Plan 2.
- **The part that waits for an unlock.** Plan 3.
- **Events, cron expressions and anything more often than daily.** Choice 2.
- **Skills in a background run.** The one skill that would be offered is an interview.
- **Team and organization schedules, and sharing one.**
- **The desktop app's standalone mode.** It has no assistant.
- **A schedule made by the assistant or through the connector.** Neither gets a tool for it.
- **A spread offset.** The cap on runs and the 30-second tick spread them already.

## Global Constraints

- The database is reached only through `withUser` or `withSystem`. Every suite that touches it runs on both engines through `forEachEngine` or `forEachServerEngine`.
- No prompt, schedule name or answer is in the server log, an audit row, a mail, or anything an administrator is sent. A schedule id, a run id, an outcome, a reason and micro-dollars may be.
- A background run is offered `list_notes`, `read_note` and `search_notes`, and nothing else.
- Money is whole micro-dollars. A limit is 0 to 1,000,000,000,000.
- No new dependency. Next due times come from PostgreSQL's `at time zone`.
- New sentences are the ones in "Sentences for the owner", in `apps/web/src/copy.ts`. Short sentences, no em dashes.
- A test file that starts `claude` sets `testTimeout` to 120,000 ms. Whole suites run one at a time, one package at a time, under `lockf -k .claude/worktrees/suite.lock`. After a change to core run `pnpm --filter @aios/core build`.
- Every task ends with `pnpm typecheck` and `pnpm lint` passing, and each new behaviour's test is seen to fail once with the behaviour removed.
- `.claude/rules/server.md` is edited by the lead session after it reviews the task, not by the task's agent.

## Calls made in this plan

1. **One variable is the switch and the cap.** `ASSISTANT_BACKGROUND_RUNS`, 0 to 16, default 0. 0 is off. It is how many background sandboxes may run at once, on top of `ASSISTANT_MAX_SANDBOXES`.
2. **A person has one background run at a time.** Their next waits and stays due. So five schedules at 07:00 do not take every slot, and a run cannot meet itself: a day lies between two and a run is at most an hour. The record's "still going" skip therefore cannot happen and is not built.
3. **The run row's id is the meter's run id.** So a run's cost is a sum over `assistant_usage`, and no column links them.
4. **The final answer is the text after the last tool call.** What comes before is the run's steps.
5. **A missing sandbox does not count toward the pause.** Three failures pause a schedule, and a gateway that is down for three days would otherwise pause everyone's. It is shown as failed.
6. **A run cut off by a restart, a removal from a team or the administrator's switch is `interrupted`.** It does not count either, and is not tried again.
7. **Settings live in the database,** as limits and prices do, so an administrator changes them without a deployment.
8. **Mail is a box on each schedule, on by default.** Five daily mails with no way to stop them would be worse than none.
9. **An edit to a schedule keeps its answers.** A deletion deletes them.
10. **A person who leaves loses schedules, answers and key.** Someone who comes back starts again.
11. **A run that passes its own limit is a failure.** It counts toward the pause, or a prompt that always costs too much would spend that much each day for good.
12. **Setting the first limit, or lifting the stop, starts nothing that was missed.** Each schedule waits for its next time. Otherwise a limit set at 15:00 would start everyone's 07:00 run.
13. **An administrator stops all schedules or none.** Pausing one person's, and a setting for the five active schedules, were in a draft and are left out: nobody asked for them.
14. **A run is stopped only when the person's access changed.** The server drops a person's keys at a password change and a key rotation too. A run that reads shared notes goes on through those, by the owner's decision of 2026-12-04 on locking.

## Data

Migration `packages/core/src/db/migrations/0014_schedules.ts`, run as `aios_owner`. Every table forces row-level security.

| Table | Columns |
|---|---|
| `app.schedule_keys` | `user_id` text primary key, `wrapped` bytea of 60 bytes, `created_at` |
| `app.schedules` | `id` uuid, `user_id`, `sealed` and `nonce` bytea (the JSON `{ name, prompt }`), `at_time` time, `days` int[] (1 Monday to 7 Sunday, not empty, no repeats), `zone` text, `mail` boolean default true, `next_due_at` timestamptz null, `paused` text null, one of `person`, `failures`, `unread`, `zone`, `failures` int default 0, `last_opened_at` timestamptz default now(), `created_at` |
| `app.schedule_runs` | `id` uuid, `schedule_id` and `user_id`, together a reference to `app.schedules` on delete cascade, so a run is its schedule's person's, `kind` one of `due`, `now`, `due_at`, `claimed_at`, `boot` uuid, `started_at`, `ended_at`, `outcome` null or one of `done`, `failed`, `skipped`, `interrupted`, `reason` text null, `team_ids` text[] null, `sealed` and `nonce` bytea null, `opened_at`. Unique on `(schedule_id, kind, due_at)`, so a run by hand never holds up a due one, and on `(user_id)` where `ended_at is null`, so a person has one run going whatever the code does |
| `app.schedule_settings` | one row, `id` boolean primary key default true check (id), `stopped` boolean default false, `month_micros` bigint null, `run_micros` bigint default 1000000, `keep_days` int default 30 (1 to 30), `set_by` text null, `set_at`. The migration inserts it |
| `app.assistant_usage` | gains `background` boolean not null default false |

`next_due_at` is null exactly when `paused` is not null.

**Policies.** `schedule_keys`, `schedules` and `schedule_runs`: a person's own rows, and every write also needs `app.is_member()`. For an update that test is in `with check` and not in `using`: in `using` it changes no row and raises nothing, so a finish for a person who has left would look like a success (run, `lock-order.mjs`). A delete has only `using`. `schedule_settings`: any signed-in person reads, an owner or administrator updates with `set_by` their own id. **Grants to `aios_app`:** keys `SELECT, INSERT`; schedules `SELECT, INSERT, UPDATE, DELETE`; runs `SELECT, INSERT, UPDATE`; settings `SELECT, UPDATE`.

**Lock order.** Whatever touches a schedule and its run locks the schedule's row first. The other way deadlocks on PostgreSQL: a run started by hand against the claim, through the foreign key and the unique index, and a finish against a delete (run, 11 deadlocks in 12 rounds, and none with the schedule first).

**Functions.** Each has `revoke execute … from public` and a grant to `aios_app`, as `0009_escrow.ts:533` does. All `SECURITY DEFINER` with an empty search path but the first, and none returns a prompt, a name or an answer. The claim, the interrupt, the sweep and the clear raise `AIO03` when a user is set, as `0009_escrow.ts:165` does.

| Function | What it does |
|---|---|
| `app.schedule_near(at time, days int[], zone text, now timestamptz)` returns `(prev, next)` | The last due time not after `now` and the first after it. Both null for an unknown zone. Invoker's rights |
| `app.schedules_claim(now, boot uuid, slots int)` returns `(run_id, schedule_id, user_id)` | One statement, in this order: lock the due rows with `for update skip locked`, pick one for each person, insert the runs with `on conflict do nothing`, and move `next_due_at` only of those inserted, so a person who started a run by hand meanwhile keeps the schedule due. Oldest first, at most `slots` runs. Nothing while `stopped` or while `month_micros` is null. None for a person with a run that has not ended. A run has `due_at` = `prev`, and `next_due_at` becomes `next`. Where `next - now` is under half of `next - prev`, the row is written ended, `skipped`, `late`, and is not returned. A schedule whose zone is not known gets no run: the same statement pauses it with `zone` |
| `app.schedules_interrupt(now, boot)` returns int | Ends every run with no end and another `boot`: `interrupted`, `restart` |
| `app.schedules_sweep(now)` returns int | Empties the answers of runs that ended more than `keep_days` ago, and deletes run rows after 62 days, so a month's cost stays whole. Deletes the keys, schedules and runs of anyone with no member row. Ends as `interrupted`, `restart` a run claimed over two hours ago with no end: a run is at most an hour. Pauses with `unread` a schedule with an unopened `done` run that ended after `last_opened_at` and over 30 days ago. Returns how many it paused |
| `app.schedules_clear(target text)` returns int | Deletes one person's keys, schedules and runs. Refuses while they are a member |
| `app.schedules_overview(month_start, month_end)` | For an owner or administrator only, else error `AIO03`: `id, user_id, at_time, days, zone, paused, next_due_at, last_outcome, last_reason, last_ended_at, spent` for each schedule |
| `app.schedules_skip_missed(now)` | For an owner or administrator only: moves every past `next_due_at` to its next time (call 12) |
| `app.purge_personal` | Replaced: as in `0011`, and it also deletes from the three personal tables |

**Sealing.** The key is 32 random bytes, wrapped with `pepperWrap(pepper, "schedule-key:v1:" + userId, key)`. A schedule is sealed with `seal(key, bytes, "schedule:v1:<userId>:<scheduleId>")` and an answer with `"schedule-answer:v1:<userId>:<runId>"` as associated data, so a row's text moved to another row does not open.

## Files

| File | Responsibility |
|---|---|
| `packages/core/src/schedules/zones.ts` | The 18 old zone names and their new ones, and `zoneOf` |
| `packages/core/src/schedules/key.ts` | The person's schedule key |
| `packages/core/src/schedules/schedules.ts` | Schedules: make, list, change, delete, pause, resume, run now |
| `packages/core/src/schedules/runs.ts` | Claim, start, finish, read and open an answer, sweep, clear |
| `packages/core/src/schedules/settings.ts` | The settings and the administrators' overview |
| `apps/server/src/assistant/network-record.ts` | The sandbox's network log reader, moved out of `pool.ts` |
| `apps/server/src/assistant/background.ts` | The runner and the tick |
| `apps/server/src/http/routes/schedules.ts` | The person's and the administrators' routes |
| `apps/web/src/pages/Schedules.tsx`, `ScheduleEdit.tsx`, `ScheduleAnswer.tsx`, `ScheduleAdmin.tsx` | The pages |

## Review Focus

Inputs the spec implies and a person will meet. Each has its test in the task named.

1. **A person asks the assistant something while their scheduled run is going.** Both finish, and neither ends the other's sandbox (Tasks 1 and 4).
2. **A server that was down over the due time.** One run on return, or a skip with its reason when the next is near (Tasks 2 and 5).
3. **A person removed, or taken off a team, while their run is going or after it.** No answer is written, or it is hidden (Tasks 3, 4 and 5).
4. **A browser that sends an old zone name, `Asia/Calcutta`.** It is stored as `Asia/Kolkata` and runs at the right time on both engines (Task 2).
5. **A prompt that asks a question back, or asks for a change to a note.** The answer says what it could not do. Nothing is written and nothing waits (Task 4).

## Sentences for the owner

`{…}` is filled in by the page. Times are in the schedule's own zone.

| Where | Sentence |
|---|---|
| Navigation, heading | Scheduled · Scheduled ({n} new) |
| Under the heading | The assistant can answer a prompt on a schedule while you are away. It reads organization notes and your teams' notes, and changes nothing. |
| Nothing yet | You have no schedules. |
| Before a limit is set | Schedules do not run yet. An administrator has to set a spending limit for them first. |
| The same, for administrators | No schedule runs until you set a limit for each person. |
| Stopped by an administrator | An administrator has stopped all schedules. |
| Buttons | New schedule · Run now · Pause · Resume · Edit · Delete |
| Form | Name · What should the assistant do? · Time · Days · Every day · Weekdays · Time zone · Email me about this schedule · Save · Cancel |
| Under the prompt | Nobody is there to answer a question, so say everything it needs. Your prompt and the answers are stored encrypted. Whoever runs the server can still read them. Administrators see when your schedules run and what they cost, not what they say. |
| A field that does not fit | Give it a name of up to 100 characters. · Say what the assistant should do. · This prompt is too long. · Choose a time. · Choose at least one day. · Choose a time zone from the list. |
| At the limit of schedules | You can have five active schedules. Pause or delete one first. |
| A schedule | {time}, every day · {time} on {days} · {zone} · Next: {when} |
| Paused | You paused this. · Paused after three failures in a row. · Paused because no answer was opened for 30 days. · Paused because the time zone is not known. |
| Paused, on the administrators' page | This person paused it. |
| Deleting | Delete this schedule and its answers? This cannot be undone. |
| A run | New · Done · Running · Failed · Skipped · Stopped |
| Why | The assistant could not start. · The model did not answer. · It took too long. · It needed more than the 20 steps a run may take. · It gave no answer. · The answer was too long to keep. · It was too late to run, and the next run was near. · You have reached your spending limit for this month. · You have reached this month's limit for scheduled runs. · This run cost more than one run is allowed. · The server restarted. · Your access changed. · An administrator stopped it. |
| An answer from a team you left | You have left a team you were in when this was written, so it is hidden. |
| Under the answers | Answers are deleted after {n} days. |
| Run now, while one runs | One of your schedules is running. Try again when it has finished. |
| Run now, while nothing may run | Schedules cannot run right now. |
| Run now, no room | Too many scheduled runs are going right now. Try again in a few minutes. |
| Administrators' heading and link | All schedules |
| Under it | Who has a schedule, when it runs and what it cost this month. Prompts and answers are not shown here. |
| Settings | Stop all schedules · Limit for each person's scheduled runs, in dollars a month · Limit for one run, in dollars · Keep answers for this many days |
| Its columns | Person · When · State · Last run · This month |
| Settings, after a save | Settings saved. |
| Fewer kept days, before the save | Saving deletes answers older than {n} days. This cannot be undone. |
| Settings that do not fit | A limit is a number of dollars from 0 to 1,000,000. · Choose from 1 to 30 days. |
| Mail, finished | Subject: A scheduled run has finished. Text: One of your scheduled runs on AIOS has finished. Read it at {url}. |
| Mail, failed | Subject: A scheduled run failed. Text: One of your scheduled runs on AIOS failed. See why at {url}. |
| Mail, paused | Subject: A schedule was paused. Text: One of your schedules on AIOS was paused. See why at {url}. |
| Audit labels | Schedule created · Schedule changed · Schedule deleted · Scheduled run ended · Schedule settings changed |

The line the server puts before the person's prompt is read by the model and by no person: "It is {weekday}, {date}, {time} in {zone}. This is a scheduled run. Nobody can answer a question. You can read notes and cannot change them. Give the finished answer in your last message."

---

### Task 1: A second sandbox beside a person's chat

The riskiest claim comes first: a background sandbox and the same person's live one do not disturb each other.

**Files:**
- Create: `apps/server/src/assistant/network-record.ts`, `apps/server/src/assistant/network-record.test.ts`
- Modify: `apps/server/src/assistant/pool.ts` (`begin`, `drop`, `writeNet`), `apps/server/src/assistant/turn.ts`, `apps/server/src/assistant/tools.ts`, `apps/server/src/assistant/openshell.sandbox.ts`, `turn.test.ts`, `tools.test.ts`

**Interfaces:**
- Produces:
  - `recordNetwork(deps: Pick<ServerDeps, "audit" | "log">, userId: string, sandbox: Promise<Sandbox>): { write(): Promise<void>; end(drainMs: number): Promise<void> }`. `write` puts what the log showed since the last row in an `assistant.network` row. `end` waits up to `drainMs` for the log, stops reading and writes the last row. Neither rejects. The pool uses it and behaves as before.
  - `toolNames(personal: boolean, readOnly = false): string[]`, and `noteServer`'s options gain `readOnly?: boolean`. With it only the three shared read tools are named and registered, for an actor without `WRITE_SCOPE`. No caller of today changes.
  - `runTurn`'s input gains `readOnly?: boolean`. With it `personal` and `skills` must be absent, else it throws.

- [ ] **Step 1: Write the failing tests.**
  - `tools.test.ts`: "the read set is the three shared read tools, and its server registers no other".
  - `turn.test.ts`: "a read-only turn is offered the three read tools and nothing that writes": `offered(model)` equals `toolNames(false, true)` with `DeferredToolPlaceholder`. "a read-only turn that calls create_note anyway is refused, writes nothing and asks nobody": the scripted model calls it, no `approval` event is pushed, the turn ends `done`, and the team's list has no new note.
  - `network-record.test.ts`: "what the log showed is in one row for each write, and a log that fails is said to be lost".
  - `openshell.sandbox.ts`: "a second sandbox for the same person stands beside the first, and each stops alone": start `alice` and `schedule:<uuid>` on the one runtime, run a command in both, stop the second, and run a command in the first again.
- [ ] **Step 2: Run** `npx vitest run src/assistant/tools.test.ts src/assistant/turn.test.ts src/assistant/network-record.test.ts` in `apps/server`. Expected: FAIL.
- [ ] **Step 3: Move the network reader out of `pool.ts`,** then run `pool.test.ts` and `network.test.ts` unchanged. Expected: PASS.
- [ ] **Step 4: Add the tool set** and the `readOnly` input.
- [ ] **Step 5: Run Step 2's files again.** Expected: PASS. Push, and run `gh workflow run kubernetes.yml --ref <branch>`. Its job `assistant` runs `openshell.sandbox.ts` against a real gateway. Expected: PASS. **If the second sandbox fails there, stop and go back to the owner: the plan rests on it.**
- [ ] **Step 6: Commit** `feat(assistant): a turn that only reads, beside a person's own`.

### Task 2: The store: schedules and due times

**Files:**
- Create: the migration, `packages/core/src/schedules/zones.ts`, `key.ts`, `schedules.ts`, `settings.ts`, and `schedules.test.ts`, `settings.test.ts` beside them
- Modify: `packages/core/src/db/migrate.ts`, `packages/core/src/db/schema.ts`, `packages/core/src/db/catalog.test.ts`, `packages/core/src/index.ts`, `packages/core/src/audit/audit.ts` (five types: `schedule.created`, `schedule.changed`, which a pause and a resume also write, `schedule.deleted`, `schedule.run`, `schedule.settings`)

**Interfaces:**
- Consumes: `pepperWrap`, `pepperUnwrap`, `seal`, `open`, `decideBudget`.
- Produces:

```ts
export type Timing = { at: string /* "07:00" */; days: number[]; zone: string };
export type ScheduleInput = Timing & { name: string; prompt: string; mail: boolean };
export type PausedBy = "person" | "failures" | "unread" | "zone";
export type ScheduleView = ScheduleInput & {
  id: string; paused: PausedBy | null; nextDueAt: Date | null; createdAt: Date;
};
export class ScheduleInputError extends Error { readonly field: "name" | "prompt" | "at" | "days" | "zone" | "settings" }
export const MAX_ACTIVE = 5;
export class TooManySchedulesError extends Error {}

export function zoneOf(trx: Tx, zone: string): Promise<string>; // the modern name, or ScheduleInputError("zone")
export function createSchedule(trx: Tx, pepper: Buffer, userId: string, input: ScheduleInput, now: number): Promise<ScheduleView>;
export function listSchedules(trx: Tx, pepper: Buffer, userId: string): Promise<ScheduleView[]>;
export function getSchedule(trx: Tx, pepper: Buffer, userId: string, id: string): Promise<ScheduleView>; // NotFoundError
export function changeSchedule(trx: Tx, pepper: Buffer, userId: string, id: string, input: ScheduleInput, now: number): Promise<ScheduleView>;
export function deleteSchedule(trx: Tx, userId: string, id: string): Promise<void>;
export function pauseSchedule(trx: Tx, userId: string, id: string): Promise<void>; // `person`; the other causes are set where they happen
export function resumeSchedule(trx: Tx, userId: string, id: string, now: number): Promise<void>; // failures to 0, last_opened_at to now

export type ScheduleSettings = { stopped: boolean; monthLimit: number | null; runLimit: number; keepDays: number };
export function scheduleSettings(trx: Tx): Promise<ScheduleSettings>;
export function setScheduleSettings(trx: Tx, actor: Actor, next: ScheduleSettings): Promise<{ before: ScheduleSettings }>;
export function schedulesOverview(trx: Tx, now: number): Promise<OverviewRow[]>; // the function's columns, in camelCase
```

- A name is 1 to 100 characters after trimming, with no control character. A prompt is 1 to 32,768 bytes. `at` is `HH:MM`. Making or resuming takes an advisory lock for the person before it counts active schedules.
- `changeSchedule` sets a new next time only when the time, the days or the zone changed, so a rename loses no run that is due, and only when the schedule is not paused, except that a changed zone lifts a `zone` pause. That counts against the five. `resumeSchedule` refuses with `ScheduleInputError("zone")` whenever no next time can be worked out.
- `setScheduleSettings` moves every past `next_due_at` to its next time when `monthLimit` leaves null or `stopped` turns false (call 12). It calls `app.schedules_skip_missed`.
- The associated data of `seal` is a `Buffer`, as `pepperWrap` makes one.
- The 18 old names, each mapped to its modern one: `Africa/Asmera`, `America/Buenos_Aires`, `America/Catamarca`, `America/Cordoba`, `America/Godthab`, `America/Indianapolis`, `America/Jujuy`, `America/Louisville`, `America/Mendoza`, `Asia/Calcutta`, `Asia/Katmandu`, `Asia/Rangoon`, `Asia/Saigon`, `Atlantic/Faeroe`, `Europe/Kiev`, `Pacific/Enderbury`, `Pacific/Ponape`, `Pacific/Truk`. After the map, a name not in `pg_timezone_names` is refused.

- [ ] **Step 1: Write the failing tests,** on both engines.
  - "the text of a schedule is in no column and no dump": plant a canary in the name and the prompt, and search every row of the three tables read as the owner.
  - "a person's rows are theirs alone", for the three tables, as another member, with no user, and as an administrator.
  - "one row's sealed text does not open in another row".
  - "07:00 on weekdays in New York stays 07:00 across both 2027 clock changes", with the instants of the research record. "a time that does not exist runs once that day, and one that comes twice runs once".
  - "an old zone name is stored as its modern one, and an unknown name and Foo5 are refused".
  - "the sixth active schedule is refused, also when two are made at once, and a paused one does not count". The two at once can fail only on PostgreSQL.
  - "pausing clears the next time, and resuming sets the next one after now, not one that was missed".
  - "a member and an editor cannot change the settings or read the overview, and the overview holds no sealed column".
  - "the settings refuse a limit that is not whole micro-dollars, and more than 30 days".
  - Extend `catalog.test.ts` with the functions and grants above.
- [ ] **Step 2: Run** `npx vitest run src/schedules src/db/catalog.test.ts` in `packages/core`. Expected: FAIL.
- [ ] **Step 3: Write the migration,** starting from `scripts/lib.mjs` in the research folder.
- [ ] **Step 4: Write the four files** and export them.
- [ ] **Step 5: Run Step 2 again,** then the migration once on a database that holds data from `0013`. Expected: PASS, and every usage row reads `background` false.
- [ ] **Step 6: Commit** `feat(core): schedules, sealed under a key of the person's own`.

### Task 3: The store: runs and answers

**Files:**
- Create: `packages/core/src/schedules/runs.ts`, `runs.test.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/src/keys/user-keys.test.ts` (the purge), and `0014_schedules.ts` where a test here finds it wrong: it is in no release yet

**Interfaces:**
- Produces:

```ts
export type Outcome = "done" | "failed" | "skipped" | "interrupted";
export type Reason = "SANDBOX" | "MODEL" | "TIMEOUT" | "EMPTY" | "TOO_LONG" | "run" // failed
  | "late" | "month" | "background"                                       // skipped
  | "restart" | "access" | "stopped";                                     // interrupted
export class ScheduleBusyError extends Error {}
export type Claimed = { runId: string; scheduleId: string; userId: string };
export type RunView = {
  id: string; scheduleId: string; kind: "due" | "now"; dueAt: Date; endedAt: Date | null;
  outcome: Outcome | null; reason: Reason | null; opened: boolean; hidden: boolean;
};

export function claimDue(trx: Tx, now: number, boot: string, slots: number): Promise<Claimed[]>;
export function claimNow(trx: Tx, userId: string, scheduleId: string, now: number, boot: string): Promise<Claimed>; // locks the schedule, NotFoundError without one; due_at is now; ScheduleBusyError when the insert conflicts
export function startRun(trx: Tx, userId: string, runId: string, teamIds: string[], now: number): Promise<void>;
export function finishRun(trx: Tx, pepper: Buffer, userId: string, runId: string,
  end: { outcome: "done"; answer: string } | { outcome: Exclude<Outcome, "done">; reason: Reason },
  now: number): Promise<{ paused: boolean; mail: boolean } | null>;
export function listRuns(trx: Tx, userId: string, teamIds: string[]): Promise<RunView[]>; // newest first
export function openAnswer(trx: Tx, pepper: Buffer, userId: string, runId: string, teamIds: string[], now: number): Promise<string>; // NotFoundError when hidden or absent; marks it opened
export function unreadAnswers(trx: Tx, userId: string, teamIds: string[]): Promise<number>;
export function interruptRuns(trx: Tx, now: number, boot: string): Promise<number>;
export function sweepSchedules(trx: Tx, now: number): Promise<number>;
export function clearSchedules(trx: Tx, userId: string): Promise<number>;
```

- `finishRun` changes nothing and resolves null for a run that has ended already, and for one whose schedule was deleted meanwhile. A pause set while the run went on stays.
- `openAnswer` also sets the schedule's `last_opened_at`. `listRuns` leaves out runs older than the kept days, and `unreadAnswers` those and the hidden ones.
- In `finishRun`, `done` sets `failures` to 0. `failed` with any reason but `SANDBOX` adds one, and the third pauses the schedule with `failures`.
- An answer is hidden when `team_ids` holds a team that is not in `teamIds`.

- [ ] **Step 1: Write the failing tests,** on both engines.
  - "twenty claimers of 200 due schedules take each once", with 200 people. It can fail only on PostgreSQL, where a read followed by an update claims some twice.
  - "a person with five due schedules gets one run, and the next when it has ended".
  - "a run started by hand while the claim runs leaves one run and loses no schedule", and "a finish while the schedule is deleted ends without an error". Both can fail only on PostgreSQL.
  - "a schedule whose answers are opened is not paused after 30 days, nor one that never had an answer, nor one whose first answer came 40 days after it was made".
  - "setting the first limit and lifting the stop start nothing that was missed".
  - "a run with no end is ended by the sweep after two hours, and the person's next one starts".
  - "a schedule deleted, paused or changed while its run goes": the finish of the first does nothing, the pause stays, and the change keeps the run's answer.
  - "nothing is claimed while stopped, or before a monthly limit is set".
  - "a server that was down for 45 days makes one run, for the latest missed time": and "one that comes back four hours before the next daily run writes a skip that says late".
  - "a run left by another start of the server is interrupted, and one of this start is not".
  - "an answer is sealed, and is in no dump": the canary of Task 2, for the answer.
  - "an answer written after the member row has gone is refused": `finishRun` rejects and the row holds no text.
  - "leaving a team hides the answers of runs made in it, and joining another hides none".
  - "the third failure in a row pauses, a success between starts the count again, and SANDBOX does not count".
  - "the sweep deletes answers past the kept days, and everything of a person with no member row, and pauses a schedule unread for 30 days".
  - "a purge deletes schedules, answers and key, and a clear refuses a member".
- [ ] **Step 2: Run** `npx vitest run src/schedules` in `packages/core`. Expected: FAIL.
- [ ] **Step 3: Write `runs.ts`.**
- [ ] **Step 4: Run again,** then the whole core suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): claimed runs and sealed answers`.

### Task 4: The meter's limits and the runner

**Files:**
- Create: `apps/server/src/assistant/background.ts`, `background.test.ts`
- Modify: `packages/core/src/budget/budget.ts` and its test, `packages/core/src/db/schema.ts`, `packages/core/src/config/assistant.ts` and `assistant.test.ts`, `apps/server/src/assistant/meter.ts`, `meter.test.ts`, `turn.ts`, `apps/server/src/deps.ts`, `apps/server/src/main.ts`, `apps/server/src/assistant/pool.ts` (`withAssistant`, `revokeAssistant`), `apps/server/src/testing/kit.ts`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces:
  - `AssistantConfig.backgroundRuns?: number`, from `ASSISTANT_BACKGROUND_RUNS`, absent for 0. Optional, so the config literals in a dozen test files stay as they are.
  - `recordUsage`'s row gains `background?: boolean`.
  - `backgroundStanding(trx, userId, runId, now): Promise<"month" | "background" | "run" | "stopped" | null>`: the first limit reached, null for none. `month` is the person's own limit, `background` the settings' monthly one over this person's rows with `background`, `run` the settings' limit for one run. No monthly limit reads as `background`, never as unlimited: an administrator can clear it while a run goes. It checks `stopped`, `month`, `background`, `run`, in that order.
  - `Meter.open(userId, onLimit: (which: "month" | "background" | "run" | "stopped") => void, background?: { runId: string })`. With `background` the turn's `runId` is the one given, its rows are marked, and each request is checked with `backgroundStanding`. Without it nothing changes and `which` is `"month"`.
  - `runTurn`'s input gains `background?: { runId: string; onLimit(which): void }`.
  - `createBackground(deps: ServerDeps, cfg: AssistantConfig, runtime: SandboxRuntime, meter: Meter): Background`, and `ServerDeps.background?: Background`, set when `backgroundRuns` is.

```ts
export type Background = {
  /** Claims what is due into the free slots. Called every 30 seconds, and by tests. Never rejects. */
  tick(): Promise<void>;
  /** Throws ScheduleBusyError, BackgroundFullError, or BackgroundOffError with why. */
  runNow(userId: string, scheduleId: string): Promise<string>;
  /** A changed role or team: ends the run. */
  accessChanged(userId: string): void;
  /** The person's keys were dropped: reads `standingOf`, and ends the run only when it is null. */
  keysDropped(userId: string): Promise<void>;
  /** The administrator's switch. */
  stopRunning(): void;
  /** Ends every run as interrupted and waits for the sandboxes to stop. */
  stopAll(): Promise<void>;
};
```

`BackgroundFullError` and `BackgroundOffError` (with `state`) are in `background.ts`.

**One run, in order.** A failure at any step ends the run with its outcome and stops the sandbox. The slot and the map's entry are given back in a `finally`, whatever failed. `finishRun` rejects for a person whose member row has gone: that is logged by the error's class, and the clear or the sweep deletes the row.

1. Put the run in the runner's map by its run id, before anything is awaited. A stop finds a person's run by `userId`. Keyed by person, the first run's clean-up would remove the next one's entry.
2. `standingOf(deps, userId)`. Null: `interrupted`, `access`.
3. `backgroundStanding`. A limit: `skipped`, with `month` or `background`. `stopped`: `interrupted`.
4. `startRun` with the standing's teams, and `getSchedule` for the prompt.
5. `runtime.start("schedule:" + runId, signal)`, then `ready`. A failure: `failed`, `SANDBOX`.
6. `runTurn` with `readOnly`, `background`, the actor `{ userId, sessionId: "schedule:" + runId, orgRole, teamIds }`, and the server's line before the prompt. `LIMIT` ends `failed` with `run`, or `skipped` with `month` or `background`. `MODEL`, `TIMEOUT` and `SANDBOX` end `failed`. `LIMIT` with `stopped` ends `interrupted`, `stopped`. `STOPPED` ends `interrupted` with the reason kept when the run was aborted: `access`, `stopped` or `restart`.
7. The answer is every `text` event after the last `tool` event, joined by a blank line. Empty: `EMPTY`. Over 262,144 bytes: `TOO_LONG`.
8. `standingOf` again. Null, or a team of step 4 gone: `interrupted`, `access`. Else `finishRun`.
9. The sandbox is stopped, and then the slot is free. The audit row `schedule.run`, `{ schedule, run, outcome, reason, turns, tools }`. The mail, when the schedule asks for it: one, to the address `internalAdapter.findUserById` gives, and for the failure that pauses it only the paused one. `{url}` is `<publicUrl>/scheduled`. A mail that fails is logged by its class only.

**Slots.** `tick` and `runNow` claim one after the other through one promise chain, so both cannot count the same free slot. `stopAll` closes the chain, waits for a claim in flight and ends what it returned as `restart`.

**Access, again.** `dropUser` can fire inside a sign-in library's open transaction (`auth/scim.ts:192`), where a read would see that transaction or outlive it. So `keysDropped` reads `standingOf` in a clean async context, taken with `AsyncLocalStorage.snapshot()` when the runner is made. It never rejects, and a read that fails ends the run. Each tick also reads the standing of every person with a run going, which catches a change that was not yet committed.

`stop` for the server ends the tick, then the pool and the runner together, then the meter. `withAssistant.dropUser` also calls `background.keysDropped`, and `revokeAssistant` calls `accessChanged`. `dropSession`, and `DELETE /api/assistant/session`, do not reach the runner. A pause by the hourly sweep sends no mail.

- [ ] **Step 1: Write the failing tests.** `background.test.ts` runs on both engines with `localSandbox`, a fake model and a `testMeter`.
  - "a due schedule runs with nobody signed in, and its answer is there to open": the person has no session. This is the phase's own test.
  - "the run reads what the person may read and nothing else": a scripted read of another team's note is refused, and of a personal note is not offered.
  - "a planted instruction to write is refused, and the run ends with an answer".
  - "the person's own question and their run finish together, and closing the chat does not end the run". Remove the runner's own sandbox id once: it fails.
  - "a removal while the run waits on the model leaves no answer, and no process". "being taken off a team does the same".
  - "signing out, a password change and a new personal key do not end the run".
  - "a finish that fails gives the slot to someone else, and the person's own next run starts after the sweep".
  - "a tick and a run by hand at once, with one slot, start one run".
  - "clearing the monthly limit stops the run that is going".
  - "each way a turn can end has an outcome": every member of the `error` codes in `turn.ts:87`.
  - "a run over its own limit is stopped before its next model request, says so and counts toward the pause", and the same for the monthly limit for background runs and the person's own.
  - "no sandbox starts for a person at a limit".
  - "the runs past the cap wait and are not lost". "a full pool does not stop a background run, and a background run evicts nobody".
  - "only the text after the last tool call is kept".
  - "a sandbox that does not start is a failure that does not count toward the pause".
  - "stopping the server ends a run as interrupted before the meter closes".
  - "with background runs off, the sweep still empties old answers".
  - "a finished, a failed and a paused run each send the mail the owner approved, once, and with the box off none".
  - "no prompt, name or answer is in the log, an audit row or a mail": canaries in all three.
  - `meter.test.ts`: "a background turn's rows are marked and carry the run's id, and a chat's are not".
  - `config/assistant.test.ts`: "background runs are off unless set, and 17 is refused".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Write the budget and meter changes,** and run `budget.test.ts` and `meter.test.ts`. Expected: PASS.
- [ ] **Step 4: Write `background.ts`** and wire `main.ts`: `interruptRuns` and `sweepSchedules` before the listener opens and the sweep every hour, **whether or not background runs are on**, so turning them off still deletes old answers. `tick` every 30 seconds when they are on. Both timers with `unref`.
- [ ] **Step 5: Run** `background.test.ts`, `pool.test.ts`, `turn.test.ts`, `meter.test.ts` and `leak.test.ts`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(assistant): scheduled runs, beside the pool`.

### Task 5: The routes, and a person who leaves

**Files:**
- Create: `apps/server/src/http/routes/schedules.ts`, `schedules.test.ts`
- Modify: `apps/server/src/http/app.ts`, `apps/server/src/http/errors.ts`, `apps/server/src/http/routes/me.ts`, `apps/server/src/auth/scim.ts` (`clearLeaver` also clears schedules, each in its own `try`), `apps/server/src/auth/deprovision.test.ts`, `apps/server/src/auth/membership.test.ts`

**Interfaces:**
- Every route answers 404 while `deps.background` is undefined, and carries `cache-control: no-store`: add `schedules` and `admin/schedules` to `NO_STORE` in `app.ts:43`. The person's routes use `requireMember`. The administrators' are mounted after `adminRoutes`, whose gate they pass first. A name or prompt that does not fit is `400 INVALID_INPUT` with `field`.

| Route | Answers |
|---|---|
| `GET /api/schedules` | `{ schedules: ScheduleView[], runs: RunView[], state: "on" \| "stopped" \| "no-limit", keepDays, mail: boolean }`. `mail` says whether the server can send any, and hides the box when it cannot |
| `POST /api/schedules` | `201 { id }`, or `409 TOO_MANY_SCHEDULES` |
| `PUT /api/schedules/:id`, `DELETE /api/schedules/:id` | `204` |
| `POST /api/schedules/:id/pause`, `/resume` | `204` |
| `POST /api/schedules/:id/run` | `202 { run }`, `409 SCHEDULE_BUSY`, `503 SCHEDULES_FULL`, or `409 SCHEDULES_OFF` with `state` |
| `GET /api/schedules/runs/:run` | `{ answer }`, and marks it opened |
| `GET /api/admin/schedules` | `{ settings, schedules: OverviewRow[] }` |
| `PUT /api/admin/schedules/settings` | `204`. `stopped` true also calls `stopRunning` |

- An audit row's subject is the schedule's owner. The schedule's and the run's ids go in its data.
- `GET /api/me` gains `newAnswers: number | null`, null while background runs are off.

- [ ] **Step 1: Write the failing tests,** on both engines.
  - "another person's schedule and answer are 404 through every route", for a member, and for an administrator.
  - "with background runs off every route is 404, and /api/me says null".
  - "a signed-out request, another origin and a person who is not a member are refused", as `assistant.test.ts` does it.
  - "an assistant or connector token cannot reach the routes": a bearer token from the connector gets 401.
  - "each write is one audit row with ids and no text".
  - "stopping all schedules ends the runs that are going".
  - "an administrator's list names owner, time, state and cost, and no prompt": canaries.
  - "run now works on a paused schedule and counts against the limits, and a second at once is refused".
  - "removing a member, by an administrator and by the directory, deletes their schedules, answers and key", and "a failed clear is made good by the next sweep".
- [ ] **Step 2: Run** `npx vitest run src/http/routes/schedules.test.ts src/auth/deprovision.test.ts src/auth/membership.test.ts` in `apps/server`. Expected: FAIL.
- [ ] **Step 3: Write the routes and the clear.**
- [ ] **Step 4: Run again,** then the whole server suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): routes for schedules and their answers`.

### Task 6: The pages

**Files:**
- Create: `apps/web/src/pages/Schedules.tsx`, `ScheduleEdit.tsx`, `ScheduleAnswer.tsx`, `ScheduleAdmin.tsx`, with a test beside each
- Modify: `apps/web/src/main.tsx` (`/scheduled`, `/scheduled/new`, `/scheduled/:id`, `/scheduled/answers/:run`, `/scheduled/all`), `apps/web/src/pages/Shell.tsx` (`Me` and the link, shown when `newAnswers` is not null), `Shell.test.tsx` and `Usage.test.tsx` (their `Me`), `apps/web/src/pages/Audit.tsx` (`LABELS`), `apps/web/src/copy.ts`, `apps/web/e2e/assistant.spec.ts`, `apps/web/e2e/global-setup.ts` (`ASSISTANT_BACKGROUND_RUNS` in `ASSISTANT_ENV`)

**Interfaces:**
- Consumes: Task 5's routes, `renderAnswer`, `NoteLink`, `AnswerBoundary`, `useDirectory`.
- An answer is drawn as the chat draws one: `<AnswerBoundary>{renderAnswer(answer, { noteLink })}</AnswerBoundary>`. The form starts with 07:00, every weekday, and the browser's own zone.
- The zones to choose from are the browser's list with the 18 old names replaced, and the schedule's own zone, the browser's and `UTC` added. The browser's list alone can lack `Asia/Kolkata`, which is what the server stores.
- The answer page reads `GET /api/schedules` for the name, the time, `hidden` and `keepDays`, and does not ask for an answer that is hidden. An unopened answer is marked New. "All schedules" is a link on the Scheduled page, for administrators.

- [ ] **Step 1: Write the failing unit tests.**
  - "each state, outcome and reason has its sentence": every member of `PausedBy`, `Outcome` and `Reason`, so a new one fails here.
  - "an answer's image and foreign link are text, and a note link opens the note".
  - "a hidden answer shows its sentence and no text".
  - "the form sends the zone and the days, and a refused field shows beside it".
  - "a schedule in Asia/Kolkata opens in the form with its zone chosen", with a browser list that has only `Asia/Calcutta`.
  - "deleting asks first".
  - "the administrators' page sends micro-dollars, and someone else gets the not-found page".
  - "an unset limit shows its sentence above the list".
- [ ] **Step 2: Run** `npx vitest run src/pages` in `apps/web`. Expected: FAIL.
- [ ] **Step 3: Write the sentences and the pages.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Write the browser tests,** tagged `@assistant`: with the limit set first: "a person makes a schedule, presses Run now, signs out, and reads the answer when they come back". A run started by the clock is Task 4's test. "an administrator sets the limit, sees the schedule and stops all". "the schedule pages have no accessibility violations", for all five. Run the `assistant` project on both engines. Expected: PASS.
- [ ] **Step 6: Look at each page** at 1366 and 390 pixels wide, in a running app. Nothing overflows, and the form works by keyboard.
- [ ] **Step 7: Commit** `feat(web): schedules and their answers`.

### Task 7: Deployment, the guides and the record

**Files:**
- Modify: `deploy/chart/values.yaml` (the list of `env` names), `deploy/chart/values.schema.json`, `deploy/chart/check.mjs`, `deploy/chart/ci/assistant-values.yaml` (the variable goes below "only what the test needs", or the guide's check fails), `deploy/chart/ci/assistant-test.sh`, `deploy/chart/ci/fake-model/ask.mjs` (it can only ask today: it needs to set the limits, make and run a schedule, and read an answer), `deploy/ASSISTANT.md` (a section "Scheduled runs", beside "Model sources"), `deploy/README.md`, `deploy/KUBERNETES.md`, the design (the phase table, "Scheduled and background runs", "Open and unverified"), `docs/superpowers/plans/phase-6-cadence.skeleton.md`, `decisions/log.md` for what the build decided
- The lead adds rows to `.claude/rules/server.md`: the read set, the runner's own sandbox id, the claim, the sealed text, the stops that reach the runner, and the two places that must delete a leaver's rows.

- [ ] **Step 1: Write the chart check** `background runs outside 0 to 16 fail the render`, and see it fail.
- [ ] **Step 2: Change the schema and the values.** Run `node deploy/chart/check.mjs`. Expected: PASS.
- [ ] **Step 3: Add to the kind job** "a schedule runs while its owner has a chat open, and the chat goes on": background runs on, a limit set, a schedule made and run now, the answer read, then the next question in the same conversation answered. The step waits until the background sandbox has gone, because later steps count sandboxes exactly. Push and run `gh workflow run kubernetes.yml --ref <branch>`. Expected: PASS on both versions.
- [ ] **Step 4: Write the guide's section.** What turning it on needs: the variable, room for that many more sandboxes, a limit on the page. What it stores and who can read it: a person with the database and the server's secret can read every prompt and answer, and a backup keeps deleted ones until it expires. How to stop it, by the page and by the variable. `ASSISTANT.md`, "Room on the nodes", counts the extra sandboxes. The backup rows of `deploy/README.md` (line 329) and `deploy/KUBERNETES.md` (lines 202 and 586) say that `personal_key_pepper` opens schedules and answers too. A new marked command changes the count of 27 in `check.mjs:1318`.
- [ ] **Step 5: Update the design and the skeleton,** and move this plan to `completed/` when it is merged.
- [ ] **Step 6: Commit** `docs: scheduled runs, for whoever deploys them`.

## Done when

- A schedule runs with its owner signed out, and its answer waits for them (Tasks 4 and 6).
- It reads organization and team notes the person may read, and nothing else, and writes nothing (Tasks 1 and 4).
- Its owner's open chat goes on, on the local sandbox and on OpenShell (Tasks 1, 4 and 7).
- A removed member's schedules never run again (Tasks 4 and 5).
- No text of a schedule or an answer is in the database, a dump, a log, an audit row or a mail in the clear (Tasks 2 to 5).
- Nothing runs before a limit is set, and a run stops at each limit (Tasks 3 and 4).
- An administrator can stop every schedule at once (Tasks 5 and 6).
- Answers go after the kept days, also with the feature off (Tasks 3 and 4).

## Not covered

- **What a run costs with a real model.** It needs the owner's run B (`docs/superpowers/research/phase-5/deployment.md`). The $1 is a guess until then.
- **Whoever holds the database and the server's secret** reads every prompt and answer, now or from a backup. The page and the guide say so.
- **A planted instruction can still spoil an answer.** It cannot write, reach a host or leave the person's own list.
- **More than one server.** The claim would hold, and `schedules_interrupt` would end another server's runs. The design runs one.
- **After an outage,** missed runs go in the order they were due, a few at a time.
- **A hidden answer** stays stored until the kept days are over.
