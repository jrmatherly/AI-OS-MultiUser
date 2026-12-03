# Phase 4, Vault: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Draft for the owner's approval. Nothing is built. "For the owner" at the end holds what he has to answer first.

**Goal:** A person can keep personal notes that only their own device can read: the desktop app encrypts and decrypts them, the server stores ciphertext and never receives the key, and every other reader (server search, the connector, export, a browser) is refused. The same pull request settles the recovery pages' copy the owner has not approved.

**Architecture:** The vault key is 32 random bytes made in the desktop app's main process and never leaves it. All vault cryptography runs there, with the code the server already uses for Standard notes. Vault notes are listed, read, edited and searched only in a new window, `app://vault`, whose code ships inside the signed app and which makes no network request of its own: it talks to the main process over a narrow preload, and the main process talks to the server over new routes that carry ciphertext only. The key rests on the device wrapped under a passphrase typed only in that window, and the wrap is sealed with the operating system's secure storage. The recovery key a person keeps is the vault key itself, written out. The server holds one thing about the key: a one-way check value, so a device can tell the right key from a wrong one.

**Tech Stack:** TypeScript as phases 1 to 3. `node:crypto` in Electron's main process for Argon2id, HMAC-SHA-256 and, through `@aios/core`, AES-256-GCM. A second Vite build of `apps/web` for the vault window. PostgreSQL and PGlite, one new migration. No new runtime package but `fflate` in the desktop app, which core already uses.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", the whole "Owner decisions" table, "### Scopes and who may do what", "### Personal-space encryption" and "### Desktop app" before any task. The "Owner decisions" table is settled.

**Skeleton:** `docs/superpowers/plans/phase-4-hardening.skeleton.md`. This is the last of its four plans. It covers the Vault block and this line of "Done when": the server never receives a vault key, shown by inspecting every request the desktop app sends.

**Research:** `docs/superpowers/research/phase-4/vault.md`, written 2026-12-01. Its file and line references still hold (see "Checked for this plan"). Its "For the owner" section is out of date: the owner decided all four items on 2026-12-01.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Checked for this plan (2026-12-03)

Read at commit `cdb6ff0`. A delegate read each file named, and the author read again the rows marked "author". Two rows were run.

| Fact | Where |
|---|---|
| `apps/desktop/src`, `packages/core/src/notes`, `packages/core/src/crypto` and `apps/server/src/http/routes/notes.ts` have not changed since the research was written, so its line references hold | `git diff --stat 22d5d2d HEAD` on those paths: empty (author, ran it) |
| Electron 45.5.0 carries Node 24.22.3, and `crypto.argon2` and `crypto.argon2Sync` are functions there | `ELECTRON_RUN_AS_NODE=1 electron -e` (author, ran it). Not run inside a started app's main process |
| `tier` allows `'standard'`, `'automation'`, `'vault'`. A personal note must have a tier and may not have a clear path, title or search vector. No code reads `tier`: only `insertPersonal` writes `"standard"` | `packages/core/src/db/migrations/0002_notes.ts:39`, `:47-54`; `packages/core/src/notes/repo.ts:546` |
| `notes_keep_scope` does not freeze `tier`, so an update could change it today | `0002_notes.ts:99-114` |
| Every walk of a person's personal notes opens each head under the Standard key and fails whole on one that does not open: `personalHeads` (`repo.ts:353`), `openHeads` (`:376`), `refreshPaths` and `headNonces` (`:637`, `:656`), and the rotation query (`packages/core/src/keys/user-keys.ts:260-273`). By-id reads go through `load` (`repo.ts:130`) and `requireKey` (`:158`) | read |
| `sealNote(dek, aad, payload)`, `openNote(dek, aad, sealed)` and `seal`/`open` are plain WebCrypto. `NoteAad` is `{ownerId, noteId, revision}` and `PersonalPayload` is `{path, title, tags, body}` | `packages/core/src/crypto/aead.ts:3-10`, `:30-44`, `:93-135` |
| The purge deletes every personal note of the person, whatever its tier, then the `user_keys` row | `0006_purge_personal.ts:25-27` (author) |
| A stale save answers 409 `STALE_REVISION` | `apps/server/src/http/errors.ts:138` (author) |
| The search's matching is three private functions with no database in them: `queryOf`, `plain`, `snippetOf` | `packages/core/src/notes/search.ts:20-26`, `:92-100` (author) |
| The newest migration is `0009_escrow`. A migration is a module with `up(trx)`, appended to the array in `packages/core/src/db/migrate.ts:21-31` | read |
| A boolean setting is a key in `migrationSchema`, a field of `Config` and a line of `toConfig`. It reaches `deploy/compose.yaml` (`x-app` environment), `deploy/chart/values.schema.json`, `values.yaml` and a check in `deploy/chart/check.mjs`, and test files build a whole `Config` by hand, which the type check finds | `packages/core/src/config/config.ts:41`, `:102-105`, `:295`; `apps/server/src/testing/kit.ts:91`, `apps/server/src/auth/auth.test.ts:23`, `packages/core/src/testing/dump.test.ts:31`, `packages/core/src/db/session-role.test.ts`, `dump.test.ts` |
| The notes window loads `app://aios/personal`. In connect mode its code is whatever the organization's server answers, and it has no preload. The shell pages are the only pages that ship in the app: `app://shell` on session `shell`, read from the package, with their own preload | `apps/desktop/src/main.ts:423-462`, `:599-601`, `:1185-1196`; `preload-shell.cts` |
| An IPC channel is a name in `CHANNELS` with a kind, `"shell"` or `"product"`. `mayCall` admits a shell channel from `app://shell/` only and a product channel from `app://aios/` in standalone only. Handlers are registered through `serve`, which checks `mayCall` on the sender's frame | `apps/desktop/src/ipc.ts:4-25`, `:102-113`; `main.ts:959-966` |
| The session cookie lives in the main process (`CookieJar`), and `toUpstream` sets `origin`, `host` and the cookie on each request it forwards | `apps/desktop/src/transport/jar.ts`, `forward.ts:26-50`, `handler.ts:30-51` |
| `safeStorage` is used through a small interface named `Vault` (`available`, `seal`, `open`), with a plain stand-in for tests, and files are written 0600 through a temporary file and a rename | `apps/desktop/src/secrets.ts:6-10`, `:67-90`; `main.ts:205-209` |
| The application menu has "Settings…", which opens the shell window. The desktop tests find it by label | `main.ts:293-302`, `:1116`; `apps/desktop/e2e/app.ts:28-36` (author) |
| `stage.mjs` copies `apps/web/dist` to `stage/web`. The web build has one entry and `assetsInlineLimit: 0` | `apps/desktop/scripts/stage.mjs:23`; `apps/web/vite.config.ts` (author) |
| The desktop connect tests have a recorder: a local HTTP server that keeps each request's headers | `apps/desktop/e2e/connect.spec.ts:51-52` (author) |
| The passphrase rule is `checkPassphrase` in the web app. The Argon2id default is 65,536 KiB, 3 passes, 1 lane, and the floor is 19,456 KiB and 2 passes | `apps/web/src/crypto/kdf.ts:5-14`, `:75` (author) |
| `fingerprintOf(bytes, chars)` in core holds the Crockford alphabet the product's codes use | `packages/core/src/keys/escrow.ts:30` (author) |
| The desktop's main process imports only `@aios/core/desktop`. The package's root entry loads the database drivers. `seal`, `open`, `normalizePath` and `fflate` are not exported from the root, and `StaleRevisionError` carries an opened note | `apps/desktop/src/*.ts`; `packages/core/src/index.ts`; `packages/core/src/notes/repo.ts:50-54` (review, author) |
| `registerHandler` keeps the upstream, the jar and the sender in its closure and returns nothing. The connect tests' recorder answers every request with one fixed page | `apps/desktop/src/transport/handler.ts:96-104`; `apps/desktop/e2e/connect.spec.ts:51-60` (review, author) |
| Responses that carry notes or keys get `cache-control: no-store` by one pattern, `NO_STORE`. Every path is logged, with no body | `apps/server/src/http/app.ts:38`, `:68-73` (review, author) |
| `checkPassphrase(passphrase, email)` normalizes to NFC and needs the person's address. `NoteEdit.tsx` imports the API client | `apps/web/src/crypto/kdf.ts:75-79`; `apps/web/src/pages/NoteEdit.tsx:3` (review, author) |
| The connector refuses every personal target, and passes no key to by-id reads, so a personal id answers "Not found" | `apps/server/src/connector/tools.ts:59`, `:160`, `:175`, `:283`, `:345` |
| The twelve recovery strings and the three silent cases of Task 8 are as that task quotes them | `apps/web/src/pages/AskCustodians.tsx:34-35`, `:244-262`, `:296-384`; `apps/web/src/personal.ts:414-441`; `apps/web/src/pages/EscrowPrompt.tsx:48-64`; `apps/server/src/escrow/state.ts:300`; `apps/server/src/http/errors.ts:159` (author read the main ones) |

Not checked, and so a spike in the task named: anything in a started Electron app (Task 5), Windows for every row, and the heap of an unlocked vault (Task 4).

## Calls made in this plan

The spec and the owner's decisions do not settle these. Each is open to the owner's correction and ends with what it costs if it is wrong. Numbers in brackets are the items of `vault.md`, "What the plan must decide".

**Where the vault runs**

