# The vault

This page is for whoever deploys the server, and for anyone who wants to know what a vault note is safe from. A vault note is a personal note that only the person's own desktop app can read. The server stores its ciphertext and never receives the key. It covers what the vault protects and from whom, the vault recovery key, locking, deleting, the `VAULT` setting, backups, and what was run and what was not.

Each statement says how it is known:

- **checked by** a named test: a test in this repository that fails when the statement stops being true. The test files are named below.
- **read in** a file: read in the code, not run.
- **inferred from** a named page or file: reasoned from it, not run.
- **run locally**: run on one Apple Silicon Mac, at the working tree of 2026-12-03, before the branch was pushed. The suites ran in CI too, at `d5f1764`, the head that PR 37 merged as `be85849`: see "What was run, and what was not".
- **not run**: nobody has checked it.

The test files:

- `vault-refusal.test.ts` is `packages/core/src/notes/vault-refusal.test.ts`, and `core vault.test.ts` is `packages/core/src/notes/vault.test.ts`. Both run on PGlite and PostgreSQL.
- `server vault.test.ts` is `apps/server/src/http/routes/vault.test.ts`. It sends requests through the app on PGlite and PostgreSQL.
- `key.test.ts`, `keyfile.test.ts`, `remote.test.ts`, `store.test.ts` and `session.test.ts` are in `apps/desktop/src/vault/`. They run in Node, with an in-memory stand-in for the server where they need one. `ipc.test.ts` is `apps/desktop/src/ipc.test.ts`.
- `no-network.test.ts` is `apps/web/src/vault/no-network.test.ts`.
- `vault.spec.ts` and `backup.spec.ts` are in `apps/desktop/e2e/`. They drive the unpackaged desktop app (Electron 45.5.0) against the built server.
- `personal.spec.ts` is `apps/web/e2e/personal.spec.ts`, in Chromium.

## What the vault is

- **Where it runs.** The vault key, the vault passphrase, the vault recovery key and the opened notes exist only in the desktop app's main process and in one window, the vault window, opened from the menu: Vault… (read in `apps/desktop/src/main.ts`, `openVault`). Its pages ship inside the app. The server never serves them (read in `apps/desktop/src/main.ts`: the vault window's session answers only files from the app's own `vault` folder).
- **What the server holds.** Per person, one row with a 32-byte check value of the key, and each vault note's ciphertext with its id, revision, size and times (read in `packages/core/src/db/migrations/0010_vault.ts`). The path, title, tags and body are inside the ciphertext, sealed with AES-256-GCM and bound to the person, the note and the revision, as Standard personal notes are (read in `apps/desktop/src/vault/store.ts`, which seals with `sealNote` from `@aios/core/device`).
- **Who reads it on the server.** Nothing. The personal list, search, export, import and a key rotation leave vault notes out, and a vault note's id answers "Not found" on every Standard route (checked by `vault-refusal.test.ts`: `the personal list shows the two Standard notes and the folder's, which it marks`, `a personal search that matches the vault note's text finds nothing in it`, `a personal export holds the three files that are not the vault's`, `reading the vault note by id is not found`, `a key rotation succeeds and leaves the vault revision byte for byte`). The database refuses to turn a Standard note into a vault note or back (`an update that makes a Standard note a vault note, or a vault note a Standard one, is refused`). The connector passes no key to any personal read, so a personal id is "Not found" there with or without a vault (read in `apps/server/src/connector/tools.ts`).
- **What a browser shows.** One line under the personal list: how many vault notes the person has and that they open in the desktop app. In the desktop app's notes window the line says to open them from the menu: Vault. The page never asks for a vault note (checked by `personal.spec.ts`: `a person with two vault notes is told so under their personal list, and neither is listed`, `no request the page makes names /api/vault/notes`).
- **Search** runs in memory in the app's main process, rebuilt at each unlock, with the matching the server's personal search uses. Nothing is indexed on disk (read in `apps/desktop/src/vault/store.ts`; checked by `store.test.ts`: `search finds a word in a body, a title and a path, in any letter case, and stops at 20`).

## What it protects, and from whom

In connect mode the vault protects what a vault note says from:

- whoever runs the server, an owner or administrator, anyone with the database or a database backup, and the pepper (inferred from what the server holds, above);
- the pages the server serves, the web UI included. A page the server serves cannot open the vault window, frame it, navigate to it, read its storage or call its channels (checked by `vault.spec.ts`: `spike: the served page cannot reach the vault window, and the vault window reaches no network`, and by `ipc.test.ts`: `a vault channel is refused from app://aios and from app://shell, in both modes`, `a vault channel is refused from a frame inside the vault window and from another window at an app://vault address`).

