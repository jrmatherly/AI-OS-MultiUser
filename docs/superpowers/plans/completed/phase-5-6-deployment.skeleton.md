# Phase 5, plan 6b: The assistant on the Mac (skeleton)

**Status:** Replaced on 2026-12-30 by `../2026-12-30-phase-5-mac-assistant.md`, which uses the macOS sandbox and not OpenShell (the owner's choice). Kept as it stood before that: what it calls decided, open or not run is of then. Skeleton for 6b, the Mac half. It records what that half builds, what is decided and what is still open. It is not an implementation plan. **6a, the Kubernetes half, is built (2026-12-26): `2026-12-25-phase-5-kubernetes-assistant.md`, with the guide `deploy/ASSISTANT.md`.** This file held both halves until then. What it said of 6a is in that plan and in the research record.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant" (the sandbox table and "Model key"), "Deployment", "Platform support".
**Umbrella:** `../phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`. **Research:** `docs/superpowers/research/phase-5/deployment.md` (2026-12-25).
**Depends on:** plans 1 to 5 and 6a. Phase 4's Helm chart (`deploy/chart`) and phase 3's desktop app.

## Goal

A person on an Apple Silicon Mac gets the assistant in standalone mode, with the app installing what the sandbox needs.

## What will be built

- **6b, macOS Apple Silicon, standalone:** the desktop app downloads OpenShell's release files, verifies their checksums, and starts the gateway with the VM driver. No container runtime. OpenShell v0.1.12 is the last release with that driver, and no maintained one exists today.
- **6b, standalone model access:** the person's own key, kept in the operating system's secure storage, or connecting the app to an organization's server.
- **6b, the guide:** `deploy/ASSISTANT.md`, which 6a started, gains the Mac.

## Already decided

- Mac first for the standalone assistant, using OpenShell. Windows later. Intel Macs are unsupported (owner decisions).
- Podman is the container runtime wherever one is needed. Never Docker Desktop.
- The desktop app downloads release files itself and verifies checksums. End users never install mise (spec, "Calls made in this design").
- OpenShell is pre-1.0. Pin its release.

## Known from the prototypes

Measured on OpenShell 0.1.11 on one Apple Silicon Mac.

- The VM driver needs `mke2fs`, `debugfs` and `e2fsck` (e2fsprogs 1.43 or newer) on the host. OpenShell's release files do not include them, and its docs say it does not install them. The driver finds a private copy through `PATH`. Developers get it from `brew:e2fsprogs` in `mise.toml`.
- A VM sandbox needs launch signing keys. `openshell-gateway generate-certs --output-dir <dir>` writes them.
- The gateway refused to start with no user authentication set.
- The VM driver's socket path must be under 104 bytes, which leaves 80 for the state folder we choose.
- OpenShell ships no provider profile and no sandbox image with Node or Claude Code.
- The VM driver reads a custom image from local Docker or Podman, from a registry, or from a rootfs tar. The prototype used OrbStack's Docker. The registry and tar routes were not tried.
- Each VM sandbox has 2 vCPUs and about 2 GiB by default. Both are settings. First start of a 1.47 GB image took 23.8 seconds, a warm start 1.3 seconds.
- npm's release-age rule does not apply inside an image build, so the image needs its own pin.

## What plan 4 leaves this plan

Plan 4 was built on 2026-12-05 (`2026-12-05-phase-5-skills.md`). Each line is read from that plan or its code unless it says otherwise.

- **Skills need no new setting.** No `ASSISTANT_*` variable was added (checked: `packages/core/src/config/assistant.ts` names no skill). Migration `0012_skills` adds two tables. The three shipped texts are in the server image, in `@aios/skills`' `dist/assistant/`.
- **`grill-me` and `onboard` are offered to nobody unless `ASSISTANT_PERSONAL_NOTES` is `true`.** A deployment with it off has one skill, `onboard-organization`, for owners, administrators and editors.
- **The image must have `node` and a `/sandbox` its user can write.** The server places skills with one exec of `node` that writes `/sandbox/.aios/skills/<digest>`. The image in `deploy/assistant` has both.
- **The network record reads OpenShell's own log.** It takes lines with source `sandbox` and target `ocsf`. The line forms were seen on the VM driver at 0.1.11 and on the Kubernetes driver at 0.1.14, and all drivers share one formatter (the research record). Plan 6a fixed the two forms the parser misread.
- **Not run:** the compose stack with skills on, `0012_skills` in an upgrade, and a sandbox that lives for hours. After a gateway restart the record goes on and says lines were lost (plan 6a, run in the kind job).
- **Standalone has no answer yet for who approves a skill.** The store and its row policies run on PGlite, as every migration does. Whether a person alone on a Mac is the owner of their own skills, and whether the Skills page shows there, is this plan's to decide.
- **The gateway used for the real-sandbox runs** was OpenShell 0.1.11 from `~/.p5s` on the build Mac, with the VM driver, loopback, TLS off and no sign-in. That is a test setup, not a deployment's.

## What plan 5 leaves this plan

Plan 5 was built on 2026-12-05 and 2026-12-06 (`2026-12-05-phase-5-budgets.md`). Each line is read from that plan, its guide or its code unless it says otherwise.

- **The model's key is the server's now.** The server reads `ASSISTANT_MODEL_KEY` and `ASSISTANT_METER_KEY`, or the file each `_FILE` variable names. OpenShell's provider holds the meter's access key. Since plan 6a the server registers its own profile and provider at start, so nothing is imported by hand.
- **A sandbox must reach the meter and nothing else.** The meter listens on its own port, 8788 by default, and binds `127.0.0.1` unless `ASSISTANT_METER_HOST` says otherwise. On the Mac a sandbox reaches it as `host.openshell.internal`.
- **Compose stays off.** `compose.yaml` passes no `ASSISTANT_*` variable. From inside the container the gateway's address is not local, so the meter's address must be `https` there too.
- **Standalone needs two answers.** The meter listens on TCP, and standalone must open no TCP port by default (`the switch is off on first run and no TCP socket is listed` in `apps/desktop/e2e/standalone.spec.ts` is the guard). A person alone on a Mac with their own key has no administrator, so who sets a limit, and whether the Usage page shows, is this plan's to decide.
- **A real model and a real bill.** Nothing has shown a provider's `usage` frames, that the forwarded headers and the `BETAS` list are enough for a real provider, or that a month's rows equal the provider's invoice. One answer against a real credential, with the log read after, settles the first two.

## What plan 6a leaves this plan

Plan 6a was built on 2026-12-25 and 2026-12-26. Each line is read from that plan, its guide or the research record.

- **The server and its SDK are at OpenShell 0.1.14, which has no Mac driver.** 0.1.12 is the last release with one, and its driver must not run under a 0.1.14 gateway (the research record, "Standalone on a Mac"). Decision 2 is still open.
- **Standalone cannot answer a question yet.** `apps/server/src/standalone.ts` never opens the meter and never stops the sandboxes. Only `main.ts` does (the research record, finding 4).
- **What the server now does for any gateway:** it registers its provider, waits for a sandbox before each turn, deletes a crash's leftovers at its start, connects again after a silent gateway, and reads the client certificate's files for each new connection. None of it has run on the VM driver.
- **The sandbox image's user is uid 1001,** and the image is built on arm64 in CI. No image is published (decision 4).
- **The guide for operators is `deploy/ASSISTANT.md`,** Kubernetes only. Its "Model sources" holds for any install.

## Research

Done on 2026-12-25 from source and docs: `docs/superpowers/research/phase-5/deployment.md`. Its Mac track is `deployment-reports/deployment-standalone-mac.md`. Signing and notarization on the Mac is in `deployment-reports/deployment-standalone-mac.md`, section 1.6.

## Decisions the owner still has to make

The thirteen decisions are in the research record under "Decisions for the owner". 1 and 3 to 9 are decided. 2 and 10 to 13 are this plan's. The runs that need the owner's word are under "Runs that need the owner's word": B (one real answer), C (the Mac driver) and D (the clouds) have not run.

## Done when

- **6b:** On a clean Apple Silicon Mac with no Homebrew, the desktop app installs the sandbox and a standalone session answers.
- **6b:** With no key set, the assistant says so and nothing else in the product is affected.