1. **The key and all vault cryptography stay in the main process. Vault notes are shown only in a window whose code ships in the app, `app://vault`, on its own session** [1]. No page the server serves ever holds vault plaintext or the key. The window's policy allows no network at all (`connect-src 'none'`), so its only way out is the preload. Cost: a second window, and an editor that is the web app's built a second time.
2. **The vault window is a second Vite build of `apps/web`,** from `vault.html` into `dist-vault/`, staged into the package as `vault/` beside `web/` [1]. It reuses the Markdown renderer and the editor's form. It imports nothing that calls `fetch`. The server's own web build does not carry it. Cost: a second build, and a test must hold the "no fetch" rule.
3. **The whole web UI is not moved into the app in connect mode** [2]. That would protect the Standard passphrase from a hostile server too, which the spec does not promise, and needs a version contract between app and server. It is the owner's later decision.

**The key**

4. **One vault key per person, held per device** [4]. Each device wraps it under its own vault passphrase with Argon2id at the web app's default cost, then seals the wrap with the operating system's secure storage [3]. `safeStorage` alone does not protect from other programs of the same user on Windows. The passphrase alone would not protect a copied file. Cost: a passphrase per device, typed at each launch, separate from the personal-space passphrase.
5. **The recovery key is the vault key itself, written as 52 characters.** *The owner decided on 2026-12-01 that no wrap of the vault key is stored on the server, under a passphrase "or anything else", and that a recovery key the person keeps is required before the first vault note.* With no wrap anywhere, the only thing a recovery key can be is the key. A person types it back before the vault exists. Cost: whoever holds that paper and can reach the ciphertext reads the vault, and it cannot be cancelled short of a new key, which this plan does not build (call 13).
6. **The server stores a check value of the key,** 32 bytes, one row per person: HMAC-SHA-256 of the user id, under a key derived from the vault key with HKDF-SHA-256 and the info `aios vault check v1`. The row is what tells a second device that a vault exists, so it does not make a second key. The check value adds two things a bare row would not: a typed recovery key is known right or wrong while the vault holds no note, and a key file left from an older vault of the same account is refused. It is one-way over 256 random bits, so it gives the server nothing to guess. Cost: the server holds something derived from the key. "The server never receives a vault key" stays true, and the done-when test searches for the key, not the check value. The owner chooses between this and storing nothing derived from the key (item 1 of "For the owner").
7. **A second device joins with the recovery key only** [7]. Device-to-device transfer through a relay is not built. Cost: setting up a second computer means typing 52 characters.
8. **The existing `Vault` type in `secrets.ts` is renamed `Keychain`,** so the code has one meaning for the word [4].

**The notes**

9. **A vault note uses the Standard payload and binding:** `sealNote` and `openNote`, with path, title, tags and body inside the ciphertext, bound to owner, note id and revision [5]. The device makes the note id. The device owns path uniqueness, since the server cannot read a path.
10. **The server gets new routes that carry ciphertext only, and every existing reader of personal notes filters to `tier = 'standard'`** [6]. A vault id asked of a Standard route answers "Not found". Cost: two sets of note routes.
11. **Search is in memory in the main process, rebuilt at unlock,** with the matching the server's personal search uses [8]. No index on disk. The limit is the product's export limit: 5,000 live notes, and 50 MiB of text, which the device refuses to pass at a save and the server bounds as 64 MiB of live ciphertext. Cost: every unlock downloads every head, in pages.
12. **A server that withholds a revision or answers an older head is not detected** [10]. The binding stops a swap between notes or revisions. It does not stop the server showing revision 3 when 5 exists. The guide says so. Cost: a known limit.
13. **No vault key rotation in this plan** [12]. The personal-space rotation skips vault rows. The owner-update policy on revisions already lets a device re-seal its own ciphertext, so a later plan can add it without a migration. Cost: a recovery key that leaks stays good.

**Around it**

14. **A person can delete their vault and start again** (review). The row is written once, so without this a person who lost the recovery key and every device could never have a vault again, and neither could one whose session someone else used to post a false check value. Deleting removes every vault note and the row, needs a fresh session and the words typed out, and is audited. Cost: whoever holds a person's session can destroy their vault notes. They can already delete them one by one (call 22).
15. **The setting is `VAULT`, `true` or `false`, default `true`.** *The switch itself is the owner's decision.* With it off, a person can still read, export and delete the vault notes they have, and cannot create a vault or write to one. Cost: an organization that turns it off still stores ciphertext until each person deletes theirs or is purged.
16. **Standalone has the vault** [9]. There it keeps notes from the local connector, and later from the assistant and scheduled runs, not from an operator. A backup holds vault ciphertext and never the vault key, so a backup file and its key do not open vault notes. A restore on a new computer asks for the recovery key.
17. **The vault locks when its window closes, when the app quits, at sign-out and when the server or mode changes.** The key is zero-filled and the opened notes are dropped. No idle timer. Cost: a window left open stays open.
18. **The vault window exports the vault as a zip of Markdown** to a file the person chooses. Import into the vault is not built. Cost: bulk loading a vault is by hand.
19. **Two audit types, `vault.created` and `vault.deleted`.** A note's saves are not audited, as Standard personal saves are not.
20. **A browser, and the notes window in the desktop app, show one line:** how many vault notes exist and that they open in the desktop app. *The owner's decision.* The server knows only a count: titles are inside the ciphertext.
21. **One pull request,** from branch `phase-4-vault`, as the owner asked for the other three. The guide is `deploy/VAULT.md`.
22. **The vault protects what a vault note says, not that it stays** (review). The page the server serves holds the person's session, so it, or anyone with that session, can delete vault notes or add revisions that open under no key. The device then shows the newest revision that does open and says so. The vault window's title is set by the app, and its pages say the passphrase and the recovery key are typed nowhere else, because a served page could draw a lookalike. Cost: a stated limit, in the guide.
23. **The recovery pages' copy is settled in Task 8 of the same pull request,** by the owner's word of 2026-12-03. Each sentence there is the researched recommendation, built only where the owner says yes.

## Global Constraints

- **Settled, not to be reopened:** no wrap of the vault key is stored on the server, under a passphrase or anything else. The web UI shows that vault notes exist and says they open in the desktop app, and never opens them. A recovery key the person keeps is required before the first vault note. Escrow never covers the vault. The vault is a per-deployment switch, on by default. One organization, one replica.
- **The anti-goal:** no administrator reads a personal space through the app, an impersonated session, the database or a backup. For the vault that extends to whoever controls the server and the code it serves.
- **The vault key, the vault passphrase and the recovery key exist only in the desktop app's main process and the `app://vault` window.** Vault plaintext exists only there too. None of them is ever in a request, a log line, an audit row, an error message or any page loaded from `app://aios`. The key is in one file, the key file, wrapped. Plaintext is written to disk only by the export the person asks for, to the place they choose.
- **Nothing server-side opens a vault note:** not search, the connector, export, import, rotation, the assistant or a scheduled run. A new reader of personal notes filters by tier.
- **Every new table is in schema `app`, has forced row-level security and a policy, and its grants are listed in both `catalogSuite` callers.** The server reaches the database through `withUser` or `withSystem`.
- **Argon2id for the vault passphrase is never below the web app's floor:** 19,456 KiB and 2 passes. New wraps use 65,536 KiB, 3 passes, 1 lane.
- **Never on the owner's Mac for this plan:** a container other than the test database `aios-test-pg`, `sudo`, opening `deploy/secrets/` or `deploy/.env`, touching the volumes `aios_*`.
- **Names in examples are generic:** `aios.example.com`, `example.com` addresses.
- **Every statement in `deploy/VAULT.md` says how it is known:** checked by a named test, read in a named file, inferred from a named page, or not run.
- **Every rule in `.claude/rules/server.md` and in the earlier plans' Global Constraints still holds.**

## Conventions for every task

- **Branch:** `phase-4-vault`, which exists and holds this plan. `main` is protected: a pull request, the checks `check` and `browser`, signed commits. The owner merges by his word.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, see them pass, run the whole suite of that package, commit. Stage only the files the task names.
- **Run commands:** `docker start aios-test-pg`, then `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/server test <pattern>` (and `@aios/core`, `@aios/web`, `@aios/desktop`), `pnpm turbo run typecheck`, `set -o pipefail; RTK_DISABLED=1 pnpm lint`, `KUBECONFIG=/dev/null node deploy/chart/check.mjs`, `pnpm --filter @aios/desktop e2e -- e2e/<file>`. Build `@aios/core` and `@aios/server` before testing a package that imports them. One suite at a time. Do not set `CI` locally. Compare a timeout under load against a run on `main` before blaming a change.
- **A behaviour's test must fail when the behaviour is removed.** Remove it once and watch the test fail before the commit.
- **Test lists.** Each test is a name and the exact result it asserts. Server and core tests run on both engines unless the task says otherwise.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use.
- **Spikes** are recorded in `docs/superpowers/research/2026-11-28-multi-user-aios-research.md` under `### Vault plan, Task <n>` with "Ran it". A spike's outcome that the task does not name is a stop: report before going on.
- **Copy.** Sentences in quotation marks in a task are the exact text. No long dashes.
- **Bytes on the wire** are base64, as the personal routes send them.
- **The recovery key's form.** The 32 key bytes read as a big-endian bit string with four zero bits appended, 5 bits per character, in the alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`: 52 characters, shown as 13 groups of 4 with hyphens. Reading accepts lower case, spaces and hyphens, and takes `O` as `0` and `I` or `L` as `1`, as the recovery codes do.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **A person forgets the vault passphrase and has the recovery key.** They type the key in the vault window, choose a new passphrase, and their notes open. Tasks 3 and 5.
2. **A person opens the vault on a second computer without the recovery key.** The app does not make a second key. It says a vault already exists and asks for the recovery key. Tasks 2, 3 and 5.
3. **Two devices edit one note.** The later save is refused as stale. The window keeps the person's text and offers the newer version beside it. Tasks 2 and 4.
4. **The vault is switched off while people hold vault notes.** They still read, export and delete them, and are told why they cannot write. Tasks 2 and 5.
5. **A person signs in to another server, or another person signs in on the same computer.** The vault locks, and the other account never opens this account's key file. Tasks 3 and 5.
6. **A person with vault notes uses everything else:** the personal list, search, export, import and the key rotation all work and none shows or touches a vault note. Task 1.
7. **The page the server serves tries to read the vault:** to call its channels, to open, frame or navigate to `app://vault`, or to read its storage. Each is refused. Task 5.
8. **Someone with the person's session adds a revision that opens under no key, or deletes a note.** The device shows the newest revision that opens and says the note was changed by something that did not hold the key. A deleted note is gone, and the guide says so. Task 4.
9. **A person loses the recovery key and every computer.** The notes are lost. They can delete the vault and make a new one. Tasks 2 and 5.

