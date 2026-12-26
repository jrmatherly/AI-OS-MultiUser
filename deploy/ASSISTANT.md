# Turning the assistant on in a Kubernetes install

This page is for an operator whose AIOS server already runs on a cluster, installed as [`KUBERNETES.md`](KUBERNETES.md) says. It adds the assistant: OpenShell beside the chart, the sandbox image, the Secrets, and one switch. What the assistant does, its settings and its limits are in [`README.md`, "The assistant (not finished)"](README.md#the-assistant-not-finished). The chart's values are in [`KUBERNETES.md`, "The assistant"](KUBERNETES.md#the-assistant).

**The assistant is off until you turn it on.** Nothing here changes an install that leaves `assistant.enabled` at `false` (checked by `deploy/chart/check.mjs`: `with the assistant off nothing about it is rendered`).

**No real model has answered through this install.** Every run used a fake model, because there is no credential to run a real one with. Run one question yourself before you tell anyone it works (section 6).

**Do not open the assistant to an organization yet.** Two questions to Anthropic are open, and only the owner of this project can ask them: whether an organization's key that serves its own members counts as paying for end users' usage, and whether a sandbox that reaches only the server's meter restricts Claude Code's sign-in methods (`docs/superpowers/research/phase-5/deployment.md`, "Questions for Anthropic", 2 and 3). Until they are answered, use it for a trial of your own.

Each statement says how it is known:

- **run in the kind job**: a check of `deploy/chart/ci/assistant-test.sh`, named by its `ok:` line. Job `assistant` of workflow `kubernetes` (`.github/workflows/kubernetes.yml`) runs it on kind, on Kubernetes 1.35.8 and 1.37.0, with Helm 4.3.2, OpenShell 0.1.14, Agent Sandbox v1.0.3, our chart with nothing patched and a fake model. Run 51897361110 passed every check on both versions (recorded in `docs/superpowers/research/phase-5/deployment.md`, "What plan 6a measured").
- **the job's command**: the line is the one `openshell.sh` or `assistant-test.sh` runs, with `kubectl` and `helm` written out and this page's file names (checked by `deploy/chart/check.mjs`: `the guide's commands are the kind job's`). Section 11 lists the commands that check does not cover.
- **checked by `check.mjs`**: a named check that renders the chart with no cluster.
- **checked here**: run on a Mac on 2026-12-26 with no cluster (OpenSSL 4.1.1, Helm 4.3.2, `kubectl --dry-run=client`).
- **read in** a file: read, not run.
- **reported**: read by a research agent in OpenShell's source or documents, and recorded in `docs/superpowers/research/phase-5/deployment-reports/`. Not run.
- **from a vendor's page**: with the page and the day it was read.
- **not run**: nobody has checked it.

## Values you replace

Every command below can be pasted as it is, in bash or zsh, once these are set.

| Written here | Put in its place                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `$checkout`  | A shell variable you set once: `checkout=<the root of your checkout of this repository>`.                                               |
| `<image>`    | The sandbox image's name in your registry, with a tag other than `latest` or a digest, such as `registry.example.com/aios-assistant:1`. |
| `<model>`    | The model's name, as your model source lists it (section 9).                                                                            |

The commands assume the names of `KUBERNETES.md`: a release `aios` in a namespace `aios`, and a cluster whose domain is `cluster.local`. OpenShell goes in a namespace `openshell`. With other names, change them in the commands, in the meter certificate's host and in `deploy/assistant/openshell/policies.yaml`, which names both namespaces and the server's label (read in that file). Other names were not run.

## 1. What you need

| What                                  | Known to work                                                                                                              | Anything else                                                                                                                                                                                                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A working install                     | The chart of this repository, installed as `KUBERNETES.md` says                                                            | The compose stack cannot run the assistant: `compose.yaml` passes no `ASSISTANT_*` variable (read there).                                                                                                                                                                                    |
| Kubernetes                            | 1.35.8 and 1.37.0, on kind (run in the kind job)                                                                           | OpenShell asks for 1.33 or newer and tests only k3s 1.33 (reported). Any other version, any managed cluster, OpenShift and a service mesh: not run.                                                                                                                                          |
| Helm                                  | 4.3.2 (run in the kind job)                                                                                                | 4.3.3 refuses OpenShell's chart when it is given the chart's address, with "downloaded content digest mismatched". `helm pull` works in both, so section 4 pulls first (checked on a Mac with `helm template` and `helm pull`, recorded in `deployment.md`). An install with 4.3.3: not run. |
| A network that enforces NetworkPolicy | kind's (run in the kind job: `a pod elsewhere does not reach the gateway`, which reached it before the policy was applied) | Without one, any pod reaches the gateway's port and the meter's.                                                                                                                                                                                                                             |
| Nodes                                 | `linux/amd64`, with what OpenShell needs: Linux 6.2 or newer with Landlock (reported)                                      | `linux/arm64`: the sandbox image is built and started there in CI (job `assistant-image`), and not run under OpenShell.                                                                                                                                                                      |
| Storage                               | A default StorageClass, for the gateway's 1Gi disk (reported; kind has one)                                                |                                                                                                                                                                                                                                                                                              |
| Rights                                | Cluster administrator, once, for Agent Sandbox's cluster-wide definitions and the two namespaces (reported)                |                                                                                                                                                                                                                                                                                              |
| A registry                            | One your nodes can pull from, for the sandbox image                                                                        | We publish no sandbox image (the owner's decision of 2026-12-25, `decisions/log.md`).                                                                                                                                                                                                        |
| A model credential                    | An Anthropic Console API key, or a cloud's key (section 9)                                                                 | A proxy backed by subscription logins may not serve a deployment's users (`README.md`, "The model credential").                                                                                                                                                                              |

**Room on the nodes.** Each person with a sandbox takes two pods in `openshell`. The pod that runs `claude` asks for 100m of processor and 192Mi of memory, and its supervisor for 50m and 64Mi, with no limit on either (run in the kind job, log read; the second is the LimitRange of `policies.yaml`). Over a conversation of 30 turns the first held at most 173 MiB and the second 24, with a fake model that ran no tool (`deployment.md`, "What plan 6a measured"). At most `ASSISTANT_MAX_SANDBOXES` people have one at a time, 4 by default. The gateway asks for 500m and 512Mi (read in `deploy/assistant/openshell/values.yaml`).

**If your cluster already runs Agent Sandbox, stop here and check its version.** A cluster has one Agent Sandbox controller. We ran v1.0.3 and no other, and OpenShell names no range of versions it supports (reported: its issue 6392, open on 2026-12-25). Applying v1.0.3 over a newer one, or running OpenShell 0.1.14 on a newer one, was not run. To see what you have:

```sh
kubectl get crd sandboxes.agents.x-k8s.io
kubectl -n agent-sandbox-system get deployment agent-sandbox-controller -o jsonpath='{.spec.template.spec.containers[*].image}'
```

Both not run. OpenShell's own setup page installs the newest Agent Sandbox, which OpenShell does not test (reported). Use the address in section 4.

**Nothing else may use this gateway.** The client certificate the server holds administers the whole gateway: with OpenID Connect off, any certificate from the gateway's authority is a platform administrator (read in OpenShell's source at `v0.1.14`, `auth/workspace_authz.rs`, as `deployment-reports/decisions-provider.md` records). So run one gateway for this server, give the certificate to nothing else, and put nothing else in the namespace `openshell`: the gateway may create and delete Secrets there (reported). Run one server for each `publicUrl` on a gateway. A second with the same one deletes the first's sandboxes (read in `apps/server/src/assistant/openshell.ts`).

## 2. Build and push the sandbox image

```sh
docker build -t <image> "$checkout/deploy/assistant"
docker push <image>
```

- The build is the one CI runs, with CI's own name (read in `.github/workflows/kubernetes.yml`; run in the kind job, which loads the image into kind). The push, and a sandbox's pull from a registry: not run.
- `docker build` builds for the machine it runs on. Pass `--platform linux/amd64` on an Apple-silicon Mac when your nodes are `amd64` (see [`KUBERNETES.md`, section 4](KUBERNETES.md#4-install)). Not run.
- The image holds Node and Claude Code at the version the server's Agent SDK expects, and a user `sandbox` with uid 1001 (checked in CI: job `assistant-image`, on `arm64`, and `the sandbox image installs the Agent SDK's own Claude Code` in `packages/core/src/repo-rules.test.ts`). Build it again from the new checkout at every server upgrade.
- Prefer a digest in `assistant.image`. The build is not reproducible, and a tag can be pushed again.
- A registry that needs a sign-in: OpenShell's chart has `server.sandboxImagePullSecrets` for it (reported, not run).
- The first question on each node waits for the image to be pulled, for up to 10 minutes (`README.md`, "On your gateway"). The image was 1.47 GB in the prototype (`docs/superpowers/research/phase-5/prototypes.md`). Pull it on each node first and nobody waits.

## 3. Make the certificates and the Secrets

Work in one new folder, on a machine you trust:

```sh
mkdir assistant-secrets && cd assistant-secrets
umask 077
```

Every file made below is then readable by you alone (checked here).

### The meter's certificate

OpenShell's supervisors call the server's meter over TLS, at `https://aios.aios.svc.cluster.local:8788`: the Service's full name, which the chart works out itself (checked by `check.mjs`: `the meter's address is the Service's full name, or the one given`). The meter needs a certificate for that host, from an authority the supervisors trust. No public authority signs a cluster's own name, so make a private one:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=aios-meter-ca -keyout ca.key -out ca.crt
openssl req -newkey rsa:2048 -nodes -subj /CN=meter -keyout meter.key -out meter.csr
openssl x509 -req -in meter.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 365 -out meter.crt \
  -extfile <(printf 'basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' aios.aios.svc.cluster.local)
```

- Checked here: `openssl verify -CAfile ca.crt meter.crt` prints `OK`, and the certificate names the host. The kind job makes its pair with the same three commands, 2 days and its own names (read in `assistant-test.sh`). The lifetimes above are examples and were not run on a cluster.
- `<(...)` needs bash or zsh.
- Keep `ca.key` offline, or delete it and make a new authority at each renewal. Whoever holds it can stand in for the meter.
- Write the renewal date down. Nothing warns you. An expired certificate fails every question (inferred). Section 8 renews it.
- An authority you already have works the same way: put its certificate in `ca.crt` and the meter's pair in `meter.crt` and `meter.key`. cert-manager: not run.

### OpenShell's namespace, its key and the authority

<!-- kind-job -->
```sh
kubectl create namespace openshell
kubectl label namespace openshell pod-security.kubernetes.io/enforce=restricted
printf '%s' "$(openssl rand -base64 32)" > key-encryption-key
kubectl -n openshell create secret generic openshell-kek --from-file=key-encryption-key
kubectl -n openshell create configmap meter-ca --from-file=ca.crt
```

- All five are the job's commands. Every pod in `openshell` then runs under the enforced `restricted` standard (run in the kind job: `openshell enforces the restricted standard`).
- `openshell-kek` is the key the gateway encrypts its stored credentials with. Made here, it survives a tool that renders the chart again. **A namespace kept in GitOps needs this Secret from you:** a tool that renders with `helm template`, such as Argo CD, would otherwise make a new key at each render, and the stored credentials become unreadable. Such a tool also needs `agentSandbox.preflight.enabled: false` (both reported; Argo CD and Flux: not run).
- `meter-ca` is how the supervisors come to trust the meter's certificate. The gateway reads it once, at start (from OpenShell's documentation, not run).

### The two keys and the meter's Secret

Write the model's key into a file named `assistant_model_key` with an editor, so it is in no shell history. A line break at its end is ignored (read in `packages/core/src/config/env.ts`). Then:

<!-- kind-job -->
```sh
printf '%s' "$(openssl rand -hex 24)" > assistant_meter_key
kubectl -n aios create secret generic aios-assistant --from-file=assistant_model_key --from-file=assistant_meter_key
kubectl -n aios create secret tls aios-meter-tls --cert=meter.crt --key=meter.key
```

- All three are the job's commands, where the model's key is a random one for the fake model.
- `assistant_meter_key` is the meter's access key, 48 characters here and at least 32 (read in `packages/core/src/config/assistant.ts`). OpenShell holds it, and it buys nothing outside the meter. You never copy it to OpenShell: the server registers it there itself (run in the kind job, where nothing was registered by hand).
- The model's key never enters a sandbox (run in the kind job's first half: `the turn's token and the meter's key pass OpenShell, and the model's key never enters the sandbox` in `apps/server/src/assistant/openshell.sandbox.ts`).
- **Check the keys before any install or upgrade.** The chart cannot see inside a Secret. A missing key stops the pod at start (inferred from Kubernetes' "Secrets" page, as in `KUBERNETES.md`, section 3), and with one pod that is the whole site. This lists each key and its size, and no value (not run):

  ```sh
  kubectl -n aios describe secret aios-assistant aios-meter-tls
  ```

The gateway's client certificate is the last Secret. OpenShell makes it, so it comes at the end of section 4.

## 4. Install Agent Sandbox and OpenShell

Two files in this repository hold every setting: `deploy/assistant/openshell/values.yaml` and `policies.yaml` beside it. The kind job installs from the same two.

**Agent Sandbox v1.0.3, by its hash:**

<!-- kind-job -->
```sh
curl -fsSL --retry 3 -o sandbox.yaml https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml
echo "725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96  sandbox.yaml" | sha256sum -c -
kubectl apply --server-side -f sandbox.yaml
kubectl -n agent-sandbox-system rollout status deployment/agent-sandbox-controller --timeout=180s
kubectl wait --for=condition=Established crd/sandboxes.agents.x-k8s.io --timeout=60s
```

- All five are the job's commands. Go on only when the second prints `sandbox.yaml: OK`. Without `sha256sum`, `shasum -a 256 -c -` reads the same line (not run).
- The manifest names the controller's image by tag, as upstream ships it, so the hash does not pin that image (read in the manifest). Do not put the `restricted` label on `agent-sandbox-system`: its pod sets no security context (reported, inferred from the manifest).

**OpenShell 0.1.14, by its digest:**

<!-- kind-job -->
```sh
helm pull oci://quay.io/ai-openshell/charts/openshell:0.1.14@sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a --destination .
helm -n openshell install openshell openshell*.tgz -f "$checkout/deploy/assistant/openshell/values.yaml" --wait --timeout 5m
kubectl apply -f "$checkout/deploy/assistant/openshell/policies.yaml"
```

- All three are the job's commands. Pull first: section 1 says why.
- **OpenShell's chart does not warn of a misspelled value.** It has no schema. With `server.sandboxUidd` and `servr.telemetryEnabled` added, `helm template` exited 0, printed no warning and rendered the same as without them (checked here, on the chart 0.1.14). So change `values.yaml` with care, and compare a render before and after. Our own chart does refuse one: `assistant.enabld` fails the render with `additional properties 'enabld' not allowed` (checked here).
- What `values.yaml` sets, and what goes wrong without each (read in the file; the reasons are reported in `deployment-reports/decisions-openshell.md`, section 2, unless a line says otherwise):
  - The three images by digest. Without them the chart names tags (run in the kind job: step "OpenShell's images ran by the digests in values.yaml").
  - `server.sandboxUid: 1001`, the image's user. Without it a sandbox runs as uid 10001, which the image does not know.
  - `supervisor.network.additionalCaConfigMapName: meter-ca`. Without it every question would end in a TLS failure (inferred: no run tried an untrusted certificate).
  - `server.credentialStorage.existingSecret: openshell-kek`.
  - `runtime_bootstrap_grace_seconds: 900`. OpenShell deletes a sandbox that is not ready by then, and the server waits 600 seconds for a first pull (checked by `check.mjs`: `OpenShell gives a sandbox longer to start than the server waits`; a pull longer than 300 seconds was not run).
  - `workspace_volume: empty_dir`. A conversation ends with its sandbox, so nothing needs a disk of its own.
  - `metrics.enabled: false`, which would answer in plain HTTP to any pod, and `server.telemetryEnabled: false`, which would send usage counts out of the cluster.
- What `policies.yaml` adds:
  - A LimitRange, so a supervisor pod asks for 50m and 64Mi and is not the first evicted. Every pod in the namespace is then `Burstable` (run in the kind job: `every pod in openshell is Burstable`). A cluster that demands a limit on every container refuses the supervisor pod (reported: OpenShell's issue 3930).
  - A NetworkPolicy on the gateway's pod. The gateway refuses a client without a certificate only after it has read the call, so only the server and the supervisors may reach its port, 8080 (run in the kind job: `a pod labelled as a supervisor reaches the gateway` and `a pod elsewhere does not reach the gateway`).

**The gateway's client certificate.** OpenShell's install made it, in the Secret `openshell-client-tls`. Copy it to the server's namespace:

<!-- kind-job -->
```sh
for f in ca.crt tls.crt tls.key; do
  kubectl -n openshell get secret openshell-client-tls -o "go-template={{index .data \"$f\" | base64decode}}" > "$f"
done
kubectl -n aios create secret generic aios-openshell-client --from-file=ca.crt --from-file=tls.crt --from-file=tls.key
```

- These are the job's commands. The first writes over the `ca.crt` of section 3, which `meter-ca` already holds. Run it after section 3, not before.
- This certificate administers the gateway (section 1). Guard the three files as you guard the model's key.

When the Secrets are made, delete the folder, `ca.key` included unless you keep it offline. Everything in it can be made again.

## 5. Turn the assistant on

A second values file, `assistant.yaml`:

<!-- kind-job-values -->
```yaml
secrets:
  assistant: aios-assistant

assistant:
  enabled: true
  image: <image>
  model: <model>
  openshell:
    url: https://openshell.openshell.svc.cluster.local:8080
    tlsSecretName: aios-openshell-client
  meter:
    tlsSecretName: aios-meter-tls
    from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: openshell
        podSelector:
          matchLabels:
            openshell.ai/boundary-role: supervisor
```

These are the values the kind job installs with, but for the image and the model (checked by `check.mjs`: `the guide's values are the kind job's, and render`). Keep both selectors of `from` in one list entry. Each value is explained in [`KUBERNETES.md`, "The assistant"](KUBERNETES.md#the-assistant).

Then upgrade with your values file from `KUBERNETES.md`, section 4, and this one:

```sh
helm -n aios upgrade aios "$checkout/deploy/chart" -f values.yaml -f assistant.yaml --wait --timeout 5m
```

- The kind job runs this form, with `install` the first time and its own two files (read in `chart`, `assistant-test.sh`). If your install set the image with `--set`, pass those flags again.
- **The upgrade restarts the pod.** The site is down while it does, and every personal space locks (`KUBERNETES.md`, section 7).
- **A missing or wrong value stops the upgrade before anything changes, and names the value.** With no Secret named for the keys, it says `secrets.assistant is required when assistant.enabled is true: the name of a Secret you created, with keys assistant_model_key and assistant_meter_key` (checked here; checked by `check.mjs`: `with the assistant on, each required value is named when it is missing` and `a value the server would refuse fails the render`). The site that was running stays up. What the render cannot see stops the server instead: a missing key in a Secret, and a number out of range under `env` (`KUBERNETES.md`, "The assistant").
- More settings go under `env` in the same file: the idle time, the number of sandboxes, personal notes and the rest. [`README.md`, "The assistant (not finished)"](README.md#the-assistant-not-finished) has the table. **Personal notes are off by default.** Read "Personal notes and the notice" there before you set `ASSISTANT_PERSONAL_NOTES`.
- A proxy in front must not buffer the answer stream (`KUBERNETES.md`, section 6, "Rules for any controller").
- The server starts even when the gateway is away, and serves notes (run in the kind job: `the server starts with the gateway away, and serves notes`).

## 6. Check that it works

1. The server's log has no line about the assistant, and none that begins `error` or `database`. Each such line reports a failure (read in `apps/server/src/assistant/openshell.ts` and `pool.ts`), and section 10 explains the assistant's:

   <!-- kind-job -->
   ```sh
   kubectl -n aios logs deployment/aios -c app | grep -E '^(assistant|error|database|better-auth error)| 500 [0-9]+ms$'
   ```

   It prints nothing when all is well (inferred). It is the job's command, which prints the same lines before it replaces a pod.

2. Sign in and open **Assistant**. The entry is there only when the assistant is on. Ask a question about a note.
3. The answer arrives. In the kind job the first text of the first question came after about 6 seconds, with the image on the node and a model that answers at once (run in the kind job: `once the gateway is back a question is answered`). With a pull, expect minutes. **With a real model: not run.**
4. One sandbox runs for you:

   <!-- kind-job -->
   ```sh
   kubectl -n openshell get sandboxes.agents.x-k8s.io -o name
   ```

5. As an administrator, open **Usage**. Your question is listed with what it cost. Set a default spending limit there: nobody has one until you do (`README.md`, "Spending limits").

What only your run can show, because no run here had a real model: that the model accepts the headers and beta values the meter forwards, that the token counts it reports are read, and that a month's usage matches the provider's bill. If a question fails, the meter's log line says how (section 10).

## 7. Turn it off

Set the switch alone and leave every other value:

```sh
helm -n aios upgrade aios "$checkout/deploy/chart" -f values.yaml -f assistant.yaml --set assistant.enabled=false --wait --timeout 5m
```

Then check that no sandbox is left:

<!-- kind-job -->
```sh
kubectl -n openshell get sandboxes.agents.x-k8s.io -o name
```

It prints nothing when none is left.

- The switch stops the sandboxes, the assistant's routes answer 404, and notes keep working. Set to `true` again, it answers again (run in the kind job: `the switch alone turns the assistant off, and no sandbox is left` and `the switch turns it on again`). The page then has no Assistant, Usage or Skills entry (`README.md`).
- **Some can stay.** A server that was killed, or that stopped while the gateway was away, leaves its sandboxes at the gateway. Only a server that starts with the assistant on deletes them, once, at its start. One that starts with it off never does (read in `prepare`, `apps/server/src/assistant/openshell.ts`, and in `apps/server/src/main.ts`; seen in the kind job in a build whose start did not delete them: two were left, run 51897319950). If the command lists any, turn the assistant on, wait for the pod to be ready, list again, and turn it off. The next start of a killed server deleted its four sandboxes (run in the kind job: `a crash leaves no sandbox behind`).
- If the server cannot be started with the assistant on, delete them yourself (not run):

  ```sh
  kubectl -n openshell delete sandboxes.agents.x-k8s.io --all
  ```

- **The gateway still holds the meter's key.** The server's profile and provider stay registered there, named `aios-` and 14 hex characters (read in `apps/server/src/assistant/provider.ts`). The key is worth nothing while the meter is off. To remove it, and OpenShell with it:

  ```sh
  helm -n openshell uninstall openshell --wait --timeout 3m
  kubectl delete namespace openshell --timeout=3m
  ```

  The kind job runs both between its two halves (read in `.github/workflows/kubernetes.yml`). Agent Sandbox stays.

- **Turn it off the same day when OpenShell has an unfixed escape or key leak on a path the assistant uses** (the owner's decision of 2026-12-25, decision 9 in `deployment.md`). Notes keep working. Section 8 says how you would learn of one.

## 8. Upgrade, and rotate a key

### A new server version

1. Find the OpenShell version the new checkout pins: `@ai-openshell/sdk` in `apps/server/package.json`, and the chart in section 4 of its copy of this page. This checkout pins 0.1.14.
2. Build and push the sandbox image from the new checkout (section 2), and set `assistant.image`.
3. If OpenShell moves, upgrade it first (below).
4. Check the Secrets' keys (section 3), then upgrade the chart as in section 5.

Every upgrade of the chart restarts the server. A restart ends every conversation, and a server that stops cleanly deletes its sandboxes (`README.md`, "Conversations are forgotten" and "On your gateway").

### A new OpenShell

An upgrade of OpenShell on a cluster was not run. The order below is reported in `deployment-reports/decisions-openshell.md`, section 3.

1. Agent Sandbox, only to a version this repository's kind job ran with that OpenShell. Then restart the gateway.
2. OpenShell's chart, with `helm pull` and `helm -n openshell upgrade` in place of `install`, and the `values.yaml` of the new checkout.
3. Our chart, with the server version whose SDK matches. An older SDK under a newer gateway ran once (0.1.11 under 0.1.14, in the kind trial). A newer SDK under an older gateway: not run.

- **The upgrade is not finished until the old sandboxes are gone.** A sandbox that is running keeps its old supervisor and runtime images (reported from OpenShell's setup page). Step 3 restarts the server, which deletes its sandboxes. List them with `kubectl -n openshell get sandboxes.agents.x-k8s.io` and check by its AGE column that none is older than the upgrade (not run).
- The gateway's restart ends every answer under way. A question asked just after it is answered late, in the same conversation (run in the kind job: `asked just after a gateway restart, the same conversation goes on, with a skill`).
- **Going back is a reinstall.** The gateway's database only moves forward, so an older gateway refuses it (reported, not run). The way out of any broken state: delete the Sandbox objects, uninstall OpenShell, delete the gateway's volume claim, install again (reported, not run). The gateway holds nothing of a member's: the server registers its own profile and provider again at its next start (run in the kind job's first half, which registers over another address and key).

**How you learn of an advisory.** OpenShell's advisories are not in GitHub's reviewed database, so no Dependabot alert shows one. This repository's workflow [`openshell-watch`](../.github/workflows/openshell-watch.yml) looks each day and opens an issue for an advisory on the pinned OpenShell or Agent Sandbox, and for a pin over 30 days behind. Watch the repository's issues. The project's rule is a bump each month, and within two working days of an advisory on a path the assistant uses (decision 8 in `deployment.md`).

**For whoever moves this repository to a new OpenShell.** These move in one pull request:

- `@ai-openshell/sdk` in `apps/server/package.json`, which `watch.mjs` reads as the pin.
- The chart's address and digest in `deploy/chart/ci/openshell.sh` and in section 4 of this page. `check.mjs` fails while the two differ.
- The three image digests in `deploy/assistant/openshell/values.yaml`, and the version in its comments.
- Agent Sandbox's address and hash in the same two places, only when OpenShell tests another version.

Keep `runtime_bootstrap_grace_seconds` above the server's 600 seconds (`check.mjs` fails otherwise). Then read the new version's source for three things the code relies on and no test of ours can see change:

- **`command_preview`.** The gateway logs the first 120 characters of each command under that name, and a turn's holds its token. `deploy/chart/ci/public-log.pl` removes it from CI's public log by that name and form (checked by `check.mjs` against a line of 0.1.14). A new name or escaping would print tokens.
- **A page token that repeats.** The server lists a crash's leftovers page by page until no token comes back (read in `openshell.ts`). 0.1.14 cannot repeat one (read in its source). A version that could would loop.
- **A log line with a process and no destination.** 0.1.14 writes none (read in its source). The network record would read such a line's process as a host (`apps/server/src/assistant/network.ts`).

### Rotate a key

Each of these is not run on a cluster unless it says otherwise. A restart of the server is `kubectl -n aios rollout restart deployment/aios`. It locks every personal space and ends every conversation.

| What                             | How                                                                                                                                                                                | Restart                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model's key                  | Make `aios-assistant` again with the new `assistant_model_key` and the same `assistant_meter_key`: `kubectl -n aios delete secret aios-assistant`, then the `create` of section 3. | The server. It reads the key once, at start (read in `packages/core/src/config/env.ts`). A key that expires stops the assistant until then.                                                                                                                                                                                                                                                                                                                                                                             |
| The meter's access key           | The same Secret, with a new `assistant_meter_key`.                                                                                                                                 | The server. At its start it writes the new key over the one the gateway holds (run in the kind job's first half: `openshell.sandbox.ts` registers another key first, and the next turn reaches the meter).                                                                                                                                                                                                                                                                                                              |
| The meter's certificate          | New `meter.crt` and `meter.key` from the same authority (section 3), then `kubectl -n aios delete secret aios-meter-tls` and its `create`.                                         | The server. It reads the pair once, at start (read in `listen`, `apps/server/src/assistant/meter.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                  |
| The meter's authority            | Make `meter-ca` again with the new `ca.crt`, and a certificate from it as above.                                                                                                   | The gateway, then the server. The gateway reads the authority once, at start, and a running sandbox keeps the old one (from OpenShell's documentation). The server's restart deletes its sandboxes.                                                                                                                                                                                                                                                                                                                     |
| The gateway's client certificate | Run the copy of section 4 again, after deleting `aios-openshell-client`.                                                                                                           | None. The Secret is mounted as a folder, and the server reads the files again for each new connection (checked by `check.mjs`: `the gateway's certificate reaches the app container and not the init container`; read in `openshell.ts`). A changed Secret reached the running pod on kind and the next question was answered (run 51894557003, where the change was a line break at the end of each file). A certificate with a new key was not run. OpenShell's built-in pair does not expire in practice (reported). |
| `openshell-kek`                  | Do not change it in place. The gateway's stored credentials would become unreadable (reported). Reinstall OpenShell with a new one, as "Going back" above.                         |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The model's private authority    | Change the ConfigMap that `assistant.modelCa.configMapName` names.                                                                                                                 | The server. It reads it once, at start (read in `apps/server/src/main.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## 9. Model sources

The meter sends each model request to one `https` address, with the organization's key in `x-api-key`. Set the address with `env.ASSISTANT_MODEL_BASE_URL` in `assistant.yaml`. **Stop the address before `/v1`.** The meter adds `/v1/messages` itself, and the server refuses an address that ends in `/v1`, `/v1/messages` or `/v1/messages/count_tokens`, which is what a cloud's portal shows you (checked by `packages/core/src/config/assistant.test.ts`, and by `check.mjs`: `a model address the server would refuse fails the render`).

| Source            | `env.ASSISTANT_MODEL_BASE_URL`                                                                                            | `assistant.model`                                                                                                         | The key in `assistant_model_key`            | Run                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------- |
| Anthropic's API   | Leave it unset                                                                                                            | A name such as `claude-haiku-5-5`, `claude-sonnet-5-6` or `claude-opus-5-6`                                               | A Console API key                           | **Not run** with a real key. Every test fakes the model.                          |
| Microsoft Foundry | `https://<resource>.services.ai.azure.com/anthropic`                                                                      | Your deployment's name. Keep the default, which is the model's name                                                       | The **Key** on the deployment's Details tab | **Not run**                                                                       |
| Amazon Bedrock    | `https://bedrock-runtime.<region>.amazonaws.com/anthropic`, or second `https://bedrock-mantle.<region>.api.aws/anthropic` | On `bedrock-runtime`, `global.anthropic.claude-haiku-5-5` and the like. On `bedrock-mantle`, `anthropic.claude-haiku-5-5` | An Amazon Bedrock API key                   | **Not run**                                                                       |
| Your own gateway  | `https://<host>`, with a path if it has one                                                                               | Whatever it serves                                                                                                        | Whatever it takes in `x-api-key`            | A fake model behind a private authority, in the kind job. A real gateway: not run |

The addresses and header are from the vendors' pages, read on 2026-12-26: Anthropic's ["Claude in Microsoft Foundry"](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry) and AWS's ["Inference using Anthropic Messages API"](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-messages-api.html). The Bedrock model names are from the same AWS guide as read on 2026-12-25 (`deployment-reports/decisions-image-and-clouds.md`, section 3).

**Foundry and Bedrock are not run.** Nobody has called either through the meter. Unknown, for each: whether it accepts the `?beta=true` that `claude` adds and the beta values the meter forwards, which model name its answers carry, the cache fields in its `usage`, the wording of a 400, Bedrock's Messages route on `bedrock-runtime`, and whether a month's usage matches the bill.

**Prices and limits.** The Usage page charges by the prices the server ships, which are Anthropic's list prices.

- On 2026-12-26 [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing) listed, for a million input and output tokens: Claude Haiku 5.5 at $0.10 and $0.50, and at $0.50 and $2.50 for a prompt over 100,000 tokens. Claude Sonnet 5.6 at $2 and $10. Claude Opus 5.6 at $4 and $20. The shipped rows were checked against that page on 2026-12-25 (`decisions/log.md`). Prices change, and no provider publishes them for a program to read. Check them when you set limits.
- **Regional inference costs 1.1 times, and the meter cannot see it.** The same page says Bedrock's regional endpoints "include a 10 percent premium over global endpoints", and that Foundry's US Data Zone has a 1.1 times multiplier. A Bedrock name that begins `us.`, `eu.` or another region, and a Foundry Data Zone deployment, are charged here at the global price, about 9% under the bill. **For each such model, set your own price on its plain name, such as `claude-haiku-5-5`, at 1.1 times the list price.** It covers the Bedrock forms of the name and keeps the dearer rate for long prompts (checked by `packages/core/src/budget/prices.test.ts`: `a Bedrock name finds its shipped price`; the rule is in `README.md`, "Spending limits").
- A name the server has no price for is charged at the price for any other model, $10 and $50, until an administrator sets one (read in `packages/core/src/budget/prices.ts`). A custom Foundry deployment name is such a name, and gets no dearer rate for long prompts even with its own price (reported).
- On Bedrock, `count_tokens` is offered on `bedrock-mantle` only (AWS's page above, 2026-12-26). What `claude` does without it: not run.

**AWS's warning about keys.** AWS's ["API keys"](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html) page, read on 2026-12-26: "Long-term keys are for exploration only. For production, use short-term keys." A short-term key lasts 12 hours at most. The server reads its key once, at start, so a short-term key stops the assistant when it ends (inferred), and each new key is a restart that locks every personal space. An organization that may not use long-term keys puts its own gateway in front, which holds the cloud's credential.

**Where the text is kept.** Whoever runs the model's address can read every note a question reads (`README.md`, "What holds, and how it is known"). From Anthropic's pages, read on 2026-12-26:

- Claude Opus 5.6 and the Fable and Mythos models need 30 days of retention at the provider, unless your organization qualifies for zero retention (["API and data retention", "Model-specific data retention requirements"](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements)). On Anthropic's API, Anthropic holds it. On Bedrock it stays in AWS.
- **On Foundry, Claude Opus 5.6 runs on Anthropic's infrastructure only**, with that 30-day retention. Claude Sonnet 5.6 and Claude Haiku 5.5 can be hosted on Azure, where retained content is stored on Azure (the Foundry page above, "Hosting options" and "Models that require data retention"). The US Data Zone is for deployments hosted on Azure.

**The notice follows the address.** With personal notes on, each person agrees to a notice that names the host of the model's address. A change of the host, of the address's path or of `ASSISTANT_MODEL_OPERATOR` asks each person again (checked by `a changed model base URL asks again` in `apps/server/src/http/routes/assistant.test.ts`). The notice shows the host and not the path. So when you move to another source, or to another path on the same host that someone else runs, change `ASSISTANT_MODEL_OPERATOR` to say who now receives the text.

**A gateway with a private certificate.** Put its authority in a ConfigMap in `aios` under the key `ca.crt`, and name it in `assistant.modelCa.configMapName`. The server trusts it for the model's address alone (run in the kind job, for the fake model; checked by `a private authority is trusted for the model alone` in `apps/server/src/assistant/meter.test.ts`).

Google Cloud takes only tokens that expire, and is not built (decision 7 in `deployment.md`).

## 10. When something fails

Look in three places: the server's log (`kubectl -n aios logs deployment/aios -c app | grep '^assistant'`), the events of OpenShell's namespace (`kubectl -n openshell get events --sort-by=.lastTimestamp`), and the gateway's log (`kubectl -n openshell logs statefulset/openshell`). The second and third commands are not run in this form. Each of the server's lines names a kind of failure and never a key, a token or the gateway's own text (`README.md`, "On your gateway" and "Spending limits", where every line is listed with its test).

| You see                                                                                                     | Likely cause                                                                                                                                                                                    | Do                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helm upgrade` stops with `<value> is required when assistant.enabled is true`, or names a value it refuses | A value of section 5 is missing or has a form the server refuses (checked by `check.mjs`)                                                                                                       | Fix the value. Nothing was changed.                                                                                                                                                                                                                |
| `helm upgrade` stops with `assistant.enabled is false and these are set: ...`                               | Some of the values are set and not all: a half-finished setup (checked by `check.mjs`: `assistant settings with the assistant off fail the render`)                                             | Set them all, or remove those it lists.                                                                                                                                                                                                            |
| The pod does not start after the upgrade                                                                    | A key missing from a Secret, or a setting under `env` out of its range. The site is down                                                                                                        | `kubectl -n aios describe pod` and the app's log. Fix it, or turn the switch off and upgrade again.                                                                                                                                                |
| `helm pull` or `install` of OpenShell: "downloaded content digest mismatched"                               | Helm 4.3.3 given the chart's address (section 1)                                                                                                                                                | Pull first, as section 4 does, or use 4.3.2.                                                                                                                                                                                                       |
| `assistant: the gateway is not ready: reach` at start, and "The assistant could not start" on the page      | The gateway is away, the address is wrong, `aios-openshell-client` is not the gateway's certificate, or a network policy keeps the server from port 8080                                        | Check `kubectl -n openshell get pods`, the address, and that the Secret was copied after OpenShell's install. The next question tries again by itself.                                                                                             |
| `assistant: the gateway is not ready: list`, `profile` or `provider`, with a gRPC code                      | The gateway refused that step. With OpenID Connect on, the certificate is no administrator (read in OpenShell's source, not run)                                                                | Read the gateway's log.                                                                                                                                                                                                                            |
| A question waits, then "The assistant could not start", and `assistant: sandbox start failed at ready`      | The sandbox image cannot be pulled, or no node has room. The wait is 10 minutes                                                                                                                 | The events of `openshell` name it: `ErrImagePull`, `FailedScheduling`. **An image that cannot be pulled is not in the server's log when each person presses Stop before the wait ends** (read in `openshell.ts`: a stopped start logs no failure). |
| A question fails after about 5 minutes on a new node                                                        | A gateway installed without `runtime_bootstrap_grace_seconds: 900` deleted the sandbox during its pull (reported, not run)                                                                      | Install from `values.yaml`.                                                                                                                                                                                                                        |
| An answer ends with an error at once, and `assistant: no model request reached the meter`                   | The sandbox's supervisor cannot reach the meter: `assistant.meter.from` names the wrong pods, the meter's certificate is not for its host, or `meter-ca` does not hold its authority (inferred) | Check the three. After changing `meter-ca`, restart the gateway.                                                                                                                                                                                   |
| `assistant: model answered 401` or `403`                                                                    | The model's key is wrong, or has no access to the model (inferred)                                                                                                                              | Section 8, the model's key.                                                                                                                                                                                                                        |
| `assistant: model answered 404`                                                                             | A wrong path in the model's address, or a wrong model name (inferred)                                                                                                                           | Section 9.                                                                                                                                                                                                                                         |
| `assistant: model answered 400` just after you moved to a cloud                                             | Possibly a beta value the cloud refuses. Not run                                                                                                                                                | Tell the project: section 9 lists it as unknown.                                                                                                                                                                                                   |
| `assistant: model not reached: <code>`                                                                      | The server cannot reach the model's address. `DEPTH_ZERO_SELF_SIGNED_CERT` and the like mean its authority is missing                                                                           | An egress rule, DNS, or `assistant.modelCa.configMapName`.                                                                                                                                                                                         |
| `assistant: anthropic-beta values not forwarded: <n>`                                                       | The sandbox image's Claude Code is newer than the server's list                                                                                                                                 | Build the image from the server's own checkout (section 2).                                                                                                                                                                                        |
| A sandbox runs as uid 10001, and questions fail                                                             | `server.sandboxUid` did not reach OpenShell, for example by a misspelled key                                                                                                                    | Compare your `values.yaml` with the repository's.                                                                                                                                                                                                  |
| Sandboxes are listed after you turned the assistant off                                                     | A crash, or a stop while the gateway was away                                                                                                                                                   | Section 7.                                                                                                                                                                                                                                         |
| People lose their conversation when the gateway restarts                                                    | A question sent in the moment the gateway went (seen once on kind, run 51894557003), or a gateway away for more than 90 seconds                                                                 | Restart the gateway when few people are asking.                                                                                                                                                                                                    |

Anything else: the full list of log lines and what each means is in `README.md`, "On your gateway" and under "Spending limits".

## 11. What was run, and what was not

**Run in the kind job,** on Kubernetes 1.35.8 and 1.37.0, by `deploy/chart/ci/assistant-test.sh`: the namespace, the two objects in it, Agent Sandbox and OpenShell from the two files, the policies, the Secrets, the client certificate's copy and the chart with the assistant on. Then: a first question with an organization's skill, four people at once, who reaches the meter and the gateway, a gateway restart before and during a question, a second start, a killed server, one person's failed start, and the switch off and on. Each is an `ok:` line there.

**The check that this page and the job agree** is in `deploy/chart/check.mjs`, which job `render` runs:

- `the guide's commands are the kind job's` reads every command in the blocks of sections 3, 4, 6 and 7 that say they are the job's, and fails unless each is a command of `openshell.sh` or `assistant-test.sh`, once `k` and `h` are written out and the scripts' folders are replaced by this page's file names.
- `the guide's values are the kind job's, and render` compares section 5's file with the operator's part of `deploy/chart/ci/assistant-values.yaml`, and renders it.

It does not cover: the `openssl` commands of section 3 (the job's have other names and 2 days), the image's build and push, the `helm upgrade` lines of sections 5 and 7 (the job calls them through a function, with its own files), the uninstall, the commands of sections 1, 8 and 10, and a step the job has that this page lacks.

**Not run.**

- A real model, on any source. Microsoft Foundry and Amazon Bedrock at all.
- Any cluster but kind, managed clusters, OpenShift, a service mesh, and any Kubernetes version but 1.35.8 and 1.37.0.
- `linux/arm64` under OpenShell. A sandbox image pulled from a registry, and a pull longer than 300 seconds.
- A sandbox that lives for hours.
- An upgrade of OpenShell or of Agent Sandbox, a rollback, and a cluster that already runs Agent Sandbox.
- Every rotation of section 8 but the meter's key, and a certificate with a new key.
- Another release name, namespace, cluster domain, `assistant.meter.url` or `assistant.meter.port`.
- Argo CD, Flux and cert-manager.
- More than one server replica. The chart refuses it.
- The compose stack with the assistant on, and the Mac. The Mac's standalone assistant is a later plan, `docs/superpowers/plans/phase-5-6-deployment.skeleton.md`.
