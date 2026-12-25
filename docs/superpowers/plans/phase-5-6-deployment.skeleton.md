# Phase 5, plans 6a and 6b: Deploying the assistant (skeleton)

**Status:** Skeleton. It records what the two halves build, what is decided and what is still open: **6a, Kubernetes, comes first, and 6b, the Mac, after it** (owner, 2026-12-25). It is not an implementation plan. **6a has its own now: `2026-12-25-phase-5-kubernetes-assistant.md`, which replaces this skeleton for the Kubernetes half.** 6b gets one when its turn comes. Which half an item belongs to follows the research record's decisions table, except the guide, which 6a starts and 6b adds to.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Assistant" (the sandbox table and "Model key"), "Deployment", "Platform support".
**Umbrella:** `phase-5-assistant.skeleton.md`. **Prototype results:** `docs/superpowers/research/phase-5/prototypes.md`. **Research:** `docs/superpowers/research/phase-5/deployment.md` (2026-12-25).
**Depends on:** plans 1 to 5. Phase 4's Helm chart (`deploy/chart`) and phase 3's desktop app.

## Goal

An organization turns the assistant on in its Kubernetes deployment, and a person on an Apple Silicon Mac gets it in standalone mode, with the app installing what the sandbox needs.

## What will be built

- **6a, Kubernetes:** OpenShell beside the server through its Helm chart, the settings that join the two, and a CI job on a throwaway kind cluster that starts a sandbox and runs one session with the fake model.
- **6b, macOS Apple Silicon, standalone:** the desktop app downloads OpenShell's release files, verifies their checksums, and starts the gateway with the VM driver. No container runtime. OpenShell v0.1.12 is the last release with that driver, and no maintained one exists today.
- **6a, the sandbox image:** built and pinned, and not published (decision 4, 2026-12-25).
- **6b, standalone model access:** the person's own key, kept in the operating system's secure storage, or connecting the app to an organization's server.
- **6a, model sources beyond the first:** Bedrock and Foundry by static key. Google Cloud needs expiring tokens and is recommended for later.
- **6a, then 6b, the guide:** `deploy/ASSISTANT.md`.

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
- The gateway refused to start with no user authentication set.
- The VM driver's socket path must be under 104 bytes, which leaves 80 for the state folder we choose.
- OpenShell ships no provider profile and no sandbox image with Node or Claude Code.
- The VM driver reads a custom image from local Docker or Podman, from a registry, or from a rootfs tar. The prototype used OrbStack's Docker. The registry and tar routes were not tried.
- Each VM sandbox has 2 vCPUs and about 2 GiB by default. Both are settings. On Kubernetes OpenShell sets no request and no limit. First start of a 1.47 GB image took 23.8 seconds, a warm start 1.3 seconds.
- npm's release-age rule does not apply inside an image build, so the image needs its own pin.

## What plan 4 leaves this plan

Plan 4 was built on 2026-12-05 (`completed/2026-12-05-phase-5-skills.md`). Each line is read from that plan or its code unless it says otherwise.

- **Skills need no new setting.** No `ASSISTANT_*` variable was added (checked: `packages/core/src/config/assistant.ts` names no skill). Migration `0012_skills` adds two tables. The three shipped texts are in the server image, in `@aios/skills`' `dist/assistant/`.
- **`grill-me` and `onboard` are offered to nobody unless `ASSISTANT_PERSONAL_NOTES` is `true`.** A deployment with it off has one skill, `onboard-organization`, for owners, administrators and editors.
- **The image must have `node` and a `/sandbox` its user can write.** The server places skills with one exec of `node` that writes `/sandbox/.aios/skills/<digest>`. The image in `deploy/assistant` has both.
- **The network record reads OpenShell's own log.** It takes lines with source `sandbox` and target `ocsf` and reads four line forms. Those were seen on the VM driver, and the tests that parse them pass on the Docker driver in job `assistant-sandbox`. On the Kubernetes driver a turn's lines matched too, in the kind trial. The parser misreads two forms on every driver (the research record, "Faults found in our code").
- **Not run, and this plan's to run:** the compose stack with skills on (the chart placed one in the kind trial), `0012_skills` in an upgrade of either, and a sandbox that lives for hours, where the log watch may end. A gateway restart ends the watch, and the record then says lines were lost.
- **One server process is assumed.** A stop or a new version reaches only the sandboxes of the process that took the request. Read the chart and the compose file for this before the assistant runs on more than one replica.
- **Standalone has no answer yet for who approves a skill.** The store and its row policies run on PGlite, as every migration does. Whether a person alone on a Mac is the owner of their own skills, and whether the Skills page shows there, is this plan's to decide.
- **The gateway used for the real-sandbox runs** was OpenShell 0.1.11 from `~/.p5s` on the build Mac, with the VM driver, loopback, TLS off and no sign-in. That is a test setup, not a deployment's.

