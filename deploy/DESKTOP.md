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

Each run starts the app on a fresh data folder with a fixed test account, signs in from the window and checks the hardening. Run on macOS (Apple Silicon) on 2026-12-01. Not run on Windows.

## Switches

- `--mode=standalone` or `--mode=connect` will pick the mode when none is saved yet (planned). Tests and `check:packaged` pass it. Today the app has only standalone and ignores it (checked here).
- `--check-only` starts the real server on a throwaway folder, with the pepper, the Better Auth secret and the account's password made in memory. It calls nothing in `safeStorage`, and the folder is removed when the server process exits (checked here, on an unsigned macOS build). A build signed with a Developer ID (macOS) or a valid Authenticode signature (Windows) is meant to ignore it. Not run: no signed build exists yet, and nothing was run on Windows.
- Without `--check-only` the app has no secrets yet: it writes one line to `logs/app.log` and quits (checked here, unpackaged). First run and secure storage come later (planned).
- `AIOS_E2E_ACCOUNT`, an environment variable holding `{"email","password"}` as JSON, gives the browser tests a fixed account. Like `--check-only`, it runs on a throwaway folder removed at exit, never on the data folder. A value that is not that JSON writes one line to the log and exits with code 1 (all checked here, unpackaged). A packaged build does not read it: the code checks `app.isPackaged` (read here, not run on a packaged build).

## An unsigned macOS build cannot keep notes

Planned: from Task 5, secure storage holds the keys that open the data folder. This build keeps nothing there yet.

Checked here: a second unsigned build, made after a code change and started on the first build's data folder, stopped at a login keychain password prompt on its first `safeStorage` call. The first build, and the app under Playwright, did not prompt.

Inferred, not checked: the keychain entry belongs to the first build's ad hoc signature, so any rebuild prompts. Test on a signed build when the data must survive a rebuild. This is why `check:packaged` passes `--check-only`.
