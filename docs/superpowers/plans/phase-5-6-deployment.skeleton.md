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

## What plan 4 leaves this plan

Plan 4 was built on 2026-12-05 (`completed/2026-12-05-phase-5-skills.md`). Each line is read from that plan or its code unless it says otherwise.

- **Skills need no new setting.** No `ASSISTANT_*` variable was added (checked: `packages/core/src/config/assistant.ts` names no skill). Migration `0012_skills` adds two tables. The three shipped texts are in the server image, in `@aios/skills`' `dist/assistant/`.
- **`grill-me` and `onboard` are offered to nobody unless `ASSISTANT_PERSONAL_NOTES` is `true`.** A deployment with it off has one skill, `onboard-organization`, for owners, administrators and editors.
- **The image must have `node` and a `/sandbox` its user can write.** The server places skills with one exec of `node` that writes `/sandbox/.aios/skills/<digest>`. The image in `deploy/assistant` has both.
- **The network record reads OpenShell's own log.** It takes lines with source `sandbox` and target `ocsf` and reads four line forms. Those were seen on the VM driver, and the tests that parse them pass on the Docker driver in job `assistant-sandbox`. The Kubernetes driver was not run. If its lines differ, the record counts them as `unparsed` and the first real-sandbox test fails.
- **Not run, and this plan's to run:** the chart and the compose stack with skills on, `0012_skills` in an upgrade of either, and a sandbox that lives for hours, where the log watch may end. A gateway restart ends the watch, and the record then says lines were lost.
- **One server process is assumed.** A stop or a new version reaches only the sandboxes of the process that took the request. Read the chart and the compose file for this before the assistant runs on more than one replica.
- **Standalone has no answer yet for who approves a skill.** The store and its row policies run on PGlite, as every migration does. Whether a person alone on a Mac is the owner of their own skills, and whether the Skills page shows there, is this plan's to decide.
- **The gateway used for the real-sandbox runs** was OpenShell 0.1.11 from `~/.p5s` on the build Mac, with the VM driver, loopback, TLS off and no sign-in. That is a test setup, not a deployment's.

## What plan 5 leaves this plan

Plan 5 was built on 2026-12-05 and 2026-12-06 (`completed/2026-12-05-phase-5-budgets.md`). Each line is read from that plan, its guide or its code unless it says otherwise.

- **The model's key is the server's now.** The server reads `ASSISTANT_MODEL_KEY` and `ASSISTANT_METER_KEY`, or the file each `_FILE` variable names. OpenShell's provider holds the meter's access key, made from the `aios-meter` profile in `deploy/assistant/profile.yaml`. That profile was not linted or imported with `openshell` (from Task 9's report).
- **A sandbox must reach the meter and nothing else.** The meter listens on its own port, 8788 by default, and binds `127.0.0.1` unless `ASSISTANT_METER_HOST` says otherwise. On the Mac and on CI's Docker driver a sandbox reaches it as `host.openshell.internal`. Whether that name resolves on OpenShell's Kubernetes driver is not known.
- **TLS to the meter is this plan's first run.** Off one machine, `ASSISTANT_METER_URL` must be `https`. The meter serves TLS from `ASSISTANT_METER_TLS_CERT` and `ASSISTANT_METER_TLS_KEY` (checked: `the meter serves TLS when given a certificate` in `apps/server/src/assistant/meter.test.ts`). No sandbox has reached it over TLS. How OpenShell's supervisor is told to trust a private certificate authority is not known (the owner's answer of 2026-12-05, item 3, in the plan).
- **The chart's meter values were rendered and never run.** `assistant.meter.enabled`, `assistant.meter.port`, `assistant.meter.from`, `assistant.meter.tlsSecretName` and `secrets.assistant` pass `node deploy/chart/check.mjs` and have met no cluster. With the meter on and `networkPolicy` off, the meter binds `0.0.0.0` and only its key and a live turn's token guard it (`deploy/KUBERNETES.md` says so). The chart renders with `env.ASSISTANT_OPENSHELL_URL` set and the meter off, and the server then stops at start.
- **Compose stays off.** `compose.yaml` passes no `ASSISTANT_*` variable. From inside the container the gateway's address is not local, so the meter's address must be `https` there too.
- **One server process is assumed, again.** The meter's live turns are in one process's memory. A meter in a second replica would refuse a turn's token.
- **Standalone needs two answers.** The meter listens on TCP, and standalone must open no TCP port by default (`the switch is off on first run and no TCP socket is listed` in `apps/desktop/e2e/standalone.spec.ts` is the guard). A person alone on a Mac with their own key has no administrator, so who sets a limit, and whether the Usage page shows, is this plan's to decide.
- **Bedrock, Vertex and Foundry.** The meter speaks the Anthropic Messages protocol to one `https` upstream and sends the key in `x-api-key`. An id that matches no shipped row, such as Bedrock's `anthropic.claude-haiku-5-5`, is charged at the price for any other model until an administrator prices it. An own price under such an id has no dearer rate for long prompts (run on 2026-12-25), so at the list's short rates Haiku 5.5's long prompts would be charged a fifth of their list price. Google Cloud lists the plain `claude-haiku-5-5`, which matches. Which name each provider's response reports was not checked. Opus 4.1 and Opus 4 list above that price, and they are served only on Bedrock and Google-managed Vertex (from the plan, "What is not closed").
- **A real model and a real bill.** Nothing has shown a provider's `usage` frames, that the forwarded headers and the `BETAS` list are enough for a real provider, or that a month's rows equal the provider's invoice. One answer against a real credential, with the log read after, settles the first two.
- **The Docker driver ran all eighteen real-sandbox tests,** the six plan 5 added among them: job `assistant-sandbox`, run 47684668363, at `ff1417a` (read in its log).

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
