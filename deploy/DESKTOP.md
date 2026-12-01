# The desktop app

`apps/desktop` is an app for macOS and Windows. It keeps your notes on your own computer, or it signs in to your organization's server. This page is for the people who install it, test it and build it.

Each statement says how it is known:

- **checked here**: run on a Mac with Apple Silicon (macOS 27.2) on 2026-12-01, unpackaged unless it says packaged.
- **unit test** or **server test**: a test in the repository checks it.
- **run in CI**: a GitHub Actions job ran it. Nothing is marked so yet.
- **read here**: read in the code or a file, not run.
- **from** a named page: read in someone else's documentation, not run.
- **not run**: nobody has done it yet.

Nothing on this page was run on Windows.

## 1. What the app is

The first launch asks "How do you want to use AIOS?" with two choices (checked here):

- **On this computer only** (standalone). The app runs its own copy of the server and keeps the notes on this computer. "Your notes stay on this computer. Nothing is sent to a server." The choice saves the mode, writes `secrets.bin`, then starts the server, which makes `data/` and a local account, `local@standalone.invalid`. The app signs that account in by itself and opens the personal space: you type only a passphrase (checked here).
- **Connect to my organization's server** (connect mode). The app signs in through your browser and shows that server's notes. Your notes stay on the server. See "Connect mode" below.

**The personal space starts locked at each launch**, in both modes. In standalone the session cookie is never saved, so every launch is a new session and opens on the unlock page (checked here). In connect mode the app asks the server to lock it before it opens the window (checked here; details below).

### Where things are kept

All inside the app's folder: `~/Library/Application Support/@aios/desktop` on macOS (checked here: the packed `package.json` has no `productName`, so Electron names the folder after `@aios/desktop`), or the folder given with `--user-data-dir`. On Windows it is `%APPDATA%\@aios\desktop` (inferred from Electron's rule, not run).

