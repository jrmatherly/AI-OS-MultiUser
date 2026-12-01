# The desktop app

`apps/desktop` is an Electron app that runs the server itself (standalone) or signs in to a server. This page is for the people who build and test it. Each step says whether it was run, and where.

## Build a packaged app

```sh
pnpm --filter @aios/desktop package:dir     # release/mac-arm64/AIOS.app, or release/win-unpacked/
pnpm --filter @aios/desktop check:packaged  # starts it, waits for the window to load, fails on any TCP listener
```

Run on macOS (Apple Silicon) on 2026-12-01. Not run on Windows.

The build is unsigned. On Apple Silicon the fuse step signs it ad hoc so it starts.

## Browser tests

```sh
pnpm --filter @aios/desktop e2e   # builds, then drives the unpackaged app with Playwright
```

Each spec starts the app on a fresh `--user-data-dir` and goes through the real first run: "On this computer only", then the personal space. They use the real `safeStorage`, so on macOS they add an entry to the login keychain. No keychain prompt appeared in these runs. `standalone.spec.ts` covers the first run, a second launch, a second copy, deleted secrets, a killed server and a broken database; `backup.spec.ts` covers backups and restores; `transport.spec.ts` covers the transport and the hardening. The tests answer the native open and save dialogs by replacing `dialog.showOpenDialog` and `dialog.showSaveDialog` from Playwright, which a packaged build cannot be driven to do. One test stops a restore halfway with `AIOS_TEST_STOP_AFTER_MOVE=1`; the app reads that variable only when `app.isPackaged` is false (read here). Run on macOS (Apple Silicon) on 2026-12-01. Not run on Windows.

## Switches

- `--mode=standalone` or `--mode=connect` will pick the mode when none is saved yet (planned). `check:packaged` passes it. Today the app ignores it (read here): the first launch asks.
- `--check-only` starts the real server on a throwaway folder, with the pepper, the Better Auth secret and the account's password made in memory. It calls nothing in `safeStorage`, and the folder is removed when the server process exits (checked here, on an unsigned macOS build). A build signed with a Developer ID (macOS) or a valid Authenticode signature (Windows) is meant to ignore it. Not run: no signed build exists yet, and nothing was run on Windows.

## Where things live

All inside the app's `userData` folder (`~/Library/Application Support/<app name>` on macOS, or `--user-data-dir`):

- `data/`: the PGlite database (checked here, unpackaged).
- `secrets.bin`: the pepper, the Better Auth secret, the local account's password and the backup key, as one JSON value sealed by `safeStorage`, mode 0600. It is written to a temporary file, flushed and renamed (checked here, unpackaged). The secrets reach the server process in its start message, never in its environment (read here).
- `settings.json`: the chosen mode and later settings, no secret. A file that is not JSON or cannot be read is renamed `settings.json.bad` and the app starts from the defaults; a field of the wrong shape falls back to its default (unit tests).
- `logs/app.log`: the app's lines and the server's, cut to its last 5 MiB at each launch (unit test).
- `replaced-YYYYMMDD-HHMMSS/` (UTC): what a restore replaced, its `data/` and its `secrets.bin` together (checked here, unpackaged). Nothing deletes it.
- `restore-pending.json`, the restore's journal, and `data.incoming/` and `secrets.bin.incoming`: present only while a restore runs, or after one stopped (checked here, unpackaged).

## The first run and later starts

- The first launch shows a small window: "How do you want to use AIOS?". "On this computer only" saves the mode, writes `secrets.bin`, then starts the server, which makes `data/` and the local account `local@standalone.invalid`. The app signs that account in itself and opens the personal space: the person types only a passphrase (checked here, unpackaged). "Connect to my organization's server" is shown but not available yet (planned, Task 7).
- Each later launch opens on the personal space's unlock page. The session cookie is never saved, so every launch is a new session and the personal space starts locked (checked here, unpackaged).
- A second copy of the app hands over to the first and exits within 10 s (checked here, unpackaged). It takes the single-instance lock before anything else, so it reads nothing in `userData` (read here; its log has no line of its own). The first window is restored and shown. On macOS it does not take the keyboard when another app is in front, because macOS refuses that to a background app (checked here).
- Closing the window on macOS leaves the app and its server running; the dock icon opens the window again (read here, not run). Quitting asks the server to close the database and kills it after 5 s (checked here: the log ends with `server exited 0`).
- Settings… in the application menu opens the small window on the settings view (checked here, unpackaged).

