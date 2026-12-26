# Phase 6: Cadence (skeleton)

**Status:** Skeleton. This records what the phase builds and what is already decided. It is not an implementation plan. Research and a full plan come in a later session, before any of this is built.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, section "Scheduled and background runs".
**Research so far:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Encrypting the personal space", and `docs/superpowers/research/phase-6/cadence.md`, which answers "To research before planning" from the code, two prototypes and other products' pages, and lists what the owner chose on 2026-12-26. Plan 1 of three is written: `2026-12-26-phase-6-schedules.md`.
**Depends on:** Phase 5.

## Goal

The kit's own test of success: while a person is away from their desk, the system observes a real event and produces an output that is faster and more accurate than they would produce themselves.

## What will be built

- Schedules: a person sets a skill or prompt to run at a time or on a repeat, such as a morning brief or a weekly review.
- Event triggers, where a run starts in response to something happening. Which events is open.
- A private inbox per user where background runs deliver their output.
- **The Automation folder.** A part of each person's personal space that scheduled runs can read without the person being signed in.
  - It starts empty. The person chooses what goes in.
  - It has its own key, wrapped by a server secret that is kept out of the database.
  - It is visually distinct. Moving a note in or out asks for confirmation and names who can then read it.
  - Creating a first schedule offers a draft context card of priorities and preferences to edit and save there.
- **Finish on next unlock.** A run does everything it can with organization, team and Automation-folder knowledge straight away. Any part that needs other personal notes is queued and completes when the person next unlocks.
- In standalone mode, the app's own scheduler runs while the computer is awake, with one catch-up run on wake.
- Controls for administrators: who may schedule, how often, and spending limits for unattended runs.

## Already decided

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
- Deprovisioning a user destroys their Automation key and their schedules.

## Known from research

- Microsoft and Apple make the same kind of split in their own encrypted products: a top tier out of reach of background services, with features lost on it (reported).
- Someone holding both a database backup and the server secret can read Automation folders. The product says so where the folder is introduced.
- A desktop app cannot run while the laptop sleeps, on either operating system. Windows machines with modern standby stop desktop apps (reported).
- A background run that reads private notes and shared notes and can write or reach the network can be turned against its user by a planted instruction. The rules above exist to prevent that.

## Done when

- A morning brief runs with the user signed out and reads nothing outside its allowed set.
- A run that needs other personal notes waits, and completes within a moment of the user unlocking.
- A removed member's schedules never run again.

## To research before planning

- Which events can trigger a run, and where they come from. The kit's "Connections" idea, a registry of the systems it can reach, has no multi-user design yet.
- How connections to outside systems work for many users: whose credentials, held where, and visible to which scope.
- The scheduler itself: where jobs are stored, what happens on a missed run, and how runs are spread out.
- What the private inbox is: a list in the app, an email, a notification, or all three.
- How a run is split into the part that can proceed and the part that must wait.
- Whether team-level and organization-level schedules exist, and who owns their output.
- Catch-up behaviour in standalone mode, and whether the app should stay running in the background.
