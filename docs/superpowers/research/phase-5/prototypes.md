# Phase 5 prototypes: results

Run on 2026-12-04 on an Apple Silicon Mac (macOS, arm64). The four prototypes are the ones the design spec requires before phase 5 is planned ("Prototypes required before phase 5 is planned"). All four passed, each with the limits named below. Everything here is throwaway. The scripts are in `scripts/`, and nothing in them is product code.

Versions: OpenShell 0.1.11 (the research record was written against 0.1.10), `@ai-openshell/sdk` 0.1.11, `@anthropic-ai/claude-agent-sdk` 0.3.334, Claude Code 2.1.334 in the sandbox, Node 24 in the sandbox.

## Results

| # | Prototype | Result | Evidence |
|---|---|---|---|
| 1 | The Agent SDK's process in an OpenShell sandbox, driven through the TypeScript SDK's interactive exec | Passed | `scripts/run.mjs`. The SDK ran on the host. `spawnClaudeCodeProcess` handed the process to `client.sandbox.execInteractive`. One session loaded a skill, the skill ran a shell command in the sandbox, and the file it wrote was there afterwards. The `canUseTool` callback fired on the host. 4 turns, about 3.7 s. |
| 2 | The model key injected at the proxy while the sandbox holds a placeholder | Passed | The sandbox's `ANTHROPIC_API_KEY` was `openshell:resolve:env:...`. The model answered. A live `claude` process's environment and writable memory (3.77 GB, streamed to the host) held the real key 0 times and the placeholder 8 times. The sandbox's readable files held it 0 times. A dummy credential sent to a local echo server arrived as the real dummy value. |
| 3 | OpenShell's VM driver on Apple Silicon, from release files, no Homebrew | Passed, with one dependency the release files do not supply | A sandbox reached `Ready`. 12.5 s cold with the 512 MB default image pull, 1.3 s warm, 23.8 s for the first start of a 1.47 GB custom image. See "What the release files do not supply". |
| 4 | Notes served into the sandbox through the policy layer | Passed | `scripts/notes-through-policy.test.ts.txt`, run as a vitest file in `apps/server` on PGlite. A `read_note` tool lived on the host as an in-process SDK MCP server and called `getNote` under `withUser` as alice. The sandboxed session got alice's team note and "Not found." for bob's. The test asserted both calls and that bob's text never reached the result. |

Each timing is one run.

## What the release files do not supply

- **e2fsprogs.** The VM driver needs `mke2fs`, `debugfs` and `e2fsck`, 1.43 or newer, on the host. OpenShell's docs say it "does not install or manage these host dependencies". The prototype got them from `brew:e2fsprogs` through mise (`mise.toml`). mise fetched the Homebrew bottle itself and did not call `brew`. The driver finds a private copy through `PATH`. The desktop app has to bring these three tools, and e2fsprogs is GPL-licensed.
- **Launch signing keys.** A VM sandbox will not start without a signing bundle. `openshell-gateway generate-certs --output-dir <dir>` writes one.
- **Gateway sign-in.** The gateway refuses to start with no user authentication. The prototype turned it off on loopback. The product must not.
- **Provider profiles.** None is built in. The prototype imported an edited copy of OpenShell's example Anthropic profile.
- **A sandbox image.** The default image has no Node, no curl and no Claude Code. The prototype built one (`scripts/Dockerfile`) with OrbStack's Docker, because the VM driver reads local images from Docker or Podman. A registry image or a rootfs tar would avoid a container runtime. Not tried.

## What the plan should know

- **The socket path limit.** The VM driver's Unix socket path must be under 104 bytes. A state folder under a long path fails with "path must be shorter than SUN_LEN". `~/Library/Application Support/<app>/...` is at risk.
- **The network is closed by default, and opened per binary.** With no provider attached the sandbox reaches nothing. A profile opens one host for the binaries it names. `node` in the same sandbox was refused with `EACCES` while `claude` and `curl` got through. There is no proxy variable: interception is transparent.
- **A credential is bound to its profile's host.** The Anthropic profile's key goes to `api.anthropic.com` only. Another base URL needs its own profile that names that host.
- **A credential change takes about 10 seconds to reach a running sandbox** (one observation: three 401s at 3-second intervals, then 200).
- **Skills.** In the sandbox `HOME` is `/sandbox`, which is also the working folder. A skill under `/sandbox/.claude/skills` loaded only with `settingSources` including `"user"`.
- **Notes need no network path.** An in-process SDK MCP server runs its tools in the server's process and reaches the sandboxed `claude` over the same stdio stream as everything else.
- **Memory.** Each VM has 2 vCPUs and about 2 GiB. The `claude` process mapped about 3.8 GB of writable address space, most of it untouched.
- **npm's release-age rule does not apply inside an image build.** The first image build pulled a Claude Code version newer than the host's two-day rule allows. The image was rebuilt with an older version. An image build for the product needs its own pin.

## How the model was reached

No Anthropic Console key was available. The model was reached through the owner's own Anthropic-compatible proxy, with the proxy's key held by OpenShell and `ANTHROPIC_BASE_URL` set on the sandboxed process. This proves the key path. It is not how the product gets a model: the spec's constraint stands that the organization holds a model key or a user brings their own, and that a person's own Claude account may not be used inside the product without Anthropic's approval.

## Not checked

- Kubernetes. Every run was the VM driver on one Mac.
- Memory of processes the sandbox user cannot read (the guest's root processes), and the VM's memory as seen from the host.
- How OpenShell stores a credential at rest on the gateway.
- A sandbox image built without a container runtime.
- e2fsprogs built from source or shipped privately, without Homebrew's bottle.
- Start time and memory under more than one sandbox.
- Streaming to a browser, resuming a session, idle sandboxes, budgets, and the leak-prevention rules. These are the skeleton's research items, not prototypes.
- Prototype 4 on PostgreSQL. It ran on PGlite only.

## Reproducing

`scripts/gateway.toml` is the gateway config with `$P5` for the scratch folder. `scripts/package.json` names the two SDKs. The gateway, its state and the stored key were deleted after the runs.
