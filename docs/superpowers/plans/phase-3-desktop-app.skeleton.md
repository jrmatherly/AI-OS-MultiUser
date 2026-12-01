# Phase 3: Desktop app (skeleton)

**Status:** Skeleton. This records what the phase builds and what is already decided. It is not an implementation plan. Research and a full plan come in a later session, before any of this is built.

**Plan:** `2026-12-01-phase-3-desktop-app.md`, which replaces this skeleton. Where the two differ, the plan is right.
**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, sections "Desktop app" and "Platform support".
**Research:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Phase 3 research (2026-12-01)", which answers the questions under "To research before planning" below. Also "Database" and "Packaging and prior art". The owner's four decisions from that research are in the spec's "Owner decisions" table, and they replace any line here that differs: Windows builds are unsigned in this phase, and Better Auth's Electron plugin already encrypts what it stores.
**Depends on:** Phase 1 complete. Phase 2 for the local connector option.

## Goal

One packaged app for macOS and Windows that either connects to an organization's server or runs the whole product on one machine with no server deployment.

## What will be built

- `apps/desktop`: an Electron shell around the same web UI.
- A first-launch choice between two modes, with a way to switch later.
- **Connect mode.** The user enters their organization's server address and signs in through the system browser, using Better Auth's Electron integration. Tokens are kept in the operating system's secure storage.
- **Standalone mode.** The same server runs inside the app in an Electron utility process, on embedded PGlite, for one user.
  - The window reaches the server over a local socket or named pipe, restricted to the current user and guarded by a per-launch token. No TCP port is open by default.
  - An opt-in local connector port for the user's own AI client, bound to 127.0.0.1, with Origin and Host checks and a per-launch token.
  - First-run setup that creates the single local user and organization with no bootstrap token.
  - Backup and export, because the data lives in one local folder.
- Signed and notarized builds for macOS with signed automatic updates. Unsigned builds for Windows with written steps for testers (owner decision, 2026-12-01).
- Installers, and a download page or release process.
- The phase 1 test suite running against PGlite as the standalone database.

## Already decided

- Electron, because it runs the Node server with no second runtime to bundle.
- Standalone runs the same server code as the container. There is no separate offline codebase.
- Intel Macs are not recommended for the desktop app and are unsupported for the standalone assistant.
- Electron hardening follows its security checklist: context isolation, sandboxed renderers, no Node integration, restricted navigation, and a custom protocol instead of file URLs.
- Sessions and any user-held model key are stored with the operating system's secure storage, not the plain file Better Auth's Electron integration uses by default.
- This phase ships no assistant. That is phase 5.

## Known from research

- PGlite and Hono with Better Auth ran inside an Electron utility process with no native rebuild (ran it).
- PGlite survived three forced kills mid-write (ran it). Its behaviour on power loss is not verified, and an upstream change adds recovery for a corrupt write-ahead log.
- PGlite runs as a superuser, so standalone must switch to the restricted role before every transaction. Phase 1 builds and tests this.
- Better Auth's Electron integration signs in through the system browser with a custom scheme and PKCE (reported). It documents no defence against another app registering the same scheme.
- Electron's built-in passkey support does not provide the feature that turns a passkey into an encryption key (reported). The passphrase stays the unlock method.
- macOS signing needs a paid developer account. Windows signing certificates are now short-lived, and reputation with SmartScreen builds over time (reported).

## Done when

- The same test suite passes against PostgreSQL and PGlite.
- Standalone opens no TCP port by default.
- A signed build installs and updates on macOS without a security warning the user must override. Windows signing is a later task.

## To research before planning

- How the window talks to the embedded server: a custom protocol handler that forwards to the socket, or another route.
- Where the personal-space pepper lives in standalone mode, since there is no deployment secret. The operating system's secure storage is the likely answer.
- What "bootstrap" and "one organization" mean for a single local user, and how a standalone user later moves their notes to an organization's server.
- The Windows signing route and its cost, and whether an unsigned early build is acceptable for testing.
- Protecting the sign-in callback against another app claiming the same custom scheme.
- Backup, restore and corruption recovery for the local database.
- Whether the app should stay running in the background, which phase 6 will want for scheduled runs.
