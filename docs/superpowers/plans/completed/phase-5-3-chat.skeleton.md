# Phase 5, plan 3: Chat (skeleton)

**Status:** Replaced. The plan this skeleton led to is `2026-12-04-phase-5-chat.md`, beside it in this folder. The owner approved it on 2026-12-05 and it was built the same day. This file is kept as the record of what was known before the plan was written. Three things below did not come out as written here:

- "The same page in the desktop app, in connect mode and in standalone mode." Standalone has no assistant until plan 6, so it has no Assistant entry.
- "A list of the person's past conversations" lists the conversations the person's sandbox still holds. The owner decided on 2026-12-04 that none is kept past its sandbox.
- "What a person sees when the assistant cannot run: no model key set" has no state of its own. A wrong key fails each answer with one sentence. "The spending limit reached" is plan 5's.

The two decisions under "Decisions the owner still has to make" are made, and are in the spec's table. The paths below are as they were when this file sat one folder up.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant", "Web UI", "Desktop app".
**Umbrella:** `phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`.
**Depends on:** plan 1 for the session API and its stream. Plan 2 for the approval protocol the screens show.

## Goal

A person opens the web UI or the desktop app and talks to the assistant, with nothing to set up. A help desk user gets a useful answer on first use.

## What will be built

- A chat page in the web UI: a message box, the assistant's answer as it streams, and the tool calls a run makes, shown plainly.
- The same page in the desktop app, in connect mode and in standalone mode.
- Approval screens for plan 2's rules: a diff for a write to a shared scope, and a confirmation for an action after personal content was read.
- A list of the person's past conversations, and opening one again.
- What a person sees when the assistant cannot run: no model key set, the sandbox not ready, the personal space locked, the spending limit reached (plan 5).
- Stopping a run.
- Accessibility to the standard the rest of the web UI holds, checked in a browser.

## Already decided

- Staff configure nothing. The organization's key is set once by an administrator (spec).
- Copy is the owner's. New sentences go through `/jstack:unslop` and are shown to him before they are built. Copy follows AGENTS.md "Voice" and `apps/web/src/copy.ts`.
- The vault window's code reaches no network (`.claude/rules/server.md`). The chat is not part of that window and never shows vault notes.

## Decided on 2026-12-04, with plan 2

From the spec's "Owner decisions" table and `completed/2026-12-04-phase-5-leak-rules.md`. Plan 2 was built on 2026-12-04, and this block was brought up to date with it the same day. The event's fields and the routes are read in `apps/server/src/assistant/turn.ts` and `apps/server/src/http/routes/assistant.ts` at `80c53ac`, and brought up to `590d41f` after the final review.

