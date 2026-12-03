# Phase 4, Vault: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Draft for the owner's approval. Nothing is built. "For the owner" at the end holds what he has to answer first. Reviewed twice on 2026-12-03: once by one reviewer, then by three (an attacker's reading, a fact-check against the code, and coverage with the copy). What they found is in.

**Goal:** A person can keep personal notes that only their own device can read: the desktop app encrypts and decrypts them, the server stores ciphertext and never receives the key, and every other reader (server search, the connector, export, a browser) is refused. The same pull request proposes the wording of the recovery pages' copy the owner has not approved.

**Architecture:** The vault key is 32 random bytes made in the desktop app's main process. It, the passphrase and the plaintext exist only in that process and in one window, `app://vault`, whose code ships inside the signed app and which can reach nothing on the network: it talks to the main process over a narrow preload, and the main process talks to the server over new routes that carry ciphertext only. All vault cryptography runs in the main process, with the code the server already uses for Standard notes. The key rests on the device wrapped under a passphrase typed only in that window, and the wrap is sealed with the operating system's secure storage. The vault recovery key a person keeps is the vault key itself, written out. The server holds one thing about the key: a one-way check value, so a device can tell the right key from a wrong one.

**Tech Stack:** TypeScript as phases 1 to 3. In the desktop app's main process: `hash-wasm` for Argon2id, `node:crypto` for HKDF and HMAC, `@aios/core` for AES-256-GCM, `fflate` for the export. A second Vite build of `apps/web` for the vault window. PostgreSQL and PGlite, one new migration. Two packages become dependencies of the desktop app, `hash-wasm` and `fflate`, each already in the repository at a pinned version.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", the whole "Owner decisions" table, "### Scopes and who may do what", "### Personal-space encryption" and "### Desktop app" before any task. The "Owner decisions" table is settled.

**Skeleton:** `docs/superpowers/plans/phase-4-hardening.skeleton.md`. This is the last of its four plans. It covers the Vault block and this line of "Done when": the server never receives a vault key, shown by inspecting every request the desktop app sends.

**Research:** `docs/superpowers/research/phase-4/vault.md`, written 2026-12-01. Its file and line references still hold (see "Checked for this plan"). Its "For the owner" section is out of date: the owner decided all four items on 2026-12-01.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Checked for this plan (2026-12-03)

Read at commit `cdb6ff0`. A delegate read each file named, the author read again the rows marked "author", and the second review's fact-checker read every row again. Rows marked "ran it" were run.

| Fact | Where |
|---|---|
| `apps/desktop/src`, `packages/core/src/notes`, `packages/core/src/crypto` and `apps/server/src/http/routes/notes.ts` have not changed since the research was written, so its line references hold | `git diff --stat 22d5d2d HEAD` on those paths: empty (author and reviewer, ran it) |
| Electron 45.5.0 carries Node 24.22.3. `crypto.argon2` and `crypto.argon2Sync` exist there and **fail when called**: `ERR_CRYPTO_ARGON2_NOT_SUPPORTED`. `hash-wasm` 4.13.0's `argon2id` runs there: 32 bytes in 132 ms at 65,536 KiB, 3 passes, 1 lane. Plain Node 24.23.0 runs `crypto.argon2Sync` in 92 ms | `ELECTRON_RUN_AS_NODE=1 electron -e` (author, ran it, after a reviewer found the first check had only tested that the function existed). Not run inside a started app's main process |
| `tier` allows `'standard'`, `'automation'`, `'vault'`. A personal note must have a tier and may not have a clear path, title or search vector. An organization or team note's tier is null. No code reads `tier`: only `insertPersonal` writes `"standard"` | `packages/core/src/db/migrations/0002_notes.ts:39`, `:47-54`; `packages/core/src/notes/repo.ts:546` |
| `notes_keep_scope` does not freeze `tier`, so an update could change it today | `0002_notes.ts:99-114` |
| Every walk of a person's personal notes opens each head under the Standard key and fails whole on one that does not open: `personalHeads` (`repo.ts:353`), `openHeads` (`:376`), `refreshPaths` and `headNonces` (`:637`, `:656`), and the rotation query, a raw `sql` template (`packages/core/src/keys/user-keys.ts:260-273`). By-id reads go through `load` (`repo.ts:130`) and `requireKey` (`:158`), which returns early for a row that is not personal (`:162`). There is no sixth reader: export and search go through `personalHeads`, import through `refreshPaths` and `headNonces`, and the dump and the purge take whole tables | read; the reviewer looked for a sixth |
| A delete sets `deleted_at` only, through the application role's update grant. `updated_at` does not change | `repo.ts:792-797` (author) |
| `seal`, `open`, `sealNote(dek, aad, payload)` and `openNote(dek, aad, sealed)` are WebCrypto from `node:crypto`. The module also runs `Buffer.alloc(0)` when loaded, so it cannot sit in a browser bundle. `NoteAad` is `{ownerId, noteId, revision}`, its bytes are `owner\nnote\nrevision`, and an id with a line break or a revision that is not a positive integer throws `RangeError`, not `DecryptError`. Each seal draws 12 random bytes | `packages/core/src/crypto/aead.ts:1`, `:19`, `:30-44`, `:63-78`, `:93-135` (author; a reviewer built it with Vite and found `Buffer.alloc` in the bundle) |
| The desktop's main process imports core only through `@aios/core/desktop`. A subpath export is an entry in `packages/core/package.json` `exports` and the `tsc` build, with no bundler. `./kdf-params` is the browser-safe one | `apps/desktop/src/*.ts`; `packages/core/package.json:8-21` (author) |
| The purge deletes every personal note of the person, whatever its tier, then the `user_keys` row | `0006_purge_personal.ts:25-27` (author) |
| A stale save answers 409 `STALE_REVISION`, and `StaleRevisionError` carries an opened note, which `toErrorBody` sends as `current`, typed `NoteView` | `apps/server/src/http/errors.ts:37`, `:138`, `:223-231`; `repo.ts:50-54` (author) |
| `requireFreshSession` reads the session from the database on each request, so it sees a revocation at once. It is not a test of how lately the person signed in | `apps/server/src/http/session.ts:98-102` (author) |
| Answers that carry notes or keys get `cache-control: no-store` by one pattern, `NO_STORE`. Every path is logged, with no body. A request body is capped at 8 MiB | `apps/server/src/http/app.ts:38`, `:68-73`, `:107` (author; the cap by the reviewer) |
| The search's matching is private to `search.ts`: `queryOf`, `plain`, `snippetOf`, and the markers `START` and `STOP`, which `searchShared` uses too. `searchPersonal` passes the body through `plain` | `packages/core/src/notes/search.ts:15-26`, `:49`, `:92-100`, `:124-131` |
| `titleOf` lives in `transfer/import.ts`, which imports the repository, and `fileOf` is private to `transfer/export.ts` | `packages/core/src/transfer/import.ts:2-11`, `:136`; `export.ts:22-25` (author) |
| The newest migration is `0009_escrow`. A migration is a module with `up(trx)`, appended to the array in `packages/core/src/db/migrate.ts:21-31`. Each test run gets a fresh database | read |
| A boolean setting is a key in `migrationSchema`, a field of `Config` and a line of `toConfig`. It reaches `deploy/compose.yaml` (`x-app` environment), `deploy/chart/values.schema.json`, `values.yaml` and a check in `deploy/chart/check.mjs`. Test files that build a whole `Config` by hand fail the type check until they have the field; `testing/engines.ts` is `satisfies Partial<Config>` and does not | `packages/core/src/config/config.ts:41`, `:102-105`, `:295`; `apps/server/src/testing/kit.ts:91`, `apps/server/src/auth/auth.test.ts:23`, `packages/core/src/testing/dump.test.ts:31`, `packages/core/src/db/session-role.test.ts`, `dump.test.ts` |
| Core tests seed the auth tables with `stubAuthTables` and a `seedAuth` local to each file. The connector's tests are `tools-read.test.ts` and `tools-write.test.ts` | `packages/core/src/testing/engines.ts`, `packages/core/src/notes/repo.test.ts:34`; `apps/server/src/connector/` (author) |
| The notes window loads `app://aios/personal`. In connect mode its code is whatever the organization's server answers, it has no preload, and its title is the page's. The shell pages are the only pages that ship in the app: `app://shell` on session `shell`, an allowlist of files read from the package, answered with the policy in the page's `meta` tag, with their own preload. A protocol handler belongs to one session | `apps/desktop/src/main.ts:129-133`, `:325-330`, `:423-462`, `:599-601`, `:1185-1196`; `preload-shell.cts`; electronjs.org/docs/latest/api/protocol |
| An IPC channel is a name in `CHANNELS` with a kind, `"shell"` or `"product"`. `mayCall` admits a shell channel from `app://shell/` only and a product channel from `app://aios/` in standalone only. Handlers are registered through `serve`, which checks `mayCall` on the sender's frame URL. A test holds each preload to the table's channels | `apps/desktop/src/ipc.ts:4-25`, `:102-113`; `ipc.test.ts:64-80`; `main.ts:959-966` |
| `registerHandler` keeps the upstream getter, the cookie jar and the sender in its closure and returns nothing. `toUpstream` refuses a host other than `aios`, and sets the cookie, `origin`, `host`, and on a socket the launch token and `x-real-ip` | `apps/desktop/src/transport/handler.ts:96-104`; `forward.ts:26-50` (author; the reviewers) |
| The session ends through `signedOut()`, reached from a 401 on `GET /api/me`, from the served page going to `/sign-in`, and from a failed start. A server is chosen in `useServer`, a sign-in completes in the connect client's callback, `restore` swaps the local database, and `shell:forget-server` and `shell:switch-mode` are IPC handlers | `main.ts:453-457`, `:599-601`, `:642-659`, `:881-955`, `:1038`, `:1051`, `:1218` (author for `signedOut`; the reviewer for the rest) |
| `safeStorage` is used through an interface named `Vault` (`available`, `seal`, `open`), with a plain stand-in for tests chosen by `AIOS_TEST_VAULT=plain`. `writeSecrets` writes 0600 through a temporary file and a rename, inline. Electron 46 removes the synchronous functions, and its asynchronous ones read what the synchronous ones wrote | `apps/desktop/src/secrets.ts:6-10`, `:67-90`; `main.ts:205-209`; electronjs.org/docs/latest/api/safe-storage |
| The application menu is built by `menuTemplate` in `harden.ts`, which has its own test. "Settings…" opens the shell window, and the desktop tests find it by label. `hardenWindow` denies `window.open`, navigation off the window's origin and webviews. `hardenSession` denies permissions | `apps/desktop/src/harden.ts:41-58`, `harden.test.ts:75`; `main.ts:293-302`, `:1116`; `apps/desktop/e2e/app.ts:28-36` |
| The packaged app's fuses turn off `--inspect` and running as Node. Nothing stops `--remote-debugging-port`: `main.ts` reads only the `check-only` switch | `apps/desktop/electron-builder.yml`; `main.ts:159` (reviewer; author for the switch) |
| `stage.mjs` copies `apps/web/dist` to `stage/web`. Unpackaged, the app reads the web UI from `../web/dist`. The web build has one entry and `assetsInlineLimit: 0`. `.gitignore` and Biome ignore `dist/` only, and turbo's build output is `dist/**` | `apps/desktop/scripts/stage.mjs:23`; `main.ts:486-488`; `apps/web/vite.config.ts`; `.gitignore:14`; `turbo.json:4-6` (author) |
| Every desktop e2e runs the unpackaged app. `startServer(dir, { publicPort })` passes a fixed environment. The connect tests' sign-in helpers and their recorder, which answers one fixed page, are private to `connect.spec.ts`. That file's front forwards to a port it can change | `apps/desktop/e2e/app.ts:25-26`, `:72`; `e2e/server.ts:29-52`; `e2e/connect.spec.ts:51-60`, `:69-195`, `:528-560` |
| The web tests seed each database before any server starts, and a running server holds its PGlite folder | `apps/web/e2e/seed.ts:76`; `global-setup.ts` |
| `checkPassphrase(passphrase, email)` normalizes to NFC, needs the person's address and imports nothing. The Argon2id default is 65,536 KiB, 3 passes, 1 lane, and the floor is 19,456 KiB and 2 passes. `GET /api/me` answers the person's id and address | `apps/web/src/crypto/kdf.ts:5-14`, `:75-88`; `apps/server/src/http/routes/me.ts:39` |
| `Markdown.tsx` and `render.ts` import only React, `marked` and `dompurify`. `NoteEdit.tsx` imports the API client. `react-router` holds `fetch(` in its loader code | `apps/web/src/markdown/`; `apps/web/src/pages/NoteEdit.tsx:3` (author; `react-router` by the reviewer) |
| The connector refuses every personal target, and passes no key to by-id reads, so a personal id answers "Not found" there with or without a tier check | `apps/server/src/connector/tools.ts:59`, `:160`, `:175`, `:278`, `:344` |
| A backup holds the database and `secrets.bin`. A restore moves `data` and `secrets.bin` aside and leaves the rest of the data folder | `apps/desktop/src/standalone/backup.ts:48-58`; `deploy/DESKTOP.md` section 5 |
| The twelve recovery strings and the three silent cases of Task 8 are as that task quotes them, and `apps/web/e2e/escrow.spec.ts:28-47`, `:888` and `:1064` assert the present strings | `apps/web/src/pages/AskCustodians.tsx:34-35`, `:244-262`, `:296-384`; `apps/web/src/personal.ts:346-361`, `:414-441`; `apps/web/src/pages/EscrowPrompt.tsx:48-64`; `apps/server/src/escrow/state.ts:263-264`, `:300`; `apps/server/src/http/errors.ts:159` (author read the main ones; the reviewer each) |

