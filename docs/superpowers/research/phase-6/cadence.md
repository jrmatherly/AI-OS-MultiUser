# Phase 6 (cadence): research record

Written 2026-12-26, before any plan. Code was read at `6a9d0c1`. The skeleton is `docs/superpowers/plans/phase-6-cadence.skeleton.md`, and its "To research before planning" list is answered below. Each line says how it is known. "Read" means the file was opened. "Inferred" means nobody ran it. Nothing here was run, and nothing is built.

Decisions already made are in the skeleton's "Already decided" and the design's "Owner decisions". They are not raised again here.

## Findings that shape the plan

1. **The standalone half has nothing to run yet.** The desktop's own assistant is plan 5.6b, which is not built and waits for a maintained OpenShell VM driver (read: the design's phase table, `phase-5-6-deployment.skeleton.md`). A scheduler in the desktop app, its catch-up on wake and "should the app stay running" belong after 5.6b.
2. **A run is tied to a signed-in session today.** `Actor` needs a `sessionId`, a key is held under `{ kind: "session" }`, and the pool ends a run by its session id (read: `packages/core/src/policy/actor.ts`, `packages/core/src/keys/unlock-store.ts:8`, `apps/server/src/assistant/pool.ts:639`). `Caller` was written to gain a second kind. A scheduled run needs one, and must never be given a made-up session id that `unlock.get` could answer.
3. **A person has one run and one sandbox.** `begin` throws `BusyError` while a run is on. A new sandbox at the cap evicts the longest-idle person's (read: `pool.ts`, `begin`). So a morning brief that shares the person's slot would refuse their own question, or be refused by it, and could throw away somebody's open conversation. A second sandbox for the same person is not free either: `sandboxName` is made from the deployment and the user id alone, and `start` deletes the sandbox of that name first (read: `apps/server/src/assistant/openshell.ts:125,278`). So a background start built on today's `start` would delete the sandbox the person is talking to. A background sandbox needs a name of its own.
4. **Nobody can approve.** Every shared write, and every change to an existing personal note, waits for an approval (read: `apps/server/src/assistant/approval.ts:7`, `turn.ts:105`). A background run should not be offered those tools at all. `toolNames` filters by one boolean, `personal`, so this is a new set, not a new check.
5. **Nothing reads an Automation note yet, its owner included.** The tier exists in the schema and may swap with `standard`, but every reader of personal notes filters to `standard`, and so does key rotation (read: `packages/core/src/notes/repo.ts:159,345,374,629`, `packages/core/src/keys/user-keys.ts:270`, `migrations/0010_vault.ts`). The person's own list, search, export and rotation each need a decision about the folder, and `vault-refusal.test.ts` a case.
6. **The server secret and its wrap exist.** `pepperWrap` seals a key under the pepper, bound to a row and purpose (read: `packages/core/src/crypto/pepper.ts`). An Automation key can use it with a context of its own. No new secret is needed (inferred). The wrap alone does not make the folder follow the deployment's recovery setting, which is decided, so plan 2 has to say how a recovery reaches it.
7. **Membership can be read with no request.** `standingOf` takes a user id and answers the role and teams, or nothing for a person who is banned, held for a password change or not a member (read: `apps/server/src/connector/standing.ts:63`). The connector stands on it already. Use it at the start of each run, and not `membershipOf`, which reads only the member row: a removal bans first and deletes the row later, so one that fails between leaves a banned person with a row (read: `apps/server/src/auth/membership.ts:100`).
8. **A person leaves by several paths.** Removal and SCIM both reach `clearLeaver`, which today deletes escrow shares and only logs a failure (read: `apps/server/src/auth/membership.ts:78`, `scim.ts:256,302`). Deleting the Automation key and schedules belongs there. Because a failure there is only logged, the check at the start of each run has to stand by itself, and the server's start needs a sweep of what a failure left, as escrow has (read: `apps/server/src/escrow/startup.ts:59`).
9. **Finding due runs is a read across people.** Row policies show a person only their own rows. `withSystem` runs as the same role with no user, so it sees no schedule (read: `packages/core/src/db/tx.ts:26`). The design says policies fail closed with no user set. A `SECURITY DEFINER` function that claims what is due and returns only ids keeps that rule. A policy open to the no-user context would not, though `0009_escrow.ts:511` has one.
10. **Spend cannot tell a background run apart.** `assistant_usage` has a person and a run id and no kind (read: `migrations/0013_budgets.ts`). A limit for unattended runs needs to know the kind: a column, or a table of runs that holds the run id. The person's monthly limit already covers them, because the meter counts by person.
11. **Nothing of a conversation is stored today, by the owner's decision of 2026-12-04.** An inbox stores an answer, and a schedule stores its prompt, which is the person's own text and must be readable while they are away. Both need the owner's word, and a rule for what key they are sealed under.

## The skeleton's questions

