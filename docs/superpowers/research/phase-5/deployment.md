# Phase 5, plan 6 (deployment): research record

Written 2026-12-25 for plan 6, before the plan was written. The brief is `docs/superpowers/plans/completed/phase-5-6-deployment.skeleton.md`. Code was read at `54665b7`. OpenShell was read at v0.1.14 unless a line names another version.

Each line says how it is known. "Lead" means the lead session opened the source or ran the command. "Reported" means a research agent read it and the lead session did not. "Inferred" means nobody has seen it happen. The research itself ran no cluster, gateway, virtual machine or model provider. **The kind trial (run A) ran afterwards, on the same day. Its results are in "What the kind trial showed", and where they differ from a line elsewhere, they are right.**

**Plan 6a is built (2026-12-26):** `docs/superpowers/plans/completed/2026-12-25-phase-5-kubernetes-assistant.md`. The operator's guide is `deploy/ASSISTANT.md`. What its kind job measured is in "What plan 6a measured". The skeleton named above now holds the Mac half alone.

## How this was gathered

Four read-only agents, one for each track. Their full reports are in `deployment-reports/`: `deployment-gateway.md`, `deployment-kubernetes.md`, `deployment-standalone-mac.md` and `deployment-model-sources.md`. The lead session rechecked the claims the plan rests on and ran three small probes. Where a report and this record disagree, this record is right. "Corrections to the reports" lists each case.

A second round ran the same day, after the trial, on decisions 3 to 9. Its three reports are `decisions-openshell.md`, `decisions-provider.md` and `decisions-image-and-clouds.md` in the same folder. The lead session rechecked the claims marked "lead" in "Decisions for the owner" and "What the second round changed". Where this record and those three differ on anything else, the three are newer.

## The findings that change the plan

1. **The Kubernetes half can be built now. The Mac half has no maintained driver.** OpenShell v0.1.12 is the last release with a macOS VM driver. v0.1.13 and v0.1.14 have none (lead: asset lists and release notes). The driver is moving to `ai-openshell/desktop`, which has a tag and no release, and whose README says its macOS build leaves the VM driver out (lead). The pull request that would package it, `ai-openshell/packages#36`, is open and was last updated on 2026-12-17 (lead).
2. **Our pin has two critical advisories against it.** GHSA-g344-x5pr-jph6 and GHSA-3wpq-8cfx-pc7f affect v0.1.12 and earlier and are fixed in v0.1.13 (lead). Both are in the policy for MCP and GraphQL traffic. Our profile's one endpoint is `protocol: rest`, so neither path is used (inferred).
3. **Our chart cannot connect to an OpenShell gateway.** The gateway wants a client certificate, and the chart neither mounts one nor accepts the three settings that name it (lead: `values.schema.json`, `deployment.yaml`, and `deploy/KUBERNETES.md`, which already says so).
4. **Standalone cannot answer a question, driver or no driver.** `apps/server/src/standalone.ts` never opens the meter and never stops the sandboxes. Only `main.ts` does (lead).
5. **CI's Docker-driver job has no future release to move to.** The Docker driver left the release with the VM driver (lead). The kind job replaces it.

## Settled questions from the skeleton

