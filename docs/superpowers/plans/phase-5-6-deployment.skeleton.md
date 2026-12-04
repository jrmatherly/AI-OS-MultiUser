# Phase 5, plan 6: Deploying the assistant (skeleton)

**Status:** Skeleton. It records what this plan builds, what is decided and what still needs research. It is not an implementation plan. The plan is written when its turn comes.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant" (the sandbox table and "Model key"), "Deployment", "Platform support".
**Umbrella:** `phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`.
**Depends on:** plans 1 to 5. Phase 4's Helm chart (`deploy/chart`) and phase 3's desktop app.

## Goal

An organization turns the assistant on in its Kubernetes deployment, and a person on an Apple Silicon Mac gets it in standalone mode, with the app installing what the sandbox needs.

## What will be built

- **Kubernetes:** OpenShell beside the server through its Helm chart, the settings that join the two, and a CI job on a throwaway kind cluster that starts a sandbox and runs one session with the fake model.
- **macOS Apple Silicon, standalone:** the desktop app downloads OpenShell's release files, verifies their checksums, and starts the gateway with the VM driver. No container runtime.
- The sandbox image: built, pinned and published.
- **Standalone model access:** the person's own key, kept in the operating system's secure storage, or connecting the app to an organization's server.
- Model sources beyond the first: Bedrock, Vertex and Foundry.
- The guide, `deploy/ASSISTANT.md`.

## Already decided

- Mac first for the standalone assistant, using OpenShell. Windows later. Intel Macs are unsupported (owner decisions).
- Podman is the container runtime wherever one is needed. Never Docker Desktop.
- The desktop app downloads release files itself and verifies checksums. End users never install mise (spec, "Calls made in this design").
- Proof of a Helm install is a CI job on a throwaway kind cluster. No cluster on the owner's Mac and no install on his home cluster (owner decision, phase 4).
- The server image is published on the repository's GitHub Container Registry, pinned by version, with no `latest`.
- OpenShell is pre-1.0. Pin its release.

## Known from the prototypes

Measured on OpenShell 0.1.11 on one Apple Silicon Mac.

- The VM driver needs `mke2fs`, `debugfs` and `e2fsck` (e2fsprogs 1.43 or newer) on the host. OpenShell's release files do not include them, and its docs say it does not install them. The driver finds a private copy through `PATH`. Developers get it from `brew:e2fsprogs` in `mise.toml`.
- A VM sandbox needs launch signing keys. `openshell-gateway generate-certs --output-dir <dir>` writes them.
- The gateway refuses to start with no user authentication set.
- The VM driver's socket path must be under 104 bytes. A state folder under `~/Library/Application Support/...` may be too long.
- OpenShell ships no provider profile and no sandbox image with Node or Claude Code.
- The VM driver reads a custom image from local Docker or Podman, from a registry, or from a rootfs tar. The prototype used OrbStack's Docker. The registry and tar routes were not tried.
- Each sandbox has 2 vCPUs and about 2 GiB. First start of a 1.47 GB image took 23.8 seconds, a warm start 1.3 seconds.
- npm's release-age rule does not apply inside an image build, so the image needs its own pin.

## To research before planning

- OpenShell on Kubernetes was not run at all. Its docs say it needs a network plugin that enforces NetworkPolicy, a kernel with Landlock ABI 3, the Agent Sandbox controller, and no privileged pods. Check each on kind, and against this chart's own network policy.
- How e2fsprogs reaches a standalone user: built from source in CI for macOS arm64 and shipped beside the app, or fetched at first run. Its licence is GPL, so shipping it carries the duty to offer its source.
- A sandbox image with no container runtime on the user's Mac: pulled from the registry by the VM driver, or shipped as a rootfs tar.
- How the server authenticates to the gateway: the gateway's own token, mutual TLS, or OpenID Connect. In standalone, a loopback gateway that any local program could reach is not acceptable.
- A short state folder path on macOS.
- Memory and start time with several sandboxes on one node, and how many sessions a node can hold.
- A fallback if OpenShell proves unsuitable. Anthropic's guidance lists hardened containers, gVisor and virtual machines behind a key-injecting proxy.
- Bedrock, Vertex and Foundry through OpenShell's provider profiles. Its docs give Vertex its own rules.
- Signing and notarization of the bundled binaries on macOS.

## Decisions the owner still has to make

- How e2fsprogs ships, given its licence.
- Where the sandbox image is published and under what name.
- Whether the assistant is on by default in a deployment, or a switch an administrator turns on.

## Done when

- The CI job on kind passes: a Helm install with the assistant on, a sandbox ready, one session answered.
- On a clean Apple Silicon Mac with no Homebrew, the desktop app installs the sandbox and a standalone session answers.
- With no key set, the assistant says so and nothing else in the product is affected.