| Question | Answer | Basis |
|---|---|---|
| Which events trigger a run | Time only, in the first plan. The product has events of its own, such as a changed shared note or a submitted skill, and any of them can be added to the same table later. Outside systems need connections, which have no multi-user design | Inferred |
| Whose credentials for outside systems | Not needed for time triggers. A background run that reads private content may reach only the model, so it could not use a connection. A run on shared notes alone could, and that needs its own design round | The skeleton's rules |
| Where jobs live, and missed runs | A table with the next due time. The server is one replica, so a timer in the process is enough. A run is claimed by moving its due time in the same statement, so a crash skips a run and never doubles it. After downtime, one catch-up per schedule | The design's single-replica rule; inferred |
| How runs are spread out | A fixed offset per schedule inside a few minutes, and a cap on background sandboxes below `maxSandboxes`. A run that finds no room waits and never evicts a person | Finding 3 |
| What the private inbox is | A list in the app. Mail, where it is set up, says only that a run finished and carries none of its text | The design's rule that a run delivers only to the private inbox |
| How a run is split | By what the person chose, not by the model. See below | Finding 5 |
| Team and organization schedules | None in the first plan. Their output would be a shared write with nobody to approve it | Finding 4 |
| Standalone catch-up, staying running | After 5.6b | Finding 1 |

**How a run is split.** The model cannot say which personal notes it is missing, because their titles and paths are encrypted. So the schedule carries the person's own tick, "also use my other personal notes". The first part runs at its time on shared notes and the Automation folder. When the box is ticked, a second part is queued. It starts at the person's next unlock, with that session's key, and is given the first part's result. It is still a background run: it has no shared-write tools, and it uses the background sandbox, so the person's own question is not refused as busy.

**What an inbox item is sealed under.** A first part's result is sealed under the Automation key, so the server can write it with the person away. Whoever could read the Automation folder can read it, and the product has to say so. A second part's result has read other personal notes, so it is sealed under the person's own key and shows only while they are unlocked. Sealing it under the Automation key would move private text to where the server can read it unattended, which the design asks a confirmation for. A key rotation re-seals note revisions only (read: `packages/core/src/keys/user-keys.ts:260`), so plan 3 has to add these items to it.

**In plan 1 there is no Automation key.** A schedule's prompt and an answer drawn from shared notes are stored as shared notes are: readable to whoever holds the database, and in the app only to their owner. The page has to say so where a prompt is typed. From plan 2 a prompt is sealed under the Automation key.

## Recommended split

One plan for all of this would be larger than any of phase 5's. Three, each useful by itself:

1. **Schedules and the inbox.** Time triggers, background runs on organization and team notes, the inbox, administrator controls, removal. No private key is involved, so its mistakes cost least.
2. **The Automation folder.** Its key, moving a note in and out with a confirmation, the draft context card, and background runs that read it. This meets "a morning brief runs with the user signed out and reads nothing outside its allowed set".
3. **Finish on next unlock.** The queued second part.

The standalone scheduler joins plan 5.6b or follows it.

## For the owner, before plan 1 is written

Each has a recommendation. Approving the list as it stands is enough.

1. **Three plans in the order above**, with standalone after 5.6b.
2. **Time triggers only** in the first plan. The phase's goal speaks of "a real event", and this puts that off.
3. **An inbox stores answers in the database.** This departs from the decision of 2026-12-04 that nothing of a conversation is written to the database or a backup. It covers the schedule's prompt and the final answer, never the run's steps. In plan 1 both are readable to whoever holds the database, as shared notes are, and in the app only to their owner. The person can delete an answer, and it goes after 30 days.
4. **Background runs are off by default**, by a deploy-time switch, with a shortest interval (one day) and a number of schedules for each person (five). When on, every member may schedule. Choosing who may, by role or by person, waits until somebody asks for it.
5. **A separate monthly limit for background runs**, inside the person's own limit, so a schedule cannot use up what they need for their own questions. An administrator sets it beside the limits of today, and there is none until one is set, as with those.
6. **Automation runs need the personal-notes switch and the notice.** The folder's text goes to the model as any personal note's does, so the decision of 2026-12-04 covers it.
7. **No team or organization schedules** in the first plan.
8. **The person ticks "also use my other personal notes" when they make the schedule.** The design says any part that needs other personal notes is queued. The model cannot tell which part that is, so the tick decides.
9. **What an inbox item is sealed under**, from plan 2: the Automation key for a first part's answer, the person's own key for a second part's.

## To prototype before the plan is final

- A background run on its own sandbox beside the same person's open conversation, on the local sandbox and on OpenShell in CI. `runtime.start` names the sandbox by the user id, and the pool keeps `people` and `stopping` by user id too, so both need a second key (finding 3).
- Two ticks and a restart in the middle of a claim, on both engines: one run, never two.
- A run whose person is removed between the claim and the model's first request.
