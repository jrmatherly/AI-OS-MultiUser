# The desktop app

`apps/desktop` is an Electron app that runs the server itself (standalone) or signs in to a server. This page is for the people who build and test it. Each step says whether it was run, and where.

## Build a packaged app

```sh
pnpm --filter @aios/desktop package:dir     # release/mac-arm64/AIOS.app, or release/win-unpacked/
pnpm --filter @aios/desktop check:packaged  # starts it, waits for the server, fails on any TCP listener
```

Run on macOS (Apple Silicon) on 2026-12-01. Not run on Windows.

The build is unsigned. On Apple Silicon the fuse step signs it ad hoc so it starts.

## Switches

- `--mode=standalone` or `--mode=connect` will pick the mode when none is saved yet. Tests and `check:packaged` pass it. Today the app has only standalone and ignores it.
- `--check-only` runs the server on a throwaway folder and writes nothing to secure storage. A build signed with a Developer ID (macOS) or a valid Authenticode signature (Windows) ignores it.

## An unsigned macOS build cannot keep notes

Secure storage holds the keys that open the data folder. An unsigned build that is rebuilt asks for the login keychain password the first time it reads them, because the keychain entry belongs to the earlier build's signature. Test on a signed build when the data must survive a rebuild. This is why `check:packaged` passes `--check-only`.
