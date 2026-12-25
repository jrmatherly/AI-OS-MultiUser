# Track: OpenShell on Kubernetes (v0.1.14)

Goal: an organization turns the assistant on in its Kubernetes deployment, proven by a CI job on kind.

Labels: **[S]** read in source, `path:line` at v0.1.14 unless another tag is named. **[D]** read in docs in the OpenShell repo at v0.1.14. **[R]** read in OpenShell's own CI log. **[I]** inferred. **[NF]** not found. Nothing here was run by me.
Short names: `drv` = `crates/openshell-driver-kubernetes/src`, `net` = `crates/openshell-supervisor-network/src`, `chart` = `deploy/helm/openshell`.

## 1. Answers

### 1.1 What the chart installs, and what it needs first

- **Chart:** `oci://quay.io/ai-openshell/charts/openshell`, version `0.1.14` (no `v`), digest `sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a` (read from Quay's tag API today). A second chart, `openshell-workspace`, holds only the sandbox namespace's ServiceAccount, Role, RoleBinding and NetworkPolicy [D setup.mdx:137-166].
- **Images,** all tagged with the chart's version, amd64 and arm64: `quay.io/ai-openshell/gateway`, `/supervisor`, `/sandbox` [S chart/values.yaml `global.image`, `gateway`, `supervisor`, `sandboxRuntime`; architectures read for supervisor only]. The workload image is ours, sent per sandbox.
- **It makes:** a gateway StatefulSet with one replica, a 1Gi PVC and SQLite [S chart/templates/statefulset.yaml]; a Service on 8080; two ServiceAccounts; a Role (sandboxes, pods, services, networkpolicies, create and delete on Secrets) in the sandbox namespace [S templates/role.yaml]; **one ClusterRole** (tokenreviews create; nodes, runtimeclasses, priorityclasses and namespaces read) [S templates/clusterrole.yaml]; a NetworkPolicy; pre-install hook Jobs that make the TLS, client and JWT Secrets; a retained key-encryption Secret [S values.yaml `pkiInitJob`, `credentialStorage`].
- **It installs no CRD and no controller.** "The chart does not install or upgrade the cluster-scoped Agent Sandbox CRDs or controller" [D setup.mdx:70]. A preflight fails the render when `agents.x-k8s.io` is not served [S templates/agent-sandbox-preflight.yaml].
- **Needed first:**
  - Kubernetes 1.33 or newer ("minimum tested") [D setup.mdx:41].
  - The Agent Sandbox controller. OpenShell's own install script pins v1.0.3 [S tasks/scripts/install-agent-sandbox.sh]. Its k3s tests use v0.5.0, v1.0.3 and v0.4.6 [S tests/tmachine/guest-inputs.nix:82-108]. The newest is v1.0.15 (2026-12-17), which OpenShell does not test. Pin v1.0.3: `sandbox.yaml`, sha256 `725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96` (GitHub's asset digest).
  - A network plugin that enforces **ingress and egress** NetworkPolicy. Without it "sandbox workloads may reach the network directly" [D setup.mdx:11-17]. OpenShell cannot detect a plugin that does not enforce.
  - On each sandbox node: Landlock ABI 3 (Linux 6.2 or newer, LSM on), nested seccomp user notification, same-uid task-memory reads, `SO_BINDTODEVICE`. The sandbox probes them and fails closed [D support-matrix.mdx:175-195].
  - A default StorageClass, for the gateway's PVC and one 2Gi PVC per sandbox. `workspace_volume: empty_dir` removes the per-sandbox PVC [D runtimes.mdx:324, 390].