| Question | Answer | Known by |
|---|---|---|
| Does OpenShell run on kind? | Yes, on plain kind with its own network plugin. OpenShell's job 150392328094 of 2026-12-11 passed 99 of 99 tests on node v1.35.0 with Agent Sandbox v1.0.3, on a branch between v0.1.12 and v0.1.13 | Lead, in its log |
| Does OpenShell still test kind? | No. v0.1.14 tests k3s only, so nobody upstream would catch a break | Reported |
| What must exist first? | Kubernetes 1.33 or newer, the Agent Sandbox controller, a network plugin that enforces ingress and egress policy, and Landlock ABI 3 on the nodes. OpenShell's chart does not install the controller | Lead for the first two (`docs/kubernetes/setup.mdx`), reported for the rest |
| Does `host.openshell.internal` resolve on Kubernetes? | Not unless `server.hostGatewayIP` is set. Use the Service's full name, such as `https://aios.aios.svc.cluster.local:8788` | Reported. The setting is empty by default (lead) |
| May a sandbox reach a private address? | Yes, when the profile names the exact host. OpenShell's test `address_filter_exact_host_allows_private_but_not_always_blocked` covers it. That a provider profile's endpoint counts as exact is inferred | Lead, in source |
| How does the supervisor trust a private authority? | Chart value `supervisor.network.additionalCaConfigMapName`, a ConfigMap with the key `ca.crt`. Read once, at gateway start | Lead for the value, reported for the rest |
| Which pod calls the meter? | The supervisor pod, labelled `openshell.ai/boundary-role: supervisor`. Not the pod that runs `claude` | Lead for the labels, reported for the path |
| How does the server sign in? | Mutual TLS. A client has no static gateway token. With no OpenID Connect set, any certificate from the gateway's authority is a platform administrator | Lead for the last part (`workspace_authz.rs`), reported for the rest |
| Do the log lines differ by driver? | No. All drivers share one formatter, and the network part is the same in v0.1.11 and v0.1.14. Our parser misses two of its forms on every driver. See "Faults found in our code" | Reported, and lead for the two forms |
| Can a Mac skip e2fsprogs? | No. The driver runs `debugfs` on every sandbox start | Reported |
| Can a Mac fetch the image with no container runtime? | Yes, from a public registry, pinned by digest. A rootfs tar does not help, because the driver resolves a bootstrap image first | Reported |
| How long may the Mac's state folder path be? | 80 bytes. `<userData>/vm` fits a user name of up to 37 bytes, with `~/.aios-vm` as the fallback | Reported |
| Can standalone keep to no TCP port? | Not with the assistant on. The gateway listens on TCP only, and the meter needs a second port. Both can bind `127.0.0.1` | Reported |
| Bedrock, Vertex and Foundry through OpenShell's profiles? | The question is gone. OpenShell's provider holds only the meter's key, so the provider is chosen after the request has left the sandbox | Lead |

## What the kind trial showed

Run A, 2026-12-25, in CI on kind with Kubernetes 1.35.8 and kind's own network plugin: OpenShell 0.1.14, Agent Sandbox v1.0.3, our chart and server image, the SDK at 0.1.11, and a fake model. The scripts are in `scripts/deployment/`, run by `.github/workflows/openshell-trial.yml` on the branch `phase-5-deployment-research` only. Three of them, `ask.mjs`, `front.mjs` and `model.yaml`, have since moved to `deploy/chart/ci/fake-model/` and changed there. Commit `9dfcaef` holds all of them as they ran. **The figures are from run 51812019334, which passed every check.** Two runs before it, 51810654157 and 51809274811, each failed on faults in the trial's own checks, and their figures were close. The cold time in 51809274811, 8.8 s, included downloading one of OpenShell's images.

| Question | Answer |
|---|---|
| Does 0.1.14 start a sandbox on kind? | Yes, as uid 1001, with no privilege and no AppArmor setting |
| Does it reach our meter over TLS with a private authority? | Yes, with `additionalCaConfigMapName` set and a profile whose endpoint is the Service's full name. It was not tried without the authority, so the trial does not show that an untrusted certificate is refused |
| Does the SDK at 0.1.11 work with a 0.1.14 gateway? | Yes, for the profile, the provider, the sandbox, exec and the log |
| Time to the first answer | 5 s for a new sandbox with every image on the node, 0.5 s in one that is running. The fake model answers at once, so this is our own share |
| Memory for one session | About 160 MiB during a turn (139 for the workload, 20 for the supervisor). The highest seen was 161 and 20. Idle, the two held 20 MiB of memory that cannot be reclaimed. A long conversation was not measured |
| Quality of service | `BestEffort` for both pods, so they are evicted first |
| Pod security | Every pod in OpenShell's namespace passes the `restricted` standard (a server-side dry run) |
| Who reaches the meter? | A pod in OpenShell's namespace with the supervisor's label. Not the workload pod by itself, and not a pod in another namespace |
| Do the log lines match our parser? | Yes, for the two lines of one turn: `unparsed: 0`, `lost: false`. The second turn's lines had not been written when the check read the record |
| A gateway restart with nobody asking | The supervisor was Ready again 17 s after the restart finished, about 50 s after it began, and the same conversation then went on. Two runs agree, but it is when the supervisor next tried, not a fixed wait. A question asked before that fails: see the faults. From the restart on, that sandbox's network record says lines were lost |
| A gateway restart in the middle of a turn | The turn ends with `MODEL` about 30 s after the restart begins. The script's 45 s counts from the question, asked 15 s earlier |
| A server that is killed | Both sandbox pods were still there 30 s after it came back |