Not checked, and so a spike in the task named: anything in a started Electron app (Tasks 3 and 5), Windows for every row, the heap of an unlocked vault (Task 4), and whether two launches on two data folders run side by side (Task 5).

## Calls made in this plan

The spec and the owner's decisions do not settle these. Each is open to the owner's correction and ends with what it costs if it is wrong. Numbers in brackets are the items of `vault.md`, "What the plan must decide". "(review)" marks what a review changed.

**Where the vault runs**

1. **The key and all vault cryptography stay in the main process. Vault notes are shown only in a window whose code ships in the app, `app://vault`, on its own session** [1]. No page the server serves ever holds vault plaintext or the key. The window's session cancels every request that is not to `app://vault`, so its only way out is the preload. Cost: a second window, and a small editor of its own.
2. **The vault window is a second Vite build of `apps/web`,** from `vault.html` into `dist-vault/`, staged into the package as `vault/` beside `web/` [1]. It reuses the Markdown renderer and writes its own form, because the web app's editor imports the API client (review). It imports nothing that reaches the network, `react-router` included. The server's own web build does not carry it. Cost: a second build, and a test must hold the "no network" rule.
3. **The whole web UI is not moved into the app in connect mode** [2]. That would protect the Standard passphrase from a hostile server too, which the spec does not promise, and needs a version contract between app and server. It is the owner's later decision.

**The key**

4. **One vault key per person, held per device** [4]. Each device wraps it under its own vault passphrase with Argon2id at the web app's default cost, then seals the wrap with the operating system's secure storage [3]. `safeStorage` alone does not protect from other programs of the same user on Windows. The passphrase alone would not protect a copied file. Argon2id comes from `hash-wasm`, because Electron's own `crypto.argon2` refuses to run (review, ran it). Cost: a passphrase per device, typed at each launch, separate from the personal-space passphrase, and one more package in the main process.
5. **The vault recovery key is the vault key itself, written as 52 characters.** *The owner decided on 2026-12-01 that no wrap of the vault key is stored on the server, under a passphrase "or anything else", and that a recovery key the person keeps is required before the first vault note.* With no wrap anywhere, the only thing a recovery key can be is the key. A person types it back before the vault exists. It is always called the "vault recovery key", because the app already has recovery codes and, in standalone, a 52-character backup key in another alphabet (review). Cost: whoever holds that paper and can reach the ciphertext reads the vault, and it cannot be cancelled short of a new key, which this plan does not build (call 13).
6. **The server stores a check value of the key,** 32 bytes, one row per person: HMAC-SHA-256 of the user id, under a key derived from the vault key with HKDF-SHA-256 and the info `aios vault check v1`. The row is what tells a second device that a vault exists, so it does not make a second key. The check value adds two things a bare row would not: a typed recovery key is known right or wrong while the vault holds no note, and a key file left from an older vault of the same account is refused. It is one-way over 256 random bits, so it gives the server nothing to guess, and a server that swaps it can only make a device refuse a key, never accept one the person did not type. Cost: the server holds something derived from the key. "The server never receives a vault key" stays true, and the done-when test searches for the key, not the check value. The owner chooses between this and storing nothing derived from the key (item 1 of "For the owner").
7. **A second device joins with the vault recovery key only** [7]. Device-to-device transfer through a relay is not built. Cost: setting up a second computer means typing 52 characters.
8. **A person who has the vault open may see the vault recovery key again, after typing the vault passphrase** (review). Without it, someone who lost the paper and still has a working computer has no way to a second computer but to export, delete the vault and retype every note. Cost: someone at an unlocked computer who also knows the passphrase can copy the key. They can already read and export every note. The owner decides (item 3).
9. **The device never overwrites a key file and never trusts the server about one** (review). A server that says "no vault" to a device holding a key file gets a state of its own, never the set-up page. A key file that would be replaced is renamed aside first. A key that the server's check value does not match is refused and kept, because a server can cause that mismatch at will.
10. **The existing `Vault` type in `secrets.ts` is renamed `Keychain`,** so the code has one meaning for the word [4]. The test switch `AIOS_TEST_VAULT` keeps its name: `deploy/DESKTOP.md` documents it.

**The notes**

11. **A vault note uses the Standard payload and binding:** `sealNote` and `openNote`, with path, title, tags and body inside the ciphertext, bound to owner, note id and revision [5]. The device makes the note id. The device owns path uniqueness on that device, since the server cannot read a path. Two devices can still make one path at once: the list then shows both and the export names the second with a suffix.
12. **The server gets new routes that carry ciphertext only, and every existing reader of personal notes filters to `tier = 'standard'`** [6]. A vault id asked of a Standard route answers "Not found". The filter fails closed for the Automation tier too, which phase 6 must open on purpose. Cost: two sets of note routes.
13. **No vault key rotation in this plan** [12]. The personal-space rotation skips vault rows. The owner-update policy on revisions already lets a device re-seal its own ciphertext, so a later plan can add it without a migration. Cost: a vault recovery key that leaks stays good.
14. **Search is in memory in the main process, rebuilt at unlock,** with the matching the server's personal search uses [8]. No index on disk. The limits are the product's export limits: 5,000 live notes and 50 MiB of text. The server bounds a vault at 64 MiB of live ciphertext, the device refuses a save that would take the opened text past 50 MiB, and a vault already past it still opens, to read, export and delete (review). Cost: every unlock downloads every head, in pages.
15. **The device bounds everything the server sends** (review): the size of an answer, the number of pages, a cursor seen before, the shape of each head. A hostile server can make the vault fail to open. It cannot hang the app or exhaust its memory.
16. **A server that withholds a revision, answers an older head, or shows two devices different heads is not detected** [10]. The binding stops a swap between notes, revisions or people. Cost: a known limit, in the guide.

**Around it**

17. **A person can delete their vault and start again** (review). The row is written once, so without this a person who lost the vault recovery key and every device could never have a vault again, and neither could one whose session someone else used to post a false check value. Deleting removes every vault note and the row, needs the words typed out, and is audited. It asks for nothing a stolen session does not have (call 23).
18. **The setting is `VAULT`, `true` or `false`, default `true`.** *The switch itself is the owner's decision.* With it off, a person can still unlock, read, export and delete the vault notes they have, and cannot create a vault or write to one. Cost: an organization that turns it off still stores ciphertext until each person deletes theirs or is purged.
19. **Standalone has the vault** [9]. There it keeps notes from the local connector, and later from the assistant and scheduled runs, not from an operator, and the pages say that and not "the server". A backup holds vault ciphertext and never the vault key, so a backup file and its key do not open vault notes. A restore leaves the key file where it is: on the same computer the vault opens as before when the backup holds the same vault, and the check value refuses the key when it does not. On a new computer the app asks for the vault recovery key.
20. **The vault locks, and its window is destroyed, when the window closes, when "Lock" is pressed, when the app quits, and at every change of session, server or mode** (review). The key is zero-filled, the opened notes are dropped, and ending the renderer drops what it showed. A closing window with unsaved text asks first. A lock the person did not ask for tells them which note's unsaved text was lost. No idle timer. Cost: a window left open stays open, and a forced lock loses a draft.
21. **The vault window exports the vault as a zip of Markdown** to a file the person chooses, after the vault passphrase is typed again, as a personal export asks for it (review). The server cannot see an export, so it is not in the audit log. Import into the vault is not built. Cost: bulk loading a vault is by hand.
22. **Two audit types, `vault.created` and `vault.deleted`.** A note's saves are not audited, as Standard personal saves are not.
23. **The vault protects what a vault note says, not that it stays** (review). The page the server serves holds the person's session, so it, or anyone with that session, can delete vault notes, delete the vault, or add revisions that open under no key. The device then shows the newest revision that does open and says so. "A recovery key before the first note" is likewise the app's rule: the server takes a check value from any client that holds the session. The vault window's title is set by the app, and its pages say the passphrase and the vault recovery key are typed nowhere else, because a served page could draw a lookalike. Cost: a stated limit, in the guide. Closing it would mean the app signing every vault request with a device key.
24. **A browser, and the notes window in the desktop app, show one line:** how many vault notes exist and that they open in the desktop app. *The owner's decision.* The server knows only a count: titles are inside the ciphertext.
25. **The packaged app quits when started with a remote-debugging switch** (review). Otherwise another program of the same user can start the app with one and read the vault window. It is true of the personal-space passphrase today. Cost: none known.
26. **The new key file uses the `Keychain` interface as it is.** The synchronous `safeStorage` functions go in Electron 46, and the app is pinned to 45. When the app moves to the asynchronous ones, the key file moves with `secrets.bin`, and no stored format changes.
27. **Legal hold and retention get a statement, not a mechanism.** The guide says an organization cannot read or produce vault notes and can turn the vault off. The skeleton's research item on a position for departed members' notes is not answered here.
28. **One pull request,** from branch `phase-4-vault`, as the owner asked for the other three. The guide is `deploy/VAULT.md`.
29. **The recovery pages' copy is in Task 8 of the same pull request.** *The owner asked for that on 2026-12-03, when he asked for this plan.* Each sentence there is a recommendation, built only where the owner says yes.

## Global Constraints

- **Settled, not to be reopened:** no wrap of the vault key is stored on the server, under a passphrase or anything else. The web UI shows that vault notes exist and says they open in the desktop app, and never opens them. A recovery key the person keeps is required before the first vault note. Escrow never covers the vault. The vault is a per-deployment switch, on by default. One organization, one replica.
- **The anti-goal:** no administrator reads a personal space through the app, an impersonated session, the database or a backup. For the vault that extends to whoever controls the server and the code it serves.
- **The vault key, the vault passphrase and the vault recovery key exist only in the desktop app's main process and the `app://vault` window.** Vault plaintext exists only there too. None of them is ever in a request, a log line, an audit row, an error's message, or any page loaded from `app://aios`. The key is in one file, the key file, wrapped. Plaintext is written to disk only by the export the person asks for, to the place they choose.
- **An error carries none of what the person typed.** Electron prints a handler's error to the terminal.
- **Nothing server-side opens a vault note:** not search, the connector, export, import, rotation, the assistant or a scheduled run. A new reader of personal notes filters by tier.
- **The device trusts nothing the server says about the key or the size of an answer.** It never deletes or replaces a key file because of a server's answer.
- **Every new table is in schema `app`, has forced row-level security and a policy, and its grants are listed in both `catalogSuite` callers.** The server reaches the database through `withUser` or `withSystem`.
- **Argon2id for the vault passphrase is never below the web app's floor:** 19,456 KiB and 2 passes. New wraps use 65,536 KiB, 3 passes, 1 lane.
- **Versions.** `hash-wasm` and `fflate` in `apps/desktop` at exactly the versions `apps/web` and `packages/core` pin.
- **The web app never imports `@aios/core/device`,** which loads `node:crypto`.
- **Never on the owner's Mac for this plan:** a container other than the test database `aios-test-pg`, `sudo`, opening `deploy/secrets/` or `deploy/.env`, touching the volumes `aios_*`.
- **Names in examples are generic:** `aios.example.com`, `example.com` addresses.
- **Every statement in `deploy/VAULT.md` says how it is known:** checked by a named test, read in a named file, inferred from a named page, or not run.
- **Every rule in `.claude/rules/server.md` and in the earlier plans' Global Constraints still holds.**

## Conventions for every task