In standalone it protects a vault note from the local connector and anything else that reads notes through the app's own server, and from anyone who holds the database or a backup (inferred from the same; the backup checked by `backup.spec.ts`, under "Backups and restores").

The vault's guarantee holds only in the signed desktop app (the design's "Personal-space encryption"). macOS releases are signed and notarized. No release has the vault yet: the latest, 0.1.3, was made before it (read in tag `desktop-v0.1.3`, which has no `apps/desktop/src/vault`). Windows builds are unsigned (`deploy/DESKTOP.md`, section 3), so on Windows nothing ties the app a person runs to this project.

## The proof that the key does not leave

`vault.spec.ts`: `the server never receives a vault key`. Run locally, and it passed. It passed in CI on macOS and on Windows, in run 47266938680 at `d5f1764`.

The app runs in connect mode against a server behind a recording proxy, `apps/desktop/e2e/proxy.ts`, which keeps the method, the address, every header and the body of every request. In one run the app makes a vault, saves a note whose body holds a random canary, reads it, searches for it, shows the vault recovery key again, deletes a second note and restores it from "Recently deleted", is locked by an emitted `lock-screen` and unlocked, exports, changes the passphrase, locks, unlocks, quits, then a second data folder signs in as the same person, recovers with the vault recovery key, and deletes the vault.

Then six values are searched for: the vault key, the vault recovery key with and without hyphens, both passphrases and the canary. Each is searched as raw bytes, as hex in either case, and as base64 and base64url at each of the three byte alignments, so a value inside a longer encoded field is found too (checked by `vault.spec.ts`: `the leak search finds a value at each byte alignment, and nothing in noise`). They are searched in:

- every recorded request: its address as sent and decoded, its headers and its body. In the local run, 79 requests, 64 of them from the app and 25 to `/api/vault`. The rest were the test's own browser approving the two sign-ins. The test fails unless the vault's create, note save, note delete, deleted listing and vault delete all went through the proxy;
- the server's log files, two in that run, since the server is stopped once to dump its database;
- a dump of the server's database while it holds the vault, and another after the vault was deleted. The test checks that the first dump holds the check value the app posted and the second does not;
- each app's own log, `<userData>/logs/app.log`;
- the addresses the app asked the system to open (`shell.openExternal`, replaced by a recorder in `apps/desktop/e2e/connect-helpers.ts`).

None was found. The app's other ways out are covered the same way: the address check and the sign-in exchange go to the server's address, which is the proxy, and an unpackaged app runs no updater (read in `apps/desktop/src/update.ts`, `updatePlan`).

The test was shown to fail. With `confirm` changed to send the key beside the check value, as base64url, it failed with "request 24, POST /api/vault: the vault key as base64@0" and "… as base64url@0". The change was taken out and `git diff` showed nothing left of it (research record, "Vault plan, Task 7").

What it does not show:

- That no plaintext leaves. It samples one canary. The argument for plaintext is the structure: the vault window's code reaches no network and imports no API client (checked by `no-network.test.ts`: `the vault window's code reaches nothing that can use the network`), its session cancels every request but its own files, and the main process seals before it sends.
- The mail a vault's delete sends. The test server has no mailer. The server builds that mail from the count and the time, and the search shows the server never got the key.
- A packaged build, a person at a Windows computer, or a real network between two computers.

## The vault recovery key

- **What it is.** The vault key itself, written out: 52 characters in 13 groups of 4, from `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, whose last character carries four check bits (checked by `key.test.ts`: `a recovery key is 13 groups of 4 and reads back to the same 32 bytes`, `the fixed vector`). It is read back in lower case, with spaces, and with `O`, `I` and `L` typed for `0` and `1` (`a recovery key reads back in lower case, with spaces, and with O, I and L typed for 0 and 1`).
- **It is required before the first vault note.** The app shows it, and makes the vault only after it is typed back. Until then nothing is written or sent (checked by `session.test.ts`: `a new vault writes no file and sends nothing until the recovery key is typed back`, `a mistyped recovery key at confirm makes no vault`). This is the app's rule. The server takes a check value from any client that holds the person's session (read in `apps/server/src/http/routes/vault.ts`, `POST /api/vault`).
- **A typing slip is told from another vault's key.** About 15 slips in 16 fail the check bits and are called a typing mistake. The test requires at least 90% over every single-character change of one key (checked by `key.test.ts`: `a recovery key with one character changed is refused as mistyped`). A well-formed key of another vault is refused by the check value as "not this vault's" (checked by `session.test.ts`: `a well-formed recovery key of another vault is refused`; in the window by `vault.spec.ts`: `a mistyped vault recovery key says it has a typing mistake, and a well-formed key of another vault says it is not this vault's`).
- **Nobody else can recover a vault.** No wrap of the key is stored on the server (the design's "Owner decisions"). Recovery through custodians never covers the vault ([`RECOVERY.md`](RECOVERY.md)). A person who loses the vault recovery key and every computer where the vault opens has lost those notes. They can delete the vault and make a new one (see "Deleting a vault").
- **It is not a recovery code or a backup key.** Recovery codes open the personal space and are 8 single-use codes (read in `apps/web/src/pages/PersonalSetup.tsx`). Standalone's backup key opens a backup file. It is also 52 characters in groups of 4, in another alphabet, and is refused as a vault recovery key (checked by `key.test.ts`: `a standalone backup key is not read as a vault recovery key`; in the window by `vault.spec.ts`: `a backup key typed as the vault recovery key is told it is a different key`).
- **It can be shown again,** in the vault window, after the vault passphrase (checked by `session.test.ts`: `the recovery key is shown again for the right passphrase and refused for a wrong one`; `vault.spec.ts`: `the vault recovery key is shown again after the passphrase, and is the one the person saved`).
- **Where it can leak.** On paper. On the clipboard: copying it puts it where other programs can read it, and clipboard history or sync can keep it or send it to other devices (the window says so, read in `apps/web/src/vault/pages.tsx`). In any page but the vault window: a page the server serves can draw a lookalike form. The vault window's title is set by the app and cannot be changed by its page (checked by `vault.spec.ts`: `the window's title stays Vault when the page sets another`), and every form that takes the passphrase or the key says "Type these only in this window, opened from the menu. No other page will ask for them." (read in `apps/web/src/vault/pages.tsx`; on the form that makes a vault, checked by `vault.spec.ts`: `two vault passphrases that do not match are refused in the page, and nothing is sent`).
- **A vault recovery key that leaks cannot be cancelled.** No key rotation is built. The remedy: export, delete the vault, make a new one, and enter the notes again by hand, since the vault has no import. Anyone who kept the old ciphertext, a database backup included, can still open the old notes with the old key (inferred from the plan's call 13; not run).

## The vault passphrase and the key file

- **On each computer the key rests in one file,** `<app folder>/vault/<32 hex characters>.bin`, named from the server's origin and the person's id. In standalone the origin is the word `standalone` (read in `apps/desktop/src/vault/keyfile.ts`, `keyFilePath`, and `apps/desktop/src/main.ts`). Two origins, or two people, have two files (checked by `keyfile.test.ts`: `two origins, or two users, have two files`).
- **The file holds the key wrapped under the vault passphrase,** with Argon2id at 65,536 KiB, 3 passes and 1 lane, from `hash-wasm` 4.13.0, and the wrap is bound to the origin and the person (read in `apps/desktop/src/vault/key.ts`; checked by `key.test.ts`: `a wrapped key opens with its passphrase and bind`, `a wrap does not open under another origin or another user`). A wrap whose stored settings are below 19,456 KiB or 2 passes is refused before any derivation (`a wrap whose stored settings are below the floor is refused before any derivation`). One derivation took 120 to 281 ms in the main process of a started app on an Apple M3 Pro (research record, "Vault plan, Task 3"). Electron's own `crypto.argon2` refuses to run in Electron 45.5.0 (the plan's "Checked for this plan").
- **The wrap is then sealed with the system's secure storage** (`safeStorage`) and written with mode 0600 (read in `keyfile.ts`; checked by `keyfile.test.ts`: `the key file is 0600`). On macOS that keeps the file from other programs (inferred from Electron's `safeStorage` page). On Windows it does not: see "Windows".
- **The app never overwrites or deletes a key file.** A file that would be replaced is renamed to `<name>.bin.old-<time>`, with `-1`, `-2` added when that name exists (checked by `keyfile.test.ts`: `a second write keeps the first file beside it under an .old- name`; the suffix read in `keyfile.ts`). A key the server's check value does not match is refused and the file left as it is (checked by `session.test.ts`: `a key file whose key the server's check value does not match is refused and left in place`). A server that says there is no vault, to a computer that holds a key file, gets a page of its own and never the set-up page (`a server that says there is no vault to a device with a key file gives orphan-key, never none`).
- **The passphrase is per computer.** A second computer asks for the vault recovery key and a passphrase of its own (checked by `session.test.ts`: `a second device with no key file is asked for the recovery key, and the right one opens the notes of the first`; in two data folders by `vault.spec.ts`: `a second data folder signed in as the same person asks for the vault recovery key and then shows the note`). A forgotten passphrase is replaced the same way (`forgetting the passphrase, the vault recovery key and a new passphrase open the vault`). Changing it needs the current one (`session.test.ts`: `a changed passphrase opens the vault and the old one does not`).
- **A new server address needs the vault recovery key again,** since the key file belongs to one origin. The check value binds the person and not the address, so the typed key is still accepted at the new address (read in `keyfile.ts` and `key.ts`, `checkValueOf`; not run). Standalone and an organization's server are two vaults: each server holds its own. A key file is not removed by a switch, so returning to the same server finds it again (read in `keyfile.ts`; not run).

## The check value

The server holds one 32-byte value per vault: HMAC-SHA-256 of the person's id, under a key derived from the vault key with HKDF-SHA-256 and the info `aios vault check v1` (read in `key.ts`, `checkValueOf`; checked by `key.test.ts`: `the fixed vector`, `the check value differs for another user and for another key`). Nothing opens from it, and it is one-way over 256 random bits.

What it is for: a second computer learns that a vault exists and asks for the key instead of making another, a typed key is known right or wrong while the vault holds no note, and an old key file from an earlier vault of the same account is refused. It guards against mistakes, not against the server: a server can swap it and make a computer refuse a good key, and a server that kept the check value of a vault the person deleted can put it back, and a computer then accepts that older vault's key (the plan's call 6; not run). Making a vault writes one audit row with no key material (checked by `server vault.test.ts`: `making a vault writes one audit row and no key material`).