**Still open:** sessions for each node. The trial ran one sandbox at a time, so four at once was not tried. Plan 6a ran four: see "What plan 6a measured".

## What plan 6a measured

By `deploy/chart/ci/assistant-test.sh`, in job `assistant` of `.github/workflows/kubernetes.yml`, on kind with OpenShell 0.1.14, Agent Sandbox v1.0.3, SDK 0.1.14, our chart with nothing patched, and a fake model. **The figures are from run 51897361110 of 2026-12-26 (UTC), which passed every check on Kubernetes 1.35.8 and 1.37.0,** unless a line names another run. Every figure is from one of GitHub's runners, with everything on one node.

| Question | Answer, 1.35.8 and 1.37.0 | What limits it |
|---|---|---|
| Memory of one person's sandbox over 30 turns of 20 KB, 10 of question and 10 of answer | The pod that runs `claude` held at most 168 and 170 MiB that the kernel could not simply drop, and 172 and 173 MiB with every file page. Its supervisor held 24 MiB | `claude`'s own process, which starts anew for each turn. A sandbox in its second turn held 153 MiB, so the 600 KB of conversation adds under 20. The fake model reports one token for each answer, so `claude` never shortened the conversation, and it ran no tool. A real one was not measured |
| Four people's turns at once | 696 and 695 MiB for the eight pods at one moment | The same. The four sandboxes do not share |
| Time to the first answer | 5.9 s in a new sandbox, 0.5 s in a running one | OpenShell's start of two pods, then `claude`'s start. Every image was on the node and the model answered at once, so neither a pull nor a model is in it |
| What the wait before each turn adds | Medians of ten warm turns, with it and without it: 480 and 472 ms, and 460 and 444 ms. In all ten jobs of the unbroken build it was higher with the wait, by 4.5 to 27.5 ms (runs 51894557003, 51896168650, 51897361110, 51898778480, 51901226440 and 51902463327). One `true` in a sandbox, on a connection already open, took 10.4 ms, the median of 50 (run 51896168650) | A round trip through the gateway and the supervisor. The two sets of ten ran one after the other, on two servers. The difference between two servers alone is as large as most of this: three jobs with no wait on either side gave 10.5, -8 and -4.5 ms (runs 51897302226, 51898762705 and 51901246633), and three of the other broken builds, which have the wait, gave -3.5, -3.5 and -1 (runs 51897319950, 51897339209 and 51901266340). So it is about 10 ms by the one command, and under 30 by the turns. The job no longer takes this figure: it needed a server with the wait patched out, and the checks after it then ran against that server |
| A question asked as the gateway's restart finishes | Its first text came 19 s later, about 53 s after the restart began | When OpenShell's supervisor tries again, not our server, which asks each second |

**The sandbox's request stays 100m and 192Mi** (call 6 of the plan): 173 MiB rounded up to 64Mi is 192Mi. The LimitRange's 64Mi for the supervisor covers its 24.

What the same runs settled:

- **A conversation survives a real gateway restart,** with a skill and with none, asked just after it and after a turn it cut. In a build without the wait before each turn both conversations are lost (run 51897302226).
- **The network record goes on after a restart.** Lines read before it are written, the first row after it says `lost`, and later rows do not. No request was counted twice.
- **A killed server's sandboxes go** when it starts again. In a build without the sweep four stay, and two are still there after the assistant is turned off (run 51897319950).
- **Only the server and the supervisors reach the gateway.** Before `policies.yaml` was applied a pod in another namespace did too, and it does when the NetworkPolicy is left out (run 51897339209). So kind's network enforces the policy, and nothing else kept that pod out.
- **The LimitRange upsets nothing.** Every pod in OpenShell's namespace is `Burstable`, under the enforced `restricted` standard.
- **How a gateway's end looks to our server.** Eight loops ran commands in one sandbox through a restart (run 51894557003, both versions) and through a `kill -9` of the gateway (run 51896168650). Every failure was one the wait goes on from: gRPC 14, 1 and, on 1.35.8, 9. None was a stream that closed cleanly with no exit code. That one would end the wait at once, and so would a certificate file that cannot be read (both run against our built code, with no gateway). 17 million reads of the three files while their Secret changed four times failed not once. Some read files of two versions, which the wait goes on from too (run the same way).
- **A gateway that goes in the moment between the wait and the start of `claude` still costs the conversation.** Run 51894557003 sent a question and a restart together, and on 1.37.0 it ended with `SANDBOX` after 0.13 s.
- **Helm 4.3.3 refuses OpenShell's chart by its address and digest.** It compares the digest of the manifest with that of the file inside it. 4.3.2 accepts it, and `helm pull` works in both, so `openshell.sh` pulls first (run on a Mac with `helm template`, no cluster).