- **Branch:** `phase-4-vault`, which exists and holds this plan. `main` is protected: a pull request, the checks `check` and `browser`, signed commits. The owner merges by his word.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, see them pass, run the whole suite of that package, commit. Stage only the files the task names.
- **Run commands:** `docker start aios-test-pg`, then `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/server test <pattern>` (and `@aios/core`, `@aios/web`, `@aios/desktop`), `pnpm turbo run typecheck`, `set -o pipefail; RTK_DISABLED=1 pnpm lint`, `KUBECONFIG=/dev/null node deploy/chart/check.mjs`, `pnpm --filter @aios/desktop e2e -- e2e/<file>`. Build `@aios/core` and `@aios/server` before testing a package that imports them, and `@aios/web` before a desktop e2e: that script builds the desktop package only. One suite at a time. Do not set `CI` locally. Compare a timeout under load against a run on `main` before blaming a change.
- **A behaviour's test must fail when the behaviour is removed.** Remove it once and watch the test fail before the commit.
- **Test lists.** Each test is a name and the exact result it asserts. Server and core tests run on both engines unless the task says otherwise.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use.
- **Spikes** are recorded in `docs/superpowers/research/2026-11-28-multi-user-aios-research.md` under `### Vault plan, Task <n>` with "Ran it". A spike's outcome that the task does not name is a stop: report before going on.
- **Copy.** Sentences in quotation marks in a task are the exact text. No long dashes. Every error says what happened and what to do.
- **Bytes on the wire** are base64, as the personal routes send them.
- **The vault recovery key's form.** The 32 key bytes read as a big-endian bit string with four zero bits appended, 5 bits per character, in the alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`: 52 characters, shown as 13 groups of 4 with hyphens. Reading accepts lower case, spaces and hyphens, takes `O` as `0` and `I` or `L` as `1`, as the recovery codes do, and refuses a last character whose four spare bits are not zero.
- **The origin of a vault.** In connect mode it is the server's origin as `useServer` holds it. In standalone it is the constant `standalone`. The key file's name and the wrap's binding both use it.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **A person forgets the vault passphrase and has the vault recovery key.** They type the key in the vault window, choose a new passphrase, and their notes open. Tasks 3 and 5.
2. **A person opens the vault on a second computer without the vault recovery key.** The app does not make a second key. It says a vault already exists and asks for the key. Tasks 2, 4 and 5.
3. **A person lost the paper and still has a computer where the vault opens.** They read the key again there, after the passphrase. Tasks 4 and 5.
4. **A person loses the vault recovery key and every computer.** The notes are lost. They can delete the vault and make a new one. Tasks 2 and 5.
5. **Two devices edit one note.** The later save is refused as stale. The window keeps the person's text and offers the newer version beside it. Tasks 2 and 4.
6. **The vault is switched off while people hold vault notes.** They still unlock, read, export and delete them, and are told why they cannot write. Tasks 2, 4 and 5.
7. **A person signs out, signs in to another server, or another person signs in on the same computer, with the vault window open.** The vault locks and its window closes. The other account never opens this account's key file, and no save goes out under another person's session. Tasks 3 and 5.
8. **A person with vault notes uses everything else:** the personal list, search, export, import and the key rotation all work and none shows or touches a vault note. Task 1.
9. **The page the server serves tries to read the vault:** to call its channels, to open, frame or navigate to `app://vault`, or to read its storage. Each is refused. Task 5.
10. **The server lies or misbehaves:** it says no vault exists to a device that holds a key, swaps the check value, loops a cursor, or sends a head that is not a head. The device keeps its key file, never shows set-up over a key, and does not hang. Task 4.
11. **Someone with the person's session adds a revision that opens under no key, or deletes a note.** The device shows the newest revision that opens, says so, and can still save over it. A deleted note is gone, and the guide says so. Task 4.
12. **The server is down or the computer is offline with the vault window open.** A save says so and the text stays in the form. Task 5.

## Landing Order

```
1 → 2 → 3 → 4 → 5 → 6 → 7        8 at any point
```

One branch, one pull request. Task 2 must not land without Task 1: a vault row in a database whose readers do not filter breaks the person's whole personal space. Task 8 touches the recovery pages only and depends on no other task.

## File Structure

```
packages/core/src/db/migrations/0010_vault.ts    tier frozen at the vault's edge; vault_keys; a vault note needs its row; purge; delete
packages/core/src/notes/repo.ts                  every walk filters to 'standard'; a vault id is not found
packages/core/src/keys/user-keys.ts              the rotation skips vault rows
packages/core/src/notes/vault.ts                 the only reader and writer of vault rows, ciphertext only
packages/core/src/notes/vault-limits.ts          the vault's four limits, with no import
packages/core/src/notes/match.ts                 the search's matching, lifted from search.ts
packages/core/src/notes/path.ts                  normalizePath and its error, moved from repo.ts
packages/core/src/transfer/file.ts               fileOf and titleOf, moved from export.ts and import.ts
packages/core/src/keys/kdf-params.ts             gains checkPassphrase, KDF_FLOOR, KDF_DEFAULT, moved from the web app
packages/core/src/device.ts                      the entry the desktop's main process imports: no database in it
packages/core/src/config/config.ts               vault: boolean
packages/core/src/audit/audit.ts                 vault.created, vault.deleted
apps/server/src/http/routes/vault.ts             /api/vault, /api/vault/notes
apps/desktop/src/secrets.ts                      Vault renamed Keychain; writeSealedFile
apps/desktop/src/vault/key.ts                    the key, the recovery key's form, the check value, the wrap
apps/desktop/src/vault/keyfile.ts                the sealed key file, one per origin and person, never overwritten
apps/desktop/src/vault/remote.ts                 the server's vault routes, bounded
apps/desktop/src/vault/store.ts                  the unlocked vault: notes in memory, paths, search, save
apps/desktop/src/vault/session.ts                state, set-up, unlock, recover, lock
apps/desktop/src/preload-vault.cts               window.aiosVault
apps/desktop/src/ipc.ts, main.ts, harden.ts      the "vault" channel kind, the window, its session, the menu item
apps/web/vault.html, apps/web/src/vault/         the vault window's pages
apps/web/vite.vault.config.ts                    the second build, into dist-vault
apps/web/src/pages/NoteList.tsx                  the one line about vault notes
apps/desktop/scripts/stage.mjs                   stages dist-vault as vault/
apps/desktop/e2e/connect-helpers.ts, proxy.ts    sign-in helpers lifted from connect.spec.ts; a recording proxy
apps/desktop/e2e/vault.spec.ts                   the window, the isolation, the done-when test
deploy/VAULT.md, deploy/compose.yaml, deploy/chart/   the guide and the setting
apps/web/src/pages/AskCustodians.tsx, EscrowPrompt.tsx, PersonalSettings.tsx, personal.ts, escrow.ts   Task 8
apps/server/src/escrow/state.ts, startup.ts      Task 8
```

---

### Task 1: Nothing on the server opens a vault note

**Files:**
- Create: `packages/core/src/db/migrations/0010_vault.ts` (its first statement only), `packages/core/src/notes/vault-refusal.test.ts`
- Modify: `packages/core/src/db/migrate.ts`, `packages/core/src/notes/repo.ts`, `packages/core/src/keys/user-keys.ts`

**Interfaces:**
- Consumes: `forEachEngine`, `stubAuthTables` from `packages/core/src/testing/engines.ts` and a `seedAuth` local to the test file, as `packages/core/src/notes/repo.test.ts:34` has one; `sealNote` from `packages/core/src/crypto/aead.ts`.
- Produces: `NoteRow` gains `tier`. In the migration: `notes_keep_scope` also refuses a change of `tier` into or out of `'vault'`.

Decisions:
- `NOTE_COLUMNS` selects `tier`. `requireKey` throws `NotFoundError` for a personal row whose tier is not `'standard'`, after its early return for a row that is not personal (`repo.ts:162`), whose tier is null, and before any key is looked at. So read, update, delete, revisions and one revision all answer "Not found" for a vault id, locked or unlocked.
- `personalHeads`, `openHeads`, `refreshPaths`, `headNonces` and the rotation's query each add `tier = 'standard'` to their `where`. Four are Kysely builders and the rotation's is a raw `sql` template (`user-keys.ts:268-272`), so each carries the condition itself.
- The migration replaces `app.notes_keep_scope` with the same body plus a refusal when `old.tier` and `new.tier` differ and either is `'vault'`. A change between `'standard'` and `'automation'` stays allowed: phase 6 moves notes between them. Read `0002_notes.ts:99-114` and `0008_revision_client.ts` for how a trigger function was replaced before.
- The test seeds a vault note directly, as the owner, with ciphertext sealed under a key the server never has.
- The connector needs no test here: it passes no key, so a personal id is "Not found" with or without the tier check.

