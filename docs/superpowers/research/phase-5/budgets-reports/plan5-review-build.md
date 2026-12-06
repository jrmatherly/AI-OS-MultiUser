# Buildability review: docs/superpowers/plans/2026-12-05-phase-5-budgets.md

Read-only. Code read at `9de47ad` (main; the plan says `4c0ec08`, its parent merge). Nothing was run except `helm version` (v4.3.2, present), `command -v helm`, and one `node -e` arithmetic check (finding 7). Ranked by how badly each would stall or mislead an implementer.

## 1. Task 5: the kit cannot be handed a built meter (blocker)

- Plan: Task 5, "In the tests' kit": "`makeKit` takes `assistantMeter` beside `assistantRuntime`." Also the new test "the kit's assistant goes through a meter" in `kit.test.ts`.
- Evidence: `forEachServerEngine(name, body, overrides)` takes its overrides before any database exists (`apps/server/src/testing/kit.ts:558-569`), and `makeBareDeps` is synchronous and builds the pool inline (`kit.ts:271-276`). A meter needs that engine's `deps.db` (`createMeter(deps: Pick<ServerDeps, "db"|"log"|"now">, ...)`) and must be listening before `meterUrl` is known. The kit-level config is a module-level constant (`pool.test.ts:41`, `:1746`; `chats.test.ts:40`, `:903`; `routes/assistant.test.ts:39`, `:768`). The kit's pool runs a turn in one test, on the current test's fake model through a delegating runtime (`pool.test.ts:53-59`, `:126-135`), so its meter's upstream changes per test.
- Fix: name the shape. For example: `Overrides` gains `assistantModel?: { url: string }`; `makeKit` (already async) calls `testMeter(deps, assistantModel)` after `makeBareDeps`, and builds the pool there with `{ ...config.assistant, meterUrl: meter.url }`. Move `pool.test.ts:126` ("the kit builds a pool...") onto `setup`'s pool and meter, or give it a model made in `beforeAll`. Say the kit closes the meter in its own teardown.

## 2. Task 5: createPool and runTurn have callers the plan does not list (blocker)

- Plan: Task 5 Files lists "the helpers that build a local sandbox, listed in 'Checked for this plan'" (nine helpers, `:86`).
- Evidence: other `createPool` callers that stop typechecking once it takes a `meter`: `pool.test.ts:278`, `:572`, `:591`, `:616`, `:633`, `:1493`; `chats.test.ts:124`; `kit.ts:272`; `openshell.sandbox.ts:518`. Other `runTurn` caller: `openshell.sandbox.ts:263`. `*.sandbox.ts` is typechecked: `apps/server/tsconfig.json` includes all of `src`; only `tsconfig.build.json` excludes it. So Task 5 fails "every task ends with typecheck" unless it touches `openshell.sandbox.ts`, which the plan leaves to Task 10. Also, `pool.test.ts:278` wraps a real local sandbox but passes `testAssistantConfig`, whose `meterUrl` Task 2 sets to `http://127.0.0.1:1`, so that turn now ends `MODEL` through the silent-meter timer.
- Fix: list every site. Say what a held or stub runtime gets (a `testMeter` or a stub `Meter` whose `open` returns a token and never listens), and that any test running real `claude` uses the setup's config with the meter's url. Add `openshell.sandbox.ts` to Task 5 Files with the minimum to typecheck (a meter passed through), leaving its behaviour to Task 10.

## 3. Task 7 Step 6: the mutation check cannot fail (misleading)

- Plan: "Remove `requireAdmin` from the routes once. The 404 test fails for the editor..." Also the stated order "requireFreshSession, then 404 while the assistant is off, then requireAdmin".
- Evidence: `adminRoutes` registers `.use("/api/admin/*", requireFreshSession(deps), requireAdmin)` (`routes/admin.ts:60`). Hono's `app.route("/", ...)` merges it, so it runs for every later `/api/admin/*` route. `app.ts:141` relies on exactly this ("whose gates its personal and admin paths pass first"). Mounted after `adminRoutes`, the usage routes always get fresh-session then admin first, then their own assistant-off gate. Removing a second `requireAdmin` changes nothing.
- Fix: say the admin guards are inherited from `admin.ts:60`. Make the mutation step remove the assistant-off gate instead (an admin with the assistant off then gets 200), or mount the routes inside `adminRoutes`. The real order is fresh, admin, then assistant-off. Every refusal is 404 either way.

## 4. Task 4: "a usage row that cannot be written" has no workable recipe

