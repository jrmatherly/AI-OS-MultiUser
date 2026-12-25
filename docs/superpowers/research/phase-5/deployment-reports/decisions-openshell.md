# Decisions 5, 8 and 9: installing, bumping and leaving OpenShell

Goal: an organization turns the assistant on in its Kubernetes deployment. Written 2026-12-25 for plan 6a.

Labels: **[S]** read in source at `v0.1.14` unless another tag is named. **[D]** read in docs, release notes, an issue or an API answer. **[R]** run by me on a Mac (no cluster, no gateway). **[I]** inferred. **[NF]** not found. "Trial" is the kind trial in `../deployment.md`.
Paths are in `ai-openshell/openshell`. `values` = `deploy/helm/openshell/values.yaml`, `setup` = `docs/kubernetes/setup.mdx`, `drv` = `crates/openshell-driver-kubernetes/src`. An issue `#n` is `https://github.com/ai-openshell/openshell/issues/n`.

## 1. State on 2026-12-25
- **OpenShell:** v0.1.14 (2026-12-22) is the newest. Fifteen stable releases since 2026-09-25, weekly since v0.1.3 [D, `gh api repos/ai-openshell/openshell/releases`]. Only the newest patch of a line gets fixes [D, `SECURITY.md:33-41`].
- **Its advisories:** five published. None affects v0.1.14 [R, `gh api .../security-advisories`, compared by version].
- **Agent Sandbox:** newest v1.0.15 (2026-12-17). It has published no advisory [D, same API on `kubernetes-sigs/agent-sandbox`]. That is not proof of none: its policy sends reports to Kubernetes' security list.
- **Is v1.0.3 hurt by a later fix?** I found no security fix to the core controller in the notes of v1.0.4 to v1.0.15 [D]. The controller fixes there concern warm pools, claims, suspend and names over 63 characters. We use none of these. No advisory was listed for the `golang.org/x/net` v0.59.0 in its `go.mod` [D]. Its other dependencies and its image were not scanned.
- **Is v1.0.15 compatible?** Likely, and untested. The `Sandbox` CRD diff from v1.0.3 removes no line [R, `git diff`], and OpenShell reads `v1beta1` [S, `drv/driver.rs:801`]. v1.0.14 changed the selectors of the controller's own Services, and OpenShell makes its own boundary Service [D]. Upstream's `main` still tests v0.4.6, v0.5.0 and v1.0.3 [S]. **Stay on v1.0.3.**
- **Trap:** OpenShell's setup page applies `releases/latest/download/sandbox.yaml` [D, `setup:55`]. Today that is v1.0.15, which OpenShell never tested. Our guide must give the exact URL and hash.
- **Kubernetes:** 1.35 to 1.38 are supported upstream, and 1.35 ends 2027-02-28 [D, https://endoflife.date/api/kubernetes.json]. OpenShell tests k3s 1.33.13 only, a line that ended 2026-06-28 [S, `tests/tmachine/guest-inputs.nix:42`, and the same on `main`]. The Trial adds 1.35.8. **Nobody has shown 1.36, 1.37 or 1.38**, and our own chart is tested on 1.37.

## 2. The install
The chart, gateway, supervisor and sandbox images pass `cosign verify` with OpenShell's documented identity [R, cosign 3.1.7, command in `docs/security/verify-image-contents.mdx:48`]. The values below render with the published chart [R, `helm template`]. This exact set was not installed.

**Before:** Kubernetes 1.35, a network plugin that enforces ingress and egress policy, Linux 6.2 or newer with Landlock on, a default StorageClass for the gateway's 1Gi disk, Helm, and cluster-admin once.

1. Fetch `https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml`. Check sha256 `725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96` [R]. Apply it server-side and wait for the CRD and the controller.
2. Create namespace `openshell` with `pod-security.kubernetes.io/enforce=restricted`. Put nothing else in it. The gateway may create and delete Secrets there.
3. Create ConfigMap `meter-ca` (key `ca.crt`), and Secret `openshell-kek`, key `key-encryption-key`, the text of `openssl rand -base64 32` with no newline.
4. `helm install openshell oci://quay.io/ai-openshell/charts/openshell:0.1.14@sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a -n openshell -f values.yaml --wait --timeout 5m`
5. Apply the LimitRange and the NetworkPolicy below. Copy Secret `openshell-client-tls` into our namespace. Install our chart.

```yaml
resources: { requests: { cpu: 500m, memory: 512Mi } }   # the chart's own suggestion, values:459-463
metrics: { enabled: false }                             # or scrape it; on by default
supervisor: { network: { additionalCaConfigMapName: meter-ca } }
server:
  telemetryEnabled: false
  sandboxUid: 1001
  credentialStorage: { existingSecret: openshell-kek }
  # sandboxImagePullSecrets: [{ name: ... }]            # while the assistant image is private
gatewayConfig:
  openshell.drivers.kubernetes:
    workspace_volume: empty_dir
    workspace_default_storage_size: 1Gi
    # sandbox_node_selector: { pool: sandboxes }        # optional, workload pods only
```

| Skipped | What goes wrong |
|---|---|
| Checking the spelling of a value | **Nothing warns you.** The chart has no `values.schema.json`, and a misspelled key renders without a word [R] |
| `restricted` label | Nothing breaks. A later pod that needs privilege would be admitted. The Trial's pods pass it by a dry run, not by enforcement. Do not put it on `agent-sandbox-system`: that controller's pod sets no security context, so it should be refused [I, from the manifest] |
| `existingSecret` | A plain Helm install keeps its key. A tool that renders with `helm template`, such as Argo CD, makes a new key each time [R, two renders, two keys], and stored credentials become unreadable [D]. The same tools need `agentSandbox.preflight.enabled: false` unless they pass the cluster's API list [R for the failure] |
| `additionalCaConfigMapName` | Every question ends in a TLS failure if the meter's certificate is private [I]. Restart the gateway after changing it |
| `sandboxUid` | The workload runs as uid 10001, which our image does not know [S] |
| `empty_dir` | A 2Gi disk for each sandbox. A quota that refuses it shows as a 300 s wait and a wrong message [D, #5491] |
| Requests on the pods | The supervisor is evicted first under memory pressure, and its sandbox dies. OpenShell reopened this on 2026-12-19 after seeing it [D, #3415]. There is no value for it |
| `telemetryEnabled: false` | Anonymous usage counts leave the cluster. On by default [S, values:544] |
| `metrics.enabled: false` | Port 9090 answers in plain HTTP to any pod [S, values:346-352] |

**LimitRange.** Use it, with `defaultRequest` only and no default limit. The Trial's supervisor used 20 MiB, so 50m CPU and 64Mi is a fair start. The driver's check of its admitted workload pod reads identity, seccomp, DNS, labels and mounts, and not `resources` [S, `drv/driver.rs:3401`]. An operator upstream names it as a workaround [D, #3415]. Our server should set the workload's own request at create. A cluster that demands limits on every container refuses the supervisor pod [D, #3930]. Prove it in the kind job.

**The gateway's port.** The record calls mutual TLS the only guard. It is weaker than that. The TLS layer accepts a client with no certificate, because supervisors sign in with a token, and the refusal comes later, per call [S, `crates/openshell-server/src/cli.rs:654-662`]. So any pod can reach the gateway's parser. Add one NetworkPolicy that selects only the gateway pod (`app.kubernetes.io/name: openshell`, `app.kubernetes.io/instance: openshell`) and admits TCP 8080 from our server's pod and from pods in `openshell` labelled `openshell.ai/boundary-role: supervisor`. Kubelet's probes come from the node, which is always allowed. Not run.
Do not start with a default-deny on the whole namespace. It would also need TCP 5501 open from the nodes [D, `setup:604`].
**Supervisor egress cannot be narrowed.** OpenShell adds a policy that allows it all, and policies only add up [S, `drv/isolation.rs:185-200`; D, #6420, open].

**Certificates: built in, not cert-manager, for 6a.** The built-in pair does not expire in practice. cert-manager's lasts 8760h and renews 720h before the end [S, values:906-908]. Our copy of the Secret would go stale, and our server reads its files once. Move to cert-manager when the server re-reads them and something syncs the copy.

**Air-gapped mirror:** `quay.io/ai-openshell/{gateway,supervisor,sandbox}:0.1.14`, `registry.k8s.io/agent-sandbox/agent-sandbox-controller:v1.0.3` (`sha256:8c8f5814c16bd68631af0496a5fa4eb9bedce4d032de88b956130a041d9f438e`), the chart, the manifest and our two images. Set `global.image.registry`, and edit the controller's image in the manifest [D, `setup:74`]. OpenShell's default workload image is not needed, because we always send ours [I].

## 3. Upgrade and rollback
- **Order:** back up nothing, since the gateway holds only our profile and provider. (1) Agent Sandbox, only when the pair is one we tested, then restart the gateway [D, `setup:87`]. (2) OpenShell's chart. (3) Our server with the new SDK. An older SDK under a newer gateway is run (Trial, 0.1.11 with 0.1.14). A newer SDK under an older gateway is not known.
- **Running sandboxes** survive and **keep their old supervisor and runtime images** [D, `setup:274`]. The gateway restart ends every running turn (Trial). So a security bump is not finished when Helm is. The advisory on the key leak says so: "Upgrading the gateway alone leaves an older runtime exposed" [D, GHSA-ph5m-9489-x9qm]. Step 3 restarts our server, which deletes its sandboxes on a clean stop. It also locks every personal space.
- **A failed upgrade:** if the certificate hook fails, nothing else changed [I]. If the new gateway pod never becomes Ready, the assistant is off and the rest of our server works [I]. Kubernetes then needs the broken pod deleted by hand after the values are put back [D, https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#forced-rollback].
- **Rollback:** the database only moves forward. The gateway uses sqlx's migrator without `ignore_missing`, so an older gateway refuses a database with a newer migration [S, `persistence/sqlite.rs:28`; https://docs.rs/sqlx-core/0.9.0]. The newest SQLite migration came with v0.1.12, so 0.1.14 back to 0.1.12 passes that check and back to 0.1.11 does not [S]. Not run.
- **The way out of any broken state:** delete the `Sandbox` resources, uninstall, delete the gateway's PVC, install again. Nothing of a member's is in there, provided the server registers the provider itself (decision 6).

## 4. Decision 8: how often
**The record.** All of the last ten releases carry upgrade notes, 3 to 12 bullets each [R, counted]. Four of fourteen patches hit our path in 88 days: header credentials (.8), the image registry (.10), and the drivers (.11, .13). So a month is about four releases and one real change. That is fair work for one sitting. Weekly is not worth it.

**Advisories come after the fix, not before.**

| Advisory | Fix proposed in public | Released | Advisory published |
|---|---|---|---|
| ph5m, key leak | 2026-10-23 | v0.1.8, 11-10 | 11-27, 17 days later |
| rh98, private address | 10-28 | v0.1.7, 11-03 | 11-27, 24 days later |
| 94c7, Landlock symlink | 11-04 (#5278, link inferred) | v0.1.8, 11-10 | 11-24, 14 days later |
| g344 and 3wpq, critical | 12-10 and 12-14 | v0.1.13, 12-16 | 12-16, the same day |

So "at once for an advisory" can be more than three weeks late, while the fix is public. The release notes did describe each fix, but did not call it security [D, v0.1.7, v0.1.8, v0.1.13]. **Someone must read the notes monthly even when nothing is bumped.**

**What would notice today: nothing.**
- There is no `dependabot.yml`. Dependabot alerts are on. All five advisories use the ecosystem "other", and none is in GitHub's reviewed database [R, 404 on each]. **Neither Dependabot alerts nor Renovate's vulnerability PRs, which read them, will ever show one.**
- `renovate.json` exists, and I saw no sign its app is on (no bot pull request, no dashboard issue). It turns npm off except pnpm, so it skips the SDK. Its image rule would match the chart as `oci://quay.io/...:0.1.14@sha256:...`, if that line is in `install-test.sh`. `ci.yml`'s OpenShell images have a digest and no tag, so it misses those.
- Dependabot version updates cover npm, GitHub Actions, Docker, and Helm charts named in a chart file [D]. They cover neither a chart in a shell script nor a manifest URL.

**The smallest thing that works:** one daily scheduled workflow, about 20 lines, no dependency. It reads the pin from `apps/server/package.json`, calls the public advisories API for both projects, and opens one issue for each advisory not fixed at or below the pin. It also opens one when the pin is over 30 days behind. I ran the core of it for OpenShell: pin 0.1.11 prints the two critical ones, and 0.1.14 prints none [R]. GitHub stops schedules in a public repository after 60 days without activity [D]. A free stopgap is to watch the repository for "Releases" and "Security alerts". Whether the second covers another project's advisories is not known.

**Operators need it too.** Our release notes must name the OpenShell version each server release was tested with, and say when it fixes an advisory.

## 5. Decision 9: when to leave
| Trigger in the record | Seen? | Right? |
|---|---|---|
| The kind job needs privileged pods | Yes, if the job enforces `restricted` on `openshell`. The Trial met it only by a dry run | Keep, and make it an assertion |
| No fix in 14 days for an escape or key leak on our path | **Hardly.** All five advisories appeared with the fix already out, so the clock never starts. The one key leak took 18 days from public patch to release | Reword |
| Two bumps in a row break the real-sandbox tests | Yes, but a renamed field counts the same as a broken boundary, and at a monthly pace it takes two months | Reword |

- **14 days** is two of their weekly releases, and their policy allows one sooner [D, `rfc/0014-release-stability/README.md`]. Four of five fixes took 1 to 7 days from the public patch. It is a fair limit only when counted from the day we learn of an unfixed flaw, by any route.
- **Leaving is not the first answer to an escape.** Unsetting `ASSISTANT_OPENSHELL_URL` turns the assistant off, and notes keep working. Do that the same day. Then 14 days decides whether to build the fallback.
- **Missing trigger:** upstream drops our path. It dropped the Docker, Podman and VM drivers in one weekly release.

**The fallback is still right for Kubernetes, with gVisor first.**
- OpenShell cannot simply be put under gVisor for more safety. It fails there, since gVisor reports no `CapAmb`, and v0.1.14 still demands it [D, #6051, open, seen on the Docker driver; S, `crates/openshell-sandbox/src/main.rs:130`]. Kata can be selected (`server.defaultRuntimeClassName`), but upstream closed its Kata tests as "won't do for now", with failures unexplained [D, #4454].
- gVisor needs no nested virtualization. Kata does on most cloud nodes, and it published several guest-to-host escapes in 2026 [D, its advisories]. Anthropic rates both kinds "Excellent (with correct setup)" [D, https://code.claude.com/docs/en/agent-sdk/secure-deployment]. `claude` under gVisor is not run by us.
- Agent Sandbox alone gives no isolation of its own and adds a controller. Still not worth it.

**What `SandboxRuntime` gives already** [S, `apps/server/src/assistant/sandbox.ts`]: one `start(userId)`, then `spawn`, `place`, `log` and `stop`. `log` may yield nothing. Only `main.ts` and the real-sandbox suite name OpenShell's runtime.
**What it does not give:**
- The meter demands its access key as well as the turn's token (`meter.ts:425`). OpenShell keeps that key out of the sandbox. In our own pods it would be inside, so the meter must accept the token alone.
- The assistant's switch and settings are named for OpenShell (`packages/core/src/config/assistant.ts:73-147`).
- Our chart has no Role. The fallback needs pod create, delete and exec, in a namespace apart from the pepper's.
- `kill` must end the process. Closing a Kubernetes exec stream does not promise that [I].
- A policy "to the meter only" blocks DNS. Opening DNS opens a way out. Set `dnsPolicy: None` and a host alias for the meter's Service [I].

## 6. Corrections, and risks nobody wrote down
- **`deployment-kubernetes.md` 1.3**, "mutual TLS is the only guard": see section 2. **`deployment.md`**, "Not checked", on LimitRange: narrowed above, still not run.
- **A gateway or node failure in a sandbox's first 30 seconds** makes OpenShell delete it five minutes later, even when it was Ready [D, #6362, open]. Our pool would see a lost sandbox.
- **An admission queue** (Kueue, for one) that holds a pod past 300 s gets the sandbox deleted [D, #6765, open].
- **The two projects are pinned apart.** OpenShell names no supported Agent Sandbox range [D, #6392, open]. An organization that already runs Agent Sandbox for something else may not be on v1.0.3, and there is one controller for each cluster. The guide must ask.
- **Not checked:** any of this on a cluster. Managed clusters, OpenShift and service meshes. The attestations on the Agent Sandbox image. Gateway behaviour on Kubernetes 1.36 to 1.38.

## Recommendations
- **Decision 5: keep it, and make it exact.** The operator installs Agent Sandbox v1.0.3 and OpenShell 0.1.14 beside our chart, in a namespace of its own, from our guide, pinned by digest and hash, with the values, LimitRange and NetworkPolicy above. The kind job installs from the same values file, so the guide cannot drift. State Kubernetes 1.35 as proven, and run the job on 1.37 too before claiming more. *Changes it:* OpenShell shipping an operator or a chart that installs the controller, or the LimitRange failing in the kind job.
- **Decision 8: monthly, always to the newest patch, and within two working days for an advisory on our path.** Add the scheduled check in 6a, because nothing else can see these advisories. A bump moves the SDK, chart, images and tested Agent Sandbox version in one pull request, and is done only when old sandboxes are gone. *Changes it:* a 0.2 line with backports would allow slower bumps. Advisories in the npm or GitHub-reviewed database would let Dependabot do the watching.
- **Decision 9: turn off first, leave second.** For an unfixed escape or key leak on our path, tell operators to unset the URL the same day. Start building the fallback when any of these holds: (a) the kind job cannot pass with `restricted` enforced, (b) such a flaw is still unfixed 14 days after we learn of it, (c) no monthly bump has merged for 60 days because of OpenShell, or (d) the Kubernetes driver leaves the core release. The fallback is our own pods under gVisor, or Kata where the nodes have it, with a NetworkPolicy to the meter alone. Build nothing now. *Changes it:* the assistant gaining a shell, which makes the second kernel boundary worth having before any trigger fires.
