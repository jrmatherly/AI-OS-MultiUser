# Phase 5: Assistant (skeleton)

**Status:** Umbrella for phase 5. Plans 1 to 5 and 6a are built. Plan 6b is planned (`2026-12-30-phase-5-mac-assistant.md`) and built but for the owner's run of a signed app (its Task 7, Steps 5 and 6). Its Task 8, a gateway of the person's own, is proposed. The owner split plan 6 in two on 2026-12-25, Kubernetes first and the Mac after it. This is not an implementation plan.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant". What is open is there, under "Open and unverified".
**Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`.
**Operator's guide:** `deploy/README.md`, "The assistant".

The owner chose the six plans and their order on 2026-12-04.

| # | Plan | State |
|---|---|---|
| 1 | Session core: the sandbox interface, OpenShell, the Agent SDK per person, note tools, audit, a streaming API | Built 2026-12-04. `completed/2026-12-04-phase-5-session-core.md` |
| 2 | Leak-prevention rules, and the phase's "planted instruction" proof | Built 2026-12-04. `completed/2026-12-04-phase-5-leak-rules.md` |
| 3 | Chat in the web UI and the desktop app's connect mode | Built 2026-12-05. `completed/2026-12-04-phase-5-chat.md` |
| 4 | Skills: three skills for the assistant, an owner's approval, pinned versions, the network record | Built 2026-12-05. `completed/2026-12-05-phase-5-skills.md` |
| 5 | Budgets and usage: the server's meter, which holds the model key | Built 2026-12-06. `completed/2026-12-05-phase-5-budgets.md` |
| 6a | Deployment on Kubernetes: OpenShell beside the chart, the sandbox image, other model sources | Built 2026-12-26. `completed/2026-12-25-phase-5-kubernetes-assistant.md` |
| 6b | Deployment on the Mac: the standalone install and the person's own key | Built 2026-12-30, on the macOS sandbox, hidden. Next: a gateway of the person's own (Task 8, proposed), then the owner's run of a signed app. `2026-12-30-phase-5-mac-assistant.md` |

## Goal

Staff open the web UI or desktop app and work with a built-in assistant that runs the kit's skills, with nothing for them to set up.

## Named for the phase and not built

- Everything in plan 6's skeleton.
- The kit's audit and level-up skills in the assistant. The owner put them later, and link and 3d-brain are not shipped (2026-12-05).
- A shell for skills, with the rule that a skill's shell command gets no network: `later-not-yet-scheduled.skeleton.md`.
- The confirmation for a write into the Automation folder. Phase 6's plan 2 builds it with the folder: the assistant has no tool that puts a note in, and its change to a note already there asks and says where the note is (`a change to a folder note says in its approval that it is one` in `apps/server/src/assistant/turn.test.ts`).

## Done when

- A planted instruction in a team note cannot move a personal note to a shared scope or to the network. Tested by `apps/server/src/assistant/leak.test.ts` and `apps/web/e2e/assistant.spec.ts`, with the model faked and a local process for the sandbox.
- A help desk user with no setup gets a useful answer on first use. Shown only as far as a faked model can show it.
- A user's spending stops at their limit. Tested in `turn.test.ts`, `assistant.test.ts` and `assistant.spec.ts`, and on a real sandbox. No real bill has been compared.
