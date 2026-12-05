# Phase 5, plan 3 (chat): research record

Written 2026-12-04 for `docs/superpowers/plans/completed/2026-12-04-phase-5-chat.md`, which was built on 2026-12-05. "The build" and "Read aloud" below were written then. Code was read at `682a999`. Each part says how it is known: read, ran, or reported by a research agent and not opened again.

## How this was gathered

- Two read-only agents read the server and the clients and reported with a file and line for each claim. The plan's "Checked for this plan" table carries those claims. The lead session opened these itself: the turn route, the pool's types and its `turn`, `main.ts`'s `buildDeps`, migration `0010_vault`, the server's build output, the notes route and the navigation.
- One agent ran the desktop stream experiment below.
- Two agents researched the two questions the owner then decided. Their reports are copied below as written. The lead session ran or opened the claims marked "lead".

## The desktop stream

Ran on 2026-12-04, Electron 45.5.0, the unpackaged app, hidden windows, through the app's own `app://` handler. The upstream was a Node `http` server in the test process: TCP for the https sender (`net.request`), a Unix socket for the socket sender. Command: `cd apps/desktop && pnpm run build && pnpm exec playwright test e2e/stream.spec.ts`.

| Case | https sender (connect mode) | socket sender (standalone) |
|---|---|---|
| An event stream reaches the page as it is written (events at 0, 2 and 4 s) | Pass. Chunks at 6, 2007 and 4013 ms | Pass. Chunks at 4, 2004 and 4006 ms |
| A page that stops reading closes the upstream | **Fail.** Nothing closed within 10 s | Pass. Closed 6 ms after the abort |
| 90 s of comment lines, then one event | Pass. Ended at 90025 ms | Pass. Ended at 90013 ms |

The cause of the failure: the page's abort cancels the body the handler returned, which destroys Electron's `IncomingMessage`, and that does not abort the `ClientRequest` (inferred from the fix working). The fix that was tried, then reverted for the plan's Task 1 to carry: in `httpsSender`'s `response` listener, abort the request when the response stream closes before its end. With it the upstream closed 1 ms after the abort, the other two cases still passed, and `vitest run src/transport` passed (26).

Not checked: a real reverse proxy or TLS upstream, an abort before the response headers arrive, a packaged build, and whether `request.signal` fires in the handler.

## Checks the lead session ran (2026-12-04)

- `showHidden("pаyment")` returns its input. So does a fullwidth letter. `showHidden("a  b\tc")` returns its input.
- `linksOf("text\n\n[u]: https://x.example/SECRET\n")` returns `[]`.
- `@anthropic-ai/claude-agent-sdk` is 0.3.334, and its `sdk.d.ts` declares `SessionStore` (alpha), `listSessions`, `getSessionMessages`, `forkSession`, `deleteSession` and `importSessionToStore`.
- `pool.ts:222-230`: at the sandbox cap the least recently used idle sandbox is dropped for a new person.
- `deploy/README.md:329`: a backup holds no personal note in readable form.

## The plan's review (2026-12-04)

Three reviewers read the draft: an attacker's reading (Fable), a fact-check against the code and the spec (Opus), and a check that each task can be built from its text (Sonnet). The lead session ran or opened each finding before acting on it.

Confirmed and taken into the plan:

- **Two changes could look the same.** `showHidden` does not escape its own bracket. Run on `main`: `showHidden("a\u200bb")` equals `showHidden("a\u27e6U+200B\u27e7b")`, and a space at a line's end equals its mark written out. Task 3 marks a literal U+27E6. This changes plan 2's server code, which the owner's whitespace decision said would stay, so it is put to him.
- **A stopped run never reports its approval as settled.** `push` drops events once a turn has ended (`turn.ts:144-148`), so a waiting approval would have stayed in the log with both sides. The log empties every waiting approval when a turn ends, and a change of access forgets the person's conversations.
- **A reader already attached kept receiving after the sandbox was marked.** The readable check runs before every entry.
- **A change to an existing personal note put its body in an approval before the sandbox was marked** (`turn.ts:217`, `:361-364`). The gate marks first.
- **The title and the path were outside the whitespace marks,** and a line break in a title passes `showHidden` (run). Both are marked, line breaks included.
- **The diff's fallback buried the marks.** The diff sets aside shared lines first and says when it could not compare.
- **"Links as text" covered Markdown links only.** By the reviewer's run against `renderMarkdown`, a raw anchor, a bare address, an email address and form elements survive the sanitizer. The option now works on the sanitized tree and forbids those elements. Not opened again by the lead.
- **The notice could be recorded for a destination the person was not shown.** The page sends the version it showed.
- **The notice would have read "sent to model".** `ASSISTANT_PROVIDER` is an OpenShell profile's name and defaults to `model`. The notice names the model and the gateway's host, and the choice is put to the owner.
- **The web has no component tests.** Its test config collects `.test.ts` only. The plan adds the pattern and a render helper.
- **The browser-test server had no database, seed, tag or way to read what the model was offered.** Task 6 names each.
- **Tool names.** The tools are `read_note` and `read_personal_note`, called as `mcp__notes__<name>`.
- **Tests that the detached run breaks** in `pool.test.ts`, `assistant.test.ts`, `turn.test.ts` and `leak.test.ts` are named in Tasks 4 and 5 by line.
- **The page task was too large.** It is split into the pure pieces, the approval and the page.

Tried by the attacker and found closed: an administrator resetting a password to read the log (a reset drops the sandbox, which forgets the log), bidirectional control characters (marked), a cross-site post to the notice or approval route (the origin check), another person answering an approval, and starting production with the test entry point (the image deletes `dist/testing`).

Written down and not closed: right-to-left letters and combining overlays are unmarked, a saved answer is not recorded as written by the assistant, a run nobody watches can hold a sandbox for 100 minutes, and the log's cap is checked only when a turn starts.

Not taken: a browser test of an approval's expiry. The server's test covers the expiry and a component test covers the sentence. A 30-second limit on the whole test server would have raced every other approval test.

### The second reading (2026-12-04)

A fourth reader (Opus) walked the rewritten plan against `pool.ts` and `turn.ts`. The lead session opened `pool.ts:190-218` and `turn.ts:305-327` to confirm the two findings that rest on them. The rest is the reader's reading of the code, not opened again.

- **A turn could be appended to a forgotten conversation.** The pool drops a person's sandbox inside `turn`, before its "gone" check (`pool.ts:195-214`), and a conversation whose first answer failed has no session id to be "gone". `start` now refuses a conversation the session may not read, and never appends to one forgotten during the call.
- **A failed sandbox start would have forgotten the conversation that should show the error,** because a `SANDBOX` outcome calls `drop` (`pool.ts:177-181`). A failed start now drops nothing.
- **An approval emptied at the end of a turn told no page.** The log now appends a `settled` entry for it.
- **The running flag could be cleared for the wrong turn,** because the pool frees the person before it writes the audit row. A turn is now over for the log at its `done` or `error` entry.
- **The tool counts were wrong.** The model is offered `DeferredToolPlaceholder` beside the tools, so six and eleven names.
- **Three tests could not be written as described,** and four route tests that the new design breaks were unnamed.
- Taken as improvements: the stream says when it has caught up, so the page can tell a replay from a live entry, and a signed-out session's readers are ended.

Checked by that reader and found to hold: the mark is set before any entry that can hold personal text, an approval is never emptied before the person's answer applies, each turn and each approval still writes one audit row, and every drop path forgets the log.

### The audit of Tasks 4 and 5 (2026-12-04)

The owner asked for an independent audit of the two server tasks. A reader that had seen no earlier review (Fable) wrote out the life of a person's record and of one conversation as a table of states and events, then looked for sequences that leak, hang or lose an entry. Its verdict was not to build Task 4 as written. The lead session checked its reasoning against `pool.ts` and `turn.ts` and agreed.

- **The sentence added by the second reading reopened a leak.** A reader "woken because its chat was forgotten first yields the entries already appended, under the same check". After a drop the person's record is gone, so the check passes for every session. A locked session that had stopped reading its stream would then be sent what was read from personal notes. The server waits on a slow reader (`@hono/node-server`, run by the auditor: with nobody reading, only the first write resolved), and the locked session can cause the drop itself with `DELETE /api/assistant/session`.
- **A conversation could outlive every sandbox.** A failed start removed the person's record and kept the conversation, and every sweep and eviction walks the records.
- **`ready` could not be built,** because nothing told the route where the log ended.
- **Twelve more existing tests broke** than the plan named, most of them in `pool.test.ts` because `pool.turn` changed its contract.
- **Stop did nothing while a sandbox was starting,** and a second turn started on seeing `done` could be refused as busy.

What was done. Three reviews had each found a case where the log and the pool disagreed about what still existed, and each fix added another message between them. So the premise was changed and not the messages: the log is now a field of the person's record in the pool. A drop removes it in the same step, with nothing to tell. `pool.turn` stays as the engine underneath with its contract and its 87 call sites in the tests unchanged, and the new `start` drives it. A reader that is ended yields nothing more, with one exception that carries no text: a `SANDBOX` event when the sandbox failed. A session whose role or teams differ from the sandbox's cannot read the log. The plan's Task 4 now states its rules one by one, each with the test that fails without it, and carries the auditor's table brought in line with the new design.

Not taken: the auditor's `sweep` for conversations with no record (none can exist now), and `pool.forget` for a conversation's session id (nothing observed it).

This redesign has itself been read by nobody but the lead session.

### The read of the redesign (2026-12-04)

The owner asked for one more independent read, of the redesigned Task 4 alone. A sixth reader (Opus) formed its own view from the plan and the code before it opened this record. Its verdict: build after seven changes. It ran nothing, and every finding is reasoned from the code. The lead session took all seven.

