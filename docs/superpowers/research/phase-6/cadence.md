# Phase 6 (cadence): research record

Written 2026-12-26, before any plan, and revised the same day after a second round of research. Code was read at `6a9d0c1`. The skeleton is `docs/superpowers/plans/phase-6-cadence.skeleton.md`, and its "To research before planning" list is answered below.

How each line is known: "read" means the file was opened, "run" means a script here ran it, "reported" means a research agent read the page and the lead session did not, and "inferred" means nobody ran it. No scheduled run has been built, and no sandbox was started for this record.

**The owner approved the five choices and the defaults at the end on 2026-12-26.** The first plan is `docs/superpowers/plans/completed/2026-12-26-phase-6-schedules.md`.

## Findings that shape the plan

1. **The standalone half has nothing to run yet.** The desktop's own assistant is plan 5.6b, which is not built and waited then for a maintained OpenShell VM driver (since 2026-12-30 it is planned on the macOS sandbox and waits for no driver: `../../plans/2026-12-30-phase-5-mac-assistant.md`). The desktop scheduler, its catch-up on wake, and the tray and login item the design gives to phase 6 belong after 5.6b.
2. **A run is tied to a signed-in session today.** `Actor` needs a `sessionId`, and the unlock key, the tools, an approval's note read, the sandbox's mark and a chat's followers all go by it (read: `packages/core/src/keys/unlock-store.ts:8`, `apps/server/src/assistant/tools.ts:90`, `turn.ts:214`, `pool.ts:331,596`). The connector already uses an id that matches no unlocked session, `mcp:<client>` (read: `apps/server/src/connector/actor.ts:25`). A scheduled run can do the same until it needs a key of its own.
3. **The pool is the wrong place for a scheduled run.** It holds one run and one sandbox for each person, and evicts the longest-idle person at the cap. A run that shared the slot would refuse the person's own question or be refused by it. A second call to `runtime.start` for the same person deletes the sandbox they are talking to, because the name comes from the user id and `start` deletes that name first (read: `openshell.ts:125,299`).
   - **Use a small runner beside the pool.** It calls the same runtime with an id of its own, `schedule:<run id>`, so `openshell.ts` need not change, and it stops the sandbox when the run ends. It shares the part of the pool's `events` that readies the sandbox, places skills and writes the audit row.
   - It must share the one runtime `main.ts` makes. Each runtime object sweeps leftovers once, so a second one would delete live chats (read: `openshell.ts:197`).
   - It has its own cap, on top of `maxSandboxes`. The cluster has to hold both.
4. **What stops a chat has to stop a background run too.** `revoke`, `stopUser`, `checkKey`, `skillChanged` and `stopAll` look only in the pool (read: `pool.ts:609-668`). The runner answers to a removal, a changed role or team, a changed skill and the server's stop. It does not answer to sign-out or to the person closing their chat. Closing the chat calls `stopUser` as a removal does (read: `routes/assistant.ts:237`), so the two need telling apart.
5. **Two checks are in the web route only.** The spending limit before a sandbox starts, and the notice of where text goes (read: `routes/assistant.ts:122-137`). A background start must make both. When the notice changes, a run that reads private notes waits until the person agrees again.
6. **Nobody can approve, so a background run only reads.** Shared writes and changes to a personal note ask first. `create_personal_note` does not ask (read: `approval.ts:7`, `turn.ts:105`), and the design says such a run delivers only to the inbox, so it is left out too. `toolNames` and `noteServer` both choose tools (read: `tools.ts:63,209`), and both need the new set.
7. **Nothing reads an Automation note yet, its owner included.** Every reader of personal notes filters to `standard`, and so does key rotation (read: `packages/core/src/notes/repo.ts:159,345,374,629`, `packages/core/src/keys/user-keys.ts:270`). Plan 2 decides each: the person's list, search, export and rotation.
8. **`standingOf` is the check at the start of a run.** It takes a user id and answers the role and teams, or nothing for a person who is banned, held for a password change or not a member (read: `apps/server/src/connector/standing.ts:63`). `membershipOf` is not enough: a removal bans first and deletes the row later (read: `apps/server/src/auth/membership.ts:100`). Check again when the answer is written.
9. **A person leaves by several paths.** Removal and SCIM both reach `clearLeaver`, which only logs a failure (read: `membership.ts:122`, `scim.ts:256,302`). The person's schedules, answers and background key are deleted there, in `app.purge_personal` (read: `migrations/0011_assistant_notice.ts`), and by a sweep when the server starts, as escrow has (read: `apps/server/src/escrow/startup.ts:59`).
10. **Spend cannot tell a background run apart.** `assistant_usage` holds a person and a run id and no kind (read: `migrations/0013_budgets.ts`), and the meter makes the run id itself (read: `meter.ts:562`). The person's monthly limit covers background runs already. A turn has a time limit and 20 model turns (read: `turn.ts:195,457`), and no limit in dollars.
11. **With personal notes off there is almost no skill to schedule.** The one shipped skill offered then is `onboard-organization`, an interview (read: `packages/skills/src/assistant.ts`). Plan 1 is for prompts a person writes.

