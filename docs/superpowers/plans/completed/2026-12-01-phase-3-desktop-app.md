# Phase 3: Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One packaged app for macOS and Windows that either connects to an organization's server or runs the whole product on one machine, with no server to deploy and no TCP port open.

**Architecture:** `apps/desktop` is an Electron 45 shell with no product logic of its own. Its window loads the existing web UI from `app://aios`, and a handler in the main process forwards each request to one upstream: in standalone mode a Unix socket or named pipe served by the same server code in a utility process on PGlite, in connect mode the organization's `https` address. The handler keeps cookies in the main process and sets `Origin`. The server gains a second entry point, `startStandalone`, and five small seams. No route learns which mode it runs in.

**Tech Stack:** as phases 1 and 2, plus `electron` 45.5.0, `better-auth` and `@better-auth/electron` 1.7.29, `electron-builder` 26.18.0 with `electron-updater`, `@electric-sql/pglite` 0.6.1 and, for tests only, `@electric-sql/pglite-tools` 0.5.1.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent" to "Calls made in this design", "### Desktop app", "Phases", "Platform support" and "Open and unverified" before any task. The "Owner decisions" table is settled. This plan covers the Phase 3 row.

**Research:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, section "Phase 3 research (2026-12-01)". Its prototypes are in `docs/superpowers/research/phase-3-scripts/`. A fact below that the research marks "Reported", "Read" or "Not run" is marked **Spike first** in the task that depends on it: check it before building on it, and record the result in the research record with "Ran it".

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

**Revision 2 (2026-12-01).** Two independent reviewers read revision 1, one for security and one for whether it could be built. Each finding was checked against the code or the 1.7.28 packages before it was folded in. What changed: a restore keeps the old keys with the old data and can be rolled back, backups are named by key and wait until the key has been seen, the saved session in connect mode is tied to its server, the approval rule covers every path the plugin issues a code on, the approval page builds the app's link itself, the landing order is one line through the desktop tasks, the preloads are CommonJS, and a dozen names, versions and tests were corrected. The list is under "Review, revision 2" at the end.

**Revision 3 (2026-12-01).** The owner decided to move to Better Auth 1.7.29, published 2026-11-28, on this branch. Task 1b does it before anything else is built on Better Auth. The reviews of revision 2 read the 1.7.28 packages, so Task 7 reads the same facts again in the installed 1.7.29 before it relies on them.

**Revision 4 (2026-12-01).** What building Tasks 4 to 8 changed, each recorded in the research record with "Ran it":
- The app does not use `@better-auth/electron`'s client, and the package is not a dependency of `apps/desktop`. Its client will not load under Node, opens the browser itself, accepts any earlier attempt's state, sends the exchange through Node's `fetch` and so Node's certificate list, and its `setupMain` registers the link scheme in every build and adds IPC handlers with no sender check. `apps/desktop/src/connect/client.ts` follows the plugin's wire format and sends the exchange through the app's own sender with `Origin: aios:/`. The server still uses the plugin. Electron stays at 45 because the app's own secure-storage calls are the synchronous ones that 46 removes.
- The `https` upstream is `net.request` on its own session, not `net.fetch`, which refuses a caller-set `Origin` and manual redirects.
- An unpackaged build never registers itself as the handler for `aios:` links. The packaged build's `Info.plist` declares the scheme.
- The restore marker is a journal that names what the restore moves, and recovery decides from it. A crash matrix in `apps/desktop/src/standalone/restore.test.ts` is the evidence.
- Not run by any task so far, and moved to Task 13's acceptance run with the signed build: a sign-in through the real system browser, the local connector port from a real AI client, and whether macOS hands `aios:/auth/callback#token=…` to the app exactly as sent. Run that last check first: if macOS rewrites the link, every real sign-in is ignored. (2026-12-01: run on the signed 0.1.0 it showed only that the app comes forward, because 0.1.0 logs nothing about a link. From 0.1.1 the log has `a link arrived:` with the link's shape, which answers it.)

## Calls made in this plan

The spec and the research do not settle these. Each is open to the owner's correction.

1. **Schemes.** The window is `app://aios`. The app's own pages (mode choice, settings, restore) are `app://shell`, on a second session. The sign-in link is `aios:/auth/callback`. The bundle id is `net.matherly.aios` (owner's decision, 2026-12-01, the `net.matherly.<app>` pattern of the owner's other apps). It was `com.example.aios` in Task 1 and changed before any build left this Mac.
2. **Connect mode uses the same handler as standalone**, with the organization's server as the upstream. The web UI comes from that server, so its version always matches. The window never loads an `https` page directly. The consequence: in connect mode the signed app runs whatever web UI the server sends, as a browser does. Phase 4's vault promises more than that, so its pages will have to ship inside the app.
3. **Desktop sign-in is on for every deployment**, and `AUTH_DESKTOP_SIGN_IN=false` turns it off. The approval page is a new web page, `/desktop-approve`. A sign-in request that carries the desktop query is refused, so the approve button is the only way to a code.
4. **The local connector port does not use OAuth.** It serves `POST /mcp` only, to a caller that sends the connector token as a bearer token. The token is new at each launch, so the person pastes it into their client again after each launch. This follows the spec's "per-launch token" to the letter. A browser sign-in cannot work here, because the standalone person has no password to type.
5. **The standalone account** is `local@standalone.invalid`, named "You", in an organization named "Personal". The web UI hides Sign out, Change password, Members and Teams in standalone.
6. **The backup key is kept in secure storage as well as shown once.** The app needs it to write each backup. "Shown once" is about the screen. The whole backup file is encrypted under it, not only the pepper. The stored key gives a thief nothing new: whoever can read it can read the pepper beside it. A backup file alone opens for nobody without the key.
7. **Backups** are made on request, and daily at launch once the person picks a folder. The newest 7 made under the same backup key are kept, and a backup made under another key is never removed. No backup is written until the person has seen the key. A restore never deletes: it moves the old data folder and its keys aside together.
8. **PGlite moves from 0.6.0 to 0.6.1**, for the `syncToFs()` fix.
8b. **Better Auth moves from 1.7.28 to 1.7.29** (owner's decision, 2026-12-01). `@better-auth/electron` 1.7.29 requires `better-auth` 1.7.29, so the server's five packages move together in Task 1b.
9. **macOS builds are Apple Silicon only.** The spec marks Intel "Not recommended".
10. **Automatic updates run on macOS only.** An unsigned Windows build cannot check an update's signature, so on Windows the app shows a notice with a link to the release page.
11. **Packaging stages the app with `pnpm deploy` and a hoisted layout**, and compiles with `tsc`, with no bundler. Task 1 proves it or replaces it.
12. **The session role is named `aios_embedded`**, as in the prototype, and `migrate` sets it.
13. **Moving from standalone to an organization's server** is the existing export and import. No migration tool is built.

## Global Constraints

- **Pinned versions.** `electron` 45.5.0 exactly. Not 46: the app's own secure-storage calls are the synchronous `safeStorage` functions that 46 removes (Revision 4). `better-auth` and every `@better-auth/*` package the server uses, `@better-auth/electron` among them, at 1.7.29, all the same version (Task 1b moves the server from 1.7.28). `apps/desktop` does not depend on `@better-auth/electron`. `electron-builder` 26.18.0. `electron-updater` 6.8.11 exactly (what `npm view electron-updater version` printed on 2026-12-01, Task 11). `@electric-sql/pglite` 0.6.1. `@playwright/test` 1.65.1, as `apps/web`.
- **One codebase.** `apps/desktop` holds no route, no query and no copy of server code. Standalone starts only through `startStandalone` (Task 3). No file under `apps/server/src/http/` or `apps/server/src/connector/` reads a mode flag. The seams are: `createApp`'s `webRoot` option, `mcpCalls`, `dumpDatabase` and `restoreDatabase`, the session role, and `Config.desktopSignIn`.
- **No TCP port by default.** In standalone the server listens on a socket or pipe only. The connector port opens only after the person turns it on.
- **The socket.** On macOS: `s.sock` inside a folder made with `mkdtemp`, mode 0700, and a path of at most 103 bytes. On Windows: `\\.\pipe\aios-` followed by 32 random hex characters. A name already taken is an error, and the app picks another.
- **The launch token.** 32 random bytes, base64url, new at each launch, sent as `x-launch-token`, compared with `timingSafeEqual`. A request without it answers 401 before any route runs. It never appears in the environment, the arguments, a file or a log line.
- **Cookies stay in the main process.** The handler removes every `set-cookie` from a response and attaches the jar to each request. `document.cookie` in the window is always empty.
- **The handler sets the request's identity.** It drops `cookie`, `origin`, `host`, `x-launch-token`, `x-real-ip` and every `x-forwarded-*` header the page sent, then sets `Origin` to the upstream's own origin. It serves `app://aios` only, on a session that loads nothing else.
- **Secrets live in secure storage only**: the pepper, the Better Auth secret, the local account's password and the backup key. They pass to the utility process in a message, never in its environment. When `safeStorage.isEncryptionAvailable()` is false, standalone does not start.
- **Never a new pepper for an existing database.** If the data folder exists and the secrets cannot be read, the app stops and offers a restore.
- **Every desktop sign-in asks.** No route hands the app a session without the approve request from the approval page. The desktop client id and the plugin's `transfer_token` cookie are refused on every Better Auth path except `/electron/transfer-user`.
- **Certificates.** No code path accepts a certificate the operating system refuses: no `certificate-error` handler, no `setCertificateVerifyProc`, no `ignore-certificate-errors` switch.
- **A saved session belongs to one server.** The stored record names the server's origin, and a record for another origin is discarded before any request is sent.
- **The personal space starts locked at each launch**, in both modes.
- **One instance.** `app.requestSingleInstanceLock()`. A second launch focuses the first.
- **Electron hardening.** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity` left on. A permission handler that denies everything. `setWindowOpenHandler` denies. `will-navigate` allows only the window's own origin. `shell.openExternal` is called from one function with an allowlist. Every IPC handler checks the sender's frame URL. Fuses: `runAsNode`, `nodeOptions` and `nodeCliInspect` off, asar integrity and `onlyLoadAppFromAsar` on.
- **Not in this phase:** an assistant, a tray icon, a login item.
- **Windows.** Nothing in this plan was run on Windows, and no task may record a Windows result that a person or CI did not produce. CI builds the installer and runs the desktop tests on `windows-latest`. `deploy/DESKTOP.md` holds the testers' steps, each marked "not run" until someone runs it.
- **Every rule in `.claude/rules/server.md` and in phase 1 and 2's Global Constraints still holds**: `withUser` and `withSystem` only, every database test on both engines, never open an application transaction while Better Auth holds one, error bodies without database text, generic names (`example.com`), a rate-limit row for each new Better Auth path.
- **Logs.** The app writes the server's lines and its own to `logs/app.log` in its data folder, cut to its last 5 MiB at launch. The lines are the server's existing ones: no body, no query string, no header.

## Conventions for every task

- **Branch:** `phase-3-desktop-app`, created in Task 1 from `main` after the research branch has merged. One commit per task. Stage only the files the task names.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, see them pass, run the whole suite, commit. A task adds steps only where something differs.
- **Run commands:** `docker start aios-test-pg`, then `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/server test <pattern>` (and `@aios/core`, `@aios/web`, `@aios/desktop`), `pnpm turbo run typecheck`, `pnpm lint`, `pnpm --filter @aios/web e2e`, `pnpm --filter @aios/desktop e2e`. Run one suite at a time. Do not set `CI` locally.
- **Test users.** The kit (`apps/server/src/testing/kit.ts`) has `owner`, `admin`, `alice` (editor, team `t1`), `bob` (member, team `t2`), `carol` (member, team `t1`) and `mallory` (signed in, not a member).
- **Test lists.** Each test is a name and the exact result it asserts. One test per line.
- **A behaviour's test must fail when the behaviour is removed.** Remove it once and watch the test fail before the commit.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use.
- **Desktop unit tests run under Node, without Electron.** A module that needs an Electron API takes it as an argument. Only `main.ts`, the two preload files and `standalone/server-process.ts` import `electron`.
- **Preloads are CommonJS.** A sandboxed preload cannot be an ES module and can `require` only `electron`. The two preloads are `preload-shell.cts` and `preload-app.cts`, they compile to `.cjs`, they import nothing but `electron`, and their channel names are written out in them. `ipc.test.ts` checks those names against the channel table. Where a task below says `preload-shell.ts` or `preload-app.ts`, it means these files.
- **Desktop browser tests** use Playwright's `_electron.launch` on the compiled, unpackaged app with a fresh `--user-data-dir`. A packaged build has `nodeCliInspect` off and cannot be driven this way: Task 1's `check-packaged.mjs` covers it.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **The secrets are gone but the data is there** (a new macOS account, a restored disk image, a cleared keychain). The app says the notes cannot be opened without a backup, offers a restore, and makes no new pepper. Task 5.
2. **A second copy of the app is started.** It focuses the first window and never opens the data folder. Task 5.
3. **The local database does not open, or the server process dies.** The app shows what happened and the restore button. It does not delete or repair the folder, and it does not restart in a loop. Tasks 5 and 6.
4. **The wrong backup key, or a file that is not a backup.** The restore is refused with one sentence, and the existing data is untouched. Task 6.
5. **The browser never returns to the app** (another program holds the link scheme, or the person closed the tab). After 2 minutes the app says so and offers to try again. A second attempt does not reuse the first one's state. Task 8.

## Landing Order

```
1 → 1b → 2 → 3 → 4 → 5 → 6 → 8 → 9 → 11 → 12 → 13
2 → 7 → 10        (7 before 8, 10 before 11)
```

Tasks 5, 6, 8, 9 and 11 all edit `main.ts`, `ipc.ts` and the shell pages, so they are built one after another. Tasks 7 and 10 touch only the server, the web UI and CI. They can be built beside 3 to 6, but one after the other: both edit `packages/core/src/testing/engines.ts`, and Task 10 edits `ci.yml` after Task 1. Tasks 5, 6, 7, 8 and 9 change what a person sees. Each ends with a check in the real app or a real browser before its commit. Task 12 needs the owner. Everything before it is buildable without the owner.

## File Structure

```
apps/desktop/
  package.json  tsconfig.json  tsconfig.build.json  vitest.config.ts
  electron-builder.yml  playwright.config.ts
  build/entitlements.mac.plist
  scripts/stage.mjs            pnpm deploy into a hoisted folder for the packager
  scripts/check-packaged.mjs   runs a packaged build and checks it
  src/
    main.ts                    lifecycle: one instance, mode, windows, quit
    harden.ts                  session and window rules
    settings.ts                the plain settings file
    secrets.ts                 the secure-storage file
    ipc.ts                     the channel table and the sender check
    update.ts                  electron-updater, macOS only
    transport/jar.ts           CookieJar
    transport/forward.ts       request and response mapping
    transport/socket.ts        socket or pipe name, and a fetch over it
    transport/handler.ts       protocol.handle on the product session
    standalone/server-process.ts   the utility process entry
    standalone/supervisor.ts       fork, start, stop, crash
    standalone/first-run.ts        make the secrets, sign in
    standalone/backup.ts           the backup file format
    connect/address.ts         check and probe a server address
    connect/client.ts          the Better Auth Electron client and its storage
    preload-shell.cts  preload-app.cts
    shell/index.html  shell/shell.ts  shell/shell.css
  e2e/
apps/server/src/
  standalone.ts               startStandalone, restoreStandalone
  connector/mount.ts          exports mcpCalls
  http/app.ts                 createApp(deps, opts)
  auth/auth.ts                electron plugin, hooks, limits
  testing/desktop.ts          a test desktop client
packages/core/src/
  desktop.ts                  DESKTOP_SCHEME and friends, exported as @aios/core/desktop
  db/connect.ts               session role, dumpDatabase, restoreDatabase
  db/migrate.ts               resets and sets the session role on PGlite
  testing/engines.ts          createTestDatabase
  testing/dump.ts             dumpSql
apps/web/src/
  desktop.ts                  the type of window.aiosDesktop
  pages/DesktopApprove.tsx
deploy/DESKTOP.md             install, tester steps, what is known and how
.github/workflows/desktop.yml
```

---

### Task 1: The package, and a packaged build that runs

No packager has been run against this pnpm workspace, and PGlite has not been opened from inside a packaged archive or under fuses. This task settles those before anything rests on them. Its `main.ts` and `server-process.ts` are the research prototype, cut down. Later tasks replace them. The packaging stays.

**Files:**
- Create: `apps/desktop/package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `electron-builder.yml`, `scripts/stage.mjs`, `scripts/check-packaged.mjs`, `src/main.ts`, `src/standalone/server-process.ts`, `src/transport/socket.ts`, `src/transport/socket.test.ts`
- Modify: `pnpm-workspace.yaml` (add `apps/desktop` by name, and allow `electron`'s install script), `pnpm-lock.yaml`, `biome.json` (`files.includes` gains `apps/desktop/**`), `.gitignore` (`apps/desktop/release/`, `apps/desktop/stage/`), `.github/workflows/ci.yml` (`ELECTRON_SKIP_BINARY_DOWNLOAD: "1"` in both jobs), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `docs/superpowers/research/phase-3-scripts/transport-main.cjs` and `transport-server.mjs` as the model; `createAdaptorServer` from `@hono/node-server`; `PGlite` from `@electric-sql/pglite`.
- Produces:
  - Package `@aios/desktop`, private, `"main": "dist/main.js"`, `"type": "module"`, scripts `build` (`tsc -p tsconfig.build.json`, then copy `src/shell/` to `dist/shell/`), `typecheck`, `test` (`vitest run`), `e2e`, `stage`, `package:dir` (`pnpm -w turbo run build --filter=@aios/desktop... --filter=@aios/web`, so the staged server and web UI are never stale, then `stage`, then `electron-builder --dir`), `package` and `check:packaged`.
  - `socketName(platform: NodeJS.Platform, tmp: string): { path: string; cleanup(): void }` in `transport/socket.ts`. On `win32` it returns the pipe name and a no-op cleanup.
  - `scripts/check-packaged.mjs <path to the packaged app>`: starts it with a fresh `--user-data-dir` and `--mode=standalone`, waits up to 60 s for the line `standalone ready` in `logs/app.log` (as built: there is no `--mode` switch; the check passes `--check-only` and waits for `window loaded`), lists the listening TCP sockets of the app's processes (`lsof -nP -iTCP -sTCP:LISTEN -a -p <pids>` on macOS, `Get-NetTCPConnection -State Listen -OwningProcess <pid>` on Windows), quits it, and exits non-zero when the line is missing or any socket is listed.

Decisions:
- `vitest.config.ts` merges `vitest.base.ts`, as `repo-rules.test.ts` requires.
- `turbo.json` needs no new task: `build` and `test` already depend on `^build`.
- `stage.mjs` runs `pnpm --filter @aios/desktop deploy --prod` into `apps/desktop/stage/` with a hoisted `node_modules`, then copies `apps/web/dist/` to `stage/web/`. `electron-builder.yml` packs `stage/`. `@aios/server`, `@aios/core` and `@aios/skills` arrive as real folders with their `dist/`.
- `electron-builder.yml` in this task: `appId: com.example.aios`, `productName: AIOS`, `directories.output: release`, `asar: true`, the fuses from Global Constraints, `mac.target` `dir` and `win.target` `dir`. Signing is off: `CSC_IDENTITY_AUTO_DISCOVERY=false`.
- The app honours `--mode=standalone` or `--mode=connect` only when no mode is saved yet. Tests and `check-packaged.mjs` use it. It is documented in `DESKTOP.md`. (As built: there is no `--mode` switch; the check waits for `window loaded`.)
- **Spike first**, each answered by running it and recorded:
  1. `allowBuilds` in `pnpm-workspace.yaml` lets `electron` run its install script on pnpm 12.23.0 (the plan review ran a scratch install). Confirm it in this workspace.
  2. `pnpm deploy` with a hoisted layout produces a folder electron-builder packs with no symbolic link pointing outside it. If not, bundle `main.ts`, the preloads and `server-process.ts` with `esbuild`, keep `@electric-sql/pglite` external, and say so in "Calls made in this plan".
  3. PGlite opens and writes from inside the archive. If it cannot read its `.wasm` and `.data` files there, add `asarUnpack` for `**/node_modules/@electric-sql/pglite/**` and record that asar integrity does not cover them.
  4. `utilityProcess.fork` starts with all five fuses set, and `ELECTRON_RUN_AS_NODE=1 <binary> -e "process.exit(7)"` does not exit with 7. If the utility process does not start, turn the fuses on one at a time, leave off only the one that stops it, and record which and why in `DESKTOP.md`.
  5. Whether electron-builder 26.18.0 sets fuses from its own configuration (`electronFuses`) or needs an `afterPack` hook with `@electron/fuses`.
  6. A page on a second session cannot reach the handler registered on the first: repeat the prototype's foreign-page test from `session.fromPartition("other")`. If it can, stop and report: the cookie jar's safety rests on this, and the design needs another look before Task 4.
  7. `safeStorage` encrypts and decrypts with no prompt in three places: under Playwright's `_electron.launch` on this Mac, in an unsigned packaged build, and in a second unsigned packaged build made after a code change (the research read that unsigned builds get inconsistent secure storage, and a rebuilt binary may lose access to the first one's key).
  8. `open "aios:/auth/callback?x=1"` reaches the packaged build's `open-url` event, and a blob download from the window (the export button's route) saves a file. If the link does not arrive, read electron-builder's `protocols` key and try again with it. If the download fails, add a `will-download` handler on the product session that opens a save dialog.