- `data/`: the local database, PGlite (checked here).
- `secrets.bin`: the pepper, the Better Auth secret, the local account's password and the backup key, as one value sealed by the system's secure storage (`safeStorage`), mode 0600. It is written to a temporary file, flushed and renamed (checked here). The secrets reach the server process in its start message, never in its environment (read here).
- `settings.json`: the chosen mode, the server's address (`serverUrl`), the connector switch and port, the backup folder and the last backup's date. No secret. A file that is not JSON or cannot be read is renamed `settings.json.bad` and the app starts from the defaults. A field of the wrong shape falls back to its default (unit tests).
- `connect.json`: connect mode's saved session, one record naming the server's origin and holding its cookies, sealed by secure storage and stored base64, mode 0600, written to a temporary file, flushed and renamed (unit tests; the file checked here holds no cookie name after a sign-in). A record for another origin is removed before any request is sent (unit test, and checked here).
- `logs/app.log`: the app's lines and the server's, cut to its last 5 MiB at each launch (unit test).
- `replaced-YYYYMMDD-HHMMSS/` (UTC): what a restore replaced, its `data/` and its `secrets.bin` together. Nothing deletes it (checked here).
- `restore-pending.json` (the restore's journal), `data.incoming/` and `secrets.bin.incoming`: there only while a restore runs, or after one stopped (checked here).

### Starting, quitting, a second copy

- A second copy of the app hands over to the first and exits within 10 s (checked here). It takes the single-instance lock before anything else, so it reads nothing in the app's folder (read here; its log has no line of its own). The first window is restored and shown. On macOS it does not take the keyboard when another app is in front, because macOS refuses that to a background app (checked here).
- Closing the window on macOS leaves the app and its server running; the dock icon opens the window again (read here, not run). Quitting asks the server to close the database and kills it after 5 s (checked here: the log ends with `server exited 0`).
- Settings… in the application menu opens the small window on the settings view (checked here).
- There is no tray icon and no login item (read here).

### When the app does not start

What the small window says, and what the app does not do:

- No secure storage (`safeStorage.isEncryptionAvailable()` is false): "This computer has no secure storage for the app's keys, so AIOS cannot keep notes here safely." Nothing starts (unit test; not seen on a real machine). A `secrets.bin` that cannot be written (disk full, no permission) shows the same page, and the log says `the secrets could not be stored: <code>` (read here, not run).
- `data/` exists but `secrets.bin` is missing or cannot be opened: "The keys for the notes on this computer are missing. …" The app makes no new keys: `secrets.bin` still does not exist afterwards (checked here). The page offers "Restore from a backup" (read here, not run on this page).
- The database does not open: "The local database could not be opened. Your files have not been changed." Every file in `data/` is byte for byte as before (checked here, with a garbled `PG_VERSION`). The page offers "Restore from a backup" (read here, not run on this page). A local sign-in that fails after the server started shows the same page, and the log says `local sign-in failed` (read here, not run).
- The server process stops on its own: "AIOS stopped unexpectedly. …" with "Start again" and "Restore from a backup" (the restore button read here, not run on this page). The app does not restart it by itself (checked here, by killing the process). Opening Settings… meanwhile, closing the window and clicking the dock icon brings this page back (checked here).

### Connect mode

The app signs in to an organization's server through your own browser and shows that server's web UI in its window. Checked here by `connect.spec.ts` against the built server on `http://localhost` with the web tests' seed. Nothing below was run against an `https` server.

- **The address.** "Connect to my organization's server", then "Server address". A bare host gets `https://`; only the origin is kept. `http` is accepted only for `localhost`, `127.0.0.1` and `[::1]` (unit tests). Before saving it the app asks the address for `/readyz` and `/api/sign-in-options`: "The server at {host} did not answer." or "{host} answered, but it is not an AIOS server." (unit tests; the second checked here). The error is tied to the field, and the address typed stays in it (checked here).
- **Signing in.** "Sign in with your browser" opens `<server>/sign-in` with the desktop query in the system browser, through the app's one call of `shell.openExternal`, which opens only the chosen server's pages and this project's release page (unit tests). Each attempt makes a new verifier and state; a link from an earlier attempt is ignored (unit tests). You sign in there if needed and approve on "Sign in to the AIOS app". The browser hands the app `aios:/auth/callback#token=…`. The app checks the state, then sends the code and the verifier to `/api/auth/electron/token` from its main process, with `Origin: aios:/` and no cookie, and keeps the session cookie from the answer in its own jar (checked here, with a Playwright Chromium page as the browser and the link delivered by emitting `open-url`). The app's session is not the browser's, so its personal space starts locked while the browser's stays unlocked (checked here). The app does not use `@better-auth/electron`'s client; it speaks the same wire format itself (read here).
- **The link.** A packaged build registers itself for `aios:` links (`setAsDefaultProtocolClient`, and `protocols` in `electron-builder.yml`); an unpackaged build never does (unit test). With `protocols`, a running packaged build got `open "aios:/auth/callback?x=1"` in `open-url` and no second copy started (checked here, packaged, Task 1). macOS delivers the link with `open-url`; Windows hands it to a second copy, whose arguments the app reads for that link only (unit test; not run on Windows). A link with an unknown state, another path or a token that is not JSON does nothing and shows nothing (unit tests; the unknown state checked here). Nothing taken from the link is opened or fetched: the code goes to the configured server only (unit test). **The real link from the system browser back to the app has not been run, on either system. It is part of the acceptance run with the signed build.**
- **The browser does not come back.** After 2 minutes the view says "The browser did not return to AIOS. Another program may have taken the link, or the tab was closed." with "Try again", which starts a new attempt (unit test with a fake clock; the 2-minute timer in the app not run).
- **What is stored.** `serverUrl` in `settings.json`, and the session in `connect.json` (see "Where things are kept"). The cookies never reach a page: `document.cookie` is empty (checked here). The server's pages get no `window.aiosDesktop` and no preload (checked here).
- **A restart** stays signed in, and the app locks the personal space at launch, because the server may still hold the key for the saved session (checked here: unlocked, quit, started, locked). The window opens only when the server answers the lock with a 2xx. A 401 shows the Sign in view. Any other answer, or none, shows it with "The server did not confirm that your personal space is locked, so AIOS did not open it. Try again.", and Try again asks the server again. The window stays closed on that page whatever opens it: the dock icon with no window, a second copy, Try again while the server still fails (checked here, with a test server that answers the lock route 500, then 200). One state decides it, `signed-out`, `unconfirmed` or `ready`: a saved session starts `unconfirmed`, only a 2xx lock at this launch or a sign-in made in this run makes it `ready`, and a 401 from the lock or from `GET /api/me`, Sign out, "Forget this server" or another server make it `signed-out` (unit tests). A server that never answers the lock with a 2xx or a 401 (an older server without the route answers 404) keeps you on that page; "Forget this server" or "Switch mode" in Settings… is the way out (unit test of the decision; read here, not run against such a server). A saved session that cannot be read or removed at launch is logged by its error code and the Sign in view is shown (checked here).
- **Signed out again.** When the web UI goes to `/sign-in` (after Sign out, or after any 401), the app forgets the session and shows its own "Sign in" view (checked here: Sign out, and a member removed by an owner on the server, signed out at the next page). When the session or the server is gone (signed out, "Forget this server", a restore, the server process stopping) the app destroys the notes window rather than closing it, so a page that holds its unload cannot keep it open (checked here for Sign out and for the server process stopping, with a page that cancels `beforeunload`; "Forget this server" and a restore read here).
- **A changed server address.** If `serverUrl` in `settings.json` is changed by hand, the saved session belongs to the old origin: the app removes it before any request, and the new server receives no cookie (checked here, with a recording server).
- **Switching.** Settings…, "Switch mode", saves the other mode and restarts the app. Each mode keeps its own state: the standalone `data/` is not touched in connect mode, and the server's address is kept in standalone (checked here, with the restart replaced by the test and the app started again). "Forget this server" clears the session, the jar and `serverUrl` (checked here for `serverUrl`; the rest by unit test).
- **Compressed answers.** `net.request` hands over a gzip body decoded and keeps `content-encoding` and `content-length`; when `content-encoding` is present the app drops both, so the page reads the body once and sees no false header. An uncompressed answer keeps its `content-length` (both checked here with a local server).
- **Cookies from other servers.** The address check runs on a session of its own, and only one runs at a time. The jar takes a redirect's cookie only from the current server's origin (checked here).
- **Not run:** the real `aios:` link from a browser, a packaged build in connect mode, an `https` server, single sign-on through the app, a computer without secure storage, Windows. `--check-only` never enters connect mode (read here).

## 2. Install on macOS

- **Apple Silicon only.** The build is `arm64`; there is no Intel build (read here: `electron-builder.yml`).
- **What you download.** `AIOS-<version>-arm64.dmg`, and `AIOS-<version>-arm64-mac.zip` for updates (checked here: both built by `package`).
- **Signing.** From Task 12 the app is signed with a Developer ID and notarized (planned, not done). Today's build is not signed: electron-builder skips signing (`identity: null`) and the fuse step re-signs it ad hoc so Apple Silicon starts it (checked here: `codesign -dv` says `Signature=adhoc`, `flags=0x2(adhoc)`). macOS blocks an app that is not notarized until you allow it in System Settings (from Apple's support pages, not run: the DMG was not mounted and the app was not installed in `/Applications`).
- **The hardened runtime** (`hardenedRuntime: true`, with `build/entitlements.mac.plist`, which holds only `com.apple.security.cs.allow-jit`) applies only when the build is signed. The unsigned build carries neither the runtime flag nor the entitlements, and it starts (checked here: `codesign -dv` shows no `runtime` flag, `codesign -d --entitlements -` shows none, and `check:packaged` passed on it). Whether the signed build starts with only that one entitlement is not run; it is Task 12's.
- **An unsigned build cannot keep notes across rebuilds.** Secure storage holds the keys that open the data folder (checked here, under Playwright). A second unsigned build, made after a code change and started on the first build's data folder, stopped at a login keychain password prompt on its first `safeStorage` call; the first build, and the app under Playwright, did not prompt (checked here, packaged, Task 1). Inferred, not checked: the keychain entry belongs to the first build's ad hoc signature, so any rebuild prompts. Test on a signed build when the data must survive a rebuild. This is why `check:packaged` passes `--check-only`.
- **Updates.** A packaged Mac build checks this project's GitHub releases at launch and every 24 hours, downloads a newer version, and shows in Settings… "Version {version} is ready. Restart to install." with "Restart and install". It never restarts on its own, and it does not install when you quit. The button saves connect mode's session and stops the server as quitting does, then restarts into the new version (unit tests with a fake updater: `src/update.test.ts`). An unpackaged build, and `--check-only`, never start the updater (unit test for unpackaged; read here for `--check-only`). The real update has not been run: macOS installs an update only into a signed app (from Electron's code-signing page), so it waits for Task 12. No test contacts GitHub.

### Build it yourself

```sh
pnpm --filter @aios/desktop package --publish never   # release/AIOS-<version>-arm64.dmg and -mac.zip, and release/mac-arm64/AIOS.app
pnpm --filter @aios/desktop check:packaged            # starts release/mac-arm64/AIOS.app, waits for the window to load, fails on any TCP listener
pnpm --filter @aios/desktop checksums                 # writes release/SHA256SUMS.txt
pnpm --filter @aios/desktop package:dir               # the .app alone, no installer
```

Do not put `--` before `--publish never`: pnpm passes the `--` on, and electron-builder then reads `--publish never` as plain words, not as the option (checked here: electron-builder 26.18.0's own argument parser gives `publish` undefined with the `--`, `never` without it). On CI, with the option lost, electron-builder would try to publish to GitHub (read here: `PublishManager.js` picks `onTagOrDraft` when it detects CI).

Run on this Mac on 2026-12-01, unsigned, with `CSC_IDENTITY_AUTO_DISCOVERY=false`. Not run on Windows.

`check:packaged` passes `--mode=standalone` and `--check-only`. `--check-only` starts the real server on a throwaway folder, with the pepper, the Better Auth secret and the account's password made in memory. It calls nothing in `safeStorage`, never opens the connector port, never starts the updater, and the folder is removed when the server process exits (checked here, on an unsigned macOS build). A build signed with a Developer ID (macOS) or a valid Authenticode signature (Windows) ignores it (read here). Not run: no signed build exists yet, and nothing was run on Windows. On Windows the signature check reads the app's path from an environment variable, so an apostrophe in the install folder cannot break the PowerShell command (read here, not run).

### Browser tests

```sh
pnpm --filter @aios/desktop e2e   # builds, then drives the unpackaged app with Playwright
```

Each spec starts the app on a fresh `--user-data-dir` and goes through the real first run: "On this computer only", then the personal space. They use the real `safeStorage`, so on macOS they add an entry to the login keychain. No keychain prompt appeared in these runs. `standalone.spec.ts` covers the first run, the connector port, a second launch, a second copy, deleted secrets, a killed server and a broken database; `backup.spec.ts` covers backups and restores; `transport.spec.ts` covers the transport and the hardening; `connect.spec.ts` covers connect mode against a real server. The tests answer the native open and save dialogs by replacing `dialog.showOpenDialog` and `dialog.showSaveDialog` from Playwright, which a packaged build cannot be driven to do. Run on this Mac on 2026-12-01. Not run on Windows.

Two switches exist for tests and are read only when `app.isPackaged` is false (read here; the second also by unit test):

- `AIOS_TEST_STOP_AFTER_MOVE=1` stops a restore halfway.
- `AIOS_TEST_VAULT=plain` replaces secure storage with a vault that does not encrypt. It is a prepared fallback for a CI runner whose keychain refuses secure storage. Nothing uses it yet: no runner has shown that need.

## 3. Install on Windows, for testers

None of these steps has been run. They are what a tester does with the build CI makes.

- **The build is unsigned.** An unsigned installer has no other proof of where it came from than its checksum, so check it before you run it.
- **The installer** is `AIOS Setup <version>.exe`, x64 only. It installs for you alone, with no administrator prompt, into `%LOCALAPPDATA%\Programs\AIOS` (from electron-builder 26.18.0's schema and its NSIS template: `oneClick: true`, `perMachine: false`; not run).

Steps:

1. Download the installer from the release page.
2. Open PowerShell in the download folder and run `Get-FileHash -Algorithm SHA256 '.\AIOS Setup <version>.exe'`. The `Hash` must equal the value for that file in `SHA256SUMS.txt` on the release page. If it does not, delete the file and do not run it.
3. Run the installer. Windows shows "Windows protected your PC". Choose "More info", then "Run anyway" (from Microsoft's SmartScreen page, not run).
4. **Smart App Control** blocks an unsigned installer outright, with no "Run anyway" (from Microsoft's Smart App Control pages, not run). To see whether it is on: Settings > Privacy & security > Windows Security > App & browser control > Smart App Control settings. "On" blocks the installer. "Evaluation" or "Off" does not. Do not turn it off for this test; use another computer.

**Updates are by hand.** A packaged Windows build reads the latest release at launch and every 24 hours, downloads nothing, and shows in Settings… "Version {version} is available." with "Open the release page" (unit tests with a fake updater; not run on Windows). Download the new installer, check it as above, and run it. An unsigned Windows build cannot check an update's signature, which is why it does not update itself (plan call 10).

**Uninstall** from Settings > Apps. The data folder `%APPDATA%\@aios\desktop` stays (from the schema: `deleteAppDataOnUninstall` is false by default; not run).

## 4. Windows test steps

A numbered checklist for a tester on Windows 11 x64. Each line is "not run" until a tester fills in the date, the Windows version and what happened.

1. Install, as in section 3, including the checksum. Not run.
2. First launch: the window "How do you want to use AIOS?" appears. Try both choices on two fresh installs (or switch mode in between). Not run.
3. Standalone first run: "On this computer only", set a passphrase, confirm a recovery code, reach the notes. Not run.
4. No listening port: with the app open and the connector switch off, run `Get-NetTCPConnection -State Listen | Where-Object OwningProcess -in (Get-Process AIOS).Id`. It must print nothing. Not run.
5. Quit and relaunch: the personal space asks for the passphrase again, and the notes are still there. Not run.
6. A second copy: start AIOS again while it runs. The first window comes forward and no second window opens. Not run.
7. Backup, wipe and restore: back up, note the backup key, quit, move `%APPDATA%\@aios\desktop` aside, start, choose "Restore from a backup", type the key, pick the file. The notes come back. Not run.
8. Connect to a server and sign in through the browser. This is the first run of the `aios:` link on Windows: the browser must hand the link back to the app, and the app opens the notes. Not run.
9. The connector switch: turn it on in Settings…, run the shown command in an AI client, read a note. Turn it off: step 4's command prints nothing again. Not run.
10. Uninstall: the app is gone from Settings > Apps and from `%LOCALAPPDATA%\Programs\AIOS`. Write down what is left in `%APPDATA%\@aios\desktop`. Not run.

### What CI runs on Windows

The workflow `.github/workflows/desktop.yml` runs the same jobs on `macos-latest` and `windows-latest`. A green Windows job means CI ran those commands on a Windows runner. It does not mean a person installed the app, and it fills in none of the steps above.

- `test (windows-latest)`: install, `pnpm build`, the desktop unit tests, the desktop browser tests. **Not run yet.** Result: _to be filled in from the first run, by job name and date._
- `package (windows-latest)`: the installer, `check:packaged` on `release/win-unpacked/AIOS.exe`, `SHA256SUMS.txt`, and the upload. **Not run yet.** Result: _to be filled in from the first run, by job name and date._
- `test (macos-latest)` and `package (macos-latest)`: **not run yet.** The first macOS `package` run answers whether an unsigned packaged build gets secure storage from the runner's keychain; `check:packaged` uses `--check-only`, so it passes either way. The first macOS `test` run answers whether the runner's keychain lets the browser tests use secure storage. If it refuses, the job sets `AIOS_TEST_VAULT=plain` and its name says "plain vault". Result: _to be filled in from the first run._

`check:packaged`'s Windows branch has never run. It lists every process with `Get-CimInstance` and every listener with `Get-NetTCPConnection -State Listen -ErrorAction Stop`, then keeps the app's own. Three faults found by reading were fixed: one process or listener alone was read as an object rather than a list; a failed listing was taken for "no listener", so the check could pass without checking; and an apostrophe in the install path broke the app's own signature check (unit tests for the first two, `scripts/check-packaged.test.mjs`; the third read here).

## 5. Backups

- **The backup key.** 32 random bytes made with the other secrets and kept in `secrets.bin`. It is shown once, as 52 letters and digits in groups of 4, under the recovery codes when the personal space is set up, and the page says "A backup of this computer's notes can only be opened with this key. Keep it with your recovery codes. It is shown once." After you confirm the codes it is never shown again: setting up new codes in Personal settings does not show it (checked here). If you never set up the personal space, you see it in the small window, under the heading "Backup key", the first time you press "Back up now" or "Choose a backup folder"; "I have saved it" goes on (checked here, for "Back up now"). With `--check-only` no key is shown and no backup is written (read here).
- **What a backup holds.** `aios-backup-<key id>-YYYYMMDD-HHMMSS.aiosbackup`: the first line `AIOSBK1`, a line with the app's version and the date, then the database folder and the pepper, the Better Auth secret and the account password, all encrypted with AES-256-GCM under the backup key. The two lines are bound to it, so a changed line makes the file fail to open (unit tests). The key id is 8 characters of a hash of the key, not part of the key (unit test). The file does not hold the backup key, so it opens for nobody without it.
- **Backing up.** Settings…, "Back up now" asks where to save, starting in the backup folder or in Documents (checked here with the dialog answered by the test; the real dialog not driven).
- **Automatic backups.** "Choose a backup folder" turns on a daily backup: at each launch more than 24 hours after the last one, the app writes one there and keeps the newest 7 made under the same key. A file made under another key (an earlier install, a cleared keychain) is never removed (unit tests). Settings shows "Last backup: <date>" or "No backup yet", and a failed automatic backup shows there and in the log; the launch goes on (read here, not run). No automatic backup is written before the key has been seen (checked here).
- **Restoring.** "Restore from a backup" is on the first-run page, on the missing-keys, database and "AIOS stopped" pages, on the "restore did not finish" page and in Settings…. It is refused, with one sentence, while the app is starting or another restore runs, and while an earlier restore's journal is still there (unit test; the journal case checked here). You type the key and pick the file. The app opens the file first, so the wrong file or key changes nothing: "That file is not an AIOS backup.", "The backup key does not open this file." or "This backup was made by a newer version of AIOS. Update the app, then restore." (checked here for the first two; the third by unit test). Then it stops the server, writes `restore-pending.json`, unpacks the database into `data.incoming/` and writes `secrets.bin.incoming`, moves `data/` and `secrets.bin` into `replaced-<time>/`, renames the incoming ones into place, removes the journal and starts. The personal space opens with the passphrase of the install the backup came from (checked here).
- **Where a replaced data folder is kept.** A restore does not delete what it replaces. It moves `data/` and `secrets.bin` together into `replaced-<time>/` in the app's folder; without its own `secrets.bin` a replaced `data/` could never be opened again. To go back to it: quit AIOS, move the current `data/` and `secrets.bin` elsewhere, move the two from `replaced-<time>/` back, and start AIOS (checked here). A `secrets.bin` that could not be opened is kept the same way (unit test).
- **The journal.** `restore-pending.json` is written before anything else a restore does. It names the replaced folder and which of `data/` and `secrets.bin` were in place when the restore began. Recovery decides only from it: a file in place is the restore's copy only when its name was not in place at the start, or its original is still in the replaced folder; otherwise it is the original and is left alone (unit tests).
- **An interrupted restore.** At the next launch, before anything else, the app reads the journal. If the restore had placed both new files, with each original still in the replaced folder, it only removes the journal. Otherwise it removes the incoming files, moves the originals back, removes the journal and shows "The restore did not finish. Your earlier notes are unchanged. Try again." with "Start again" (checked here, by stopping the app after the move). The only files a restore or its recovery removes are the restore's own copies and the journal. A restore that fails without a crash puts everything back at once and shows the same page.
- **Nothing is deleted, and a stop at any point recovers.** The crash matrix in `apps/desktop/src/standalone/restore.test.ts` makes each file operation of a restore (its own roll-back included), then each operation of the next recovery, stop in turn, for five starting states (both files, keys only, data only, neither, data with keys that cannot be read): 1,448 runs. In every one the original `data/` and `secrets.bin` survive byte for byte, in place or in the replaced folder; after a clean recovery the folder is exactly as before the restore or exactly as restored, never one's data with the other's keys; while the journal is there no start is planned and no keys are written; and a second recovery changes nothing (unit tests).
- **Left-over files.** If `data.incoming/`, `secrets.bin.incoming` or `restore-pending.json.tmp` exists with no journal (a restore from an earlier build, or files put there by hand), a restore refuses to start, names them, and leaves them; you move them out of the folder and try again (unit test). A `restore-pending.json.tmp` alone means a restore stopped while writing its journal, before it did anything else; the next launch removes it (unit test, the crash matrix).
- **A restore that cannot be settled** (a file the system will not move, or a journal that cannot be read): the journal stays, the app shows "AIOS could not settle an earlier restore, so it starts nothing. Your earlier notes and their keys are in place or in a folder named replaced- and the date, in the app's folder. Nothing has been deleted. Choose Start again to try once more. Do not move or rename anything in that folder, and restore again only after this page is gone, or contact whoever set up this computer." and starts nothing. While the journal is there no start makes new keys (unit tests and the crash matrix). "Start again" tries again before anything starts (checked here, with a hand-made journal). A journal that cannot be read is left as it is, with every other file (checked here). A journal the folder contradicts (a hand edit, a replaced folder moved or renamed, or a file added to it) is refused the same way before anything moves (unit tests). Hidden files, whose names start with a dot (Finder's `.DS_Store`, `._` files), do not count: they stay in the replaced folder, which then stays too (unit tests). Every state a stopped restore or roll-back leaves passes that check (the crash matrix).
- **Versions.** A backup records the app's version. A prerelease or build suffix (`0.2.0-beta.1`) is allowed and the comparison uses `major.minor.patch`, so a backup opens in the same release and later ones; one from a later release is refused. The app never writes a backup whose version it could not read back (unit tests).
- **Not run:** a database near 1 GiB (the whole backup is held in memory), a backup folder on a removable or network drive, the real save and open dialogs, a backup from another computer, anything on Windows.

## 6. The local connector

In standalone, an AI app on the same computer (Claude Code, for one) can read and change your organization and team notes through one TCP port on `127.0.0.1`. Checked here by `standalone.spec.ts` and `apps/server/src/standalone.test.ts`.

- **Off by default.** Settings…, under "AI apps", has a switch "Let an AI app on this computer read and change my notes", off on the first run (checked here). With it off, no process of the app listens on TCP (checked here with `lsof`, and by `check:packaged`). `settings.json` keeps `connector: { enabled, port }`, port 47800 by default; when it is on, the port opens again at each launch (checked here). `--check-only` never opens it, whatever `settings.json` says (checked here). Connect mode never opens it: there is no local server (read here, not run).
- **When it is on** the process that runs the server listens on `127.0.0.1:<port>` and nowhere else (checked here: `lsof` lists exactly that one listener besides Playwright's own debugging ports, and the server test checks the bound address). The view shows the port and the command

  ```sh
  claude mcp add --transport http aios http://127.0.0.1:{port}/mcp --header "Authorization: Bearer {token}"
  ```

  with a Copy button, and says: "This address works until you quit AIOS. After the next start, add it again with the new token. Personal notes are never shared. Any program on this computer that has the token can use it, from any account on it. The command stores the token in that AI app's settings file." (checked here). A port already taken shows "Port {port} is in use. Choose another." under the port field and leaves the switch off (checked here). Any other failure to open leaves it off with "The port did not open. The log says why.", and the log has the error's code (read here, not run). Turning it off, quitting or a restore ends every open connection to the port at once, a call in flight included, so no client can hold it or the server's shutdown open; the socket's own close does the same (server tests with held connections).
- **The token.** 32 random bytes, base64url, made by the main process at each launch, different from the launch token, and sent to the server process in a message. It is shown in the settings view and nowhere else: not in `settings.json`, not in `logs/app.log` (checked here), not in the server process's environment or arguments (read here). After a restart the old token answers 401 (checked here). The server refuses to open the port, or to start, with a connector or launch token that is not exactly 43 base64url characters (unit tests, a stray character included). Once you run the command, the AI app keeps a copy in its own settings file, which AIOS does not control.
- **What the port serves.** `POST /mcp` only, in this order: any other path or method answers 404; a `Host` other than `127.0.0.1:<port>` or `localhost:<port>` answers 403 `BAD_HOST` (against DNS rebinding); any `Origin` answers 403 `BAD_ORIGIN` (against a web page in a browser on this computer); a missing or wrong bearer token answers 401; a body over 8 MiB answers 413. Then the call runs as the local account with the client `local`, so its revisions say "via local", with the same tools, limit and errors as `/mcp` on the server (server tests). No page, no `/api/` route, no OAuth route (server tests). A personal note answers "Not found." (server test).
- **Clients send no `Origin`.** Checked here: Claude Code 2.1.332's MCP HTTP client sets `Authorization`, `mcp-session-id`, `mcp-protocol-version` and the configured headers, and no `Origin`; Node 24 and Bun 1.4 `fetch` add none either, and send `Host: 127.0.0.1:<port>`.
- **Not run:** the shown command with a real AI client; it is part of the acceptance run. Also not run: a packaged build with the switch on, a firewall prompt check on a fresh Mac (none was seen in the macOS log during these runs), Windows.

## 7. For administrators

How the organization's server treats the desktop app. The full text is in `deploy/README.md`, "Desktop app sign-in".

- **`AUTH_DESKTOP_SIGN_IN`.** On by default. `AUTH_DESKTOP_SIGN_IN=false` turns desktop sign-in off: both desktop routes answer 404 (server test: `apps/server/src/auth/desktop.test.ts`). `compose.yaml` does not pass this variable today; add `AUTH_DESKTOP_SIGN_IN: "false"` to the app's `environment` there to set it (read here). The standalone app turns it off for its own embedded server (read here; server side checked by `apps/server/src/standalone.test.ts`).
- **The approval page.** After the person signs in, with a password or single sign-on, the browser shows `/desktop-approve`: it names the signed-in account, says the app's personal space starts locked, and has Approve and Cancel. Only Approve gives the app a one-time code. Every desktop sign-in shows this page, also when the browser is already signed in (server test; the page by `apps/web/e2e/desktop-sign-in.spec.ts`). A person who is not a member, is banned or must change their password cannot approve (server test). Each approval writes a `desktop.approved` audit entry, and the app's session writes a sign-in entry with method `desktop` (server test).
- **A removed member's app is signed out.** Removing a member ends the app's session as it ends the browser's (server test), and the app shows its Sign in view at the next page (checked here).
- **The `--mode` switch.** `--mode=standalone` or `--mode=connect` is meant to pick the mode when none is saved yet (planned). Today the app ignores it and the first launch asks (read here); `--check-only` always runs standalone. A second copy's arguments are never read for it: the running app takes only an argument that starts with `aios:/auth/callback` from them (unit test, and checked here by emitting `second-instance` with `--mode=standalone` on macOS).

## 8. What protects what

- **No port by default.** In standalone the server listens on a socket or pipe only, and a per-launch token guards every request (checked here on macOS; read here for Windows).
- **On Windows the pipe is reachable by an administrator.** A named pipe's default access list gives full control to SYSTEM, administrators and the creator, and read to everyone; Node sets none of its own. The launch token is the remaining guard (from Microsoft's named pipe security page, not run).
- **On Windows secure storage does not keep a value from other programs of the same user** (from Electron's `safeStorage` page, not run). On macOS an unsigned or ad hoc signed build gets inconsistent secure storage (from Electron's code-signing page; see section 2 for the prompt seen here).
- **Power loss can damage the local database, and it has no repair.** PGlite starts with fsync off and its Node file system does not sync to disk (from PGlite's open issue 1107, not run), and the change that recovered a damaged write-ahead log was closed unmerged (checked here with `gh api`). Keep automatic backups on. The restore journal's folder entry is flushed before files move (unit test of the call order). Power loss is not tested.
- **Another program can claim the `aios:` link.** It can then block a sign-in, but it cannot complete one: the code is spent before the verifier is checked, so the other program gets 400 without the verifier and the real app then gets 404 (from the research run against a bare Better Auth with the plugin; not run with the app). The app shows "The browser did not return to AIOS…" after 2 minutes (unit test).
- **Certificates.** The app's requests to the server go through Chromium's network stack (`net.request`, and `session.fetch` for the address check), so a certificate the operating system refuses fails the request. No code accepts one: no `certificate-error` handler, no `setCertificateVerifyProc`, no `ignore-certificate-errors` switch (read here). Not run against an `https` server.
- **Links leave the app through one gate.** `shell.openExternal` is called from one function, which opens only the chosen server's pages and this project's GitHub release pages (unit tests). The update notice's button opens the release page through it (read here).
- **Electron's own guards.** Every window is sandboxed and context-isolated, permissions are refused, new windows and navigation off the window's own origin are refused, every IPC message is checked against the page that sent it, and the fuses `runAsNode`, `nodeOptions` and `nodeCliInspect` are off with asar integrity on (unit tests and checked here, packaged, Task 1). The two update channels serve the app's own settings window only (unit test).

## 9. Moving to an organization's server

There is no migration tool. Export each scope in standalone and import it on the server: each scope's current notes as a Markdown zip; personal notes are decrypted with the key entered again and encrypted again on import. Limits are 5,000 notes and 50 MiB per scope (read here: `packages/core/src/transfer/export.ts`; not run between standalone and a server).

Revisions, deleted notes and the audit log do not move. Neither do note ids, authors or timestamps (read here).