## What plan 5 leaves this plan

Plan 5 was built on 2026-12-05 and 2026-12-06 (`completed/2026-12-05-phase-5-budgets.md`). Each line is read from that plan, its guide or its code unless it says otherwise.

- **The model's key is the server's now.** The server reads `ASSISTANT_MODEL_KEY` and `ASSISTANT_METER_KEY`, or the file each `_FILE` variable names. OpenShell's provider holds the meter's access key, made from the `aios-meter` profile in `deploy/assistant/profile.yaml`. That profile was not linted or imported with `openshell` (from Task 9's report).
- **A sandbox must reach the meter and nothing else.** The meter listens on its own port, 8788 by default, and binds `127.0.0.1` unless `ASSISTANT_METER_HOST` says otherwise. On the Mac and on CI's Docker driver a sandbox reaches it as `host.openshell.internal`. On Kubernetes that name does not resolve unless `server.hostGatewayIP` is set, so the meter's address is its Service's full name.
- **TLS to the meter ran in the kind trial, and has no kept test.** Off one machine, `ASSISTANT_METER_URL` must be `https`. The meter serves TLS from `ASSISTANT_METER_TLS_CERT` and `ASSISTANT_METER_TLS_KEY` (checked: `the meter serves TLS when given a certificate` in `apps/server/src/assistant/meter.test.ts`). OpenShell's chart value `supervisor.network.additionalCaConfigMapName` names a private certificate authority for its supervisors to trust.
- **The chart's meter values ran in the kind trial, and no kept job runs them.** `assistant.meter.enabled`, `assistant.meter.port`, `assistant.meter.from`, `assistant.meter.tlsSecretName` and `secrets.assistant` pass `node deploy/chart/check.mjs`. With the meter on and `networkPolicy` off, the meter binds `0.0.0.0` and only its key and a live turn's token guard it (`deploy/KUBERNETES.md` says so). The chart renders with `env.ASSISTANT_OPENSHELL_URL` set and the meter off, and the server then stops at start.
- **Compose stays off.** `compose.yaml` passes no `ASSISTANT_*` variable. From inside the container the gateway's address is not local, so the meter's address must be `https` there too.
- **One server process is assumed, again.** The meter's live turns are in one process's memory. A meter in a second replica would refuse a turn's token.
- **Standalone needs two answers.** The meter listens on TCP, and standalone must open no TCP port by default (`the switch is off on first run and no TCP socket is listed` in `apps/desktop/e2e/standalone.spec.ts` is the guard). A person alone on a Mac with their own key has no administrator, so who sets a limit, and whether the Usage page shows, is this plan's to decide.
- **Bedrock, Vertex and Foundry.** The meter speaks the Anthropic Messages protocol to one `https` upstream and sends the key in `x-api-key`. An id that matches no shipped row, such as Bedrock's `anthropic.claude-haiku-5-5`, is charged at the price for any other model until an administrator prices it. An own price under such an id has no dearer rate for long prompts (run on 2026-12-25), so at the list's short rates Haiku 5.5's long prompts would be charged a fifth of their list price. Google Cloud lists the plain `claude-haiku-5-5`, which matches. Which name each provider's response reports was not checked. Opus 4.1 and Opus 4 list above that price, and they are served only on Bedrock and Google-managed Vertex (from the plan, "What is not closed").
- **A real model and a real bill.** Nothing has shown a provider's `usage` frames, that the forwarded headers and the `BETAS` list are enough for a real provider, or that a month's rows equal the provider's invoice. One answer against a real credential, with the log read after, settles the first two.
- **The Docker driver ran all eighteen real-sandbox tests,** the six plan 5 added among them: job `assistant-sandbox`, run 47684668363, at `ff1417a` (read in its log).

## Research

Done on 2026-12-25 from source and docs, then run A, the kind trial, which passed its main path the same day: `docs/superpowers/research/phase-5/deployment.md`. It answers the questions this section used to list, except sessions for each node, which nothing has measured. Signing and notarization on the Mac is in `deployment-reports/deployment-standalone-mac.md`, section 1.6.

## Decisions the owner still has to make

The thirteen decisions are in the research record under "Decisions for the owner". 1 and 3 to 9 are decided. 2 and 10 to 13 wait for 6b. The runs that need the owner's word are under "Runs that need the owner's word". The owner approved the first of them, the kind trial (run A), on 2026-12-25.

## Done when

- **6a:** The CI job on kind passes: a Helm install with the assistant on, a sandbox ready, one session answered.
- **6b:** On a clean Apple Silicon Mac with no Homebrew, the desktop app installs the sandbox and a standalone session answers.
- **6a:** With no key set, the install stops and names the missing value.
- **6b:** With no key set, the assistant says so and nothing else in the product is affected.
