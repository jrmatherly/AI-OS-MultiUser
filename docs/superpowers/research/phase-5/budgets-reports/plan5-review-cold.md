# Plan 5 (budgets) cold review

Goal: find what would make the build of `docs/superpowers/plans/2026-12-05-phase-5-budgets.md` go wrong, before fresh subagents build it task by task. Read-only. No file in the repo was changed.

Read at `b6fcaaa` (branch `phase-5-budgets-plan`). "Plan N" means a line of the plan. "Verified" means I opened the code or ran the grep named. "Inferred" means reasoned from what I read and not run.

## What held up

These were checked and are right, so nobody needs to check them again.

- The price table equals the docs cache row for row, both Haiku 5.5 tiers included (`~/.claude-code-docs/cache/docs__en__about-claude__pricing.md:16-37`, `:253-257`). The live page was not fetched.
- Every worked number in Task 1's tests is right by hand: 9,075, 18,150, 9,983, 19,965, 29,075, 10,000, 50,001, 50 and 55, 2,000,000,000,000.
- The caller lists are complete. `grep createPool(` gives the 17 of plan 85. `grep approvalSeconds:` gives the 11 hand-built configs of plan 443. `grep localSandbox(` gives the nine plus four of plan 95-96.
- Env var names, log lines, error types, column names and constants are spelled one way throughout (tallied with `grep -oh`).
- Commands run as written. `test:sandbox`, the desktop `e2e` script, Playwright projects `main` and `assistant` with `workers: 1`, and helm 4.3.2 all exist. Port 8795 is free in `global-setup.ts:17-25`.
- `adminRoutes`' `.use("/api/admin/*", ...)` does guard routes mounted after it (`admin.ts:60`, `app.ts:137-142`, the escrow comment). `audited` is exported and takes a subject. `HttpError` takes 429.
- Each test file has its own database (`engines.ts:206`), so the `check (false) not valid` recipe cannot break another file.
- `BUDGET_LOCK` 7301018 is free, and the two-integer lock form is the one `user-keys.ts:79` uses.
- No code compares a network row's host with the model's host, so the meter's host in `assistant.network` rows breaks nothing.
- Skeleton coverage: all five "What will be built" items and both "Done when" lines have a task and a named test. Review Focus 1 to 6 each have their test. Focus 7 has half (finding 5).

## Findings, worst first

### 1. `BETAS` is captured from text turns only, and a dropped value can fail the request at a real provider (inferred)

- Plan 748 and 756: the capture runs "when the beta test ends". That test is one plain text turn for each shipped model name. It has no skill, no personal notes, no resumed conversation and no tool result.
- Plan 193 and 68 say a dropped value "loses that capability". The meter does not read the body (call 7), so a body field that needs the dropped beta still goes to the provider. Anthropic answers a field without its beta with a 400. The research record measured that `claude` sends a 400 six times (`budgets.md:77`). The fake never refuses, so no test here can see it.
- What claude sends in `anthropic-beta` by turn shape was not measured. If a skills turn or a resumed turn adds one value, every such turn fails with `MODEL` on the first real key.
- Smallest fix. In Task 5a Step 5, collect the union over the whole server suite run of Step 6, not over the beta test. Then have `forEachServerEngine`'s `afterAll` fail when the kit's log holds `assistant: anthropic-beta values not forwarded`, so every turn shape in plans 1 to 4's tests guards the list. Reword 68 and 193 to say the request may be refused.

### 2. The Haiku 5.5 `long` tier stops at the store. The page, the API body and the tests do not follow (verified)

- Plan 169 (call 6): "An administrator's own row has one set of rates, and the page says so." "Sentences for the owner" (plan 255-262) has no such sentence, and plan 212 forbids a sentence that is not in that table. Task 7's tests (plan 871-878) have none for it.
- Plan 257: the price columns show one set of rates. So the shipped Haiku row reads $0.10 input with nothing to say a prompt over 100,000 tokens costs $0.50.
- Plan 315 and 851: `setPrice` and `PUT /api/admin/prices` take a `Price`, which now carries `long`. `app.model_prices` (plan 395-404) has no column for it. An implementer cannot tell whether to refuse, drop or store it.
- Money: an administrator who saves the Haiku row as shown makes long prompts five times cheaper in our record than on the bill. Plan 66 admits the loss. Nothing tells the administrator.
- Smallest fix. Type `setPrice` and the PUT body as `Rates & { model: string }`, and refuse a body with `long`. Add one row to the sentences table for the owner to approve, shown on the Haiku row and beside Save, with one `Usage.test.tsx` case. Or cut "and the page says so" from call 6 and put the warning in Task 9's guide only.

### 3. An existing test breaks in Task 5a and the plan does not say what to do with it (verified)

- `turn.test.ts:309-313`, "a base URL in the configuration reaches the process", expects `ANTHROPIC_BASE_URL` to be `cfg.modelBaseUrl`. Plan 715 says `modelBaseUrl` no longer reaches the sandbox. Task 5a's steps name the test at `:284` and the `test-key` at `:343` and not this one.
- The tempting repair is `cfg: { meterUrl: "https://models.example.com" }`. After plan 723 the local sandbox uses the turn's own URL, so `claude` would dial that name and retry for minutes.
- Smallest fix. One line in Task 5a Step 1: delete that test. The renamed four-variables test already asserts `ANTHROPIC_BASE_URL` is `meterUrl`.

### 4. "ends `MODEL` in under 7 seconds" will flake (inferred)