## What was run

The scripts are in `scripts/`. Each uses the repo's own migrations, on PGlite 0.6.1 and PostgreSQL 18.7. Build `packages/core` first.

**Claiming due runs** (`node claim.mjs`, 14 s). One `SECURITY DEFINER` function takes the due rows with `for update skip locked`, moves each due time and inserts a run row, in one statement. It returns ids only, so the design's "policies fail closed with no user set" holds.

| Check | Result on both engines |
|---|---|
| 20 claimers, 200 due schedules, five rounds | each claimed once |
| The same race with a read and then an update, as a control | on PostgreSQL, claimed many times over, so the check can fail |
| Killed before the commit | the next claimer gets them |
| Killed after the commit | never run twice, and marked `interrupted` at the next start |
| 45 days down | one catch-up, not one for each missed day |
| The server's role with no user set | sees no schedule and no prompt |

`node claim-one-each.mjs` (23 s) runs the claim as plan 1 uses it: one run at a time for each person, also when "run now" races the clock, the latest missed time only, and a skip when the next run is near. All of it held on both engines.

`node lock-order.mjs` (21 s, PostgreSQL only) shows two deadlocks and their cure. A run started by hand against the claim, and a finish against a delete, each deadlock unless both lock the schedule's row first. It also shows that a row policy with the membership test in `using` lets a late write change nothing without an error, where `with check` refuses it.

A run row holds the schedule, the person, when it was due, claimed, started and ended, the outcome, and an id of the server process. A run cut off by a crash is then shown to the person and not lost in silence.

**The next due time** (`node --harmony-temporal next-due.mjs`, 7 s). PostgreSQL's `at time zone` gives the right time across both 2027 clock changes, with no new dependency. 07:00 on weekdays in New York stays 07:00. A time that does not exist runs once, an hour later. A time that comes twice runs once. Node 24 has no `Temporal` without a flag.

- `postgres:18` lacks 18 old zone names that Node lists, such as `Asia/Calcutta` and `Europe/Kiev`. Map those when a schedule is saved, then refuse any name that is not in `pg_timezone_names`. `at time zone` also accepts nonsense such as `Foo5`.

## Plan 2: moving a note between two keys

`node automation-move.mjs` (11 s, PostgreSQL only) uses the repo's own `updateNote` and `resealNote`.