- **No privileges.** Both sandbox pods run non-root, all capabilities dropped, `RuntimeDefault` seccomp, no privilege escalation [S drv/sandbox_runtime.rs `supervisor_pod`; drv/driver.rs:8654-8666, 8571-8582]. The gateway and hooks meet the Restricted standard [D setup.mdx, "Pod Security"]. The docs do not say so for sandbox pods. From their fields they should pass [I]. No RuntimeClass is needed; one can be named.
- **Two pods per sandbox.** A supervisor pod holds the credentials and opens every upstream connection. The workload pod has no egress at all [D setup.mdx:21-33; S drv/isolation.rs:130-205].
- **Dependency of our chart, or beside it? Beside.** A Helm dependency would render, since it ships no CRDs. It is the wrong choice:
  - A subchart shares our release namespace. The gateway's Role can create and delete Secrets and pods in the sandbox namespace, which defaults to the release namespace, where our pepper lives. OpenShell's docs ask that only the gateway and the Agent Sandbox controller administer that namespace [D runtimes.mdx, Kubernetes warning].
  - Installing our chart would need cluster-admin, for the ClusterRole.
  - The controller must exist before the render, so the operator has a separate step anyway.
  - The baked-in certificate names assume release `openshell` in namespace `openshell` [S values.yaml comment on `pkiInitJob`]; other names need `pkiInitJob.serverDnsNames`.

### 1.2 kind on a GitHub ubuntu runner: yes, OpenShell's own CI did it

- Up to v0.1.13 OpenShell ran its Kubernetes e2e on kind, on `ubuntu-24.04` runners [S v0.1.13 `.github/workflows/e2e-kubernetes-test.yml`, `.github/actions/setup-e2e-kind/action.yml`]. Plain `kind create cluster --wait 120s`, no config, no Calico or Cilium.
- **It passed.** Run 48898836864, job 150392328094, 2026-12-11: node image `kindest/node:v1.35.0`, kind's own network plugin, "99 tests run: 99 passed", then "26 tests run: 26 passed, 1 skipped". One of the 99 is `network::direct_connect_bypass_is_denied_promptly` [R]. That build is a branch between v0.1.12 and v0.1.13, not v0.1.14.
- **v0.1.14 no longer tests kind.** Every Kubernetes row is k3s 1.33.13 inside a KVM guest [S tests/suites/ci-matrix.yaml; tests/tmachine/guest-inputs.nix:42]. kind is likely to work, and nobody upstream will catch a break.
- **Our job today:** `helm/kind-action` v1.15.2 installs kind v0.33.0, whose default node is `kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5` (read in both releases). OpenShell has shown 1.33 (k3s) and 1.35 (kind). 1.37 is untested by them.
- **Kernel:** kind shares the runner's, `7.0.0-1020-azure` (runner-images Ubuntu 24.04 readme). That is past 6.2. Our `assistant-sandbox` job already passes these probes on that runner family with the Docker driver, but only with `app_armor_profile = "Unconfined"` (`.github/workflows/ci.yml`). kind starts its node with AppArmor and seccomp unconfined (kind v0.33.0 `provision.go:221-228`), and containerd skips AppArmor inside a container (`apparmor_linux.go` `hostSupports`), so that setting should not be needed [I, and the kind pass above fits].
- **Network plugin:** kindnet has enforced NetworkPolicy since kind v0.24.0 (its release notes).
- **Values OpenShell's kind tests used:** `ci/values-skaffold.yaml` (`server.disableTls: true`, `allow_unauthenticated_users: true`), `--set fullnameOverride=openshell`, image overrides, `--wait --timeout 5m`, Agent Sandbox v1.0.3 [S v0.1.13 e2e/with-kube-gateway.sh:736-752]. Our job must not copy the first two: it should prove mutual TLS.
- **v0.1.14 k3s values:** the same shape plus `networkPolicy.enabled: true`, `server.hostGatewayIP: <node IP>`, `telemetryEnabled: false` [S tests/tmachine/ansible/playbooks/openshell-k3s.yaml]. The `k3s-tls` row turns TLS on and `allowUnauthenticatedUsers` off [S tests/tmachine/installers.nix:197-200].

### 1.3 How a sandbox pod reaches the meter