- If spike 7 fails under Playwright, `secrets.ts` (Task 5) takes a plain vault only when `app.isPackaged` is false and `AIOS_TEST_VAULT=plain` is set. A packaged build never reads that variable.
- If spike 7 fails in an unsigned packaged build, `check:packaged` cannot run standalone there. It then passes `--check-only`, which a build honours only when its executable is not signed with a Developer ID: the app starts the server on a throwaway folder with keys held in memory and writes nothing to secure storage. Record it, and say in `DESKTOP.md` that an unsigned macOS build cannot keep notes. Task 11's CI repeats this spike on `macos-latest`, where the keychain may be locked.

Tests (`socket.test.ts`):
- `a macOS socket path is inside a 0700 folder and at most 103 bytes`: with `tmp` set to a 40-character path.
- `a tmp folder too long for a socket falls back to /tmp`: with `tmp` of 100 characters, the path starts with `/tmp/` and is at most 103 bytes.
- `a Windows pipe name is \\.\pipe\aios- and 32 hex characters`, and two calls differ.
- `cleanup removes the folder`.

- [ ] **Step 1:** `git switch -c phase-3-desktop-app main`. Add the package and the workspace entries. Run spike 1. `pnpm install`.
- [ ] **Step 2:** Write `socket.test.ts`. Run. Expected: fail, `socketName` is not defined. Implement. Pass.
- [ ] **Step 3:** Write the cut-down `main.ts` and `server-process.ts`: a Hono app on the socket that opens PGlite in the data folder, creates one table, and answers `GET /` with a page and `GET /api/rows` with a count. The main process logs `standalone ready` when the utility process says so.
- [ ] **Step 4:** `pnpm --filter @aios/desktop package:dir`. Run spikes 2 to 8 against the result. Apply the matching decision for each failure.
- [ ] **Step 5:** `pnpm --filter @aios/desktop check:packaged` exits 0 and lists no TCP socket. Break it once (make the server process listen on a port) and see it exit non-zero.
- [ ] **Step 6:** Whole suite, typecheck, lint. Record every spike in the research record. Commit: "Add the desktop package and prove a packaged build runs the server".

### Task 1b: Better Auth 1.7.29

The server runs Better Auth 1.7.28. `@better-auth/electron` 1.7.29 requires `better-auth` 1.7.29, and Tasks 3, 7 and 8 build on Better Auth. This task moves the server first, alone, so a failure has one cause.

**Files:**
- Modify: `apps/server/package.json` (`better-auth`, `@better-auth/cimd`, `@better-auth/mcp`, `@better-auth/oauth-provider`, `@better-auth/sso`, each exactly `1.7.29`), `pnpm-lock.yaml`, `apps/server/src/migrate-all.ts` (the comment's version), `deploy/README.md` (the `@better-auth/sso` line's version, after checking it), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

Decisions:
- Nothing under `docs/superpowers/research/` scripts or the phase 1 and 2 plans changes: they record what was run at 1.7.28.
- What 1.7.29 changes, read from its release notes on 2026-12-01 (inferred from the notes, not run): bug fixes only. `createVerificationValue` and `updateVerificationByIdentifier` may now return `null`; nothing under `apps/` or `packages/` calls either. The Electron transfer and the single sign-on and OAuth provider flows fail with an error, not a code, when a `verification.create.before` hook blocks the write; this server sets no such hook.
- **Check, each recorded in the research record with "Ran it":**
  1. The lockfile holds one copy of `better-auth` and one of `@better-auth/core`, both 1.7.29 (`pnpm why better-auth`, `pnpm why @better-auth/core`).
  2. `authStatements` (`apps/server/src/migrate-all.ts`) accepts every statement 1.7.29 emits, on a fresh database on both engines. If 1.7.29 emits a statement the list refuses, stop and report: a schema change in a patch release needs a look before it is allowed.
  3. The auth migrations run against a database that already holds phase 2 data: a scratch database migrated and seeded on `main` at 1.7.28, then migrated at 1.7.29. Expected: no statement runs, or only ones `authStatements` allows.
  4. `deploy/README.md` says "`@better-auth/sso` 1.7.28 sends no `nonce`". Read the installed 1.7.29 and correct the version, or the sentence if it no longer holds, and say how it is known.
- No test is added: no behaviour of this server changes. If the suite needs a change to pass, that change and its reason go in the report.

- [ ] **Step 1:** Set the five versions. `pnpm install`. Run check 1.
- [ ] **Step 2:** The whole suite on both engines, one package at a time, then typecheck, lint and `pnpm --filter @aios/web e2e`. Expected: the same counts as `main`. If not, stop and report.
- [ ] **Step 3:** Checks 2 to 4. Update the comment and the README line.
- [ ] **Step 4:** Commit: "Move Better Auth to 1.7.29".

### Task 2: The restricted session role on PGlite

On PGlite a query outside a transaction runs as the superuser, and Better Auth runs on that same connection. The spec's guard is a session role. The prototype ran it on a toy table only.

**Files:**
- Modify: `packages/core/package.json` and `pnpm-lock.yaml` (PGlite 0.6.1), `packages/core/src/db/connect.ts`, `packages/core/src/db/migrate.ts`, `packages/core/src/testing/suites.ts`, `apps/server/src/http/app.test.ts`
- Create: `packages/core/src/db/session-role.test.ts`

**Interfaces:**
- Consumes: `handlesOf`, `openDatabase`, `migrate`, `forEachEngine`, `asBareApp` (in `db/tx.ts`), `asOwner`.
- Produces: `EMBEDDED_ROLE = "aios_embedded"` in `connect.ts`, not exported from the package entry. After `migrate` or `openDatabase` on a migrated PGlite folder, the connection's `current_user` is `aios_embedded`.

Decisions:
- On PGlite, `migrate` runs `reset role` on its connection before its first statement. After the last migration it runs, as the superuser, an idempotent block that creates `aios_embedded` with `nologin nosuperuser nobypassrls in role aios_app, aios_auth`, then `set role aios_embedded`. Creating a role needs the superuser, and every migration after the first runs as `aios_owner`, so this cannot be a numbered migration.
- `asAuth` in `migrate.ts` ends with `reset role` on PGlite. It keeps that. The `set role` above comes after it.
- `openPglite` runs `set role aios_embedded` after `waitReady` when `pg_roles` has that role. A fresh folder has none yet, and `migrate` sets it.
- `set local role aios_app` and `set local role aios_owner` inside a transaction still work, because PostgreSQL checks them against the session user. The prototype showed the first. This task's suite shows the second.
- This stops a mistake, not hostile code: `reset role` undoes it. The comment at the `set role` says so.
- PostgreSQL is untouched. Its pools already connect as the roles.
- `apps/server/src/http/app.test.ts` has a helper, `asTableOwner`, that runs a plain `reset role` inside a transaction. A plain `reset role` outlives the transaction, so on PGlite it would leave the rest of that file running as the superuser. Make it restore the role it found: read `current_user` first and `set role` back to it in a `finally`.

Tests:
- `suites.ts`: remove the PGlite skip from `an aios_app query outside a transaction sees 0 rows in every app table`. It now runs on both engines.
- `suites.ts`, in `catalogSuite`: `a bare schema change is refused`: `asBareApp` running `create table app.x (a int)` rejects with `permission denied`, on both engines.
- `session-role.test.ts` (PGlite, a temporary folder on disk):
  - `after migrate the session is aios_embedded`: a bare `select current_user` returns `aios_embedded`.
  - `the role is not a superuser, has no BYPASSRLS, and is a member of exactly aios_app and aios_auth`.
  - `migrate runs a second time on a restricted database`: resolves, and `current_user` is `aios_embedded` afterwards.
  - `a reopened folder starts restricted`: close, `openDatabase` again, `current_user` is `aios_embedded`.
  - `asOwner still works`: `asOwner` selecting `current_user` returns `aios_owner`.