- Sealing a note of 500 revisions of 4 kB again, as `aios_app` under its row policies, took 879 ms into the folder and 1,085 ms out. One run, on a Mac with a container for the database.
- **A save that waits for a move fails and corrupts nothing.** `updateNote` picks its key before it takes the lock, then cannot open the base text, and its transaction rolls back with a `DecryptError`. Plan 2 has it pick the key after.
- **A run that reads the folder's key and then the text can lose to a key replacement** that commits between the two. The text then does not open. With the personal lock held around both it opens, and the replacement goes on afterwards.
- The folder's key, sealed under the person's own key, opens under that key alone. So the folder comes back with the personal space, whichever way that is recovered, and nothing is added to the custodians' shares.

## What other products do

Read on 2026-12-26 from the vendors' pages. "Checked" means the lead session read it too. The rest is reported.

| Product | Shortest interval | Active schedules for each person | Triggers | Controls and pauses |
|---|---|---|---|---|
| [ChatGPT](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt) | daily (free), hourly (paid) | 3 to 15 | time, Gmail, Slack, GitHub | waits for a review; may pause when unused |
| [Claude Code in the cloud](https://code.claude.com/docs/en/routines) | hourly | none stated | time, API, GitHub | an owner's switch stops the schedules that exist (checked) |
| [Claude Desktop](https://code.claude.com/docs/en/desktop-scheduled-tasks) | hourly in its forms | none stated | time | one catch-up for the last missed run in seven days (checked) |
| [Microsoft 365 Copilot](https://learn.microsoft.com/copilot/manage/scheduled-prompts) | not stated | 10 | time | no policy setting of its own (checked) |
| [Gemini](https://support.google.com/gemini/answer/16316416) | daily | 10 | time | may stop when unused |
| [Notion agents](https://www.notion.com/help/custom-agents) | daily | none stated | time, Notion, Slack | owners pause any agent; credit limits for each agent |

- **Anthropic.** Nothing found forbids scheduled use. The Agent SDK has `dontAsk`, which refuses what would prompt, and `maxBudgetUsd`, an estimate of a run's cost (checked in the installed SDK). The Batch API costs half and may take a day, and the Agent SDK does not use it (reported).
- **Published attacks on unattended agents.** [EchoLeak](https://arxiv.org/html/2509.10540v1) leaked text through a Markdown image that loaded by itself, and [ShadowLeak](https://www.radware.com/blog/threat-intelligence/shadowleak/) from the vendor's own servers (reported, from search summaries). The first is closed if the inbox draws answers with the assistant's own renderer, which turns an image into plain text (read: `apps/web/src/assistant/answer.ts:200`). For the second, a sandbox reaches only the model.

## How text is stored

A schedule's prompt has to be readable while the person is away. An answer has to be written then.

| Choice | A copy of the database alone | The database and the server's secret | Costs |
|---|---|---|---|
| Plain text | reads everything | reads everything | later backups keep the plain text |
| **A key for each person, wrapped by the server's secret** | reads nothing | reads everything | one more table in plan 1 |
| Answers sealed to a key only the person's passphrase opens | reads nothing | reads the prompts, not the answers | nothing to read while locked, and no use without a personal space |

**The second, from plan 1.** It is the Automation key arriving early, made with `pepperWrap` (read: `packages/core/src/crypto/pepper.ts`). The third protects little more, because whoever holds the database and the secret can already read the prompt and the shared notes the answer came from (inferred). Deleting a person's key does not reach a backup taken before: it still holds the wrapped key. The server unwraps the key when it writes an answer, not when the run starts, so a run that ends after a removal writes nothing.

An answer that has read the person's other private notes is sealed under their own key, and shows only while they are unlocked. A key rotation re-seals note revisions only (read: `user-keys.ts:260`), so plan 3 adds these answers to it.

How the Automation folder follows the deployment's recovery setting, with a key the server holds, is in "Plan 2: moving a note between two keys".

## Finish on next unlock

The model cannot say which private notes it is missing, because their titles and paths are encrypted. So the person says it, with a box on the schedule: "also use my other personal notes". The first part runs at its time. The second waits for an unlock, and gets the first part's answer marked as untrusted text. It only reads, like the first.

Starting the second part by itself at unlock has two problems:

- **It sends private notes at a moment the person did not choose.** Someone who unlocks to read one note would send others to the model.
- **It can keep the space unlocked.** Each `unlock.get` refreshes the key's idle time (read: `unlock-store.ts:77`), so a run using private notes would hold an absent person's space open. It has to read the key without the refresh.

Locking, the key's idle expiry or the end of the session stops the second part, by the owner's decision of 2026-12-04. The partial result is dropped and the part waits again. Only the newest waiting part of a schedule is kept, so a week away does not start seven runs.

**Run on 2026-12-29** (`node finish-on-unlock.mjs`, 14 s, on the migrations through `0015`):

- One query says what waits, with nothing stored about it. Eleven cases held on PGlite and PostgreSQL.
- Three lock orders deadlock on PostgreSQL: a new personal key that changes the folder's key before it locks the schedules, against a member's removal. The same without the schedule locks, against the sweep. A finish that locks the schedule before the person, against a purge. The person's lock, then their schedules, then the runs does not deadlock in any of the three.

## For the owner

### Five choices that need your word

1. **Three plans, in this order.** (1) Schedules and the inbox, on organization and team notes. (2) The Automation folder, with the draft context card. (3) Finish on unlock. The desktop scheduler, the tray and the login item follow plan 5.6b. The design offers the context card with the first schedule and puts the tray in phase 6, so this moves both.
2. **Time only at first: daily, on chosen weekdays, or weekly.** The phase's goal speaks of "a real event", and this puts that off. Copilot and Gemini run on time only. ChatGPT, Claude Code and Notion also take events.
3. **Prompts and answers are stored, encrypted**, under a key for each person that the server's secret wraps. This departs from your decision of 2026-12-04 that nothing of a conversation is written to the database or a backup. The run's steps are still never stored.
4. **A spending limit comes first.** Nothing runs until an administrator has set a monthly limit for background runs, which counts inside the person's own. Each run also has a limit of its own. Suggested: $1, a guess to be measured with a real model.
5. **Unlocking makes the second part ready, and one click starts it.** This narrows "finish on next unlock". The other way is to start it at unlock, for a schedule whose owner chose that.

### Defaults the plans would use

- **Who.** Off by a deploy-time switch. When on, every member may schedule, up to five active schedules. An administrator has a switch in the app that stops them all, and a list with each schedule's owner, time, state and cost, and never its prompt.
- **What a run may do.** Read notes. It writes nothing, and plan 1 gives it no skills. The assistant and the connector cannot create a schedule.
- **Team and organization schedules.** None. Their output would be a shared write with nobody to approve it.
- **A person who leaves a team.** An answer records the teams the person was in, and is hidden once they have left one of them.
- **Missed runs.** One catch-up after downtime, skipped when the next run is closer than half an interval. A run that is still going when the next is due makes that one a skip, which is shown.
- **Pauses.** After three failures in a row, or when no answer was opened for 30 days, with the reason shown. A person can pause, resume and "run now", which counts against the limits.
- **Time zone.** Stored with the schedule as a name, and kept when the person travels.
- **The inbox.** A list in the app, drawn by the assistant's own renderer. Mail, where it is set up, says that a run finished or failed, and names neither the schedule nor its text. An answer goes after 30 days, and an administrator may shorten that.
- **Logs.** An audit row for each schedule created, changed or deleted and each run, with no prompt or answer in it or in the server's log.
- **Automation runs** need the personal-notes switch and the notice, by your decision of 2026-12-04.

The numbers are judgements. Five schedules and a day between runs are at the careful end of what the products above allow.

## Still to prove, in plan 1's first tasks

- A background run on its own sandbox beside the same person's open chat, on the local sandbox and on OpenShell in CI.
- A person removed between the claim and the model's first request, and one removed just before the answer is written.
- What a morning brief costs with a real model. It needs run B, which is the owner's (`../phase-5/deployment.md`).