Tests (`vault-refusal.test.ts`, each with one vault note and two Standard notes in the person's space, unlocked):
- `the personal list shows the two Standard notes`.
- `a personal search that matches the vault note's text finds nothing in it`: the hit list has no vault id.
- `a personal export holds two files`.
- `an import of a path the vault note uses makes a new Standard note`: created 1, and the vault row is unchanged.
- `an import of a path a Standard note uses revises it, with a vault note present`: revised 1.
- `reading the vault note by id is not found`: also update, delete, list revisions, one revision.
- `a key rotation succeeds and leaves the vault revision byte for byte`.
- `an update that makes a Standard note a vault note, or a vault note a Standard one, is refused`: by the database.
- `an update between standard and automation is allowed`.
- `a purge deletes the vault note too`.

- [ ] **Step 1:** Write the tests. Run `pnpm --filter @aios/core test vault-refusal`. Expected: fail, most with a `DecryptError`.
- [ ] **Step 2:** Add the migration's trigger and the five filters. Tests pass on both engines.
- [ ] **Step 3:** Remove each of the five filters once, one at a time, and see a test fail each time: `personalHeads` fails the list, `refreshPaths` or `headNonces` the second import test, the rotation's its own. Put each back. Whole core suite, typecheck, lint. Commit: "Keep every server reader away from vault notes".

---

### Task 2: The vault's row, its setting and its routes

**Files:**
- Create: `packages/core/src/notes/vault.ts`, `vault.test.ts`, `packages/core/src/notes/vault-limits.ts`, `apps/server/src/http/routes/vault.ts`, `vault.test.ts`
- Modify: `0010_vault.ts`, `packages/core/src/notes/vault-refusal.test.ts` (its seed inserts a `vault_keys` row first, since the new trigger refuses a vault note without one), `packages/core/src/db/schema.ts`, `packages/core/src/index.ts`, `packages/core/src/config/config.ts`, `packages/core/src/audit/audit.ts`, `packages/core/src/db/catalog.test.ts`, `apps/server/src/auth/auth.test.ts` (the second `catalogSuite` caller), the hand-built `Config` literals named in "Checked for this plan" and `packages/core/src/testing/engines.ts`, `apps/server/src/http/app.ts`, `apps/server/src/http/errors.ts`, `apps/web/src/pages/Audit.tsx`, `deploy/compose.yaml`, `deploy/chart/values.schema.json`, `values.yaml`, `check.mjs`

**Interfaces:**
- Consumes: `withUser`, `Tx`, `audited` and `requireSecure` from `routes/personal.ts`, `requireFreshSession`, `NotFoundError`, `lockPersonalSpace` from `packages/core/src/keys/user-keys.ts`, `newMember` and `forEachServerEngine` from `apps/server/src/testing/kit.ts`.
- Produces, in `0010_vault.ts`:
  - Table `app.vault_keys (user_id text primary key, check_value bytea not null check (octet_length(check_value) = 32), created_at timestamptz not null default now())`, forced row-level security, policies for the owner to select and insert their own row, grants `select, insert` to `aios_app`.
  - A trigger, `security invoker`, that refuses a note with `tier = 'vault'` whose owner has no `vault_keys` row.
  - `app.purge_personal` replaced to delete the person's `vault_keys` row as well.
  - A definer function `app.vault_delete() returns int` that deletes the caller's own vault notes and row and returns the count of notes, the only way either goes while the person is a member. It is added to `definerFunctions` in both `catalogSuite` callers.
- Produces, in `config.ts`: `vault: boolean`, from `VAULT`, default `true`.
- Produces, in `vault-limits.ts`: the four limits below, as plain numbers with no import, so the desktop's entry can carry them. `vault.ts` re-exports them.
- Produces, in `vault.ts` (core). Each error class has a fixed message, since `toErrorBody` sends it:
  ```ts
  export const MAX_VAULT_CIPHERTEXT = 2_621_440; // 2.5 MiB. The device checks the sealed length before it sends
  export const MAX_VAULT_NOTES = 5_000;
  export const MAX_VAULT_BYTES = 67_108_864;     // 64 MiB of live head ciphertext for one person
  export const VAULT_PAGE_BYTES = 8_388_608;     // a page of heads stops at 8 MiB of ciphertext or 500 heads
  export class VaultExistsError extends Error {}  // "A vault already exists for this account"
  export class VaultMissingError extends Error {} // "This account has no vault"
  export class VaultFullError extends Error {}    // "The vault is full"
  export class NoteExistsError extends Error {}   // "A note with this id already exists"
  export class VaultStaleError extends Error { constructor(readonly current: number) } // "The note has a newer revision"
  export type VaultHead = { id: string; revision: number; nonce: Buffer; ciphertext: Buffer; updatedAt: Date; deleted: boolean };
  export function vaultState(trx: Tx, userId: string): Promise<{ checkValue: Buffer | null; notes: number }>;
  export function createVault(trx: Tx, userId: string, checkValue: Buffer): Promise<void>;       // VaultExistsError
  export function vaultHeads(trx: Tx, userId: string, page: { since?: Date; after?: string }): Promise<{ notes: VaultHead[]; next: string | null }>; // ordered by id; deleted ones too
  export function insertVaultNote(trx: Tx, userId: string, note: { id: string; nonce: Buffer; ciphertext: Buffer }): Promise<{ revision: 1; updatedAt: Date }>; // VaultMissingError, VaultFullError, NoteExistsError
  export function appendVaultRevision(trx: Tx, userId: string, id: string, rev: { baseRevision: number; nonce: Buffer; ciphertext: Buffer }): Promise<{ revision: number; updatedAt: Date }>; // VaultStaleError, VaultFullError, NotFoundError
  export function deleteVaultNote(trx: Tx, userId: string, id: string): Promise<void>;           // NotFoundError
  export function deleteVault(trx: Tx, userId: string): Promise<number>;                          // calls app.vault_delete
  export function vaultRevisions(trx: Tx, userId: string, id: string): Promise<{ revision: number; createdAt: Date; size: number }[]>; // newest first, at most 100
  export function vaultRevision(trx: Tx, userId: string, id: string, revision: number): Promise<{ nonce: Buffer; ciphertext: Buffer }>;
  ```
- Produces, the routes, all behind `requireSecure` and `requireFreshSession`:

  | Route | Body | Answer |
  |---|---|---|
  | `GET /api/vault` | | `{enabled, checkValue: string \| null, notes: number}` |
  | `POST /api/vault` | `{checkValue}` | 201. 409 `VAULT_EXISTS`. 403 `VAULT_OFF` |
  | `DELETE /api/vault` | `{confirm: "delete my vault"}` | 204. Works with the vault off. 400 `INVALID_INPUT` without the words |
  | `GET /api/vault/notes?since=&after=` | | `{notes: [{id, revision, nonce, ciphertext, updatedAt, deleted}], next, now}`. `next` is the `after` of the following page, or null |
  | `POST /api/vault/notes` | `{id, nonce, ciphertext}` | 201 `{revision: 1, updatedAt}`. 409 `VAULT_MISSING`, `VAULT_FULL`, `NOTE_EXISTS`. 403 `VAULT_OFF` |
  | `PUT /api/vault/notes/:id` | `{baseRevision, nonce, ciphertext}` | `{revision, updatedAt}`. 409 `STALE_REVISION` with `{current: {revision}}` and nothing else of the note. 409 `VAULT_FULL`. 403 `VAULT_OFF` |
  | `DELETE /api/vault/notes/:id` | | 204 |
  | `GET /api/vault/notes/:id/revisions` | | `{revisions: [{revision, createdAt, size}]}` |
  | `GET /api/vault/notes/:id/revisions/:n` | | `{nonce, ciphertext}` |

Decisions:
- Every function in `vault.ts` filters by `owner_id = userId`, `scope = 'personal'` and `tier = 'vault'` in its own query, so it holds with row-level security bypassed. A Standard id asked of a vault route is "Not found".
- A nonce is 12 bytes. A ciphertext is 17 bytes to `MAX_VAULT_CIPHERTEXT`. An id is a UUID. Anything else is 400 `INVALID_INPUT`.
- `appendVaultRevision` and `deleteVaultNote` both set `updated_at = now()`. Today's delete does not, and `since` would miss it.
- `insertVaultNote` and `appendVaultRevision` take `lockPersonalSpace` first, so the count and the 64 MiB total hold under two saves at once. Past either, `VaultFullError`.
- With `VAULT` off, the three writes answer 403 `VAULT_OFF` with the message "The vault is turned off on this server." Reads and both deletes still work.
- `POST /api/vault` writes the `vault.created` audit row in the same transaction, with no data. `DELETE /api/vault` writes `vault.deleted` with the count of notes.
- `DELETE /api/vault` asks for the words and nothing more. `requireFreshSession` is not a test of how lately the person signed in, so no such claim is made (call 17).
- `ErrorBody.current` in `errors.ts` widens to take `{ revision: number }`.
- `NO_STORE` in `apps/server/src/http/app.ts:38` gains `vault`, so no vault answer is cached. The request log already carries no body.
- `Audit.tsx` labels `vault.created` "Made a vault" and `vault.deleted` "Deleted their vault".
- Standalone passes nothing: the default is on.

Tests (`vault.test.ts` in core, then the route file):
- `a vault note cannot be inserted before the vault exists`: `VaultMissingError`, and by the database trigger when the function is bypassed.
- `a second createVault is refused, and the first check value stands`.
- `heads since a time hold only what changed after it, a deleted note and a revised one included`.
- `heads come in pages that stop at 8 MiB, and following next reaches every head once`.
- `a save on a stale base is refused with the current revision's number and no ciphertext`.
- `the 5,001st live note is refused, and deleting one makes room`: seeded directly, not through 5,000 calls.
- `a save that would pass 64 MiB of live ciphertext is refused, and deleting a note makes room`.
- `deleting the vault removes the notes and the row, writes one audit row, and a new vault can be made`.
- `deleting the vault without the words is refused`.
- `a purge deletes the vault_keys row`.
- `another person's vault id is not found on every route`: all five by-id routes.
- `the same person's Standard note id is not found on the vault routes`: all five, `revisions/:n` among them.
- `a removed member, and a person whose session was revoked, are refused on every vault route`: with `newMember`, then removed.
- `with the vault off, a person reads and deletes and cannot write`: `enabled` is false, the three writes are 403 `VAULT_OFF`.
- `a nonce of 11 bytes, a ciphertext of 16 bytes and one a byte over the limit are refused`.
- `making a vault writes one audit row and no key material`: the row's data is empty.
- `no vault route answers over plain HTTP on a public address`.
- `a vault answer is not cached`: `cache-control: no-store` on a read and on an error.
- `catalogSuite` and `rlsSuite` pass with `vault_keys` and `app.vault_delete` listed.
- In `check.mjs`: `VAULT is an accepted env name`.

- [ ] **Step 1:** Write the core tests. Run `pnpm --filter @aios/core test vault`. Expected: fail, `./vault` not found.
- [ ] **Step 2:** Finish the migration, `schema.ts`, `vault.ts`, the setting and the audit types. Core tests pass on both engines. Run the migration once against the test database with data already in it, as `server.md` asks.
- [ ] **Step 3:** Write the route tests. Run them. Expected: 404 on every route.
- [ ] **Step 4:** Implement the routes and the error rows. Tests pass. Add the setting to compose and the chart.
- [ ] **Step 5:** Remove `tier = 'vault'` from `vaultRevision` once and see `the same person's Standard note id is not found on the vault routes` fail at `revisions/:n`. Put it back. Whole core and server suites, typecheck, lint, the chart check. Commit: "Store vault notes as ciphertext the server cannot open".

---

### Task 3: The vault key on the device

**Files:**
- Create: `apps/desktop/src/vault/key.ts`, `key.test.ts`, `apps/desktop/src/vault/keyfile.ts`, `keyfile.test.ts`, `packages/core/src/device.ts`, `packages/core/src/device.test.ts`, `packages/core/src/keys/kdf-params.test.ts` (the passphrase tests, moved from `apps/web/src/crypto/kdf.test.ts`)
- Modify: `apps/desktop/src/secrets.ts` and its users (`Vault` becomes `Keychain`, `testVault` becomes `testKeychain`, and the write of `writeSecrets` becomes a helper), `packages/core/src/keys/kdf-params.ts`, `apps/web/src/crypto/kdf.ts` and `kdf.test.ts` (re-export what moved), `packages/core/package.json` (export `./device`), `apps/desktop/package.json` and `pnpm-lock.yaml` (`hash-wasm`, at the web app's version), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `KdfParams` from `@aios/core/kdf-params`; `argon2id` from `hash-wasm`, called as `apps/web/src/crypto/kdf.ts` calls it.
- Produces, in `kdf-params.ts`, the browser-safe entry `@aios/core/kdf-params`: `checkPassphrase(passphrase: string, email: string): string | null`, `KDF_FLOOR` and `KDF_DEFAULT`, moved from `apps/web/src/crypto/kdf.ts` with no change of behaviour. The web app re-exports all three from there and never imports `@aios/core/device`.
- Produces, in `packages/core/src/device.ts`, exported as `@aios/core/device`: `seal`, `open`, `sealNote`, `openNote`, `DecryptError`, and the types `NoteAad`, `PersonalPayload`, `Sealed`. Nothing it imports reaches `db/`, `kysely`, `pg` or pglite. The desktop's main process imports core through this entry, `@aios/core/kdf-params` and `@aios/core/desktop` only.
- Produces, in `secrets.ts`: `export function writeSealedFile(path: string, sealed: Buffer): void`, the temporary file, mode 0600 and rename that `writeSecrets` does inline today, which then calls it.
- Produces, in `key.ts`. No error's message holds anything the person typed:
  ```ts
  export class RecoveryKeyError extends Error {}      // not 52 characters of the alphabet, or spare bits set
  export class WrongRecoveryKeyError extends Error {} // well formed, and not this vault's
  export class WrongPassphraseError extends Error {}
  export const VAULT_KDF: Readonly<KdfParams>;        // KDF_DEFAULT
  export function newVaultKey(): Buffer;              // 32 random bytes
  export function recoveryKeyOf(key: Buffer): string;        // "XXXX-XXXX-…", 13 groups
  export function keyOfRecovery(text: string): Buffer;       // RecoveryKeyError
  export function checkValueOf(key: Buffer, userId: string): Buffer; // call 6; 32 bytes
  export type Wrapped = { v: 1; kdf: KdfParams; salt: string; nonce: string; wrapped: string };
  export function wrapKey(key: Buffer, passphrase: string, bind: string): Promise<Wrapped>;
  export function unwrapKey(w: Wrapped, passphrase: string, bind: string): Promise<Buffer>; // WrongPassphraseError; refuses kdf below KDF_FLOOR before deriving
  export const bindOf = (origin: string, userId: string) => `aios vault key v1\n${origin}\n${userId}`;
  ```
- Produces, in `keyfile.ts`:
  ```ts
  /** The file for one person at one origin: <userData>/vault/<first 32 hex of SHA-256(origin + "\n" + userId)>.bin */
  export function keyFilePath(userData: string, origin: string, userId: string): string;
  export function readKeyFile(path: string, keychain: Keychain): Wrapped | null;  // null when there is none
  /** Writes a new file. An existing one is first renamed to <path>.old-<ISO time>, never overwritten or deleted. */
  export function writeKeyFile(path: string, keychain: Keychain, w: Wrapped): void;
  /** Renames the file to <path>.old-<ISO time>. */
  export function retireKeyFile(path: string): void;
  ```

Decisions:
- `checkValueOf`: `hkdfSync("sha256", key, salt of zero length, "aios vault check v1", 32)`, then HMAC-SHA-256 of the user id under that.
- `wrapKey`: the passphrase normalized to NFC, as the web app does, a 16-byte random salt, `hash-wasm`'s `argon2id` with `VAULT_KDF` to 32 bytes, then core's `seal` with `bind` as associated data. So a file copied to another account's name, or another origin's, does not open.
- `checkPassphrase` applies to a vault passphrase as it does to a personal one, with the person's address from `GET /api/me`. A server that answers a wrong address can only weaken the "not your own name" rule: the length rule holds.
- `AIOS_TEST_VAULT` keeps its name.
- **Spike:** in a started, unpackaged app (`launch` in `apps/desktop/e2e/app.ts`), evaluate in the main process one `hash-wasm` `argon2id` derivation at `VAULT_KDF` and time it. Expected: 32 bytes in under 2 seconds on the owner's Mac. `crypto.argon2` is not to be used: it exists there and refuses to run. If `hash-wasm` fails in the main process, stop and report. Record the time.

Tests (`key.test.ts`, `keyfile.test.ts`, Node, no database):
- `a recovery key is 13 groups of 4 and reads back to the same 32 bytes`.
- `a recovery key reads back in lower case, with spaces, and with O, I and L typed for 0 and 1`.
- `a recovery key of 51 characters, one with a U in it, and one whose last character has a spare bit set are refused`: `RecoveryKeyError`, whose message holds none of the input.
- `the fixed vector`: the bytes `00 01 … 1f` give one recovery key and one check value for user `u1`, both written in the test.
- `the check value differs for another user and for another key`.
- `a wrapped key opens with its passphrase and bind`.
- `a passphrase typed in a different Unicode form opens the same wrap`.
- `a wrong passphrase is refused`: `WrongPassphraseError`.
- `a wrap does not open under another origin or another user`.
- `a wrap whose stored settings are below the floor is refused before any derivation`.
- `the key file is 0600`.
- `a second write keeps the first file beside it under an .old- name`.
- `two origins, or two users, have two files`.
- `a missing file reads as null, and a file the keychain cannot open throws`.
- The moved `checkPassphrase` tests pass in core, and the web suite still passes.
- In `device.test.ts`: `the device entry reaches no database code`: walking the relative imports of `src/device.ts` finds no module under `db/` and no import of `kysely`, `pg` or `@electric-sql/pglite`.

- [ ] **Step 1:** Rename `Vault` to `Keychain` and lift `writeSealedFile`. `pnpm --filter @aios/desktop test` and typecheck pass with no other change.
- [ ] **Step 2:** Move `checkPassphrase` and the two constants to `kdf-params.ts` with their tests, and add the `./device` entry with its test. Build the web app and open one page in its e2e to see it still loads. Core and web suites pass.
- [ ] **Step 3:** Add `hash-wasm`. Run the spike and record it. Write the tests. Run `pnpm --filter @aios/desktop test vault`. Expected: fail, `./key` not found.
- [ ] **Step 4:** Implement `key.ts` and `keyfile.ts`. Tests pass.
- [ ] **Step 5:** Remove `bind` from the associated data once and see `does not open under another origin` fail. Put it back. Whole desktop suite, typecheck, lint. Commit: "Keep the vault key on the device under a passphrase".

---

### Task 4: The unlocked vault in the main process

**Files:**
- Create: `packages/core/src/notes/match.ts`, `match.test.ts`, `packages/core/src/notes/path.ts`, `packages/core/src/transfer/file.ts`, `apps/desktop/src/vault/remote.ts`, `remote.test.ts`, `apps/desktop/src/vault/store.ts`, `store.test.ts`, `apps/desktop/src/vault/session.ts`, `session.test.ts`
- Modify: `packages/core/src/notes/search.ts` (uses `match.ts`), `packages/core/src/notes/repo.ts` (imports from `path.ts` and still exports what it did), `packages/core/src/transfer/export.ts` and `import.ts` (use `file.ts`), `packages/core/src/device.ts`, `apps/desktop/src/transport/handler.ts` and its caller in `main.ts`, `apps/desktop/package.json` and `pnpm-lock.yaml` (`fflate`, at core's version), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: Task 2's routes and limits; Task 3's `key.ts`, `keyfile.ts` and `@aios/core/device`, to which this task adds `matcherOf`, `snippetOf`, `plain`, `normalizePath`, `InvalidPathError`, `fileOf` and the four limits of Task 2's `vault-limits.ts`; `zipSync` and `strToU8` from `fflate`.
- Produces, in `match.ts`: `queryOf`, `START`, `STOP`, `plain`, `snippetOf` and `export function matcherOf(query: string): RegExp | undefined` (the escaped, case-insensitive expression `searchPersonal` builds today from `queryOf`), all lifted from `search.ts`, which imports them. No behaviour changes.
- Produces, in `path.ts`: `normalizePath`, `InvalidPathError` and the path length limit, moved from `repo.ts` with nothing imported from it. In `file.ts`: `fileOf` and `titleOf`, moved the same way.
- Produces, in `handler.ts`: `registerHandler` returns `requestUpstream: (method: string, path: string, body?: unknown, maxBytes?: number) => Promise<{ status: number; json: unknown }>`, a closure over what it was given. It builds the request with `toUpstream`, so it carries what a page's request carries in each mode, reads at most `maxBytes` of the answer (default 1 MiB) and rejects past that, and rejects when there is no upstream. `main.ts` keeps what it returns.
- Produces, in `remote.ts`:
  ```ts
  export class RemoteError extends Error { constructor(readonly code: "SIGNED_OUT" | "NOT_A_MEMBER" | "UNREACHABLE" | "BAD_ANSWER" | "VAULT_OFF" | "VAULT_FULL" | "VAULT_EXISTS" | "VAULT_MISSING" | "NOTE_EXISTS" | "NOT_FOUND") }
  export class RemoteStaleError extends Error { constructor(readonly current: number) }
  export type Head = { id: string; revision: number; nonce: Buffer; ciphertext: Buffer; updatedAt: string; deleted: boolean };
  export type Remote = {
    whoAmI(): Promise<{ userId: string; email: string } | null>;   // null on 401
    state(): Promise<{ enabled: boolean; checkValue: Buffer | null; notes: number }>;
    create(checkValue: Buffer): Promise<void>;
    deleteVault(): Promise<void>;
    heads(since?: string): Promise<{ heads: Head[]; now: string }>; // every page, bounded
    insert(note: { id: string; nonce: Buffer; ciphertext: Buffer }): Promise<{ updatedAt: string }>;
    append(id: string, rev: { baseRevision: number; nonce: Buffer; ciphertext: Buffer }): Promise<{ revision: number; updatedAt: string }>; // RemoteStaleError
    remove(id: string): Promise<void>;
    revisions(id: string): Promise<number[]>;                       // newest first
    revision(id: string, n: number): Promise<{ nonce: Buffer; ciphertext: Buffer }>;
  };
  export function remoteOf(request: RequestUpstream): Remote;
  ```
- Produces, in `store.ts`:
  ```ts
  export type VaultNote = { id: string; revision: number; head: number; updatedAt: string; behind: boolean } & PersonalPayload; // revision: the one shown. head: the server's. behind: head opens under no key
  export class PathTakenInVaultError extends Error {}
  export class StaleInVaultError extends Error { constructor(readonly current: VaultNote) }
  export class VaultTooLargeError extends Error {}
  export function openStore(remote: Remote, key: Buffer, userId: string): Promise<Store>;
  export type Store = {
    list(): { id: string; path: string; title: string; updatedAt: string; behind: boolean }[];   // by path, then id
    read(id: string): VaultNote | undefined;
    search(query: string): { id: string; path: string; title: string; snippet: string }[]; // at most 20
    save(note: { id?: string; baseRevision?: number } & PersonalPayload): Promise<VaultNote>;
    remove(id: string): Promise<void>;
    refresh(): Promise<void>;
    unopened(): number;                              // live notes with no revision that opens
    exportZip(): Uint8Array;
    close(): void;                                   // drops every note; the key is the session's to zero
  };
  ```
- Produces, in `session.ts`:
  ```ts
  export type VaultState =
    | { kind: "signed-out" }
    | { kind: "none"; enabled: boolean }     // no vault on the server, no key file here
    | { kind: "needs-recovery" }             // a vault on the server, no key file here
    | { kind: "orphan-key" }                 // a key file here, and the server says there is no vault
    | { kind: "locked" }
    | { kind: "unlocked"; notes: number; unopened: number; writable: boolean };
  export class KeyNotThisVaultError extends Error {}  // the key opens, and the server's check value does not match it
  export function createVaultSession(deps: { remote: Remote; keychain: Keychain; userData: string; origin: () => string | undefined; newKey?: () => Buffer }): VaultSession;
  export type VaultSession = {
    state(): Promise<VaultState>;
    begin(passphrase: string): Promise<{ recoveryKey: string }>;   // makes a key in memory only
    confirm(recoveryKey: string): Promise<void>;                   // posts the check value, then writes the key file
    unlock(passphrase: string): Promise<void>;                     // WrongPassphraseError, KeyNotThisVaultError
    recover(recoveryKey: string, passphrase: string): Promise<void>; // WrongRecoveryKeyError
    recoveryKey(passphrase: string): Promise<string>;              // unlocked only; the passphrase is checked against the key file
    changePassphrase(current: string, next: string): Promise<void>;
    exportZip(passphrase: string): Promise<Uint8Array>;            // the passphrase checked the same way
    retireKey(): void;                                             // orphan-key: moves the key file aside
    deleteVault(): Promise<void>;                                  // the server's delete, then the key file moved aside
    store(): Store;                                                // throws when not unlocked
    lock(): void;                                                  // zero-fills the key, drops a pending begin, closes the store
    locked(listener: (reason: "asked" | "session-changed") => void): void;
  };
  ```

Decisions:
- **`remote.ts` bounds everything** (call 15). An answer of heads is read with `maxBytes` of `VAULT_PAGE_BYTES` × 4/3 + 1 MiB. `heads` stops with `BAD_ANSWER` at a `next` it has seen, past 200 pages, or past `MAX_VAULT_NOTES` live heads and as many deleted ones. Each head is checked before it is used: a UUID id, a positive integer revision, a 12-byte nonce, a ciphertext of 17 bytes to `MAX_VAULT_CIPHERTEXT`. One that fails is dropped and counted, never passed to `openNote`, which throws `RangeError` on a bad id. A 401 is `SIGNED_OUT`, a 403 `NOT_A_MEMBER` or `VAULT_OFF` by its code, a failed request `UNREACHABLE`.
- **The session is bound to one account.** `unlock` and `recover` remember the origin and the user id. Every call that reaches the server first compares `deps.origin()` with it, and `SIGNED_OUT`, `NOT_A_MEMBER` or a different origin locks with reason `session-changed`. So a save never goes out under another person's session.
- **`state()` reads the key file as well as the server.** No vault on the server and a key file here is `orphan-key`, never `none`. A vault on the server and no key file is `needs-recovery`. With the vault off: `none` carries `enabled: false`, and every other state is as with it on, `unlocked` with `writable: false`.
- `begin` holds the new key and passphrase in memory and writes nothing. `confirm` compares the typed recovery key with the held key in constant time, posts the check value, and only after a 201 writes the key file. A 409 `VAULT_EXISTS` drops the held key and leaves state `needs-recovery`. `lock` drops a held key too.
- `unlock` and `recover` both end by comparing `checkValueOf(key, userId)` with the server's in constant time. A mismatch at `unlock` is `KeyNotThisVaultError`, and the key file is left exactly as it is. `recover` writes the key file through `writeKeyFile`, which moves an older one aside.
- `save` with no `id` makes a UUID, normalizes the path, refuses a path this store already holds, seals at revision 1 and posts. With an `id` it seals at the note's `head + 1`, so a note that is `behind` can still be saved over. It refuses with `VaultTooLargeError` before sending when the body is over 1 MiB, the sealed length is over `MAX_VAULT_CIPHERTEXT`, or the save would take the opened text past 50 MiB and does not make the total smaller. On `RemoteStaleError` it refreshes and throws `StaleInVaultError` with the newer note, when that note opens.
- **A head that does not open is not trusted.** The store asks for that note's revisions and takes the newest that opens, among the newest 20 only, marked `behind`. A note with none is counted in `unopened`. Across one open the store fetches at most 200 older revisions in all.
- `openStore` never refuses a vault for its size: what it downloads is bounded by `remote.ts`. Only `save` enforces 50 MiB.
- `refresh` asks for heads since a minute before the last `now`: a row's time is its transaction's start, so a save that began before a read and committed after it would otherwise be missed. Applying a head twice changes nothing.
- `search` passes each body through `plain` before `snippetOf`, as `searchPersonal` does.
- `exportZip` names files with `fileOf`, as a personal export does. A second note at a path already written gets ` (2)` before its extension.
- **Spike:** with 5,000 notes of 10,000 characters seeded through `insertVaultNote`, measure `openStore`'s time against a local server and the main process's heap before and after, with a heap snapshot. Record both. Over 1 GiB of heap, or over 30 seconds, is a stop.

Tests (`match.test.ts` in core; `remote.test.ts` with a fake `RequestUpstream`; `store.test.ts` and `session.test.ts` with an in-memory `Remote` that keeps what a server would. None uses a network):
- The existing `search.test.ts`, `export.test.ts` and the import tests pass unchanged after the lifts.
- `a next cursor seen before stops the listing`: `BAD_ANSWER`, within a second.
- `an answer larger than the page limit is refused before it is parsed`.
- `a head with a malformed id, a revision of 0, a short nonce or an oversized ciphertext is dropped and counted`.
- `a new vault writes no file and sends nothing until the recovery key is typed back`.
- `a mistyped recovery key at confirm makes no vault`.
- `confirm sends the check value and nothing else of the key`: the fake remote's recorded bodies hold neither the key nor the recovery key nor the passphrase, as raw bytes, hex, base64 or base64url.
- `a second device with no key file is asked for the recovery key, and the right one opens the notes of the first`.
- `a well-formed recovery key of another vault is refused`: `WrongRecoveryKeyError`, and no file is written.
- `a wrong passphrase is refused and the store stays closed`.
- `a key file whose key the server's check value does not match is refused and left in place`: `KeyNotThisVaultError`, and the file's bytes are unchanged.
- `a server that says there is no vault to a device with a key file gives orphan-key, never none`.
- `recover on a device that holds an older key file keeps that file beside the new one`.
- `the recovery key is shown again for the right passphrase and refused for a wrong one`.
- `a changed passphrase opens the vault and the old one does not`.
- `a saved note comes back from a fresh store`: path, title, tags and body.
- `a second note at a path already used is refused before anything is sent`: `PathTakenInVaultError`.
- `a save on a stale revision keeps the newer note and reports it`: `StaleInVaultError.current` is the other device's text.
- `a note another device deleted leaves the list at refresh`.
- `a refresh picks up a save whose time is before the last read's`.
- `a note whose newest revision opens under no key shows its last good revision, marked behind, and saving it succeeds`: the save's base is the server's head.
- `a note with no revision that opens is counted and not listed`.
- `a save that would pass 50 MiB is refused before anything is sent, and one that makes the vault smaller is not`.
- `a vault already past 50 MiB opens, lists and exports`.
- `search finds a word in a body, a title and a path, in any letter case, and stops at 20`.
- `a snippet from a body that holds the highlight markers shows them as text, not as a highlight`.
- `two notes at one path are both listed, and the export holds both`.
- `the session locks, with the reason session-changed, when the server answers 401, when it answers that the person is no longer a member, and when the origin changes`: and no request is sent after the origin changes.
- `lock zero-fills the key, drops a pending begin and empties the store`: the test passes `newKey` and keeps the buffer.
- `with the vault off a person unlocks, reads and cannot save`.
- `deleting the vault moves the key file aside, and the state is none`.
- `the export is refused for a wrong passphrase and holds one Markdown file per live note for the right one`.

- [ ] **Step 1:** Lift `match.ts`, `path.ts` and `file.ts`. Core suite and the device entry's test pass.
- [ ] **Step 2:** Write the remote, store and session tests. Run `pnpm --filter @aios/desktop test vault`. Expected: fail, modules not found.
- [ ] **Step 3:** Implement `remote.ts`, `store.ts`, `session.ts` and `requestUpstream`. Tests pass.
- [ ] **Step 4:** Run the spike and record it.
- [ ] **Step 5:** Take the check-value comparison out of `unlock` once and see its test fail. Make `state()` ignore the key file once and see `orphan-key, never none` fail. Put both back. Whole desktop suite, typecheck, lint. Commit: "Open, search and save vault notes in the main process".

---

### Task 5: The vault window

**Files:**
- Create: `apps/web/vault.html`, `apps/web/vite.vault.config.ts`, `apps/web/src/vault/main.tsx`, `apps/web/src/vault/pages.tsx`, `apps/web/src/vault/bridge.ts`, `apps/web/src/vault/no-network.test.ts`, `apps/desktop/src/preload-vault.cts`, `apps/desktop/e2e/connect-helpers.ts`, `apps/desktop/e2e/vault.spec.ts`
- Modify: `apps/web/package.json` (the build runs both configs), `apps/web/tsconfig.json` (includes the new config), `.gitignore` (`dist-vault/`), `turbo.json` (a `@aios/web#build` entry whose outputs add `dist-vault/**`), `apps/desktop/scripts/stage.mjs`, `apps/desktop/electron-builder.yml`, `apps/desktop/package.json` (`@axe-core/playwright`, at the web app's version), `apps/desktop/src/ipc.ts`, `ipc.test.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/harden.ts`, `harden.test.ts`, `apps/desktop/e2e/app.ts`, `e2e/server.ts`, `e2e/connect.spec.ts` (uses the lifted helpers), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: Task 4's `createVaultSession`, its errors and `RemoteError`'s codes; the shell window's pattern in `main.ts` (`shellWindow`, the shell session's handler, `hardenSession`, `hardenWindow`); `Markdown` from `apps/web/src/markdown/Markdown.tsx`; `checkPassphrase` from `@aios/core/kdf-params`.
- Produces, in `ipc.ts`: a third channel kind, `"vault"`. `mayCall` admits a vault channel only from a frame whose URL starts `app://vault/`, in either mode. `serve` also requires, for a vault channel, that `e.sender` is the vault window's own `webContents` and `e.senderFrame` its main frame. The channels, each `vault:<name>`: `state`, `begin`, `confirm`, `unlock`, `recover`, `recovery-key`, `change-passphrase`, `lock`, `list`, `read`, `search`, `save`, `remove`, `refresh`, `export`, `retire-key`, `delete-vault`, `dirty`.
- Produces, in `preload-vault.cts`: `window.aiosVault`, one method per channel, each returning the main process's answer or throwing `{ code, message }` with one of the codes in the table below. `ipc.test.ts`'s preload test covers it.
- Produces, in `main.ts`: `openVault()`, the `vault` session, and its lock wiring. In `harden.ts`: `menuTemplate` gains "Vault…" under "Settings…".
- Produces, in `e2e/server.ts`: `startServer(dir, { publicPort?, env? })`, `env` merged over the fixed environment. In `e2e/connect-helpers.ts`: `start`, `browserPage`, `signedInContext` and `signInThroughBrowser`, moved out of `connect.spec.ts` unchanged. In `e2e/app.ts`: `windowAt` takes `"app://vault"`, and `openVault(app)` clicks the menu item as `openSettings` does.

Decisions:
- **The session.** Partition `vault`, with no `persist:` prefix, so nothing of the window rests on disk. `hardenSession` on it. `webRequest.onBeforeRequest` cancels every URL that does not start `app://vault/`. Its handler answers only the host `vault`, maps `/` to `vault.html`, serves only files under the vault folder with no path leaving it, and sets the policy as a response header: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`. A header carries `frame-ancestors`, which a `meta` tag cannot.
- **The folder.** Packaged, `<app>/vault`. Unpackaged, `../web/dist-vault`, as `main.ts:486-488` reads the web UI from `../web/dist`. `vite.vault.config.ts` builds `vault.html` into `apps/web/dist-vault` with `assetsInlineLimit: 0` and a relative base, and `stage.mjs` copies that folder whole to `stage/vault`.
- **The window.** Sandboxed, context-isolated, `spellcheck: false`, `hardenWindow`, `setContentProtection(true)`. Its title is "Vault", set by the main process, and a title the page sets is ignored, unlike the notes window's (`watchTitle`, `main.ts:325-330`). One vault window at a time: "Vault…" focuses the one that is open.
- **Lock** (call 20). The session's `locked` listener destroys the window. `lock` is called when the window closes, on the page's "Lock", at quit, and at each of these, named so none is missed: `signedOut()` (`main.ts:647`), `useServer` (`:599`), a completed sign-in in the connect client's callback, the handlers of `shell:forget-server` and `shell:switch-mode` (`:1038`, `:1051`), `restore` (`:881`) and the supervisor's exit (`:259`). The page reports whether a form holds unsaved text through `vault:dirty`, with the note's path. Closing the window while dirty asks "Close without saving? Your changes to PATH will be lost." with "Close" and "Keep editing". A lock with reason `session-changed` while dirty shows, from the main process, "The vault locked because your session ended. Your unsaved changes to PATH were not saved."
- **The debugging switch** (call 25). At the top of `main()`, a packaged app quits if `app.commandLine.hasSwitch("remote-debugging-port")` or `"remote-debugging-pipe"`.
- `vault:export` checks the passphrase, opens a save dialog in the main process and writes the zip there, mode 0600. The page never holds the file.
- **The pages** keep their place in React state. The vault code imports no router and nothing under `apps/web/src/api`. `no-network.test.ts` walks the relative imports of `src/vault/main.tsx` inside `apps/web/src` and fails if any module is `api/client.ts`, imports `react-router`, or contains `fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon` or `RTCPeerConnection`. `server.md` gets its row in Task 7.
- **The form** is the vault's own: path, title, tags (comma-separated), body, a rendered preview through `Markdown`, "Save" and "Cancel". Each error is in an element with `role="alert"` that the field names with `aria-describedby`, and focus moves to it.
- **Fields.** A passphrase field is `type="password"`. The recovery key field has `autocomplete="off"`, `spellcheck="false"` and `aria-describedby` to the "only here" sentence. It accepts paste: typing it back shows the key was captured somewhere, not that it is on paper.
- **Spike first,** in `vault.spec.ts`, against a started app in connect mode with a server that serves a page of the test's own. From that page: `window.open("app://vault/")`, `location.href = "app://vault/"`, an `iframe` of it, `fetch` of it and `window.aiosVault` each fail or are absent, and `localStorage` written in the vault window is not readable from `app://aios`. From the vault window: `fetch("https://example.com")`, a `WebSocket`, `navigator.sendBeacon` and `new RTCPeerConnection` with a STUN server send nothing a local listener sees. Expected: all refused. A way through is a stop: report before building the pages. A second spike: two `launch` calls on two data folders run side by side. If they cannot, the tests that need two devices launch one after the other. The spec stays as a test.
- **The pages.** Each has one `h1` that takes focus. Where a row has two texts, the second is standalone's, where there is no server operator and no organization.

  | State | Heading and text |
  |---|---|
  | `none`, enabled | "Make your vault". Connect: "Vault notes are encrypted on this computer. The server stores them and cannot read them. Nobody can recover them for you: not your organization, not its custodians." Standalone: "Vault notes are encrypted with a key that never leaves this app. The connector and anything else that reads your notes cannot open them. Nobody can recover them for you." Fields "Vault passphrase" and "Type it again", button "Continue". |
  | `none`, not enabled | "The vault is turned off". "Your organization turned the vault off on this server. You cannot make a vault here." |
  | after `begin` | "Save your vault recovery key". The key in a `code` block. "This is the only way back if you forget the vault passphrase or lose this computer. Write it down or save it somewhere only you can reach. Anyone who has it can read your vault notes. Copying it puts it on the clipboard, where other programs can read it." Field "Type your vault recovery key", button "Make the vault". |
  | `needs-recovery` | "Your vault needs its recovery key". "A vault already exists for your account, and this computer does not hold its key. Type the vault recovery key you saved when you made it, then choose a vault passphrase for this computer." Link "I do not have the recovery key". |
  | `orphan-key` | "This computer holds a vault key the server does not know". "The server says your account has no vault. If you deleted your vault on another computer, remove the old key here and you can make a new one. If you did not, stop and tell an owner." Button "Remove the old key", which moves the file aside. |
  | `locked` | "Unlock your vault". Field "Vault passphrase", button "Unlock", link "I forgot the passphrase", which leads to the recovery form. |
  | every form that takes the passphrase or the recovery key | Under the field: "Type these only in this window, opened from the menu. No other page will ask for them." |
  | "I do not have the recovery key" | "Delete this vault". "Without the vault recovery key, or a computer where your vault is open, the notes in this vault cannot be read by anyone. Deleting it removes them from the server and lets you make a new vault. This cannot be undone." Field "Type delete my vault", button "Delete the vault". |
  | `unlocked` | The list by path with a search field, "New note", a note's rendered view with "Edit" and "Delete", and a menu: "Show the vault recovery key", "Export", "Change passphrase", "Lock". |
  | `unlocked`, not writable | Above the list: "The vault is turned off on this server. You can still read, export and delete the vault notes you have. You cannot add or change one." No "New note" or "Edit". |
  | "Show the vault recovery key" | Asks for the vault passphrase, then shows the key with the "Save your vault recovery key" text. |
  | a stale save | An alert: "This note was changed on another computer. Your text is kept below. The newer version is beside it." Buttons "Keep mine" and "Take the newer one". "Keep mine" saves over the newer revision. |
  | a note that is `behind` | Above it: "A newer version of this note cannot be opened with your key. Something that did not hold your key changed it. This is the last version that opens. Saving it replaces the newer one." |
  | `unopened` above zero | "N notes could not be opened with this key." |
  | two notes at one path | Both listed. Beside each: "Another note has this path." |

- **The errors.** Each shows in the form it came from, and the text stays in the form.

  | Code | Text |
  |---|---|
  | `WRONG_PASSPHRASE` | "That passphrase does not open your vault." |
  | `PASSPHRASE_RULE` | The sentence `checkPassphrase` returns. |
  | `RECOVERY_KEY_MALFORMED` | "That is not a vault recovery key. It has 52 letters and digits, in 13 groups of 4. Check it and type it again." |
  | `WRONG_RECOVERY_KEY` | "That vault recovery key is not this vault's. Check each group, or use the key you saved when you made this vault." |
  | `KEY_NOT_THIS_VAULT` | "The key on this computer does not match your vault. Your vault may have been deleted and made again on another computer. Type the vault recovery key to go on." It leads to the recovery form. |
  | `PATH_TAKEN` | "Another vault note already has this path. Choose another path." |
  | `STALE` | The stale alert above. |
  | `TOO_LARGE` | "This note is too large to save, or your vault has reached 50 MiB of text. Shorten it, or delete notes you no longer need." |
  | `VAULT_FULL` | "Your vault is full: 5,000 notes or 64 MiB. Delete notes you no longer need." |
  | `VAULT_OFF` | "The vault is turned off on this server, so this was not saved." |
  | `UNREACHABLE` | "The server could not be reached, so this was not saved. Your text is still here. Try again when you are connected." At unlock: "The server could not be reached. The vault needs it to open. Try again when you are connected." |
  | `BAD_ANSWER` | "The server sent an answer this app does not accept, so the vault did not open. Tell an owner." |
  | `SIGNED_OUT`, `NOT_A_MEMBER` | The window is gone by then. The main process says what was lost, as above. |

Tests (`ipc.test.ts` and `harden.test.ts`, then `vault.spec.ts` in standalone unless it says connect):
- `a vault channel is refused from app://aios and from app://shell, in both modes`, and `a shell or product channel is refused from app://vault`.
- `a vault channel is refused from a frame inside the vault window and from another window at an app://vault address`.
- `the menu has Vault under Settings`.
- The spike's refusals (connect), and its two-launch result.
- `a packaged build started with a remote-debugging switch quits`: against `package:dir`'s output, skipped where that build is absent, and run once by hand and recorded.
- `a person makes a vault, saves the vault recovery key, writes a note and finds it by search`.
- `closing the window locks the vault, and reopening asks for the passphrase`.
- `Lock destroys the window`.
- `a wrong passphrase is refused and says so`.
- `after quitting and launching again the note is still there`.
- `a second data folder signed in as the same person asks for the vault recovery key and then shows the note` (connect).
- `forgetting the passphrase, the vault recovery key and a new passphrase open the vault`.
- `the vault recovery key is shown again after the passphrase, and is the one the person saved`.
- `two devices edit one note, and the second save shows both versions` (connect).
- `signing out in the notes window closes the vault window, and says which note's changes were lost` (connect).
- `closing the window with unsaved text asks first, and Keep editing keeps the text`.
- `a save with the server stopped says it could not be reached and keeps the text` (connect, the test server stopped and started).
- `with VAULT=false the window opens the vault, shows the note and has no Edit` (connect, `startServer` with `env`).
- `a person without the vault recovery key deletes the vault by typing the words, and can make a new one`.
- `the window's title stays Vault when the page sets another`.
- `the vault window has no accessibility violations`: axe on each state, and an error moves focus to its alert.
- `the export asks for the passphrase and writes a zip with the note's Markdown`.
- The existing connect specs pass with the helpers lifted out.

- [ ] **Step 1:** Add the channel kind, its `mayCall` rule and the `serve` check with the `ipc.test.ts` cases, and the menu item with its `harden.test.ts` case. Run them: fail, then pass.
- [ ] **Step 2:** Lift the connect helpers and add `env` to `startServer`. The connect specs pass.
- [ ] **Step 3:** Add the second build, the staging, the session, the handler, the preload and an empty page. Write and run both spikes. Record them.
- [ ] **Step 4:** Write the remaining specs. Run `pnpm --filter @aios/desktop e2e -- e2e/vault.spec.ts`. Expected: fail at the first heading.
- [ ] **Step 5:** Build the pages, the channel handlers and the lock wiring. Specs pass.
- [ ] **Step 6:** Admit `app://aios/` in `mayCall` for vault channels once and see the refusal test fail. Add `import "../api/client"` to a vault page once and see `no-network.test.ts` fail. Take the `lock` out of `signedOut()` once and see the sign-out test fail. Put each back. Desktop and web suites, typecheck, lint. Commit: "Show the vault in a window that ships with the app".

---

### Task 6: The web UI says vault notes exist

**Files:**
- Modify: `apps/web/src/pages/NoteList.tsx`, `apps/web/src/copy.ts`, `apps/web/e2e/personal.spec.ts`

**Interfaces:**
- Consumes: `GET /api/vault`, `POST /api/vault` and `POST /api/vault/notes` (Task 2); `api` from `apps/web/src/api/client.ts`; `location.protocol === "app:"` as the test for the desktop window, as `passkey.ts` uses it.
- Produces: nothing later tasks use.

Decisions:
- The personal list, and only it, asks `GET /api/vault` once it is unlocked. With `notes > 0` it shows one line under the list, in `copy.ts`:
  - In a browser: "You have N vault notes. They open only in the desktop app."
  - In the desktop app: "You have N vault notes. Open them from the menu: Vault."
  - With `enabled: false`: the same line, then "The vault is turned off on this server."
- One note reads "1 vault note" and "It opens".
- A failed read of `/api/vault` shows nothing: the list is not held up by it.
- The page never asks for a vault note's ciphertext.
- `PRIVACY_SENTENCE` is left as it is. It is about the personal space the page opens, and stays true of it.
- The spec seeds through the API, since a running server holds its database: a person no other test uses posts a check value of 32 random bytes, then two notes of random bytes. The server cannot tell them from real ones.

Tests (`personal.spec.ts`):
- `a person with two vault notes is told so under their personal list, and neither is listed`.
- `a person with none sees no such line`.
- `no request the page makes names /api/vault/notes`: recorded with `page.on("request")`.

- [ ] **Step 1:** Write the tests. Run them. Expected: fail, the line is not found.
- [ ] **Step 2:** Implement. Tests pass. Whole web suite, typecheck, lint. Commit: "Say in the web UI that vault notes exist".

---

### Task 7: The proof, the guide and the record

**Files:**
- Create: `deploy/VAULT.md`, `apps/desktop/e2e/proxy.ts`
- Modify: `apps/desktop/e2e/vault.spec.ts`, `apps/desktop/src/standalone/backup.test.ts` and `restore.test.ts`, `deploy/README.md`, `deploy/DESKTOP.md`, `deploy/KUBERNETES.md`, `deploy/RECOVERY.md`, `.claude/rules/server.md`, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, `docs/superpowers/plans/phase-4-hardening.skeleton.md`, `decisions/log.md`, this plan ("Revision after building", "For the owner, after building")

**Interfaces:**
- Consumes: `startServer` of `apps/desktop/e2e/server.ts`; the connect helpers of Task 5; everything built before.
- Produces, in `proxy.ts`: `recordingProxy(): Promise<{ port: number; origin: string; target(port: number): void; requests: { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer }[]; close(): Promise<void> }>`, a local HTTP server that forwards every request to the port last given to `target` and keeps it. It starts first, the test server starts with `publicPort` set to its port, then `target` is called, as the front in `connect.spec.ts:528-560` does. Its origin is `http://localhost:<port>`.

Decisions:
- **The done-when test,** `the server never receives a vault key`: the app runs in connect mode against a server behind the recording proxy. It makes a vault, saves a note whose body holds a canary string, reads it, searches for it, shows the vault recovery key again, exports, changes the passphrase, locks, unlocks, quits, launches a second data folder and recovers with the vault recovery key. Then every recorded request (URL, each header, body) is searched for the vault key, the vault recovery key with and without hyphens, both passphrases and the canary, each as raw bytes, hex, base64 and base64url. Expected: none. The same search runs over the server's log, a dump of its database and the app's own log file.
- The app's other ways out get a recorder of the existing kind each, since they need only be searched: the address check, the sign-in exchange, the updater's requests, and `shell.openExternal`, whose one gate (`apps/desktop/src/harden.ts:18-38`) the test replaces with a list of the addresses asked for.
- **Seeded leak, once:** make `confirm` send the key in a header in base64url, see the test fail, take it out. Record it in the research file.
- The test shows the key does not leave. For plaintext it only samples: one canary. The guide says the real argument is structural, call 1.
- **Standalone backup and restore:** `a backup taken with a vault holds the ciphertext and no vault key`, searched as above. `a restore into a new data folder asks for the vault recovery key`. `a restore on the same computer of a backup that holds the same vault opens with the passphrase as before`. `a restore on the same computer of a backup made before the vault was deleted and made again refuses the key on this computer and asks for the vault recovery key`.
- `deploy/VAULT.md` covers:
  - What the vault protects and from whom, in connect mode and in standalone.
  - What it does not: a stolen unlocked computer; another program running as the person while the vault is open, on Windows above all; the vault recovery key on paper or on the clipboard; a passphrase or key typed into any page but the vault window; swap and sleep files on a disk that is not encrypted; a server or a session-holder that deletes notes or the vault, withholds a note, rolls one back or shows two devices different versions; a hostile app update.
  - That "a recovery key before the first note" and path uniqueness are the app's rules, not the server's.
  - The vault recovery key, that nobody else can recover a vault, that recovery through custodians does not cover it, and how the key differs from recovery codes and from standalone's backup key.
  - The `VAULT` setting, what turning it off does and does not delete, and that an organization with retention or legal-hold duties cannot read or produce vault notes.
  - That changing the server's address, or switching between connect and standalone, needs the vault recovery key again, since the key file belongs to one origin and one person.
  - Limits: 5,000 notes, 50 MiB of text, 1 MiB a note. That an export is not in the audit log.
  - What was never run: Windows, a person on a second real computer, a pod.
- **The record.**
  - `server.md`: two rows. A reader of personal notes filters by tier (`packages/core/src/notes/vault-refusal.test.ts`). The vault window's code imports nothing that reaches the network (`apps/web/src/vault/no-network.test.ts`).
  - The spec: the Vault bullet of "Personal-space encryption", which must now say the guarantee holds in the app's vault window and not in its notes window; the tier table; "Search"; "Web UI"; "Desktop app" for the new window and channel kind; the "Phases" paragraph, which still says two plans are not written; and "Open and unverified".
  - The skeleton: the Vault block's "As built" and its "Done when" line with the CI run id, and the two stale lines under "Already decided" and "To research before planning".
  - `deploy/DESKTOP.md`: "Where things are kept" for the `vault/` folder, section 5 for what a backup holds and what a restore leaves, section 9 since a personal export carries no vault note.
  - `deploy/RECOVERY.md`: one line that recovery through custodians does not cover vault notes, and that a leaver's vault ciphertext is kept and purged like their other notes.
  - `deploy/README.md` and `deploy/KUBERNETES.md`: the `VAULT` row, and what off means.
  - `decisions/log.md`: one entry for the calls the owner approved.

- [ ] **Step 1:** Write the proxy. Write the done-when test and the four backup and restore tests. Run them. Expected: pass, if the earlier tasks hold. A failure here is a finding: stop and report.
- [ ] **Step 2:** Seed the leak, see the failure, remove it, record it.
- [ ] **Step 3:** Write the guide and the record. Run every suite, typecheck, lint and the chart check. Push, open the pull request, and fill the CI run ids in once the checks pass. Commit: "Prove the vault key stays on the device, and write its guide".

---

### Task 8: The recovery pages' copy

The owner asked on 2026-12-03 for the copy he had not approved to be researched and put in this plan. A delegate read each string where it is shown, checked every clause against the code, and compared the wording with Bitwarden's account recovery and emergency access, 1Password's recovery and Emergency Kit, Proton's recovery phrase, Apple's recovery contact, GOV.UK's error-message guidance and WCAG 3.3.3. The second review read each entry in the code again and changed five of them. Nothing was run in a browser. **Build only the rows the owner marks yes** (item 8 of "For the owner").

There are twelve open entries, not eleven: the first sentence of item 1 and items 2 to 12 of `docs/superpowers/plans/2026-12-03-phase-4-recovery.md`, "Copy he did not approve". Three stay as they are. Nine change, six of them because the sentence is untrue in some state.

**Files:**
- Modify: `apps/web/src/pages/AskCustodians.tsx`, `EscrowPrompt.tsx`, `PersonalSettings.tsx`, `apps/web/src/personal.ts`, `apps/web/src/escrow.ts`, `apps/server/src/escrow/state.ts`, `startup.ts`, `apps/server/src/http/routes/escrow.test.ts`, `apps/web/e2e/escrow.spec.ts`, `deploy/RECOVERY.md`, `docs/superpowers/plans/2026-12-03-phase-4-recovery.md` (mark each entry approved, changed or refused)

**Interfaces:**
- Consumes: `personalError` and `SAID` in `apps/web/src/personal.ts:414-441`; `Replacing`, `replaceKey` and `ReplaceKeyScreen` in `AskCustodians.tsx`; `storeShares` and `setShares` in `apps/server/src/escrow/state.ts`; the `escrow` Playwright project and its seed.
- Produces: nothing other tasks use.

**The twelve entries**

| # | Where, and when it shows | Recommendation | Why |
|---|---|---|---|
| 1 | `AskCustodians.tsx:250-252`, every waiting state: "Keep using this browser, and keep the request code below." followed by the two sentences the owner worded, "Either one is enough to finish the request. Without both, it cannot be finished." | **Change, by state.** With the code on screen: keep all three sentences. After a reload with the key still stored: "Keep using this browser, or keep the request code you were shown when you started. Either one is enough to finish the request. Without both, it cannot be finished." After a code typed in another browser: "Keep the request code. This browser needs it again if the page is reloaded.", and the two sentences are left out there. | The code block shows only on the screen that opened the request, so after a reload "below" points at nothing. A typed code is never stored, so in that browser "either one is enough" is false. The page already holds what tells the three apart (`step.code`, and whether the code was typed). |
| 1b | Same place, the owner's own two sentences | **Keep, or one word.** "Without both" can be read as "you need both". The guide says "With neither". Alternative: "With neither, it cannot be finished." | Ambiguity only. Already approved, so listed for his eye, not counted. |
| 2 | `:257-261`, once: "Your request code: CODE" and "Keep it somewhere only you can reach. It is not sent to the server and cannot be shown again." | **Change, small.** "Write it down or save it somewhere only you can reach. It is not sent to the server and cannot be shown again. Keep it until this request is finished, in case this browser's storage is lost." | Every clause is true. The added sentence says how long and why, without saying the code is needed, which "either one is enough" denies. Proton and 1Password both name where to keep such a thing. |
| 3 | `apps/web/src/escrow.ts:201-203` and `AskCustodians.tsx:208-240`, when this browser holds no key for the open request: an alert that ends "Start a new request.", that button, then "If you kept the request code, type it to finish this request here." | **Change the order and two strings.** Alert: "This browser does not hold this request. It was started in another browser, or this browser's storage was cleared." Then the code form, unchanged. Then: "If you do not have the code, start a new request. The custodians will have to answer again." A code that is not well formed, or that does not match: "That request code does not match this request. Check it and type it again." | Today the alert says to start again before the code is offered, and a new request cancels the old one, deletes the answers stored and counts toward three in 24 hours. A mistyped request code shows "The recovery code is not valid", which names the wrong code. The page catches that error at both places it is thrown. The error class's own message stays: the recovery-code unlock and `keys.test.ts:163` use it. |
| 4 | `:34-35`, when the server's key for the request differs from this browser's: "This request does not match the key this browser made. Do not read any code to the custodians. Start a new request, and tell an owner." | **Change.** "This request does not match the key this browser made, so no code is shown. If you already spoke to the custodians, ask them not to answer it. Start a new request, and tell an owner." | It leaves out the act that protects the person: a custodian who answers seals a share to the wrong key. It then matches the mail's own sentence. |
| 5 | `:381`, after a recovery when the rotation fails: "Your personal space is open with your new passphrase, but your key was not replaced. Replace it in your personal settings, so the shares the custodians used stop working." | **Change.** "Your personal space is open with your new passphrase, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock. You can also replace it in your personal settings, so the shares the custodians used stop working." | It omits what happens next: the completed request forces the replacement at the next passphrase unlock. And a rotation whose answer was lost may have committed (`personal.ts:346-361`), so "was not replaced" can be false. |
| 6 | `:336`, heading "Replace your key" where the rotation runs after a recovery | **Keep.** | It is the settings page's own heading and the guide's term. |
| 7 | `:352-371`, the confirm step of a rotation: "Continue makes new shares for these custodians and deletes the old ones." | **Change here only.** "Continue replaces your key and makes new shares for these custodians. The old shares and your old recovery codes stop working." The prompt keeps the original (`EscrowPrompt.tsx:85-86`). | In the prompt, Continue only makes new shares. Here it also makes a new key and eight new recovery codes (`personal.ts:314-325`), and the person is not told their old codes stop working. |
| 8 | `:340-343`, above a rotation a completed request leaves due: "A recovery of your personal space through the custodians was completed, and your key has not been replaced since. It is replaced now…" | **Change.** "Enough custodians answered a recovery request for your personal space, and your key has not been replaced since. It is replaced now, before your personal space opens, so the shares the custodians used stop working." | A request also closes as completed when the person unlocks with their own passphrase after enough custodians answered. That person never recovered through the custodians, so the sentence reads as false to them. Alternative: keep, since the settings page labels the request "Completed". |
| 9 | `:380`, when that rotation fails: "Your personal space is open, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings…" | **Change.** "Your personal space is open, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock. You can also replace it in your personal settings, so the shares the custodians used stop working." And a variant when the unlock that follows also failed: "Your key may not have been replaced, and your personal space did not open. Unlock again.", with the button "Unlock". | As item 5. And `replaceKey` shows the sentence even when the fallback unlock threw (`:307-311`), when "is open" is false. The `unrotated` step gains a flag `opened`, false when the fallback throws. |
| 10 | `apps/server/src/escrow/startup.ts:27`, a refused start: "RECOVERY_CUSTODIANS entry <n> names no user. Correct its user id, or take the entry out if that person's account was deleted." | **Keep.** | It says what happened and what to do. It names the first bad entry only. |
| 11 | `startup.ts:95` and its sibling `:98`, log lines under `codes`: "escrow: custodian <n> in RECOVERY_CUSTODIANS names no user" and "… matches no key" | **Change both, low priority.** "escrow: RECOVERY_CUSTODIANS entry <n> names no user. Correct or remove it before you turn escrow on." and "escrow: RECOVERY_CUSTODIANS entry <n> matches no key. Correct its fingerprint before you turn escrow on." | Item 10 says "entry" and these say "custodian" for the same thing, and they give no next step. The guide (`deploy/RECOVERY.md:68`, `:155`) and one test quote the first and change with it. Alternative: keep. |
| 12 | `apps/web/src/pages/Audit.tsx:76`, the recovery rows: "request <id>" | **Keep.** | It fits the page's other field labels. |

**The three cases with no words today**

One cause is shared: `personalError` passes the server's own message through for a code it does not list, so a person can read "Escrow is not in use" or "Not found" today. Two entries in `SAID`, `ESCROW_LIST_CHANGED` and `ESCROW_NOT_ACTIVE`, are the base fix.

| Case | Today | Recommendation | Change |
|---|---|---|---|
| a. A Join on the settings page when the custodians changed | The form remounts on the new list and drops its error. It comes back empty with new names and no word | "The custodians changed, so you have not joined. Read who they are now, then join again." | In `RecoverySection` (`PersonalSettings.tsx:133-156`), catch `ESCROW_LIST_CHANGED` and keep the message in state outside the `KeyForm`, as `role="alert"`. `ESCROW_NOT_ACTIVE` means escrow is not active for the person, and the form is gone by then (`state.ts:263-264`, `PersonalSettings.tsx:132`): show case b's first sentence there instead. The prompt gets (a)'s sentence as `role="status"` when it shows new names. |
| b. A Join or Continue at the prompt when escrow is no longer active for the person | The prompt swallows the answer and unlocks. The person pressed Join and believes they joined. A changed list whose new view is not active falls through the same way | Not yet joined: "Recovery through custodians is not active for you right now, so you have not joined. Only your passphrase and your recovery codes open your notes. You will be asked again when it is active." Already joined: "Recovery through custodians is not active for you right now, so no new shares were made. You will be asked again when it is active." | In `EscrowPrompt.tsx:48-64`, set a state and stay, for both ways in. Show the message as `role="status"` with one "Continue" button that unlocks and is disabled while busy. |
| c. A custodian banned or made an administrator between the route's read of the custodians and the database's own check, in a set-up, a join or a rotation | The database refuses the shares, and the route answers 404 "Not found" on every surface. A change before the request already answers `ESCROW_LIST_CHANGED`, through the list's hash | The list-changed sentence of each surface: (a)'s on a join, set-up's existing "The custodians changed while you were setting up. Read who they are now, then set up again.", and the confirm step on a rotation | In `storeShares` (`apps/server/src/escrow/state.ts:300`), catch `EscrowNotAllowedError` around `setShares` only and throw the existing 409 `ESCROW_LIST_CHANGED`. All three callers already handle that code, and a rotation is one transaction, so a refusal rolls it back. The database raises the same error for a bad threshold and for a person with no key, which would then read as "the custodians changed": the routes check both first. |

Tests, one per row built, in `escrow.spec.ts` unless named. The constants at `escrow.spec.ts:28-47` and the assertions at `:888` and `:1064` hold the present strings and change with their rows.
- `after a reload the waiting page no longer says the code is below` (1).
- `in a browser where the code was typed, the page does not say either one is enough` (1).
- `a browser that holds no key offers the code before a new request, and a mistyped code is named as a request code` (3).
- `a recovery code that is not well formed still says the recovery code is not valid at unlock` (3, the message that must not change).
- `a rotation's confirm step says the old recovery codes stop working` (7).
- `a person who unlocked with their own passphrase after two answers is not told a recovery was completed` (8).
- `when the rotation and the unlock both fail the page does not say the space is open` (9).
- `a join from the settings after the custodians changed says so and shows the new names` (a).
- `a join at the prompt when escrow is no longer active says the person has not joined, and Continue opens the space` (b).
- In `routes/escrow.test.ts`: `shares refused by the database for a custodian who stopped being current after the route read the list answer as a changed list, not as not found` (c). The test makes the change between the two reads: it replaces `namedPeople` on the kit's deps with one that returns the list and then raises the custodian. A change made before the request passes today and proves nothing. And `a start under codes with an unknown user id runs, and logs the entry by its place`, with the new line (11).

- [ ] **Step 1:** Read the owner's answers. Strike the rows he refused, here and in the tests.
- [ ] **Step 2:** Write the tests for the rows left. Run `pnpm --filter @aios/web e2e -- e2e/escrow.spec.ts` and the server file. Expected: each fails on the old sentence or the old status.
- [ ] **Step 3:** Change the copy and the three behaviours. Tests pass.
- [ ] **Step 4:** Update `deploy/RECOVERY.md` where it quotes a changed sentence (lines 68, 154, 155 and 205 to 216 today), and mark each entry in the recovery plan approved, changed or refused, with the date. Whole web and server suites, typecheck, lint. Commit: "Say what is true on the recovery pages".

---

## For the owner

Each needs your answer before the task it names is built. "As recommended" is an answer to any of them.

1. **What the server holds about the vault key (call 6, Task 2).** Your decision of 2026-12-01 says no wrap of the key is stored there, "under a passphrase or anything else". Two ways to honour it:
   - **(a) A check value (recommended).** One-way, derived from the key, 32 bytes. It cannot be opened, and over 256 random bits it cannot be guessed. A typed recovery key is known right or wrong at once, even in an empty vault, and a key file left from a deleted vault is refused.
   - **(b) Nothing derived from the key.** A bare row says a vault exists. The recovery key gains a check character that catches a typing slip, and a key is tested by opening a note. In a vault with no note, a well-formed wrong key, such as the recovery key of a vault the person deleted, is accepted, and that device's notes are then unreadable on the others.
2. **The vault recovery key is the vault key itself (call 5, Task 3).** With no wrap allowed anywhere, nothing else is possible short of offering no recovery. It means the paper opens the vault and cannot be cancelled until key rotation exists. This is a consequence to accept, not a choice, unless you would sooner have no recovery key at all.
3. **Showing the vault recovery key again (call 8, Tasks 4 and 5).** For the person who lost the paper and still has a computer where the vault opens:
   - **(a) Show it again after the vault passphrase (recommended, and what the plan builds).** Someone at an unlocked computer who knows the passphrase can copy it. They can already read and export every note.
   - **(b) Never show it again.** That person's only way to a second computer is to export, delete the vault and retype every note, since import and rotation are not built.
4. **A person can delete their own vault and start again (call 17, Tasks 2 and 5).** It is the only way back after losing the key and every computer. It also means whoever holds a person's session can destroy their vault, which they can already do one note at a time. Recommended: build it. The other choice is no way back.
5. **Whoever holds a person's session can delete or spoil their vault notes, and cannot read them (call 23).** The page the server serves holds that session in connect mode. Closing this would mean the app signing every vault request with a device key, a larger change. Recommended: accept and state it in the guide.
6. **With the vault off, people keep unlock, read, export and delete (call 18, Task 2).** The other choice is that turning it off hides the notes entirely. Recommended: as planned, so nobody loses the way to their own notes.
7. **Left out of this build.** Say which, if any, must be in it. Each can come later with no change to what this plan stores:
   - Moving a key between two computers without typing it (call 7).
   - Replacing a vault key, which is also what would cancel a leaked recovery key (call 13).
   - Noticing a server that rolls a note back (call 16).
   - Import into the vault (call 21).
   - An idle timer that locks the vault (call 20).
8. **Task 8's table: yes or no for each of the twelve entries and the three cases.** Entry 1b is yours already and is listed only for the ambiguity.
9. **Two things this plan changes outside the vault.** The packaged app quits when started with a remote-debugging switch (call 25, Task 5), which also protects the personal-space passphrase. And `hash-wasm` and `fflate` become dependencies of the desktop app (calls 4 and 21). Recommended: both.
10. **Task 8 in this pull request (call 29).** You asked for the copy to be folded into this plan, and the plan keeps it in this pull request. It depends on nothing else here, so it could land first on its own if you would sooner the recovery pages did not wait for the vault. Say which.
11. **For a later decision, not this plan:** serving the whole web UI from the app in connect mode (call 3), which would also protect the personal-space passphrase from a hostile server. And a position on legal hold and retention for departed members' notes (call 27).

## Out of scope

- A second device joining through a relay with a compared code. Vault key rotation. Rollback detection. Import into the vault. An idle timer. An on-disk index or cache.
- Vault notes in a browser, through the connector, or to the assistant, by the owner's decisions.
- Escrow for the vault. Never.
- A device key that signs vault requests.
- The move to the asynchronous `safeStorage` functions, which waits for the app's move to Electron 46.
- Windows runs by a person. The plan's tests run where the desktop tests run today.
- The proxy cutting the end of a slow download at a stop of the compose stack, which is open in `deploy/README.md` and unrelated to the vault.