## Locking

- **The vault locks** when its window closes, at "Lock", when the app quits, and at every change of session, server or mode. The key's buffer is zero-filled and the window is destroyed (checked by `session.test.ts`: `lock zero-fills the key, drops a pending begin and empties the store`; `vault.spec.ts`: `closing the window locks the vault, and reopening asks for the passphrase`, `a vault opened again before its closed window is gone asks for the passphrase`, `Lock destroys the window`, `signing out in the notes window closes the vault window, and says which note's changes were lost`). A session that changes under it locks it before another person's session could send anything (`session.test.ts`: `the session locks, with the reason session-changed, when the server answers 401, when it answers that the person is no longer a member, and when the origin changes`).
- **What a lock does not clear.** Copies the runtime made, of the passphrase, the opened notes and the search, stay in the main process's memory until it reuses that memory or the app quits (the plan's call 20, from the research; not measured). A zero-filled buffer no longer shows in a heap snapshot, and a string copy does (research record, "Encrypting the personal space").
- **A screen lock, sleep or a switch of user** locks the vault and keeps the window, so unsaved text comes back after the passphrase. While locked the page shows neither the notes nor the unsaved text (checked by `vault.spec.ts`: `a screen lock locks the vault and keeps the window, and the passphrase brings back the unsaved text`, with `lock-screen`, `suspend` and, on macOS, `user-did-resign-active` emitted in the main process). Whatever the window showed can stay in its process's memory until the window closes (inferred). Which events macOS sends when a person locks the screen by hand was not run. On Windows the test passed in CI run 47266938680, and no screen was locked by hand.
- **No idle timer.** A window left open on an unlocked screen stays open (the design's "Owner decisions").
- **Closing with unsaved text asks first** (checked by `vault.spec.ts`: `closing the window with unsaved text asks first, and Keep editing keeps the text`).

## Notes, saves and "Recently deleted"

- **Two computers edit one note.** The later save is refused as stale, and the window keeps the person's text with the newer version below it (checked by `store.test.ts`: `a save on a stale revision keeps the newer note and reports it`; `vault.spec.ts`: `two devices edit one note, and the second save shows both versions`).
- **Paths are the app's rule.** The server cannot read a path. The app refuses a second note at a path it holds (`store.test.ts`: `a second note at a path already used is refused before anything is sent`). Two computers can still make one path at once: both are listed and both are exported (`two notes at one path are both listed, and the export holds both`).
- **"Recently deleted"** lists the newest 100 vault notes deleted in the last 30 days (checked by `core vault.test.ts`: `the deleted listing holds a note deleted today with its ciphertext, not one deleted 31 days ago, and at most 100`). Restoring one makes a new note with the same text and no history (`store.test.ts`: `a deleted note is listed as recently deleted with its title, and restoring it makes a new note with the same text`; `vault.spec.ts`: `a deleted note is in Recently deleted, and Restore brings it back to the list`). A deleted note's ciphertext stays on the server until the person deletes the vault or is purged: the application's database role cannot remove a row (read in `0002_notes.ts` and `0010_vault.ts`).
- **No count of deleted notes stops a vault from opening** (checked by `core vault.test.ts`: `a listing with no since holds no deleted note, with 5,001 deleted notes seeded`; `remote.test.ts`: `a vault with 5,001 deleted notes opens, and a refresh that carries 5,001 deleted marks succeeds`).
- **A revision that opens under no key** is passed over: the note shows its last good revision, marked, and can be saved over (checked by `store.test.ts`: `a note whose newest revision opens under no key shows its last good revision, marked behind, and saving it succeeds`). A note with no revision that opens is counted, not listed (`a note with no revision that opens is counted and not listed`).
- **The export** is a zip of Markdown, written by the main process to a file the person picks, mode 0600, after the vault passphrase (checked by `vault.spec.ts`: `the export asks for the passphrase and writes a zip with the note's Markdown`). The server cannot see it, so it is not in the audit log (inferred).