- **The record that a person was told.** Plan 2 makes the server refuse to start with `ASSISTANT_PERSONAL_NOTES=true`. This plan lifts that refusal, and only together with: a screen that tells the person where their text goes, a stored record per person that they were told, and a server check that reads no personal note for the assistant without it. The record is versioned by the model endpoint and the gateway, so a change asks the person again. It needs a migration.
- **The protocol.** `GET /api/assistant` answers `{ available, personalNotes }`. A turn asks for the personal tools with `personal: true` and gets them only when the deployment has them on and the request is secure. The turn's stream carries an `approval` event, and `POST /api/assistant/approvals/<id>` with `{ allow }` answers it: 204, or 404 for an id that is unknown, already settled or another person's. No answer within `seconds` is a refusal. A refused or expired change does not end the turn: a `tool` event with `ok: false` follows and the model goes on. The stream sends a comment line every 15 seconds, which a client must ignore.
- **What an approval event carries.** `id`, `tool` (`create_note`, `update_note` or `update_personal_note`), `scope`, `teamId` and `teamName` for a team note, `noteId` for a change, `path`, `title` and `after`, and `beforePath`, `beforeTitle` and `before`, which are `null` for a new note. Then `links`, `personal` and `seconds`. Every text field has characters that do not print already shown as `⟦U+XXXX⟧`. The server sends both sides of a change and draws no diff: the screen does.
- **The fields are safe only if drawn as sent.** The screen shows each text field as plain text. It never renders one as Markdown or HTML, never turns a `links` entry into something a person can click, and never trims, folds or decodes a field in a way that hides part of it. Plan 2's protection holds only then.
- **A space or tab inside a line is sent as it is.** `showHidden` marks only spaces and tabs that end a line. A pattern of spaces and tabs between words can carry text the person does not see, and a team member can read it back from the saved note (run by plan 2's final review: `showHidden("key: a \t \t  \t b")` returns its input). Whether `showHidden` should mark it, or this screen should draw whitespace so a tab and a run of spaces can be seen and counted, is the owner's decision. Until he makes it, the screen is the only place it can be closed.
- **What `links` holds.** Plan 2 reads it with `marked`, the parser the note page renders with, from the title and the body apart, so a title cannot hide the body's links. Three things follow for the screen:
  - A raw HTML tag in the note is listed whole, whether or not it carries an address. So a closing tag such as `</a>`, or `<br>`, appears as an entry. The screen may set such entries apart from addresses. It must not drop one, because no list of the attributes that can carry an address is complete.
  - An address with an HTML entity in it is listed as written, not decoded: `h&#116;tps://x.example/` is one entry. A browser would decode it to `https://x.example/`. The screen must not decode it silently. Showing the decoded form beside the listed one would help a reader, and is this plan's to decide.
  - There is no filter by scheme. A relative address such as `/other`, an image's address and a bare email address are all entries.
- **`teamName` can be missing on a team write.** The server reads a team's name only for a team the person is in, because the model chooses the id. The write tool would then refuse the write. The screen needs a way to show a team it cannot name.
- **`personal: false` on an approval** means no personal tool was used in that sandbox. It does not mean the run holds no private text, since a person can paste some. The screen's wording must not say otherwise.
- **A change to an existing personal note asks** as a shared write does, with scope `personal`. A new personal note does not ask.
- **Lock ends a run that has read personal notes.** The person sees the turn end with `STOPPED`. A team removal or a role change ends any run the same way. A session whose own personal space is locked cannot continue a conversation from a sandbox in which personal notes were read: it gets 409 while a run is active, and otherwise 410 for the old conversation and a fresh sandbox.
- **A turn can last longer than `ASSISTANT_TURN_SECONDS`.** Its clock stops while an approval waits.
- **How many approvals one run may raise** is not limited by plan 2. Decide here, once it can be seen on a screen.
- **Copy.** Plan 2's proposed sentences, none yet read by the owner, are listed in `docs/superpowers/research/phase-5/leak-rules.md`, "Sentences for the owner". The audit labels among them are on a screen already.

## Known from the prototypes

- A session answered in about 3.7 seconds over four turns on a warm sandbox. A sandbox took 1.3 seconds to start warm and 12 to 24 seconds cold.
- The Agent SDK emits the session as a stream of typed messages: an init message, assistant text and tool calls, tool results, and a final result with turn count and cost.

## To research before planning

- Streaming to the browser: server-sent events or a WebSocket, through the desktop app's custom scheme handler, which forwards to a socket and keeps cookies in the main process.
- Resuming after a reload or a dropped connection: where the conversation is stored, and whether the Agent SDK's own session files in the sandbox are the record or a copy on the server is.
- Whether conversations are personal content. If they are, they are encrypted like personal notes and readable only while unlocked, and a locked space cannot show history.
- Idle sandboxes: when one is stopped, and what the person sees on return. Each holds about 2 GiB.
- What a first-time person sees while a cold sandbox starts.
- How much of a tool call to show a non-technical person.

## Decisions the owner still has to make

- Every sentence on these screens.
- Whether conversation history is kept at all in the first release, and for how long.

## Done when

- A person with no setup signs in, asks a question about an organization note and gets an answer that cites it, in a browser test on both engines.
- A reload in the middle of an answer shows the answer, complete or still arriving.
- The approval screens pass plan 2's proof test when driven from the browser.