- `app.test.ts`: `the session role is back after the migrations-table test`: after the test that uses `asTableOwner`, a bare `select current_user` on PGlite returns `aios_embedded`.

- [ ] **Step 1:** Bump PGlite to 0.6.1. Run the whole suite on both engines before any other change. Expected: pass. If not, stop and report.
- [ ] **Step 2:** Write the tests and remove the skip. Run. Expected: fail on PGlite, the bare query sees rows.
- [ ] **Step 3:** Implement. Run `@aios/core`, then `@aios/server` (Better Auth now runs under the role), on both engines.
- [ ] **Step 4:** `pnpm --filter @aios/web e2e`, since the built server opens PGlite the same way.
- [ ] **Step 5:** Record "ran against the real migrations" in the research record. Commit: "Drop PGlite's session to a restricted role after migrating".

### Task 3: The standalone entry point

**Files:**
- Create: `apps/server/src/standalone.ts`, `apps/server/src/standalone.test.ts`
- Modify: `apps/server/package.json` (`exports` gains `./standalone`), `apps/server/src/http/app.ts`, `apps/server/src/http/app.test.ts`

**Interfaces:**
- Consumes: `loadConfig`, `openDatabase` from `@aios/core`; `migrateAll` from `./migrate-all.js`; `buildDeps` from `./main.js`; `prepareBootstrap`, `completeWithToken` from `./auth/bootstrap.js`; `pruneDelistedClients`, `seedClients` from `./connector/clients.js`; `createApp`; `createAdaptorServer` from `@hono/node-server`.
- Produces:
  - `createApp(deps: ServerDeps, opts?: { webRoot?: string }): Hono<AppEnv>`. `webRoot` replaces the `WEB_ROOT` constant when given.
  - In `standalone.ts`:
    ```ts
    export type StandaloneOptions = {
      /** PUBLIC_URL, PGLITE_DIR, BETTER_AUTH_SECRETS, PERSONAL_KEY_PEPPER. Never process.env. */
      env: Record<string, string>;
      socketPath: string;
      launchToken: string;
      account: { email: string; password: string };
      webRoot: string;
      log: (line: string) => void;
    };
    export type Standalone = { firstRun: boolean; deps: ServerDeps; close(): Promise<void> };
    export function startStandalone(opts: StandaloneOptions): Promise<Standalone>;
    export const STANDALONE_NAMES = { name: "You", organizationName: "Personal" };
    ```

Decisions:
- Order inside `startStandalone`: `loadConfig(opts.env)`, refuse unless `config.engine` is `"pglite"` and `PGLITE_DIR` is set, `migrateAll`, `openDatabase`, `buildDeps`, `prepareBootstrap`. When it returns a token, call `completeWithToken(deps, { token, ...opts.account, ...STANDALONE_NAMES })` and set `firstRun`. The token never leaves the function and is never logged. Then `pruneDelistedClients` and `seedClients`, as `main` does. Then listen.
- `bootstrap.ts` does not change. A crash between the claim and the finish is recovered by `prepareBootstrap` at the next start, as today.
- The listener is `createAdaptorServer({ fetch })` with `server.listen(opts.socketPath)`. `fetch` checks `x-launch-token` first and answers 401 `{ error: { code: "NO_LAUNCH_TOKEN", message: "Not allowed" } }` without calling the app. On macOS it then sets the socket's mode to 0600.
- `PUBLIC_URL` is `http://localhost`, so the server's localhost rules for cookies and unlock apply. The caller sets it.
- `close()` stops the listener, calls `deps.unlock.stop()` and awaits `deps.db.close()`, which is what flushes PGlite.
- `startStandalone` does not import `electron`. It runs under plain Node in its tests.
- **Spike first:** Better Auth's rate limiter when a request carries no client address. Send `/api/auth/sign-in/email` five times over the socket with no `x-real-ip`. Record what it does. The app's handler always sets `x-real-ip: 127.0.0.1` in standalone (Task 4), so this decides only whether `startStandalone` must refuse a request without that header.

Tests (`standalone.test.ts`, a temporary folder, PGlite; each request is sent over the socket with `node:http`):
- `the first start creates the account and the second does not`: `firstRun` is true, then false after `close` and a second start on the same folder, and `auth."user"` holds one row.
- `it listens on the socket and on no TCP port`: `server.address()` is the socket path, a string.
- `a request without the launch token answers 401`, and one with a wrong token of the same length does too.
- `the account signs in with the given password and reaches /api/me`: `POST /api/auth/sign-in/email` with `Origin: http://localhost`, then `GET /api/me` with the cookie answers 200 with `orgRole` `"owner"` and no `mustChangePassword`.
- `the web UI is served from webRoot`: with a temporary folder holding `index.html`, `GET /` answers it, and `GET /notes/x` answers it too.
- `a PostgreSQL configuration is refused`: `env` with `DATABASE_URL` rejects with `ConfigError`.
- `the bootstrap token and the password never reach the log`: collect `log` lines across a first start: none contains the password, and none contains "one-time token".
- `close lets the folder be opened again`: start, write a note through the API, close, start again, read the note.
- `app.test.ts`: `createApp with webRoot serves that folder`.

- [ ] **Step 1:** Run the spike. Write the tests. Run. Expected: fail, `startStandalone` is not defined.
- [ ] **Step 2:** Implement. Run on both engines for `app.test.ts`.
- [ ] **Step 3:** Whole suite, typecheck, lint. Commit: "Add a standalone entry point that serves a socket and creates its own account".

### Task 4: The window, the handler and the hardening

**Files:**
- Create: `apps/desktop/src/transport/jar.ts`, `jar.test.ts`, `transport/forward.ts`, `forward.test.ts`, `transport/handler.ts`, `src/harden.ts`, `harden.test.ts`, `apps/desktop/playwright.config.ts`, `apps/desktop/e2e/transport.spec.ts`
- Modify: `apps/desktop/src/main.ts`, `src/standalone/server-process.ts`, `src/transport/socket.ts`, `apps/desktop/package.json`

**Interfaces:**
- Consumes: `startStandalone`, `StandaloneOptions` from `@aios/server/standalone`; `socketName`.
- Produces:
  - `class CookieJar { store(setCookie: string[]): void; header(): string | undefined; clear(): void; toJSON(): Record<string, string>; static from(saved: Record<string, string>): CookieJar }`
  - `type Upstream = { kind: "socket"; socketPath: string; token: string; origin: "http://localhost" } | { kind: "https"; origin: string }`
  - `APP_ORIGIN = "app://aios"`.
  - `toUpstream(request: Request, upstream: Upstream, jar: CookieJar): { url: string; method: string; headers: Record<string, string> } | Response`. A `Response` is a refusal.
  - `fromUpstream(status: number, headers: Record<string, string | string[]>, body: ReadableStream | null, method: string, upstream: Upstream, jar: CookieJar): Response`
  - `fetchOverSocket(socketPath: string, init: { path: string; method: string; headers: Record<string, string>; body?: ReadableStream | null }): Promise<{ status: number; headers: Record<string, string | string[]>; body: ReadableStream }>` in `transport/socket.ts`.
  - `registerHandler(ses: Electron.Session, getUpstream: () => Upstream | undefined, jar: CookieJar): void` in `handler.ts`.
  - `mayNavigate(url: string, own: string): boolean` and `mayOpenExternally(url: string, allowed: { server?: string }): boolean` in `harden.ts`.
  - `hardenSession(ses: Electron.Session): void` and `hardenWindow(win: Electron.BrowserWindow, own: string): void`.
  - The utility process's messages. From main: `{ type: "start"; options: Omit<StandaloneOptions, "log"> }`, `{ type: "stop" }`. To main: `{ type: "ready"; firstRun: boolean }`, `{ type: "log"; line: string }`, `{ type: "failed"; name: string }`.

Decisions:
- `protocol.registerSchemesAsPrivileged` for `app` with `standard`, `secure`, `supportFetchAPI` and `stream`, before `app.whenReady()`.
- The product window uses `session.fromPartition("aios")`, not persistent. The shell pages (Task 5) use `session.fromPartition("shell")`. Each session gets its own `protocol.handle("app", ...)`.
- `toUpstream`: a URL whose host is not `aios` is a 400. Drop the headers Global Constraints lists. Set `origin` to `upstream.origin`, `host` to that origin's host, `cookie` from the jar. For a socket also set `x-launch-token` and `x-real-ip: 127.0.0.1`.
- `fromUpstream`: move every `set-cookie` into the jar. Drop `connection`, `keep-alive` and `transfer-encoding`. Rewrite a `location` whose parsed origin (`new URL(location, upstream.origin).origin`) equals `upstream.origin` to `APP_ORIGIN` plus its path, query and fragment. A string-prefix match would also catch `https://notes.example.com.evil.example`. A 204, a 304 or a `HEAD` gets a null body.
- `CookieJar.store` keeps a cookie by name, removes it when `Max-Age` is 0 or less or `Expires` is in the past, and ignores `Domain` and `Path`: there is one upstream. It keeps a `__Secure-` name as sent.
- The `https` upstream uses Electron's `net.fetch`, so the operating system's certificate store and proxy apply. It never follows a redirect itself and never uses a session's cookie store. **Spike first:** read Electron 45's `net.fetch` options and confirm with a local server: `redirect: "manual"` passes a 302 through, `credentials: "omit"` sends no stored cookie, a streamed request body needs `duplex: "half"`, and the `Origin`, `Host` and `Cookie` headers the handler sets arrive at the server as set. Connect mode depends on the last one. If `net.fetch` drops or rewrites any of them, use `net.request` on a session made for the purpose with no cookie store, and record it.
- The utility process receives its options in the `start` message. `utilityProcess.fork` is given an empty `env` apart from `PATH`.
- Logging: `main.ts` appends each `log` message to `logs/app.log`.
- `mayOpenExternally` allows only: an `https:` URL on `allowed.server`'s origin, and `https://github.com/` paths under this repository's releases. Everything else is false. `http://localhost` and `http://127.0.0.1` on `allowed.server`'s origin are allowed too, for a local test server.

Tests:
- `jar.test.ts`: `stores a cookie and returns it as a header`; `a second value for one name replaces the first`; `Max-Age=0 removes it`; `an Expires in the past removes it`; `two cookies join with "; "`; `an empty jar gives undefined`; `toJSON and from round-trip`.
- `forward.test.ts`:
  - `a request for another host is refused with 400`.
  - `the page's cookie, origin, x-launch-token, x-real-ip and x-forwarded-for are replaced`: a request carrying all five to a socket upstream leaves with `origin: http://localhost`, the jar's cookie, the upstream's token, `x-real-ip: 127.0.0.1` and no `x-forwarded-for`.
  - `an https upstream gets no launch token and no x-real-ip`.
  - `set-cookie goes to the jar and not to the page`: the returned `Response` has no `set-cookie`, and `jar.header()` holds it.
  - `a redirect to the upstream's own origin is rewritten to app://aios`, and `a redirect elsewhere is left as sent`, and `a redirect to https://notes.example.com.evil.example is left as sent` with upstream `https://notes.example.com`.
  - `a 204 has no body`.
- `harden.test.ts`: `mayNavigate` is true for `app://aios/notes` with own `app://aios`, false for `app://shell/`, `https://example.com/` and `file:///etc/passwd`; `mayOpenExternally` is true for `https://notes.example.com/sign-in` with that server, false for `https://evil.example.com/`, `file:///x`, `javascript:alert(1)` and `aios:/auth/callback`.
- `transport.spec.ts` (the unpackaged app, `--mode=standalone` (as built: there is no `--mode` switch; the specs choose "On this computer only"), a fresh data folder, and for this task a fixed test account passed by `AIOS_E2E_ACCOUNT` that only an unpackaged build reads):
  - `the window loads the web UI from app://aios`: `location.origin` is `app://aios`, `isSecureContext` is true, and the page's heading is the web UI's.
  - `the page cannot see a cookie`: after a sign-in posted from the page, `document.cookie` is `""` and `GET /api/me` answers 200.
  - `the page has no Node`: `typeof require` and `typeof process` are both `"undefined"`.
  - `a new window is refused`: `window.open("https://example.com")` returns null.
  - `navigation away is refused`: `location.href = "https://example.com"` leaves the URL on `app://aios`.
  - `a page on another session cannot reach the handler`: a hidden window on `session.fromPartition("other")` fetching `app://aios/api/me` fails.
  - `every permission is denied`: `navigator.permissions.query({ name: "geolocation" })` is `denied`, and `navigator.mediaDevices.getUserMedia({ audio: true })` rejects.
  - `no process of the app listens on TCP`: the listing from `check-packaged.mjs`'s function, for the app's pids, is empty.
  - `a 50 MiB import arrives whole and a 51 MiB one gets the server's 413`.

- [ ] **Step 1:** Run the spike. Write the unit tests. Run. Expected: fail. Implement `jar.ts`, `forward.ts`, `harden.ts`. Pass.
- [ ] **Step 2:** Write `transport.spec.ts`. Replace Task 1's prototype `main.ts` and `server-process.ts` with the real wiring. Run the browser tests. Expected: pass.
- [ ] **Step 3:** `pnpm --filter @aios/desktop package:dir` still builds. `check:packaged` is not run in this task: a packaged build has no account or keys until Task 5 gives it secrets, so it cannot reach `standalone ready`. Task 5 runs it again.
- [ ] **Step 4:** Commit: "Load the web UI through a main-process handler with its own cookie jar".

### Task 5: Standalone first run

**Files:**
- Create: `apps/desktop/src/settings.ts`, `settings.test.ts`, `src/secrets.ts`, `secrets.test.ts`, `src/standalone/first-run.ts`, `first-run.test.ts`, `src/standalone/supervisor.ts`, `supervisor.test.ts`, `src/ipc.ts`, `ipc.test.ts`, `src/preload-shell.ts`, `src/preload-app.ts`, `src/shell/index.html`, `shell/shell.ts`, `shell/shell.css`, `apps/desktop/e2e/standalone.spec.ts`, `apps/web/src/desktop.ts`
- Modify: `apps/desktop/src/main.ts`, `apps/web/src/pages/Shell.tsx`

