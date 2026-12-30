# Phase 6: Cadence (skeleton)

**Status:** Skeleton. Plan 1 of three, schedules and the inbox, was built on 2026-12-26: `completed/2026-12-26-phase-6-schedules.md`. Plan 2, the Automation folder with the draft context card, was built on 2026-12-27: `completed/2026-12-26-phase-6-automation-folder.md`. Plan 3, finish on unlock, was built on 2026-12-29: `completed/2026-12-29-phase-6-finish-on-unlock.md`. What is left of the phase is the events and the desktop's own scheduler. This page records what the plans build and what is already decided. It is not an implementation plan.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, section "Scheduled and background runs".
**Research so far:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Encrypting the personal space", and `docs/superpowers/research/phase-6/cadence.md`, which answers "To research before planning" from the code, two prototypes and other products' pages, and lists what the owner chose on 2026-12-26.
**Depends on:** Phase 5.

## Goal

The kit's own test of success: while a person is away from their desk, the system observes a real event and produces an output that is faster and more accurate than they would produce themselves.

## What will be built

- **Built in plan 1.** Schedules: a person sets a prompt to run daily, on chosen weekdays or weekly. A skill cannot be scheduled.
- **Built in plan 1.** A private list of answers for each person, in the app, with a mail that says one has come.
- Event triggers, where a run starts in response to something happening. Put off by the owner on 2026-12-26: time only at first.
- **Built in plan 2.** The Automation folder: a part of each person's personal space that scheduled runs can read without the person being signed in.
  - It starts empty. The person chooses what goes in.
  - It has its own key, stored twice: wrapped by a server secret that is kept out of the database, for runs, and sealed under the person's own key, for their pages.
  - It is visually distinct. Moving a note in or out asks for confirmation and names who can then read it.
  - Creating a first schedule offers a draft context card of priorities and preferences to edit and save there.
- **Built in plan 3.** Finish on unlock. A run does everything it can with organization, team and Automation-folder knowledge straight away. For a schedule whose owner ticked a box, that answer can be finished after they unlock: one click starts a second part that reads their other personal notes and writes a new answer beside the first, sealed under their own key.
- In standalone mode, the app's own scheduler runs while the computer is awake, with one catch-up run on wake. After plan 5.6b.
- **Built in plan 1.** Controls for administrators: a monthly limit and a limit for one run, how long answers are kept, a switch that stops every schedule, and a list with no prompt or answer in it.

## Already decided

- Unlocking makes the waiting part ready, and one click starts it (the owner, 2026-12-26).
- An opt-in Automation folder per user. Everything else in the personal space is read only while the user is unlocked.
- Finish on next unlock is the first version. "Keep unlocked" and "approve from phone" are named later options, not commitments.
- Giving a connection or a schedule a standing key to all of someone's personal notes is rejected. A stolen token would then be the data itself.
- The Automation folder follows the deployment's recovery setting.
- The tier column for the Automation folder already exists from phase 1.

**Rules for any background run that reads private content.** Nobody is present to confirm its actions.

- No network access beyond the model.
- No writes to organization or team scopes.
- It delivers only to that user's private inbox.
- Team membership is checked when each run starts, not when the schedule was created.
- Deprovisioning a user deletes their schedules and the server's copy of their Automation key at once. Their own copy goes with their notes, when an administrator purges them (the owner, 2026-12-26).

## Known from research

- Microsoft and Apple make the same kind of split in their own encrypted products: a top tier out of reach of background services, with features lost on it (reported).
- Someone holding both a database backup and the server secret can read Automation folders. The product says so where the folder is introduced.
- A desktop app cannot run while the laptop sleeps, on either operating system. Windows machines with modern standby stop desktop apps (reported).
- A background run that reads private notes and shared notes and can write or reach the network can be turned against its user by a planted instruction. The rules above exist to prevent that.

## Done when

- A morning brief runs with the user signed out and reads nothing outside its allowed set. Plan 1 does this for organization and team notes, and plan 2 for the Automation folder.
- A run that needs other personal notes answers without them at its time, and one click after the user unlocks finishes it. Plan 3 does this. As first written the line said that it completes within a moment of the unlock. The owner chose the click on 2026-12-26.
- A removed member's schedules never run again. Plan 1 does this.

## To research before planning

Plan 1 and `../research/phase-6/cadence.md` answered the scheduler, the inbox and team schedules (there are none). Plan 3 answered the split of a run in two. These lines are the original list. Still open are the events and the connections to outside systems.

- Which events can trigger a run, and where they come from. The kit's "Connections" idea, a registry of the systems it can reach, has no multi-user design yet.
- How connections to outside systems work for many users: whose credentials, held where, and visible to which scope.
- The scheduler itself: where jobs are stored, what happens on a missed run, and how runs are spread out.
- What the private inbox is: a list in the app, an email, a notification, or all three.
- How a run is split into the part that can proceed and the part that must wait.
- Whether team-level and organization-level schedules exist, and who owns their output.
- Catch-up behaviour in standalone mode, and whether the app should stay running in the background.