## Landing Order

```
1 → 2 → 3 → 4 → 5 → 6 → 7        8 at any point
```

One branch, one pull request. Task 2 must not land without Task 1: a vault row in a database whose readers do not filter breaks the person's whole personal space. Task 8 touches the recovery pages only and depends on no other task.

## File Structure

```
packages/core/src/db/migrations/0010_vault.ts    tier frozen; vault_keys; a vault note needs its row; purge
packages/core/src/notes/repo.ts                  every walk filters to 'standard'; a vault id is not found
packages/core/src/keys/user-keys.ts              the rotation skips vault rows
packages/core/src/notes/vault.ts                 the only reader and writer of vault rows, ciphertext only
packages/core/src/device.ts                      the entry the desktop's main process imports: no database in it
packages/core/src/notes/match.ts                 matcherOf, snippetOf and plain, lifted from search.ts
packages/core/src/notes/path.ts                  normalizePath, moved from repo.ts
packages/core/src/keys/passphrase.ts             checkPassphrase, moved from the web app
packages/core/src/keys/kdf-params.ts             KDF_FLOOR and KDF_DEFAULT, moved from the web app
packages/core/src/config/config.ts               vault: boolean
packages/core/src/audit/audit.ts                 vault.created
apps/server/src/http/routes/vault.ts             /api/vault, /api/vault/notes
apps/desktop/src/secrets.ts                      Vault renamed Keychain
apps/desktop/src/vault/key.ts                    the key, the recovery key's form, the check value, the wrap
apps/desktop/src/vault/keyfile.ts                the sealed key file, one per server and person
apps/desktop/src/vault/remote.ts                 the server's vault routes, through the upstream
apps/desktop/src/vault/store.ts                  the unlocked vault: notes in memory, paths, search, save
apps/desktop/src/vault/session.ts                state, set-up, unlock, recover, lock
apps/desktop/src/preload-vault.cts               window.aiosVault
apps/desktop/src/ipc.ts, main.ts                 the "vault" channel kind, the window, the menu item
apps/web/vault.html, apps/web/src/vault/         the vault window's pages
apps/web/vite.vault.config.ts                    the second build, into dist-vault
apps/web/src/pages/NoteForm.tsx                  the editor's form, with no network in it
apps/web/src/pages/NoteList.tsx                  the one line about vault notes
apps/desktop/scripts/stage.mjs                   stages dist-vault as vault/
apps/desktop/e2e/vault.spec.ts                   the window, the isolation, the done-when test
deploy/VAULT.md, deploy/compose.yaml, deploy/chart/   the guide and the setting
apps/web/src/pages/AskCustodians.tsx, EscrowPrompt.tsx, PersonalSettings.tsx, personal.ts, escrow.ts   Task 8
apps/server/src/escrow/state.ts, startup.ts      Task 8
```

---

### Task 1: Nothing on the server opens a vault note

**Files:**
- Create: `packages/core/src/db/migrations/0010_vault.ts` (its first statements only), `packages/core/src/notes/vault-refusal.test.ts`
- Modify: `packages/core/src/db/migrate.ts`, `packages/core/src/notes/repo.ts`, `packages/core/src/keys/user-keys.ts`, `apps/server/src/connector/tools.test.ts`

**Interfaces:**
- Consumes: `forEachEngine`, the seed helpers of `suites.ts`, `sealNote` from `packages/core/src/crypto/aead.ts`.
- Produces: `NoteRow` gains `tier`. In the migration: `notes_keep_scope` also refuses a change of `tier`.

Decisions:
- `NOTE_COLUMNS` selects `tier`. `requireKey` throws `NotFoundError` for a personal row whose tier is not `'standard'`, after its early return for an organization or team row, whose tier is null (`repo.ts:162`), and before any key is looked at, so read, update, delete, revisions and one revision all answer "Not found" for a vault id, locked or unlocked.
- `personalHeads`, `openHeads`, `refreshPaths`, `headNonces` and the rotation's query each add `tier = 'standard'` to their `where`. Four are Kysely builders and the rotation's is a raw `sql` template (`user-keys.ts:268-272`), so each carries the condition itself. The review found no sixth reader: export and search go through `personalHeads`, import through `refreshPaths` and `headNonces`, by-id reads through `requireKey`, and the dump and the purge take whole tables.
- The migration replaces `app.notes_keep_scope` with the same body plus `new.tier is distinct from old.tier`. Read `0002_notes.ts:99-114` and `0008_revision_client.ts` for how a trigger function was replaced before.
- The test seeds a vault note directly, as the owner, with ciphertext sealed under a key the server never has.