**Interfaces:**
- Consumes: Task 4's `Upstream`, `CookieJar`, `fetchOverSocket`, `registerHandler`, the utility-process messages; `safeStorage`, `app.requestSingleInstanceLock`, `utilityProcess` from Electron.
- Produces:
  - `type Settings = { mode?: "standalone" | "connect"; serverUrl?: string; connector: { enabled: boolean; port: number }; backupDir?: string; lastBackupAt?: string }`, `loadSettings(dir: string): Settings`, `saveSettings(dir: string, s: Settings): void`. Default `connector` is `{ enabled: false, port: 47800 }`.
  - `type Vault = { available(): boolean; seal(text: string): Buffer; open(sealed: Buffer): string }`.
  - `type Secrets = { pepper: string; authSecret: string; password: string; backupKey: string; backupKeySeen: boolean }`. `pepper` and `backupKey` are 32 random bytes in base64.
  - `readSecrets(dir: string, vault: Vault): Secrets | "missing" | "unreadable"`, `writeSecrets(dir: string, vault: Vault, s: Secrets): void` (a temporary file, then a rename), `newSecrets(): Secrets`.
  - `type StartPlan = { kind: "start"; secrets: Secrets; firstRun: boolean } | { kind: "blocked"; reason: "storage-unavailable" | "secrets-missing" }`
  - `planStart(state: { dataExists: boolean; secrets: Secrets | "missing" | "unreadable"; vaultAvailable: boolean }): StartPlan` in `first-run.ts`.
  - `standaloneEnv(secrets: Secrets, dataDir: string): Record<string, string>` and `LOCAL_ACCOUNT_EMAIL = "local@standalone.invalid"`.
  - `signInLocal(upstream: Upstream, jar: CookieJar, password: string): Promise<void>`.
  - `createSupervisor(deps: { fork(): UtilityLike; log(line: string): void }): { start(options): Promise<{ firstRun: boolean }>; stop(): Promise<void>; onExit(fn: (expected: boolean) => void): void }`.
  - `mayCall(channel: string, senderUrl: string, mode: Settings["mode"]): boolean` in `ipc.ts`.
  - `window.aiosShell` (shell pages only): `state(): Promise<ShellState>`, `chooseStandalone(): Promise<void>`, `retry(): Promise<void>`, `onState(fn): void`. Later tasks add to it.
  - `window.aiosDesktop` (the product window, standalone only): `{ mode: "standalone" }`. Task 6 adds to it. Its type is declared in `apps/web/src/desktop.ts`.
  - `type ShellState = { view: "choose" } | { view: "starting" } | { view: "blocked"; reason: "storage-unavailable" | "secrets-missing" | "database" | "server-stopped" } | { view: "settings"; mode: "standalone" | "connect" }`. Later tasks add views.

Decisions:
- `planStart`, the whole table:

  | Data folder | Secrets | Vault | Result |
  |---|---|---|---|
  | any | any | unavailable | blocked, `storage-unavailable` |
  | absent | missing | available | start, new secrets written first, `firstRun` |
  | absent | present | available | start with them, `firstRun` |
  | present | present | available | start |
  | present | missing or unreadable | available | blocked, `secrets-missing` |
  | absent | unreadable | available | blocked, `secrets-missing` |

  The secrets are written before the data folder is made, so a crash between the two leaves row three, not row five.
- `standaloneEnv` returns `PUBLIC_URL: "http://localhost"`, `PGLITE_DIR`, `BETTER_AUTH_SECRETS: "1:" + authSecret`, `PERSONAL_KEY_PEPPER`, `AUTH_OAUTH_CLIENT_HOSTS: "none"` and `AUTH_DESKTOP_SIGN_IN: "false"`. A standalone server has no browser sign-in, so the desktop sign-in routes stay closed there. Until Task 7 adds that setting, `loadConfig` ignores the name.
- The data folder is `data/` inside the app's `userData`. The secrets file is `secrets.bin` beside it, mode 0600. `settings.json` holds no secret.
- **The app signs in itself.** After `ready`, `signInLocal` posts `/api/auth/sign-in/email` over the socket and the jar keeps the cookies. The jar is not saved in standalone, so each launch is a new session and the personal space starts locked. When `GET /api/me` answers 401 later, the handler calls `signInLocal` once and repeats that one request.
- **One instance.** `requestSingleInstanceLock()` is the first call in `main.ts`. Without the lock the app quits before it reads the settings. `second-instance` focuses the window.
- **Lifetime.** The server lives as long as the app, not the window. On macOS closing the window leaves both running, and the dock icon opens a new window. `before-quit` sends `stop`, waits up to 5 s for the process to exit, then kills it.
- **A server that stops unexpectedly** shows the blocked view with `server-stopped` and a "Start again" button. The app does not restart it on its own. A `failed` message at start shows `database`.
- **The shell window** is small, on the `shell` session, with `preload-shell.ts`. Its copy:
  - Choose: heading "How do you want to use AIOS?", buttons "On this computer only" and "Connect to my organization's server", and under the first "Your notes stay on this computer. Nothing is sent to a server."
  - `storage-unavailable`: "This computer has no secure storage for the app's keys, so AIOS cannot keep notes here safely."
  - `secrets-missing`: "The keys for the notes on this computer are missing. Without them the notes cannot be opened. Restore from a backup, or contact whoever set up this computer." The restore button arrives in Task 6. The app makes no new keys here.
  - `database`: "The local database could not be opened. Your files have not been changed."
  - `server-stopped`: "AIOS stopped unexpectedly. Your notes are saved up to the last change."
- The application menu gains "Settings…", which opens the shell window on the settings view.
- `mayCall`: a channel is served only when the sender's URL starts with `app://shell/` for shell channels, or with `app://aios/` and the mode is standalone for product channels. Anything else is refused and logged by channel name.
- `Shell.tsx` hides "Sign out", "Members" and "Teams" when `window.aiosDesktop?.mode === "standalone"`. It has no change-password link to hide: `/change-password` is reached only when `mustChangePassword` is set, which the local account never has. Nothing on the server changes.

Tests:
- `settings.test.ts`: `a missing file gives the defaults`; `save then load round-trips`; `a file that is not JSON gives the defaults and is kept as settings.json.bad`.
- `secrets.test.ts` (a fake vault that reverses bytes): `write then read round-trips`; `a missing file is "missing"`; `a file the vault cannot open is "unreadable"`; `a write that fails midway leaves the old file`; `the file on disk does not contain the pepper's base64`; `newSecrets makes a 32-byte pepper and a 32-byte backup key, and two calls differ`.
- `first-run.test.ts`: one test per row of the table, each asserting the `kind` and the reason or `firstRun`; `standaloneEnv never includes a key ending in PASSWORD`.
- `supervisor.test.ts` (a fake utility process): `start resolves on ready with firstRun`; `start rejects on failed`; `stop sends stop and resolves on exit`; `stop kills after 5 s`; `an exit nobody asked for calls onExit with false`.
- `ipc.test.ts`: `a shell channel from app://shell/ is allowed`; `from app://aios/ it is refused`; `a product channel is refused in connect mode`; `an unknown channel is refused`.
- `standalone.spec.ts`:
  - `first launch asks how to use the app`, and after "On this computer only" the product window shows the personal-space setup with no sign-in page in between.
  - `the person types only a passphrase`: complete the setup, and the notes page opens.
  - `a second launch opens straight to the unlock page` and shows no choice.
  - `Sign out and Members are not shown`.
  - `a second copy focuses the first and exits`: launch again with the same data folder: the second process exits within 10 s, and the first window is focused.
  - `deleted secrets with data present block the start`: remove `secrets.bin`, launch: the shell shows the `secrets-missing` text, and `secrets.bin` still does not exist afterwards.
  - `a killed server process shows the stopped page`: kill the utility process: the shell shows the `server-stopped` text and does not start another within 5 s.
  - `a database that does not open shows the database page`: replace a file inside `data/` with garbage so PGlite fails to start, launch: the shell shows the `database` text, and the files in `data/` are byte-for-byte as the test left them.
  - `quitting closes the database`: write a note, quit, launch, unlock: the note is there.

- [ ] **Step 1:** Write the unit tests. Run. Expected: fail. Implement the five modules. Pass.
- [ ] **Step 2:** Write `standalone.spec.ts`. Wire `main.ts`, the preloads and the shell pages. Remove Task 4's `AIOS_E2E_ACCOUNT`. Run the browser tests.
- [ ] **Step 3:** Look at the shell window and the product window in the running app. Check the shell pages with a keyboard only.
- [ ] **Step 4:** `check:packaged` exits 0. Whole suite. Commit: "Start standalone with no sign-in screen and keep its secrets in secure storage".

### Task 6: Backup and restore

**Files:**
- Create: `apps/desktop/src/standalone/backup.ts`, `backup.test.ts`, `apps/desktop/e2e/backup.spec.ts`, `packages/core/src/db/dump.test.ts`
- Modify: `packages/core/src/db/connect.ts`, `packages/core/src/index.ts`, `apps/server/src/standalone.ts`, `standalone.test.ts`, `apps/desktop/src/standalone/server-process.ts`, `supervisor.ts`, `src/main.ts`, `src/ipc.ts`, `preload-shell.ts`, `preload-app.ts`, `shell/shell.ts`, `apps/web/src/desktop.ts`, `apps/web/src/pages/PersonalSetup.tsx`, `apps/desktop/src/standalone/first-run.ts`, `first-run.test.ts`

**Interfaces:**
- Consumes: `Secrets`, `planStart`, the supervisor; `VERSION` from `@aios/core`; `PersonalSetup` in `PersonalSetup.tsx`.
- Produces:
  - `dumpDatabase(db: Db): Promise<Uint8Array>` and `restoreDatabase(dir: string, archive: Uint8Array): Promise<void>`, exported from `@aios/core`. `Handles` gains `pglite?: PGlite`.
  - `Standalone` gains `dump(): Promise<Uint8Array>`. `restoreStandalone(dir: string, archive: Uint8Array): Promise<void>` in `standalone.ts`.
  - Utility-process messages: `{ type: "dump" }` answered by `{ type: "dumped"; archive: Uint8Array }`; `{ type: "restore"; dir: string; archive: Uint8Array }` answered by `{ type: "restored" }` or `{ type: "failed"; name: string }`. `restore` is accepted only before `start`.
  - In `backup.ts`:
    ```ts
    export type BackupContents = { secrets: Omit<Secrets, "backupKey" | "backupKeySeen">; archive: Uint8Array; appVersion: string; createdAt: string };
    export function sealBackup(contents: BackupContents, backupKey: Buffer): Buffer;
    export function openBackup(file: Buffer, backupKey: Buffer, runningVersion: string): BackupContents;
    export class BackupError extends Error { constructor(readonly code: "NOT_A_BACKUP" | "WRONG_KEY" | "NEWER_VERSION") }
    export function showKey(key: Buffer): string;      // 52 base32 characters in groups of 4
    export function readKey(typed: string): Buffer | null;
    export function keyId(backupKey: Buffer): string;  // the first 8 hex characters of SHA-256 over "aios-backup-key-id" and the key
    export function backupName(at: Date, id: string): string;      // aios-backup-<id>-YYYYMMDD-HHMMSS.aiosbackup
    export function toPrune(names: string[], id: string, keep: number): string[];   // only names carrying this id
    ```
  - `window.aiosShell` gains `backupNow(): Promise<{ path: string } | { cancelled: true }>`, `chooseBackupFolder(): Promise<string | null>`, `restore(typedKey: string): Promise<{ ok: true } | { error: BackupError["code"] | "CANCELLED" | "DATA_EXISTS" }>`.
  - `window.aiosDesktop` gains `takeBackupKey(): Promise<string | null>` and `backupKeySeen(): Promise<void>`. `window.aiosShell` gains the same two.
  - `ShellState` gains `{ view: "backup-key"; key: string; then: "backup" | "folder" }`.
  - In `first-run.ts`: `type RestoreMarker = { replaced: string | null; startedAt: string }`, `planRecovery(found: { marker: RestoreMarker | null; data: boolean; secrets: boolean; incomingData: boolean; incomingSecrets: boolean }): "none" | "finish" | "roll-back"`.

Decisions:
- **The file.** The bytes `AIOSBK1\n`, one JSON line `{ "appVersion", "createdAt" }`, a 12-byte nonce, then AES-256-GCM over a 4-byte length, the secrets as JSON, and the archive. The header line is the associated data. `openBackup` maps a bad magic to `NOT_A_BACKUP`, a failed tag to `WRONG_KEY`, and an `appVersion` above `runningVersion` to `NEWER_VERSION`, checked before decrypting.
- `// shortcut: the whole backup is held in memory, so a database near 1 GiB may not fit; stream it when a person reports one.` at the top of `backup.ts`.
- `dumpDatabase` is `pglite.dumpDataDir("gzip")` and throws `Error("dumpDatabase is for PGlite")` on PostgreSQL. `restoreDatabase` refuses a `dir` that exists and is not empty, opens `new PGlite(dir, { loadDataDir })`, reads one row from `public.aios_migrations`, and closes. **Spike first:** dump a database while a second caller writes notes in a loop, restore it, and confirm every note committed before the dump began is there and the restored folder passes `/readyz`. If rows are missing, read PGlite 0.6.1's types for a call that holds the instance exclusively and wrap the dump in it. Record the result.
- **The backup key is shown once, with the recovery codes.** `takeBackupKey` returns `showKey(backupKey)` while `secrets.backupKeySeen` is false, else null. `PersonalSetup` calls it when `window.aiosDesktop` exists and passes the result to `RecoveryCodes` as an optional `backupKey` prop. `PersonalSettings.tsx` also renders `RecoveryCodes`, for new codes, and passes nothing, so the key never shows there. `RecoveryCodes` shows, under the codes: heading "Backup key", the key, and "A backup of this computer's notes can only be opened with this key. Keep it with your recovery codes. It is shown once." When the person confirms the codes, the page calls `backupKeySeen()`.
- **No backup before the key has been seen.** A person who never sets up a personal space never reaches the codes page. While `backupKeySeen` is false, "Back up now" and "Choose a backup folder" first show the shell's `backup-key` view: heading "Backup key", the key, the same sentence as above, and a button "I have saved it", which calls `backupKeySeen()` and goes on. No automatic backup is written while `backupKeySeen` is false.
- A backup does not replace the passphrase or the recovery codes. After a restore the personal space is locked as usual.
- **Backing up.** "Back up now" in the shell's settings opens a save dialog in the backup folder, or the documents folder when none is chosen. At launch, when `backupDir` is set and `lastBackupAt` is more than 24 hours old, and `backupKeySeen` is true, the app writes one there and removes what `toPrune(names, keyId(backupKey), 7)` returns. A file made under another key (an earlier install, a cleared keychain) carries another id and is never removed. The settings view shows "Last backup: {date}" or "No backup yet". A failed automatic backup shows in that line and in the log, and does not stop the launch.
- **Restoring.** Offered on the choose view ("Restore from a backup"), on the `secrets-missing` and `database` views, and in settings. The person picks a file and types the key. The app opens the backup first. Then, in this order:
  1. Stop the server.
  2. Send `restore` with `dir` set to `data.incoming/`, and write the backup's secrets (with the typed key as `backupKey` and `backupKeySeen: true`) to `secrets.bin.incoming`. A failure here removes both and changes nothing else.
  3. Write `restore-pending.json`, a `RestoreMarker`.
  4. If `data/` or `secrets.bin` exists, make `replaced-<timestamp>/` and move both into it. The old keys stay with the old data: without its own pepper a replaced folder could never be opened again.
  5. Rename `data.incoming/` to `data/` and `secrets.bin.incoming` to `secrets.bin`.
  6. Remove the marker and start.
