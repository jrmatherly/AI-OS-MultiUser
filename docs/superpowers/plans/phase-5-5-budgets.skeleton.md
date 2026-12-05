# Phase 5, plan 5: Budgets and usage (skeleton)

**Status:** Skeleton. It records what this plan builds, what is decided and what still needs research. It is not an implementation plan. The plan is written when its turn comes.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant" ("Spend").
**Umbrella:** `phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`.
**Depends on:** plan 1. Plan 3 for what a person sees at their limit.

## Goal

A person's spending stops at their limit, and an administrator can see who used what under the one organization key.

## What will be built

- Usage recorded per person and per run.
- A spending limit per person, with a default an administrator sets and may change for one person.
- Refusing a new run, and stopping a running one, when the limit is reached.
- An administrator's page of usage by person and by period.
- Audit events for a limit set, changed and reached.

## Already decided

- Per-user budgets and usage attribution are enforced at the key proxy (spec). See the first research item: the prototypes put that wording in question.

## Known from the prototypes

- The Agent SDK's final message for a run carries the turn count and a cost in dollars. One session reported 0.0197 dollars over four turns.
- That cost is the SDK's own estimate, made inside the sandboxed process. The server reads it from the session stream.
- OpenShell's proxy swaps the credential and enforces which host and binary may be reached. Nothing in the prototypes showed it counting tokens or money.

## What plan 3 leaves this plan

Plan 3 was built on 2026-12-05 (`completed/2026-12-04-phase-5-chat.md`). Each line is read from that plan or its code unless it says otherwise.

- **No state for "spending limit reached".** Plan 3 left it to this plan. A refusal to start a turn reaches the page as an HTTP code, and each code has a sentence in `apps/web/src/copy.ts`. A turn that ends early reaches it as an `error` event, whose codes are `MODEL`, `SANDBOX`, `STOPPED` and `TIMEOUT`. A limit needs one of each: a refusal code for a new question, and an ending for a run stopped at the limit. A code the page does not know shows "That did not work. Try again.".
- **A run nobody watches still spends.** A run goes on when its page is closed. It ends at its time limit, at 20 steps of the model, on a stop, and on a change of access. Each waiting approval pauses the clock for up to `ASSISTANT_APPROVAL_SECONDS`, twice that if the person pressed More time. A limit that only refuses the next turn does not stop such a run.
- **Where a turn's count is.** The `done` event carries `turns`, and each turn writes one `assistant.turn` audit row with counts and no text. Neither carries a cost today (read in `apps/server/src/assistant/turn.ts`).
- **Memory is a budget too.** Conversations are kept in the server's memory, at most 20 for each person and 2 MiB of events for each before it takes no further turn. That use is not measured.
- **The browser-test server** (`apps/server/src/testing/e2e-assistant.ts`) scripts the fake model. The first "Done when" line below needs the fake to report known usage, which it does not do today.

## To research before planning

- Where the limit is enforced. The spec says at the key proxy. OpenShell's proxy is the key proxy, and it is not known to meter spend. The choices are the server counting from the session stream and refusing the next turn, a metering proxy of our own in front of the model, or a gateway product. A count taken from the sandboxed process's own report is a number the sandbox could misstate.
- What the model provider reports that the server can trust: usage in each response, an administration or usage interface, a way to tag requests by person.
- Cost under a provider other than Anthropic's own interface, and under an organization's own gateway, where prices differ or are unknown.
- Whether the limit is in money, in tokens or in runs, and over what period.
- What happens to a run stopped mid-answer.

## Decisions the owner still has to make

- The unit and the period of a limit, and the default.
- Whether a person sees their own usage.
- The sentences a person reads at their limit.

## Done when

- A person at their limit is refused a new run, and a run in progress stops within one model turn of crossing it, tested with the fake model reporting known usage.
- An administrator's usage page matches the sum of the recorded runs.