- Plan: "with the database closed after the forward, the log has `assistant: usage row not written`..."
- Evidence: the meter reads the standing before it forwards (its step 6), so a closed database answers 503 before any forward. Closing the kit's own database ends the rest of the file. On PGlite one directory is shared per process (`http/app.test.ts:161`). The pattern there, a second database opened and closed (`app.test.ts:160-176`), suits "a budget that cannot be read" but not this one.
- Fix: name a way to fail only the write. For example, as owner (`withOwnerTx`), add `check (false) not valid` to `app.assistant_usage` after the first frame and drop it in `onTestFinished`. Or give `createMeter` a `deps` whose `db` is a second handle closed between read and write. Point "a budget that cannot be read" at `app.test.ts:160-176`.

## 5. Task 2 breaks both e2e assistant servers until Task 8

- Plan: Task 2 makes `ASSISTANT_METER_URL`, `ASSISTANT_METER_KEY` and `ASSISTANT_MODEL_KEY` required with the assistant on. Task 8 adds them to `ASSISTANT_ENV`.
- Evidence: `ASSISTANT_ENV` sets `ASSISTANT_OPENSHELL_URL` (`apps/web/e2e/global-setup.ts:36-45`, `apps/desktop/e2e/server.ts:15-23`), and `run` calls `loadConfig` (`main.ts:89`). From Task 2 to Task 7 the assistant server and the desktop assistant tests fail at start. No task runs e2e until 8, so nobody notices.
- Fix: move the four variables into Task 2's Files (both copies). In Task 5, run `--project=assistant` once, since that is where the server first listens on the meter.

## 6. `Meter.listen` has no host, but Task 10 needs one

- Plan: Task 4 `listen(port: number, tls?)`. Task 10: "It listens on `127.0.0.1`, as the fake does." Production bind address: unstated.
- Fix: `listen(port, tls?, host?)`, defaulting to every address (the chart and compose need the sandbox to reach it). Task 10 passes `127.0.0.1`.

## 7. `costOf` overcharges by one micro-dollar on many inputs

- Plan: Task 1, "multiplies by 2 when `fast` and by 1.1 when `usInference` ... and rounds up once at the end". The test's 9,075 → 9,983 passes, so the tests do not catch it.
- Evidence: `node -e`: of the multiples of 10 up to 100,000, 5,524 give `Math.ceil(n*1.1) !== n*11/10`. For example, 50 gives 56.
- Fix: say "integer arithmetic". Sum `tokens * rate` as an integer, multiply by 2 and by 11 or 10, divide once by `10 * 1_000_000` with a ceiling, then add the searches. The largest value is about 1e15, under 2^53. Add one test case such as 50 micro-dollars with United States inference costing 55.

## 8. The silent-meter timer races existing short-deadline tests

- Plan: Task 5, timer `Math.min(30_000, cfg.turnSeconds * 500)` from `init`.
- Evidence: `turn.test.ts:351` (`turnSeconds: 2`, expects `TIMEOUT`), `pool.test.ts:511` and `:666` (`turnSeconds: 1`). The timer becomes 0.5 to 1 s after `init`. On a slow CI machine, `claude`'s first request may reach the meter after that, and the turn ends `MODEL`. Inferred, not run.
- Fix: put a floor under it, for example `Math.min(30_000, Math.max(5_000, cfg.turnSeconds * 500))`. A deadline shorter than 5 s then fires first, and "ends `MODEL` in under 7 seconds" with `turnSeconds` 10 still holds.

## 9. Where `runId` comes from is unstated

- Plan: `MeterTurn.runId`, but `open(userId, onLimit)` takes none. The usage table's `run_id uuid not null`.
- Evidence: the pool has no run id. `grep runId|randomUUID` in `pool.ts` finds nothing.
- Fix: "`open` makes `runId` with `randomUUID()`". Also note that this id links to no `assistant.turn` row, so "usage by conversation can be added" (`:35`) needs more than the table.

## 10. Smaller gaps an implementer would stop on