## When the app does not start

What the small window says, and what the app does not do:

- No secure storage (`safeStorage.isEncryptionAvailable()` is false): "This computer has no secure storage for the app's keys, so AIOS cannot keep notes here safely." Nothing starts (unit test; not seen on a real machine). A `secrets.bin` that cannot be written (disk full, no permission) shows the same page, and the log says `the secrets could not be stored: <code>` (read here, not run).
- `data/` exists but `secrets.bin` is missing or cannot be opened: "The keys for the notes on this computer are missing. …" The app makes no new keys: `secrets.bin` still does not exist afterwards (checked here, unpackaged). The page offers "Restore from a backup" (read here, not run on this page).
- The database does not open: "The local database could not be opened. Your files have not been changed." Every file in `data/` is byte for byte as before (checked here, with a garbled `PG_VERSION`). The page offers "Restore from a backup" (read here, not run on this page). A local sign-in that fails after the server started shows the same page, and the log says `local sign-in failed` (read here, not run).
- The server process stops on its own: "AIOS stopped unexpectedly. …" with a "Start again" button and "Restore from a backup" (the restore button read here, not run on this page). The app does not restart it by itself (checked here, by killing the process). Opening Settings… meanwhile, closing the window and clicking the dock icon brings this page back (checked here, macOS).

## An unsigned macOS build cannot keep notes

Secure storage holds the keys that open the data folder (checked here, unpackaged, under Playwright).

Checked here: a second unsigned build, made after a code change and started on the first build's data folder, stopped at a login keychain password prompt on its first `safeStorage` call. The first build, and the app under Playwright, did not prompt.

Inferred, not checked: the keychain entry belongs to the first build's ad hoc signature, so any rebuild prompts. Test on a signed build when the data must survive a rebuild. This is why `check:packaged` passes `--check-only`.

## Backups and restore