## Faults found in our code

Each is for plan 6 to fix, whatever the owner decides.

- **A question asked soon after a gateway restart loses the conversation.** The gateway refuses the exec with `failed_precondition` until the sandbox's supervisor has a session again, 17 s in the trial. Our pool reads any failed placing of the skills as a lost sandbox, so the person gets `SANDBOX`, and the sandbox and every conversation in it are dropped (the trial, and lead, in `pool.ts`). A person with no skills takes the same loss another way: `claude` itself never starts, and `turn.ts` ends the turn as `SANDBOX` (lead, read and not run). Fix both.
- **A gateway that accepts a connection and never answers leaves `start` pending.** The built `openShellRuntime` was pointed at a silent listener. It had not settled after 90 seconds, and it logged nothing (lead, run). `delete`, `create` and `attachProvider` take no deadline in the SDK at 0.1.11 (lead). The same calls through `client.raw` take `timeoutMs` (reported).
- **The network record can name a process as a host.** OpenShell's formatter test, and no code that runs, holds a refused bypass as `NET:REFUSE [MED] DENIED node(1234) -> 93.184.216.34:443/tcp`. `parseNetLine` returns the host `node(1234)` for it (lead, run. The line is from OpenShell's own test).
- **The network record misses plain HTTP sent through the explicit proxy.** `HTTP:POST [MED] DENIED claude.exe(413) -> POST http://...` counts as `unparsed` (lead, run).
- **Sandboxes outlive a server crash.** A person who does not come back leaves two pods running. The agent found no idle expiry in OpenShell (reported). The server should label its sandboxes and delete leftovers at start. The SDK has the `labels` field (lead).
- **A renewed client certificate is not picked up.** The three files are read once, and one client is kept for the life of the process (lead).
- **The image's user is not fixed.** On Kubernetes OpenShell runs the workload as uid 10001 unless told otherwise (lead: `DEFAULT_SANDBOX_UID`). Our Dockerfile lets `useradd` pick. Fix it at 1001 there and set `server.sandboxUid: 1001`.
- **The first question on a node can time out.** Our ready wait is 120 seconds, and the first start pulls a 1.47 GB image (inferred).
- **Haiku 5.5 on Bedrock may be priced 100 times too high.** `anthropic.claude-haiku-5-5` matches no shipped row and falls to $10 in and $50 out, against $0.10 and $0.50 (lead, in `prices.ts`). Which name Bedrock reports is not known.

## The shape this points to

### Kubernetes

- OpenShell v0.1.14 for the gateway, the SDK and CI. An operator installs Agent Sandbox v1.0.3 and OpenShell's chart in a namespace of their own, beside our chart. As a dependency it would share our namespace, where its gateway may create and delete Secrets (lead: `templates/role.yaml`).
- One gateway for each deployment, with mutual TLS and the chart's own client certificate. That certificate administers the gateway, so nothing else should share the gateway.
- The server imports, or updates, its own profile and provider at start. It does not lint: see "What the second round changed". An operator then copies no key or address by hand.
- Our chart gains the client certificate's Secret, and a way to trust a private authority for the model's address. The second is needed by an organization's own gateway and by CI's fake model, because `ASSISTANT_MODEL_BASE_URL` must be `https`.
- `workspace_volume: empty_dir`, since a conversation ends with its sandbox.
- Memory requests start from the trial's figures, about 160 MiB for the workload and 20 for the supervisor, and need a long conversation measured first. By default OpenShell sets none, so sandbox pods are the first to be evicted (reported).
- The CI job is outlined step by step in `deployment-reports/deployment-kubernetes.md`, section 1.7. It pins the kind node to v1.35.8, because our kind action's default, v1.37.0, is one OpenShell has never tested (reported). Plan 6a replaces that outline: it runs 1.35.8 and 1.37.0, and the server registers its own provider.