## Deleting a vault

- **A person may delete their own vault** by typing "delete my vault", from "I do not have the recovery key". Every vault note and the vault's row go, one audit row is written, and a new vault can be made (checked by `server vault.test.ts`: `deleting the vault removes the notes and the row, writes one audit row, and a new vault can be made`, `deleting the vault without the words is refused`; `vault.spec.ts`: `a person without the vault recovery key deletes the vault by typing the words, and can make a new one`). The key file is moved aside (`session.test.ts`: `deleting the vault moves the key file aside, and the state is none`). A deleted vault cannot be brought back.
- **The mail.** Where the server has a mailer, the person is mailed at their account's address after the delete. Subject "Your vault was deleted". The text names the server's host and the time, says how many live notes the vault held, that deleted vault notes cannot be brought back, and "If you did not do this, someone is using your account. Tell an owner now." (read in `apps/server/src/http/routes/vault.ts`; checked by `server vault.test.ts`: `deleting the vault mails the person once, and a mailer that throws does not fail the delete`, `the mail says 1 note for one live note and no notes for none`). Without a mailer nothing is sent and the delete succeeds (`with no mailer the delete succeeds`). Standalone has no mailer (inferred: it sets no `SMTP_URL`).
- **It asks for nothing a stolen session lacks.** Anyone with the person's session can delete vault notes or the vault (the plan's call 23).

## The `VAULT` setting

`VAULT` is `true` or `false`, default `true` (read in `packages/core/src/config/config.ts`). `compose.yaml` passes it from `deploy/.env` to `migrate` and `app`, and the chart takes it as `env.VAULT` (read in `deploy/compose.yaml`; checked by `deploy/chart/check.mjs`: `VAULT is an accepted env name`). Standalone sets no `VAULT`, so there it is on (read in `apps/server/src/standalone.ts`, which builds its settings with `loadConfig`, and `apps/desktop/src/main.ts`).

With it off, nobody can make a vault, save a vault note or restore one. People who have vault notes can still unlock, read, export and delete them, and delete the vault (checked by `server vault.test.ts`: `with the vault off, a person reads and deletes and cannot write`; `session.test.ts`: `with the vault off a person unlocks, reads, exports, deletes a note, and cannot save or restore`; `vault.spec.ts`: `with VAULT=false the window opens the vault, shows the note and has no Edit`). Turning it off deletes nothing. The ciphertext stays until each person deletes their vault or is purged.

**Retention and legal hold.** An organization cannot read or produce vault notes, and turning the vault off does not make existing ones producible. An organization with retention or legal-hold duties should decide before people write vault notes whether to turn it off (inferred from the above).