- **Address:** `https://aios.aios.svc.cluster.local:8788` for release `aios` in namespace `aios` (`aios.name` in our `_helpers.tpl`; Service port `meter`). Use the **full** name. "The sandbox applies no DNS search domains, so request each hostname exactly as your rules name it" [D network-rules.mdx], and the supervisor's trusted resolver sends the name as given [S net/policy_dns/resolver.rs:1-20].
- **`host.openshell.internal` does not exist here by default.** It works only when `server.hostGatewayIP` is set, and then means that one node address [S chart/templates/_toml.tpl:277-280; drv/driver.rs:4323; D chart README:988]. Do not use it for a meter in a pod.
- **Profile endpoint:** `host: aios.aios.svc.cluster.local`, `port: 8788`, `protocol: rest`, `access: read-write`, `enforcement: enforce`, same `binaries`. No `tls: skip`: it would stop the key from being injected [D best-practices.mdx:316]. `allowed_ips` is optional.
- **Private addresses:** blocked for wildcard, hostless and policy-advisor endpoints. **An exact hostname may resolve to a private address** [D schema.mdx:141-144; S net/proxy/destination.rs:156, test `address_filter_exact_host_allows_private_but_not_always_blocked`]. So a ClusterIP is allowed. Loopback, link-local and the metadata address never are. Ports 2379, 2380, 6443, 10250 and 10255 are blocked [D schema.mdx:146-155]; 8788 is not one. That a *provider profile's* endpoint counts as "exact" is what the docs' one exception (policy advisor) implies [I].
- **Network policy, ours:** the connection comes from the **supervisor** pod, never the workload. The peer, from the labels in drv/isolation.rs:107-110:

  ```yaml
  assistant:
    meter:
      from:
        - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: openshell } }
          podSelector: { matchLabels: { openshell.ai/boundary-role: supervisor } }
  ```
  Our server's egress to the gateway on 8080 is open already (our policy is ingress only).