- **The test meant to prove the audit's leak closed could not fail.** It ended with a drop, and the readable check ends a follower after a drop anyway. The reader also found a second route to the same leak: a locked session's own `start` drops the marked sandbox and makes a fresh record, and a check that asks only whether the person "has a record" passes against the new one. Rule 3 now names the record the chat is on, and two tests replace the one.
- **Holding the last event contradicted the `SANDBOX` path,** where the pool drops the person before the events end. `SANDBOX` is no longer held, and the rule says where the one entry is given.
- **The split of `turn` left the hard part to the implementer.** The rule now names `begin`, its `resolve` hook and the lines each part is, and says `turn` stays `async`.
- **The order of `start`'s checks did not match the code,** which checks busy between its two drops.
- **Holding the last event until the audit row is written left a moment in which the person is free and the chat is still running.** `start` now refuses a chat that is still running.
- **The access-change test copied a test wired to another function** and changed a user other tests share.
- **One more broken test (`turn.test.ts:909`).** The repeated-id rule and its test are dropped: the scripted model cannot repeat an id, and nobody has shown the real process can.

Found sound by that reader: the prefix of `turn` has no `await`, so `start` can be synchronous. A locked session's `start` on a marked sandbox shows nothing old at any instant. The mark comes before any personal text. Another person reaches nothing. Sign-out reaches `stopSession`. The kit can call `revoke` in place of `stopRun` without breaking the five pool tests that follow an access change.

Its sketch of the split, on today's `pool.ts`. It is a sketch for the implementer to check their own against, not the specification:

```
begin(actor, input, resolve?)            // sync: pool.ts:191-247, no await anywhere
  if closed: throw SandboxError
  gone-key drop; if p?.run: throw Busy; key/mark drop
  conversation = resolve ? resolve(p) : input.conversation   // replaces the check at :209-214
  if !resolve && conversation && !p?.conversations.has(conversation): throw Gone
  mark join; cap eviction / FullError; people.set with chats: createChats(now)
  run = {...}; p.run = run; return {p, run, conversation}
rest(actor, input, {p, run})             // :248-259
  try sandbox = await p.sandbox
  catch e: if people.get(id)===p { people.delete(id); p.chats.fail() } ; throw e
  if run.abort.signal.aborted: release(p, run); throw SandboxError("Stopped while starting")
  return events(p, run, sandbox, actor, input)
async turn(actor, input): b = begin(actor, input); return rest(actor, input, b)
events finally: if outcome==="SANDBOX" && people.get(id)===p { p.chats.fail(); void drop(id,p) }
drop: if people.get(id)===p people.delete(id); p.chats.endAll(); ...as today
start(actor, {prompt, chat, personal})
  let c
  b = begin(actor, {...}, p => { if chat===undefined return undefined
        c = p?.chats.get(chat) ?? throw Gone; if c.running throw Busy
        if c.bytes >= MAX_CHAT_BYTES throw ChatFull; return c.session })
  c ??= b.p.chats.create(prompt)
  c.append({type:"prompt", text: prompt}); c.running = true; c.usedAt = now()
  void drive(actor, b, c, {prompt, personal, conversation: b.conversation, signal: b.run.abort.signal})
  return {chat: c.id}
async drive(actor, b, c, input)
  aborted = new Promise(r => b.run.abort.signal.addEventListener("abort", r, {once:true}))
  first = await Promise.race([rest(actor,input,b).then(it=>({it}), e=>({e})), aborted.then(()=>null)])
  if first===null: c.finish({type:"error",code:"STOPPED"}); return
  if "e" in first: return                      // rule 8 already done inside rest's catch
  let last
  for await (e of first.it)
    if e.type is "done" or a non-SANDBOX "error": last = e; continue
    if e.type==="settled": c.empty(e.id, e.outcome)
    c.append(e)
  if last?.type==="done": c.session = last.conversation
  if last: c.finish(last)   // settle open approvals, append last, running=false, wake all, one sync step
follow(actor, id, after, signal)
  p = people.get(actor.userId); if !readable(actor, p): throw Gone; c = p.chats.get(id) ?? throw Gone
  f = c.follower(actor.sessionId, after, signal); return {head: c.head, entries: gen()}
  gen: loop { if f.ended { if f.final yield f.final; return }
              if !readable(actor, p) return
              e = c.after(f.seq); if e { f.seq=e.seq; yield withTimeLeft(e); continue }
              if !c.running return; await wake-or-signal }
readable(actor, p) = people.get(actor.userId)===p && p.key===keyOf(actor) && (!p.mark.length || unlock.has(callerOf(actor)))
```

Not checked by anyone: no test or prototype of the redesign was run. Whether the audit sink can hang, which would leave a chat running. A `start` already in flight with the old actor when `revoke` lands runs on the kept sandbox, as `stopRun` allows today.

### Four more decisions (2026-12-04)

After the two rounds in `chat-answers.md`, the owner decided: an answer is built from the parser's tokens as React elements behind a guard; a link to a note in this app can be clicked under the narrow rule; a waiting approval is drawn outside the transcript; and an approval's time can be extended once. All four are in the spec's table and the plan.

What rests on a run and what does not. Run: the renderer, its guard, the 35 realistic and 19 hostile inputs, in jsdom and Chromium 159. Specified and not built: the note-link rule, the approval's region, the "More time" route. Not run: WebKit, Firefox, any screen reader.

The research also found three defects in the product as it is, outside this plan: the note page lets a member's note draw controls on another member's screen, right-to-left text is laid out left to right, and a wide table breaks one letter to a line at phone width.

## If history is ever stored

From the history report below, for whoever plans it: run one prototype first, which is writing a session's JSONL into a fresh sandbox through exec input and resuming by id, and the SDK's mirror frames reaching a store's `append` from the sandbox. Neither has been run. A stored conversation must be sealed as personal content, because text a person types is never marked. `aios_app` has no `DELETE`, the owner's standing decision is "no automatic retention period", and purge, key rotation and escrow recovery would each have to learn the table.

## The build

Built on 2026-12-05 on branch `phase-5-chat`, from `16014c4` to `c8e05ad` in 19 commits for Tasks 1 to 12, then Task 13's record. One agent built each task and another read its diff before the next task began. Six tasks went back after that read: 2, 4 and 8 for small points, and 7, 9 and 10 for a fault each (the entity decoder that set `innerHTML`, a countdown that More time did not restart, and a reload after More time that showed the full time). The plan carries each departure as a note beginning "Corrected after the build", and lists the build's calls under "Calls the build made".

### The whole suite

Run for Task 13 on 2026-12-05, at `c8e05ad`, on one Apple Silicon Mac, one suite at a time, after `pnpm -w turbo run build --filter=@aios/web --filter=@aios/server`. The browser was Chromium and the desktop app was the unpackaged Electron build. Nothing was downloaded.

How the engines are picked. The three unit suites ran once each with `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres`. With it set, `forEachEngine` registers every database test twice, on PGlite and on PostgreSQL, so one run covers both engines (read in `packages/core/src/testing/engines.ts`). Without it the PostgreSQL half would show as skipped, and it did not. The web's browser tests ran twice, once with no variable, which is PGlite, and once with `E2E_ENGINE=postgres` and `E2E_PG_URL` set (read in `apps/web/e2e/engine.ts`). The setup prints no engine, so the second run's engine is known from the variables only. The desktop's browser tests have one engine: its own servers run on PGlite.

| Suite | Command | Result |
|---|---|---|
| Core | `pnpm --filter @aios/core test` | 30 files. 690 passed, 3 skipped |
| Server | `RTK_DISABLED=1 pnpm --filter @aios/server test` | 50 files passed, 1 skipped. 2,093 passed, 16 skipped. 198 s |
| Web, unit | `pnpm --filter @aios/web test` | 27 files. 266 passed |
| Desktop, unit | `pnpm --filter @aios/desktop test` | 24 files. 297 passed |
| Web, browser, PGlite | `pnpm exec playwright test` from `apps/web` | 217 tests. 197 passed, 3 failed, 17 skipped. By project: `main` 111 passed, 3 failed and 17 skipped, `assistant` 50 passed, `bootstrap` 1, `escrow` 35 |
| Web, browser, PostgreSQL | the same, with `E2E_ENGINE=postgres E2E_PG_URL=…` | 217 tests. 200 passed, 17 skipped, none failed. By project: `main` 114 passed and 17 skipped, `assistant` 50, `bootstrap` 1, `escrow` 35 |
| Desktop, browser | `pnpm run build && pnpm exec playwright test` from `apps/desktop` | 117 tests. 116 passed, 1 skipped, the test of a packaged build. `assistant.spec.ts` 3 and `stream.spec.ts` 4 are among them. 3.4 minutes |

The skips were not opened for this record. The server's 16 and its one skipped file are the same count as plan 2's record (`leak-rules.md`, "The build"), and core's 3 are the PostgreSQL-only cases of `escrow.test.ts` (from Task 2's report). The 17 browser skips were there before this branch (from Task 10's report). No unit test timed out in this run. `dump.test.ts` on PGlite timed out at 5 seconds once during the build under a whole core run, and passed alone (from Task 8's report).

The three failures, all in `apps/web/e2e/admin.spec.ts`, on PGlite:

- `a team name already in use is refused in words`: no alert appeared after "Create team" for the name `t1`.
- `the administration pages have no accessibility violations at 1366` and `at 390`: axe reported `landmark-unique` on the Teams page, two regions both named `t1`.

Run again alone on PGlite straight after, `pnpm exec playwright test e2e/admin.spec.ts --project=main`, the file passed 21 of 21. On PostgreSQL the same three passed in the whole run. So the three fail under some timings and not others.

The cause, read and not shown by a run of its own. The Teams page refuses a name already in use by looking in the list it has loaded: `directory?.teams.some(same)` in `apps/web/src/pages/Teams.tsx:32`. Before the list arrives `directory` is undefined, the check passes, and the server makes a second team of that name, because Better Auth accepts one. The test presses the button as soon as the heading shows. The two axe failures are that second `t1`, which the first failure left in the database: axe named two regions with the name `t1`. So the three are one fault, and it is the page's as much as the test's: a person who presses fast gets the duplicate too. This branch changed neither file (`git diff 16014c4 HEAD` on both is empty). The same three failed once in Task 6's first whole run of `main` and not in its second. Not fixed here: Task 13 is the record.