**A person who leaves.** A removed member is refused on every vault route (checked by `server vault.test.ts`: `a removed member, and a person whose session was revoked, are refused on every vault route`). Their vault ciphertext is kept like their other personal notes, and a purge deletes it with the vault's row (checked by `vault-refusal.test.ts`: `a purge deletes the vault note too`; `core vault.test.ts`: `a purge deletes the vault_keys row`).

## Limits

- 5,000 live vault notes, 64 MiB of live ciphertext per person, and 2.5 MiB for one note's ciphertext, on the server (checked by `core vault.test.ts`: `the 5,001st live note is refused, and deleting one makes room`, `a save that would pass 64 MiB of live ciphertext is refused, and deleting a note makes room`; `server vault.test.ts`: `a nonce of 11 bytes, a ciphertext of 16 bytes and one a byte over the limit are refused`).
- 1 MiB of body for one note and 50 MiB of opened text, in the app. A vault already past 50 MiB still opens, to read, export and delete (checked by `store.test.ts`: `a save that would pass 50 MiB is refused before anything is sent, and one that makes the vault smaller is not`, `a vault already past 50 MiB opens, lists and exports`).
- Every unlock downloads every live note. 5,000 notes of 10,000 characters opened in 802 ms and took about 49 MiB of heap, under Electron 45.5.0's Node against the real routes in one process, not in a started app (research record, "Vault plan, Task 4").
- The app bounds what the server sends: the size of each answer, the number of pages, a cursor seen before, the shape of each note (checked by `remote.test.ts`: `a next cursor seen before stops the listing`, `a listing past 200 pages stops`, `an answer larger than the page limit is refused before it is parsed`, `a head with a malformed id, a revision of 0, a short nonce or an oversized ciphertext is dropped and counted`). A hostile server can stop the vault opening, not hang the app.
- No import into the vault.

## The vault window's network blocks

The vault window has its own session, kept in memory only. That session cancels every request whose address does not start `app://vault/`, sends anything else through a proxy at `127.0.0.1:9` where nothing listens, refuses downloads, and serves its pages with the policy `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`. The window's WebRTC policy is `disable_non_proxied_udp` (read in `apps/desktop/src/main.ts`). Its preload is its only way out, and its channels answer only the vault window's own main frame (checked by `ipc.test.ts`, as above).

What the spike recorded, from the vault window against listeners on 127.0.0.1 and on the computer's network address (research record, "Vault plan, Task 5"; kept as `vault.spec.ts`: `spike: the served page cannot reach the vault window, and the vault window reaches no network`):

- With every block in place, `fetch`, a `WebSocket`, `navigator.sendBeacon`, a `dns-prefetch` and a `preconnect` link, a download and an `RTCPeerConnection` with a STUN server reached neither listener, and the offers held no candidate.
- With the proxy and the WebRTC policy both taken out, the STUN requests got out to both addresses. Which of the two alone stops them was not run.
- The link hints named addresses, so no DNS query was possible. No claim is made about DNS.

## Backups and restores

On the organization's server, vault notes are rows like any other: a database backup holds their ciphertext and the check values, and never a key ([`README.md`](README.md), "Backups"; inferred from what the server holds).

In standalone (checked by `backup.spec.ts`, run locally, and in CI run 47266938680 on macOS and Windows):

- `a backup taken with a vault holds the ciphertext and no vault key`. The test opens the backup with its key, finds each vault note's ciphertext in the database inside it, and searches it, the stored secrets included, for the vault key, the vault recovery key, the vault passphrase and the note's text in the forms above. None is there.
- `a restore into a new data folder asks for the vault recovery key`, and the note opens after it.
- `a restore on the same computer of a backup that holds the same vault opens with the passphrase as before`. A restore leaves the key file where it is.
- `a restore on the same computer of a backup made before the vault was deleted and made again refuses the key on this computer and asks for the vault recovery key`. The window says "The key on this computer does not match your vault. A backup from before this vault was restored. Type the vault recovery key to go on." The old vault's recovery key opens it.
- `a restore of a backup made before any vault existed shows the key this computer holds as one the restored notes do not know, and offers to set it aside`.

So a backup file and its backup key do not open vault notes. On a new computer the vault needs its recovery key as well as the backup.

## What the vault does not protect against