- **A restore that was interrupted.** At launch, before `planStart`, the app reads the marker and calls `planRecovery`. `finish`: `data/` and `secrets.bin` are both in place and nothing incoming is left, so only the marker is removed. `roll-back`: anything else. Remove what is incoming, move the replaced folder's `data/` and `secrets.bin` back, remove the marker, and show "The restore did not finish. Your earlier notes are unchanged. Try again." Without this, a crash between steps 4 and 5 would leave old keys and no data, and `planStart` would begin an empty first run.
- Settings says where a replaced folder is kept, and that it holds its own keys. Nothing is deleted.
- Error texts: `NOT_A_BACKUP` "That file is not an AIOS backup.", `WRONG_KEY` "The backup key does not open this file.", `NEWER_VERSION` "This backup was made by a newer version of AIOS. Update the app, then restore."

Tests:
- `dump.test.ts` (core, PGlite on disk): `a dump restores into an empty folder with the same rows`; `restoreDatabase refuses a folder that is not empty`; `the restored folder opens restricted` (`current_user` is `aios_embedded`); `dumpDatabase on PostgreSQL throws` (skipped without `TEST_PG_URL` through `forEachEngine`).
- `standalone.test.ts`: `a dump taken while notes are written restores every note saved before it`; `a restored folder starts and the account signs in with the same password`; `the personal space opens after a restore with the same pepper and not with another`: set up a personal space, dump, restore, start with the same `PERSONAL_KEY_PEPPER` and unlock (200), then start a third copy with a different pepper and unlock fails.
- `backup.test.ts`: `seal then open round-trips`; `a wrong key is WRONG_KEY`; `one flipped byte in the body is WRONG_KEY`; `a changed header line is WRONG_KEY`; `a text file is NOT_A_BACKUP`; `a backup from version 9.0.0 opened by 0.1.0 is NEWER_VERSION`; `the file does not contain the pepper's base64 or its raw bytes`; `showKey and readKey round-trip, and readKey accepts lower case and spaces`; `readKey of a short string is null`; `toPrune of nine names with one id returns the oldest two`; `toPrune never returns a name with another id`: nine names of this id and nine of another return two, both of this id; `toPrune ignores names that are not backups`; `keyId is 8 hex characters, the same for one key and different for two`; `keyId is not a prefix of the key in hex or base64`.
- `first-run.test.ts`: `planRecovery` is `none` with no marker; `finish` with a marker, data and secrets present and nothing incoming; `roll-back` with a marker and `data/` absent; `roll-back` with a marker and `secrets.bin.incoming` still present.
- `backup.spec.ts`:
  - `the backup key is shown with the recovery codes, once`: first run shows the heading "Backup key" on the codes page, and a second personal-space page visit after confirming does not.
  - `back up, wipe, restore`: write an organization note and a personal note, back up, quit, delete `data/` and `secrets.bin`, launch, choose restore, type the key: both notes are there after unlocking with the passphrase.
  - `a wrong key is refused and nothing changes`: with data present, restore with a wrong key: the message is the `WRONG_KEY` text, and the notes are as before.
  - `a restore over existing data keeps the old folder and its keys`: a `replaced-*` folder exists afterwards and holds both `data/` and `secrets.bin`.
  - `the replaced folder still opens`: after restoring install B's backup over install A, move A's `replaced-*/data` and `secrets.bin` back by hand, launch, unlock with A's passphrase: A's personal note is there.
  - `an interrupted restore rolls back`: stop the app after step 4 (a test hook that only an unpackaged build honours), launch: the message is the roll-back text, and the earlier notes are there.
  - `no backup is written before the key has been seen`: a first run with no personal space, a backup folder set by editing `settings.json`, and `lastBackupAt` two days old: after a launch the folder is empty.
  - `Back up now shows the key first`: on that same install the shell shows the heading "Backup key" before any save dialog, and after "I have saved it" the backup is written.
  - `a text file is refused`.

- [ ] **Step 1:** Run the spike. Write the core and server tests. Run. Expected: fail. Implement the seam. Pass on both engines.
- [ ] **Step 2:** Write `backup.test.ts`. Run. Expected: fail. Implement `backup.ts`. Pass.
- [ ] **Step 3:** Write `backup.spec.ts`. Wire the messages, the IPC channels, the shell views and the web page. Run.
- [ ] **Step 4:** In the running app, read the codes page with the backup key on it at the window's smallest size.
- [ ] **Step 5:** Whole suite, typecheck, lint. Commit: "Back up and restore the local database under a key shown once".

### Task 7: Desktop sign-in on the server, with an approval page

The research read `@better-auth/electron` and ran it against a bare Better Auth. It has not run inside `createAuth`, with this server's hooks, or through single sign-on.

**Files:**
- Create: `packages/core/src/desktop.ts`, `apps/server/src/testing/desktop.ts`, `apps/server/src/auth/desktop.test.ts`, `apps/web/src/pages/DesktopApprove.tsx`, `apps/web/e2e/desktop-sign-in.spec.ts`
- Modify: `apps/server/package.json`, `pnpm-lock.yaml`, `apps/server/src/auth/auth.ts`, `apps/server/src/auth/attempt-limits.test.ts`, `packages/core/package.json` (`exports` gains `./desktop`), `packages/core/src/config/config.ts`, `config.test.ts`, `packages/core/src/config/clients.ts`, `clients.test.ts`, `packages/core/src/testing/engines.ts`, `apps/server/src/testing/kit.ts` and `apps/server/src/auth/auth.test.ts` (their `Config` literals), `packages/core/src/audit/audit.ts`, `apps/web/src/pages/SignIn.tsx`, `apps/web/src/pages/Audit.tsx` (labels), `apps/web/src/main.tsx`, `apps/web/src/copy.ts`

**Interfaces:**
- Consumes: `electron` from `@better-auth/electron` (the server plugin); `standingOf` from `../connector/standing.js`; `getSessionFromCtx`, `createAuthMiddleware`, `APIError` as `auth.ts` already imports them; `removeMember` from `./membership.js`; the kit's `signIn`, `Kit`, `TestUser`, `NonMemberUser`; `apps/server/src/testing/mock-idp.ts`; `LOCAL_APP_WARNING` from `apps/web/src/copy.ts`.
- Produces:
  - `DESKTOP_SCHEME = "aios"`, `DESKTOP_ORIGIN = "aios:/"`, `DESKTOP_CALLBACK = "aios:/auth/callback"`, from `@aios/core/desktop`. The file imports nothing.
  - `Config.desktopSignIn: boolean`, from `AUTH_DESKTOP_SIGN_IN` (`true` or `false`, default `true`).
  - In `testing/desktop.ts`: `desktopStart(): { verifier: string; challenge: string; state: string; query: string }`, `approveDesktop(kit: Kit, user: TestUser | NonMemberUser, start: ReturnType<typeof desktopStart>, origin?: string): Promise<Response>`, `callbackUrl(code: string, state: string): string`, `exchangeDesktop(kit: Kit, start: ReturnType<typeof desktopStart>, code: string): Promise<Response>`.
  - Audit type `desktop.approved`. The sign-in audit's method for the exchange is `"desktop"`.
  - Web route `/desktop-approve`.

Decisions:
- `electron()` is added to `plugins` after `buildSso`. When `config.desktopSignIn` is true, `trustedOrigins` gains `DESKTOP_ORIGIN` (as built: removed in the final fixes; the desktop routes check `Origin` themselves, and the server and connect tests pass without it). When it is false, every `/electron/*` path is in `disabledPaths`. `/electron/init-oauth-proxy` is in `disabledPaths` always: this plan does not use it.
- **What the package does, read at 1.7.28** (`dist/index.mjs`, `dist/client.mjs`). The installed package is 1.7.29: spike 3 reads each line below again there before any code rests on it:
  - `/electron/transfer-user` answers `{ url, redirect, electron_authorization_code }`. `url` is the request's `callbackURL` or null. It never returns an `aios:` address.
  - The app's client accepts only `aios:/auth/callback#token=<t>`, where `<t>` is the base64url of the JSON `{ "identifier": <code>, "state": <state> }`.
  - The plugin's after-hook issues a code on any path that starts with `/sign-in`, `/sign-up`, `/callback`, `/magic-link/verify`, `/email-otp/verify-email`, `/verify-email`, `/one-tap/callback`, `/passkey/verify-authentication` or `/phone-number/verify`, when a new session is made and either the query names the client or a signed `better-auth.transfer_token` cookie is present. On `/sign-in` and `/sign-up` it sets that cookie from the query.
  - Better Auth checks `Origin` only on a request that carries a cookie, or on an endpoint that forces the check (`better-auth/dist/api/middlewares/origin-check.mjs`).
- **Spike first**, against the installed package, each recorded:
  1. Every endpoint the plugin adds, and whether any checks a password. Any endpoint this plan does not use goes in `disabledPaths`. A password check would need a `WRONG_PASSWORD` row.
  2. Whether the plugin adds tables or columns. If it does, `authStatements` must still accept every statement, and `desktop.test.ts` gains "the auth migrations run on a database that holds phase 2 data".
  3. The body and query `/electron/transfer-user` takes, and that every line under "What the package does" above still holds in the installed 1.7.29: the response shape, the callback format, the nine path prefixes and the cookie the after-hook issues a code on, and the `Origin` check. A line that no longer holds is corrected here and its decision below is looked at again before Step 2.
  6. Whether `aios:/` in `trustedOrigins` lets an `aios:` address through as a `callbackURL` or `redirectTo` on the password-reset and verify-email routes. If it does, refuse a `callbackURL` or `redirectTo` that starts with `aios:` in `hooks.before` on every path, and add the test.
  4. That a global `hooks.before` runs before the plugin on `/sign-in/email` and on `/sso/callback/:providerId`, and that a throw there stops the plugin's own hook.
  5. Whether `/electron/token` and `/electron/transfer-user` fall under a Better Auth limit of 3 per window.
- **No code without the approve request.** In `hooks.before`, on every path except `/electron/transfer-user` and `/electron/token`: a request whose query has `client_id=electron`, or that carries the `better-auth.transfer_token` cookie, is refused with 400 `DESKTOP_APPROVAL_REQUIRED`. The rule is by exclusion and not by a list of paths, so a sign-in method added later (phase 4 adds passkeys) cannot open a way round the approval page. `/electron/transfer-user` is then the only route to a code.
- **The exchange checks its origin itself.** The app sends no cookie to `/electron/token`, so Better Auth's own check does not run there. In `hooks.before` on `/electron/token`: an `Origin` that is not `DESKTOP_ORIGIN` is refused with 403 `INVALID_ORIGIN`. Spike 3 confirms what `Origin` the app's client sends. If it sends none, accept a missing `Origin` and refuse any other value.
- **Who may approve.** In `hooks.before` on `/electron/transfer-user`: 403 `NOT_A_MEMBER` when `standingOf` is null for the session's user, the same rule as consent.
- **Audit.** In `hooks.after`, a successful `/electron/transfer-user` writes `desktop.approved` with `actorId` the user. `signInMethod` maps `/electron/token` to `{ method: "desktop" }`.
- **Limits.** `rateLimit.customRules` gains `"/electron/token": { window: 60, max: 60 }` and `"/electron/transfer-user": { window: 60, max: 60 }`. The walk in "no auth path lets four quick requests from one address block that address" must cover both paths. If its `tight` filter does not match them, add a test of its own, as phase 2 did for the token route.
- `parseClients` refuses the id `electron`, so a pre-registered connector client can never share the desktop client's name.
- **The pages.**
  - `SignIn.tsx` reads the desktop query (`client_id=electron` with `code_challenge` and `state`) from its address. It never sends it to a sign-in request. When `/api/me` already answers 200, it goes to `/desktop-approve` with that query. After a password sign-in it goes there too. For single sign-on it passes `callbackURL: "/desktop-approve?" + query`.
  - `DesktopApprove.tsx`, in this order: heading "Sign in to the AIOS app"; "You are signed in as **{email}**."; "If you approve, the AIOS app on this computer is signed in as you. Its personal space starts locked."; `LOCAL_APP_WARNING` in a `role="note"` box; buttons "Approve" and "Cancel".
  - Approve posts `/api/auth/electron/transfer-user` with a `fetch` and no `callbackURL`. The page then builds the link itself: `DESKTOP_CALLBACK + "#token=" + base64url(JSON.stringify({ identifier: electron_authorization_code, state }))`, with `state` from its own query. It calls `location.assign` on that and reads "Return to the AIOS app. You can close this tab." The page never follows an address taken from the response.
  - Cancel sends nothing and shows "Nothing was shared. You can close this tab."
  - Without the query, or signed out, the page goes to `/sign-in`.
- A person held for a password change is sent to the change-password page by the existing gate, and starts the sign-in from the app again afterwards.