- Plan 784. The timer is 5 seconds from the `init` message (plan 775, `turn.ts:440`). The bound is taken from the turn's start. It passes only when `claude` reports `init` within 2 seconds. The same suite gives hooks 60 seconds because two CI cores are slow (`vitest.base.ts`).
- The time bound proves nothing the code does not. With `turnSeconds` 10, no timer means `TIMEOUT`.
- Smallest fix. Assert the ending is `MODEL`, the log line is there and no line holds the address. Drop "under 7 seconds".

### 5. Review Focus 7 promises a log line for a wrong meter key. No task makes one (verified)

- Plan 230: "A wrong meter address or a wrong meter key ... the log says why". A wrong key is refused at check 2 (plan 609), before the turn is known. The meter's log lines (plan 613-635, listed again at 941) have none for it. Task 5b's 403 test (plan 785) uses a hand-written server, not the meter.
- An operator who pastes the wrong key into the OpenShell provider gets `assistant turn failed: MODEL` on every answer and nothing else.
- Smallest fix. Check 2 logs one fixed sentence, at most once a minute, such as `assistant: a request came without the meter's key`. Add it to the "nothing ... is in the log" test and to Task 9's list. Or strike "or a wrong meter key" from line 230.

### 6. Task 5a rewrites the real-sandbox script blind, and no step owns the first run (inferred)

- Plan 740: twelve existing tests in `openshell.sandbox.ts` change (ports, the credential test). The implementer has no gateway. Plan 957 reads the CI job only "if" it has run.
- A wrong edit surfaces at Task 10, five tasks later, mixed with Task 10's own six tests.
- Smallest fix. A last step in Task 5a: push, read job `assistant-sandbox`, and fix before Task 5b starts.

### 7. Smaller items

- **Dangling reference (verified).** Plan 945 and 1025 cite "For the owner before building", item 3. The section is "Answered by the owner on 2026-12-05". `grep` finds the old name nowhere else.
- **Line numbers shift (verified by reading).** Task 2 Step 4 adds three lines to each hand-built config, so every later line cited in `turn.test.ts`, `pool.test.ts`, `chats.test.ts` and the two route tests is off by three from Task 5a on, and Task 5b's `turn.ts:440` is off after 5a. Add to Global Constraints: lines are as of `9de47ad`, find by the quoted name.
- **A repo rule scans the new test files and no task runs it (verified).** `packages/core/src/repo-rules.test.ts:80-93` fails on a character that does not print in any `apps/server/src/assistant/*.test.ts`. Tasks 3, 4, 5a and 5b run only server tests. Add `pnpm --filter @aios/core test src/repo-rules.test.ts` to those tasks. It needs no database.
- **Two read policies open rows to a connection with no user (verified, low impact).** `app.current_user_id()` is `nullif(..., '')` (`0001_schemas.ts:36-38`), so plan 418's `user_id in (current_user_id, '')` shows the default row to nobody-in-particular, and plan 432's `using (true)` shows every price. The three "sees 0 rows in every app table" tests (`suites.ts:130-161`) stay green only because their database has no such rows. Neither table holds a secret. Fix: require `(select app.current_user_id()) is not null` in both. A removed person still has an id, so the late row of plan 432 still finds its price.
- **Subagents are told to edit `.claude/rules/server.md` (inferred).** Tasks 4, 5a and 11 (plan 564, 673, 760, 978). A rules file is instructions, and a delegate may decline to change it on an agent's word. Have the lead session make those three edits.
- **The compose paragraph cannot be followed (inferred).** Plan 946 tells an operator to add the meter to `app` in compose. From inside a container the gateway's host is not `localhost`, `127.0.0.1` or `[::1]`, so Task 2's rule (plan 479) refuses `http://host.openshell.internal`, and the TLS path is "not known" (plan 147). Say which address passes, or say compose with the assistant waits for plan 6.
- **A narrow race against a real upstream (inferred).** Plan 622 writes each chunk to the sender before the reader sees it, and plan 633 joins the person's write only when the upstream's response ends. A sender that has `message_stop` can ask again before the meter sees the end of the response. The fake ends in the same tick, so no test can show it. The overshoot stays within the two slots. Fix if wanted: join the write when the reader turns `final`, before that chunk is written.
- **Cost of the beta test.** Plan 748 is 15 `claude` runs inside `forEachServerEngine`, so 30 for each run of `turn.test.ts`, and the whole server suite runs in Tasks 5a, 5b and 11. Run it on one engine.
- **Two small ambiguities.** `Meter.listen`'s `tls` (plan 594) does not say paths or PEM text. `main.ts` passes `cfg.meterTls`, which is paths. `assistant_usage.model` (plan 379) has no length limit while `model_prices.model` has 200.

## Proportion

- The plan's code blocks are signatures and two SQL blocks. No function body is written out. That part is in proportion.
- The front matter is 265 lines, and every implementer and reviewer reads it. "Checked for this plan" (plan 72-151) is 80 of them and most rows serve one task. Moving the table to the research record and leaving each task its own rows would cut about a third of what each subagent reads. It changes no behaviour.
- Nothing I would cut as unasked scope. The editable prices, TLS in the meter and the chart values are each an owner decision of 2026-12-05.

## Not checked

- The live pricing page, any real provider behaviour, and what `anthropic-beta` values the pinned `claude` sends (finding 1 rests on this).
- `pool.test.ts:126`, `:278`, `:1493`, `:1746` and `http/app.test.ts:156-177` beyond a grep. `deploy/README.md` line ranges beyond `:485-496` and `:566`. `deploy/KUBERNETES.md` and the chart's deployment and service templates.
- Whether `appTables` in the row-security suite leaves `bootstrap_state` out, which decides how the three "0 rows" tests treat a `using (true)` table.
- No test was run. The plan's code does not exist yet.
