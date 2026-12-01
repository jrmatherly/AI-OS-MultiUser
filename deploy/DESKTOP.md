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

Each spec starts the app on a fresh `--user-data-dir` and goes through the real first run: "On this computer only", then the personal space. They use the real `safeStorage`, so on macOS they add an entry to the login keychain. No keychain prompt appeared in these runs. `standalone.spec.ts` covers the first run, a second launch, a second copy, deleted secrets, a killed server and a broken database; `transport.spec.ts` covers the transport and the hardening. Run on macOS (Apple Silicon) on 2026-12-01. Not run on Windows.

## Switches

- `--mode=standalone` or `--mode=connect` will pick the mode when none is saved yet (planned). `check:packaged` passes it. Today the app ignores it (read here): the first launch asks.
- `--check-only` starts the real server on a throwaway folder, with the pepper, the Better Auth secret and the account's password made in memory. It calls nothing in `safeStorage`, and the folder is removed when the server process exits (checked here, on an unsigned macOS build). A build signed with a Developer ID (macOS) or a valid Authenticode signature (Windows) is meant to ignore it. Not run: no signed build exists yet, and nothing was run on Windows.

## Where things live

All inside the app's `userData` folder (`~/Library/Application Support/<app name>` on macOS, or `--user-data-dir`):

- `data/`: the PGlite database (checked here, unpackaged).
- `secrets.bin`: the pepper, the Better Auth secret, the local account's password and the backup key, as one JSON value sealed by `safeStorage`, mode 0600. It is written to a temporary file, flushed and renamed (checked here, unpackaged). The secrets reach the server process in its start message, never in its environment (read here).
- `settings.json`: the chosen mode and later settings, no secret. A file that is not JSON or cannot be read is renamed `settings.json.bad` and the app starts from the defaults; a field of the wrong shape falls back to its default (unit tests).
- `logs/app.log`: the app's lines and the server's, cut to its last 5 MiB at each launch (unit test).

## The first run and later starts

- The first launch shows a small window: "How do you want to use AIOS?". "On this computer only" saves the mode, writes `secrets.bin`, then starts the server, which makes `data/` and the local account `local@standalone.invalid`. The app signs that account in itself and opens the personal space: the person types only a passphrase (checked here, unpackaged). "Connect to my organization's server" is shown but not available yet (planned, Task 7).
- Each later launch opens on the personal space's unlock page. The session cookie is never saved, so every launch is a new session and the personal space starts locked (checked here, unpackaged).
- A second copy of the app hands over to the first and exits within 10 s (checked here, unpackaged). It takes the single-instance lock before anything else, so it reads nothing in `userData` (read here; its log has no line of its own). The first window is restored and shown. On macOS it does not take the keyboard when another app is in front, because macOS refuses that to a background app (checked here).
- Closing the window on macOS leaves the app and its server running; the dock icon opens the window again (read here, not run). Quitting asks the server to close the database and kills it after 5 s (checked here: the log ends with `server exited 0`).
- Settings… in the application menu opens the small window on the settings view (checked here, unpackaged).

## When the app does not start

What the small window says, and what the app does not do:

- No secure storage (`safeStorage.isEncryptionAvailable()` is false): "This computer has no secure storage for the app's keys, so AIOS cannot keep notes here safely." Nothing starts (unit test; not seen on a real machine). A `secrets.bin` that cannot be written (disk full, no permission) shows the same page, and the log says `the secrets could not be stored: <code>` (read here, not run).
- `data/` exists but `secrets.bin` is missing or cannot be opened: "The keys for the notes on this computer are missing. …" The app makes no new keys: `secrets.bin` still does not exist afterwards (checked here, unpackaged). The restore button comes with backups (planned, Task 6).
- The database does not open: "The local database could not be opened. Your files have not been changed." Every file in `data/` is byte for byte as before (checked here, with a garbled `PG_VERSION`). A local sign-in that fails after the server started shows the same page, and the log says `local sign-in failed` (read here, not run).
- The server process stops on its own: "AIOS stopped unexpectedly. …" with a "Start again" button. The app does not restart it by itself (checked here, by killing the process). Opening Settings… meanwhile, closing the window and clicking the dock icon brings this page back (checked here, macOS).

## An unsigned macOS build cannot keep notes

Secure storage holds the keys that open the data folder (checked here, unpackaged, under Playwright).

Checked here: a second unsigned build, made after a code change and started on the first build's data folder, stopped at a login keychain password prompt on its first `safeStorage` call. The first build, and the app under Playwright, did not prompt.

Inferred, not checked: the keychain entry belongs to the first build's ad hoc signature, so any rebuild prompts. Test on a signed build when the data must survive a rebuild. This is why `check:packaged` passes `--check-only`.