- **The backup key.** 32 random bytes made with the other secrets and kept in `secrets.bin`. It is shown once, as 52 letters and digits in groups of 4, under the recovery codes when the personal space is set up, and the page says "A backup of this computer's notes can only be opened with this key. Keep it with your recovery codes. It is shown once." After the person confirms the codes it is never shown again: setting up new codes in Personal settings does not show it (checked here, unpackaged). A person who never sets up the personal space sees it in the small window, under the heading "Backup key", the first time they press "Back up now" or "Choose a backup folder"; "I have saved it" goes on (checked here, unpackaged, for "Back up now"). With `--check-only` no key is shown and no backup is written (read here).
- **The file.** `aios-backup-<key id>-YYYYMMDD-HHMMSS.aiosbackup`: the first line `AIOSBK1`, a line with the app's version and the date, then the database folder and the pepper, the Better Auth secret and the account password, all encrypted with AES-256-GCM under the backup key. The two lines are bound to it, so a changed line makes the file fail to open (unit tests). The key id is 8 characters of a hash of the key, not part of the key (unit test). The file does not hold the backup key, so it opens for nobody without it.
- **Backing up.** Settings…, "Back up now" asks where to save, starting in the backup folder or in Documents (checked here with the dialog answered by the test; the real dialog not driven). "Choose a backup folder" turns on a daily backup: at each launch more than 24 hours after the last one, the app writes one there and keeps the newest 7 made under the same key. A file made under another key (an earlier install, a cleared keychain) is never removed (unit tests). The settings page shows "Last backup: <date>" or "No backup yet", and a failed automatic backup shows there and in the log; the launch goes on (read here, not run). No automatic backup is written before the key has been seen (checked here, unpackaged).
- **Restoring.** "Restore from a backup" is on the first-run page, on the missing-keys, database and "AIOS stopped" pages, on the "restore did not finish" page and in Settings…. It is refused, with one sentence, while the app is starting or another restore runs, and while an earlier restore's journal is still there (unit test; the journal case checked here, unpackaged). The person types the key and picks the file. The app opens the file first, so the wrong file or key changes nothing: "That file is not an AIOS backup.", "The backup key does not open this file." or "This backup was made by a newer version of AIOS. Update the app, then restore." (checked here for the first two; the third by unit test). Then it stops the server, writes `restore-pending.json`, unpacks the database into `data.incoming/` and writes `secrets.bin.incoming`, moves `data/` and `secrets.bin` into `replaced-<time>/`, renames the incoming ones into place, removes the journal and starts. The personal space opens with the passphrase of the install the backup came from (checked here, unpackaged).
- **What a restore replaces is kept, with its own keys.** Without its own `secrets.bin` a replaced `data/` could never be opened again. To go back to it: quit AIOS, move the current `data/` and `secrets.bin` elsewhere, move the two from `replaced-<time>/` back, and start AIOS (checked here, unpackaged). A `secrets.bin` that could not be opened is kept the same way (unit test).
- **The journal.** `restore-pending.json` is written before anything else a restore does. It names the replaced folder and which of `data/` and `secrets.bin` were in place when the restore began. Recovery decides only from it: a file in place is the restore's copy only when its name was not in place at the start, or its original is still in the replaced folder; otherwise it is the original and is left alone.
- **An interrupted restore.** At the next launch, before anything else, the app reads the journal. If the restore had placed both new files, with each original still in the replaced folder, it only removes the journal. Otherwise it removes the incoming files, moves the originals back, removes the journal and shows "The restore did not finish. Your earlier notes are unchanged. Try again." with "Start again" (checked here, by stopping the app after the move). The only files a restore or its recovery removes are the restore's own copies and the journal. A restore that fails without a crash puts everything back at once and shows the same page.
- **Nothing is deleted, and a stop at any point recovers.** Checked here: the crash matrix in `apps/desktop/src/standalone/restore.test.ts` makes each file operation of a restore (its own roll-back included), then each operation of the next recovery, stop in turn, for five starting states (both files, keys only, data only, neither, data with keys that cannot be read): 1,448 runs. In every one the original `data/` and `secrets.bin` survive byte for byte, in place or in the replaced folder; after a clean recovery the folder is exactly as before the restore or exactly as restored, never one's data with the other's keys; while the journal is there no start is planned and no keys are written; and a second recovery changes nothing.
- **Left-over files.** If `data.incoming/`, `secrets.bin.incoming` or `restore-pending.json.tmp` exists with no journal (a restore from an earlier build, or files put there by hand), a restore refuses to start, names them, and leaves them; the person moves them out of the folder and tries again (unit test). A `restore-pending.json.tmp` alone means a restore stopped while writing its journal, before it did anything else; the next launch removes it (unit test, the crash matrix).
- **A restore that cannot be settled** (a file the system will not move, or a journal that cannot be read): the journal stays, the app shows "AIOS could not settle an earlier restore, so it starts nothing. Your earlier notes and their keys are in place or in a folder named replaced- and the date, in the app's folder. Nothing has been deleted. Choose Start again to try once more. Do not move or rename anything in that folder, and restore again only after this page is gone, or contact whoever set up this computer." and starts nothing. While the journal is there no start makes new keys (unit tests and the crash matrix). "Start again" tries again before anything starts (checked here, with a hand-made journal). A journal that cannot be read is left as it is, with every other file (checked here, unpackaged). A journal the folder contradicts (a hand edit, or a replaced folder moved or renamed, or a file added to it) is refused the same way before anything moves (unit tests). Hidden files, whose names start with a dot (Finder's `.DS_Store`, `._` files), do not count: they stay in the replaced folder, which then stays too (unit tests). Every state a stopped restore or roll-back leaves passes that check (the crash matrix).
- **Versions.** A backup records the app's version. A prerelease or build suffix (`0.2.0-beta.1`) is allowed and the comparison uses `major.minor.patch`, so a backup opens in the same release and later ones; one from a later release is refused. The app never writes a backup whose version it could not read back (unit tests).
- **Power loss** is not tested. The journal's folder entry is flushed before files move (checked here: unit test of the call order).
- **Not run:** a database near 1 GiB (the whole backup is held in memory), a backup folder on a removable or network drive, the real save and open dialogs, a backup from another computer, anything on Windows.