### Standalone on a Mac

**Replaced on 2026-12-30** by `mac-sandbox.md`. Kept as the OpenShell design.

- Off until the person turns it on. The rule "standalone opens no TCP port by default" then still holds. With it on there are two ports, both on `127.0.0.1`: the gateway behind a client certificate, and the meter behind its key and a live turn's token.
- e2fsprogs is built in our CI and ships in the app. Its source, our build script and the licence texts go on the same release (a reading of GPL-2.0 section 3, not legal advice).
- The app owns the gateway's whole life: download, checksum, certificates, start, stop, a stale process after a crash, and old image disks, which the driver never removes.
- v0.1.12's driver must not run under a v0.1.14 gateway. The launch protocol is the same, but `proto/compute_driver.proto` changed between them (lead, by diff), and nobody has tested the pair.
- GitHub's macOS runners are reported unable to start a virtual machine, so the proof is a run on a real Mac.

### Model sources

- Bedrock and Foundry both offer Anthropic's Messages protocol over `https` and take a static key in `x-api-key`, which is what the meter sends (lead, in their docs). One check of ours blocks both: `isOrigin` refuses a base URL with a path, and both live under `/anthropic` (lead).
- So the change is small: allow a path, add it in the meter, and read Bedrock's ids in the price table.
- Google Cloud takes only bearer tokens that expire (lead, in its docs). It should wait until someone asks.
- The likeliest first failure on Bedrock is the `per-turn-control-2026-07-01` beta, which `claude` itself withholds from Bedrock (inferred from the binary's strings).

## Questions for Anthropic

These are readings of `code.claude.com/docs/en/legal-and-compliance` and the Agent SDK overview by an agent, not legal advice. Ask 2 and 3 before the feature is released: they reach an organization that builds its own image too.

1. May a public registry image that anyone can pull, without agreeing to any terms, include Claude Code? The legal page allows preinstalling it in a product under conditions, and says nothing about anonymous public redistribution (reported). Decision 4 no longer waits on this.
2. An organization's key serves its own members. The terms allow a customer to manage keys for its own authorized users, and forbid paying for or reselling its end users' usage. Which is this?
3. The terms say a product may not remove or restrict Claude Code's own sign-in methods. Our sandbox reaches only the meter. Is that a restriction?
4. May a public server image and a public desktop app carry the Agent SDK's own JavaScript? Its licence is Claude Code's, "All rights reserved" with a link to the legal page (added 2026-12-30).
5. The terms say a product's maker may not pay for, resell or intermediate its users' usage. On a Mac our meter holds the person's own key and forwards their requests, and Anthropic bills them directly. Does it intermediate (added 2026-12-30)?
6. A person alone on their Mac may point the app at a gateway that they run. May that gateway be backed by their own subscription-plan login, for themselves alone (added 2026-12-30)? For anyone else the design already says no.

## Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| 1 | One plan 6, or two | **Decided by the owner, 2026-12-25:** two. Kubernetes first, on v0.1.14. The Mac after it |
| 2 | Which OpenShell the Mac runs | Decide when the Mac plan starts. Build and prove on v0.1.12 if upstream has still released nothing. Do not release widely on it, because it gets no fixes, and finding 2's two critical advisories are open in it |
| 3 | On or off by default in a deployment | **Decided, 2026-12-25:** off. The chart gets one switch, `assistant.enabled`, in place of two that do not know about each other, and refuses to render half a configuration |
| 4 | Where the sandbox image is published | **Decided, 2026-12-25:** nowhere in 6a. We ship the Dockerfile, build it in CI for amd64 and arm64, and test that its Claude Code is the Agent SDK's. An organization builds it and pushes it to its own registry. This replaces the first recommendation, a public image after Anthropic's answer. A written yes from Anthropic reopens it |
| 5 | How an organization installs OpenShell | **Decided, 2026-12-25:** beside our chart, in a namespace of its own, from our guide: Agent Sandbox v1.0.3 by hash and OpenShell 0.1.14 by digest. The kind job installs from the same values file and manifests the guide names. Built-in certificates. Only the Kubernetes versions the job ran are claimed |
| 6 | Who registers the model provider in OpenShell | **Decided, 2026-12-25:** the server, at start, and again before a sandbox if that failed. It never refuses to start over it. The profile and provider are named after the deployment. `ASSISTANT_PROVIDER` and `deploy/assistant/profile.yaml` go, and nothing is left for an operator to do by hand |
| 7 | Which clouds plan 6 claims | **Decided, 2026-12-25:** Foundry and Bedrock, by static key, labelled "not run" until someone runs them. For Bedrock the guide names `bedrock-runtime` with `global.` ids first and `bedrock-mantle` second. It repeats AWS's warning that long-lived keys are for exploration. Google later |
| 8 | How often OpenShell is bumped | **Decided, 2026-12-25:** monthly, to the newest patch, and within two working days of learning of an advisory on a path we use. A daily scheduled workflow looks for advisories, because nothing else would show one |
| 9 | When to leave OpenShell | **Decided, 2026-12-25:** for an unfixed escape or key leak on our path, tell operators to turn the assistant off the same day. Start building the fallback when the kind job cannot pass with the `restricted` standard enforced, when such a flaw is still unfixed 14 days after we learn of it, when OpenShell has blocked every bump for 60 days, or when the Kubernetes driver leaves OpenShell's core release. The fallback is our own pods under gVisor, or Kata where the nodes have it. Build nothing now |
| 10 | How e2fsprogs ships | In the app, with its source on the same release |
| 11 | Two local ports in standalone | Yes, behind a switch that is off at first and names both ports |
| 12 | A spending limit for a person alone | Ask for one when they enter their key, with "no limit" as a choice |
| 13 | Usage and Skills in standalone | Show both when the assistant is on. The local account is already the owner, so it approves its own skills |

**The owner accepted the recommendations of 2 and 10 to 13 on 2026-12-29,** as the rows say. OpenShell had still released no Mac driver after v0.1.12 that day (`gh release list -R ai-openshell/openshell`), so the Mac was to run v0.1.12. **On 2026-12-30 the owner chose the macOS sandbox instead** (`mac-sandbox.md`). Rows 2, 10 and 11 go with OpenShell. Rows 12 and 13 stand.

**Who decided 3 to 9.** The owner asked on 2026-12-25 for more research on them, and for its confirmed findings and recommendations to be recorded "as our decisions". The rows above are those. They are settled, and open to his correction like any other.

### Why, and what would change each

| # | Why | What would change it |
|---|---|---|
| 3 | A gateway address with the meter off renders today, and the server then refuses to start (run on a render and on the configuration check). With one replica and `Recreate`, that is the whole site down (inferred) | Nothing found |
| 4 | The npm package is "all rights reserved" and grants no redistribution (reported). A public GitHub package cannot be made private again (reported). A public base image without Claude Code would save an organization no step | Anthropic's written yes |
| 5 | As a dependency, OpenShell would share the namespace that holds our pepper. OpenShell's own setup page installs the newest Agent Sandbox, which OpenShell does not test (reported) | OpenShell shipping a chart that installs the controller |
| 6 | A hand-copied key and address are the easiest thing to get wrong, and the server's certificate already administers the gateway (lead) | One gateway shared by several teams through OpenID Connect |
| 7 | One small change opens both clouds and an organization's own gateway under a path. `bedrock-mantle` does not offer Opus 5.6 or Sonnet 5.6 (reported) | A run in which a cloud refuses the route or `?beta=true` |
| 8 | OpenShell's five advisories are not in GitHub's reviewed database (lead, for two of them), so Dependabot's alerts stay silent. Three of the five were published 14 to 24 days after their fix was released (reported) | Advisories that reach the reviewed database, or a maintained older line |
| 9 | Every advisory so far was published with its fix already out, so a clock that starts at the advisory never runs (reported) | The assistant gaining a shell, which makes a second kernel boundary worth having first |

### What the second round changed

- **A gateway restart shows as three errors, not one** (lead, in `grpc/sandbox.rs`). The gateway answers `failed_precondition` until the sandbox is Ready, `unavailable` when no supervisor session comes within 15 seconds, and `deadline_exceeded` when the relay does not open. An owner record counts as live for 45 seconds. So waiting for Ready is not enough, and a fix for the first error alone still loses conversations.
- **The server must not lint its profile at start.** Lint reports a conflict once the profile exists (lead). Import, then update.
- **`node(1234)` is written by no OpenShell code** at v0.1.11 or v0.1.14. It is only in the formatter's own test (lead). Three other line forms do count as `unparsed` today: a refused `NET:OPEN` with no process, `NET:FAIL`, and an IPv6 destination (run by the agent on our parser).
- **New faults in our code** (reported, the first one run against a local fake): after a connection goes silent, every later call on the one kept client times out. The network record stops for good after a gateway restart. A `stop` that failed is remembered and never tried again.
- **The gateway's port accepts a client with no certificate** and refuses it later, per call (lead, in `cli.rs`). So the port needs a network policy of its own.
- **The supervisor pod's memory request has no setting.** A namespace `LimitRange` is the likely way (reported, not run).
- **OpenShell's chart has no schema,** so a misspelled value renders without a word (lead for the missing file, reported for the render).
- **A new gateway leaves running sandboxes on their old images** (reported). A security bump is finished only when they are gone.

## Runs that need the owner's word

| Run | What it does outside this machine | What it settles |
|---|---|---|
| A. A kind trial in CI (**done**, see "What the kind trial showed") | Pushes a branch. The job pulls OpenShell's chart and images and Agent Sandbox's manifest onto GitHub's runner | Whether v0.1.14 starts a sandbox on kind, reaches our meter over TLS, and answers from the fake model. Memory and start time for each session |
| B. One real answer | Calls Anthropic's API with a Console key that has a $1 limit, which the owner makes and saves in a file. Estimated under $0.25, not measured | Whether the forwarded headers, the beta list and the token counts are right |
| C. The Mac driver (**done** 2026-12-29, see `mac-driver.md`) | Downloads two files from OpenShell's v0.1.12 release, 77 MB together | Whether v0.1.12 works with our image and tests. It does |
| D. Bedrock and Foundry | Needs an account with each | Which model name each reports, and which betas it refuses |

A comes first. The Kubernetes plan rests on it. The owner approved A on 2026-12-25, and it ran that day.

## Corrections to the reports

- `deployment-gateway.md`, Q6, says Kubernetes always runs the workload as uid 1000, from OpenShell's docs. The code's default is 10001. Use 1001, not 1000.
- `deployment-gateway.md`, Q1, says it is not known whether a v0.1.12 driver works under a v0.1.14 gateway. Still true, and the compute protocol did change, so do not try it.
- `deployment-kubernetes.md`, 1.4, lists one line form our parser misses. There are two, and the second gives a wrong host.
- `deployment-kubernetes.md`, section 6, leaves open whether SDK 0.1.11 fits a v0.1.14 gateway. `deployment-gateway.md` found the client code the same at both versions. The plan moves the SDK to 0.1.14 anyway.
- `deployment-kubernetes.md`, 1.6, says the next turn in the same sandbox works after a gateway restart. It does once the supervisor is Ready, and fails before that.
- `deployment-kubernetes.md`, section 4, says one run settles every row. It left "four at once" open.
- `decisions-image-and-clouds.md`, section 3, says the personal-notes notice uses only the host, so a path does not change it. Since plan 6a's Task 8 a changed path of the model's address asks each person again, because a path can name another receiver (checked by `a changed model base URL asks again` in `apps/server/src/http/routes/assistant.test.ts`). What the notice shows is still the host.
- The same section says `bedrock-mantle` does not offer Claude Opus 5.6 or Sonnet 5.6. Read again on 2026-12-26 on Anthropic's "Claude in Amazon Bedrock (bedrock-mantle)" page: its list has neither, and has Claude Haiku 5.5. The guide says so.
- `decisions-openshell.md`, section 2, says a misspelled value of OpenShell's chart renders without a word. Run again on 2026-12-26 on the chart 0.1.14 with Helm 4.3.2 and two misspelled keys: exit 0, no warning, the same render.
- The README named Fable and Mythos as the models whose text a provider keeps for 30 days. Anthropic's "API and data retention" page, read on 2026-12-26, lists Claude Opus 5.6 with them.

## Not checked

- Anything that needs a run: see the table above.
- Managed clusters, OpenShift and service meshes.
- Whether a namespace `LimitRange` upsets OpenShell's check of its own pods. Its source reads no resources there (reported). Plan 6a ran it, and it does not: see "What plan 6a measured".
- The attestations and signatures on OpenShell's files.
- Every line marked "reported". The plan should recheck the ones it builds on.