Tests:
- `config.test.ts`: `AUTH_DESKTOP_SIGN_IN` unset gives true, `"false"` gives false, `"no"` throws `ConfigError` naming it.
- `clients.test.ts`: `parseClients refuses the id electron`.
- `desktop.test.ts` (both engines):
  - `a password sign-in that carries the desktop query is refused`: 400 `DESKTOP_APPROVAL_REQUIRED`, no session cookie is set, and the body holds no `electron_authorization_code`.
  - `approve then exchange gives the app a session of its own`: `alice` signs in, `approveDesktop` answers 200, `exchangeDesktop` answers 200, `GET /api/me` with the app's cookie is `alice`, and `auth.session` holds two rows for her with different ids.
  - `the app's session starts locked`: unlock in the browser's session, then `GET /api/personal/status` with the app's cookie says locked.
  - `an exchange with the wrong verifier is refused and spends the code`: 400, then the right verifier gets 404.
  - `an exchange from an untrusted origin is refused`: `Origin: other:/` and no cookie answers 403 `INVALID_ORIGIN`, and the code is not spent: the same code with `Origin: aios:/` then answers 200.
  - `the desktop query is refused on every other path`: `POST /sign-up/email`, `GET /verify-email` and `GET /sso/callback/x`, each with `client_id=electron`, answer 400 `DESKTOP_APPROVAL_REQUIRED`.
  - `a transfer_token cookie is refused`: a password sign-in with no desktop query but with a `better-auth.transfer_token` cookie answers 400, and no session is made.
  - `init-oauth-proxy answers 404`.
  - `approve from another site is refused`: `approveDesktop` with `Origin: https://evil.example.com` answers 403 and issues no code.
  - `approve without a session is refused`.
  - `a non-member cannot approve`: `mallory` gets 403 `NOT_A_MEMBER`. Repeat for a banned user and for `mustChangePassword: true`.
  - `removing the member ends the app's session`: approve and exchange as `carol`, `removeMember`, then `GET /api/me` with the app's cookie answers 401.
  - `approval and exchange are audited`: one `desktop.approved` row, and one `sign-in` row whose method is `desktop`.
  - `single sign-on does not yield a code by itself`: sign in through the mock provider with the desktop query in `callbackURL`: the callback's response carries no code. Then `approveDesktop` answers 200.
  - `with desktop sign-in off both routes answer 404`: a kit with `desktopSignIn: false`.
  - `/api/audit/verify stays ok after all of the above`.
- `attempt-limits.test.ts`: `sixty-one approvals in a minute from one address: the first sixty are not 429 and the sixty-first is`, and the same for the exchange. The second half is what fails when the custom rule is removed.
- `desktop-sign-in.spec.ts` (Chromium, a seeded member; the spec replaces `location.assign` in the page and reads the address it was given, instead of following it):
  - `signed out: sign in, then the approval page, then a link`: the address starts with `aios:/auth/callback#token=`, and the token decodes to JSON whose `state` is the one the test sent and whose `identifier` is the code in the approve response.
  - `already signed in: the approval page is still shown`: no request to `/api/auth/electron/transfer-user` is made before the click.
  - `cancel sends nothing`.
  - `the page names the signed-in person and shows the local-app warning`.
  - `the approval page passes axe` with no violations.

- [ ] **Step 1:** Add the dependency. Run the five spikes. Record each.
- [ ] **Step 2:** Write `testing/desktop.ts` and the server tests. Run. Expected: fail, the routes answer 404.
- [ ] **Step 3:** Implement the server side. Run on both engines.
- [ ] **Step 4:** Write the browser tests. Implement the pages. `pnpm --filter @aios/web test` and `e2e`. Look at the approval page at 390 and 1366 pixels wide.
- [ ] **Step 5:** Whole suite, typecheck, lint. Commit: "Let the desktop app sign in through the browser, with approval each time".

### Task 8: Connect mode in the app

**Files:**
- Create: `apps/desktop/src/connect/address.ts`, `address.test.ts`, `connect/client.ts`, `client.test.ts`, `apps/desktop/e2e/connect.spec.ts`, `apps/desktop/e2e/server.ts`
- Modify: `apps/desktop/package.json` (`@better-auth/electron` 1.7.29, `better-auth` 1.7.29), `src/main.ts`, `src/ipc.ts`, `src/preload-shell.ts`, `shell/shell.ts`, `src/settings.ts`, `src/transport/handler.ts`

**Interfaces:**
- Consumes: `DESKTOP_SCHEME`, `DESKTOP_CALLBACK` from `@aios/core/desktop`; the main-process client of `@better-auth/electron`; `Upstream`, `CookieJar`, `mayOpenExternally`; `Vault`; `seed` from `apps/web/e2e/seed.ts`; Task 7's routes.
- Produces:
  - `parseAddress(typed: string): { origin: string } | { error: "NOT_A_URL" | "NOT_HTTPS" }` and `probe(origin: string, fetchFn: typeof fetch): Promise<"ok" | "unreachable" | "not-aios">` in `address.ts`.
  - `createFileStorage(path: string): { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }` in `client.ts`. Synchronous.
  - `loadSession(storage, origin: string): CookieJar` and `saveSession(storage, origin: string, jar: CookieJar): void` in `client.ts`.
  - `createConnect(deps: { origin: string; storage; openExternal(url: string): Promise<void>; jar: CookieJar; now(): number }): { signIn(): Promise<void>; handleCallback(url: string): Promise<"signed-in" | "ignored" | "failed">; signedIn(): boolean; forget(): void }`.
  - `ShellState` gains `{ view: "connect-address"; error?: string }` and `{ view: "signed-out"; server: string; waiting: boolean; error?: string }`.
  - `window.aiosShell` gains `chooseConnect(address: string): Promise<void>`, `signIn(): Promise<void>`, `forgetServer(): Promise<void>`, `switchMode(): Promise<void>`.
  - `startServer(dir: string): Promise<{ url: string; stop(): Promise<void> }>` in `e2e/server.ts`, which spawns `apps/server/dist/main.js` on a free port as `apps/web/e2e/global-setup.ts` does.

Decisions:
- `parseAddress` adds `https://` to a bare host. It accepts `https:` on any host and `http:` on exactly `localhost`, `127.0.0.1` or `[::1]`. It keeps the origin only.
- `probe` reads `GET /readyz` and `GET /api/sign-in-options`. `ok` needs a 200 from both and a `providers` array in the second. Its texts: `unreachable` "The server at {host} did not answer.", `not-aios` "{host} answered, but it is not an AIOS server."
- The upstream is `{ kind: "https", origin }`. The jar is saved through the plugin's storage, so a restart stays signed in. The plugin encrypts what it stores with `safeStorage` before it calls the storage.
- **The saved session names its server.** `saveSession` stores `{ origin, cookies }` in one sealed record. `loadSession` returns an empty jar, and clears the record, when the stored origin is not exactly the origin in use. `settings.json` is a plain file that any program of the same person can edit. Without this, changing `serverUrl` there would send the organization's session cookie to another server at the next launch. If the spike below shows the plugin keeps the cookie itself, keep the origin beside it in the same sealed storage and apply the same rule.
- **Spike first:** read the package's exports and `dist/client.mjs`, and record: the main-process client's export name and options, how it is told the scheme and the callback path, what it passes to the storage, and how the app gets the session cookie to send (a cookie string from the client, or the `set-cookie` of `/electron/token`). Confirm the storage is called synchronously, as the research read. Then write `createConnect` around what is there. Do not build on a name this plan guessed.
- **Sign-in.** The signed-out view has one button, "Sign in with your browser". `signIn` makes a new verifier and state every time, opens the server's `/sign-in` with the desktop query through `openExternal` (which checks `mayOpenExternally`), and sets `waiting`. After 2 minutes with no callback the view shows "The browser did not return to AIOS. Another program may have taken the link, or the tab was closed." and "Try again".
- **The link.** `app.setAsDefaultProtocolClient(DESKTOP_SCHEME)`. macOS delivers it through `open-url`. Windows delivers it as an argument to a second instance, read in `second-instance`. `handleCallback` ignores a URL that does not start with `DESKTOP_CALLBACK + "#token="`, whose token does not decode to JSON with an `identifier` and a `state`, or whose state is not the pending one. It never navigates the window to anything taken from the link. In `second-instance` the app reads exactly one thing from the arguments: an argument that starts with `DESKTOP_CALLBACK`. It never reads `--mode` or any other switch from a second instance.
- **Signed out again.** In connect mode the product window is replaced by the shell's signed-out view when it navigates to `/sign-in` (`did-navigate` and `did-navigate-in-page`). The web UI goes there on its own after a 401 or a sign-out.
- **Switching.** "Switch mode" in settings saves the other mode and relaunches. Each mode keeps its own state: the standalone data folder is not touched in connect mode, and the saved server is kept in standalone. "Forget this server" clears the storage, the jar and `serverUrl`.
- The product window has no preload in connect mode. A remote server's pages get no `window.aiosDesktop`.

Tests:
- `address.test.ts`: `notes.example.com` gives `https://notes.example.com`; `https://notes.example.com/sign-in?x=1` gives the origin only; `http://notes.example.com` is `NOT_HTTPS`; `http://localhost:8787` is accepted; `not a url` is `NOT_A_URL`; `probe` gives `ok`, `unreachable` (a rejected fetch) and `not-aios` (a 200 HTML page for both paths).
- `client.test.ts`: `the storage reads back what it wrote, at once and after a reopen`; `the storage file is mode 0600`; `signIn opens the server's sign-in page with a challenge and a state`; `two signIn calls use different states`; `a callback with the wrong state is ignored`; `a callback for another path is ignored`; `forget empties the storage and the jar`; `a session saved for one server is not loaded for another`: `saveSession` for `https://notes.example.com`, then `loadSession` for `https://evil.example.com` gives an empty jar and the record is gone; `a callback whose token is not JSON is ignored`; `a second-instance argument --mode=standalone is ignored`; `after 2 minutes waiting ends with the message` (a fake clock).
- `connect.spec.ts` (a real server from `startServer`, seeded; `shell.openExternal` is replaced in the test to capture the address; a Playwright Chromium page plays the system browser; the test emits `open-url` with the `aios:` address the approve response carried):
  - `enter an address, sign in through the browser, land on the notes`.
  - `an address that is not an AIOS server is refused with its message`.
  - `the personal space starts locked` after the sign-in, while the browser's session is unlocked.
  - `a restart stays signed in`.
  - `signing out in the app shows the signed-out view`, and `GET /api/me` through the handler then answers 401.
  - `a member removed on the server is signed out on the next request`.
  - `a link with a stale state does nothing`: emit `open-url` with a made-up code and state: the view stays signed out and shows no error.
  - `the remote page has no aiosDesktop`.
  - `a changed server address signs the app out`: quit, change `serverUrl` in `settings.json` to a second test server, launch: that server receives no `cookie` header, and the app shows the signed-out view.
  - `switching to standalone and back keeps the server address`.

- [ ] **Step 1:** Run the spike and record it. Write the unit tests. Run. Expected: fail. Implement. Pass.
- [ ] **Step 2:** Write `e2e/server.ts` and `connect.spec.ts`. Wire `main.ts` and the shell views. Run.
- [ ] **Step 3:** In the running app against a local server, sign in once by hand through the real system browser, so the real link handler is used. Record that it was done, on which macOS version.
- [ ] **Step 4:** Whole suite, typecheck, lint. Commit: "Connect the app to an organization's server through the system browser".

### Task 9: The local connector port

**Files:**
- Modify: `apps/server/src/connector/mount.ts`, `apps/server/src/standalone.ts`, `standalone.test.ts`, `apps/desktop/src/standalone/server-process.ts`, `supervisor.ts`, `src/main.ts`, `src/ipc.ts`, `preload-shell.ts`, `shell/shell.ts`, `apps/desktop/e2e/standalone.spec.ts`
- Create: `apps/server/src/connector/local.test.ts`

**Interfaces:**
- Consumes: `connectorActor`, `SCOPES`, `createLimiter`, `registerTools`, `skillsCatalog`; `toErrorBody` from `../http/errors.js`; `callTool` in `apps/server/src/testing/mcp.ts` as the model for a tool call.
- Produces:
  - `mcpCalls(deps: ServerDeps): (request: Request, claims: { sub: string; client_id: string; scope: string }) => Promise<Response>` exported from `mount.ts`. It is the function `connectorRoutes` passes to `requireMcpAuth` today, moved out unchanged: actor, limiter, batch refusal, handler. `connectorRoutes` calls it once and behaves as before.
  - `Standalone` gains `openConnector(opts: { port: number; token: string }): Promise<void>` and `closeConnector(): Promise<void>`.
  - `LOCAL_CLIENT = "local"`.
  - Utility-process messages `{ type: "connector"; port: number; token: string } | { type: "connector-off" }`, answered by `{ type: "connector-state"; open: boolean; error?: "PORT_IN_USE" }`.
  - `window.aiosShell` gains `connector(): Promise<{ enabled: boolean; port: number; open: boolean; command?: string; error?: string }>` and `setConnector(enabled: boolean, port?: number): Promise<void>`.

Decisions:
- The listener is a second `createAdaptorServer`, bound to `127.0.0.1` and the port, with its own small `fetch`. In order: any path or method other than `POST /mcp` answers 404; a `Host` that is not `127.0.0.1:<port>` or `localhost:<port>` answers 403 `BAD_HOST`; any `Origin` header answers 403 `BAD_ORIGIN`; an `Authorization` that is not `Bearer <token>`, compared with `timingSafeEqual`, answers 401; a body over 8 MiB answers 413. Then it calls `mcpCalls(deps)` with `{ sub: <the local user's id>, client_id: LOCAL_CLIENT, scope: SCOPES.join(" ") }`, inside a `try`. `mcpCalls` throws `HttpError` (a batch, a member who has been removed), and on the server only Hono's `onError` turns a throw into a response. This listener has no Hono, so its `catch` answers with `toErrorBody(e)`: the same status and body the server would give, never a bare 500.
- It serves no page, no `/api/` route and no OAuth route. The server's OAuth endpoints stay reachable only over the socket.
- The connector token is 32 random bytes, base64url, made at each launch, and different from the launch token. It is held in the main process and sent to the utility process in the message.
- The actor comes from `connectorActor`, so its `sessionId` is `"mcp:local"`, it holds no key, and a personal note stays "Not found.".
- Revisions written this way record the client `local`. The web UI already shows "via local".
- The shell's settings view: a switch "Let an AI app on this computer read and change my notes", off by default. When on it shows the port, the command `claude mcp add --transport http aios http://127.0.0.1:{port}/mcp --header "Authorization: Bearer {token}"` with a copy button, and: "This address works until you quit AIOS. After the next start, add it again with the new token. Personal notes are never shared. Any program on this computer that has the token can use it, from any account on it. The command stores the token in that AI app's settings file."
- A port already in use shows "Port {port} is in use. Choose another." and leaves the switch off.
- `settings.connector.enabled` is saved, so the port opens at the next launch with a new token.