- **Network policy, theirs:** the driver makes its own. Workloads get no egress but their own supervisor on 5500; supervisors get all egress [S drv/isolation.rs:130-205]. **Nothing limits who reaches the gateway's port 8080**; mutual TLS is the only guard [S templates/networkpolicy.yaml selects sandbox pods only]. If an operator adds default-deny ingress there, 5501 must stay open for kubelet [D setup.mdx, "Probes"].
- **Private CA (the skeleton's open question is answered).** Put the CA in a ConfigMap with key `ca.crt` in the gateway's namespace and set `supervisor.network.additionalCaConfigMapName`. It adds to the public roots; chain and hostname checks stay on [D configuration.mdx:182-290; S values.yaml:209-211]. The value is also in v0.1.11's chart. OpenShell tests it [S tests/suites/features/additional-ca]. Limits:
  - Read **only at gateway start**. A rotation needs the ConfigMap updated, the gateway restarted, then every sandbox stopped and started. Ours are deleted when idle and at each server stop, so they clear quickly.
  - It is gateway-wide: it vouches for any permitted host whose certificate chains to it.
- **Claude Code needs nothing.** The supervisor ends TLS and presents its own per-sandbox CA. OpenShell puts that CA in `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and four more [S crates/openshell-sandbox/src/child_env.rs:22-29; D best-practices.mdx:130]. The meter's CA never reaches the workload pod [S tests/suites/drivers/kubernetes/additional-ca]. That `claude` trusts OpenShell's CA is shown by the inspected `HTTP:GET ... https://api.anthropic.com/...` line recorded in our `network.test.ts`.

### 1.4 The log lines

- **Same emitter on every driver.** Lines come from `format_shorthand` [S crates/openshell-ocsf/src/format/shorthand.rs] and get `source: "sandbox"` and the OCSF target in the shared supervisor [S crates/openshell-supervisor-process/src/log_push.rs `push_event`]. No Kubernetes branch exists there.
- The first 420 lines of `shorthand.rs`, which hold the NET and HTTP forms, are identical in v0.1.11 and v0.1.14 (I diffed them). Our four forms fit.
- **One form our parser misses, on any driver.** Plain-HTTP requests through the *explicit* proxy carry the process: `HTTP:POST [MED] DENIED claude.exe(413) -> POST http://...` [S shorthand.rs, `HttpActivity` with an actor; net/proxy.rs:2485-2530, 6773-6784]. Our `HTTP` pattern wants `ALLOWED POST http`, so it counts as `unparsed`. Our turns use the transparent path, so none was seen. A two-word regex change covers it.
- With `supervisor_topology: gateway` or `node` the supervisor exports no OCSF events over OTLP [S drv README:509]. Lines still use the push path [I]. Keep the default topology.

### 1.5 Resources, start time, capacity

- **Nothing is set by default.** The supervisor pod has no `resources` field and no value for one [S drv/sandbox_runtime.rs `supervisor_pod`]. The workload gets none unless the caller asks [S drv/driver.rs:9632-9676]. Both are BestEffort, so evicted first.
- **How to set the workload's:** per sandbox at create, by the caller. A limit alone becomes the request too [S driver.rs:9654-9665]. The TypeScript SDK has no plain field; its type comment points to `rawSpec` for "resource limits" (`client.d.ts:62-69`). `rawSpec.template` replaces the SDK's template whole, so the image must be repeated in it.
- **Supervisor pods:** only a namespace `LimitRange` can give them a request [I, no value exists].
- **Placement:** `gatewayConfig."openshell.drivers.kubernetes".sandbox_node_selector` for workloads only [D configuration.mdx:1934-1950]. RuntimeClass: `server.defaultRuntimeClassName`.
- **Start time: no documented figure** [NF]. In the CI log above, whole tests that create, use and delete a sandbox took 9 to 25 seconds, four at a time, on one runner with a small image already loaded [R]. Our 1.47 GB image is pulled once per node. Our `waitReady` gives 120 seconds and the driver's own grace is 300 [S drv/config.rs:846], so **a first pull on a slow node can fail the member's first question**.
- **Sessions per node: no documented figure for dedicated supervisors** [NF]. The hard ceiling is two pods per session against kubelet's default 110, so about 50 [I]. Memory will bind first: `claude`'s own use in a pod is not measured. Shared supervisors are documented at 128 sandboxes for 250m CPU and 768Mi [D high-availability.mdx] and are "experimental".
- **Warm pools exist** (templates with `--ready-within` and `--max-burst`), marked experimental. Skip them.

### 1.6 Upgrades and failure

- **Gateway restart: sandboxes live, streams die.** On Kubernetes the running sandbox "keeps its PID 1" across a gateway restart, tested upstream [S tests/suites/continuity/src/sandbox_intent.rs:7-12]. On other drivers it restarts. An interrupted exec "must reconnect" [D high-availability.mdx:224]. Our turn is one exec, so **every running turn fails**, and the next turn in the same sandbox works [I].
- **Log watch ends.** The gateway keeps its 2,000 lines per sandbox in memory only [D logs.mdx:15]. The supervisor buffers up to 200 lines while it reconnects and drops the rest [S log_push.rs `drain_during_backoff`]. Our record's `lost: true` is right. Today `log()` does not re-open a watch, so later turns in that sandbox stay marked lost.
- **Supervisor pod loss** (eviction, node drain): the workload freezes, then ends. The pod has `restartPolicy: Never` [S sandbox_runtime.rs; D architecture.mdx:203-212].
- **State:** SQLite on the PVC, with provider credentials encrypted by the chart's retained key Secret. Lose either and the profile and provider must be made again. PostgreSQL is needed only for more than one replica.
- **Upgrades:** `helm upgrade` with the new version. Running sandboxes keep their old images until they stop [D setup.mdx:272-276]. `server.dataStorageSize` and `dataStorageClass` cannot change later. Restart the gateway after an Agent Sandbox upgrade [D setup.mdx:85-87].
- **Leftovers after our server crashes.** `stopAll()` deletes sandboxes on a clean stop, and `start()` deletes one person's old sandbox by name. After a crash, **a person who does not come back leaves two pods and a PVC running for ever**: OpenShell has no idle expiry that I found [NF]. At start our server should list its own sandboxes and delete them. Set `labels` at create (the SDK has the field) and list by label, because the name is only a hash.

### 1.7 The kind job

A new job `assistant` in `kubernetes.yml`, after `render`, reusing `install-test.sh`'s database, Secrets and Traefik set-up.

1. Build `aios:ci` and `aios-assistant:ci`. Start kind with `node_image` pinned to `kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0` (kind v0.33.0's list). `kind load` both.
2. Fetch Agent Sandbox v1.0.3 `sandbox.yaml`, check its sha256, apply, wait for the CRD and `deployment/agent-sandbox-controller`.
3. With openssl, make a CA and two leaf certificates: the meter (`aios.aios.svc.cluster.local`) and the fake model (`model.model.svc.cluster.local`).
4. Create namespace `openshell`, ConfigMap `meter-ca` (`ca.crt`), then install:

   ```yaml
   # helm install openshell oci://quay.io/ai-openshell/charts/openshell --version 0.1.14 -n openshell --wait --timeout 5m
   server:
     telemetryEnabled: false
     sandboxUid: 1001            # the image's `sandbox` user, see section 2
   supervisor: { network: { additionalCaConfigMapName: meter-ca } }
   gatewayConfig:
     openshell.drivers.kubernetes:
       workspace_volume: empty_dir
       workspace_default_storage_size: 1Gi
   ```
   TLS, mutual TLS and `allowUnauthenticatedUsers: false` are the chart's defaults.
5. Copy Secret `openshell-client-tls` (`ca.crt`, `tls.crt`, `tls.key`) into namespace `aios`.
6. Run the fake model in its own namespace. `apps/server/src/testing/model.ts` imports only `node:http`, so Node 24 can run it from a ConfigMap, but it listens on `127.0.0.1` over plain HTTP. It needs a small TLS front in the same pod, because `ASSISTANT_MODEL_BASE_URL` must be `https` (`isOrigin`).
7. Install our chart with the meter on, the peer of 1.3, `ASSISTANT_OPENSHELL_URL: https://openshell.openshell.svc.cluster.local:8080`, `ASSISTANT_METER_URL: https://aios.aios.svc.cluster.local:8788`, `ASSISTANT_IMAGE: aios-assistant:ci`, `ASSISTANT_MODEL_BASE_URL: https://model.model.svc.cluster.local`.
8. Import the profile and create the provider, by a script in the app pod (the SDK is in the server image) using the mounted client certificate.
9. Sign in as the bootstrap administrator, ask one question, and expect the fake model's text.
10. Assert: the audit row has the meter's host with `unparsed: 0` and `lost: false`; a pod labelled as a *workload* cannot reach 8788; pod `probe` in `client` cannot either; after `kubectl rollout restart statefulset/openshell` a second question is answered.
11. On failure print pods, events and logs for `aios`, `openshell` and `agent-sandbox-system`. Never Secrets.

## 2. What in our repo must change

- **`deploy/chart` cannot connect to the gateway today.** The gateway needs a client certificate. The server reads `ASSISTANT_OPENSHELL_CA`, `_CERT` and `_KEY`, and the chart neither mounts them nor lets `env` set them (`values.schema.json` lists 12 plain `ASSISTANT_*` names, not these). Add `assistant.openshell.tlsSecretName`, mounted in the app container only: `values.yaml`, `values.schema.json`, `templates/deployment.yaml`, `check.mjs`.
- **A CA for the model's address.** An organization's own gateway with a private certificate, and the CI fake model, need `NODE_EXTRA_CA_CERTS` in the app container. The chart has no way to set it. The same files.
- **`apps/server/src/assistant/openshell.ts`:** requests and limits at create, a label, a sweep of labelled leftovers at start, and a longer ready wait or a node pre-pull. `packages/core/src/config/assistant.ts` for any new variable.
- **`apps/server/src/assistant/network.ts` and its test:** the `HTTP` form with a process.
- **`deploy/assistant/Dockerfile`:** the driver runs the workload as uid **10001** unless told otherwise [S drv/config.rs:803, 1286-1301]. The docs' "1000" [D runtimes.mdx:447] is wrong. Our `sandbox` user is the next uid after node's 1000, so 1001 [I]. Uid 10001 has no passwd entry, which can break Node's `os.userInfo()` [I]. Fix the uid in the Dockerfile (`useradd -u 1001`) and set `server.sandboxUid: 1001`.
- **`deploy/assistant/profile.yaml`:** host and port per deployment. The file is a template on Kubernetes, not a file to import as is.
- **`.github/workflows/kubernetes.yml`, `deploy/chart/ci/install-test.sh`:** the job in 1.7, and `deploy/assistant/**` is already in the path filter through `deploy/**`.
- **`deploy/KUBERNETES.md`** (lines 243-260) and **`deploy/README.md`** (line 596): the "not known" sentences, the prerequisites and the peer.

## 3. Facts in the skeleton or spec that are now wrong or incomplete

- "Whether that name resolves on OpenShell's Kubernetes driver is not known": it does not, unless `server.hostGatewayIP` is set.
- "How OpenShell's supervisor is told to trust a private certificate authority is not known": `supervisor.network.additionalCaConfigMapName`.
- "If its lines differ, the record counts them as `unparsed`": the formatter is shared by all drivers. The real gap is the explicit-proxy form.
- "Each sandbox has 2 vCPUs and about 2 GiB" is the VM driver only. On Kubernetes there is no request and no limit.
- "OpenShell beside the server through its Helm chart" leaves out the Agent Sandbox controller, a separate cluster-admin install.
- `KUBERNETES.md` says of `assistant.meter.from` "Name the sandboxes". The peer is the supervisor pod. Naming the workload pods would block every turn.
- OpenShell's setup page says Kubernetes does not use the client certificate as user sign-in [D setup.mdx:245]. Its access-control page and the code say it does [D access-control.mdx:15; S server/src/multiplex.rs:1558-1573]. With no OIDC, any certificate from the chart's CA is a **platform admin** [S server/src/auth/workspace_authz.rs:269-271].

## 4. What only a run can settle

Each is a step of the job in 1.7, so one CI run settles all of them. The smallest run for each:

| Question | Smallest run |
|---|---|
| Does v0.1.14 start a sandbox on kind, with no AppArmor setting? | Steps 1, 2, 4, then `openshell sandbox create --no-keep -- true` |
| Does a supervisor reach the meter's ClusterIP over TLS with our CA, through a *profile* endpoint? | Add steps 3, 5, 7, 8 and one `curl` exec with a test profile that also names curl |
| Does `claude` work as uid 1001 with `/sandbox` at mode 0700? | One turn (step 9) |
| Do sandbox pods pass `pod-security.kubernetes.io/enforce=restricted`? | Label namespace `openshell` before step 4 and create one sandbox |
| Do our log forms match? | Step 10's `unparsed: 0` |
| Memory and start time per session | `kubectl top` or the node's cgroup files during one turn and at idle, then four at once |
| What our pool does when the gateway restarts mid-turn | `rollout restart` during a `hang` turn of the fake model |

## 5. Decisions for the owner

1. **How OpenShell is installed.** (a) The operator installs Agent Sandbox and OpenShell beside our chart, from our guide with exact versions. (b) A dependency of our chart. *Recommend (a)*, for the reasons in 1.1: the pepper's namespace stays out of the gateway's reach and our chart needs no cluster-admin.
2. **How the server signs in to the gateway.** (a) The chart's client certificate, copied into our namespace. (b) A client certificate of our own from cert-manager. (c) OpenID Connect, with the server as a client of the organization's provider. *Recommend (a)*: the code exists already and needs only a mount. State plainly that it is an admin credential for that gateway, so give the gateway to this product alone.
3. **Who creates the profile and provider.** (a) The operator, with OpenShell's CLI. (b) The server at start: it holds the meter key, knows its own address and has an admin certificate. *Recommend (b)*: it removes the most error-prone manual step, and the sandbox tests already hold the SDK calls. The cost is new start-up code that writes to the gateway.
4. **Default requests and limits per sandbox.** *Recommend* deciding after the memory measurement in section 4, and shipping a request from the start so sandboxes are not BestEffort.
5. **Workspace volume.** PVC (the default) or `empty_dir`. *Recommend `empty_dir`*: conversations live only while the sandbox does, by an owner decision, so a disk that outlives the pod holds nothing we want. It also drops the StorageClass need for sandboxes.

## 6. Not checked

- Whether v0.1.14's gateway works with our pinned SDK 0.1.11, and why the driver binaries left the release (another track). v0.1.13's notes say Docker, Podman and VM driver binaries moved to `ai-openshell/desktop`. **The Kubernetes driver runs inside the gateway image**, so that change does not affect this route.
- The last 13 or so tests' names in the kind log; I read the totals and about 43 names.
- The rest of `shorthand.rs` past line 420, and `net/l7/relay.rs` beyond the emitters I list.
- Managed clusters (GKE, EKS, AKS), OpenShift and service meshes. OpenShell has its own pages for the last two.
- Whether `LimitRange` defaults disturb the driver's check of the admitted pod. Worth one try before recommending it.
- Air-gapped installs. OpenShell documents the mirror list [D setup.mdx:73-75].
- Agent Sandbox's own RBAC and its upgrade path from v1.0.3.