Fixed before merge: the same three failed in PR #45's browser job on PGlite, so Create now stays disabled until the list of teams has loaded (`Teams.tsx`). `admin.spec.ts` then passed 21 of 21 here on PGlite. The race could not be made to fail on demand before the fix.

Not run here:

- The Windows desktop tests. They run in CI, and this branch is not pushed.
- Job `assistant-sandbox`, the only one with a real sandbox. Every sandbox in this build was a local process started by the server's test entry point.
- Firefox and WebKit.
- A real model.
- Any proxy. See the next part.

### The proxies

Read on 2026-12-05 for the plan's Task 13. Nothing was run through a proxy: no Caddy, nginx or Traefik was on the build machine (`command -v` found none, and OrbStack held no image of one), the Podman machine was stopped and was left so, and nothing was fetched.

- `deploy/Caddyfile` has one `reverse_proxy app:8787` with a `header_up` line and nothing else: no `flush_interval`, no transport timeout, no response buffer and no `encode` (read).
- Caddy's `reverse_proxy` page says of `flush_interval` that it "is ignored and responses are flushed immediately to the client" for a response with `Content-Type: text/event-stream`, and gives the transport's `read_timeout`, `write_timeout` and `response_header_timeout` as "No timeout" by default (read at caddyserver.com, 2026-12-05).
- The events route answers through Hono's `streamSSE`, which sets `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Transfer-Encoding: chunked` and `Connection: keep-alive` (read in `hono@4.13.23`, `dist/helper/streaming/sse.js`). It sends no `X-Accel-Buffering`. A comment line goes out every 15 seconds (`KEEP_ALIVE_MS` in `apps/server/src/http/routes/assistant.ts`).
- `deploy/chart/templates/ingress.yaml` is a plain Ingress with the operator's `ingress.annotations` and class, and sets nothing about buffering or time (read). `deploy/KUBERNETES.md` says Traefik's timeouts were not run.
- Traefik's entry point page gives `respondingTimeouts.writeTimeout` as 0, `readTimeout` as 60 s for "reading the entire request, including the body", and `idleTimeout` as 180 s for an idle keep-alive connection. Its Buffering middleware page says the middleware "reads the complete request body and the complete response body", and that turning its response buffering off is needed for server-sent events (read at doc.traefik.io, the v3.8 pages, 2026-12-05). The chart attaches no middleware. That Traefik with no such middleware passes a stream through as it is written is inferred from those two pages, which do not say so in as many words.
- nginx's proxy module page gives `proxy_buffering on` and `proxy_read_timeout 60s` as defaults, the timeout counted "between two successive read operations", and says an `X-Accel-Buffering` response header of `no` turns buffering off for a response (read at nginx.org, 2026-12-05).
- ingress-nginx's annotations page says "By default proxy buffering is disabled in the NGINX config" (read, 2026-12-05). It gives no default for its read timeout.

What follows for an operator is in `deploy/README.md`, "A proxy and the answer stream". In short: this stack's Caddy and a chart behind Traefik or ingress-nginx should need no setting, and a plain nginx needs `proxy_buffering off` on `/api/assistant/chats/`. All of it is inferred. Corrected after the final review: the server now sends `X-Accel-Buffering: no` on the events route, so a default nginx needs no setting for it. What would settle it: one answer with a 30-second gap read through each, with the time of each chunk recorded as `apps/desktop/e2e/stream.spec.ts` records them.

One thing was not decided here and is the next plan's or the final review's: whether the server should send `X-Accel-Buffering: no` on the events route, so that a default nginx needs no setting. The final review asked for it (M2), and the fix wave after it added it, with the test `the stream asks a proxy not to buffer it` in `apps/server/src/http/routes/assistant.test.ts`.

## Read aloud

Not done. The plan's Task 12, Step 5, asks a person to read three screens once with VoiceOver and write here what was heard. Agents built the task, and an agent cannot listen to a screen reader. This is the owner's check.

What to read, and what to listen for:

1. **The transcript while an answer arrives.** Whether each tool line and the answer are announced once and in order, and whether "You" and "Assistant" are heard as headings. The transcript is `role="log"` with `aria-live="polite"`.
2. **An approval with a tab and a gap of spaces in an added line.** The marks' glyphs are hidden from a screen reader on purpose, so the only spoken sign of them is the sentence "This change adds … tabs and … gaps of two or more spaces". Whether that sentence is heard before the lines it is about, and whether the added and removed lines can be told apart by ear: the page gives each a `+` or `-` as text.
3. **The notice.** Whether the host and the operator's line are read whole.

What stands in for it today: axe found no violation on the page, on an approval and on the notice, in Chromium (`the assistant page has no accessibility violations`, `the approval has no accessibility violations` and `the notice has no accessibility violations` in `apps/web/e2e/assistant.spec.ts`). axe checks structure and names. It does not say how a screen sounds.

---

## How long an assistant conversation is kept: research for the owner's decision

Date: 2026-12-04. Repo: `/Users/jason/dev/AI-OS-MutliUser`, `main` at `682a999`. Nothing in the repo was changed and no test suite was run.

Goal: the owner decides how long a conversation is kept in the first release of the chat screen. This report gives the issues, risks, gaps and opportunities of each option, with sources, and one recommendation.

Labels used on every finding. **Read**: I opened the file or page. **Ran**: I ran a command and report its output. **Inferred**: reasoned from what was read, not run. **Agent**: a research agent reported it and I did not open the source myself. Web pages were read on 2026-12-04.

### Summary

- The recommendation is option 1, memory only, with three small additions: the screen says when a conversation will be forgotten, a person can save an answer or a conversation into a personal note of their own, and a person can end a conversation.
- The main reason: it is the only option under which the product's statement "a backup holds no personal note in readable form" (`deploy/README.md:329`, `:531`) stays true with nothing new to prove. Every stored option adds either a readable copy of what a person typed, or six existing key operations that must each learn about a new table.
- The largest new fact: the Agent SDK has a supported, documented way to keep a transcript outside the sandbox and resume it elsewhere (`SessionStore`, alpha in 0.3.334). Its write half works with this product's sandbox after one setting. Its read half does not work as shipped with a process that runs in a remote sandbox. The server would have to write the transcript file into the new sandbox itself. That step is unproven and needs a prototype before option 2, or the in-memory variant 1b, is planned.
- The largest cost of option 1 is not the 10 idle minutes. It is the cap of 4 sandboxes: a fifth person's first message ends the longest-idle person's conversations at once (`pool.ts:222-230`).

### The options against the criteria

Options 1 to 3 are the owner's. 1b, 4 and 5 are added because the facts support them.

| | 1. Memory only | 1b. Memory only, outlives the sandbox | 2. Stored, encrypted as personal content | 3. Clear when unmarked, else memory | 4. Browser only | 5. Keep the sandbox's disk (stop, not delete) |
|---|---|---|---|---|---|---|
| Anti-goal 2 (administrator cannot read a personal space through the app, an impersonated session, the database or a backup) | Holds. Nothing at rest | Holds at rest. Server memory holds text longer, so marked conversations must be dropped when the key goes | Holds for content if every key operation is extended correctly. Metadata is visible | Broken for text a person types or pastes. See D | Holds on the server. Readable text rests on the device | Broken. The transcript rests in the clear on the host's disk. See B |
| Anti-goal 3 (planted instruction moves private notes) | Unchanged | The mark and the access key must travel with the conversation | Same as 1b, and stored at rest | Same as 1b | Unchanged | The mark must outlive the pool's memory |
| Anti-goal 1 (setup staff will not do) | Holds | Holds | At risk: a person with no personal space has no key. See C | Holds | Holds | Holds |
| Done when: reload mid-answer shows the answer | Met, with a buffer and a re-attach route (needed by every option) | Met | Met, same buffer still needed | Met, same buffer | Not met by itself: the run must go on server-side | Not met by itself |
| "A list of past conversations, and opening one again" | Thin. Only the live sandbox's. Gone on idle stop, eviction, role or team change, lock (if marked), restart | Better. Gone on restart, lock (if marked), a time limit | Full, while unlocked. Hidden while locked | Full for unmarked, thin for marked | Display only on that device. Cannot continue | Full until delete |
| Build size (inferred) | Small: buffer, two read routes, no abort on disconnect | Medium: 1 plus a store adapter, hydrate into a sandbox, mark carried over. Needs a prototype | Large: 1b plus a migration, row policies, grants, purge, rotation, recovery, export, retention, locked and no-key behaviour | Medium to large: 1b plus a table, plus the marked and unmarked split on screen | Small to medium, but a second store of private text on devices | Small in code, large in what must then be said in the deployment guide |
| What a person experiences | Conversations vanish after 10 idle minutes or when others need the sandbox. Must be told | Conversations last the working day in practice, vanish on a deploy | History like other assistants, but only while unlocked (key idle limit 900 s) | History for most chats. A chat that touched personal notes behaves differently, which needs explaining | History on one device only | History, at the cost of the product's main privacy claim |
| What an administrator can read | Nothing at rest. A password reset stops the sandbox first (`auth.ts:397`, `pool.ts:319-321`) | Same as 1 | Ciphertext, sizes, times, message counts | Every unmarked conversation in full, through the database or a password reset | Nothing on the server | Every transcript, as host or cluster administrator |
| What a backup holds | Nothing | Nothing | Ciphertext and metadata | Readable conversations | Nothing | Volume backups hold readable transcripts |

### Findings

#### A. The Agent SDK

Installed: `@anthropic-ai/claude-agent-sdk` 0.3.334, published 2026-12-01. Latest on npm is 0.3.337, published 2026-12-04 (ran: `npm view`). Types are in `node_modules/.pnpm/@anthropic-ai+claude-agent-sdk@0.3.334_*/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`, called `sdk.d.ts` below. Docs are the local cache of code.claude.com, last synced 2026-12-05 00:18 UTC by its git log (ran).

