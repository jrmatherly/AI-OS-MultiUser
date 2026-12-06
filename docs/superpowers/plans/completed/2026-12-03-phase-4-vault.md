# Phase 4, Vault: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Approved by the owner on 2026-12-03, after a last research round on the copy. Built on 2026-12-03 on branch `phase-4-vault` and merged as PR 37 (`be85849`). What was built and what was not run is recorded in `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`, "Vault". Reviewed twice on 2026-12-03: once by one reviewer, then by three (an attacker's reading, a fact-check against the code, and coverage with the copy). What they found is in. The owner then asked for a research round on the open items, answered them the same day, and added four things to the build. The revised plan was then reviewed three more times against the code (names between tasks, every added claim about the code and Electron, and each task read as its lone builder), and what those found is in. "For the owner" at the end records his answers, the approval of Task 8's rows, the mail and the vault window's sentences among them.

**Goal:** A person can keep personal notes that only their own device can read: the desktop app encrypts and decrypts them, the server stores ciphertext and never receives the key, and every other reader (server search, the connector, export, a browser) is refused. The same pull request proposes the wording of the recovery pages' copy the owner has not approved.

**Architecture:** The vault key is 32 random bytes made in the desktop app's main process. It, the passphrase and the plaintext exist only in that process and in one window, `app://vault`, whose code ships inside the signed app and which can reach nothing on the network: it talks to the main process over a narrow preload, and the main process talks to the server over new routes that carry ciphertext only. All vault cryptography runs in the main process, with the code the server already uses for Standard notes. The key rests on the device wrapped under a passphrase typed only in that window, and the wrap is sealed with the operating system's secure storage. The vault recovery key a person keeps is the vault key itself, written out. The server holds one thing about the key: a one-way check value, so a device can tell the right key from a wrong one.

**Tech Stack:** TypeScript as phases 1 to 3. In the desktop app's main process: `hash-wasm` for Argon2id, `node:crypto` for HKDF and HMAC, `@aios/core` for AES-256-GCM, `fflate` for the export. A second Vite build of `apps/web` for the vault window. PostgreSQL and PGlite, one new migration. `hash-wasm` becomes a dependency of the desktop app, at the web app's pinned version. `fflate` is already installed there through `@aios/core` and becomes a direct one.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", the whole "Owner decisions" table, "### Scopes and who may do what", "### Personal-space encryption" and "### Desktop app" before any task. The "Owner decisions" table is settled.

**Skeleton:** `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`. This is the last of its four plans. It covers the Vault block and this line of "Done when": the server never receives a vault key, shown by inspecting every request the desktop app sends.

**Research:** `docs/superpowers/research/phase-4/vault.md`, written 2026-12-01, with the research round of 2026-12-03 at its end. Its file and line references still hold (see "Checked for this plan"). Its "For the owner" section is out of date: the owner decided all four items on 2026-12-01.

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
5. **The vault recovery key is the vault key itself, written as 52 characters, the last of which carries a four-bit check** (research). *The owner decided on 2026-12-01 that no wrap of the vault key is stored on the server, under a passphrase "or anything else", and that a recovery key the person keeps is required before the first vault note.* With no wrap anywhere, the only thing a recovery key can be is the key. A person types it back before the vault exists. It is always called the "vault recovery key", because the app already has recovery codes and, in standalone, a 52-character backup key in another alphabet (review). The check lets the app call a typing slip a slip: without it 98.1% of single-character slips are still well formed (measured), and the page would say "not this vault's key" one link away from "Delete this vault". Cost: whoever holds that paper and can reach the ciphertext reads the vault, and it cannot be cancelled short of a new key, which this plan does not build (call 13).
6. **The server stores a check value of the key,** 32 bytes, one row per person: HMAC-SHA-256 of the user id, under a key derived from the vault key with HKDF-SHA-256 and the info `aios vault check v1`. The row is what tells a second device that a vault exists, so it does not make a second key. The check value adds two things a bare row would not: a typed recovery key is known right or wrong while the vault holds no note, and a key file left from an older vault of the same account is refused, when the server is honest. It is one-way over 256 random bits, so it gives the server nothing to guess. A server that swaps it for a made-up value can only make a device refuse a key. A server that kept the check value of a vault the person deleted can put it back, and a device then accepts that older vault's key. The check value guards against mistakes, not against the server (call 16). It binds the user id and never the origin, so a server whose address changes still accepts the typed key. Once a vault holds one note, that note's ciphertext lets the server test a guessed key in the same way, so the check value adds this only while the vault is empty. Cost: the server holds something derived from the key. "The server never receives a vault key" stays true, and the done-when test searches for the key, not the check value. *The owner chose this over storing nothing derived from the key, 2026-12-03.*
7. **A second device joins with the vault recovery key only** [7]. Device-to-device transfer through a relay is not built. Cost: setting up a second computer means typing 52 characters.
8. **A person who has the vault open may see the vault recovery key again, after typing the vault passphrase** (review). Without it, someone who lost the paper and still has a working computer has no way to a second computer but to export, delete the vault and retype every note. Cost: someone at an unlocked computer who also knows the passphrase can copy the key. They can already read and export every note. *The owner's decision, 2026-12-03.*
9. **The device never overwrites a key file and never trusts the server about one** (review). A server that says "no vault" to a device holding a key file gets a state of its own, never the set-up page. A key file that would be replaced is renamed aside first. A key that the server's check value does not match is refused and kept, because a server can cause that mismatch at will.
10. **The existing `Vault` type in `secrets.ts` is renamed `Keychain`,** so the code has one meaning for the word [4]. The test switch `AIOS_TEST_VAULT` keeps its name: `deploy/DESKTOP.md` documents it.

**The notes**

11. **A vault note uses the Standard payload and binding:** `sealNote` and `openNote`, with path, title, tags and body inside the ciphertext, bound to owner, note id and revision [5]. The device makes the note id. The device owns path uniqueness on that device, since the server cannot read a path. Two devices can still make one path at once: the list then shows both and the export names the second with a suffix.
12. **The server gets new routes that carry ciphertext only, and every existing reader of personal notes filters to `tier = 'standard'`** [6]. A vault id asked of a Standard route answers "Not found". The filter fails closed for the Automation tier too, which phase 6 must open on purpose. Cost: two sets of note routes.
13. **No vault key rotation in this plan** [12]. The personal-space rotation skips vault rows. The owner-update policy on revisions already lets a device re-seal its own ciphertext, so a later plan can add it without a migration. Cost: a vault recovery key that leaks stays good.
14. **Search is in memory in the main process, rebuilt at unlock,** with the matching the server's personal search uses [8]. No index on disk. The limits are the product's export limits: 5,000 live notes and 50 MiB of text. The server bounds a vault at 64 MiB of live ciphertext, the device refuses a save that would take the opened text past 50 MiB, and a vault already past it still opens, to read, export and delete (review). Deleted notes never count against a vault opening: the server keeps every deleted note, since the application role cannot remove a row, so a full listing leaves them out and a refresh carries them as bare marks (research; the draft before it refused to open a vault past 5,000 deleted notes, for good). Cost: every unlock downloads every live head, in pages.
15. **The device bounds everything the server sends** (review): the size of an answer, the number of pages, a cursor seen before, the shape of each head. A hostile server can make the vault fail to open. It cannot hang the app or exhaust its memory.
16. **A server that withholds a revision, answers an older head, or shows two devices different heads is not detected** [10]. The binding stops a swap between notes, revisions or people. Cost: a known limit, in the guide.

**Around it**