Tests:
- `local.test.ts` (both engines, through the kit): `mcpCalls with a member's claims reaches whoami`; `mcpCalls with a removed member's claims answers 403 NOT_A_MEMBER`; `mcpCalls refuses a batch`; `/mcp through connectorRoutes behaves as before` (the existing `mount.test.ts` stays green, unchanged).
- `standalone.test.ts`:
  - `no connector port is open until asked`: before `openConnector`, a connection to `127.0.0.1:<port>` is refused.
  - `the port is bound to 127.0.0.1 only`: the listener's address is `127.0.0.1`.
  - `a tool call with the token works`: `whoami` returns the local user and client `local`.
  - `a batch on the port answers 400 with the server's error body, not 500`.
  - `no token, and a wrong token of the same length, answer 401`.
  - `a Host of evil.example.com answers 403`.
  - `any Origin answers 403`, `http://127.0.0.1:<port>` included.
  - `GET / and POST /api/auth/sign-in/email answer 404 on the port`.
  - `a personal note's id is Not found.`
  - `a note created through the port records the client local`.
  - `closeConnector closes it`: the next connection is refused.
  - `a port in use reports PORT_IN_USE and the socket keeps serving`.
- `standalone.spec.ts`: `the switch is off on first run and no TCP socket is listed`; `turning it on shows a command, and a tool call with that token answers`; `after a restart the token is different and the old one answers 401`.

- [ ] **Step 1:** Write `local.test.ts`. Move the function out as `mcpCalls`. Run `mount.test.ts` and `local.test.ts` on both engines.
- [ ] **Step 2:** Write the `standalone.test.ts` cases. Run. Expected: fail. Implement. Pass.
- [ ] **Step 3:** Wire the messages, the channel and the settings view. Run the browser tests.
- [ ] **Step 4:** With Claude Code installed, run the shown command once and call `whoami`. Record that it was done, or that it was not.
- [ ] **Step 5:** Whole suite, typecheck, lint. Commit: "Add an opt-in local connector port to standalone".

### Task 10: Close the single-engine test gaps

The research lists four. The third closed in Task 2.