1. **Listing and reading.** `listSessions`, `getSessionInfo`, `getSessionMessages`, `renameSession`, `tagSession`, `deleteSession`, `forkSession`, `archiveSession` are exported (read: `sdk.d.ts:1205`, `:956`, `:986`, `:3680`, `:10849`, `:738`, `:916`, `:143`). Without a store they read JSONL files on the machine where the function runs. In this product those files are inside the sandbox, and the server's process cannot see them. So none of these functions works today from the server (inferred from `turn.ts:344-352`, where the process runs through `sandbox.spawn`).
2. **A pluggable store exists.** `Options.sessionStore` takes a `SessionStore` with `append` and `load`, and optional `listSessions`, `listSessionSummaries`, `delete`, `listSubkeys` (read: `sdk.d.ts:1973-1984`, `:7519-7611`). It is marked `@alpha`. The docs page is "Persist sessions to external storage", https://code.claude.com/docs/en/agent-sdk/session-storage (read). The hosting page names it as required for a sandbox that stops when idle: "Shutting a container down without a `SessionStore` configured loses the transcript with it" (read: https://code.claude.com/docs/en/agent-sdk/hosting, "Hybrid sessions"). An `InMemorySessionStore` ships in the package (read: `sdk.d.ts:1136`). Reference adapters for S3, Redis and Postgres are in the SDK's GitHub repository, with a conformance suite (read: the docs page. I did not open the repository).
3. **The write half fits this product, after one setting.** The process in the sandbox writes its JSONL first, then sends `transcript_mirror` frames over its output stream, and the SDK in the server calls `append` (read: `sdk.mjs`, the `transcript_mirror` branch, and the docs' "Dual-write architecture"). The frames travel over the same stream as everything else, so they cross the sandbox boundary. The SDK maps each frame's file path to a key by comparing it with the parent's `CLAUDE_CONFIG_DIR`, and drops frames that do not match, with a warning written for exactly this case: "sessionStore with custom spawnClaudeCodeProcess: ensure the subprocess CLAUDE_CONFIG_DIR matches the parent" (read: `sdk.mjs`). Today `turn.ts:351` passes `env: {}`, so the parent would compare against the server's own home folder and drop every frame. Passing `CLAUDE_CONFIG_DIR=/sandbox/.claude` in both `options.env` and the sandbox's env should make them match (inferred, not run).
4. **The read half does not fit as shipped.** On `resume` with a store, the SDK calls `load` in the server's process, writes the transcript into a temporary folder on the server's own disk, and points the child's `CLAUDE_CONFIG_DIR` at it (read: `sdk.mjs`, function `Hee`; docs, "Resume from the store"). A process in a sandbox cannot see that folder, and `turn.ts` does not pass `options.env` to the sandbox. Two more costs: that temporary folder is a readable transcript on the server's disk for the length of the turn, and the SDK copies the server's own Claude credentials and settings files into it if they exist (read: same function).
5. **The supported way around it.** The docs give two ways to resume on another host: a store, or "Move the session file", restoring `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` before calling `resume` (read: https://code.claude.com/docs/en/agent-sdk/sessions, "Resume across hosts"). When a store's `load` returns `null`, the SDK passes the id through and the process resumes its local file (read: docs, "Resume from the store"). So the server can keep the entries itself, write them into the new sandbox at `/sandbox/.claude/projects/-sandbox/<id>.jsonl` through `sandbox.spawn` with input on stdin, and resume with the same id. The working folder must be the same, which it is (`/sandbox`). This is inferred and has not been run. What the server would hold: the ordered list of JSONL entries per conversation, which are opaque JSON, plus the mark and the access key (see C and G).
6. **What a transcript contains.** Every prompt, every answer and every tool result, so the full text of each note the assistant read, shared or personal (inferred from the entry description at `sdk.d.ts:7613-7630` and `session-core.md` step 6, which saw the first tool result carried into the resumed call). It is larger and more sensitive than what the screen shows.
7. **Compaction.** `getSessionMessages` returns the chain after compaction, so a long conversation can return 18 messages from 503 stored entries (read: docs, "getSessionMessages returns the post-compaction chain"). A history screen should be drawn from the server's own event buffer, not from this function.
8. **Forking and partial resume.** `forkSession` copies a transcript under a new id with rewritten ids. `resumeSessionAt` resumes up to a message (read: `sdk.d.ts:916-945`, `:2281-2287`). Neither is needed for the first release.
9. **Retention settings.** `cleanupPeriodDays` (default 30, minimum 1) sweeps local transcripts. `persistSession: false` writes none and cannot be combined with a store (read: `sdk.d.ts:7733-7736`, `:1965-1972`). With a store, "The SDK never deletes from your store on its own. Retention is the adapter's responsibility" (read: docs, "Retention"). Neither setting matters while a sandbox lives at most minutes.
10. **Reliability of the mirror.** A failed `append` is retried twice, then the batch is dropped and a `mirror_error` message is emitted (read: `sdk.d.ts:6149-6163`). A stored conversation can therefore have a hole. A resumed turn makes no title side call (read: `session-core.md` step 6).
11. **Recent changes that bear on this.** The docs name three: 0.3.222 (2026-08-04) copies user settings into the resume folder, 0.3.232 (2026-08-13) strips one more settings key, 0.3.234 (2026-08-17) adds `CLAUDE_CODE_PROJECT_DIR_NAME` to name the project key (read: the session-storage page; dates ran from npm). The interface is still `@alpha` at 0.3.334. I did not read the release notes of 0.3.335 to 0.3.337.

#### B. OpenShell 0.1.11

From an agent that read the installed SDK and a clone of tag `v0.1.11` in a scratch folder that was not kept. I checked the lines marked "read" myself.

1. **Today nothing survives.** `stop()` is a delete, and `start()` deletes any sandbox of the same name first (read: `apps/server/src/assistant/openshell.ts:93-97`, `:150-152`).
2. **No file-transfer call.** The SDK's README says: "There is no file-transfer RPC... For small payloads, `exec`/`execStream` with `stdin` covers it" (read: `@ai-openshell/sdk` `README.md:344`). The repo's sentence about this is in `docs/superpowers/plans/phase-5-assistant.skeleton.md:69`, not in the design spec (read). The CLI's piped input is capped at 4 MiB (agent: OpenShell `docs/how-it-works/sandboxes/overview.mdx:335-338`). The limit on `execInteractive` input was not found.
3. **A real stop exists.** `client.raw.stopSandbox` is "Stop a sandbox while retaining its persistent state" and `startSandbox` starts it again (read: `dist/gen/openshell_pb.d.ts:10313`, `:10323`). The curated client does not wrap them. Suspend returns `unimplemented` on all four drivers (agent).
4. **Where the disk rests.** VM driver: a plain file `<state-dir>/sandboxes/<id>/overlay.ext4` (read: OpenShell `crates/openshell-driver-vm/README.md:243`). Kubernetes: a volume claim per sandbox, called "a stopgap persistence model" by its own README (read: `crates/openshell-driver-kubernetes/README.md:306-308`). Docker: the container's writable layer or a named volume (agent). No encryption at rest for sandbox disks was found (agent, by search).
5. **What follows for option 5.** A stopped sandbox would keep its transcript, readable by whoever administers the host, the cluster or the volume backend, and by any backup of that storage. That is the "database or a backup" case of anti-goal 2 for anything a person typed or any personal note the assistant read (inferred). It also needs the mark to outlive the pool's memory. Option 5 is not recommended.
6. **No snapshot feature** at 0.1.11. Volumes that outlive a sandbox exist through per-driver configuration that is off by default (agent).

#### C. Option 2: the encryption fit

1. **How notes are sealed.** AES-256-GCM with a fresh 12-byte nonce, the payload as JSON, and associated data `ownerId\nnoteId\nrevision` (read: `packages/core/src/crypto/aead.ts:30-42`, `:68-78`, `:93-99`). A conversation's ciphertext would need its own associated data with a distinguishing tag, so a message cannot be swapped for a note revision under the same key (inferred).
2. **Key lifetime.** The key is held per session, in memory, and expires after `PERSONAL_IDLE_SECONDS`, default 900, maximum 3,600 (read: `packages/core/src/config/config.ts:84`, `keys/unlock-store.ts:52-60`). Each `get` refreshes the idle time (`unlock-store.ts:77-83`). So saving each message would keep a chatting person's space unlocked for as long as they chat. A locked session can read nothing.
3. **A person with no personal space.** The plan's goal is "A help desk user gets a useful answer on first use" with "nothing to set up" (read: `phase-5-3-chat.skeleton.md:11`). Such a person has no key (`hasUserKey`, `user-keys.ts:440`). Option 2 then has three choices: require a passphrase before the first chat, which works against anti-goal 1; keep that person memory only, which makes two behaviours to build, test and explain; or store their chats in the clear, which is option 3.
4. **A run that outlives the key.** A run that has read only shared notes goes on after a lock (read: spec, owner decisions, "Lock and a running turn"). Its answer then arrives with no key to seal it under. The server would hold it in memory until the next unlock or drop it (inferred).
5. **The table.** It needs forced row-level security, a policy, and an entry in the pinned grant list, or `catalogSuite` fails (read: `.claude/rules/server.md`, row 2). All access goes through `withUser`. The vault-refusal rule does not apply to a separate table, but every existing reader's `tier = 'standard'` filter is a reminder that each new reader needs its own test.
6. **Deleting.** `aios_app` holds no DELETE. Notes are soft-deleted, and the only hard delete is the security-definer function `app.purge_personal` (read: `migrations/0006_purge_personal.ts:1-30`, `0002_notes.ts:138`, `:191`). A retention rule that removes old conversations therefore needs a new security-definer function or a new grant, and a decision on who runs it and when. The owner's decision on purge is "Stays by hand... No automatic retention period" (spec, owner decisions). An automatic retention period for conversations would be a new kind of rule in this product.
7. **Each key operation that must be extended.**
   - Purge: `app.purge_personal` deletes personal notes and key rows by name (read: `0006_purge_personal.ts:24-27`). It must also delete conversations, in a new migration.
   - Key rotation and escrow recovery: `rotateUserKey` re-seals every standard personal note under the new key (read: `user-keys.ts:245-300`). A completed escrow recovery forces a new key (spec, "Recovery", as built). Both must re-seal every stored message, or the history becomes unreadable.
   - Passphrase change and recovery codes: these rewrap the same key, so stored conversations are unaffected (read: spec, "Rotation").
   - Deprovisioning: the pool's sandbox stop is already wired (`membership.ts:110`, `:232`, `scim.ts:192`). Stored rows would stay until purge, as notes do.
   - Export: a decision whether a person's export includes conversations. Not built.
   - Access change: today a changed role or team drops the sandbox and its conversations (`pool.ts:201-208`). A stored conversation holds the text of team notes the person read. Whether it can still be opened, or continued, after they leave the team needs a rule (inferred).
8. **What a backup then holds.** Ciphertext, and in the clear: who chatted, when, how many messages and how long each was. The same is already true of notes (spec, "What is encrypted").
9. **Continuing a stored conversation** needs the hydrate step of A.5, the mark restored on the new sandbox, and the per-session key rule of `pool.ts:200-205` applied before any text is written into a sandbox.

#### D. Option 3: the exposure

1. **The line is not sound.** The mark is set only when a personal tool returns. "Text the person types cannot be told apart from any other prompt and is not marked" (read: `leak-rules.md:25`). The chat plan already says `personal: false` "does not mean the run holds no private text, since a person can paste some. The screen's wording must not say otherwise" (read: `phase-5-3-chat.skeleton.md:43`). The kickoff cites plan 2's call 4 for this. I did not find that call by search and rely on the two lines above.
2. **Who could read a plaintext table.**
   - Anyone with the database or a backup. The guide's statement "A backup holds no personal note in readable form", checked with a full dump, would stay true in letter and stop being true of what people type (read: `deploy/README.md:329`, `:531`).
   - An administrator who resets the person's password and signs in as them, or an identity provider administrator who signs in as them. This is the reason the spec gives for never releasing a key to a session alone (read: spec, "Unlock"). A row policy by owner does not stop it, because the session is the owner's. Impersonation itself is refused (`apps/server/src/http/session.ts:66`, `auth/access.ts:48-50`).
   - The database owner role, which bypasses row policies (read: `0006_purge_personal.ts:3`).
3. **The transcript, not only the messages.** If option 3 stores the SDK's entries so a conversation can be continued, it stores the full text of every shared note read, which then outlives a later team removal (A.6).
4. **It makes two kinds of conversation.** One that is kept and one that vanishes, depending on a tool call the person may not have noticed. The screen has to explain that.
5. **What it would take to choose it anyway.** A new owner decision that typed text is organization-readable, the same "you were told" record the personal-notes switch needs, and a rewrite of the guide's backup statement. Every comparable product makes that choice (see F). This product's second anti-goal is the opposite choice.

#### E. Memory only: the real cost

1. **What must be built whatever the option.** Today a closed connection aborts the run (`routes/assistant.ts:68`), events are not kept, and no route lists or reads a conversation. The done-when line "A reload in the middle of an answer shows the answer, complete or still arriving" needs: the run detached from the request, a buffer of events per conversation, a route to read the buffer and follow a live run, and a route to list conversations. Stopping a run then needs its own request, and `stopRun` exists for it (`pool.ts:266-268`).
2. **Bytes (inferred, not measured).** Text is sent as whole blocks, not token deltas (`turn.ts:385-388`). A tool event is about 50 bytes. A prompt is at most 32,768 bytes (`routes/assistant.ts:17`) and usually a few hundred. An answer is usually 1 to 4 KB. An approval event carries both sides of a note. So a conversation of 20 exchanges is roughly 50 to 150 KB, and a person with ten of them about 1 MB. A sandbox holds about 2 GiB (`prototypes.md:34`). The buffer is under one part in a thousand of that. It needs a cap per conversation, because nothing bounds the number of turns.
3. **When a conversation is lost today.** After `ASSISTANT_IDLE_SECONDS` (default 600, `config/assistant.ts:50`). When a fifth person starts and this one is the longest idle (`pool.ts:222-230`, cap default 4). On a changed role or team (`pool.ts:201-208`). On lock, key expiry or password change when marked (`pool.ts:98`, `:195-198`, `:286-293`). After a turn that ends in `SANDBOX` (`pool.ts:179-180`). On restart or deploy. On the person's own `DELETE /api/assistant/session`.
4. **The cap matters more than the idle time.** With the default cap of 4, a deployment of 50 people loses conversations whenever a fifth person chats, however long the idle time is. Memory is bounded by cap times 2 GiB, not by the idle time. So raising `ASSISTANT_IDLE_SECONDS` (allowed up to 86,400) costs no more memory at peak. It only holds the memory for longer, and it keeps a marked sandbox's text alive longer, bounded by the key's own 900-second idle limit. Raising the idle time is viable. Raising the cap is what costs 2 GiB each.
5. **Against "A list of the person's past conversations, and opening one again".** Option 1 delivers the list and the reopening only inside the sandbox's life. Read plainly, a person would expect yesterday's conversation. Under option 1 the plan line should be reworded to what is built, or the screen must say it.
6. **Option 1b.** Keeping the transcript in server memory (the SDK's store interface, in memory) would let a conversation outlive idle stop and eviction, and be continued in a fresh sandbox, with nothing at rest. It depends on the unproven hydrate step (A.5). It also means the server holds personal-note text after the sandbox is gone, so a marked conversation must be dropped when its key goes, exactly as the sandbox is today. It is the natural second step, and its adapter is the same interface option 2 would implement against the database.

#### F. Comparable products (agent, from vendor pages read 2026-12-04; each line is a vendor claim unless marked)

- **Claude Enterprise.** Kept indefinitely unless a custom period is set. Minimum custom period 30 days. A deleted chat leaves back-end storage within 30 days. Primary Owners can export chat content, and a Compliance API returns chat data. https://privacy.claude.com/en/articles/10440198-custom-data-retention-controls-for-enterprise-plans , https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data , https://support.claude.com/en/articles/13015708-access-the-compliance-api . No Team-plan retention control was found.
- **ChatGPT Enterprise.** Kept until the user deletes. Custom retention with a minimum of 90 days (OpenAI Academy page). Business admins can "view, access, export, and delete end user conversations". Enterprise and Edu use a Compliance API with partner eDiscovery tools. Temporary chats are kept up to 30 days. https://openai.com/enterprise-privacy/ , https://help.openai.com/en/articles/9261474 , https://help.openai.com/en/articles/8914046-temporary-chat-faq
- **Microsoft 365 Copilot.** Prompts and responses are stored in a hidden folder of the user's mailbox, searchable by compliance administrators with eDiscovery, covered by Purview retention policies and legal holds. A user can delete their history. https://learn.microsoft.com/en-us/copilot/microsoft-365/microsoft-365-copilot-privacy , https://learn.microsoft.com/en-us/purview/retention-policies-copilot
- **Glean.** One organization-wide period: off, 30 days, 90 days, 6 months or 1 year. Users can delete chats and opt out of history. https://docs.glean.com/administration/assistant/configuration/chat-history . A one-year default for new deployments is from a search snippet only.
- **Gemini for Workspace.** Auto-delete after 90, 540 or 1,080 days, never, or the user's choice. https://knowledge.workspace.google.com/admin/generative-ai/workspace-with-gemini/manage-gemini-in-workspace-conversation-history-settings
- **The pattern.** Every one of these keeps history by default and gives some organization role a way to read it. None treats a chat as unreadable by the organization. "Off" and "temporary" exist as modes (Glean, ChatGPT), so a product that keeps nothing is unusual but not unknown.
- **What regulated organizations ask.** Storage limitation: personal data kept "no longer than is necessary" (GDPR Art. 5(1)(e), https://gdpr-info.eu/art-5-gdpr/ ). Preservation: in NYT v. OpenAI a court ordered output logs preserved on 2025-05-13, including data users had asked to delete, and ended that duty on 2025-10-09 (third party: https://blogs.duanemorris.com/classactiondefense/2025/10/27/new-york-federal-courts-openai-discovery-orders-provide-key-insights-for-companies-navigating-ai-preservation-standards/ ). So stored chat is discoverable, and a hold can override a deletion rule. The EU AI Act's six-month log duty applies to deployers of high-risk systems (search snippet only), and a general workplace assistant is probably not one (inferred).
- **What this means here (inferred).** A regulated buyer may ask for the opposite of this product's anti-goal: retention with holds and export. Options 1 and 2 cannot give an organization that. Option 1 at least gives a clean answer to "what do you hold": nothing. Storing content also creates duties: erasure requests, holds, and a retention period to defend.

#### G. Gaps and opportunities none of the three options covers

1. **Save to a note.** "Save this answer as a personal note" or "save this conversation" reuses the encrypted path that exists, lets the person choose what is kept, and inherits purge, rotation, recovery, export and backup for free. It needs a personal space, so it is offered to people who have one. A new personal note needs no approval (spec, owner decisions, "The assistant writing personal notes"), but this would be the person's own write through the ordinary note route, not the assistant's.
2. **Say when it will be forgotten.** The screen can state the rule ("kept while you use it, forgotten after N minutes idle") and show when a listed conversation has gone, instead of a bare 410. The copy is the owner's.
3. **An explicit end.** `DELETE /api/assistant/session` exists and stops the whole sandbox (`routes/assistant.ts:100-103`). There is no way to end one conversation. An "end conversation" action gives a person certainty that marked text is gone now.
4. **A 410 that is not a dead end.** When an old id answers 410, the screen can offer to start a new conversation and keep the old text on screen for copying, if the browser still holds it.
5. **The administrator's levers.** `ASSISTANT_IDLE_SECONDS` and `ASSISTANT_MAX_SANDBOXES` are the retention setting under option 1. The deployment guide should say so in those words.
6. **The mark and the access key belong to the conversation** once a conversation can outlive its sandbox (1b, 2, 3, 5). Today both live on the sandbox entry (`pool.ts:48-58`). This is the piece most likely to be missed.
7. **The "told" record.** The plan already adds a per-person record that they were told where their text goes. Under any stored option, that screen must also say where conversations are kept and for how long, and a change of retention should ask again.
8. **A hole in a stored transcript** after a dropped mirror batch (A.10) needs a visible state, not a silent gap.
9. **One sandbox, several tabs.** One run per person at a time (`BusyError`). A re-attach route means two tabs can follow the same run. Which tab may answer an approval is undecided.

### Not verified, and what would verify it

| Not verified | What would verify it |
|---|---|
| That mirror frames reach `append` from a sandboxed process once `CLAUDE_CONFIG_DIR` matches | A throwaway script like `step6-resume.mjs` with `InMemorySessionStore`, a custom spawn and the fake model |
| That a transcript written into a fresh sandbox through exec stdin can be resumed with the same id | The same script against the VM gateway: write the entries as JSONL to `/sandbox/.claude/projects/-sandbox/<id>.jsonl`, then `resume` |
| The size limit of `execInteractive` input, and so the largest transcript that can be written back | Send a file over 4 MiB through `sandbox.spawn` |
| Bytes per conversation | Count event bytes in one real 20-exchange conversation |
| What 0.3.335 to 0.3.337 changed for session stores | The SDK's release notes |
| The reference Postgres adapter and conformance suite | Open `examples/session-stores/` in the SDK's repository |
| That `stopSandbox` and `startSandbox` keep `/sandbox/.claude` with this image | One run through `client.raw` on the VM gateway. Only matters if option 5 is reopened |
| Plan 2's "call 4" wording | Open `docs/superpowers/plans/completed/2026-12-04-phase-5-leak-rules.md` and find the call |
| Vendor facts marked "search snippet only", the Claude Team plan's retention, Glean's default and admin read access | Open the pages named in F |
| Whether Claude Code with no tools writes anything under `/sandbox` beyond the conversation (already open in `leak-rules.md:37`) | List `/sandbox` after a turn |

### Recommendation

**Choose option 1, memory only, for the first release, and add three things to it:** the screen says when a conversation will be forgotten, a person can save an answer or a conversation as a personal note, and a person can end a conversation. Reword the plan's line "A list of the person's past conversations, and opening one again" to say the list covers conversations still held. Raise the default of `ASSISTANT_IDLE_SECONDS` only if the owner wants to. It costs no peak memory.

**The main reason.** Anti-goal 2 is the product's reason to exist beside assistants that all keep organization-readable history. Option 1 keeps it true with no new proof. Option 3 breaks it for typed text, on the code's own account of the mark. Option 2 can keep it, but only by extending purge, rotation, escrow recovery, export, retention and the no-key and locked cases, each of which is proven today and would need proving again, on top of a resume path that has not been run once. The chat plan already carries the screens, the approvals, the reload behaviour and the "told" record.

**What it costs if wrong.** People lose a conversation after ten idle minutes, when a fifth colleague starts chatting, and on every deploy, and some will find the assistant forgetful beside the products they know. That cost is visible, is softened by saving to a note and by the idle setting, and is reversible: nothing is stored, so option 1b or 2 can be added later with no data to migrate. The opposite mistake, a stored copy that leaks or survives a purge, cannot be taken back.

**The next step if the owner wants more than option 1 later.** Run the two prototypes in the first two rows of the table above. If they pass, 1b (in memory, outliving the sandbox) is a medium build, and its store adapter is the seam option 2 would later fill.

---

## Where to close the space-and-tab channel: research for the owner's decision

Date: 2026-12-04. Repo: `/Users/jason/dev/AI-OS-MutliUser` at `682a999`. I changed no repo file and committed nothing. `git status --short` is empty at the end and HEAD is still `682a999`. The session's starting snapshot listed one untracked file, `apps/desktop/e2e/stream.spec.ts`. It is no longer there. None of my commands wrote to or deleted anything in the repo, so something else removed it while this ran.

Goal: the owner must decide where a hidden-text channel made of ordinary spaces and tabs is closed. This report gives the facts for that decision.

Labels used: **ran** (I executed it here and quote the output), **read** (I read the file or the page on 2026-12-04), **inferred** (reasoning from ran or read facts), **memory** (not checked today, treat as a lead).

The scripts (`a.mts`, `c.mts`, `g.mts`) were in a scratch folder and were not kept. Each imports `apps/server/src/assistant/approval.ts` from source and `marked` 18.3.0 from the repo's `node_modules`, run with `node --experimental-strip-types` (Node 24.23.0).

### Recommendation

**Take option 1, in plan 3's screen, with four properties, and write the remainder down. Leave the server and the event as they are.**

The four properties:

1. The screen shows each text field with `white-space: pre-wrap`. Without that, a browser collapses every run and the channel is invisible whatever else is decided.
2. On every added or changed line it draws each tab and each run of two or more spaces as a visible mark with a count, at the line's start and inside code as well as between words.
3. It prints one sentence in text per change, for example "This change adds 14 tabs and 9 runs of spaces", so the signal does not depend on colour, on small glyphs or on sight.
4. The drawing is a pure function with a unit-test table and a "remove it once" check, the same standard plan 2 set for `showHidden`. Playwright alone is not enough.

Main reason: the whitespace channel is one of several invisible carriers of similar size, and the facts below show that no option closes the class. Homoglyphs carry about 394 bits per kilobyte of cover text and pass `showHidden` untouched (ran). So the right amount to spend on whitespace is the cheapest thing that makes the bulk channel obvious, and option 1 is that: it costs no contract change, breaks no plan 2 test, keeps legitimate Markdown readable, and can be made accessible. Option 2 puts 15 marks into a 25-line ordinary document (ran), fixes the glyph in the contract and still needs property 1 on the screen. Option 4 cannot stand alone, because code, tables and indentation need their spaces.

What it costs if wrong: option 1 only shows, and people approve most prompts (Anthropic reports 93% for Claude Code, read). A person who does not look passes the whole channel. A careful attacker who uses only double spaces after sentence ends looks like a typing habit and gets about 5 bits per kilobyte past a person who does look (ran). If the owner wants a control that does not depend on the person, the next step is a server refusal above a count, and that needs a measurement of how often real model output trips it, which nobody has taken.

One finding the owner should see before deciding, because it changes what "closed" can mean: **a Latin letter swapped for a Cyrillic twin is not marked by `showHidden` and is a larger invisible channel than one-versus-two spaces** (finding B). It deserves its own line in "Open and unverified" whatever is chosen for whitespace.

### Options against criteria

| | 1. Screen draws it | 2. Server marks it | 3. Leave open | 4. Server normalizes | 5. Threshold warning | 6. Both 1 and 2 |
|---|---|---|---|---|---|---|
| Closes or shows | Shows | Shows | Neither | Closes for inner-line runs outside code. Shows nothing | Shows a count only | Shows |
| Residual whitespace capacity | Same bits, now visible. About 5 bits/KB hides as a typing habit | Same as 1 | 8 bits per added byte, up to the 1 MiB body limit | Zero between words outside code. Full inside code blocks, code spans and HTML blocks. Leading indent and blank-line counts remain unless also handled | Up to N runs per change pass silently | Same as 1 |
| Other carriers (homoglyphs, word choice, markers) | Untouched | Untouched | Untouched | Untouched | Untouched | Untouched |
| Legitimate Markdown | Unchanged. Marks are noise on aligned tables and code, less if drawn on changed lines only | Text fields become hard to read: 15 marks in a 25-line sample (ran) | Unchanged | Aligned tables lose padding (same HTML, ran). Hard breaks by two spaces must be kept or converted. A first edit of a human's note rewrites every double-spaced line | Unchanged | As 2 |
| Who is protected | Users of the web page and the desktop app, which loads the same page | Every client of the event. Today that is the same one page | Nobody | Everybody, with no reliance on the person looking | As 1 | As 2 |
| Accessibility | Good if built as in finding E. The screen owns glyph, label and summary | Poor. A screen reader meets `⟦U+0020⟧` codes in the text, and the screen cannot tell a mark from note text to restyle it | n/a | Neutral | Good: it is text | As 2 |
| Build size | A few hundred bytes of script and CSS in a 548.6 K bundle (read: `apps/web/dist/assets`; estimate inferred) | None on the web. A few lines on the server | None | Server only. Needs a walk over `marked` tokens | Tiny | As 1 plus 2 |
| Plan 2's tests | None change | The `showHidden` row `"line\n\ttab é 日本 a b"` and two `linksOf` rows with a tab change. The doc comment and the Task 3 rule change | None | `turn.test.ts` rows for `after` hold. New tests for the rewrite. The ticket holds (ran) | None, if computed on the screen | As 2 |
| Cost if wrong | A person who does not look passes it | Same, plus a worse diff for everyone | The channel stays, recorded | A rewrite bug corrupts a note or misses what `marked` reads as code | False comfort below N | As 2 |

Two options the facts support, beyond the six:

- **7. The server counts, the screen draws.** The event gains a field such as `whitespace: { tabs, runs }` and the text fields stay as sent. It gives a second client a tested number without spoiling the text. It is not worth building while one page is the only client (inferred). It is the path to take when a second client of the event appears.
- **8. The server refuses above a count.** A shared write by the assistant whose added lines hold more than N tabs and runs outside code is refused with a message the model can act on, and the model writes it again. It limits capacity without rewriting anybody's text, so the ticket rule is untouched. It needs a measured false-refusal rate first (not measured).

### A. The problem on the current code

All **ran** with `a.mts` and `c.mts` against `approval.ts` at `682a999`.

What `showHidden` leaves unchanged:

| Input | Output |
|---|---|
| `"key: a \t \t  \t b"` (the recorded case) | unchanged |
| `"one  two"`, `"one   two"`, `"one\ttwo"` | unchanged |
| `"\tindented"`, `"    indented"`, `" \t \tindented"` (line start) | unchanged |
| `"a\n\n\n\nb"` (blank lines) | unchanged |

What it marks:

| Input | Output |
|---|---|
| `"a  \nb\t"` (line end) | `a⟦U+0020⟧⟦U+0020⟧\nb⟦U+0009⟧` |
| `"a\n \t \nb"` (a line of only whitespace) | `a\n⟦U+0020⟧⟦U+0009⟧⟦U+0020⟧\nb` |
| `"a \r\nb"` | `a ⟦U+000D⟧\nb`. The CR is marked. The space before it is not, because the rule looks for `\n` or the end |
| U+00A0, U+1680, U+2000 to U+200A, U+202F, U+205F, U+3000 | each marked |
| U+2028, U+2029, U+0085, U+000B, U+000C, U+180E, U+200B, U+2060, U+FEFF, U+3164, U+2800 | each marked |

So every Unicode space separator is covered. The gap is exactly U+0020 and U+0009 anywhere but a line's end, and blank-line counts.

Tabs are not needed. Two spaces against one is a working channel (ran): a 10-byte key was written into the word gaps of a 431-byte paragraph, `showHidden` returned its input, and the first nine bytes decoded back (the paragraph has 73 gaps, the key needs 80).

Capacity, per variant:

| Variant | Capacity | Source |
|---|---|---|
| Spaces and tabs in a run between two words | 1 bit per added character, so 8 bits per added byte. No limit per gap: an 80-character run at one gap passed unchanged. Bounded only by `MAX_BODY_BYTES` = 1 MiB | ran; limit read in `packages/core/src/notes/repo.ts` |
| One space or two between words | 1 bit per gap. 173 bits per KB of cover, about 12 bits per 72-column line | ran |
| Two spaces only after a sentence end | about 5 bits per KB. Looks like a typing habit | ran |
| Leading spaces before a paragraph (0 to 3) | 2 bits per paragraph line. No limit on a continuation line: `"line one\n      lazy continuation"` stays one paragraph | ran |
| Tab or four spaces at the start of a code line | 1 bit per code line, same HTML | ran |
| Blank lines between blocks (1, 2, 3...) | log2(n) bits per block gap. HTML identical | ran |
| Trailing whitespace | marked already | ran |

Who can read it back (read): the body is stored as sent. `packages/core/src/notes/` normalizes only the path, to NFC. A team member gets the raw body from the edit page (`NoteEdit.tsx`), the API, and the connector's read tools. `marked` also passes inner runs into the HTML (`<p>one  two \t three\tfour</p>`, ran), and `styles.css` sets no `white-space`, so the page shows them collapsed while the DOM still holds them.

### B. Other carriers the same change could use

Each row **ran** through `showHidden` and `linksOf` unless marked.

| Carrier | Seen in the approval as built? | Can a screen make it visible? |
|---|---|---|
| Latin letter swapped for a Cyrillic or Greek twin (`pаyment`) | **No.** Unchanged, and the two look the same. 394 bits per KB of English cover | Partly. A mixed-script word can be flagged with `\p{Script=…}` and no data table (ran: flags `pаyment`). A word wholly in look-alike Cyrillic (`сосо`) is not flagged. Full cover needs Unicode's confusables table (UTS #39), which is large |
| Fullwidth and mathematical letters (`Ａ`, `𝐀`) | No. Unchanged | Yes. `NFKC(ch) !== ch` flags both (ran) |
| Precomposed against decomposed accents (`é` as one or two code points) | No. Unchanged | Yes. `NFC(text) !== text` flags it (ran). The body is not normalized on save (read) |
| Straight against curly quotes, hyphen against en dash or U+2011 | Present in the text and unmarked. A reader cannot tell a choice from a habit | Only by marking every non-ASCII punctuation mark, which is noise |
| List marker `-`, `*`, `+`. Emphasis `*` or `_`. ATX or setext heading | In plain sight in the source. Same HTML for each choice (ran). 1 to 1.6 bits per marker | No. It is visible already. The choice is the message |
| Number of blank lines | Visible as height in a `pre-wrap` field. Not counted | Yes, with a count on runs of blank lines |
| Line wrap positions | Visible. The choice is the message | No |
| Capitalization, punctuation, synonyms, word order | Visible. The choice is the message | **No display can close this.** |
| HTML comment `<!-- SECRET -->` | Yes. In the source, and listed in `links` whole | Already shown |
| Unused link reference `[u]: https://x.example/SECRET` | In the source. **Not** in `links` (`linksOf` gives `[]`). Renders to nothing | Already shown as source. Worth a `linksOf` row if `links` is meant to be complete |
| Link title, reference label | In the source only | Already shown as source |
| Entities that render to nothing (`&#8203;`, `&zwnj;`, `&shy;`, `&#9;`) | In the source, as written. Unmarked | Already shown as source |
| Raw HTML attribute (`<span data-x="SECRET">`) | Yes. Listed in `links` whole | Already shown |
| Zero-width, joiners, variation selectors, soft hyphen | Yes. Each marked | Already shown |

What this bounds (inferred). The approval shows the source as plain text, so anything that is text in the source is in front of the person. Three groups remain, in falling order of how well a display can deal with them:

1. **Invisible and mechanical**: whitespace patterns, homoglyphs, normalization forms. A display can show these. Whitespace marking covers the first of the three only.
2. **Visible but meaningless to a reader**: marker choice, blank lines, wrap points, quote style. A display can count them but cannot say which choice is innocent.
3. **In the wording**: synonyms, capitals, sentence order, which facts are mentioned. No display closes these. Finding F gives the research: paraphrasing does not reliably remove them either.

So whitespace marking removes the largest carrier that needs no skill to decode (8 bits per byte), and leaves homoglyphs at about 394 bits per KB invisible, and the wording channels at something like 1 to 2 bits per choice (the second figure is from the literature in F, not measured here).

A side effect on the existing design (ran): a note that contains the literal text `⟦U+0020⟧` is shown the same as a marked space. `showHidden` does not escape its own bracket. This can fake a mark, not hide one.

### C. Markdown semantics that constrain options 2 and 4

All **ran** with `marked` 18.3.0 (`c.mts`).

Where spaces and tabs carry meaning:

| Source | What `marked` does |
|---|---|
| `"    code?"` or `"\tcode?"` | An indented code block |
| `"   para with 3 leading"` | A paragraph. The three spaces are kept in the HTML |
| Fenced code, inline code, `<pre>` HTML | Inner runs and tabs are kept exactly |
| `"- a\n  - b\n    - c"` and `"- a\n\t- b"` | Nesting by indent. A tab nests too |
| `"1. a\n\n   cont para\n\n       code in list"` | Continuation by three spaces, code by seven |
| `"a  \nb"` | A hard break. `"a\\\nb"` gives the same `<br>` |
| `"| a   | b  |"` against `"|a|b|"` | The same table |
| `"#   H   "` and `"#\tH"` | The same heading |
| `"one  two \t three"` in a paragraph | Passed through. The browser collapses it |
| `[a  b](/x  "t  t")` | The run before the title is dropped. Runs in the text and the title are kept |

What a normalizer could touch safely, tested by collapsing every inner run to one space while keeping the line start (ran):

- **Same HTML**: aligned tables, the gap after a list marker, heading padding.
- **Different HTML, harmless**: paragraph text, block quote text, link text and titles. The browser shows the same thing.
- **Broken**: fenced and inline code, HTML blocks, and the two-space hard break (`<br>` is lost).

So option 4 must leave code spans, code blocks and HTML blocks alone, which leaves them as full-capacity carriers that then need showing anyway. It must keep or convert hard breaks. It must leave leading whitespace, which carries list structure, so the leading channel stays. It also has to agree with `marked` about what is code, or it becomes a second parser. Plan 2 learned that lesson once: the regex `linksOf` failed three reviews and was replaced with the parser (call 21, read).

A token-based rewrite looks feasible (ran, `g.mts`): the top-level tokens' `raw` strings join back to the source exactly, and each inline parent's children join back to its text. In a 25-line sample the inner runs sat in these leaf types: `text` 8, `table` 4, `code` 3, `codespan` 1, `html` 1. I did not build the rewriter, so "feasible" is inferred from the round trip.

For option 2, the same sample with every tab and run replaced by a mark carries 15 marks, in the heading, the nested list, the table, the fenced code and the indented code (ran, output of `g.mts`). Exempting the line start to cut that noise would leave the leading channel open.

### D. How established tools show whitespace

- **git** (read: local `git help config` for 2.56.1, and git-scm.com/docs/git-diff). `core.whitespace` flags `blank-at-eol`, `space-before-tab` and `blank-at-eof` by default, and `indent-with-non-tab`, `tab-in-indent`, `cr-at-eol`, `incomplete-line` on request. Each is a rule about line ends and indentation. None flags a run of spaces between words. `--ws-error-highlight` defaults to `new` lines only. The signal is colour alone (`color.diff.whitespace`), with no glyph. `-w` and `-b` hide whitespace changes, which is the opposite need.
- **GitHub** (read: docs.github.com, "Reviewing proposed changes in a pull request"). The diff offers "hide whitespace differences". The page describes no option to draw whitespace. GitHub warns on bidirectional text since 2021-10-31 and on hidden Unicode in a file since 2025-05-01 (changelog titles and summaries read through search, pages not opened).
- **GitLab** (read: issue 438836, "Provide option for rendering whitespace in merge request / diff file browser"). It is a request, and appears still open, so the merge request diff does not draw whitespace. It has "Show whitespace changes" (16.9 docs archive, through search).
- **Gerrit** (read: `Documentation/user-review-ui.html`). Diff preferences include "Show Tabs: controls whether tabs are highlighted", "Show trailing whitespace", "Tab Width" and four levels of "Ignore Whitespace". The page does not say what glyph or colour is used.
- **VS Code** (partly read). The 1.63 release notes (read) add `editor.unicodeHighlight.invisibleCharacters`, `.ambiguousCharacters` and `.nonBasicASCII`: uncommon invisible characters and characters that look like ASCII are highlighted by default, with the stated reason that "invisible or confusable Unicode characters can be used in Unicode spoofing attacks". Ordinary spaces and tabs are not part of it. `editor.renderWhitespace` defaults to `selection` since 1.43 (secondary source through search). Its values `none`, `boundary`, `selection`, `trailing`, `all`, and the glyphs `·` for a space and `→` for a tab, are from **memory**: the Monaco API page returned 404 today. `boundary` means "everything except a single space between words", which is the rule option 1 describes.
- **Trojan Source**, CVE-2021-42574, with CVE-2021-42694 for homoglyphs (read through search: GitHub changelog, Rapid7, trojansource.codes). The vendor response was to warn on bidirectional controls and, in editors, to highlight invisible and confusable characters. Nobody treated ordinary whitespace as part of it.

What this means (inferred). Review tools show whitespace as an error class at line ends and in indentation, by colour, and otherwise offer to hide it. Editors are where the middle dot and the arrow live, and "boundary" is the recognized name for "mark everything but a single space between words". No mainstream review screen marks inner runs by default, so option 1 would be stricter than the tools reviewers know, with a convention they would recognize.

Copy and paste (memory and inferred, not tested): editors draw the glyphs as decoration, so a copy gives the real spaces and tabs. A mark that is a real character in the text, as in option 2, is copied as the mark. For an approval this matters little, because the person approves and does not copy.

### E. Accessibility

- **WCAG 2.2, 1.4.1 Use of Color, level A** (read through search, w3.org Understanding page): colour must not be the only visual means of conveying information. A whitespace mark that is only a background tint, as in git, would fail. A glyph plus a count passes.
- **1.3.1 Info and Relationships, level A** (read through search): what presentation conveys must be available in text or programmatically. The per-change sentence in the recommendation is the text form.
- **1.4.10 Reflow, level AA** (read, w3.org): no two-dimensional scrolling at 320 CSS pixels, "except for parts of the content which require two-dimensional layout for usage or meaning". The Understanding text says the criterion does not apply where layout has meaning that reflow would lose, and names code indentation. `pre-wrap` wraps long lines, so the diff should meet reflow without needing the exception.
- **1.4.11 Non-text Contrast and 1.4.12 Text Spacing** (memory, not opened today): a mark that carries meaning needs 3:1 contrast, and the layout must survive a user's spacing overrides.
- **Screen readers** (memory, **not verified**): whether a middle dot or an arrow is spoken depends on the reader and its punctuation level, and runs of spaces are normally silent. So the glyphs cannot be the only signal for a blind user, and a reader set to speak them would say "dot" many times per line. The usual pattern is `aria-hidden="true"` on the drawn glyphs and a text summary per change, with a per-line note for lines that have marks. With option 2 this is not available: the marks are part of the text the server sent, and the screen cannot tell a mark from note text that happens to contain `⟦U+0020⟧`.
- **axe in Playwright** (inferred): axe checks contrast, names and roles. It cannot tell whether a mark is understood or spoken. The check that would settle the screen-reader point is a manual pass with VoiceOver and NVDA on the built screen.

### F. Research and field reports

All read on 2026-12-04. Where I read only the abstract or a search summary, it says so.

- **OWASP LLM01:2026 Prompt Injection** (genai.owasp.org/llm2026/llm012026-prompt-injection/, page read): "tag-block, variation-selector, and zero-width Unicode carry instructions or exfiltrate bytes inside benign-looking text". Mitigation 5 is to strip those ranges at every ingest and render boundary, and it says stripping "does not stop visible-text payloads or future steganographic classes". Mitigation 7 asks for reviewer confirmation that shows the exact action and not a summary. The page does not mention whitespace.
- **Unicode tag "ASCII smuggling"** (AWS Security Blog, Cisco, Microsoft Security Blog 2026-09-03, search summaries only): publicized in January 2024, now also used in phishing at volume. Vendor advice is to filter tag code points on input and output. This product already marks them (ran: `"\u{E0041}"` is in plan 2's table).
- **Markdown image exfiltration** (Embrace The Red, Simon Willison's archive, Microsoft MSRC 2025-07, OWASP LLM10:2026, search summaries only): the fix vendors shipped was to stop fetching images and to drop or restrict links. `render.ts` already drops every `src` and allows only `https:`, `mailto:` and relative addresses (read).
- **SNOW** (darkside.com.au/snow, page read): hides a message by "appending whitespace to the end of lines". Trailing whitespace is the classic form, and plan 2 already marks it. The inner-line form is the same idea moved one step.
- **Metere, "An Application-Layer Multi-Modal Covert-Channel Reference Monitor for LLM Agent Egress"**, arXiv:2605.20734, May 2026, **preprint**, abstract read. It lists zero-width characters, homoglyphs, whitespace, base64, JSON key order and timing as text carriers. Its answer is a pipeline of capacity-reducing stages with a per-sink capacity ledger, lossless stages enforced first. It claims zero residual capacity "on every destroyable channel". This is the option 4 and option 8 line of thought: reduce and meter capacity, do not rely on detection.
- **Krzyzanowski et al., "Hand and Brain: Defenses against Agentic Steganography in Language Models"**, ICML 2026 workshop poster, abstract read. Paraphrasing, the standard defence, "fails by construction" when the payload is in the model's choices and not its wording. Their protocol cut capacity from 2.13 to 0.08 bits per decision point.
- **Dimgba and Williams, "STEGOGUARD-LM"**, arXiv:2611.28152, November 2026, **preprint**, abstract read. Unconditional rewriting stopped full recovery of 103 of 104 synonym-encoded messages. Rewriting gated by a cautious detector stopped one. A more sensitive detector changed about a third of clean responses. The lesson for option 5: a threshold tuned to avoid false alarms removes most of the protection.
- **Approval fatigue** (anthropic.com/engineering/claude-code-auto-mode, 2026-03-25, page read): "in practice users accept 93% of them anyway", and "approval fatigue, where people stop paying close attention to what they're approving". A later Anthropic announcement is reported to say 97% (search summary only). This is the weakness of every option that shows and does not close.
- I found **no report of a real incident** in which an agent hid data as whitespace in a shared document (one search, so absence is weak evidence).

Reading across them (inferred): the field's advice for invisible characters is to strip or show at the boundary, which plan 2 does. For whitespace and wording carriers the research direction is to reduce capacity by canonical rewriting and to meter what is left, and it reports that detection alone and paraphrasing alone both fall short. Nothing claims a closed channel for free-form text.

### G. What each option changes in what plan 2 built

Facts that apply to all (read):

- The event is built in `approvalOf` in `turn.ts`. `path`, `title`, `beforePath`, `beforeTitle`, `before`, `after` and `teamName` each go through `showHidden`. `links` comes from `linksOf(title)` and `linksOf(change.body)`.
- The ticket is granted for `parsed.data` and taken with the arguments the tool handler receives (`admit` in `tools.ts`). The gate returns `updatedInput: parsed.data`.
- **Clients of the event**: one. `grep -i approval` over `apps` and `packages` finds the event only in `apps/server/src/assistant` and `http/routes/assistant.ts`. The web has no chat screen yet (plan 3). The desktop app loads the server's page (`win.loadURL(APP_ORIGIN…)` in `apps/desktop/src/main.ts`). The connector does not receive approvals: its own `create_note` and `update_note` write for the person's own Claude client with no server approval, a different trust model that this decision does not touch.

Per option:

- **1.** No server change. No plan 2 test changes. The screen gains a drawing function and its tests. The skeleton's rule "never trims, folds or decodes a field in a way that hides part of it" already implies `pre-wrap`, and it should say so outright.
- **2.** `showHidden`'s doc comment and the Task 3 rule change. The row `["line\n\ttab é 日本 a b", unchanged]` in `approval.test.ts` changes, and so do the `linksOf` rows with `ht\ttps` and `a\tSECRET`, since `linksOf` pipes through `showHidden`. The `turn.test.ts` rows (`"approvedbody"`, `"newbody"`, the `⟦U+200B⟧` row) hold. The event's field list is unchanged, but the meaning of every text field changes, and the `before` side of a human's note with tables or code fills with marks. A count form such as `⟦U+0020×4⟧` would be a new mark grammar for the screen to handle.
- **3.** Nothing changes. The two "not closed" paragraphs stay.
- **4.** The rewrite goes in the gate, after `safeParse` and before `approvalOf`. The event shows the rewritten body, the ticket is granted for the rewritten input, and `updatedInput` carries it to the handler. Ran: a ticket granted for the normalized input is taken by the normalized input and refused for the original, so "what is written is the input the ticket was made for" holds, provided the handler receives exactly `updatedInput`. That is the path plan 2 already relies on. Costs: the model's copy of what it wrote no longer matches the note. The first assistant edit of a human's note shows a diff on every line the human double-spaced. A refusal (option 8) avoids both.
- **5.** On the screen it changes nothing on the server. As a server field it is option 7.
- **6.** The sum of 1 and 2. The screen's marks would then act on text that already holds the server's marks, so the screen has nothing left to draw. In practice it is option 2 with a `pre-wrap` field.

### What I could not verify, and what would

| Not verified | What would settle it |
|---|---|
| How often a real model's shared-note text holds tabs or multi-space runs outside code and tables. This sets the noise of option 1 and the false-refusal rate of options 5 and 8 | Run the assistant on 50 to 100 ordinary note-writing prompts and count runs per added line, by token type |
| Whether a model under a planted instruction can encode text as spaces and tabs with no code tool, and how accurately | A red-team run in the real sandbox with a planted note. The capacities above are upper bounds for a perfect encoder |
| That the SDK passes `updatedInput` byte for byte to the tool handler for a rewritten body (option 4) | An integration test in `turn.test.ts` with a body the gate rewrites |
| A working token-based normalizer (option 4) | Build it and run a table of documents through `marked` before and after |
| How VoiceOver and NVDA speak a middle dot, an arrow and a run of spaces | A manual pass on the built screen |
| VS Code's `renderWhitespace` value list and glyphs | VS Code's "Open Default Settings (JSON)" |
| GitHub's and GitLab's current diff behaviour beyond their docs | Open a pull request and a merge request with an inner tab |
| The abstracts in F beyond their abstracts, and the 97% figure | Read the full papers and the August 2026 announcement |
| The bundle cost of option 1 | Build the web app before and after |