17. **A person can delete their vault and start again** (review). The row is written once, so without this a person who lost the vault recovery key and every device could never have a vault again, and neither could one whose session someone else used to post a false check value. Deleting removes every vault note and the row, needs the words typed out, and is audited. Where mail is set up the person is mailed, as a custodian's release mails them (research). It asks for nothing a stolen session does not have (call 23).
18. **The setting is `VAULT`, `true` or `false`, default `true`.** *The switch itself is the owner's decision.* With it off, a person can still unlock, read, export and delete the vault notes they have, and cannot create a vault or write to one. Cost: an organization that turns it off still stores ciphertext until each person deletes theirs or is purged.
19. **Standalone has the vault** [9]. There it keeps notes from the local connector, and later from the assistant and scheduled runs, not from an operator, and the pages say that and not "the server". A backup holds vault ciphertext and never the vault key, so a backup file and its key do not open vault notes. A restore leaves the key file where it is: on the same computer the vault opens as before when the backup holds the same vault, and the check value refuses the key when it does not. On a new computer the app asks for the vault recovery key.
20. **The vault locks, and its window is destroyed, when the window closes, when "Lock" is pressed, when the app quits, and at every change of session, server or mode** (review). The key's buffer is zero-filled and the window's process ends. Copies the runtime made (the passphrase, opened notes, the search index) stay in the main process's memory until it reuses that memory or the app quits (research). A closing window with unsaved text asks first. A lock the person did not ask for tells them which note's unsaved text was lost. **It also locks when the operating system locks the screen, sleeps or switches user** (research; the owner added it, 2026-12-03). That lock drops the key and the opened notes and keeps the window: the page clears everything but a form with unsaved text and asks for the passphrase again, so closing a laptop lid does not lose a draft. No idle timer. Cost: a window left open on an unlocked screen stays open, a forced lock loses a draft, and after a system lock whatever the window showed can stay in its process's memory until the window closes.
21. **The vault window exports the vault as a zip of Markdown** to a file the person chooses, after the vault passphrase is typed again, as a personal export asks for it (review). The server cannot see an export, so it is not in the audit log. Import into the vault is not built. Cost: bulk loading a vault is by hand.
22. **Two audit types, `vault.created` and `vault.deleted`.** A note's saves are not audited, as Standard personal saves are not.
23. **The vault protects what a vault note says, not that it stays** (review). The page the server serves holds the person's session, so it, or anyone with that session, can delete vault notes, delete the vault, or add revisions that open under no key. The device then shows the newest revision that does open and says so. A deleted note can be brought back for 30 days from "Recently deleted" in the vault window, since its ciphertext stays on the server (research; the owner added it, 2026-12-03). That answers a mistake. Someone with the session can still bury a note: a revision that opens under no key before the delete keeps it off the list, and so do 100 later deletions. A deleted vault cannot be brought back. "A recovery key before the first note" is likewise the app's rule: the server takes a check value from any client that holds the session. The vault window's title is set by the app, and its pages say the passphrase and the vault recovery key are typed nowhere else, because a served page could draw a lookalike. Cost: a stated limit, in the guide. Closing it would mean the app signing every vault request with a device key.
24. **A browser, and the notes window in the desktop app, show one line:** how many vault notes exist and that they open in the desktop app. *The owner's decision.* The server knows only a count: titles are inside the ciphertext.
25. **The packaged app exits when started with a remote-debugging switch** (review). Otherwise another program of the same user can start the app with one and read the vault window. It is true of the personal-space passphrase today. On a signed macOS build this closes the documented way in. On Windows it does not protect: such a program can read the app's memory or replace its files, and `safeStorage` there does not keep other programs of the same user out (research, read in Electron's pages). No fuse turns remote debugging off. Cost: a limit the guide states.
26. **The new key file uses the `Keychain` interface as it is.** The synchronous `safeStorage` functions go in Electron 46, and the app is pinned to 45. When the app moves to the asynchronous ones, the key file moves with `secrets.bin`. The format does not change, but the asynchronous read can ask for a re-seal, so the file may be rewritten once (research, read in Electron's page, not run).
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
- **The check value binds the user id and never the origin.**
- **No count of deleted notes stops a vault from opening.**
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
- **The vault recovery key's form.** The 32 key bytes read as a big-endian bit string, followed by the high four bits of the first byte of SHA-256 over those bytes, 5 bits per character, in the alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`: 52 characters, shown as 13 groups of 4 with hyphens. Reading accepts lower case, spaces and hyphens, takes `O` as `0` and `I` or `L` as `1`, as the recovery codes do, and refuses a key whose last four bits do not match, as mistyped. The check catches 15 slips in 16. The server's check value catches the rest.
- **The origin of a vault.** In connect mode it is the server's origin as `useServer` holds it. In standalone it is the constant `standalone`. The key file's name and the wrap's binding both use it.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **A person forgets the vault passphrase and has the vault recovery key.** They type the key in the vault window, choose a new passphrase, and their notes open. Tasks 3 and 5.
2. **A person opens the vault on a second computer without the vault recovery key.** The app does not make a second key. It says a vault already exists and asks for the key. Tasks 2, 4 and 5.
3. **A person lost the paper and still has a computer where the vault opens.** They read the key again there, after the passphrase. Tasks 4 and 5.
4. **A person loses the vault recovery key and every computer.** The notes are lost. They can delete the vault and make a new one. Tasks 2 and 5.
5. **Two devices edit one note.** The later save is refused as stale. The window keeps the person's text and offers the newer version beside it. Tasks 2 and 4.
6. **The vault is switched off while people hold vault notes.** They still unlock, read, export and delete them, and are told why they cannot write. Tasks 2, 4 and 5.
7. **A person signs out, signs in to another server, or another person signs in on the same computer, with the vault window open.** The vault locks and its window closes. The other account never opens this account's key file, and no save goes out under another person's session. Tasks 3, 4 and 5.
8. **A person with vault notes uses everything else:** the personal list, search, export, import and the key rotation all work and none shows or touches a vault note. Task 1.
9. **The page the server serves tries to read the vault:** to call its channels, to open, frame or navigate to `app://vault`, or to read its storage. Each is refused. Task 5.
10. **The server lies or misbehaves:** it says no vault exists to a device that holds a key, swaps the check value, loops a cursor, or sends a head that is not a head. The device keeps its key file, never shows set-up over a key, and does not hang. Task 4.
11. **Someone with the person's session adds a revision that opens under no key, or deletes a note.** The device shows the newest revision that opens, says so, and can still save over it. A deleted note is in "Recently deleted" (item 15). Task 4.
12. **The server is down or the computer is offline with the vault window open.** A save says so and the text stays in the form. Task 5.
13. **A person mistypes one character of the vault recovery key.** They are told it is mistyped, not that it belongs to another vault, and are not led toward deleting the vault. Tasks 3 and 5.
14. **A person closes the laptop lid with unsaved text in a vault note.** The vault locks. On return the passphrase brings the text back, still unsaved. Tasks 4 and 5.
15. **A person deletes a vault note by mistake.** It is in "Recently deleted" for 30 days and comes back as a new note. Tasks 2, 4 and 5.
16. **A person deletes notes for years, or someone with their session makes and deletes thousands.** The vault still opens. Tasks 2 and 4.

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
packages/core/src/notes/vault-limits.ts          the vault's six limits, with no import
packages/core/src/notes/match.ts                 the search's matching, lifted from search.ts
packages/core/src/notes/path.ts                  normalizePath and its error, moved from repo.ts
packages/core/src/transfer/file.ts               fileOf and titleOf, moved from export.ts and import.ts
packages/core/src/keys/kdf-params.ts             gains checkPassphrase, KDF_FLOOR, KDF_DEFAULT, moved from the web app
packages/core/src/device.ts                      the entry the desktop's main process imports: no database in it
packages/core/src/config/config.ts               vault: boolean
packages/core/src/audit/audit.ts                 vault.created, vault.deleted
apps/server/src/http/routes/vault.ts             /api/vault, /api/vault/notes, /api/vault/deleted
apps/desktop/src/transport/handler.ts            registerHandler returns requestUpstream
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
- Consumes: `forEachEngine`, `stubAuthTables` from `packages/core/src/testing/engines.ts` and a `seedAuth` local to the test file, as `packages/core/src/notes/repo.test.ts:34` has one; `sealNote` from `packages/core/src/crypto/aead.ts`; the functions the tests call, `listNotes`, `getNote`, `updateNote`, `deleteNote`, `listRevisions`, `getRevision` and `saveByPath` (`repo.ts`), `searchPersonal`, `exportScope`, `rotateUserKey` and `purgePersonalSpace`; and `packages/core/src/keys/user-keys.test.ts` for how a key row is seeded and who the actors of a purge are.
- Produces: `NoteRow` gains `tier`. In the migration: `notes_keep_scope` also refuses a change of `tier` into or out of `'vault'`.

Decisions:
- `NOTE_COLUMNS` selects `tier`. `requireKey` throws `NotFoundError` for a personal row whose tier is not `'standard'`, after its early return for a row that is not personal (`repo.ts:162`), whose tier is null, and before any key is looked at. So read, update, delete, revisions and one revision all answer "Not found" for a vault id, locked or unlocked.
- `personalHeads`, `openHeads`, `headNonces` (which `refreshPaths` reads through, having no query of its own, `repo.ts:662-674`) and the rotation's query each add `tier = 'standard'` to their `where`. Three are Kysely builders and the rotation's is a raw `sql` template (`user-keys.ts:268-272`), so each carries the condition itself. `personalHeads` and `refreshPaths` both hand their ids to `openHeads`, so its filter backs theirs.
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
- [ ] **Step 3:** The filters are four queries and `requireKey`'s check. Because `openHeads` backs two of them, a single removal does not always show: remove `personalHeads`' and `openHeads`' together and see the list test fail, remove `headNonces`' and `openHeads`' together and see the second import test fail, then remove the rotation's alone and `requireKey`'s alone and see their tests fail. Put each back. Whole core suite, typecheck, lint. Commit: "Keep every server reader away from vault notes".

---

### Task 2: The vault's row, its setting and its routes

**Files:**
- Create: `packages/core/src/notes/vault.ts`, `vault.test.ts`, `packages/core/src/notes/vault-limits.ts`, `apps/server/src/http/routes/vault.ts`, `vault.test.ts`
- Modify: `0010_vault.ts`, `packages/core/src/notes/vault-refusal.test.ts` (its seed inserts a `vault_keys` row first, since the new trigger refuses a vault note without one), `packages/core/src/db/schema.ts`, `packages/core/src/index.ts`, `packages/core/src/config/config.ts`, `packages/core/src/audit/audit.ts`, `packages/core/src/db/catalog.test.ts`, `apps/server/src/auth/auth.test.ts` (the second `catalogSuite` caller), the hand-built `Config` literals named in "Checked for this plan" and `packages/core/src/testing/engines.ts`, `apps/server/src/http/app.ts`, `apps/server/src/http/errors.ts`, `apps/web/src/pages/Audit.tsx`, `deploy/compose.yaml`, `deploy/chart/values.schema.json`, `values.yaml`, `check.mjs`

**Interfaces:**
- Consumes: `withUser` and `Tx` from `@aios/core`, `audited` and `requireSecure` from `routes/personal.ts`, `requireFreshSession`, `NotFoundError`, `lockPersonalSpace` from `packages/core/src/keys/user-keys.ts`, `newMember` and `forEachServerEngine` from `apps/server/src/testing/kit.ts`, and `deps.mail` (`Mailer`, `apps/server/src/auth/mail.ts`), sent to after the commit and awaited inside a try/catch, so a failed send never fails the answer, as `apps/server/src/http/routes/escrow.ts:116-118` does.
- Produces, in `0010_vault.ts`:
  - Table `app.vault_keys (user_id text primary key, check_value bytea not null check (octet_length(check_value) = 32), created_at timestamptz not null default now())`, forced row-level security, policies for the owner to select and insert their own row, grants `select, insert` to `aios_app`.
  - A trigger, `security invoker`, that refuses a note with `tier = 'vault'` whose owner has no `vault_keys` row.
  - `app.purge_personal` replaced to delete the person's `vault_keys` row as well.
  - A definer function `app.vault_delete() returns int` that deletes the caller's own vault notes and row and returns the count of live notes, the only way either goes while the person is a member. It follows `0006_purge_personal.ts:11-31`: `search_path` pinned, a null `app.current_user_id()` refused, `pg_advisory_xact_lock(7301016, hashtext(user))`, execute revoked from public and granted to `aios_app`. It is added to `definerFunctions` in both `catalogSuite` callers.
- Produces, in `config.ts`: `vault: boolean`, from `VAULT`, default `true`.
- Produces, in `vault-limits.ts`: the four limits below and `VAULT_DELETED_DAYS` and `VAULT_DELETED_SHOWN`, as plain numbers with no import, so the desktop's entry can carry them. `vault.ts` re-exports them.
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
  export const VAULT_DELETED_DAYS = 30;
  export const VAULT_DELETED_SHOWN = 100;
  export function vaultHeads(trx: Tx, userId: string, page: { since?: Date; after?: string }): Promise<{ notes: VaultHead[]; next: string | null }>; // ordered by id. With no since: live notes only. With since: a note deleted after it is a mark, with an empty nonce and ciphertext
  export function deletedVaultNotes(trx: Tx, userId: string, page: { after?: string }): Promise<{ notes: VaultHead[]; next: string | null }>; // deleted in the last VAULT_DELETED_DAYS, ordered by deleted_at then id, newest first, at most VAULT_DELETED_SHOWN in all, with ciphertext. updatedAt is the time of the delete. after is the next value of the page before, opaque to the caller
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
  | `GET /api/vault/notes?since=&after=` | | `{notes: [{id, revision, nonce, ciphertext, updatedAt, deleted}], next, now}`. `next` is the `after` of the following page, or null. Without `since`, live notes only |
  | `GET /api/vault/deleted?after=` | | `{notes: [{id, revision, nonce, ciphertext, updatedAt, deleted: true}], next}`. The newest 100 deleted in the last 30 days |
  | `POST /api/vault/notes` | `{id, nonce, ciphertext}` | 201 `{revision: 1, updatedAt}`. 409 `VAULT_MISSING`, `VAULT_FULL`, `NOTE_EXISTS`. 403 `VAULT_OFF` |
  | `PUT /api/vault/notes/:id` | `{baseRevision, nonce, ciphertext}` | `{revision, updatedAt}`. 409 `STALE_REVISION` with `{current: {revision}}` and nothing else of the note. 409 `VAULT_FULL`. 403 `VAULT_OFF` |
  | `DELETE /api/vault/notes/:id` | | 204 |
  | `GET /api/vault/notes/:id/revisions` | | `{revisions: [{revision, createdAt, size}]}` |
  | `GET /api/vault/notes/:id/revisions/:n` | | `{nonce, ciphertext}` |

Decisions:
- Every function in `vault.ts` filters by `owner_id = userId`, `scope = 'personal'` and `tier = 'vault'` in its own query, so it holds with row-level security bypassed. A Standard id asked of a vault route is "Not found".
- A nonce is 12 bytes. A ciphertext is 17 bytes to `MAX_VAULT_CIPHERTEXT`. An id is a UUID. Anything else is 400 `INVALID_INPUT`.
- `appendVaultRevision` and `deleteVaultNote` both set `updated_at = now()`. Today's delete does not, and `since` would miss it.
- **Deleted notes in a listing.** The server keeps every deleted note for good: the application role has no `DELETE` on `app.notes` and a deleted note cannot be restored (`0002_notes.ts:107`, `:138`). So `vaultHeads` with no `since` answers live notes only, and with `since` answers a deleted note as a mark, `deleted: true` with an empty nonce and ciphertext. A device's first listing is then bounded by the live limits, whatever was deleted before. `deletedVaultNotes` is the only reader of a deleted note's ciphertext, and it is bounded by days and by count. A page of either listing closes with the first head that takes it to `VAULT_PAGE_BYTES` or past it, so a page is at most that plus one ciphertext, which is inside what the device reads (Task 4).
- **A restore is the device's.** It opens a deleted note's ciphertext and saves a new note. The server has no restore route and the trigger still refuses clearing `deleted_at`.
- `DELETE /api/vault`, after its commit and where `deps.mail` is set, mails the person at their account's address. Subject: "Your vault was deleted". Text: "Your vault was deleted from SERVER at TIME. It held N notes. Deleted vault notes, recently deleted ones included, cannot be brought back. If you did not do this, someone is using your account. Tell an owner now." `SERVER` is the public address's host, and `TIME` is `new Date(deps.now())`, read after the commit, as `toUTCString()` writes it, as the escrow mails do (`apps/server/src/http/routes/escrow.ts:192`). The second sentence is "It held 1 note." for one and "It held no notes." for none. The text names no password and no sign-out: a member has no page for either (`apps/web/src/pages/Shell.tsx:45`, `Members.tsx:264`) and may have no password (`AUTH_PASSWORD_LOGIN=false`). The address is `c.get("session")?.user.email`, and the mail is skipped when it is undefined. A failed send is logged with no error object, since one can hold the address, and does not fail the delete. *The owner approved these sentences on 2026-12-03.*
- `insertVaultNote` and `appendVaultRevision` take `lockPersonalSpace` first, so the count and the 64 MiB total hold under two saves at once. Past either, `VaultFullError`.
- With `VAULT` off, the three writes answer 403 `VAULT_OFF` with the message "The vault is turned off on this server." Reads and both deletes still work.
- **Every count of vault notes is of live notes,** those with `deleted_at is null`: `vaultState`, `GET /api/vault`, the number `app.vault_delete` returns, the audit row and the mail. `app.vault_delete` removes the deleted ones too and does not count them.
- `createVault` and `deleteVault` take `lockPersonalSpace` first, as the two note writes do. Otherwise an insert that holds the lock could commit after an unlocked delete and leave a vault note with no `vault_keys` row.
- `POST /api/vault` writes the `vault.created` audit row in the same transaction, with no data. `DELETE /api/vault` writes `vault.deleted` with the count of notes.
- `DELETE /api/vault` asks for the words and nothing more. `requireFreshSession` is not a test of how lately the person signed in, so no such claim is made (call 17).
- `ErrorBody.current` in `errors.ts` widens to take `{ revision: number }`.
- `NO_STORE` in `apps/server/src/http/app.ts:38` gains `vault`, so no vault answer is cached. The request log already carries no body.
- `Audit.tsx` labels `vault.created` "Made a vault" and `vault.deleted` "Deleted their vault".
- Standalone passes nothing: the default is on.

Tests (`vault.test.ts` in core, then the route file):
- `a vault note cannot be inserted before the vault exists`: `VaultMissingError`, and by the database trigger when the function is bypassed.
- `a second createVault is refused, and the first check value stands`.
- `heads since a time hold only what changed after it, a revised note with its ciphertext and a deleted one as a mark with none`.
- `a listing with no since holds no deleted note, with 5,001 deleted notes seeded`: seeded directly. Every live note is there.
- `the deleted listing holds a note deleted today with its ciphertext, not one deleted 31 days ago, and at most 100`.
- `another person's deleted notes are not in the deleted listing`.
- `deleting the vault mails the person once, and a mailer that throws does not fail the delete`: the kit built with `{ withMail: true }`, read through `kit.mail.sent`, and failed with `kit.mail.failNext()` (`apps/server/src/testing/kit.ts:80-88`). `with no mailer the delete succeeds`.
- `the mail says 1 note for one live note and no notes for none`.
- `heads come in pages that stop at 8 MiB, and following next reaches every head once`.
- `a save on a stale base is refused with the current revision's number and no ciphertext`.
- `the 5,001st live note is refused, and deleting one makes room`: seeded directly, not through 5,000 calls.
- `a save that would pass 64 MiB of live ciphertext is refused, and deleting a note makes room`.
- `deleting the vault removes the notes and the row, writes one audit row, and a new vault can be made`.
- `deleting the vault without the words is refused`.
- `the count leaves out a deleted note`: in `GET /api/vault`, in the audit row of a vault's delete and in its mail.
- `a purge deletes the vault_keys row`.
- `another person's vault id is not found on every route`: all four by-id routes.
- `the same person's Standard note id is not found on the vault routes`: all four, `revisions/:n` among them.
- `a removed member, and a person whose session was revoked, are refused on every vault route`: with `newMember`, then removed.
- `with the vault off, a person reads and deletes and cannot write`: `enabled` is false, the three writes are 403 `VAULT_OFF`.
- `a nonce of 11 bytes, a ciphertext of 16 bytes and one a byte over the limit are refused`.
- `making a vault writes one audit row and no key material`: the row's data is empty.
- `no vault route answers over plain HTTP on a public address`.
- `a vault answer is not cached`: `cache-control: no-store` on a read and on an error.
- `catalogSuite` passes with `vault_keys` and `app.vault_delete` listed in its allowlist, and `rlsSuite`, which takes no list, still passes.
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
  export class RecoveryKeyError extends Error {}      // not 52 characters of the alphabet
  export class MistypedRecoveryKeyError extends Error {} // 52 characters of the alphabet whose four check bits do not match
  export class WrongRecoveryKeyError extends Error {} // well formed, and not this vault's
  export class WrongPassphraseError extends Error {}
  export const VAULT_KDF: Readonly<KdfParams>;        // KDF_DEFAULT
  export function newVaultKey(): Buffer;              // 32 random bytes
  export function recoveryKeyOf(key: Buffer): string;        // "XXXX-XXXX-…", 13 groups
  export function keyOfRecovery(text: string): Buffer;       // RecoveryKeyError, MistypedRecoveryKeyError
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
- `a recovery key of 51 characters and one with a U in it are refused`: `RecoveryKeyError`, whose message holds none of the input.
- `a recovery key with one character changed is refused as mistyped`: over every single-character substitution of the fixed vector's key, at least 90% throw `MistypedRecoveryKeyError` and none returns the original key's bytes. The expected share is 15 in 16, and a script over this vector counted 1,507 of 1,612.
- `a standalone backup key is not read as a vault recovery key`: `showKey` of `apps/desktop/src/standalone/backup.ts` over 100 seeded keys, each refused by one of the two errors in at least 90 cases.
- `the fixed vector`: the bytes `00 01 … 1f` give the recovery key `000G-40R4-0M30-E209-185G-R38E-1W81-24GK-2GAH-C5RR-34D1-P70X-3RFP` and, for user `u1`, the check value `d1e3fd7662b1094e83d8e28934a18bf2d4964d4228522c696a3e31e138ea9ed3` in hex. Both were computed twice from this plan's text, by a reviewer and by the author. An implementation that gives another value has the bit order wrong.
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
- [ ] **Step 5:** Remove `bind` from the associated data once and see `does not open under another origin` fail. Take the check bits' comparison out of `keyOfRecovery` once and see `refused as mistyped` fail. Put both back. Whole desktop suite, typecheck, lint. Commit: "Keep the vault key on the device under a passphrase".

---

### Task 4: The unlocked vault in the main process

**Files:**
- Create: `packages/core/src/notes/match.ts`, `match.test.ts`, `packages/core/src/notes/path.ts`, `packages/core/src/transfer/file.ts`, `apps/desktop/src/vault/remote.ts`, `remote.test.ts`, `apps/desktop/src/vault/store.ts`, `store.test.ts`, `apps/desktop/src/vault/session.ts`, `session.test.ts`
- Modify: `packages/core/src/notes/search.ts` (uses `match.ts`), `packages/core/src/notes/repo.ts` (imports from `path.ts` and still exports what it did), `packages/core/src/transfer/export.ts` and `import.ts` (use `file.ts`), `packages/core/src/device.ts`, `apps/desktop/src/transport/handler.ts` and its caller in `main.ts`, `apps/desktop/package.json` and `pnpm-lock.yaml` (`fflate`, at core's version), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: Task 2's routes and limits; Task 3's `key.ts`, `keyfile.ts` and `@aios/core/device`, to which this task adds `matcherOf`, `snippetOf`, `plain`, `normalizePath`, `InvalidPathError`, `fileOf` and the six limits of Task 2's `vault-limits.ts`; `zipSync` and `strToU8` from `fflate`; `checkPassphrase` from `@aios/core/kdf-params` and `Keychain` from `apps/desktop/src/secrets.ts`, both Task 3's.
- Produces, in `match.ts`: `queryOf`, `START`, `STOP`, `plain`, `snippetOf` and `export function matcherOf(query: string): RegExp | undefined` (the escaped, case-insensitive expression `searchPersonal` builds today from `queryOf`), all lifted from `search.ts`, which imports them. No behaviour changes.
- Produces, in `path.ts`: `normalizePath`, `InvalidPathError` and the path length limit, moved from `repo.ts` with nothing imported from it. In `file.ts`: `fileOf` and `titleOf`, moved the same way, with the four things only `titleOf` uses (`splitFrontMatter`, `frontMatterTitle`, `truncate` and `MAX_TITLE`, `packages/core/src/transfer/import.ts:17-127`).
- Produces, in `handler.ts`: `registerHandler` returns `requestUpstream: (method: string, path: string, body?: unknown, maxBytes?: number) => Promise<{ status: number; json: unknown }>`, a closure over what it was given, its type exported as `RequestUpstream`. It builds the request with `toUpstream`, so it carries what a page's request carries in each mode, reads at most `maxBytes` of the answer (default 1 MiB) and rejects past that, and rejects when there is no upstream. `main.ts` keeps what it returns.
- Produces, in `remote.ts`:
  ```ts
  export class RemoteError extends Error { constructor(readonly code: "SIGNED_OUT" | "NOT_A_MEMBER" | "UNREACHABLE" | "BAD_ANSWER" | "VAULT_OFF" | "VAULT_FULL" | "VAULT_EXISTS" | "VAULT_MISSING" | "NOTE_EXISTS" | "NOT_FOUND" | "BUSY") }
  export class RemoteStaleError extends Error { constructor(readonly current: number) }
  export type Head = { id: string; revision: number; nonce: Buffer; ciphertext: Buffer; updatedAt: string; deleted: boolean };
  export type Remote = {
    whoAmI(): Promise<{ userId: string; email: string } | null>;   // null on 401
    state(): Promise<{ enabled: boolean; checkValue: Buffer | null; notes: number }>;
    create(checkValue: Buffer): Promise<void>;
    deleteVault(): Promise<void>;
    heads(since?: string): Promise<{ heads: Head[]; now: string }>; // every page, bounded. A deleted head is a mark: id and deleted only
    deleted(): Promise<Head[]>;                                     // GET /api/vault/deleted, every page, at most 100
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
  export class VaultLockedError extends Error {}   // the store was closed, before the call or during it
  export function openStore(remote: Remote, key: Buffer, userId: string): Promise<Store>;
  export type Store = {
    list(): { id: string; path: string; title: string; updatedAt: string; behind: boolean }[];   // by path, then id
    read(id: string): VaultNote | undefined;
    search(query: string): { id: string; path: string; title: string; snippet: string }[]; // at most 20
    save(note: { id?: string; baseRevision?: number } & PersonalPayload): Promise<VaultNote>;
    remove(id: string): Promise<void>;
    refresh(): Promise<void>;
    unopened(): number;                              // live notes with no revision that opens
    deleted(): Promise<{ id: string; path: string; title: string; deletedAt: string }[]>; // those that open, newest first; asks the server each time
    restore(id: string): Promise<VaultNote>;         // saves a new note from a deleted one's text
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
  export class PassphraseRuleError extends Error {}   // its message is the sentence checkPassphrase returned, which holds nothing typed
  export function createVaultSession(deps: { remote: Remote; keychain: Keychain; userData: string; origin: () => string | undefined; newKey?: () => Buffer }): VaultSession;
  export type VaultSession = {
    state(): Promise<VaultState>;
    begin(passphrase: string): Promise<{ recoveryKey: string }>;   // makes a key in memory only. PassphraseRuleError
    confirm(recoveryKey: string): Promise<void>;                   // posts the check value, then writes the key file. RecoveryKeyError, MistypedRecoveryKeyError (also for a well-formed key that is not the held one)
    unlock(passphrase: string): Promise<void>;                     // WrongPassphraseError, KeyNotThisVaultError
    recover(recoveryKey: string, passphrase: string): Promise<void>; // RecoveryKeyError, MistypedRecoveryKeyError, WrongRecoveryKeyError, PassphraseRuleError
    recoveryKey(passphrase: string): Promise<string>;              // unlocked only; the passphrase is checked against the key file
    changePassphrase(current: string, next: string): Promise<void>; // WrongPassphraseError, PassphraseRuleError
    exportZip(passphrase: string): Promise<Uint8Array>;            // the passphrase checked the same way
    retireKey(): void;                                             // orphan-key: moves the key file aside
    deleteVault(): Promise<void>;                                  // the server's delete, then the key file moved aside
    store(): Store;                                                // VaultLockedError when not unlocked
    lock(reason?: "asked" | "system" | "session-changed"): void;   // zero-fills the key, drops a pending begin, closes the store. Default "asked"
    locked(listener: (reason: "asked" | "session-changed" | "system") => void): void;
  };
  ```

Decisions:
- **`remote.ts` bounds everything** (call 15). An answer of heads is read with `maxBytes` of `VAULT_PAGE_BYTES` × 4/3 + 1 MiB. `heads` stops with `BAD_ANSWER` at a `next` it has seen, past 200 pages, or past `MAX_VAULT_NOTES` live heads. Deleted marks are never counted toward a refusal. Each live head is checked before it is used: a UUID id, a positive integer revision, a 12-byte nonce, a ciphertext of 17 bytes to `MAX_VAULT_CIPHERTEXT`. A deleted mark is checked for its id only, and a deleted head in a listing with no `since` is dropped. One that fails is dropped and counted, never passed to `openNote`, which throws `RangeError` on a bad id. `deleted` checks each head as a live one and stops at 100. A 401 is `SIGNED_OUT`, a 403 `NOT_A_MEMBER` or `VAULT_OFF` by its code, a failed request `UNREACHABLE`. A 409 `PERSONAL_BUSY` is `BUSY`: every vault write takes the person's lock, and the server answers this when another request holds it past the wait (`packages/core/src/keys/user-keys.ts:71`, `apps/server/src/http/errors.ts:146`). Any other status or code is `BAD_ANSWER`.
- **The session is bound to one account.** `unlock` and `recover` remember the origin and the user id. Every call that reaches the server first compares `deps.origin()` with it, and `SIGNED_OUT`, `NOT_A_MEMBER` or a different origin locks with reason `session-changed`. So a save never goes out under another person's session.
- **`state()` reads the key file as well as the server.** No vault on the server and a key file here is `orphan-key`, never `none`. A vault on the server and no key file is `needs-recovery`. With the vault off: `none` carries `enabled: false`, and every other state is as with it on, `unlocked` with `writable: false`.
- **The passphrase rule runs here, not in the page.** `begin`, `recover` and `changePassphrase` call `checkPassphrase(passphrase, email)` with the address `remote.whoAmI()` answers, before anything else, and throw `PassphraseRuleError` with its sentence. The page has no way to learn the address. `unlock` does not apply the rule.
- **A system lock.** `lock("system")` does what `lock()` does and tells the listener `system`, so the window can be kept (Task 5). The session does not know why it was asked.
- `begin` holds the new key and passphrase in memory and writes nothing. `confirm` compares the typed recovery key with the held key in constant time, posts the check value, and only after a 201 writes the key file. A 409 `VAULT_EXISTS` drops the held key, leaves state `needs-recovery`, and `confirm` throws `RemoteError("VAULT_EXISTS")`. `lock` drops a held key too.
- `unlock` and `recover` both end by comparing `checkValueOf(key, userId)` with the server's in constant time. A mismatch at `unlock` is `KeyNotThisVaultError`, and the key file is left exactly as it is. `recover` writes the key file through `writeKeyFile`, which moves an older one aside.
- `save` with no `id` makes a UUID, normalizes the path, refuses a path this store already holds, seals at revision 1 and posts. With an `id` it seals at the note's `head + 1`, so a note that is `behind` can still be saved over. It refuses with `VaultTooLargeError` before sending when the body is over 1 MiB, the sealed length is over `MAX_VAULT_CIPHERTEXT`, or the save would take the opened text past 50 MiB and does not make the total smaller. On `RemoteStaleError` it refreshes and throws `StaleInVaultError` with the newer note, when that note opens.
- **A head that does not open is not trusted.** The store asks for that note's revisions and takes the newest that opens, among the newest 20 only, marked `behind`. A note with none is counted in `unopened`. Across one open the store fetches at most 200 older revisions in all.
- `openStore` never refuses a vault for its size: what it downloads is bounded by `remote.ts`. Only `save` enforces 50 MiB.
- `refresh` asks for heads since a minute before the last `now`: a row's time is its transaction's start, so a save that began before a read and committed after it would otherwise be missed. Applying a head twice changes nothing. A deleted mark removes that note from the store. A refresh that ends in `BAD_ANSWER` is tried once more as a full listing, which carries no marks, and the store is rebuilt from it.
- **A lock in the middle of a call.** Every store method checks that the store is open when it starts, after each await and before it seals, and throws `VaultLockedError` otherwise. So nothing is sealed under a zero-filled key. A save whose request was already sent returns its result.
- `deleted` asks the server each time and keeps nothing. It opens each head with the key and lists those that open, with the head's `updatedAt` as `deletedAt`. `restore` opens the head again, and saves its path, title, tags and body as a new note with a new id. A path the store already holds gets ` (restored)` before its extension, and ` (restored 2)` after that. The deleted note stays in the list until its 30 days pass. `restore` is refused when the store is not writable. An id that is not in the deleted listing, or whose head does not open, throws `RemoteError("NOT_FOUND")`.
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
- `a vault with 5,001 deleted notes opens, and a refresh that carries 5,001 deleted marks succeeds`.
- `a refresh the server answers badly falls back to a full listing once`.
- `a deleted note is listed as recently deleted with its title, and restoring it makes a new note with the same text`.
- `restoring a note whose path is taken again adds (restored) to the path`.
- `a deleted note that opens under no key is not listed as recently deleted`.
- `restoring a note that left the deleted listing is refused as not found`.
- `a confirm the server answers VAULT_EXISTS throws it, drops the held key, writes no file and leaves needs-recovery`.
- `a passphrase that breaks the rule is refused at begin, recover and changePassphrase with the rule's sentence, and nothing is written or sent after whoAmI`.
- `lock("system") tells the listener system, zero-fills the key and empties the store`, and `lock("session-changed")` tells it that.
- `a lock while a save waits for the server lets the sent save answer, and a lock while a restore waits throws VaultLockedError and sends nothing more`: the fake remote holds its answer until the test locks.
- `a lock after begin drops the held key, and the state is none`.
- `restore is refused when the vault is off`, and `a second restore of one note makes a path ending (restored 2)`.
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
- `with the vault off a person unlocks, reads, exports, deletes a note, and cannot save or restore`.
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
- Consumes: Task 4's `createVaultSession`, its errors and `RemoteError`'s codes; the shell window's pattern in `main.ts` (`shellWindow`, the shell session's handler, `hardenSession`, `hardenWindow`); `Markdown` from `apps/web/src/markdown/Markdown.tsx`.
- Produces, in `ipc.ts`: a third channel kind, `"vault"`. `mayCall` admits a vault channel only from a frame whose URL starts `app://vault/`, in either mode. `serve` also requires, for a vault channel, that `e.sender` is the vault window's own `webContents` and `e.senderFrame` its main frame. The channels, each `vault:<name>`: `state`, `begin`, `confirm`, `unlock`, `recover`, `recovery-key`, `change-passphrase`, `lock`, `list`, `read`, `search`, `save`, `remove`, `refresh`, `deleted`, `restore`, `export`, `retire-key`, `delete-vault`, `dirty`. One event goes the other way, main process to the window: `vault:locked`, sent with the reason `system` only, since every other lock destroys the window.
- Produces, in `preload-vault.cts`: `window.aiosVault`, one method per channel, each returning the main process's answer or throwing `{ code, message }` with one of the codes in the table below (`STALE` also carries `current`, the newer `VaultNote` of `StaleInVaultError`, which the stale alert shows), and `onLocked(listener: () => void): void` for the event. `ipc.test.ts`'s preload test covers it.
- Produces, in `main.ts`: `openVault()`, the `vault` session, and its lock wiring. In `harden.ts`: `menuTemplate` gains "Vault…" under "Settings…".
- Produces, in `e2e/server.ts`: `startServer(dir, { publicPort?, env? })`, `env` merged over the fixed environment. In `e2e/connect-helpers.ts`: `start`, `browserPage`, `signedInContext` and `signInThroughBrowser`, moved out of `connect.spec.ts` unchanged. In `e2e/app.ts`: `windowAt` takes `"app://vault"`, and `openVault(app)` clicks the menu item as `openSettings` does.

Decisions:
- **The session.** Partition `vault`, with no `persist:` prefix, so nothing of the window rests on disk. `hardenSession` on it. `webRequest.onBeforeRequest` cancels every URL that does not start `app://vault/`. Its handler answers only the host `vault`, maps `/` to `vault.html`, serves only files under the vault folder with no path leaving it, and sets the policy as a response header: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`. A header carries `frame-ancestors`, which a `meta` tag cannot.
- **What the request filter does not see** (research, read in Electron's pages, not run). `webRequest` has no hook for WebRTC, a DNS prefetch or a preconnect, and a data channel asks for no permission. So the session also gets `setProxy({ proxyRules: "http://127.0.0.1:9" })`, a proxy nothing listens on, and `will-download` is refused. The window's `webContents` gets `setWebRTCIPHandlingPolicy("disable_non_proxied_udp")`. The spike decides whether these hold.
- **The folder.** Packaged, `<app>/vault`. Unpackaged, `../web/dist-vault`, as `main.ts:486-488` reads the web UI from `../web/dist`. `vite.vault.config.ts` builds `vault.html` into `apps/web/dist-vault` with `assetsInlineLimit: 0` and a relative base, and `stage.mjs` copies that folder whole to `stage/vault`.
- **The window.** Sandboxed, context-isolated, `spellcheck: false`, `devTools: false` in a packaged app, `hardenWindow`, `setContentProtection(true)` (which hides the window from capture on Windows; on current macOS, programs that capture through ScreenCaptureKit still see it, by Electron's page). Its title is "Vault", set by the main process, and a title the page sets is ignored, unlike the notes window's (`watchTitle`, `main.ts:325-330`). One vault window at a time: "Vault…" focuses the one that is open.
- **Lock** (call 20). The session's `locked` listener destroys the window. `lock()` is called when the window closes, on the page's "Lock" and at quit. `lock("session-changed")` is called at each of these, named so none is missed: `signedOut()` (`main.ts:647`), `useServer` (`:599`), a completed sign-in in the connect client's callback, the handlers of `shell:forget-server` and `shell:switch-mode` (`:1038`, `:1051`), `restore` (`:844`) and the supervisor's exit (`:259`). The page reports whether a form holds unsaved text through `vault:dirty`, with the note's path. Closing the window while dirty asks "Close without saving? Your changes to PATH will be lost." with "Close" and "Keep editing". A lock with reason `session-changed` while dirty shows, from the main process, "The vault closed because your session ended, or this app's server or mode changed. Your unsaved changes to PATH were not saved."
- **A system lock** (call 20). `powerMonitor`'s `lock-screen`, `suspend` and, on macOS, `user-did-resign-active` each call the session's `lock("system")`. The `locked` listener, for that reason only, keeps the window and sends `vault:locked`. The page then drops its list, the note it showed and its search, keeps a form that holds unsaved text out of sight, and shows "Unlock your vault" with one more line: "The vault locked because this computer was locked, went to sleep or switched to another user." After the passphrase the form is shown again as it was, still unsaved. A save from it goes through the ordinary stale check. On `vault:locked` the page first clears a shown vault recovery key and every typed passphrase, then calls `state()` and shows that state's page: the system-lock line shows only for `locked`. If a `begin` was pending the state is `none`, and the page says above "Make your vault": "The vault was not made, because this computer was locked first. The vault recovery key you were shown is no longer good. Throw away what you wrote down, and start again." A save that was already sent when the lock came answers the page with its result, and the page then marks the form saved. Which of the three events Electron 45 sends on each system is not run: the spike records what the owner's Mac sends, and Windows is in the guide's "never run".
- **The debugging switch** (call 25). At the top of `main()`, before `ready`, a packaged app writes one line to its log and calls `app.exit(1)` if `app.commandLine.hasSwitch("remote-debugging-port")` or `"remote-debugging-pipe"`.
- `vault:export` checks the passphrase, opens a save dialog in the main process and writes the zip there, mode 0600. The page never holds the file.
- **The pages** keep their place in React state. The vault code imports no router and nothing under `apps/web/src/api`. `no-network.test.ts` walks the relative imports of `src/vault/main.tsx` inside `apps/web/src` and fails if any module is `api/client.ts`, imports `react-router`, or contains `fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon` or `RTCPeerConnection`. `server.md` gets its row in Task 7.
- **The form** is the vault's own: path, title, tags (comma-separated), body, a rendered preview through `Markdown`, "Save" and "Cancel". Each error is in an element with `role="alert"` that the field names with `aria-describedby`, and focus moves to it.
- **Fields.** A passphrase field is `type="password"`. The recovery key field has `autocomplete="off"`, `spellcheck="false"` and `aria-describedby` to the "only here" sentence. It accepts paste: typing it back shows the key was captured somewhere, not that it is on paper.
- **Spike first,** in `vault.spec.ts`, against a started app in connect mode with a server that serves a page of the test's own. From that page: `window.open("app://vault/")`, `location.href = "app://vault/"`, an `iframe` of it, `fetch` of it and `window.aiosVault` each fail or are absent, and `localStorage` written in the vault window is not readable from `app://aios`. From the vault window: `fetch("https://example.com")`, a `WebSocket`, `navigator.sendBeacon`, a `link` with `rel="dns-prefetch"` and one with `rel="preconnect"`, a download, and `new RTCPeerConnection` with a STUN server and a data channel, left to gather candidates, send nothing a local TCP and UDP listener sees. The two `link` hints name a local address and so make no DNS query: for them the spike shows only that no connection opens, and no claim is made about DNS. Run it once with the proxy and the WebRTC policy taken out, and record which of these then get out: that is what shows the two lines are needed. Expected: all refused with them in. Also in the spike: emit `lock-screen` on `powerMonitor` in the started app and see the vault lock with the window kept, then lock the Mac's screen by hand once and record which events arrived. A way through is a stop: report before building the pages. A second spike: two `launch` calls on two data folders run side by side. If they cannot, the tests that need two devices launch one after the other. The spec stays as a test.
- **The pages.** Each has one `h1` that takes focus. Where a row has two texts, the second is standalone's, where there is no server operator, no organization, no owner to tell and one computer. A row with no standalone text is the same in both, or cannot show there.

  | State | Heading and text |
  |---|---|
  | `none`, enabled | "Make your vault". Connect: "Vault notes are encrypted on this computer. The server stores them and cannot read them. Nobody can recover them for you: not your organization, not its custodians." Standalone: "Vault notes are encrypted with a key kept only on this computer. The connector and anything else that reads your notes cannot open them. Nobody can recover them for you." Fields "Vault passphrase" and "Type it again", button "Continue". |
  | `none`, not enabled | "The vault is turned off". "Your organization turned the vault off on this server. You cannot make a vault here." |
  | after `begin` | "Save your vault recovery key". The key in a `code` block. "This is the only way back if you forget the vault passphrase or lose this computer. Write it down or save it somewhere only you can reach. Anyone who has it can read your vault notes. Copying it puts it on the clipboard, where other programs can read it. Clipboard history and clipboard sync can keep it or send it to your other devices." Field "Type your vault recovery key", button "Make the vault". |
  | `needs-recovery` | "Your vault needs its recovery key". "A vault already exists for your account, and this computer does not hold its key. Type the vault recovery key you saved when you made it, then choose a vault passphrase for this computer." Link "I do not have the recovery key". |
  | `orphan-key` | "This computer holds a vault key the server does not know". "The server says your account has no vault. If you deleted your vault on another computer, set the old key aside here and you can make a new one. If you did not, stop and tell an owner." Button "Set the old key aside", which moves the file aside. Standalone, which a restore of a backup made before the vault reaches: heading "This app holds a vault key its notes do not know". "This app's notes were restored from a backup made before your vault. Set the old key aside here to make a new vault." |
  | `locked` | "Unlock your vault". Field "Vault passphrase", button "Unlock", link "I forgot the vault passphrase", which leads to the recovery form. The recovery form carries the link "I do not have the recovery key" too, since a person here may have lost both. |
  | a form that takes the vault passphrase or the vault recovery key (make, unlock, recover, change, show the key, export), while its call is pending | Under its button, as `role="status"`: "This takes a few seconds." The personal-space form does the same (`apps/web/src/pages/PersonalUnlock.tsx:119`). |
  | "Type it again" differs from "Vault passphrase" | In the form, before anything is sent: "The two vault passphrases do not match. Type them again." |
  | every form that takes the passphrase or the recovery key | Under the field: "Type these only in this window, opened from the menu. No other page will ask for them." |
  | "I do not have the recovery key" | "Delete this vault". "Without the vault recovery key, or a computer where your vault is open, the notes in this vault cannot be read by anyone. Deleting it removes them from the server and lets you make a new vault. This cannot be undone." Field "Type delete my vault", button "Delete the vault". Standalone, the second sentence: "Deleting it removes them from this app and lets you make a new vault." |
  | `unlocked` | The list by path with a search field, "New note", a note's rendered view with "Edit" and "Delete", and a menu: "Recently deleted", "Show the vault recovery key", "Export", "Change vault passphrase", "Lock". |
  | "Recently deleted" | "Recently deleted". "The newest 100 notes deleted in the last 30 days, on any of your computers. Restoring one makes a new note with the same text." Each row: path, title, when it was deleted, button "Restore". None: "No deleted notes to show." Not writable: no "Restore". Standalone: "The newest 100 notes deleted in the last 30 days. Restoring one makes a new note with the same text." |
  | locked by the system | "Unlock your vault", with "The vault locked because this computer was locked, went to sleep or switched to another user." above the field. With unsaved text held: "Your unsaved changes to PATH are kept. Unlock to go on." |
  | `unlocked`, not writable | Above the list: "The vault is turned off on this server. You can still read, export and delete the vault notes you have. You cannot add or change one." No "New note" or "Edit". |
  | "Show the vault recovery key" | Asks for the vault passphrase, then shows the key with the "Save your vault recovery key" text. |
  | a stale save | An alert: "This note was changed on another computer. Your text is kept below. The newer version is beside it." Buttons "Keep mine" and "Take the newer one". "Keep mine" saves over the newer revision. |
  | a note that is `behind` | Above it: "A newer version of this note cannot be opened with your key. Something that did not hold your key changed it. This is the last version that opens. Saving it replaces the newer one." |
  | `unopened` above zero | "N notes could not be opened with this key." For one: "1 note could not be opened with this key." |
  | two notes at one path | Both listed. Beside each: "Another note has this path." |

- **The errors.** Each shows in the form it came from, and the text stays in the form.

  | Code | Text |
  |---|---|
  | `WRONG_PASSPHRASE` | "That vault passphrase does not open your vault." |
  | `PASSPHRASE_RULE` | The sentence `checkPassphrase` returns. |
  | `RECOVERY_KEY_MALFORMED` | "That is not a vault recovery key. It has 52 letters and digits and no U. Check it and type it again." Standalone adds: "Your backup key is a different key." The backup key is also 52 characters in groups of 4 (`apps/desktop/src/standalone/backup.ts:137`). |
  | `RECOVERY_KEY_MISTYPED` | "That vault recovery key has a typing mistake in it. Check each group against the key you saved and type it again." Standalone adds: "Your backup key is a different key." Also at "Make the vault", for any key that is not the one shown, where the second sentence is "Check each group against the key above and type it again." |
  | `WRONG_RECOVERY_KEY` | "That vault recovery key is well formed, but it is not this vault's. If you made a vault more than once, use the newest key you saved. Do not delete the vault until you have tried every key you kept." In standalone, after the second sentence: "Check it is not your backup key." |
  | `NOT_FOUND` | "This note was deleted on another computer, so this was not saved. Your text is still here. Copy it into a new note to keep it." Standalone: "This note was deleted, so this was not saved. Your text is still here. Copy it into a new note to keep it." |
  | `NOTE_EXISTS` | "A note with this id already exists, so this was not saved. Save again." |
  | `VAULT_MISSING` | "Your vault was deleted, on another computer or by someone using your account, so this was not saved. Copy your text somewhere safe before you close this window." Standalone: "Your vault is no longer in this app's notes, so this was not saved. Copy your text somewhere safe before you close this window." |
  | `NOT_FOUND`, at "Delete" and "Restore" | At "Delete": "This note is already gone. It was deleted on another computer." Standalone: "This note is already gone." At "Restore", in both: "This note is no longer in Recently deleted, so it was not restored." The list is read again. |
  | `INVALID_PATH` | "That path cannot be used. A path ends in .md, puts / between folders, has no empty or . part, no two dots in a row and no backslash, and is at most 1,024 bytes." |
  | `LOCKED` | No text of its own. The page calls `state()` and shows that state's page. |
  | `ERROR`, for anything else | "Something went wrong, so this was not done. Your text is still here. Try again." The main process logs the error's name and never its message. |
  | `VAULT_EXISTS` | It can only come at "Make the vault". The page moves to "Your vault needs its recovery key" and says above its text: "A vault was made for your account while you were setting this one up. The key you wrote down is not used. Type the vault recovery key of that vault." |
  | `KEY_NOT_THIS_VAULT` | "The key on this computer does not match your vault. Your vault may have been deleted and made again on another computer. Type the vault recovery key to go on." It leads to the recovery form. Standalone: "The key on this computer does not match your vault. A backup from before this vault was restored. Type the vault recovery key to go on." |
  | `BUSY` | "Your notes are busy with another change, so this was not done. Your text is still here. Try again in a moment." |
  | `PATH_TAKEN` | "Another vault note already has this path. Choose another path." |
  | `STALE` | The stale alert above. |
  | `TOO_LARGE` | "This note is too large to save, or your vault has reached 50 MiB of text. Shorten it, or delete notes you no longer need." |
  | `VAULT_FULL` | "Your vault is full: 5,000 notes or 64 MiB. Delete notes you no longer need." |
  | `VAULT_OFF` | "The vault is turned off on this server, so this was not saved." At "Restore": "The vault is turned off on this server, so this note was not restored." |
  | `UNREACHABLE` | "The server could not be reached, so this was not saved. Your text is still here. Try again when you are connected." At unlock: "The server could not be reached. The vault needs it to open. Try again when you are connected." |
  | `BAD_ANSWER` | "The server sent an answer this app does not accept, so the vault did not open. Tell an owner." Standalone: "This app could not read its own vault notes, so the vault did not open. Quit the app and open it again. If it happens again, restore from a backup." |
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
- `a screen lock locks the vault and keeps the window, and the passphrase brings back the unsaved text`: `powerMonitor.emit("lock-screen")` in the main process. While locked, the visible text holds neither another note's title nor the unsaved body. The same test emits `suspend` and, on macOS, `user-did-resign-active`, and each locks.
- `a mistyped vault recovery key says it has a typing mistake, and a well-formed key of another vault says it is not this vault's`: and after the mistyped one, the alert holds no link and no word "delete".
- `a deleted note is in Recently deleted, and Restore brings it back to the list`.
- `two vault passphrases that do not match are refused in the page, and nothing is sent`.
- `a backup key typed as the vault recovery key is told it is a different key`: in the recovery form, with a fixed backup-key string that holds a `U`, so it is refused as malformed every run.
- `saving a note another device deleted says so and keeps the text` (connect).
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
- [ ] **Step 6:** Admit `app://aios/` in `mayCall` for vault channels once and see the refusal test fail. Add `import "../api/client"` to a vault page once and see `no-network.test.ts` fail. Take the `lock` out of `signedOut()` once and see the sign-out test fail. Take the `lock-screen` listener out once and see the screen-lock test fail. Put each back. Desktop and web suites, typecheck, lint. Commit: "Show the vault in a window that ships with the app".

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
- N is written through `count` in `copy.ts:44`, so a number up to ten is a word: "You have two vault notes." One note reads "You have one vault note. It opens only in the desktop app." The number is of live notes (Task 2).
- A failed read of `/api/vault` shows nothing: the list is not held up by it.
- The page never asks for a vault note's ciphertext.
- `PRIVACY_SENTENCE` is left as it is. It is about the personal space the page opens, and stays true of it.
- The spec seeds through the API, since a running server holds its database: a person no other test uses, the `personalUser` fixture (`apps/web/e2e/fixtures.ts:61`) set up with `setUp` (`personal.spec.ts:20`), posts a check value of 32 random bytes, then two notes of random bytes. The server cannot tell them from real ones.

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
- Modify: `apps/desktop/e2e/vault.spec.ts`, `apps/desktop/e2e/backup.spec.ts`, `deploy/README.md`, `deploy/DESKTOP.md`, `deploy/KUBERNETES.md`, `deploy/RECOVERY.md`, `.claude/rules/server.md`, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`, `decisions/log.md`, this plan ("Revision after building", "For the owner, after building")

**Interfaces:**
- Consumes: `startServer` of `apps/desktop/e2e/server.ts`; the connect helpers of Task 5; `install` and `restoreFrom` of `apps/desktop/e2e/backup.spec.ts` (`:52`, `:104`), which already launches, backs up and restores; `dumpSql` from `@aios/core/testing` (`packages/core/src/testing/dump.ts:8`), which takes a `Db` and not a folder: after the server stops, open its database folder with `openDatabase` from `@aios/core` (`packages/core/src/db/connect.ts:43`, PGlite) and pass that; the server's log `server-<port>.log` in its folder (`e2e/server.ts:36`); the app's log `<userData>/logs/app.log` (`apps/desktop/src/main.ts:167`); everything built before. The unit files `standalone/backup.test.ts` and `restore.test.ts` work on made-up strings and start nothing, so the four tests below do not go there.
- Produces, in `proxy.ts`: `recordingProxy(): Promise<{ port: number; origin: string; target(port: number): void; requests: { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer }[]; close(): Promise<void> }>`, a local HTTP server that forwards every request to the port last given to `target` and keeps it. It starts first, the test server starts with `publicPort` set to its port, then `target` is called, as the front in `connect.spec.ts:528-560` does. Its origin is `http://localhost:<port>`.

Decisions:
- **The done-when test,** `the server never receives a vault key`: the app runs in connect mode against a server behind the recording proxy. It makes a vault, saves a note whose body holds a canary string, reads it, searches for it, shows the vault recovery key again, deletes a second note and restores it from "Recently deleted", is locked by an emitted `lock-screen` and unlocked, exports, changes the passphrase, locks, unlocks, quits, launches a second data folder, recovers with the vault recovery key, and last deletes the vault there. Then every recorded request (URL, each header, body) is searched for the vault key, the vault recovery key with and without hyphens, both passphrases and the canary, each as raw bytes, hex, base64 and base64url. Expected: none. The same search runs over the server's log, a dump of its database and the app's own log file.
- The app's other ways out get a recorder of the existing kind each, since they need only be searched: the address check, the sign-in exchange, the updater's requests, and `shell.openExternal`, whose one gate (`apps/desktop/src/harden.ts:18-38`) the test replaces with a list of the addresses asked for.
- **Seeded leak, once:** make `confirm` send the key in the body beside `checkValue`, in base64url (`requestUpstream` takes no headers), see the test fail, take it out. Record it in the research file.
- The mail on a vault's delete is not sent in this test: `startServer` has no mailer. The server builds that mail, and the search shows the server never got the key. Task 2's test covers its text.
- The test shows the key does not leave. For plaintext it only samples: one canary. The guide says the real argument is structural, call 1.
- **Standalone backup and restore:** `a backup taken with a vault holds the ciphertext and no vault key`, searched as above. `a restore into a new data folder asks for the vault recovery key`. `a restore on the same computer of a backup that holds the same vault opens with the passphrase as before`. `a restore on the same computer of a backup made before the vault was deleted and made again refuses the key on this computer and asks for the vault recovery key`. `a restore of a backup made before any vault existed shows the key this computer holds as one the restored notes do not know, and offers to set it aside`.
- `deploy/VAULT.md` covers:
  - What the vault protects and from whom, in connect mode and in standalone.
  - What it does not: a stolen unlocked computer; another program running as the person while the vault is open, on Windows above all; the vault recovery key on paper or on the clipboard; a passphrase or key typed into any page but the vault window; swap and sleep files on a disk that is not encrypted; a server or a session-holder that deletes notes or the vault, withholds a note, rolls one back or shows two devices different versions; a server that puts back the check value of a vault the person deleted; a hostile app update.
  - What a lock does and does not clear: the key's buffer and the window's process go, and copies the runtime made stay in the app's memory until it quits. That a system lock keeps the window, so whatever it showed can stay in its process's memory until it closes.
  - Windows, said plainly: another program of the same user can read the app's memory or replace its files, the key file's seal does not keep such a program out, and the exit on a debugging switch does not protect there. The vault passphrase is what protects the key file.
  - Screen capture: hidden on Windows, and still visible to programs that capture through ScreenCaptureKit on current macOS.
  - A vault recovery key that leaks cannot be cancelled. The remedy is to export, delete the vault, make a new one and enter the notes again. Anyone who kept the old ciphertext, a database backup included, can still open the old notes with the old key.
  - "Recently deleted": 30 days, the newest 100, and that deleted ciphertext stays on the server until the person deletes the vault or is purged.
  - That "a recovery key before the first note" and path uniqueness are the app's rules, not the server's.
  - The vault recovery key, that nobody else can recover a vault, that recovery through custodians does not cover it, and how the key differs from recovery codes and from standalone's backup key.
  - The `VAULT` setting, what turning it off does and does not delete, that an organization with retention or legal-hold duties cannot read or produce vault notes, and that turning the vault off does not make existing notes producible.
  - That changing the server's address, or switching between connect and standalone, needs the vault recovery key again, since the key file belongs to one origin and one person.
  - Limits: 5,000 notes, 50 MiB of text, 1 MiB a note. That an export is not in the audit log.
  - The mail on a vault's delete: when it is sent, what it holds, and that there is none without a mailer or in standalone.
  - The vault window's network blocks and what the spike recorded, with no claim about DNS.
  - That four check bits tell a mistyped vault recovery key from another vault's key, and that a restored note is a new note with no history.
  - That Windows builds are unsigned, and the spec ties the vault's guarantee to the signed app.
  - What was never run: Windows, a person on a second real computer, a pod.
- **The record.**
  - `server.md`: two rows. A reader of personal notes filters by tier (`packages/core/src/notes/vault-refusal.test.ts`). The vault window's code imports nothing that reaches the network (`apps/web/src/vault/no-network.test.ts`).
  - The spec: the "Owner decisions" table, whose rows for the answers of 2026-12-03 are in already and are checked against what was built; the Vault bullet of "Personal-space encryption", which must now say the guarantee holds in the app's vault window and not in its notes window; the "Binding" bullet, which says rolling a note back "fails to decrypt" and must say instead that a swap between notes fails and that a server can still answer an older revision as the newest (call 16); the tier table; "Search"; "Web UI"; "Desktop app" for the new window and channel kind; the "Phases" paragraph, which still says two plans are not written; and "Open and unverified".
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

The owner asked on 2026-12-03 for the copy he had not approved to be researched and put in this plan. A delegate read each string where it is shown, checked every clause against the code, and compared the wording with Bitwarden's account recovery and emergency access, 1Password's recovery and Emergency Kit, Proton's recovery phrase, Apple's recovery contact, GOV.UK's error-message guidance and WCAG 3.3.3. The second review read each entry in the code again and changed five of them. A third pass, the research round the owner asked for the same day, traced every state each sentence can show in, found eleven of the sixteen rows still untrue or unclear in some state, and found six states the table had missed. The tables below are that pass's. Nothing was run in a browser, and every change to what a screen reader hears is marked as not checked. **The owner answered on 2026-12-03, after a fourth pass that read each row against the code once more:** every row as it stands below, and row h refused and struck.

There are twelve open entries, not eleven: the first sentence of item 1 and items 2 to 12 of `docs/superpowers/plans/completed/2026-12-03-phase-4-recovery.md`, "Copy he did not approve". Three stay as they are (6, 10 and 12). Nine change. The three cases with no words keep their letters, and rows d to g and i are new. Row h was refused.

**Files:**
- Modify: `apps/web/src/pages/AskCustodians.tsx`, `EscrowPrompt.tsx`, `PersonalSettings.tsx`, `apps/web/src/personal.ts`, `apps/web/src/escrow.ts`, `apps/web/src/escrow.test.ts`, `apps/web/src/copy.ts`, `apps/server/src/escrow/state.ts`, `startup.ts`, `apps/server/src/http/routes/escrow.test.ts`, `apps/web/e2e/escrow.spec.ts`, `deploy/RECOVERY.md`, `docs/superpowers/plans/completed/2026-12-03-phase-4-recovery.md` (mark each entry approved, changed or refused)

**Interfaces:**
- Consumes: `personalError` and `SAID` in `apps/web/src/personal.ts:414-441`; `Replacing`, `replaceKey` and `ReplaceKeyScreen` in `AskCustodians.tsx`; `storeShares` and `setShares` in `apps/server/src/escrow/state.ts`; the `escrow` Playwright project and its seed.
- Produces: nothing other tasks use.

**Words used in every row**

One word for one thing. A sentence that breaks this is a mistake in the row.

| Thing | On the page | In code and in the guide |
|---|---|---|
| The 26 characters the person keeps, shown once | "request code", never "the code" alone | request code |
| The 16 characters the person reads out | "the code you read to the custodians" | request fingerprint |
| The key a browser makes for one request | not named. The page says "this browser holds this request" or "this browser's copy of it" | request key |
| The key that encrypts the person's notes | "your key" | data key |
| A rotation | "replace your key" | rotation |

**The twelve entries**

| # | Where, and when it shows | Recommendation | Why |
|---|---|---|---|
| 1 | `AskCustodians.tsx:250-252`, every waiting state. Today one sentence for all: "Keep using this browser, and keep the request code below. Either one is enough to finish the request. Without both, it cannot be finished." | **Change, by state.** Four states, from a pure function `keepAdvice({ code, typed, desktop })` in `apps/web/src/copy.ts`. `typed` becomes a field of the waiting step, set in `check` from `typed.current`. `desktop` is `location.protocol === "app:"`, as `apps/web/src/passkey.ts:10` tells the desktop window from a browser. `window.aiosDesktop` would not do: its preload is attached in standalone only (`apps/desktop/src/main.ts:440-443`). **Browser, request code on screen:** "Keep using this browser, and keep the request code below. Either one is enough to finish the request. With neither, you have to start a new request." **Browser, after a reload, key still stored:** "Keep using this browser, or keep the request code you were shown when you started. Either one is enough to finish the request. With neither, you have to start a new request." **A request code typed here (browser or app):** "Keep the request code you typed. This page needs it again if you leave or reload it." **Desktop window, no request code typed:** "Keep the request code below. This app needs it again after it quits.", or, when the request code is no longer on screen, "Keep the request code you were shown when you started. This app needs it again after it quits." | The request code shows only on the screen that opened the request (`AskCustodians.tsx:254`), so after a reload "below" points at nothing. A typed request code is never stored (`apps/web/src/crypto/request-key.ts:53-63`), so "either one is enough" is false there. The desktop window's storage lasts only while the app runs (`apps/web/src/crypto/request-key.ts:8-9`, `deploy/RECOVERY.md:210`), so "keep using this browser" fails after a quit. In the typed state the only code on screen is the one read to the custodians, so "the request code" alone points at the wrong one. |
| 1b | Same place, the owner's own last sentence, "Without both, it cannot be finished." | **Change.** "With neither, you have to start a new request." It is the last sentence of the first two states of entry 1. | "Without both" can be read as "you need both". The guide says "With neither" (`deploy/RECOVERY.md:210`). The old sentence gave no next step. His own wording, so his call. |
| 2 | `:257-261`, once: "Your request code: CODE" and "Keep it somewhere only you can reach. It is not sent to the server and cannot be shown again." | **Change, small.** "Write it down or save it somewhere only you can reach. It is not sent to the server and cannot be shown again." Entry 1 already says how long to keep it. **Markup:** the two paragraphs go in one `<div role="group" aria-label="Request code" tabIndex={-1} ref={focusOnMount}>`, so focus lands on the request code when it appears. Not checked in a rendered page. | Every clause is true. Pressing "Ask the custodians" removes the button that had focus (`:193`), and the request code sits in no live region, so a screen-reader user may never hear a code that cannot be shown again. |
| 3 | `apps/web/src/escrow.ts:199-201` and `AskCustodians.tsx:206-243`, when this browser holds no request key for the open request: an alert that ends "Start a new request.", that button, then the request-code form. | **Change the order and these strings.** Alert: "This browser does not hold this request. It was started in another browser, or this browser's storage was cleared." In the desktop window: "This app does not hold this request. It was started somewhere else, or the app has quit since." Then the form, with its sentence unchanged: "If you kept the request code, type it to finish this request here." The form's button becomes "Use the request code" (today "Use the code", `:211`, `escrow.spec.ts:715`). Then: "If you do not have the request code, start a new request. Any custodian who already answered will have to answer again." and the button "Start a new request". Last: "If you did not start a request, unlock with your passphrase and tell an owner." A request code that is not well formed or does not match: "That request code does not match this request. Type it again." | Today the alert says to start again before the request code is offered, and a new request cancels the old one and deletes its answers (`deploy/RECOVERY.md:211`). A mistyped request code shows "The recovery code is not valid" (`AskCustodians.tsx:220-224`, `escrow.spec.ts:39`), which names the wrong code. The page catches `MalformedRecoveryCodeError` at both places. The class's own message stays, for the recovery-code unlock. The form empties its field on submit (`PersonalUnlock.tsx:99`), so "Check it" asks for what the person can no longer see. The alert shows on every visit to the unlock page while a request opened elsewhere is live (`AskCustodians.tsx:126-128`), one opened by someone else included, and a passphrase unlock cancels it (`deploy/RECOVERY.md:212`). |
| 4 | `:34-35`, when the server's request key differs from this browser's: "This request does not match the key this browser made. Do not read any code to the custodians. Start a new request, and tell an owner." | **Change.** "This request does not match this browser's copy of it, so the code you read to the custodians is not shown. Start a new request, which cancels this one. If you already spoke to the custodians, tell them not to answer the old one. Tell an owner." | The old sentence leaves out the custodians, who may already hold the code. The first proposal put them before the page's own button, though a new request already cancels the old one (`deploy/RECOVERY.md:211`). "Key" is kept for the person's own key, and "code" alone meant two things (`:230` and `:35`). The known false alarm stands (`deploy/RECOVERY.md:409`). |
| 5 | `:381`, after a recovery when the rotation fails: "Your personal space is open with your new passphrase, but your key was not replaced. Replace it in your personal settings, so the shares the custodians used stop working." | **Change, by what `GET /api/personal/status` says after the failure.** `replaceKey` reads it once and puts `open: true`, `false` or `null` on the `unrotated` step, from the status's `unlocked` field (`personal.ts:35`). **Unlocked:** "Your personal space is open with your new passphrase, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock with your passphrase. You can also replace it in your personal settings, so the shares the custodians used stop working." Button "Continue". **Locked:** "Your new passphrase is saved, but your personal space is locked and your key may not have been replaced. Unlock again. If your key was not replaced, you will be asked then." Button "Unlock". **The read failed:** "Your key may not have been replaced, and this page could not check whether your personal space is open. Continue, and unlock again if you are asked." Button "Continue". **Markup:** one `<div role="alert">` holds this sentence first and the error text second. The error paragraph loses its own role. Not checked in a rendered page. | A rotation whose answer was lost may have committed (`personal.ts:346-361`), so "was not replaced" can be false. A committed rotation locks every session (`apps/server/src/http/routes/personal.ts:422`), so "is open" can be false too, and `CustodiansFinish` passes no fallback that could tell (`AskCustodians.tsx:418`). A recovery-code unlock does not ask again (`deploy/RECOVERY.md:344`), so "the next time you unlock" needs "with your passphrase". Today the raw error is the alert (`:375-377`) and the explanation is a plain paragraph, and the heading keeps its key, so a screen reader speaks only the error. |
| 6 | `:336`, heading "Replace your key" where the rotation runs after a recovery | **Keep.** | It is the settings page's own heading and the guide's term. |
| 7 | `:352-371`, the confirm step of a rotation: "Continue makes new shares for these custodians and deletes the old ones." | **Change here only.** "Continue replaces your key and makes new shares for these custodians. The old shares and your old recovery codes stop working." When the step shows because the custodians changed, this goes first: "The custodians changed, so your key has not been replaced yet. Read who they are now, then continue." The `confirm` step gains `changed: true` for that. The prompt keeps the original (`EscrowPrompt.tsx:85-86`). **Markup:** the heading's key becomes `confirm-<listHash>` on this step, so focus returns to it each time the step shows. Not checked in a rendered page. | Here Continue also makes a new key and eight new recovery codes (`personal.ts:317-335`), and the person is not told the old codes stop working. After a changed list (`AskCustodians.tsx:303-305`) nothing says why the list is shown again, and the step replaces the "rotating" status with no focus move. |
| 8 | `:340-343`, above a rotation a completed request leaves due: "A recovery of your personal space through the custodians was completed, and your key has not been replaced since. It is replaced now, before your personal space opens, so the shares the custodians used stop working." | **Change.** "Enough custodians answered a recovery request for your personal space, and your key has not been replaced since. It has to be replaced now, so the shares the custodians used stop working." | A request also closes as completed when the person unlocks with their own passphrase after enough answers, and that person recovered nothing. On that same path the unlock is sent before the rotation is found due (`PersonalUnlock.tsx:335-338`), so "before your personal space opens" is false. "It is replaced now" stood above a "Continue" button. |
| 9 | `:380`, when that rotation fails: "Your personal space is open, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings…" | **Change, by the status read of entry 5.** **Unlocked:** "Your personal space is open, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock with your passphrase. You can also replace it in your personal settings, so the shares the custodians used stop working." Button "Continue". **Locked:** "Your personal space is locked, and your key may not have been replaced. Unlock again. If your key was not replaced, you will be asked then." Button "Unlock". **The read failed:** entry 5's third sentence. Markup as entry 5. | As entry 5. `replaceKey` shows "is open" even when the fallback unlock threw (`:307-311`). The fallback alone cannot tell: on the path of entry 8 the space was already open before the rotation ran. |
| 10 | `apps/server/src/escrow/startup.ts:27`, a refused start: "RECOVERY_CUSTODIANS entry <n> names no user. Correct its user id, or take the entry out if that person's account was deleted." | **Keep.** | It says what happened and what to do. It names the first bad entry only. |
| 11 | `startup.ts:95` and `:98`, log lines: "escrow: custodian <n> in RECOVERY_CUSTODIANS names no user" and "… matches no key" | **Change both.** "escrow: RECOVERY_CUSTODIANS entry <n> names no user. Correct or remove it before you turn escrow on." and "escrow: RECOVERY_CUSTODIANS entry <n> matches no key. Correct its fingerprint, or have that person make a key, then restart." | Entry 10 says "entry" and these say "custodian". The first line is reached only under `codes` (`startup.ts:25-29`). The second is logged in both modes (`:97-98`), so "before you turn escrow on" would be false under `escrow`, and the guide gives a second cause, a key not made yet (`deploy/RECOVERY.md:152`). |
| 12 | `apps/web/src/pages/Audit.tsx:76`, the recovery rows: "request <id>" | **Keep.** | It fits the page's other field labels. |

**The three cases with no words today**

One cause is shared: `personalError` passes the server's own message through for a code it does not list (`personal.ts:437-440`). The base fix is two entries in `SAID`, for any surface that does not say something better:

- `ESCROW_LIST_CHANGED`: "The custodians changed, so nothing was saved. Reload this page to see who they are now, then try again."
- `ESCROW_NOT_ACTIVE`: "Recovery through custodians is not active for you right now, so nothing was saved."

Both are true wherever the code is thrown: each route refuses inside one transaction.

| Case | Today | Recommendation | Change |
|---|---|---|---|
| a. A Join or Continue when the custodians changed | On the settings page the form remounts on the new list and drops its error (`PersonalSettings.tsx:134`, `:146`). At the prompt the new names show with no word (`EscrowPrompt.tsx:54-59`) | Settings, and the prompt for a person who has not joined: "The custodians changed, so you have not joined. Read who they are now, then join." The prompt for a person who already joined: "The custodians changed, so no new shares were made. Read who they are now, then continue." | In `RecoverySection`, catch `ESCROW_LIST_CHANGED` and keep the message in state outside the `KeyForm`, as `role="alert"`, cleared on the next submit. At the prompt, show it as `role="alert"`, the first paragraph under the heading, chosen by `accepted`. It is an alert and not a status because the heading takes focus in the same render (`EscrowPrompt.tsx:69`). Not checked in a rendered page. |
| b. A Join or Continue when escrow is no longer active for the person | The prompt swallows the answer and unlocks (`EscrowPrompt.tsx:60-62`). A changed list whose new view is not active falls through the same way (`:56`). On the settings page the form is gone after the reload (`PersonalSettings.tsx:132`) | Prompt, not yet joined: "Recovery through custodians is not active for you right now, so you have not joined. Only your passphrase and your recovery codes open your notes. You will be asked again when it is active." Prompt, already joined: "Recovery through custodians is not active for you right now, so no new shares were made. You will be asked again when it is active." Settings, mode still `escrow`: "Recovery through custodians is not active for you right now, so you have not joined. Only your passphrase and your recovery codes open your notes. You can join here when it is active." Settings, mode now `codes`: "Recovery through custodians was turned off, so you have not joined." | At the prompt, set a state and stay, for both ways in. Show the message as `role="alert"`, since the pressed button is gone, with one "Continue" button that unlocks and is disabled while busy. On the settings page, the same state as case a, chosen by the reloaded view's `mode`. "You will be asked again" is false on the settings page for a person who refused: `asksToJoin` leaves them out (`EscrowPrompt.tsx:17-18`), and that form is how they join (`deploy/RECOVERY.md:175`). |
| c. A custodian banned or made an administrator between the route's read of the custodians and the database's own check, in a set-up, a join or a rotation | The database refuses the shares, and the route answers 404 "Not found" (`apps/server/src/http/errors.ts:159`, `:219-221`) | The list-changed sentence of each surface: case a's on a join, set-up's existing "The custodians changed while you were setting up. Read who they are now, then set up again.", entry 7's first sentence after a recovery, row g's on the settings page | In `storeShares` (`apps/server/src/escrow/state.ts:300`), catch `EscrowNotAllowedError` around `setShares` only and throw the existing 409 `ESCROW_LIST_CHANGED`. The database raises the same error for a person with no key and for a bad threshold or count (`packages/core/src/db/migrations/0009_escrow.ts:79-91`). The routes rule those out first: set-up saves the key before it (`routes/personal.ts:349`), join and rotation confirm it, and `storeShares` checks the count (`state.ts:273-285`). The database's test of a custodian matches the app's (`0009_escrow.ts:23-30`, `state.ts:124-131`), so a refusal that repeats with an unchanged list was not found. |

**Five states the first table missed** (row h, a refused join's share count, was refused by the owner: an honest page cannot reach it)

| Row | Where, and what shows today | Recommendation | Smallest change |
|---|---|---|---|
| d. A waiting request that expires, is cancelled or is finished elsewhere | `AskCustodians.tsx:120-122` and `:216-218`. The page drops to the "Ask the custodians" button with no word | "This request has ended. It expired, was cancelled, or was finished in another browser. Ask again if you still need to." as `role="status"` above the button | The `idle` step gains `ended: true` when `check` or the request-code form finds no open request and the step before was `waiting` or `missing`. |
| e. The first read of the open request fails | `:147-149`. The error shows as an alert, the step stays `loading`, and nothing can be pressed | No new sentence. The error as today, then a button "Try again", the label the unlock page uses (`PersonalUnlock.tsx:432`) | Show the button while the step is `loading` and an error is set. It clears the error and calls `check`. `check` also clears the error when it succeeds, so one failed poll does not leave its alert up. |
| f. "Ask the custodians" refused | `:176`. The server's own text: "Too few custodians hold a share of your key to recover it" (`routes/escrow.ts:182`) and "Too many tries today. Try again tomorrow." (`packages/core/src/keys/escrow.ts:23`) | Too few: the existing `TOO_FEW`, "Too few of your custodians remain. Until you open your notes and make new shares, only your passphrase and your recovery codes open them." Too many: "Three requests were started in the last 24 hours. You can start another 24 hours after the first of them." | `personalError` returns `TOO_FEW` for the code `ESCROW_TOO_FEW` in a branch of its own, as it does `UNSUPPORTED` (`personal.ts:428`), and not as an entry of `SAID`: `copy.ts`, `escrow.ts` and `personal.ts` import each other, so a value of `copy.ts` read while `personal.ts` loads can be unset. The second is caught in `ask` only, by status 429, because the code `TOO_MANY_REQUESTS` is shared with other limits. The rule is three requests in 24 hours, answered 429 (`packages/core/src/db/migrations/0009_escrow.ts:247-248`, `apps/server/src/http/errors.ts:155`). |
| g. "Replace your key" on the settings page, refused | `PersonalSettings.tsx:249-252`. The server's own text: "The custodians changed. Load the list again." with nothing to load, "Escrow is in use here: send a share for each custodian" when the view did not load (`routes/personal.ts:266`), or "Escrow is not in use" | List changed: "The custodians changed, so your key was not replaced. Read who they are above, then try again." No current view (`ESCROW_REQUIRED`, which the server also answers for a view that loaded and went stale, `routes/personal.ts:307-309`): "This page did not have the current custodians, so your key was not replaced. Reload this page, then try again." Shares sent by a person who has not joined (`ESCROW_NOT_JOINED`, `routes/personal.ts:298-302`): "This page is out of date, so your key was not replaced. Reload it, then try again." Not active: "Recovery through custodians is not active for you right now, so your key was not replaced. If you replace your key now, the shares the custodians hold are deleted." | A class `Said extends Error` in `personal.ts`, whose message `personalError` returns. The section's `make` catches the four codes and throws `new Said(sentence)`. The reload it already runs brings the new list. The last sentence is true because a rotation with no shares, while escrow is not active for the person, deletes them (`deploy/RECOVERY.md:303`). |
| i. The confirm step shown for a view that is not active | `AskCustodians.tsx:303-305`. After a changed list, the new view is shown without a test that it still carries shares. The step can list nobody, say Continue "makes new shares for these custodians", and then delete the shares | **A guard, then a sentence.** When `carriesShares(next)` is false, the step shows no list and says: "Recovery through custodians is not active for you right now. Continue replaces your key and deletes the shares the custodians hold. Your old recovery codes stop working." | In `replaceKey`, pass `changed: true` only when `carriesShares(next)`. `ReplaceKeyScreen` picks the sentence and hides the list by `carriesShares(step.view)`. |

**Guide lines that change with these rows:** `deploy/RECOVERY.md` 68 and 155 (entry 11's first line), 152 (its second), 205 and 216 (entry 7), 210 (entries 1 and 1b), 213 (entry 4), 215 (entry 5), 216 (entries 8 and 9). Line 154 quotes entry 10 and stays.

Tests, one per row built. Browser tests go in `apps/web/e2e/escrow.spec.ts` unless named. The constants at `escrow.spec.ts:28-47` and the assertions at `:886-888` and `:1062-1064` hold the present strings and change with their rows.

- (1, 1b) In `apps/web/src/escrow.test.ts`: `keepAdvice gives each of its states its own sentence`. Asserts the exact string for each of the five inputs of entry 1, and that the typed and desktop strings do not contain "Either one is enough".
- (1) `after a reload the waiting page says the request code was shown when the request started`. Asserts the second sentence of entry 1 is visible and the word "below" is not in the paragraph.
- (2) `the request code takes focus when it is shown`. Asserts the focused element is the group named "Request code" and holds the two sentences of entry 2.
- (3) `a browser that holds no request offers the request code before a new request, and a mistyped one is named as a request code`. Asserts the order alert, field "Request code" with its button "Use the request code", button "Start a new request". Asserts "That request code does not match this request. Type it again." after a bad code, and that "The recovery code is not valid" is not on the page.
- (3) `a recovery code that is not well formed still says the recovery code is not valid at unlock`. The message that must not change.
- (4) Change `the code read to the custodians comes from this browser's key` (`:771`). Asserts entry 4's sentence, and that no request fingerprint is on the page.
- (5) Change `a rotation that fails after the custodians answered says the shares still work` (`:804`). With the rotation answered 409, asserts the unlocked sentence inside the element with `role="alert"`, before the error text.
- (5) `a rotation whose answer is lost after it committed says the space is locked`. The route lets the rotation through and answers the page 502, and the unlock that follows is answered 502. Asserts the locked sentence and a button "Unlock" that leads to "Unlock your personal space".
- (7) `a rotation's confirm step says the old recovery codes stop working`. Asserts entry 7's sentence. With the list changed in the test, also asserts "The custodians changed, so your key has not been replaced yet. Read who they are now, then continue." and that the heading has focus.
- (8) `a person who unlocked with their own passphrase after two answers is not told a recovery was completed`. Asserts entry 8's sentence, and that "was completed" and "before your personal space opens" are not on the page.
- (9) Change `a recovery whose tab closed before the rotation demands it at the next unlock` (`:832`). Asserts entry 9's unlocked sentence. `when the due rotation and the unlock both fail the page says the space is locked` asserts the locked sentence and the "Unlock" button.
- (11) In `apps/server/src/http/routes/escrow.test.ts`: change `a start under codes with an unknown user id runs, and logs the entry by its place` to the new first line. Add `a start under escrow with a fingerprint that matches no key logs the entry and what to do`, which asserts the second line exactly. No test reads that line today (`deploy/RECOVERY.md:152`).
- (a) `a join from the settings after the custodians changed says so and shows the new names`. Asserts the alert and the new names. `a Continue at the prompt after the custodians changed says no new shares were made` asserts the second sentence for a person who joined, and that "changed again" is not on the page.
- (b) `a join at the prompt when escrow is no longer active says the person has not joined, and Continue opens the space`. `a person who refused and joins from the settings when escrow is not active is told they can join here` asserts "You can join here when it is active." and that "You will be asked again" is not on the page.
- (c) In `routes/escrow.test.ts`: `shares refused by the database for a custodian who stopped being current after the route read the list answer as a changed list`. The seam is the auth adapter, not `namedPeople`: `namedPeople` reads `(await deps.auth.$context).adapter.findMany` (`state.ts:92-101`), and the kit already reaches that adapter as `(await kit.auth.$context).adapter` (`escrow.test.ts:480`). The test spies on `adapter.findMany`, and acts only on the call whose first `where` has the operator `in`, which is `namedPeople`'s: an earlier read of `member` in the same request would otherwise change the list before the route hashed it, and the test would pass through the hash path. On the first call for model `member` it awaits the real rows, then raises one custodian to `admin` with `adapter.update`, as `:480-484` does, and returns the rows it read. The route then holds a list the database no longer agrees with. Asserts `[409, "ESCROW_LIST_CHANGED"]` from `POST /api/personal/escrow/join`, that the person's view then shows no shares, and that the next view leaves that custodian out. A change made before the request passes today and proves nothing. `kit.auth` is `kit.deps.auth` and `$context` is one promise, so the spy is seen (`apps/server/src/testing/kit.ts:232-256`, read in the plan's review).
- (d) Change `an expired request leaves the page offering to ask again` (`:1081`). Asserts row d's sentence in a `role="status"` above the button.
- (e) `a failed first read of the open request offers Try again`. The route answers 502 once. Asserts the button, and after a press the waiting page with no alert.
- (f) `a fourth request in a day is refused in the page's own words`. The route answers 429. Asserts row f's second sentence. In `apps/web/src/escrow.test.ts`: `personalError says too few custodians remain for ESCROW_TOO_FEW`.
- (g) `Replace your key on the settings page after the custodians changed says the key was not replaced`. Asserts row g's first sentence and that "Load the list again" is not on the page.
- (base) In `apps/web/src/escrow.test.ts`: `personalError has its own words for each escrow code`. Asserts the sentences for `ESCROW_LIST_CHANGED` and `ESCROW_NOT_ACTIVE`.
- (i) `after a recovery, a list that changed to one that is not active shows no custodians and says the shares are deleted`. The rotation is answered 409 `ESCROW_LIST_CHANGED` and the view that follows has `active: false`. Asserts row i's sentence and that the list named "Custodians" is absent.

- [ ] **Step 1:** Read the rows as they stand. The owner's answers are in them, and row h is struck.
- [ ] **Step 2:** Write the tests for the rows left. Run `pnpm --filter @aios/web e2e -- e2e/escrow.spec.ts` and the server file. Expected: each fails on the old sentence or the old status.
- [ ] **Step 3:** Change the copy and the behaviours of the rows built. Tests pass.
- [ ] **Step 4:** Update `deploy/RECOVERY.md` where it quotes a changed sentence (lines 68, 152, 155 and 205 to 216 today; line 154 quotes entry 10, which is kept), and mark each entry in the recovery plan approved, changed or refused, with the date. Whole web and server suites, typecheck, lint. Commit: "Say what is true on the recovery pages".

---

## For the owner

**Answered on 2026-12-03,** after the research round. Each is recorded in the call it names.

| Item | Answer |
|---|---|
| 1. What the server holds about the vault key (call 6) | The check value, with the plan's claim about a swapping server corrected |
| 2. The vault recovery key is the vault key itself (call 5) | Kept, with a four-bit check in the key's last character |
| 3. Showing the vault recovery key again (call 8) | Kept: after the vault passphrase |
| 4. Deleting a vault and starting again (call 17) | Kept, and the person is mailed |
| 5. A session-holder can delete and cannot read (call 23) | Kept, with "Recently deleted" for notes |
| 6. With the vault off, people keep unlock, read, export and delete (call 18) | Kept |
| 7. Left out of this build | A lock when the screen locks, the computer sleeps or the user switches is in (call 20). Still out: moving a key between computers, replacing a vault key, noticing a rollback, import, an idle timer |
| 9. The exit on a debugging switch, and the two packages (calls 25, 4, 21) | Kept, with what the exit does not do on Windows stated |
| 10. Task 8 in this pull request (call 29) | Here, as he asked when he asked for the plan |
| Build | A subagent per task |

**Approved on 2026-12-03,** after a research round on these three that changed the mail, ten of the vault window's rows and seven of Task 8's:

1. **Task 8.** Every row as it now stands: entries 1 to 12 and 1b, cases a to c, rows d to g and i, and the two base sentences. Row h refused.
2. **The mail a person gets when their vault is deleted** (Task 2, "Decisions"): its subject and its text, as they now stand.
3. **The vault window's new sentences** (Task 5): "Recently deleted", the system lock, a vault not made because the computer locked first, the errors `RECOVERY_KEY_MISTYPED`, `WRONG_RECOVERY_KEY`, `NOT_FOUND`, `NOTE_EXISTS`, `VAULT_MISSING`, `INVALID_PATH` and `ERROR`, and standalone's wording where a row now has one. All approved as they now stand, with the window's other pages. Two sentences were written after that approval, in the review that followed it, and are his to strike: the `BUSY` error's text, and the dialog on a vault closed with unsaved text.

**For a later decision, not this plan:**

- Serving the whole web UI from the app in connect mode (call 3), which would also protect the personal-space passphrase from a hostile server.
- A position on legal hold and retention for departed members' notes (call 27).
- From the research round, each left out here: import into the vault, which is the workable remedy for a leaked vault recovery key ahead of key rotation. A key derived from the vault key that signs note writes and deletes. Running the unlocked vault in its own process, which is the only way a lock clears the opened notes from memory. Passing the passphrase as bytes and not as text. A higher Argon2id cost for the key file, which matters most on Windows. The fuse `grantFileProtocolExtraPrivileges`, and moving the Electron pin from 45.5.0 to the current 45 release.

## Out of scope

- A second device joining through a relay with a compared code. Vault key rotation. Rollback detection. Import into the vault. An idle timer. An on-disk index or cache. A delay or an undo on deleting a whole vault.
- Vault notes in a browser, through the connector, or to the assistant, by the owner's decisions.
- Escrow for the vault. Never.
- A device key that signs vault requests.
- The move to the asynchronous `safeStorage` functions, which waits for the app's move to Electron 46.
- Windows runs by a person. The plan's tests run where the desktop tests run today.
- The proxy cutting the end of a slow download at a stop of the compose stack, which is open in `deploy/README.md` and unrelated to the vault.

## Revision after building (2026-12-03)

Tasks 1 to 6 and 8 are built and committed on branch `phase-4-vault`, and Task 7 wrote the proof, the guide and this record. The text above is the plan as written and is not changed. The built code is the authority: where a line here and the code differ, the code is right. What was run and what was not is in `deploy/VAULT.md`, "What was run, and what was not", and in the spec's "Open and unverified".

How it stands:

- **Committed:** `90cf89b` Task 1, `d9fa7cc` Task 2, `53847c0` Task 3, `a76854f` Task 4, `807830d` Task 5, `5874fec` Task 6, `95330be` Task 8. **Task 7 is in the working tree, uncommitted.**
- **Merged.** PR 37 merged as `be85849`. At its head, `d5f1764`, jobs `check` and `browser` passed in run 47266938653, and the desktop tests on macOS and Windows in run 47266938680.
- **Every count here is from a local run** on one Apple Silicon Mac against the test PostgreSQL container, at the working tree of 2026-12-03 with Task 7 in it: core 656 passed and 3 skipped, server 1,579 passed and 16 skipped (a first run timed out once at 5 s in `escrow.test.ts`, on PostgreSQL, and that file passed alone and in the run after), web unit 137 passed and 5 skipped, web browser 149 passed and 17 skipped, desktop unit 292 passed, desktop end-to-end 106 passed, the debugging-switch test among them, against the `package:dir` build left from Task 5. Typecheck and lint clean, and `deploy/chart/check.mjs` printed `chart ok`.

Departures from the plan, by task:

- **Task 2. A listing with `since` is inclusive (`>=`).** PGlite gave two transactions one timestamp and a save was missed with `>`. A change in the same tick now comes again, and applying a head twice changes nothing (call 14's refresh). In `packages/core/src/notes/vault.ts`, `vaultHeads`.
- **Task 2. The audit page shows no data for a `vault.*` row,** so a vault's delete shows no count of notes there. The row still stores the count. In `apps/web/src/pages/Audit.tsx`.
- **Task 3. A retired key file's name replaces `:` with `-`,** since Windows refuses `:` in a file name, and gets `-1`, `-2` when that name exists, so two retirements in one millisecond keep both. The interface said `<path>.old-<ISO time>`. In `apps/desktop/src/vault/keyfile.ts`, `retireKeyFile`.
- **Task 3. A wrap below the Argon2id floor throws `RangeError`,** not `WrongPassphraseError`: the settings are wrong, not the passphrase. In `apps/desktop/src/vault/key.ts`, `unwrapKey`.
- **Task 4. A page of heads is read up to (8 MiB + 2.5 MiB) as base64, plus 1 MiB.** The plan's bound, 8 MiB × 4/3 + 1 MiB, was too small: the server ends a page at the head that reaches 8 MiB, so one more of the largest size can follow. In `apps/desktop/src/vault/remote.ts`, `PAGE_ANSWER`.
- **Task 4. `Remote.heads()` also returns `dropped`,** the live heads that failed their check, which the plan's type did not carry.
- **Task 4. `unlock` and `recover` throw `VaultLockedError`** when the vault's state moved since the page read it, so a page acting on a stale state redraws.
- **Task 4. The 5,000-note spike ran under Electron's Node against the real routes, not in a started app:** 802 ms, about 49 MiB of heap (research record, "Vault plan, Task 4"). In a started app's main process it was not run.
- **Task 5. A streamed request body with no length is sent chunked over the socket** (`apps/desktop/src/transport/socket.ts`). Unframed, the server read a DELETE's body as a second request, so deleting a vault failed in standalone.
- **Task 5. The sender check of a vault channel is `admits()` in `apps/desktop/src/ipc.ts`,** beside `mayCall`, not inline in `serve`.
- **Task 5. A new note with no path yet is named "a new note"** in the two dialogs that name a path: closing with unsaved text, and a session that ended under it.
- **Task 5. The stale alert shows the newer version below the form, not beside it.** The form and the newer version sit in one plain block with no layout of their own. The approved sentence still says "The newer version is beside it." (see "For the owner, after building").
- **Task 5. With the proxy and the WebRTC policy both taken out, the STUN requests got out.** Which of the two alone stops them was not run. Locking the Mac's screen by hand was not run either (research record, "Vault plan, Task 5").
- **Task 6. The desktop wording for one note is the builder's:** "You have one vault note. Open it from the menu: Vault." The plan gave the browser's one-note sentence only.
- **Task 7. The leak search lives in `apps/desktop/e2e/proxy.ts`** beside the proxy (`formsOf`, `leaksIn`), since the plan named no file for it and `backup.spec.ts` uses it too. It searches base64 and base64url at each of the three byte alignments, so a value inside a longer encoded field is found, and has a check of its own: `the leak search finds a value at each byte alignment, and nothing in noise`.
- **Task 7. The database is dumped twice in the proof,** once while it holds the vault and once after the delete, since deleting the vault removes its rows. The server is stopped and started for the first dump.
- **Task 7. Five standalone backup and restore tests, not four.** The plan's Decisions list five; the Interfaces line says four.
- **Task 7. `backup.spec.ts` carries its own short vault steps** (make, unlock, recover), since a spec file cannot import another spec's helpers without running its tests twice. A restore into a new data folder writes `notesMade: true` into its `settings.json`, as a computer whose notes are gone has, to reach "No notes on this computer".
- **Task 7. The proxy's count includes the test's own browser:** 79 requests, 64 from the app. Every one is searched.
- **Task 8. `PersonalUnlock.tsx` got one line outside the task's file list,** so the "Unlock" button of entries 5 and 9's locked state shows the unlock form. Row 2's `div role="group"` carries a `biome-ignore`. Not covered by a test: entry 5's "could not check" sentence, and row g's `ESCROW_REQUIRED`, `ESCROW_NOT_JOINED` and `ESCROW_NOT_ACTIVE` sentences. No screen reader was run.

## For the owner, after building

The answers of "For the owner" are each built as written. Five things are his.

1. **Two sentences written after his approval are his to strike:** the `BUSY` error, "Your notes are busy with another change, so this was not done. Your text is still here. Try again in a moment.", and the dialog on a vault closed with unsaved text, "The vault closed because your session ended, or this app's server or mode changed. Your unsaved changes to PATH were not saved." Where no path was typed yet, PATH reads "a new note", there and in "Your changes to PATH will be lost." (Task 5, above).
2. **Labels and headings the plan gave no text for, chosen by the builder** (in `apps/web/src/vault/pages.tsx`): the unlocked page's heading "Vault"; the button and heading "New note"; the form's labels Path, Title, Tags and Body; the search field "Search"; "New vault passphrase" on the change form; the recovery form reached from "I forgot the vault passphrase", which keeps the heading "Unlock your vault", and its button, "Continue", on that page and on "Your vault needs its recovery key". The recovery form and the "Delete this vault" page have no way back: the person closes the window. The desktop's one-note line in the web UI is also the builder's (Task 6, above).
3. **The stale alert says the newer version is "beside" the person's text, and the page shows it below.** Either the sentence's last words change to "below it" or the page gets a side-by-side layout. The sentence was approved as it is, so it is his call.
4. **Things only he can run:** lock the Mac's screen once with the vault window open and see which of the three listeners ran; one install on Windows; one vault made in a packaged build.
5. **The push, the pull request and the CI runs** wait for his word. The record says "CI run id: pending" until then.

## Answered on 2026-12-04

The owner's answers to "For the owner, after building", built on branch `vault-wording`:

1. **`BUSY`.** At a save: "Another change to your notes had not finished, so this was not done. Your text is still here. Try again in a moment." Elsewhere without "Your text is still here." (answer 10).
2. **The dialog on a session that ended under unsaved text.** The message stays. The detail is "Your changes to PATH were not saved." The page's own "Your unsaved changes to PATH are kept. Unlock to go on." is unchanged.
3. **A note with no path yet** is "a new note" in the two dialogs. Kept.
4. **Headings** as built. Kept.
5. **Labels** as built, but the note form's "Tags" is "Tags, separated by commas".
6. **The recovery form reached from "I forgot the vault passphrase"** and from a key that does not match the vault has the heading "Open your vault with its recovery key" and, under it and under any alert, "Type the vault recovery key you saved when you made your vault, then choose a new vault passphrase for this computer." The `needs-recovery` page keeps its own.
7. **A link "Back"** on that recovery form and on "Delete this vault" reads the vault's state again and shows its page. Not on the `needs-recovery` page's form.
8. **The stale alert** is "This note was changed on another computer. Your text is below. The newer version is under it." The layout is unchanged.
9. **The desktop's one-note line,** "You have one vault note. Open it from the menu: Vault.", is kept.
10. **Errors that named the wrong action.** At unlock and on the page's first read, `UNREACHABLE` and `BAD_ANSWER` are unchanged. At a save, `UNREACHABLE` and the default are unchanged, `BAD_ANSWER` says "so this was not saved. Your text is still here." and `BUSY` is answer 1. Everywhere else, `UNREACHABLE`, `BAD_ANSWER`, `BUSY` and the default say "so this was not done", without "Your text is still here." Checked by `apps/web/src/vault/errors.test.ts`.
11. **Three more errors, answered the same day.** Anywhere but a save or a restore, a note that is gone says "This note is already gone. It was deleted on another computer." (standalone: "This note is already gone."). Anywhere but a save, a vault that is gone says "Your vault was deleted, on another computer or by someone using your account, so this was not done. Close this window and open it again from the menu." (standalone: "Your vault is no longer in this app's notes, so this was not done. Close this window and open it again from the menu."). Anywhere but a save or a restore, the vault turned off says "The vault is turned off on this server, so this was not done." At a save each keeps its sentence.

Also fixed by the review of PR 37, after "Revision after building" was written:

- The lock race in Change vault passphrase and in set-up.
- A key file the app cannot read asks for the vault recovery key.
- A listing is refused past twice the vault's ciphertext limit.
- 502, 503 and 504 read as the server not reached.
- Lock and quit ask before dropping unsaved text, and the page's other controls wait while a form holds it.
- "Try again" on the failed page.
- A closing vault window counts as closed.