- `BudgetInputError` maps to `400 INVALID_INPUT` (Task 7), but `apps/server/src/http/errors.ts` is not in Files. Say "add it to `NOTE_ERRORS` in `errors.ts`".
- The TLS test: Node's `fetch` cannot trust a custom CA without undici's `Agent`, and undici is not a dependency (`apps/server/package.json`). Say "with `node:https.request` and `ca`".
- `TEST_METER_KEY` for `global-setup.ts` and `apps/desktop/e2e/server.ts`: `@aios/server/testing` exports `dist/testing/kit.js` only (`apps/server/package.json:11-14`). Say "re-exported from `kit.ts`, as `FakeTurn` is" (web's e2e imports `FakeTurn` from it).
- A fact row is wrong: "A migration loads the same configuration as the server, the assistant's included" (`:90`). `loadMigrationConfig` calls `toConfig` only and never `parseAssistant` (`config.ts:214-218`). So Task 2's "a migration reads neither key nor its file" passes before any change and cannot be the failing test Step 2 expects. Keep it as a guard and say so.
- Task 8: "the usage page shows what the recorded answers cost" reads "the person above", but `personalUser` is new for each test (`fixtures.ts:86`). The test depends on the first test's state and order. Make it script its own answer for its own `personalUser`.
- Line refs: `audit.ts:253` is `:256`, and `skills.test.ts:618` is `:605` (the test is "a database at 0011 that holds a note takes 0012"). Task 1 Step 7 says "Return 0 from `priceFor`'s fallback", but `priceFor` returns a `Price`. Say "a row of zero rates".

## 11. Task 5 should split

It touches about 18 files: `turn.ts`, `pool.ts`, `deps.ts`, `main.ts`, three testing modules, nine test helpers, eight further `createPool` sites, `openshell.sandbox.ts` and `server.md`. It mixes plumbing with three new behaviours. Suggested split, each part green on its own:

- **5a. Every turn goes through a meter.** `runTurn` and `createPool` take the meter. The four variables. `end` and `finally` close the token. `buildDeps` makes the meter, `run` listens on it, and `e2e-assistant.ts` passes `upstream`. The kit shape from finding 1, every caller from finding 2, and `test-key` becomes `TEST_METER_KEY`. Tests: the renamed four-variables test, "each turn has a token of its own", "every ending closes the turn's token", "a turn's usage is recorded", "the kit's assistant goes through a meter" and `app.test.ts`'s buildDeps test. Then the whole server suite and `--project=assistant`. `onLimit` is a no-op here.
- **5b. `LIMIT` and the silent meter.** The `LIMIT` code, `stop("LIMIT")`, the timer (with finding 8's floor), and the tests "crosses the limit", "limit set while an answer is being written", "a stopped turn is still charged", "never reach the meter" and the `pool.test.ts` `LIMIT` row. Then the mutation step and the `server.md` row.

## Checked and fine

- Migration number `0013_budgets` is next (`migrate.ts:25-38`). Both grant allowlists sit where cited (`catalog.test.ts:31-47`, `auth.test.ts:468-484`). The RLS and grant pattern matches `0011`/`0012`. `catalogSuite` checks forced RLS and exact grants (`suites.ts:526`, `:538`). Lock 7301018 is free. `audit_insert` is `with check (true)`, so `budget.reached` written as the person works, a removed person included.
- `withUser` needs no membership (`tx.ts:16-24`), so call 18's insert policy works for a person removed mid-run. `appendAudit` takes its own lock and should come last (`audit.ts:168-180`). `audited` takes a `subjectId` callback (`personal.ts:234-260`).
- The Interfaces agree across tasks: `Served`, `Tokens`, `Rates`, `Price`, `Standing`, `recordUsage`, `standing`, `createMeter`, `Meter.open`, `TURN_HEADER`, `testMeter`, the `createPool` 4-arg form and `buildDeps`'s `test` object. `ServerDeps` has `db`, `log` and `now` (`deps.ts:27`). The only gaps are findings 6 and 9.
- The web side matches its citations: `REFUSED` (`Chat.tsx:76-81`), `ANSWER_ENDED[e.code]` (`:213`), the catch (`:406`), `ANSWER_ENDED` (`copy.ts:206-211`), `useAssistant` reads once, `LABELS` and `FIELDS` (`Audit.tsx`), and `audit-line.test.ts`, `copy.test.ts` and `Skills.test.tsx` exist. No `budget.*` data key is in `FIELDS`, so "no amount" holds.
- The commands exist: `@aios/server` has `test` and `test:sandbox`, `@aios/desktop` has `e2e`, and Playwright has the `main` and `assistant` projects (`playwright.config.ts`). `turbo` is a root devDependency. `check.mjs` pins helm v4.3.2, which is installed. `migrate-all.test.ts` exists. No new `TEST_*` variable is needed, so `turbo.json` and `TEST_ENV` are unchanged.
- Placement: every test that starts `claude` is in a file that already sets `testTimeout: 120_000` (`turn`, `pool`, `routes/assistant`), or the plan's constraint asks for it (`usage.test.ts`). Gateway tests are only in `openshell.sandbox.ts`, which runs under `test:sandbox`. `meter.test.ts` starts no `claude`.
- The e2e meter port 8795 is free (`global-setup.ts:17-25`). The default 8788 equals `PORTS.mailFails`, but no e2e server with the assistant on uses the default.

Not checked: the chart and README line refs beyond `deployment.yaml` and `README.md:483-498`/`:566`; the desktop `standalone.spec.ts:197`; whether claude emits `init` before its first model request under `query()`.