- **A stolen computer with the vault open,** or someone at it.
- **Another program running as the person while the vault is open.** It can read the app's memory. On Windows this is the main risk: see below.
- **The vault recovery key** wherever it was written or copied, and a passphrase or key typed into any page but the vault window.
- **Swap and sleep files on a disk that is not encrypted,** which can hold what the main process had in memory (inferred; not run).
- **A server, or anyone with the person's session, that deletes notes or the vault.** "Recently deleted" answers a mistake. A revision that opens under no key, written before a delete, keeps a note off that list, and so do 100 later deletes (the plan's call 23).
- **A server that withholds a note, answers an older revision as the newest, or shows two computers different versions.** The binding stops a swap between notes, revisions or people. Nothing notices a rollback (the plan's call 16; not built).
- **A server that puts back the check value of a vault the person deleted** (see "The check value").
- **A hostile app update.** Whoever can ship the app can read the vault. macOS updates are signed (`deploy/DESKTOP.md`).
- **Screen capture.** The window asks to be hidden from capture. That hides it on Windows, and programs that capture through ScreenCaptureKit on current macOS still see it (read in `main.ts`, `setContentProtection`; the effect inferred from Electron's page, not run).
- **Debugging.** A packaged app started with `--remote-debugging-port` or `--remote-debugging-pipe` writes one line to its log and quits (checked by `vault.spec.ts`: `a packaged build started with a remote-debugging switch quits`, against the output of `pnpm --filter @aios/desktop package:dir`; the test skips where that build is absent). On a signed macOS build that closes the documented way in. It does not protect on Windows.

## Windows

Said plainly: on Windows another program running as the same person can read the app's memory and replace its files, the key file's seal does not keep such a program out, and the exit on a debugging switch does not stop it (inferred from Electron's `safeStorage` page and the plan's call 25; not run). The vault passphrase is what protects the key file there. Windows builds are unsigned.

The whole desktop end-to-end suite, vault tests included (the window, the isolation spike, locking, recovery, the proof), passed on `windows-latest` in CI run 47266938680, in the unpackaged app, unsigned. The debugging-switch test skips there, as on macOS in CI, since no packaged build is present. Not run: a person at a Windows computer.

## What was run, and what was not

### Run

"Run locally" means on one Apple Silicon Mac, at the working tree of 2026-12-03, against the test PostgreSQL container. "In CI" means at the merged head `d5f1764` (PR 37, merged as `be85849`): jobs `check` and `browser` of workflow `CI`, run 47266938653, and the desktop tests on `macos-latest` and `windows-latest` of workflow `Desktop`, run 47266938680.

- **The database and the routes,** on PGlite and PostgreSQL: the whole core suite and the whole server suite, with `vault-refusal.test.ts`, `core vault.test.ts` and `server vault.test.ts` in them. Run locally, and in CI (`check`).
- **The device's key, key file, remote, store and session,** in Node: the whole desktop unit suite. Run locally, and in CI on macOS and Windows, where one test of the connect client, not of the vault, skips.
- **The vault window's import rule:** the whole web unit suite, with `no-network.test.ts`. Run locally, and in CI (`check`).
- **The window, the isolation, the proof and the backups** in the unpackaged app: the whole desktop end-to-end suite, with `vault.spec.ts` and `backup.spec.ts`. Run locally, and in CI on macOS and Windows, where the debugging-switch test skips.
- **The line in the web UI:** the whole web browser suite, with `personal.spec.ts`. Run locally, and in CI (`browser`).
- **The setting in the chart:** `deploy/chart/check.mjs`. Run locally, and in CI (job `render` of workflow `kubernetes`, run 47266938656).

### Not run

- **A person at a Windows computer.** The desktop tests passed on `windows-latest` in CI (see "Windows").
- **A person on a second real computer.** The two-computer tests run two data folders on one Mac, side by side.
- **A pod.** The vault routes have not run on a cluster.
- **The vault window inside a packaged build.** The debugging-switch test runs a packaged build, and opens no vault there.
- **A screen locked by hand,** and so which events macOS sends for it.
- **Which of the proxy and the WebRTC policy alone stops the STUN requests.**
- **A screen reader** in the vault window. Axe found no violation in each of its states (checked by `vault.spec.ts`: `the vault window has no accessibility violations`).
- **The compose stack with `VAULT` set.** `compose.yaml` was read and the chart rendered.