**Files:**
- Create: `packages/core/src/testing/dump.ts`
- Modify: `packages/core/package.json` (`devDependencies` gains `@electric-sql/pglite-tools` 0.5.1, whose peer is PGlite 0.6.1 exactly; 0.5.0 asks for 0.6.0), `pnpm-lock.yaml`, `packages/core/src/testing/index.ts`, `packages/core/src/testing/engines.ts`, `apps/server/src/http/canary.test.ts`, `apps/web/e2e/global-setup.ts`, `apps/web/e2e/seed.ts`, `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `pgDump` from `@electric-sql/pglite-tools`; `handlesOf`; the PostgreSQL branch of `forEachEngine`.
- Produces:
  - `dumpSql(db: Db): Promise<string>` from `@aios/core/testing`, PGlite only.
  - `createTestDatabase(superUrl: string): Promise<{ config: Pick<Config, "engine" | "databaseUrl" | "authDatabaseUrl" | "migrateDatabaseUrl">; drop(): Promise<void> }>` from `@aios/core/testing`. It is the role and database set-up `forEachEngine` does today, moved into a function `forEachEngine` then calls.
  - `seed(dir: string, database?: Pick<Config, "engine" | "databaseUrl" | "authDatabaseUrl" | "migrateDatabaseUrl">)` in `apps/web/e2e/seed.ts`.
  - The variable `E2E_PG_URL`: a superuser URL. When set, the browser tests' servers run on PostgreSQL.

Decisions:
- **Canary.** `canary.test.ts` loses its `describe.skipIf` and its `t.skip`. The dump text comes from `pg_dump` on PostgreSQL, as now, and from `dumpSql` on PGlite. Every assertion is the same on both. **Spike first:** `pgDump` against an instance the server holds open under the session role. It may need `reset role` before and `set role aios_embedded` after, inside `dumpSql`. If so, the `set role` goes in a `finally`, so a failed dump cannot leave the test's connection as the superuser. Confirm the control string `CONTROLSHARED9b2c` is in its output, so an empty or partial dump cannot pass.
- **Browser tests on PostgreSQL.** With `E2E_PG_URL` set, `global-setup.ts` makes one database per server with `createTestDatabase`, seeds the main one and the mail-fails one (two seeds, since a folder copy has no equivalent), starts each server with `DATABASE_URL`, `AUTH_DATABASE_URL` and `MIGRATE_DATABASE_URL` and no `PGLITE_DIR`, and drops the databases at the end. Every spec runs unchanged, `xss.spec.ts` included.
- `E2E_PG_URL` gates a Playwright run, not a Vitest suite, so it is not in `TEST_ENV`. `ci.yml`'s `browser` job gains a `postgres:18` service and a second step, "Browser tests on PostgreSQL", that sets it. A step that is deleted is visible in review. A variable that is silently unset is not, so the second step also sets `E2E_ENGINE=postgres`, and `global-setup.ts` throws when that is set without `E2E_PG_URL`.
- **Lock-wait tests** in `purge.test.ts`, `transfer.test.ts` and `personal-recovery.test.ts` stay PostgreSQL only. PGlite has one connection, and one connection cannot wait on itself. Task 13 records this in the spec. No code changes.

Tests:
- `canary.test.ts`: `no personal plaintext, key, proof or client wrap reaches the dump or the log` runs and passes on both engines, and on both the dump contains the control string.
- `engines.ts`: the existing suites pass unchanged after the move.
- The browser tests: `pnpm --filter @aios/web e2e` passes with `E2E_PG_URL` unset and with it set.
- `global-setup.ts`: `E2E_ENGINE=postgres` without `E2E_PG_URL` fails the run with a message naming both.

- [ ] **Step 1:** Run the spike. Add `dumpSql`. Change the canary test. Run on both engines. Then plant a canary in the shared note's title, see the test fail on PGlite, and remove it.
- [ ] **Step 2:** Move the set-up into `createTestDatabase`. Run `@aios/core` and `@aios/server` on both engines.
- [ ] **Step 3:** Change `seed.ts` and `global-setup.ts`. Run the browser tests both ways: `E2E_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/web e2e`.
- [ ] **Step 4:** Change `ci.yml`. Commit: "Run the canary on PGlite and the browser tests on PostgreSQL".

### Task 11: Installers, updates, CI and the testers' guide

Everything here builds without the owner. Signing is off until Task 12.

**Files:**
- Create: `apps/desktop/src/update.ts`, `update.test.ts`, `apps/desktop/build/entitlements.mac.plist`, `.github/workflows/desktop.yml`, `deploy/DESKTOP.md`
- Modify: `apps/desktop/electron-builder.yml`, `apps/desktop/package.json`, `pnpm-lock.yaml`, `apps/desktop/src/main.ts`, `shell/shell.ts`, `preload-shell.ts`, `src/ipc.ts`, `deploy/README.md` (one line pointing to `DESKTOP.md`), this plan's Global Constraints (the `electron-updater` version)

**Interfaces:**
- Consumes: `autoUpdater` from `electron-updater`; `mayOpenExternally`.
- Produces:
  - `updatePlan(platform: NodeJS.Platform, packaged: boolean): "auto" | "notice" | "off"` in `update.ts`: `darwin` and packaged is `auto`, `win32` and packaged is `notice`, anything else is `off`.
  - `ShellState`'s settings view gains `update?: { kind: "ready"; version: string } | { kind: "available"; version: string; url: string }`.
  - `window.aiosShell` gains `installUpdate(): Promise<void>` and `openReleasePage(): Promise<void>`.
  - Workflow `desktop.yml`, with jobs `test` and `package` on `macos-latest` and `windows-latest`.

Decisions:
- `electron-builder.yml`: `mac.target` `dmg` and `zip`, `arch` `arm64`, `hardenedRuntime: true`, `entitlements` and `entitlementsInherit` the plist, which holds `com.apple.security.cs.allow-jit` only. `win.target` `nsis`, `arch` `x64`. `protocols` with scheme `aios`. `publish` `github`. **Spike first:** from the electron-builder documentation, the exact keys for these and for a per-user NSIS install.
- **Updates.** On `auto` the app checks at launch and every 24 hours, downloads, and shows "Version {version} is ready. Restart to install." in settings with a button. It never restarts on its own. Before it restarts it stops the server as `before-quit` does. On `notice` it reads the latest release through `electron-updater`'s check without downloading, and shows "Version {version} is available." with a button that opens the release page.
- **`desktop.yml`**, on pull requests that touch `apps/desktop/**`, `apps/server/**`, `packages/**`, `apps/web/**` or the workflow, and on `main`:
  - `test`: install, `pnpm build`, `pnpm --filter @aios/desktop test`, `pnpm --filter @aios/desktop e2e`.
  - `package`: `pnpm --filter @aios/desktop package -- --publish never` with `CSC_IDENTITY_AUTO_DISCOVERY=false`, then `check:packaged` on the result, then upload the installer and a `SHA256SUMS.txt` beside it as artifacts.
  - The first run of the macOS `package` job is Task 1's spike 7 on a runner: does an unsigned packaged build get secure storage with the runner's keychain? If not, `check:packaged` runs with `--check-only` there, as Task 1 describes, and `DESKTOP.md` says so.
  - If spike 7 of Task 1 showed that secure storage prompts or fails on a runner, the `test` job sets `AIOS_TEST_VAULT=plain`, and the job's name says "plain vault".
- A green Windows job means CI ran those tests on a Windows runner. It does not mean a person installed the app. `DESKTOP.md` keeps the two apart.
- **`deploy/DESKTOP.md`** sections, each statement saying how it is known (run here, run in CI, from a named page, or not run):
  1. **What the app is**: the two modes, what standalone keeps on the computer and where, that the personal space starts locked at each launch.
  2. **Install on macOS**: Apple Silicon only, signed and notarized from Task 12.
  3. **Install on Windows, for testers**: the build is unsigned. The steps: download the installer from the release page, check it with `Get-FileHash -Algorithm SHA256` against the value on the release page (an unsigned installer has no other proof of where it came from), expect "Windows protected your PC", choose "More info" then "Run anyway". Smart App Control blocks an unsigned installer outright, and the guide says how to see whether it is on. Updates are by hand.
  4. **Windows test steps**, a numbered checklist, every line "not run" until a tester fills it in: install; first launch and both mode choices; standalone first run to the notes; no listening port (`Get-NetTCPConnection`); quit and relaunch; a second copy; backup, wipe and restore; connect to a server and sign in through the browser, which is the first run of the `aios:` link on Windows; the connector switch; uninstall and what it leaves behind.
  5. **Backups**: what a backup holds, the backup key, that it is shown once, automatic backups, restore, and where a replaced data folder is kept.
  6. **The local connector**: Task 9's text and command.
  7. **For administrators**: `AUTH_DESKTOP_SIGN_IN`, the approval page, that a removed member's app is signed out, and the `--mode` switch.
  8. **What protects what**: on Windows the pipe is reachable by an administrator and secure storage does not keep a value from other programs of the same user (both from Microsoft's and Electron's pages, not run). Power loss can damage the local database and it has no repair, so keep backups. Another program can claim the `aios:` link and block a sign-in, but cannot complete one.
  9. **Moving to an organization's server**: export each scope in standalone and import it on the server. Revisions, deleted notes and the audit log do not move.

Tests (`update.test.ts`):
- `updatePlan` gives `auto` for `("darwin", true)`, `notice` for `("win32", true)`, `off` for `("darwin", false)`, `("win32", false)` and `("linux", true)`.
- `an unpackaged app never constructs the updater`: with `off`, the injected updater's `checkForUpdates` is not called.
- `a download is not installed without the person`: after the injected updater emits `update-downloaded`, `quitAndInstall` has not been called, and the state is `ready`.
- `on notice nothing is downloaded`: `autoDownload` is false and `downloadUpdate` is never called.

- [ ] **Step 1:** Pin `electron-updater` and write its version into Global Constraints. Run the spike. Write `update.test.ts`. Run. Expected: fail. Implement. Pass.
- [ ] **Step 2:** `pnpm --filter @aios/desktop package -- --publish never` on this Mac, unsigned. `check:packaged` exits 0 against the app inside the DMG's output folder.
- [ ] **Step 3:** Write `desktop.yml`. Push the branch and read both jobs on both runners. Fix what fails. Record in `DESKTOP.md` what CI ran on Windows, by job name.
- [ ] **Step 4:** Write `DESKTOP.md`.
- [ ] **Step 5:** Whole suite, typecheck, lint. Commit: "Build installers in CI, add updates, and write the testers' guide".

### Task 12: Signing, notarization and the first release

**This task needs the owner.** It cannot finish without the owner's Apple Developer account and a decision to publish. Tasks 1 to 11 do not depend on it.

**The owner supplies:**
- The app's bundle id. Done: `net.matherly.aios`, set before Task 12.
- A Developer ID Application certificate, exported as a `.p12` with a password.
- An App Store Connect API key: the `.p8` file, its key id and the issuer id.
- These as repository secrets, under the names the owner's other projects already use (owner's decision, 2026-12-01; the mapping below is read from `llm-router`'s `release.yml`, which also signs through electron-builder): `MACOS_CERT_P12` (the `.p12` in base64, one line), `MACOS_CERT_PASSWORD`, `APPLE_API_KEY_P8` (the `.p8` file's contents as they are, not base64), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`.
- The click that publishes a draft release.

**Files:**
- Create: `.github/workflows/desktop-release.yml`
- Modify: `apps/desktop/electron-builder.yml`, `apps/desktop/package.json` (version), `deploy/DESKTOP.md`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

Decisions:
- `desktop-release.yml` runs on a tag `desktop-v*`. The macOS job maps `MACOS_CERT_P12` to `CSC_LINK`, `MACOS_CERT_PASSWORD` to `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8` to a file on the runner whose path goes in `APPLE_API_KEY`, `APPLE_API_KEY_ID` to `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID` to `APPLE_API_ISSUER`, and runs `package -- --publish always`. The Windows job runs the same with signing off. Both upload to one **draft** release, with a `SHA256SUMS.txt` that lists every file, and the release notes carry the Windows installer's line from it. Nothing is public until the owner publishes it.
- **Spike first:** the names electron-builder 26.18.0 reads for notarization with an API key, from its documentation. The research read the `electron/notarize` page, not electron-builder's.
- No secret is printed. The workflow never runs on a pull request from a fork.
- After the bundle id changes, `secrets.bin` made under the old id is still read: `safeStorage` on macOS keys on the app's name, not its id. **Spike first:** confirm with a build under each id. If it is not so, say in `DESKTOP.md` that testers of unsigned builds must restore from a backup.
- The app's version is `apps/desktop/package.json`'s. The tag must match it, and the workflow fails when it does not.

- [x] **Step 1:** Owner: create the certificate and the API key, and add the five secrets. Give the bundle id. Done 2026-12-01: the five secrets are set on the repository (`gh secret list`, names only), and the bundle id is `net.matherly.aios`.
- [x] **Step 2:** (2026-12-01: the notarization spike is in the research record; the old-bundle-id spike was not run, because no build under the old id left this Mac. The draft is assembled by a third job with `gh release create --draft`, not by `--publish always` from two jobs: two jobs would race to create the draft, and the build jobs then need no write token.) Run the two spikes. Write `desktop-release.yml`. The bundle id is already set (a packaged build's `Info.plist` reads `net.matherly.aios`, checked 2026-12-01).
- [x] **Step 3:** (Done 2026-12-01: run 46692687398, all three checks pass on the draft's DMG.) Tag `desktop-v0.1.0`. Read the run. On this Mac, download the DMG from the draft and run `codesign --verify --deep --strict`, `spctl --assess --type execute` and `xcrun stapler validate` on the app. Expected: all three pass.
- [x] **Step 4:** (Done by the owner 2026-12-01: no warning to override; the first run reached the notes. The check ran in CI on the signed 0.1.1.) Install from the DMG by double-click on this Mac. Expected: no Gatekeeper warning to override. Run `check:packaged --first-run` against the installed app (2026-12-01: plain `check:packaged` cannot pass on a signed build, which refuses `--check-only`; the release workflow now runs the `--first-run` form on the signed app itself, from the tag after 0.1.0).
- [x] **Step 5:** (Done 2026-12-01.) Owner: publish the draft.
- [x] **Step 6:** (Done 2026-12-01 except the tamper check, which is not run: 0.1.0 installed 0.1.1 and the notes' keys still open. The app says nothing outside Settings… when an update is ready.) Bump to 0.1.1, tag, let it build, owner publishes. The installed 0.1.0 offers 0.1.1, installs it on "Restart to install", and the notes are still there. Then tamper: a third build signed ad hoc and offered as 0.1.2 from a local feed is refused. If a local feed cannot be arranged, record the tamper check as not run.
- [x] **Step 7:** (Done 2026-12-01, in the research record's "Task 12 results" and `DESKTOP.md`.) Record each result in the research record and `DESKTOP.md`. Commit: "Sign, notarize and publish the macOS build".

### Task 13: The acceptance run

**Files:**
- Modify: `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md` ("Open and unverified", and the phase 3 row's status in "Phases"), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, `deploy/DESKTOP.md`, `docs/superpowers/plans/completed/phase-3-desktop-app.skeleton.md` (one line pointing to this plan)

Acceptance run (a person or an agent on an Apple Silicon Mac, with the signed build from Task 12, or the unsigned one if Task 12 is waiting on the owner, and the report says which):
Steps 2 to 5 and 9 were run by the owner on 2026-12-01 in a clean macOS 27.2.1 virtual machine (UTM, disposable mode), not on a second account of the build Mac, with the signed 0.1.2 downloaded from the release in the guest's browser. Each step's evidence is a file the guest wrote to a shared folder, together with the owner's screenshots and what he reported seeing: the files hold the sockets, the folder and the app's log, and what a page or Claude Code showed is his. The results are in the spec's "From phase 3's acceptance run".

- [x] **Step 1:** (Done 2026-12-01, counts in the spec.) The whole suite on both engines, typecheck, lint, the web browser tests both ways, the desktop browser tests. Record the counts.
- [x] **Step 2:** (Done 2026-12-01. Two notes, not three: see the correction below.) Standalone, on a clean macOS install: install, choose "On this computer only", set a passphrase, see the recovery codes and the backup key, write one note in each scope standalone has, organization and personal. No sign-in page appeared. `lsof -nP -iTCP -sTCP:LISTEN` lists no socket for the app.
- [x] **Step 3:** (Done 2026-12-01.) Quit, relaunch, unlock. Start a second copy: the first is focused.
- [x] **Step 4:** (Done 2026-12-01. 0.1.2 offered the restore only in Settings…; the build after it shows a start page.) Back up. Delete the app's data folder and its secrets file. Launch, restore with the key, unlock with the passphrase: both notes are there.
- [x] **Step 5:** (Done 2026-12-01 with Claude Code 2.1.334.) Turn the connector on. From Claude Code, add the server with the shown command, list notes, and fail to read the personal note by id. Quit and relaunch: the old token is refused. `lsof` now lists exactly one socket, on `127.0.0.1`.
- [x] **Step 6:** (Done 2026-12-01, with the app in the virtual machine and the stack on the build Mac at `https://aios.internal:9443`: a `localhost` name cannot be reached from another machine. Caddy's root certificate was trusted in the guest only.) Connect mode, against the phase 2 compose stack on `https://aios.localhost` with Caddy's root certificate trusted by the system: enter the address, sign in through the real system browser, see the approval page, approve, land on the notes. The personal space is locked. Sign in a second time with the browser already signed in: the approval page is shown again.
- [x] **Step 7:** (Done 2026-12-01. The app says nothing about why.) As the administrator, remove that member. The app's next request signs it out.
- [ ] **Step 8:** (Not run, the owner's decision of 2026-12-01. The server takes a provider only over `https` unless it is on `localhost`, so Keycloak would need its own name behind Caddy, the server's container would have to trust that certificate, and the realm and the compose file would need changes. A server test runs desktop sign-in through single sign-on against a stand-in, and CI runs the browser's single sign-on against Keycloak.) Sign in through single sign-on with Keycloak from `apps/web/e2e/keycloak/`, from the app. Record whether it was run.
- [x] **Step 8b:** (Done 2026-12-01. The personal scope arrived as the member. The organization scope was refused to the member and imported by the administrator: a member may not write organization notes, so "as a member" was wrong for that half. Both imports were accepted and the notes are in the server's database; that each was opened afterwards is the owner's report.) Moving to a server, which the research never ran between two instances: in standalone export the organization scope and the personal scope, import both on the compose stack as a member, and open one note of each there. Record what arrived and what did not.
- [x] **Step 9:** (Done 2026-12-01, in the virtual machine, as a second account through `sudo -u`.) From a second macOS account on the same Mac, try to connect to the first account's socket. Expected: refused by the 0700 folder. Record the result.
- [x] **Step 10:** (Done 2026-12-01 from run 46750312715. No Windows tester: every line of the checklist stays "not run".) Windows. Read the `desktop.yml` run for the commit under test and record what it ran. If a tester with a Windows 11 machine is available, they follow `DESKTOP.md`'s checklist and fill it in. If not, every line stays "not run". Do not mark Windows as working from CI alone.
- [x] **Step 11:** (Done 2026-12-01.) Write the results into the spec's "Open and unverified" under "From phase 3's acceptance run", including: what was not run, the lock-wait tests that stay PostgreSQL only and why, and that power loss is still untested. Update `DESKTOP.md`'s "how it is known" words.
- [x] **Step 12:** (Done 2026-12-01, in two pull requests: #19 with Steps 1 to 5, 9 and 10 and the fixes the run led to, #20 with Steps 6 to 8b.) Commit: "Record the desktop app's acceptance run".

---

## Left out, on purpose

- **The assistant, a tray icon and a login item.** Phases 5 and 6.
- **Windows signing.** The owner decided on unsigned builds for this phase (2026-12-01).
- **Automatic updates on Windows.** They wait for signing: an unsigned update cannot be checked.
- **Intel Macs.** Not built. The spec marks them "Not recommended".
- **OAuth on the local connector port**, and a connector token that lasts across launches. Either would need a sign-in the standalone person cannot do, or a stored secret that any local program could reuse. See call 4.
- **A tool that moves a standalone database to a server.** Export and import do it for current notes.
- **Showing the backup key a second time, or changing it.** The app keeps the key and goes on writing backups, but a person who lost their copy cannot open them on another computer. A "new backup key" action belongs with phase 4's key rotation.
- **Backups to a cloud service, and backup scheduling beyond daily at launch.**
- **Repairing a damaged local database.** Upstream has no repair. The app offers a restore.
- **Passkey unlock, the vault and the model key.** Phases 4 and 5. Secure storage is ready for a user-held key: `Secrets` gains a field then.
- **An administrator's switch per member for desktop sign-in**, and a list of signed-in desktop apps. Removal ends them. The audit log shows each approval.
- **Linux builds.**
- **Firefox and WebKit** for the web UI's hostile-input tests. Still Chromium only.

## Not verified when this plan was written

- That `pnpm deploy` and electron-builder produce a working archive from this workspace, that PGlite opens inside it, and that a utility process starts under the fuses. Task 1.
- That the session role holds against the real migrations and under Better Auth. The prototype used a toy table. Task 2.
- The names and behaviour of `@better-auth/electron`'s client, its endpoints beyond `/electron/token` and `/electron/transfer-user`, whether it adds tables, and how it behaves inside `createAuth` and through single sign-on. Its `node_modules` were not installed when this was written, so the package was not re-read. Tasks 7 and 8.
- `net.fetch`'s options in Electron 45, and electron-builder's configuration keys for fuses, NSIS and notarization. They are from memory of the documentation. Tasks 4, 1, 11 and 12.
- Whether `safeStorage` works under Playwright and on CI runners without a prompt. Task 1.
- A dump taken from a live PGlite instance. The research dumped an idle one. Task 6.
- `pgDump` against an instance the server holds open. Task 10.
- Better Auth's rate limiter with no client address. Task 3.
- Anything on Windows: the pipe, the link, the installer, secure storage.
- Power loss.
- Everything marked **Spike first**.

## Found while writing

Places where the spec, the research and the skeleton disagreed or pointed at the wrong file. The first three and the fifth were corrected in those documents on 2026-12-01. They stay listed so the reason for each call is on record.

- The research record names `apps/server/src/config/env.ts` for the localhost rule ("The window and the embedded server", the `PUBLIC_URL` row). The file is `packages/core/src/config/env.ts`.
- The skeleton's "What will be built" still says "signed builds for Windows", and its "Done when" asks for an install on Windows "without a security warning". The owner's decision of 2026-12-01 is unsigned builds. The skeleton's header says the spec wins, and this plan follows the spec.
- The spec's "Desktop app" says "updates are signed" in the same sentence as "Windows builds are unsigned". An unsigned Windows build cannot check an update, so this plan turns automatic updates off there (call 10).
- The spec asks for "a per-launch token" on the local connector port, while phase 2 made `/mcp` answer only to an OAuth token from a browser sign-in. The standalone person has no password for that sign-in. This plan resolves it with call 4.
- The research says a standalone entry point "posts `/api/setup` itself". `completeWithToken` is exported from `apps/server/src/auth/bootstrap.ts`, so Task 3 calls it and no request is needed.
- Found in the acceptance run, corrected 2026-12-01: this plan asked for "one note in each scope" and "the three notes" in standalone, and one test line and `DESKTOP.md` spoke of a team note there. Standalone has no teams (call 5 hides Members and Teams, and the local account is the only member), so it has two scopes, organization and personal.
- The phase 3 row's "The same test suite passes against PostgreSQL and PGlite" cannot be met to the letter: the lock-wait tests need two connections, and PGlite has one. Task 13 records them as not applicable.

## Revision 3

- The owner chose to move to Better Auth 1.7.29 on this branch (2026-12-01). Added Task 1b, moved the pins, and made Task 7's spike 3 read the 1.7.28 facts again at 1.7.29. Nobody has reviewed this revision.

## Review, revision 2

Folded in from the security review:

- A restore moved the old data aside and then overwrote `secrets.bin`, so the kept folder lost its pepper for good, and a crash midway began an empty first run. Now the old keys move with the old data, the new ones arrive by rename, and a marker lets the next launch roll back. Task 6.
- Pruning counted every backup in the folder, so a new install would have removed an older install's backups within a week. Backups carry a key id and only matching ones are pruned. Task 6.
- A person who never opens the personal space never saw the backup key, yet backups were written. No backup is written until the key has been seen, and the shell shows it on the first manual backup. Task 6.
- The saved session in connect mode was not tied to a server, and the server address sits in a plain file. The sealed record now names its origin. Tasks 4 and 8.
- The approval rule covered `/sign-in` and `/sso/` only. The plugin issues a code on nine path prefixes and from a cookie. The rule is now by exclusion. `/electron/init-oauth-proxy` is disabled. Task 7.
- The vault will need pages shipped in the app, because connect mode runs the server's web UI. Call 2.
- Smaller: standalone turns desktop sign-in off, the connector text says the port is open to every account and where the token is stored, the redirect rewrite compares parsed origins, `dumpSql` restores the role in a `finally`, a second instance reads only the link, a spike checks `aios:` as a `callbackURL`, the Windows installer ships with a SHA-256, and no certificate override is ever added.

Folded in from the build review:

- The approve route returns a code, not an `aios:` address. The page builds `aios:/auth/callback#token=...` itself, and the app parses that. Tasks 7 and 8.
- Better Auth checks `Origin` only on a request with a cookie, so the exchange's origin test could not pass. A hook now checks it. Task 7.
- The landing order let Tasks 8 and 9 start before Task 5, whose files they edit. It is now one line through the desktop tasks.
- `@electric-sql/pglite-tools` 0.5.0 needs PGlite 0.6.0 exactly. Pinned 0.5.1. Task 10.
- `mcpCalls` throws, and the local port has no Hono to catch it. The port maps errors with `toErrorBody`. Task 9.
- `check:packaged` could not pass in Task 4, before any secrets exist. The step moved to Task 5.
- A sandboxed preload cannot be an ES module. The preloads are `.cts`. Conventions.
- The secure-storage spike covered Playwright only. It now covers two unsigned packaged builds and a CI runner, with a fallback. Tasks 1 and 11.
- Spikes without a failure step now have one, and the `net.fetch` spike checks the headers connect mode depends on. Tasks 1 and 4.
- Smaller: `turbo.json` is not modified, packaging builds the server and web UI first, `allowBuilds` is the pnpm key, `mallory` is a `NonMemberUser`, the limit test asserts the 61st request, `Shell.tsx` has no change-password link, the backup key does not show in `PersonalSettings.tsx`, the `database` view has a test, `app.test.ts` restores the session role, and the acceptance run moves notes between two instances once.

Not taken:

- Blocking a start when the data folder is absent, keys are present and a mode is already saved. A first run that crashes after the keys are written looks the same, and blocking it would strand a new install. The restore marker covers the case the reviewer raised.
- Sealing backups to a public key so that no backup key is stored. Whoever can read the stored key can read the pepper beside it, so it protects nothing more, and it adds a second kind of key for the person to keep.