Tests (`vault-refusal.test.ts`, each with one vault note and two Standard notes in the person's space, unlocked):
- `the personal list shows the two Standard notes`.
- `a personal search that matches the vault note's text finds nothing in it`: the hit list has no vault id.
- `a personal export holds two files`.
- `an import of a path the vault note uses makes a new Standard note`: created 1, and the vault row is unchanged.
- `reading the vault note by id is not found`: also update, delete, list revisions, one revision.
- `a key rotation succeeds and leaves the vault revision byte for byte`.
- `an update that changes a note's tier is refused`: both directions, by the database.
- `a purge deletes the vault note too`.
- In `tools.test.ts`: `read_note and update_note answer not found for a vault id`.

- [ ] **Step 1:** Write the tests. Run `pnpm --filter @aios/core test vault-refusal`. Expected: fail, most with `DECRYPT_FAILED` or a `DecryptError`.
- [ ] **Step 2:** Add the migration's trigger and the five filters. Tests pass on both engines.
- [ ] **Step 3:** Remove the filter from `personalHeads` once and see the list, search and export tests fail. Put it back. Whole core suite, then the server's connector test, typecheck, lint. Commit: "Keep every server reader away from vault notes".

---

### Task 2: The vault's row, its setting and its routes

**Files:**
- Create: `packages/core/src/notes/vault.ts`, `vault.test.ts`, `apps/server/src/http/routes/vault.ts`, `vault.test.ts`
- Modify: `0010_vault.ts`, `packages/core/src/notes/vault-refusal.test.ts` (its seed inserts a `vault_keys` row first, since the new trigger refuses a vault note without one), `packages/core/src/db/schema.ts`, `packages/core/src/index.ts`, `packages/core/src/config/config.ts`, `packages/core/src/audit/audit.ts`, `packages/core/src/db/catalog.test.ts`, `apps/server/src/auth/auth.test.ts` (the second `catalogSuite` caller), the hand-built `Config` literals named in "Checked for this plan", `apps/server/src/http/app.ts`, `apps/server/src/http/errors.ts`, `apps/web/src/pages/Audit.tsx`, `deploy/compose.yaml`, `deploy/chart/values.schema.json`, `values.yaml`, `check.mjs`, `apps/desktop/src/standalone/first-run.ts`

**Interfaces:**
- Consumes: `withUser`, `Tx`, `audited` and `requireSecure` from `routes/personal.ts`, `requireFreshSession`, `NotFoundError`, `lockPersonalSpace` from `packages/core/src/keys/user-keys.ts`.
- Produces, in `0010_vault.ts`: table `app.vault_keys (user_id text primary key, check_value bytea not null check (octet_length(check_value) = 32), created_at timestamptz not null default now())`, forced row-level security, policies for the owner to select and insert their own row, grants `select, insert` to `aios_app`. A trigger refuses a note with `tier = 'vault'` whose owner has no `vault_keys` row. `app.purge_personal` is replaced to delete the person's `vault_keys` row as well. A definer function `app.vault_delete() returns int` deletes the caller's own vault notes and row and returns the count, the only way either goes while the person is a member. Both functions are added to `definerFunctions` in the two `catalogSuite` callers.
- Produces, in `config.ts`: `vault: boolean`, from `VAULT`, default `true`.
- Produces, in `vault.ts` (core):
  ```ts
  export const MAX_VAULT_CIPHERTEXT = 2_621_440; // 2.5 MiB: a 1 MiB body can double when sealNote writes it as JSON
  export const MAX_VAULT_NOTES = 5_000;
  export const MAX_VAULT_BYTES = 67_108_864;     // 64 MiB of live head ciphertext for one person
  export const VAULT_PAGE_BYTES = 8_388_608;     // a page of heads stops at 8 MiB of ciphertext or 500 heads
  export class VaultExistsError extends Error {}
  export class VaultStaleError extends Error { constructor(readonly current: number) }
  export class VaultMissingError extends Error {}
  export class VaultFullError extends Error {}
  export class NoteExistsError extends Error {}
  export type VaultHead = { id: string; revision: number; nonce: Buffer; ciphertext: Buffer; updatedAt: Date; deleted: boolean };
  export function vaultState(trx: Tx, userId: string): Promise<{ checkValue: Buffer | null; notes: number }>;
  export function createVault(trx: Tx, userId: string, checkValue: Buffer): Promise<void>;       // VaultExistsError
  export function vaultHeads(trx: Tx, userId: string, page: { since?: Date; after?: string }): Promise<{ notes: VaultHead[]; next: string | null }>; // by id; deleted ones too, for a device that holds them
  export function insertVaultNote(trx: Tx, userId: string, note: { id: string; nonce: Buffer; ciphertext: Buffer }): Promise<{ revision: 1; updatedAt: Date }>; // VaultMissingError, VaultFullError, NoteExistsError
  export function appendVaultRevision(trx: Tx, userId: string, id: string, rev: { baseRevision: number; nonce: Buffer; ciphertext: Buffer }): Promise<{ revision: number; updatedAt: Date }>; // VaultStaleError, VaultFullError, NotFoundError
  export function deleteVaultNote(trx: Tx, userId: string, id: string): Promise<void>;           // NotFoundError
  export function deleteVault(trx: Tx, userId: string): Promise<number>;                          // calls app.vault_delete
  export function vaultRevisions(trx: Tx, userId: string, id: string): Promise<{ revision: number; createdAt: Date; size: number }[]>;
  export function vaultRevision(trx: Tx, userId: string, id: string, revision: number): Promise<{ nonce: Buffer; ciphertext: Buffer }>;
  ```
- Produces, the routes, all behind `requireSecure` and `requireFreshSession`:

  | Route | Body | Answer |
  |---|---|---|
  | `GET /api/vault` | | `{enabled, checkValue: string \| null, notes: number}` |
  | `POST /api/vault` | `{checkValue}` | 201. 409 `VAULT_EXISTS`. 403 `VAULT_OFF` |
  | `DELETE /api/vault` | `{confirm: "delete my vault"}` | 204. Works with the vault off |
  | `GET /api/vault/notes?since=&after=` | | `{notes: [{id, revision, nonce, ciphertext, updatedAt, deleted}], next, now}`. `next` is the `after` of the following page, or null |
  | `POST /api/vault/notes` | `{id, nonce, ciphertext}` | 201 `{revision: 1, updatedAt}`. 409 `VAULT_MISSING`, `VAULT_FULL`, `NOTE_EXISTS`. 403 `VAULT_OFF` |
  | `PUT /api/vault/notes/:id` | `{baseRevision, nonce, ciphertext}` | `{revision, updatedAt}`. 409 `STALE_REVISION` with `{current: {revision}}` and nothing else of the note. 409 `VAULT_FULL`. 403 `VAULT_OFF` |
  | `DELETE /api/vault/notes/:id` | | 204 |
  | `GET /api/vault/notes/:id/revisions` | | `{revisions: [{revision, createdAt, size}]}` |
  | `GET /api/vault/notes/:id/revisions/:n` | | `{nonce, ciphertext}` |

Decisions:
- Every function in `vault.ts` filters by `owner_id = userId`, `scope = 'personal'` and `tier = 'vault'` in its own query, so it holds with row-level security bypassed. A Standard id asked of a vault route is "Not found".
- A nonce is 12 bytes. A ciphertext is 17 bytes to `MAX_VAULT_CIPHERTEXT`. An id is a UUID. Anything else is 400 `INVALID_INPUT`.
- With `VAULT` off, the three writes answer 403 `VAULT_OFF` with the message "The vault is turned off on this server." Reads and delete still work.
- `POST /api/vault` writes the `vault.created` audit row in the same transaction, with no data. `DELETE /api/vault` writes `vault.deleted` with the count of notes.
- `insertVaultNote` and `appendVaultRevision` take `lockPersonalSpace` first, so the count and the 64 MiB total hold under two saves at once. Past either, `VaultFullError`.
- `NO_STORE` in `apps/server/src/http/app.ts:38` gains `vault`, so no vault answer is cached. The request log already carries no body.
- `Audit.tsx` labels `vault.created` "Made a vault" and `vault.deleted` "Deleted their vault".
- `standaloneEnv` passes nothing: the default is on.

Tests (`vault.test.ts` in core, then the route file):
- `a vault note cannot be inserted before the vault exists`: `VaultMissingError`, and by the database trigger when the function is bypassed.
- `a second createVault is refused, and the first check value stands`.
- `heads since a time hold only what changed after it, deleted notes included`.
- `heads come in pages that stop at 8 MiB, and following next reaches every head once`.
- `a save that would pass 64 MiB of live ciphertext is refused, and deleting a note makes room`.
- `deleting the vault removes the notes and the row, writes one audit row, and a new vault can be made`.
- `deleting the vault without the words, or on a session that is not fresh, is refused`.
- `a save on a stale base is refused with the current revision's number and no ciphertext`.
- `the 5,001st live note is refused, and deleting one makes room`: seeded directly, not through 5,000 calls.
- `another person's vault id is not found on every route`: all five by-id routes.
- `a Standard note's id is not found on the vault routes`.
- `with the vault off, a person reads and deletes and cannot write`: `enabled` is false, the three writes are 403 `VAULT_OFF`.
- `a nonce of 11 bytes, a ciphertext of 16 bytes and one a byte over the limit are refused`.
- `making a vault writes one audit row and no key material`: the row's data is empty.
- `no vault route answers over plain HTTP on a public address`.
- `catalogSuite` and `rlsSuite` pass with `vault_keys` listed.
- In `check.mjs`: `VAULT is an accepted env name`.

- [ ] **Step 1:** Write the core tests. Run `pnpm --filter @aios/core test vault`. Expected: fail, `./vault` not found.
- [ ] **Step 2:** Finish the migration, `schema.ts`, `vault.ts`, the setting and the audit type. Core tests pass on both engines. Run the migration once against the test database with data already in it, as `server.md` asks.
- [ ] **Step 3:** Write the route tests. Run them. Expected: 404 on every route.
- [ ] **Step 4:** Implement the routes and the error rows. Tests pass. Add the setting to compose and the chart.
- [ ] **Step 5:** Remove `tier = 'vault'` from `vaultRevision` once and see `a Standard note's id is not found on the vault routes` fail. Put it back. Whole core and server suites, typecheck, lint, the chart check. Commit: "Store vault notes as ciphertext the server cannot open".

---

### Task 3: The vault key on the device

**Files:**
- Create: `apps/desktop/src/vault/key.ts`, `key.test.ts`, `apps/desktop/src/vault/keyfile.ts`, `keyfile.test.ts`, `packages/core/src/keys/passphrase.ts`, `packages/core/src/device.ts`, `packages/core/src/device.test.ts`
- Modify: `apps/desktop/src/secrets.ts` and its users (`Vault` becomes `Keychain`, `testVault` becomes `testKeychain`), `apps/web/src/crypto/kdf.ts` (re-exports what moved), `packages/core/src/keys/kdf-params.ts`, `packages/core/package.json` (export `./device`), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `Keychain` and the write-then-rename of `secrets.ts`; `KdfParams` from `@aios/core/kdf-params`.
- Produces, in `packages/core/src/device.ts`, exported as `@aios/core/device`: `seal`, `open`, `sealNote`, `openNote`, `DecryptError`, `NoteAad`, `PersonalPayload`, `Sealed`, `checkPassphrase`, `KDF_FLOOR`, `KDF_DEFAULT`. It is built like `./kdf-params`: nothing it imports reaches `db/`, pglite or pg. The desktop's main process imports core through this entry and `@aios/core/desktop` only.
- Produces, in `passphrase.ts`: `checkPassphrase(passphrase: string, email: string): string | null`, moved with its tests and no change of behaviour. `KDF_FLOOR` and `KDF_DEFAULT` move to `kdf-params.ts` the same way, and the web app re-exports all three.
- Produces, in `key.ts`:
  ```ts
  export class RecoveryKeyError extends Error {}   // not 52 characters of the alphabet
  export class WrongRecoveryKeyError extends Error {} // well formed, and not this vault's
  export class WrongPassphraseError extends Error {}
  export const VAULT_KDF: Readonly<KdfParams>;      // KDF_DEFAULT: 65_536 KiB, 3, 1
  export function newVaultKey(): Buffer;            // 32 random bytes
  export function recoveryKeyOf(key: Buffer): string;        // "XXXX-XXXX-…", 13 groups
  export function keyOfRecovery(text: string): Buffer;       // RecoveryKeyError
  export function checkValueOf(key: Buffer, userId: string): Buffer; // call 6: HKDF, then HMAC-SHA-256 of the user id; 32 bytes
  export type Wrapped = { v: 1; kdf: KdfParams; salt: string; nonce: string; wrapped: string };
  export function wrapKey(key: Buffer, passphrase: string, bind: string): Promise<Wrapped>;
  export function unwrapKey(w: Wrapped, passphrase: string, bind: string): Promise<Buffer>; // WrongPassphraseError; refuses kdf below the floor
  ```
- Produces, in `keyfile.ts`:
  ```ts
  /** The file for one person on one server: <userData>/vault/<first 32 hex of SHA-256(origin + "\n" + userId)>.bin */
  export function keyFilePath(userData: string, origin: string, userId: string): string;
  export function readKeyFile(path: string, keychain: Keychain): Wrapped | null;  // null when there is none
  export function writeKeyFile(path: string, keychain: Keychain, w: Wrapped): void; // 0600, temporary file and rename
  export function deleteKeyFile(path: string): void;
  ```

Decisions:
- `wrapKey`: the passphrase normalized to NFC, as the web app does, a 16-byte random salt, `crypto.argon2` with `VAULT_KDF` to 32 bytes, then core's `seal` with `bind` as associated data. `bind` is `aios vault key v1\n<origin>\n<userId>`, so a file copied to another account's name does not open.
- `checkPassphrase` applies to a vault passphrase as it does to a personal one, with the person's address from `GET /api/me`. `unwrapKey` refuses stored settings below `KDF_FLOOR`.
- **Spike:** in a started, unpackaged app (`apps/desktop/e2e/app.ts`, `launch`), evaluate in the main process that `crypto.argon2` exists and time one derivation at `VAULT_KDF`. Expected: it exists, and under 2 seconds on the owner's Mac. If it does not exist in the main process, stop and report. Record the time.

Tests (`key.test.ts`, `keyfile.test.ts`, Node, no database):
- `a recovery key is 13 groups of 4 and reads back to the same 32 bytes`.
- `a recovery key reads back in lower case, with spaces, and with O, I and L typed for 0 and 1`.
- `a recovery key of 51 characters, or with a U in it, is refused`: `RecoveryKeyError`.
- `the fixed vector`: the bytes `00 01 … 1f` give one recovery key and one check value for user `u1`, both written in the test.
- `the check value differs for another user and for another key`.
- `a wrapped key opens with its passphrase and bind`.
- `a wrong passphrase is refused`: `WrongPassphraseError`.
- `a wrap does not open under another origin or another user`.
- `a wrap whose stored settings are below the floor is refused before any derivation`.
- `the key file is 0600, and a second write replaces it whole`.
- `two origins, or two users, have two files`.
- `a missing file reads as null, and a file the keychain cannot open throws`.
- The moved `checkPassphrase` tests pass in core, and the web suite still passes.
- In `device.test.ts`: `the device entry loads with no database driver`: importing the built `dist/device.js` in a fresh process leaves no module whose path holds `pglite`, `/pg/` or `kysely` in the loaded list.

- [ ] **Step 1:** Rename `Vault` to `Keychain`. `pnpm --filter @aios/desktop test` and typecheck pass with no other change.
- [ ] **Step 2:** Move `checkPassphrase` and the two KDF constants to core, and add the `./device` entry with its test. Core and web suites pass.
- [ ] **Step 3:** Run the spike and record it. Write the tests. Run `pnpm --filter @aios/desktop test vault`. Expected: fail, `./key` not found.
- [ ] **Step 4:** Implement `key.ts` and `keyfile.ts`. Tests pass.
- [ ] **Step 5:** Remove `bind` from the associated data once and see `does not open under another origin` fail. Put it back. Whole desktop suite, typecheck, lint. Commit: "Keep the vault key on the device under a passphrase".

---

### Task 4: The unlocked vault in the main process

**Files:**
- Create: `packages/core/src/notes/match.ts`, `match.test.ts`, `apps/desktop/src/vault/remote.ts`, `apps/desktop/src/vault/store.ts`, `store.test.ts`, `apps/desktop/src/vault/session.ts`, `session.test.ts`
- Create also: `packages/core/src/notes/path.ts`
- Modify: `packages/core/src/notes/search.ts` (uses `match.ts`), `packages/core/src/notes/repo.ts` (imports `normalizePath` from `path.ts` and still exports it), `packages/core/src/device.ts`, `apps/desktop/src/transport/handler.ts` and its callers in `main.ts`, `apps/desktop/package.json` and `pnpm-lock.yaml` (`fflate`, at core's version)

**Interfaces:**
- Consumes: Task 2's routes; Task 3's `key.ts`, `keyfile.ts` and `@aios/core/device`, to which this task adds `matcherOf`, `snippetOf`, `plain` and `normalizePath`; `zipSync` and `strToU8` from `fflate`.
- Produces, in `match.ts`: `export function matcherOf(query: string): RegExp | undefined` (the trimmed, escaped, case-insensitive expression `searchPersonal` builds today, `undefined` for a query that can match nothing) `export function snippetOf(body: string, match: RegExp): string` and `export const plain: (s: string) => string`, which strips the markers and angle brackets a stored note could forge a highlight with. All three are lifted from `search.ts` with their markers, and the store passes every title, path and body through `plain` before `snippetOf`, as `searchPersonal` does. `searchPersonal` calls them. No behaviour changes.
- Produces, in `handler.ts`: `registerHandler` returns `requestUpstream: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: unknown }>`, a closure over the upstream getter, the jar and the sender it was given, so a main-process request carries the same cookie, `origin` and `host` as a page's. `main.ts` keeps what it returns.
- Produces, in `remote.ts`: one function per route of Task 2, each taking `requestUpstream`, and `whoAmI(): Promise<{ userId: string; email: string } | null>` from `GET /api/me` (`null` on 401). `heads` follows `next` until it is null.
- Produces, in `store.ts`:
  ```ts
  export type VaultNote = { id: string; revision: number; updatedAt: string; behind: boolean } & PersonalPayload; // behind: a newer revision exists that this key does not open
  export class PathTakenInVaultError extends Error {}
  export class StaleInVaultError extends Error { constructor(readonly current: VaultNote) }
  export class VaultTooLargeError extends Error {}   // more than 50 MiB of text opened
  export function openStore(remote: Remote, key: Buffer, userId: string): Promise<Store>; // downloads and opens every live head
  export type Store = {
    list(): { id: string; path: string; title: string; updatedAt: string }[];   // by path
    read(id: string): VaultNote | undefined;
    search(query: string): { id: string; path: string; title: string; snippet: string }[]; // at most 20
    save(note: { id?: string; baseRevision?: number } & PersonalPayload): Promise<VaultNote>;
    remove(id: string): Promise<void>;
    refresh(): Promise<void>;                        // heads changed since a minute before the last answer's `now`
    exportZip(): Uint8Array;                         // Markdown files by path, as exportScope names them
    close(): void;                                   // drops every note; the key is the session's to zero
  };
  ```
- Produces, in `session.ts`:
  ```ts
  export type VaultState =
    | { kind: "signed-out" } | { kind: "off"; notes: number }
    | { kind: "none" }                       // no vault yet: set-up
    | { kind: "needs-recovery" }             // a vault exists, this device has no key file
    | { kind: "locked" } | { kind: "unlocked"; notes: number; unopened: number; writable: boolean };
  export function createVaultSession(deps: { remote: Remote; keychain: Keychain; userData: string; origin: () => string }): VaultSession;
  export type VaultSession = {
    state(): Promise<VaultState>;
    begin(passphrase: string): Promise<{ recoveryKey: string }>;   // makes a key in memory only
    confirm(recoveryKey: string): Promise<void>;                   // posts the check value, then writes the key file
    unlock(passphrase: string): Promise<void>;
    recover(recoveryKey: string, passphrase: string): Promise<void>; // WrongRecoveryKeyError against the server's check value
    changePassphrase(current: string, next: string): Promise<void>;
    store(): Store;                                                // throws when not unlocked
    deleteVault(): Promise<void>;                                  // the server's DELETE, then this device's key file
    lock(): void;                                                  // zero-fills the key, closes the store
  };
  ```

Decisions:
- `begin` holds the new key and passphrase in memory and writes nothing. `confirm` compares the typed recovery key with the held key in constant time, posts the check value, and only after a 201 writes the key file. A 409 `VAULT_EXISTS` (another device won) drops the held key and leaves state `needs-recovery`.
- `unlock` and `recover` both end by comparing `checkValueOf(key, userId)` with the server's, so a key file from an older vault of the same account is refused, not used.
- `save` with no `id` makes a UUID, checks the path against the store, seals at revision 1 and posts. With an `id` it seals at `baseRevision + 1`. On 409 `STALE_REVISION` it refreshes and throws `StaleInVaultError` with the server's newer note opened.
- A head that does not open under the key is not trusted: the store asks for that note's revisions and takes the newest that opens, marked `behind`. A note with no revision that opens is counted in `unopened`. `list` still works.
- `openStore` stops with `VaultTooLargeError` past 50 MiB of opened text, and `save` refuses with it before sending when the saved note would take the opened total past 50 MiB or its body is over 1 MiB, so a person cannot write themselves out of their own vault.
- `refresh` asks for heads since a minute before the last `now`: a row's time is its transaction's start, so a save that began before a read and committed after it would otherwise be missed. Applying a head twice changes nothing.
- `off` is the server's `enabled: false`. `unlocked` then has `writable: false`.
- **Spike:** with 5,000 notes of 10,000 characters seeded through `insertVaultNote`, measure `openStore`'s time against a local server and the main process's heap before and after, with a heap snapshot. Record both. Over 1 GiB of heap, or over 30 seconds, is a stop.

Tests (`match.test.ts` in core; `store.test.ts` and `session.test.ts` with an in-memory `Remote` that keeps what a server would, never a real network):
- The existing `search.test.ts` passes unchanged after the lift.
- `a new vault writes no file and sends nothing until the recovery key is typed back`.
- `a mistyped recovery key at confirm makes no vault`.
- `confirm sends the check value and nothing else of the key`: the fake remote's recorded bodies hold neither the key nor the recovery key nor the passphrase, in base64, base64url, hex or raw.
- `a second device with no key file is asked for the recovery key, and the right one opens the notes of the first`.
- `a well-formed recovery key of another vault is refused`: `WrongRecoveryKeyError`, and no file is written.
- `a wrong passphrase is refused and the store stays closed`.
- `a key file that opens to a key the server's check value does not match is refused`: the file of an older vault of the same account.
- `a changed passphrase opens the vault and the old one does not`.
- `a saved note comes back from a fresh store`: path, title, tags and body.
- `a second note at a path already used is refused before anything is sent`: `PathTakenInVaultError`.
- `a save on a stale revision keeps the newer note and reports it`: `StaleInVaultError.current` is the other device's text.
- `a note another device deleted leaves the list at refresh`.
- `search finds a word in a body, a title and a path, in any letter case, and stops at 20`.
- `a note whose newest revision opens under no key shows its last good revision, marked behind`.
- `a note with no revision that opens is counted and not listed`.
- `a save that would pass 50 MiB is refused before anything is sent`.
- `a refresh picks up a save whose time is before the last read's`.
- `deleting the vault removes the key file, and the state is none`.
- `a snippet from a body that holds the highlight markers shows them as text, not as a highlight`.
- `lock zero-fills the key and empties the store`: the buffer the test kept a reference to is all zeros.
- `with the vault off a person reads and cannot save`.
- `the export holds one Markdown file per live note`.

- [ ] **Step 1:** Lift `matcherOf` and `snippetOf`. Core suite passes.
- [ ] **Step 2:** Write the store and session tests. Run `pnpm --filter @aios/desktop test vault`. Expected: fail, modules not found.
- [ ] **Step 3:** Implement `remote.ts`, `store.ts`, `session.ts` and `requestUpstream`. Tests pass.
- [ ] **Step 4:** Run the spike and record it.
- [ ] **Step 5:** Take the check-value comparison out of `unlock` once and see `a key file that opens to a key the server's check value does not match is refused` fail. Put it back. Whole desktop suite, typecheck, lint. Commit: "Open, search and save vault notes in the main process".

---

### Task 5: The vault window

**Files:**
- Create: `apps/web/vault.html`, `apps/web/vite.vault.config.ts`, `apps/web/src/vault/main.tsx`, `apps/web/src/vault/pages.tsx`, `apps/web/src/vault/bridge.ts`, `apps/web/src/vault/no-network.test.ts`, `apps/web/src/pages/NoteForm.tsx`, `apps/desktop/src/preload-vault.cts`, `apps/desktop/e2e/vault.spec.ts`
- Modify: `apps/web/package.json` (the build runs both configs), `apps/web/src/pages/NoteEdit.tsx` (uses `NoteForm`), `apps/desktop/scripts/stage.mjs`, `apps/desktop/electron-builder.yml`, `apps/desktop/src/ipc.ts`, `ipc.test.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/harden.ts` and `harden.test.ts` (`menuTemplate` gains the item), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: Task 4's `createVaultSession`; the shell window's pattern in `main.ts` (`shellWindow`, `shellSession().protocol.handle`, `hardenWindow`); the web app's Markdown renderer `apps/web/src/markdown/render.ts`.
- Produces, in `NoteForm.tsx`: the editor's form (path, title, tags, body and its preview) lifted out of `NoteEdit.tsx` as `export function NoteForm(props: { initial: { path: string; title: string; tags: string[]; body: string }; busy: boolean; error: string | null; onSave(v: { path: string; title: string; tags: string[]; body: string }): void; onCancel(): void })`. It imports no API client and nothing from `personal.ts`. `NoteEdit.tsx` keeps the loading and saving and renders it. `focusOnMount` moves with it if `PersonalUnlock.tsx` is where it lives.
- Produces, in `ipc.ts`: a third channel kind, `"vault"`. `mayCall` admits a vault channel only from a frame whose URL starts `app://vault/`, in either mode, and `serve` also requires the sender to be the vault window's own `webContents`. The channels, each `vault:<name>`: `state`, `begin`, `confirm`, `unlock`, `recover`, `change-passphrase`, `lock`, `list`, `read`, `search`, `save`, `remove`, `refresh`, `export`, `delete-vault`.
- Produces, in `preload-vault.cts`: `window.aiosVault`, one method per channel, each returning the main process's answer or throwing `{ code, message }`. Codes: `WRONG_PASSPHRASE`, `RECOVERY_KEY_MALFORMED`, `WRONG_RECOVERY_KEY`, `PASSPHRASE_RULE`, `PATH_TAKEN`, `STALE` (with `current`), `VAULT_OFF`, `VAULT_FULL`, `TOO_LARGE`, `SIGNED_OUT`, `UNREACHABLE`.
- Produces, in `main.ts`: `openVault()`, a menu item "Vault…" under "Settings…", and a `vault` session whose handler answers only the host `vault` and only files under `<app>/vault` in the package, resolved so that no path leaves that folder, as `SHELL_FILES` bounds the shell's.

Decisions:
- `vault.html` carries the policy as a `meta` tag, as the shell pages do: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'`.
- The window is sandboxed and context-isolated, on partition `vault`, with `hardenWindow`. It may not navigate away from `app://vault`. Its title is "Vault", set by the main process, and a title the page sets is ignored, unlike the notes window's (`watchTitle`, `main.ts:325-330`).
- `vite.vault.config.ts` builds `vault.html` into `apps/web/dist-vault` with `assetsInlineLimit: 0` and a relative base. `stage.mjs` copies that folder whole to `stage/vault`, so every chunk the page names is there. Closing it calls `lock`. So do quitting, a 401 from the server, `forgetServer` and `switchMode`.
- `vault:export` opens a save dialog in the main process and writes the zip there. The page never holds the file.
- `no-network.test.ts` builds the import graph of `src/vault/main.tsx` and fails if any module in it is `src/api/client.ts` or contains `fetch(`, `XMLHttpRequest`, `WebSocket` or `EventSource`. That is the rule's enforcement, and `server.md` gets its row in Task 7.
- **Spike first,** in `vault.spec.ts`, against a started app in connect mode with a server that serves a page of the test's own: from that page, `window.open("app://vault/")`, `location.href = "app://vault/"`, an `iframe` of it, `fetch` of it, and a call of `ipcRenderer`-backed `window.aiosVault` each fail or are absent, and `localStorage` written in the vault window is not readable from `app://aios`. Expected: all refused. A way through is a stop: report before building the pages. The spec stays as a test.
- The pages, each with one `h1` that takes focus, as the personal pages do:

  | State | Heading and text |
  |---|---|
  | `none` | "Make your vault". "Vault notes are encrypted on this computer. The server stores them and cannot read them. Nobody can recover them for you: not your organization, not its custodians." Fields "Vault passphrase" and "Type it again", button "Continue". |
  | after `begin` | "Save your recovery key". The key in a `code` block. "This is the only way back if you forget the vault passphrase or lose this computer. Write it down or save it somewhere only you can reach. It cannot be shown again. Anyone who has it can read your vault notes." Field "Type your recovery key", button "Make the vault". |
  | `needs-recovery` | "Your vault is on another computer". "Type the recovery key you saved when you made it, then choose a vault passphrase for this computer." Without the key: "Without the recovery key or a computer where your vault is open, your vault notes cannot be read." |
  | `locked` | "Unlock your vault". Field "Vault passphrase", button "Unlock", link "I forgot the passphrase", which leads to the recovery form. |
  | every form that takes the passphrase or the recovery key | Under the field: "Type these only in this window, opened from the menu. No other page will ask for them." |
  | from `needs-recovery` and the recovery form, a link "I do not have the recovery key" | "Delete this vault". "Without the recovery key, the notes in this vault cannot be read by anyone. Deleting it removes them from the server and lets you make a new vault. This cannot be undone." Field "Type delete my vault", button "Delete the vault". |
  | a note that is `behind` | Above it: "A newer version of this note cannot be opened with your key. Something that did not hold your key changed it. This is the last version that opens." |
  | `unlocked` | The list by path with a search field, "New note", a note's rendered view with "Edit" and "Delete", "Export", "Change passphrase", "Lock". |
  | `off` | "The vault is turned off". "Your organization turned the vault off on this server. You can still read, export and delete the vault notes you have. You cannot add or change one." |
  | `signed-out` | "Sign in first". "Sign in to your organization in the main window, then open the vault again." |
  | a stale save | An alert: "This note was changed on another computer. Your text is kept below. The newer version is beside it." Buttons "Keep mine" and "Take the newer one". |
  | `unopened` above zero | "N notes could not be opened with this key." |

Tests (`ipc.test.ts`, then `vault.spec.ts` in standalone unless it says connect):
- `a vault channel is refused from app://aios and from app://shell, in both modes`, and `a shell or product channel is refused from app://vault`.
- The spike's seven refusals (connect).
- `a person makes a vault, saves the recovery key, writes a note and finds it by search`.
- `closing the window locks the vault, and reopening asks for the passphrase`.
- `a wrong passphrase is refused and says so`: "That passphrase does not open your vault."
- `after quitting and launching again the note is still there`.
- `a second data folder signed in as the same person asks for the recovery key and then shows the note` (connect, two `launch` calls with two folders).
- `forgetting the passphrase, the recovery key and a new passphrase open the vault`.
- `two windows of two launches edit one note, and the second save shows both versions` (connect).
- `with VAULT=false the window says the vault is turned off, shows the note and has no Edit` (connect, a server started with the setting).
- `the vault window has no accessibility violations`: axe on each state.
- `the export is a zip with the note's Markdown`.
- `the window's title stays Vault when the page sets another`.
- `a person without the recovery key deletes the vault by typing the words, and can make a new one`.
- `the editor in the notes window still saves a note`: the existing notes specs pass after `NoteForm` is lifted out.

- [ ] **Step 1:** Add the channel kind and its `mayCall` rule with the `ipc.test.ts` cases. Run them: fail, then pass.
- [ ] **Step 2:** Add the entry, the staging, the session, the handler, the preload and an empty page. Write and run the spike. Record it.
- [ ] **Step 3:** Write the remaining specs. Run `pnpm --filter @aios/desktop e2e -- e2e/vault.spec.ts`. Expected: fail at the first heading.
- [ ] **Step 4:** Build the pages and the channel handlers. Specs pass.
- [ ] **Step 5:** Admit `app://aios/` in `mayCall` for vault channels once and see the refusal test fail. Put it back. Add `import "../api/client"` to a vault page once and see `no-network.test.ts` fail. Take it out. Desktop and web suites, typecheck, lint. Commit: "Show the vault in a window that ships with the app".

---

### Task 6: The web UI says vault notes exist

**Files:**
- Modify: `apps/web/src/pages/NoteList.tsx`, `apps/web/src/copy.ts`, `apps/web/e2e/personal.spec.ts`

**Interfaces:**
- Consumes: `GET /api/vault` (Task 2); `api` from `apps/web/src/api/client.ts`; `location.protocol === "app:"` as the test for the desktop window, as `passkey.ts` uses it.
- Produces: nothing later tasks use.

Decisions:
- The personal list, and only it, asks `GET /api/vault` once it is unlocked. With `notes > 0` it shows one line under the list, in `copy.ts`:
  - In a browser: "You have N vault notes. They open only in the desktop app."
  - In the desktop app: "You have N vault notes. Open them from the menu: Vault."
  - With `enabled: false`: the same line, then "The vault is turned off on this server."
- One note reads "1 vault note" and "It opens".
- A failed read of `/api/vault` shows nothing: the list is not held up by it.
- The page never asks for a vault note's ciphertext.

Tests (`personal.spec.ts`, with vault rows seeded directly in the database by the spec's seed helper):
- `a person with two vault notes is told so under their personal list, and neither is listed`.
- `a person with none sees no such line`.
- `no request the page makes names /api/vault/notes`: recorded with `page.on("request")`.

- [ ] **Step 1:** Write the tests. Run them. Expected: fail, the line is not found.
- [ ] **Step 2:** Implement. Tests pass. Whole web suite, typecheck, lint. Commit: "Say in the web UI that vault notes exist".

---

### Task 7: The proof, the guide and the record

**Files:**
- Create: `deploy/VAULT.md`
- Create also: `apps/desktop/e2e/proxy.ts`
- Modify: `apps/desktop/e2e/vault.spec.ts`, `apps/desktop/src/standalone/backup.test.ts` or `restore.test.ts`, `deploy/README.md`, `deploy/DESKTOP.md`, `deploy/KUBERNETES.md`, `.claude/rules/server.md`, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, `docs/superpowers/plans/phase-4-hardening.skeleton.md`, `decisions/log.md`, this plan ("Revision after building", "For the owner, after building")

**Interfaces:**
- Consumes: `startServer` of `apps/desktop/e2e/server.ts`; everything built before.
- Produces, in `apps/desktop/e2e/proxy.ts`: `recordingProxy(target: string): Promise<{ origin: string; requests: { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer }[]; close(): Promise<void> }>`, a local HTTP server that forwards every request to the test server and keeps it. The connect tests' `recorder` answers one fixed page and cannot stand in for it. The test server's `PUBLIC_URL` is the proxy's origin.

Decisions:
- **The done-when test,** `the server never receives a vault key`: the app runs in connect mode against a server behind the recording proxy. It makes a vault, saves a note whose body holds a canary string, reads it, searches for it, changes the passphrase, locks, unlocks, quits, launches a second data folder and recovers with the recovery key. Then every recorded request (URL, each header, body) is searched for the vault key, the recovery key with and without hyphens, both passphrases and the canary, each as raw bytes, hex, base64 and base64url. Expected: none. The same search runs over the server's log and a dump of its database, as phase 1's canary test does.
- The test also covers the app's other ways out: the address check, the sign-in exchange and the updater's requests are pointed at recorders of their own and searched the same way.
- The address check, the sign-in exchange and the updater each get a `recorder` of the existing kind, since they need only be searched, not answered properly.
- **Seeded leak, once:** make `confirm` send the key in a header in base64url, see the test fail, take it out. Record it in the research file.
- The test shows the key does not leave. For plaintext it only samples: one canary. The guide says the real argument is structural, call 1.
- **Standalone backup:** `a backup taken with a vault holds the ciphertext and no vault key`, searched as above, and `a restore into a new data folder asks for the recovery key`.
- `deploy/VAULT.md` covers: what the vault protects and from whom, in connect mode and in standalone; what it does not (a stolen unlocked computer, the recovery key on paper, a passphrase or recovery key typed into any page but the vault window, a server or a session-holder that deletes notes, withholds one or rolls one back, a hostile app update); the recovery key and that nobody else can recover a vault; the `VAULT` setting and what turning it off does and does not delete; that an organization with retention duties cannot read or produce vault notes; limits (5,000 notes, 50 MiB, 1 MiB a note); what was never run (Windows, a person on a second real computer).
- `server.md` gains two rows: a reader of personal notes filters by tier (enforced by `packages/core/src/notes/vault-refusal.test.ts`), and the vault window's code imports nothing that reaches the network (`no-network.test.ts`).
- The spec's Vault bullet, tier table and "Open and unverified" say what was built and what was not run. The skeleton's Vault block gets its "As built" and "Done when" lines with the CI run id. `decisions/log.md` gets one entry for the calls the owner approved.

- [ ] **Step 1:** Write the proxy. Write the done-when test and the two backup tests. Run them. Expected: pass, if the earlier tasks hold. A failure here is a finding: stop and report.
- [ ] **Step 2:** Seed the leak, see the failure, remove it, record it.
- [ ] **Step 3:** Write the guide and the record. Run every suite, typecheck, lint and the chart check. Push, open the pull request, and fill the CI run ids in once the checks pass. Commit: "Prove the vault key stays on the device, and write its guide".

---

### Task 8: The recovery pages' copy

By the owner's word of 2026-12-03 the copy he had not approved is settled here. A delegate read each string where it is shown, checked every clause against the code, and compared the wording with Bitwarden's account recovery and emergency access, 1Password's recovery and Emergency Kit, Proton's recovery phrase, Apple's recovery contact, GOV.UK's error-message guidance and WCAG 3.3.3. The author read the main findings again in the code. Nothing was run in a browser. **Build only the rows the owner marks yes** (item 8 of "For the owner").

There are twelve open entries, not eleven: the first sentence of item 1 and items 2 to 12 of `docs/superpowers/plans/2026-12-03-phase-4-recovery.md`, "Copy he did not approve". Three stay as they are. Nine change, six of them because the sentence is untrue in some state.

**Files:**
- Modify: `apps/web/src/pages/AskCustodians.tsx`, `EscrowPrompt.tsx`, `PersonalSettings.tsx`, `apps/web/src/personal.ts`, `apps/web/src/escrow.ts`, `apps/web/src/crypto/request-key.ts` if case 1 needs to know whether a key is stored, `apps/server/src/escrow/state.ts`, `startup.ts`, `apps/server/src/http/routes/escrow.test.ts`, `apps/web/e2e/escrow.spec.ts`, `deploy/RECOVERY.md`, `docs/superpowers/plans/2026-12-03-phase-4-recovery.md` (mark each entry approved or changed)

**Interfaces:**
- Consumes: `personalError` and `SAID` in `apps/web/src/personal.ts:414-441`; `Replacing` and `replaceKey` in `AskCustodians.tsx`; `storeShares` in `apps/server/src/escrow/state.ts`; the `escrow` Playwright project and its seed.
- Produces: nothing other tasks use.

**The twelve entries**

| # | Where, and when it shows | Recommendation | Why |
|---|---|---|---|
| 1 | `AskCustodians.tsx:250-251`, every waiting state: "Keep using this browser, and keep the request code below." | **Change, by state.** With the code on screen: keep. After a reload with the key still stored: "Keep using this browser, or keep the request code you were shown when you started." After a code typed in another browser: "Keep the request code. This browser needs it again if the page is reloaded." | The code block shows only on the screen that opened the request, so after a reload "below" points at nothing. A typed code is never stored, so there "either one is enough" is false. |
| 1b | Same place, the two sentences the owner worded: "Either one is enough to finish the request. Without both, it cannot be finished." | **Keep, or one word.** "Without both" can be read as "you need both". The guide says "With neither". Alternative: "With neither, it cannot be finished." | Ambiguity only. Already approved, so listed for his eye, not counted. |
| 2 | `:257-261`, once: "Your request code: CODE" and "Keep it somewhere only you can reach. It is not sent to the server and cannot be shown again." | **Change, small.** "Write it down or save it somewhere only you can reach. It is not sent to the server and cannot be shown again. You need it until this request is finished." | Every clause is true. The added sentence says how long to keep it. Proton and 1Password both name where to keep such a thing. |
| 3 | `apps/web/src/escrow.ts:201-203` and `AskCustodians.tsx:208-240`, when this browser holds no key for the open request: an alert that ends "Start a new request.", that button, then "If you kept the request code, type it to finish this request here." | **Change the order and two strings.** Alert: "This browser does not hold this request. It was started in another browser, or this browser's storage was cleared." Then the code form, unchanged. Then: "If you do not have the code, start a new request. The custodians will have to answer again." A mistyped code: "That request code does not match this request. Check it and type it again." | Today the alert says to start again before the code is offered, and a new request cancels the old one, deletes the answers stored and counts toward three in 24 hours. A mistyped request code shows "The recovery code is not valid", which names the wrong code. |
| 4 | `:34-35`, when the server's key for the request differs from this browser's: "This request does not match the key this browser made. Do not read any code to the custodians. Start a new request, and tell an owner." | **Change.** "This request does not match the key this browser made, so no code is shown. Ask the custodians not to answer it. Start a new request, and tell an owner." | It leaves out the act that protects the person: a custodian who answers seals a share to the wrong key. It then matches the mail's own sentence. |
| 5 | `:381`, after a recovery when the rotation fails: "Your personal space is open with your new passphrase, but your key was not replaced. Replace it in your personal settings, so the shares the custodians used stop working." | **Change.** "Your personal space is open with your new passphrase, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings, so the shares the custodians used stop working." | It omits what happens next: the completed request forces the replacement at the next passphrase unlock. Item 9 already says so. |
| 6 | `:336`, heading "Replace your key" where the rotation runs after a recovery | **Keep.** | It is the settings page's own heading and the guide's term. |
| 7 | `:352-371`, the confirm step of a rotation: "Continue makes new shares for these custodians and deletes the old ones." | **Change here only.** "Continue replaces your key and makes new shares for these custodians. The old shares and your old recovery codes stop working." The prompt keeps the original (`EscrowPrompt.tsx:85-86`). | In the prompt, Continue only makes new shares. Here it also makes a new key and eight new recovery codes (`personal.ts:314-325`), and the person is not told their old codes stop working. |
| 8 | `:340-343`, above a rotation a completed request leaves due: "A recovery of your personal space through the custodians was completed, and your key has not been replaced since. It is replaced now…" | **Change.** "Enough custodians answered a recovery request for your personal space, and your key has not been replaced since. It is replaced now, before your personal space opens, so the shares the custodians used stop working." | A request also closes as completed when the person unlocks with their own passphrase after enough custodians answered. That person never recovered through the custodians, so the sentence reads as false to them. Alternative: keep, since the settings page labels the request "Completed". |
| 9 | `:380`, when that rotation fails: "Your personal space is open, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings…" | **Keep, and add one variant.** When the unlock that follows also failed: "Your key was not replaced, and your personal space did not open. Unlock again." | `replaceKey` shows the sentence even when the fallback unlock threw (`:307-311`), and then "is open" is false. Needs a flag on the `unrotated` step. |
| 10 | `apps/server/src/escrow/startup.ts:27`, a refused start: "RECOVERY_CUSTODIANS entry <n> names no user. Correct its user id, or take the entry out if that person's account was deleted." | **Keep.** | It says what happened and what to do. It names the first bad entry only. |
| 11 | `startup.ts:95`, a log line under `codes`: "escrow: custodian <n> in RECOVERY_CUSTODIANS names no user" | **Change, low priority.** "escrow: RECOVERY_CUSTODIANS entry <n> names no user. Correct or remove it before you turn escrow on." | Item 10 says "entry" and this says "custodian" for the same thing, and it gives no next step. The guide and one test quote it and change with it. Alternative: keep. |
| 12 | `apps/web/src/pages/Audit.tsx:76`, the recovery rows: "request <id>" | **Keep.** | It fits the page's other field labels. |

**The three cases with no words today**

One cause is shared: `personalError` passes the server's own message through for a code it does not list, so a person can read "Escrow is not in use" or "Not found" today. Two entries in `SAID` are the base fix.

| Case | Today | Recommendation | Change |
|---|---|---|---|
| a. A Join on the settings page when the custodians changed | The form remounts on the new list and drops its error. It comes back empty with new names and no word | "The custodians changed, so you have not joined. Read who they are now, then join again." | In `RecoverySection` (`PersonalSettings.tsx:133-156`), catch `ESCROW_LIST_CHANGED` and keep the message in state outside the `KeyForm`, as `role="alert"`. `ESCROW_NOT_ACTIVE` means escrow is not active for the person, and the form is gone by then (`state.ts:263-264`, `PersonalSettings.tsx:132`): show case b's first sentence there instead. The prompt gets the same sentence as `role="status"` when it shows new names. |
| b. A Join or Continue at the prompt when escrow is no longer active for the person | The prompt swallows the answer and unlocks. The person pressed Join and believes they joined | Not yet joined: "Recovery through custodians is not active for you right now, so you have not joined. Only your passphrase and your recovery codes open your notes. You will be asked again when it is active." Already joined: "Recovery through custodians is not active for you right now, so no new shares were made. You will be asked again when it is active." | In `EscrowPrompt.tsx:48-64`, set a state and stay. Show the message as `role="status"` with one "Continue" button that unlocks. |
| c. A custodian banned or made an administrator in the middle of a set-up, a join or a rotation | The database refuses the shares, and the route answers 404 "Not found" on every surface | The list-changed sentence of each surface: (a)'s on a join, set-up's existing "The custodians changed while you were setting up. Read who they are now, then set up again.", and the confirm step on a rotation | In `storeShares` (`apps/server/src/escrow/state.ts:300`), catch `EscrowNotAllowedError` from `setShares` and throw the existing 409 `ESCROW_LIST_CHANGED`. Every client already reloads the list on that code. |

Not checked by the research, and so read in this task before the row is built: the rotate route's order for case c, and whether item 5 or 9 can show after a rotation that did commit but whose answer was lost (`personal.ts:346-361`).

Tests, one per row built, in `escrow.spec.ts` unless named:
- `after a reload the waiting page no longer says the code is below` (1).
- `a browser that holds no key offers the code before a new request, and a mistyped code is named as a request code` (3).
- `a rotation's confirm step says the old recovery codes stop working` (7).
- `a person who unlocked with their own passphrase after two answers is not told a recovery was completed` (8).
- `when the rotation and the unlock both fail the page does not say the space is open` (9).
- `a join from the settings after the custodians changed says so and shows the new names` (a).
- `a join at the prompt when escrow is no longer active says the person has not joined, and Continue opens the space` (b).
- In `routes/escrow.test.ts`: `shares to a custodian made an administrator a moment ago are refused as a changed list, not as not found` (c), and `a start under codes with an unknown user id runs, and logs the entry by its place` with the new line (11).

- [ ] **Step 1:** Read the owner's answers. Strike the rows he refused, here and in the tests.
- [ ] **Step 2:** Write the tests for the rows left. Run `pnpm --filter @aios/web e2e -- e2e/escrow.spec.ts` and the server file. Expected: each fails on the old sentence or the old status.
- [ ] **Step 3:** Change the copy and the three behaviours. Tests pass.
- [ ] **Step 4:** Update `deploy/RECOVERY.md` where it quotes a changed sentence, and mark each entry in the recovery plan approved, changed or refused, with the date. Whole web and server suites, typecheck, lint. Commit: "Say what is true on the recovery pages".

---

## For the owner

Each needs your answer before the task it names is built.

1. **What the server holds about the vault key (call 6, Task 2).** Your decision of 2026-12-01 says no wrap of the key is stored there, "under a passphrase or anything else". Two ways to honour it:
   - **(a) A check value (recommended).** One-way, derived from the key, 32 bytes. It cannot be opened, and over 256 random bits it cannot be guessed. A typed recovery key is known right or wrong at once, even in an empty vault, and a key file left from a deleted vault is refused.
   - **(b) Nothing derived from the key.** A bare row says a vault exists. The recovery key gains a check character that catches a typing slip, and a key is tested by opening a note. In a vault with no note, a well-formed wrong key, such as the recovery key of a vault the person deleted, is accepted, and that device's notes are then unreadable on the others.
2. **The recovery key is the vault key itself (call 5, Task 3).** With no wrap allowed anywhere, nothing else is possible short of not offering one. It means the paper opens the vault and cannot be cancelled until a key rotation exists. Recommended: accept, and say so on the page, as the text in Task 5 does.
3. **Left out of this plan:** moving a key between two computers without typing it (call 7), replacing a vault key (call 13), noticing a server that rolls a note back (call 12), import into the vault (call 18) and an idle timer (call 17). Each is a later change that needs no change to what this plan stores. Say which, if any, must be in this build.
4. **A vault passphrase per computer, separate from the personal-space passphrase (call 4).** It must never be typed into a page the server serves, which the personal one is. Recommended: yes.
5. **With the vault off, people keep read, export and delete (call 15).** The other choice is that turning it off hides the notes entirely. Recommended: as planned, so nobody loses the way to their own notes.
6. **A person can delete their own vault and start again (call 14).** It is the only way back for someone who lost the recovery key and every computer. It also means whoever holds a person's session can destroy their vault notes, which they can already do one note at a time. Recommended: build it.
7. **Whoever holds a person's session can delete or spoil their vault notes, and cannot read them (call 22).** The served page holds that session in connect mode. Closing it would mean the app signing every vault request with a device key, which is a larger change. Recommended: accept and state it in the guide.
8. **Task 8's table: yes or no for each of the twelve entries and the three cases.** "Yes to all as recommended" is an answer. Entry 1b is yours already and is listed only for the ambiguity.
9. **Not in this plan, for a later decision:** serving the whole web UI from the app in connect mode (call 3), which would also protect the personal-space passphrase from a hostile server.

## Out of scope

- A second device joining through a relay with a compared code. Vault key rotation. Rollback detection. Import into the vault. An on-disk index or cache.
- Vault notes in a browser, through the connector, or to the assistant, by the owner's decisions.
- Escrow for the vault. Never.
- Windows runs by a person. The plan's tests run where the desktop tests run today.
- The proxy cutting the end of a slow download at a stop of the compose stack, which is open in `deploy/README.md` and unrelated to the vault.
