# Turning the assistant on in a Kubernetes install

This page is for an operator whose AIOS server already runs on a cluster, installed as [`KUBERNETES.md`](KUBERNETES.md) says. It adds the assistant: OpenShell beside the chart, the sandbox image, the Secrets, and one switch. What the assistant does, its settings and its limits are in [`README.md`, "The assistant"](README.md#the-assistant). The chart's values are in [`KUBERNETES.md`, "The assistant"](KUBERNETES.md#the-assistant).

**The assistant is off until you turn it on.** Sections 1 to 4 do not touch the running site. Section 5 restarts it.

**No real model has answered through this install.** Every run used a fake model, because there is no credential to run a real one with. Run one question yourself before you tell anyone it works (section 6).

**Do not open the assistant to an organization yet.** Two questions to Anthropic are open, and only the owner of this project can ask them: whether an organization's key that serves its own members counts as paying for end users' usage, and whether a sandbox that reaches only the server's meter restricts Claude Code's sign-in methods (`docs/superpowers/research/phase-5/deployment.md`, "Questions for Anthropic", 2 and 3). Until they are answered, use it for a trial of your own. Section 5 says how to keep everyone else out.

Each statement says how it is known:

- **run in the kind job**: a check of `deploy/chart/ci/assistant-test.sh`, named by its `ok:` line. Job `assistant` of `.github/workflows/kubernetes.yml` runs it on kind, on Kubernetes 1.35.8 and 1.37.0, with Helm 4.3.2, OpenShell 0.1.14, Agent Sandbox v1.0.3 and a fake model (recorded in `deployment.md`, "What plan 6a measured").
- **the job's command**: every command in the block is a whole line of that job, with this page's file names (checked by `check.mjs`: `the guide's commands are the kind job's`).
- **checked by `check.mjs`**: a named check in `deploy/chart/check.mjs`, which renders the chart with no cluster.
- **checked here**: run on a Mac on 2026-12-26 with no cluster (OpenSSL 4.1.1, Helm 4.3.2, `kubectl --dry-run=client`).
- **read in** a file: read, not run.
- **reported**: read by a research agent in OpenShell's source or documents, and recorded in `docs/superpowers/research/phase-5/deployment-reports/`. Not run.
- **from a vendor's page**: with the page and the day it was read.
- **not run**: nobody has checked it.

## Values you replace

The commands are for bash or zsh. Set `checkout` once, in the shell you use: `checkout=<the full path of your checkout of this repository>`. Then replace these:

| Written here                    | Put in its place                                                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `<image>`                       | The sandbox image's name in your registry, with a digest or a tag other than `latest`, such as `registry.example.com/aios-assistant:1`. |
| `<model>`                       | The model's name, as your model source lists it (section 9).                                                                            |
| `<your registry>`, `<your tag>` | Where your server's own image is, as in `KUBERNETES.md`, section 4.                                                                     |

The commands assume the names of `KUBERNETES.md`: a release `aios` in a namespace `aios`, on a cluster whose domain is `cluster.local`. OpenShell goes in a namespace `openshell`. With other names, change them in the commands, in the meter certificate's host and in `deploy/assistant/openshell/policies.yaml` (read in that file). Other names were not run.

## 1. What you need

| What                                  | Known to work                                                                                                                                                                                                    | Anything else                                                                                                                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A working install                     | The chart of this repository. **The server image must be built from the same checkout as `$checkout`.** If yours is older, do `KUBERNETES.md`, section 7, first, backup included                                 | The compose stack cannot run the assistant: `compose.yaml` passes no `ASSISTANT_*` variable (read there)                                                                          |
| A model credential                    | An Anthropic Console API key, or a cloud's key. **Choose the source now, in section 9:** it decides `<model>`, the key and one more value                                                                        | A proxy backed by subscription logins may not serve a deployment's users (`README.md`, "The model credential")                                                                    |
| Kubernetes                            | 1.35.8 and 1.37.0, on kind (run in the kind job)                                                                                                                                                                 | OpenShell asks for 1.33 or newer and tests only k3s 1.33 (reported). Any other version, a managed cluster, OpenShift and a service mesh: not run                                  |
| Helm                                  | 4.3.2 (run in the kind job)                                                                                                                                                                                      | 4.3.3 refuses OpenShell's chart by its address. Section 4 pulls it first, which works in both (checked here with `helm pull` and `helm template`). An install with 4.3.3: not run |
| A network that enforces NetworkPolicy | kind's (run in the kind job: `a pod elsewhere does not reach the gateway`)                                                                                                                                       | Without one, any pod reaches the gateway's port and the meter's                                                                                                                   |
| Nodes                                 | `linux/amd64`, Linux 6.2 or newer with Landlock (reported). They must reach `quay.io` and `registry.k8s.io`, and your own registry (checked here: the render of OpenShell's chart, and Agent Sandbox's manifest) | `linux/arm64`: the sandbox image is built and started there in CI, and not run under OpenShell                                                                                    |
| Storage                               | A default StorageClass, for the gateway's 1Gi disk (reported; kind has one)                                                                                                                                      |                                                                                                                                                                                   |
| Rights                                | Cluster administrator, once, for Agent Sandbox's cluster-wide definitions and the two namespaces (reported)                                                                                                      |                                                                                                                                                                                   |
| A registry                            | One your nodes can pull from                                                                                                                                                                                     | We publish no sandbox image (the owner's decision of 2026-12-25, `decisions/log.md`)                                                                                              |

**Room on the nodes.** Each person with a sandbox takes two pods in `openshell`, which ask for 150m of processor and 256Mi of memory together and have no limit (run in the kind job, log read). Over 30 turns with a fake model they held at most 197 MiB (`deployment.md`, "What plan 6a measured"). At most `ASSISTANT_MAX_SANDBOXES` people have one at a time, 4 by default. **Scheduled runs come on top:** up to `ASSISTANT_BACKGROUND_RUNS` more sandboxes with the same requests, none by default (section 10). The gateway asks for 500m and 512Mi (read in `deploy/assistant/openshell/values.yaml`).

**Does your cluster already run Agent Sandbox?** A cluster has one controller for it. We ran v1.0.3 and no other, and OpenShell names no range of versions it supports (reported).

```sh
kubectl get crd sandboxes.agents.x-k8s.io
kubectl -n agent-sandbox-system get deployment agent-sandbox-controller -o jsonpath='{.spec.template.spec.containers[*].image}'
```

- Both answer `NotFound`: go on.
- The second ends in `v1.0.3`: skip its install in section 4.
- Anything else: stop. Neither v1.0.3 over another version nor OpenShell 0.1.14 on another version was run.

Neither command was run. The image's name is read in the manifest.

**Nothing else may use this gateway.** The client certificate the server holds administers the whole gateway (read in OpenShell's source, as `deployment-reports/decisions-provider.md` records). Give it to nothing else, and put nothing else in the namespace `openshell`: the gateway may create and delete Secrets there (read in its chart). Run one server for each `publicUrl` on a gateway. A second with the same one deletes the first's sandboxes (read in `apps/server/src/assistant/openshell.ts`).

## 2. Build and push the sandbox image

```sh
docker build -t <image> "$checkout/deploy/assistant"
docker push <image>
```

- The build is CI's, with CI's own name (run in the kind job, which loads the image into kind). The push, and a sandbox's pull from a registry: not run.
- `docker build` builds for the machine it runs on. Pass `--platform linux/amd64` on an Apple-silicon Mac when your nodes are `amd64`. Not run.
- Build it again from the new checkout at every server upgrade: its Claude Code must be the version the server expects (checked by `the sandbox image installs the Agent SDK's own Claude Code` in `packages/core/src/repo-rules.test.ts`).
- Prefer a digest in `assistant.image`. A tag can be pushed again.
- A registry that needs a sign-in: section 3 has the Secret, after the namespace.
- The first question on each node waits for the pull, for up to 10 minutes (`README.md`, "On your gateway"). The image was 1.47 GB in the prototype (`docs/superpowers/research/phase-5/prototypes.md`). Pull it on each node first and nobody waits.

## 3. Make the certificates and the Secrets

On a machine you trust, start in the folder that holds your `values.yaml`:

```sh
mkdir assistant-secrets && cd assistant-secrets
umask 077
```

Every file made below is then readable by you alone (checked here). Stay in this folder until the end of section 4.

### The meter's certificate

OpenShell's supervisors call the server's meter over TLS, at `https://aios.aios.svc.cluster.local:8788`, the Service's full name (checked by `check.mjs`: `the meter's address is the Service's full name, or the one given`). No public authority signs such a name, so make a private one:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=aios-meter-ca -keyout ca.key -out ca.crt
openssl req -newkey rsa:2048 -nodes -subj /CN=meter -keyout meter.key -out meter.csr
openssl x509 -req -in meter.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 365 -out meter.crt \
  -extfile <(printf 'basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' aios.aios.svc.cluster.local)
```

- Checked here: `openssl verify -CAfile ca.crt meter.crt` prints `OK`. The kind job makes its pair the same way, for 2 days (read in `assistant-test.sh`).
- **Write the renewal date down.** Nothing warns you, and an expired certificate fails every question (inferred). Section 8 renews it.
- **Keep `ca.key` and `ca.crt` offline, or delete both and make a new authority at each renewal.** Whoever holds the key can stand in for the meter.
- An authority you already have works the same way: its certificate is `ca.crt`, and the meter's pair is `meter.crt` and `meter.key`. cert-manager: not run.

### OpenShell's namespace, its key and the authority

<!-- kind-job -->
```sh
kubectl create namespace openshell
kubectl label namespace openshell pod-security.kubernetes.io/enforce=restricted
printf '%s' "$(openssl rand -base64 32)" > key-encryption-key
kubectl -n openshell create secret generic openshell-kek --from-file=key-encryption-key
kubectl -n openshell create configmap meter-ca --from-file=ca.crt
```

- The job's commands. Every pod in `openshell` then runs under the enforced `restricted` standard (run in the kind job: `openshell enforces the restricted standard`).
- `openshell-kek` encrypts the credentials the gateway stores. **With GitOps, make this Secret yourself, as here:** a tool that renders with `helm template`, such as Argo CD, would otherwise make a new key at each render, and the stored credentials become unreadable. Such a tool also needs `agentSandbox.preflight.enabled: false` (both reported; Argo CD and Flux: not run).
- `meter-ca` is how the supervisors come to trust the meter's certificate. The gateway reads it once, at start (from OpenShell's documentation, not run).
- **If the sandbox image's registry needs a sign-in,** make a `docker-registry` Secret in **`openshell`**, and beside your `values.yaml` write `openshell-registry.yaml`:

  ```yaml
  server:
    sandboxImagePullSecrets:
      - name: aios-registry
  ```

  Add `-f ../openshell-registry.yaml` to section 4's `helm install`, and to every later upgrade of OpenShell. The render gives the driver `image_pull_secrets = ["aios-registry"]` (checked here). A pull was not run.

### The two keys and the meter's Secret

Write the model's key into a file named `assistant_model_key` with an editor, so it is in no shell history. A line break at its end is ignored (read in `packages/core/src/config/env.ts`). Then:

<!-- kind-job -->
```sh
printf '%s' "$(openssl rand -hex 24)" > assistant_meter_key
kubectl -n aios create secret generic aios-assistant --from-file=assistant_model_key --from-file=assistant_meter_key
kubectl -n aios create secret tls aios-meter-tls --cert=meter.crt --key=meter.key
```

- The job's commands, where the model's key is a random one for the fake model.
- `assistant_meter_key` is the meter's access key. The server registers it at the gateway itself, so you never copy it there (run in the kind job, where nothing was registered by hand).
- The model's key never enters a sandbox (run in the kind job's first half: `the turn's token and the meter's key pass OpenShell, and the model's key never enters the sandbox` in `apps/server/src/assistant/openshell.sandbox.ts`).

**Check the keys now, and before every later upgrade.** The chart cannot see inside a Secret, and a missing key stops the pod, which is the whole site (inferred from Kubernetes' "Secrets" page). This lists each key and its size, and no value (not run):

```sh
kubectl -n aios describe secret aios-assistant aios-meter-tls
```

It must list `assistant_model_key`, `assistant_meter_key`, `tls.crt` and `tls.key`. None may show `0 bytes`: the server reads an empty file as unset and does not start (read in `env.ts`).

## 4. Install Agent Sandbox and OpenShell

`deploy/assistant/openshell/values.yaml`, and `policies.yaml` beside it, hold every setting. The kind job installs from the same two.

**Agent Sandbox v1.0.3, by its hash:**

<!-- kind-job -->
```sh
curl -fsSL --retry 3 -o sandbox.yaml https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml
echo "725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96  sandbox.yaml" | sha256sum -c -
```

**Stop unless this printed `sandbox.yaml: OK`.** The next block gives the file cluster-administrator rights.

<!-- kind-job -->
```sh
kubectl apply --server-side -f sandbox.yaml
kubectl -n agent-sandbox-system rollout status deployment/agent-sandbox-controller --timeout=180s
kubectl wait --for=condition=Established crd/sandboxes.agents.x-k8s.io --timeout=60s
```

- The job's commands. Without `sha256sum`, `shasum -a 256 -c -` reads the same line (not run).
- The manifest names the controller's image by tag, so the hash does not pin that image (read in the manifest). Do not put the `restricted` label on `agent-sandbox-system`: its pod sets no security context (reported).

**OpenShell 0.1.14, by its digest:**

<!-- kind-job -->
```sh
helm pull oci://quay.io/ai-openshell/charts/openshell:0.1.14@sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a --destination .
helm -n openshell install openshell openshell*.tgz -f "$checkout/deploy/assistant/openshell/values.yaml" --wait --timeout 5m
kubectl apply -f "$checkout/deploy/assistant/openshell/policies.yaml"
```

- The job's commands. If the install fails, see section 11 before you run it again.
- **OpenShell's chart does not warn of a misspelled value.** With two misspelled keys it rendered the same, with exit 0 and no warning (checked here). If you change `values.yaml`, compare `helm template` before and after. With no cluster it needs `--api-versions agents.x-k8s.io/v1beta1` (checked here).
- The comments in `values.yaml` say what each value is for. Two matter most. Without `sandboxUid: 1001` a sandbox runs as a user the image does not know (reported). Without `runtime_bootstrap_grace_seconds: 900` OpenShell deletes a sandbox after 5 minutes of pulling, while the server waits 10 (checked by `check.mjs`: `OpenShell gives a sandbox longer to start than the server waits`; such a pull was not run).
- `policies.yaml` lets only the server and the supervisors reach the gateway (run in the kind job: `a pod labelled as a supervisor reaches the gateway` and `a pod elsewhere does not reach the gateway`). It also gives each supervisor a memory request, so it is not the first evicted (run in the kind job: `every pod in openshell is Burstable`). A cluster that demands a limit on every container refuses the supervisor pod (reported: OpenShell's issue 3930).

**The gateway's client certificate.** OpenShell's install made it. It has a `ca.crt` of its own, so copy it in a folder of its own, or it writes over the meter's:

```sh
mkdir gateway-client && cd gateway-client
```

<!-- kind-job -->
```sh
for f in ca.crt tls.crt tls.key; do
  kubectl -n openshell get secret openshell-client-tls -o "go-template={{index .data \"$f\" | base64decode}}" > "$f"
done
kubectl -n aios create secret generic aios-openshell-client --from-file=ca.crt --from-file=tls.crt --from-file=tls.key
```

The job's commands. This certificate administers the gateway: guard the three files as you guard the model's key.

**Then remove the folder from the machine,** after you copied `ca.key` and `ca.crt` offline if you keep them. Everything else in it can be made again. This leaves you in the folder that holds `values.yaml`:

```sh
cd ../.. && rm -r assistant-secrets
```

## 5. Turn the assistant on

**First put the server's image in `values.yaml`.** `helm upgrade` with a values file forgets what an earlier `--set` gave (from Helm's help on `--reuse-values`, not run on a cluster). Without this the chart asks for an image nobody has published, and the site goes down. Move any other `--set` of your install there too.

```yaml
image:
  repository: <your registry>/aios
  tag: "<your tag>"
```

Beside it write a second values file, `assistant.yaml`:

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

**Any source but Anthropic's own API also needs its address here,** from the table in section 9. Without it the key goes to Anthropic (read in `packages/core/src/config/assistant.ts`):

```yaml
env:
  ASSISTANT_MODEL_BASE_URL: https://<the address>
```

- `assistant.yaml` is the kind job's, but for the image and the model (checked by `check.mjs`: `the guide's values are the kind job's, and render`). Keep both selectors of `from` in one list entry. [`KUBERNETES.md`, "The assistant"](KUBERNETES.md#the-assistant) explains each value.
- More settings go under `env`: `README.md` has the table. **Scheduled runs are off by default:** section 10. **Personal notes are off by default.** Read "Personal notes and the notice" there before you set `ASSISTANT_PERSONAL_NOTES`.
- A proxy in front must not buffer the answer stream (`KUBERNETES.md`, section 6, "Rules for any controller").

Check the image. This must print your server's image, twice (checked here):

```sh
helm template aios "$checkout/deploy/chart" -n aios -f values.yaml -f assistant.yaml | grep 'image:'
```

Check that the three Secrets are there. A missing one stops the pod, which is the whole site (inferred; the command was not run):

```sh
kubectl -n aios get secret aios-assistant aios-meter-tls aios-openshell-client
```

Then upgrade:

```sh
helm -n aios upgrade aios "$checkout/deploy/chart" -f values.yaml -f assistant.yaml --wait --timeout 5m
```

- The kind job runs this form with its own two files (read in `chart`, `assistant-test.sh`).
- **The site is down while the pod is replaced,** and every personal space locks (`KUBERNETES.md`, section 7).
- **A missing or wrong value stops the upgrade before anything changes, and is named** (checked by `check.mjs`: `with the assistant on, each required value is named when it is missing` and `a value the server would refuse fails the render`). What the render cannot see stops the server instead: a missing key in a Secret, and most numbers out of range under `env`. Section 11 has the way back.
- The server starts even when the gateway is away, and serves notes (run in the kind job: `the server starts with the gateway away, and serves notes`).

**At once, before you ask anything:** every member who can sign in now sees **Assistant**, with no limit on what they spend. As an administrator open **Usage**, set the default limit to `0`, and give yourself a limit of your own. A member's question is then refused before a sandbox starts (checked by `with a default limit of zero, a person who has spent nothing is refused, and one with their own limit is not` in `apps/server/src/http/routes/assistant.test.ts`). Usage asks you to sign in again when your session is old (`README.md`, "Spending limits").

## 6. Check that it works

1. This prints nothing when all is well (inferred). A line that begins `assistant` or `schedules` is explained in section 11. Any other is a failure of the server's own, most often its database.

   <!-- kind-job -->
   ```sh
   kubectl -n aios logs deployment/aios -c app | grep -E '^(assistant|schedules|error|database|better-auth error)| 500 [0-9]+ms$'
   ```

2. Sign in, open **Assistant** and ask a question about a note. In the kind job the first text came after about 6 seconds, with the image on the node and a model that answers at once (run in the kind job: `once the gateway is back a question is answered`). With a pull, expect minutes. **With a real model: not run.**
3. One sandbox runs for you:

   <!-- kind-job -->
   ```sh
   kubectl -n openshell get sandboxes.agents.x-k8s.io -o name
   ```

4. Open **Usage**. Your question is listed with what it cost.

What only your run can show, because no run here had a real model: that the model accepts the headers and beta values the meter forwards, that the token counts it reports are read, and that a month's usage matches the provider's bill.

## 7. Turn it off

In `assistant.yaml` set `enabled: false`, leave every other value, and run section 5's `helm upgrade` again. Do not use `--set` for this: the next upgrade would turn the assistant on again (checked here: the render).

**Assistant** must be gone from the page. Then check that no sandbox is left. It prints nothing when none is:

<!-- kind-job -->
```sh
kubectl -n openshell get sandboxes.agents.x-k8s.io -o name
```

- **Turn it off the same day when OpenShell has an unfixed escape or key leak on a path the assistant uses** (the owner's decision of 2026-12-25, decision 9 in `deployment.md`). Section 8 says how you would learn of one.
- Notes keep working, and the assistant's routes answer 404. Set to `true` again, it answers again (run in the kind job, which sets the same value: `the switch alone turns the assistant off, and no sandbox is left` and `the switch turns it on again`).
- **Some sandboxes can stay,** after a server was killed or stopped while the gateway was away. Only a server that starts with the assistant on deletes them (read in `apps/server/src/main.ts`; run in the kind job: `a crash leaves no sandbox behind`). If the command lists any, turn the assistant on, wait for the pod, list again, and turn it off. If the server cannot start with it on, delete them yourself (not run):

  ```sh
  kubectl -n openshell delete sandboxes.agents.x-k8s.io --all
  ```

- **The gateway still holds the meter's key,** which is worth nothing while the meter is off. To remove it, and OpenShell with it, with the assistant off:

  ```sh
  helm -n openshell uninstall openshell --wait --timeout 3m
  kubectl delete namespace openshell --timeout=3m
  kubectl -n aios delete secret aios-openshell-client
  ```

  The kind job runs the first two between its halves (read in `.github/workflows/kubernetes.yml`). The third: not run. Agent Sandbox stays. To turn the assistant on after this, install OpenShell again first: section 8, "Install OpenShell again".

## 8. Upgrade, and rotate a key

Two restarts are used below. The server's locks every personal space and ends every conversation. The gateway's ends every answer under way, and a question asked just after it is answered late (run in the kind job: `asked just after a gateway restart, the same conversation goes on, with a skill`). The job's commands:

<!-- kind-job -->
```sh
kubectl -n aios rollout restart deployment/aios
kubectl -n aios rollout status deployment/aios --timeout=180s
```

<!-- kind-job -->
```sh
kubectl -n openshell rollout restart statefulset/openshell
kubectl -n openshell rollout status statefulset/openshell --timeout=180s
```

### A new server version

1. Back up (`KUBERNETES.md`, section 8). Set `checkout` to the new checkout.
2. Build and push both images from it: the server's (`KUBERNETES.md`, section 4) and the sandbox's (section 2). Put the first in `values.yaml` and the second in `assistant.yaml`.
3. Read the OpenShell version it pins, `@ai-openshell/sdk` in `apps/server/package.json`. This checkout pins 0.1.14. If it moved, upgrade OpenShell first, as below.
4. Check the Secrets' keys (section 3). Then check the image and upgrade, as in section 5.

### A new OpenShell

An upgrade of OpenShell on a cluster was not run. The order is reported in `deployment-reports/decisions-openshell.md`, section 3.

1. Agent Sandbox, only when section 4 of the new checkout's guide names another version, and with its commands. Then restart the gateway.
2. OpenShell. In a new, empty folder run the new guide's `helm pull`. Then run these (not run), with your `openshell-registry.yaml` if you have one:

   ```sh
   helm -n openshell upgrade openshell openshell*.tgz -f "$checkout/deploy/assistant/openshell/values.yaml" --wait --timeout 5m
   kubectl apply -f "$checkout/deploy/assistant/openshell/policies.yaml"
   ```

3. Our chart, with the server version whose SDK matches. An older SDK under a newer gateway ran once (0.1.11 under 0.1.14, in the kind trial). A newer SDK under an older gateway: not run.
4. **Check that the old sandboxes are gone.** A running one keeps its old images (reported). Step 3 deletes them. In `kubectl -n openshell get sandboxes.agents.x-k8s.io` none may be older than the upgrade (not run).

**There is no going back by `helm rollback`.** The gateway's database only moves forward (reported, not run). Install OpenShell again instead.

**How you learn of an advisory.** No Dependabot alert shows one for OpenShell. This repository's workflow [`openshell-watch`](../.github/workflows/openshell-watch.yml) looks once a day and opens an issue. GitHub stops such a schedule after 60 days without activity in the repository, so watch [OpenShell's own advisories](https://github.com/ai-openshell/openshell/security/advisories) too. The project's rule is a bump each month, and within two working days of an advisory on a path the assistant uses (decision 8 in `deployment.md`). What a bump moves is in [`.claude/rules/server.md`, "Moving OpenShell's pins"](../.claude/rules/server.md#moving-openshells-pins).

### Install OpenShell again

The way out of a broken gateway, and the way to a new client certificate. The gateway holds nothing of a member's: the server registers itself again at its next start (run in the kind job's first half). The kind job removes and installs OpenShell with these commands, but not under a server that used it. So this order is not run.

1. Turn the assistant off (section 7).
2. In a new folder as in section 3, get the meter's `ca.crt` back. The namespace takes it with it (checked here: the form, on a ConfigMap that was not sent to a cluster):

   ```sh
   kubectl -n openshell get configmap meter-ca -o jsonpath='{.data.ca\.crt}' > ca.crt
   ```

   **If it says `NotFound`, the namespace is already gone, as after section 7's removal, and `ca.crt` is now an empty file.** Copy the `ca.crt` you kept over it. If you kept none, make a new authority: run all three `openssl` commands of section 3, then `kubectl -n aios delete secret aios-meter-tls` and its `create`. Then skip step 3.

3. Remove OpenShell, its namespace and `aios-openshell-client` with section 7's three commands.
4. Do section 3, "OpenShell's namespace, its key and the authority", with the registry's Secret if you have one. Then section 4 from "OpenShell 0.1.14, by its digest".
5. Turn the assistant on (section 5).

### Rotate a key

Work in a new folder as in section 3, and remove it afterwards. To replace a Secret, delete it and create it again without a pause: a pod that restarts between the two does not start. Then check the keys (section 3) before you restart the server. None of these was run on a cluster unless it says so.

**To move to another model source, do not use this table:** section 9, "To move to another source".

| What                             | How                                                                                                                                                                                                                                                         | Then restart                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model's key                  | Write the new `assistant_model_key` and make a new `assistant_meter_key`, as in section 3. `kubectl -n aios delete secret aios-assistant`, then its `create`                                                                                                | The server. It reads both once, at start (read in `env.ts`), and registers the new meter key itself                                                      |
| The meter's access key           | The same steps. You need the model's key again                                                                                                                                                                                                              | The server (run in the kind job's first half, which registers over another key)                                                                          |
| The meter's certificate          | Copy the `ca.key` and `ca.crt` you kept into the folder and run the last two `openssl` commands of section 3. `kubectl -n aios delete secret aios-meter-tls`, then its `create` (checked here, but for the cluster). If you did not keep them, the next row | The server. It reads the pair once, at start (read in `apps/server/src/assistant/meter.ts`)                                                              |
| The meter's authority            | All three `openssl` commands, and `aios-meter-tls` as above. `kubectl -n openshell delete configmap meter-ca`, then its `create`                                                                                                                            | The gateway, then the server. A running sandbox keeps the old authority (from OpenShell's documentation), and the server's restart deletes its sandboxes |
| The gateway's client certificate | OpenShell does not replace a pair it made: its hook may only read and create Secrets (read in its chart). For a new one, as after a leak: "Install OpenShell again" above                                                                                   |                                                                                                                                                          |
| `openshell-kek`                  | Never in place: the stored credentials would become unreadable (reported). "Install OpenShell again" makes a new one                                                                                                                                        |                                                                                                                                                          |
| The model's private authority    | Change the ConfigMap that `assistant.modelCa.configMapName` names                                                                                                                                                                                           | The server. It reads it once, at start (read in `apps/server/src/main.ts`)                                                                               |

OpenShell's own client certificate does not expire in practice (reported).

## 9. Model sources

The meter sends each model request to one `https` address, with the organization's key in `x-api-key`. **Stop the address before `/v1`.** The meter adds `/v1/messages` itself, and the chart refuses an address that goes on to `/v1`, which is what a cloud's portal shows you (checked by `check.mjs`: `a model address the server would refuse fails the render`).

| Source                            | `env.ASSISTANT_MODEL_BASE_URL`                             | `assistant.model`                                                                                     | The key in `assistant_model_key`            | Run                                                                               |
| --------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------- |
| Anthropic's API                   | Leave it unset                                             | A name such as `claude-haiku-5-5`, `claude-sonnet-5-6` or `claude-opus-5-6`                           | A Console API key                           | **Not run** with a real key                                                       |
| Microsoft Foundry                 | `https://<resource>.services.ai.azure.com/anthropic`       | Your deployment's name. Keep the default, which is the model's name                                   | The **Key** on the deployment's Details tab | **Not run**                                                                       |
| Amazon Bedrock, `bedrock-runtime` | `https://bedrock-runtime.<region>.amazonaws.com/anthropic` | `global.anthropic.claude-haiku-5-5` and the like                                                      | An Amazon Bedrock API key                   | **Not run**                                                                       |
| Amazon Bedrock, `bedrock-mantle`  | `https://bedrock-mantle.<region>.api.aws/anthropic`        | `anthropic.claude-haiku-5-5` and the like. Its page lists no Claude Opus 5.6 and no Claude Sonnet 5.6 | An Amazon Bedrock API key                   | **Not run**                                                                       |
| Your own gateway                  | `https://<host>`, with a path if it has one                | Whatever it serves                                                                                    | Whatever it takes in `x-api-key`            | A fake model behind a private authority, in the kind job. A real gateway: not run |

From the vendors' pages, read on 2026-12-26: Anthropic's ["Claude in Microsoft Foundry"](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry), ["Claude in Amazon Bedrock (bedrock-mantle)"](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock) and ["Claude on Amazon Bedrock (bedrock-runtime)"](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy), and AWS's ["Inference using Anthropic Messages API"](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-messages-api.html).

**Nobody has called Foundry or Bedrock through the meter.** Unknown, for each: whether it accepts the `?beta=true` that `claude` adds and the beta values the meter forwards, which model name its answers carry, the cache fields in its `usage`, and whether a month's usage matches the bill. For Bedrock also what `claude` does without `count_tokens`, which AWS's page offers on `bedrock-mantle` only.

**Prices and limits.** The Usage page charges by the prices the server ships, which are Anthropic's list prices.

- On 2026-12-26 [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing) listed, for a million input and output tokens: Claude Haiku 5.5 at $0.10 and $0.50, and at $0.50 and $2.50 for a prompt over 100,000 tokens. Claude Sonnet 5.6 at $2 and $10. Claude Opus 5.6 at $4 and $20. Prices change. Check them when you set limits.
- **Regional inference costs 1.1 times, and the meter cannot see it** (the same page, for Bedrock's regional endpoints and Foundry's US Data Zone). A Bedrock name that begins `us.`, `eu.` or another region, and a Foundry Data Zone deployment, are charged here at the global price, about 9% under the bill. **For each such model, set your own price on its plain name, such as `claude-haiku-5-5`, at 1.1 times the list price** (checked by `a Bedrock name finds its shipped price` in `packages/core/src/budget/prices.test.ts`; the rule is in `README.md`, "Spending limits").
- How `bedrock-mantle` bills a name with no prefix is not known. Its page has global routing at the list price and single-region routing at 10% more. Check the first bill.
- A name the server has no price for, such as a custom Foundry deployment's, is charged $10 and $50 until an administrator sets one (read in `packages/core/src/budget/prices.ts`). Its own price has no dearer rate for long prompts (reported).

**AWS's warning about keys.** AWS's ["API keys"](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html) page, read on 2026-12-26: "Long-term keys are for exploration only. For production, use short-term keys." A short-term key lasts 12 hours at most, and each new one is a restart of the server, which locks every personal space. An organization that may not use long-term keys puts its own gateway in front, which holds the cloud's credential.

**Where the text is kept.** Whoever runs the model's address can read every note a question reads (`README.md`, "What holds, and how it is known"). From Anthropic's pages, read on 2026-12-26:

- Claude Opus 5.6 and the Fable and Mythos models need 30 days of retention at the provider, unless your organization qualifies for zero retention (["Model-specific data retention requirements"](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements)).
- **On Bedrock, turn data retention on first.** While it is off, Bedrock rejects requests to Claude Opus 5.6 unless your account is confirmed for zero retention (the `bedrock-runtime` page above, "Data retention").
- **On Foundry, Claude Opus 5.6 runs on Anthropic's infrastructure only**, with that 30-day retention. Claude Sonnet 5.6 and Claude Haiku 5.5 can be hosted on Azure, where retained content is stored on Azure (the Foundry page above, "Hosting options" and "Models that require data retention").

**To move to another source, change the key and the address in one restart.** The server reads both at its start (read in `env.ts` and `meter.ts`), so a restart between the two sends one company's key to the other. Not run:

1. Turn the assistant off (section 7).
2. Replace the Secret `aios-assistant` with the new key (section 8, "The model's key").
3. In `assistant.yaml` set the new model, and the new address, or no address for Anthropic's own API. Set `ASSISTANT_MODEL_OPERATOR` too if you use it.
4. Set `enabled: true` and upgrade as in section 5.

**The notice follows the address.** With personal notes on, each person agrees to a notice that names the host of the model's address. A change of the host, of the address's path or of `ASSISTANT_MODEL_OPERATOR` asks each person again (checked by `a changed model base URL asks again` in `apps/server/src/http/routes/assistant.test.ts`). Until a person agrees, their scheduled runs go without their Automation folder (section 10). The notice does not show the path. So when you move to another source, or to a path on the same host that someone else runs, change `ASSISTANT_MODEL_OPERATOR` to say who now receives the text.

**A gateway with a private certificate.** Put its authority in a ConfigMap in `aios` under the key `ca.crt`, and name it in `assistant.modelCa.configMapName`. The server trusts it for the model's address alone (run in the kind job, for the fake model; checked by `a private authority is trusted for the model alone` in `apps/server/src/assistant/meter.test.ts`).

Google Cloud takes only tokens that expire, and is not built (decision 7 in `deployment.md`).

## 10. Scheduled runs

A member can give the assistant a prompt that it answers on a schedule, daily at most, with the member signed out. The answer waits for them under **Scheduled**. A run can list, read and search the organization's notes and that member's teams' notes. With the member's Automation folder on, it also reads the notes they put there: "The Automation folder" below. At its time it reads no other personal note. It changes nothing and gets no skill. A member who ticks a box on a schedule can later finish its answer with their other personal notes, after they unlock their personal space: "Finishing an answer with the other personal notes" below (checked by `a due schedule runs with nobody signed in, and its answer is there to open`, `the run reads what the person may read and nothing else`, `a planted instruction to write is refused, and the run ends with an answer` and `a run with an empty folder, one that is off, or personal notes off is offered no personal tool` in `apps/server/src/assistant/background.test.ts`, and `a read-only turn with the folder reads a folder note, and a standard note's id is not found` in `apps/server/src/assistant/turn.test.ts`).

**Scheduled runs are off until you turn them on and an administrator sets a limit.**

**On a cluster, only a run started by hand was seen.** Its owner was signed in and had a chat open, and a fake model answered (run in the kind job, run 52006020287, on Kubernetes 1.35.8 and 1.37.0: `a schedule runs while its owner has a chat open, and the chat goes on`). That run did not show the timer, a schedule that is due, an owner who is signed out, an Automation folder, or a second part that finishes an answer. The server's own tests cover those (checked by `a due schedule runs with nobody signed in, and its answer is there to open`, `a start ends what the last one left going, and ticks each 30 seconds with runs on` `a run reads the folder with its owner signed out` and `a second part reads a personal note, a folder note and a team note, and its answer opens under the person's key` in `background.test.ts`).

### Turn them on

1. **Make room.** Choose how many runs may go at once, from 1 to 16. Each takes a sandbox of its own beside the members' chats, so your nodes need 150m of processor and 256Mi of memory more for each (section 1, "Room on the nodes"). Runs over that number wait and are not lost (checked by `the runs past the cap wait and are not lost` in `background.test.ts`).
2. In `assistant.yaml` put the number under `env`, beside the model's address if you set one. Then upgrade as in section 5, which restarts the server:

   ```yaml
   env:
     ASSISTANT_BACKGROUND_RUNS: 2
   ```

   A number outside 0 to 16 stops the upgrade before anything changes (checked by `check.mjs`: `background runs outside 0 to 16 fail the render`).

3. **Set a limit on the page.** Every member now sees **Scheduled** and can make up to five active schedules, and none runs. As an administrator open **Scheduled**, then **All schedules**, and set **Limit for each person's scheduled runs, in dollars a month** (checked by `nothing is claimed while stopped, or before a monthly limit is set` in `packages/core/src/schedules/runs.test.ts`).

A schedule whose time passed before you set the first limit waits for its next time (checked by `setting the first limit and lifting the stop start nothing that was missed` in the same file).

### What they may spend

- **The monthly limit counts inside the member's own.** A member at either limit gets no run, and the run is listed as skipped with its reason. So a default limit of `0` on **Usage** (section 5) also stops the scheduled runs of each member who has no limit of their own. It does not stop a member who has one: their own limit counts in its place (checked by `no sandbox starts for a person at a limit` in `background.test.ts`; which limit counts, and what `0` does, are read in `standing` and `backgroundStanding`, `packages/core/src/budget/budget.ts`).
- **Each run has a limit of its own, $1 until you change it.** That number is a guess: no real model has been measured. A run that reaches it is stopped before its next model request and counts as a failure (checked by `a run over its own limit is stopped before its next model request, says so and counts toward the pause` in `background.test.ts`).
- **A second part that finishes an answer is a scheduled run.** The same limits hold it, and it takes the member's one run at a time and one of your places. Its failure does not count toward the pause (checked by ``a second part stops at each limit, for a removal, whose stored reason is `access`, and for the administrator's stop`` and `a second part is refused while another run of the person goes, and when every slot is taken` in `background.test.ts`, and `a second part that fails three times pauses nothing and sends no mail` in `runs.test.ts`).
- Three failures in a row pause a schedule. So do 30 days in which its member opened none of its answers. The page says why (checked by `the third failure in a row pauses, a success between starts the count again, and SANDBOX does not count` and `the sweep deletes answers past the kept days, and everything of a person with no member row, and pauses a schedule unread for 30 days` in `runs.test.ts`).

### The Automation folder

A member can put chosen personal notes in a folder that their scheduled runs read while they are away. **Whoever holds the database and `personal_key_pepper` can read those notes too,** and the page tells the member so before a note goes in. Their other personal notes stay closed to a run while they are away.

**What it needs.** Scheduled runs on, and personal notes on: `ASSISTANT_PERSONAL_NOTES: true` and `ASSISTANT_MODEL_OPERATOR` under `env` in `assistant.yaml`. Read `README.md`, "Personal notes and the notice", first. With either off, nobody can turn a folder on or put a note in one (checked by `the folder is not there with scheduled runs off, and with personal notes off` in `apps/server/src/http/routes/folder.test.ts`).

**Each member turns their own on.** Under **Personal**, then **Automation folder**, with their personal space unlocked, they agree to the notice of where personal text goes, the one the chat uses. The folder starts empty. Moving a note in asks first and names who can then read it (checked by `turning it on asks for the notice of now and an unlocked space` in the routes' `folder.test.ts`, and `moving asks first, names who can read the note, and Cancel sends nothing` in `apps/web/src/pages/AutomationFolder.test.tsx`). A member with one schedule and an empty folder is offered a draft note about their role and priorities (checked by `` the offer shows with one schedule and an empty folder, also with no personal space, and not with two, with a note, or in `unavailable` `` in `apps/web/src/pages/Schedules.test.tsx`).

**What a run does with it.** At its time it gets three more tools, which list, read and search the folder and nothing else of the personal space. The text goes to the model's address and into the member's own answer (checked by `a read-only server with the folder registers six read tools and no other` in `apps/server/src/assistant/tools.test.ts`, and `a planted instruction to write the folder's text to a team note is refused, and the text is in the person's answer alone` in `background.test.ts`). An answer whose run read the folder opens only while the member's personal space is unlocked (checked by `an answer that used the folder is 423 while locked and opens after an unlock, and another answer opens either way` in `apps/server/src/http/routes/schedules.test.ts`).

**What stops a run reading it while the member is away:**

- The member turns it off, which needs no passphrase. The run's next read is refused (checked by `turning it off works while locked` in the routes' `folder.test.ts` and `turning the folder off refuses the run's next read, and moving a note out hides it` in `background.test.ts`).
- **The notice changes.** After a change to the model's host, to its address's path or to `ASSISTANT_MODEL_OPERATOR`, each member's runs go on without the folder until that member agrees again. **Scheduled** tells them (checked by `a run whose owner has not agreed to the notice of now goes without the folder` in `background.test.ts` and `a changed notice shows on the folder's page and on Scheduled, and agreeing opens the folder again` in `AutomationFolder.test.tsx`).
- You turn scheduled runs or personal notes off. See "Turning it off for everyone" below.
- The member leaves the organization.

Locking the personal space, signing out and a new personal key do not. They do end a second part: the next section. Checked by `locking the space does not end a run that read the folder` and `signing out, a password change and a new personal key do not end the run` in `background.test.ts`. The second runs without a folder and replaces no key. That the server can open the folder under the new key is checked by `a new personal key makes a new folder key, and both the person and the server open every folder note` in `packages/core/src/keys/user-keys.test.ts`. A new key during a run that reads the folder is read in the code and not run.

**Backups.** A folder has a key of its own, stored twice: sealed under the member's own key, and wrapped by `personal_key_pepper` while the folder is on (read in `packages/core/src/keys/folder-key.ts`; checked by `the person's copy opens under their key alone, and the server's under the pepper alone, each for that person alone` in `packages/core/src/notes/folder.test.ts`).

- **A backup made while a folder was on holds the pepper's copy of its key.** With the pepper it opens every note that was in the folder then, with its earlier versions.
- **It also opens what is in the folder later.** Turning the folder off deletes the server's copy and leaves the key and the notes as they are, so that old backup's key opens a later copy of the database too (checked by `off deletes the server's copy and keeps the person's, and needs no key` and `off and on again gives the same key` in core's `folder.test.ts`; the backup's part is inferred, not run).
- **Two things end that.** A note moved out or deleted is sealed again under the member's own key, with every version. A new personal key makes a new folder key (checked by `a note moves in and out with every revision, and opens under one key alone` and `a deleted folder note opens under the person's key alone` in core's `folder.test.ts`, and `a new personal key makes a new folder key, and both the person and the server open every folder note` in `packages/core/src/keys/user-keys.test.ts`). Neither reaches the copy inside the old backup.

**Turning it off for everyone.** Set `ASSISTANT_PERSONAL_NOTES: false`, or `ASSISTANT_BACKGROUND_RUNS: 0`, and upgrade as in section 5. No run reads a folder then, and no answer can be finished. Each member can still read, change, export, move out and delete what is in theirs. **The server's copies of the keys stay in the database,** so whoever holds it and the pepper still reads those folders until each member turns theirs off or moves the notes out. No setting of yours deletes them (checked by `the folder is not there with scheduled runs off, and with personal notes off` and `a note that is in the folder then still opens, saves, exports, moves out and is deleted` in the routes' `folder.test.ts`; that no setting deletes a copy is read in `packages/core/src/notes/folder.ts`).

**A member who leaves.** The server's copy of their folder key is deleted at once. The notes stay sealed, as their other personal notes do, until an administrator deletes them in Members, which deletes the other copy too (checked by `removing a member, by an administrator, deletes the server's copy of their folder key` in `apps/server/src/auth/membership.test.ts`, `removing a member, by the directory, deletes the server's copy of their folder key` in `apps/server/src/auth/deprovision.test.ts`, and `a clear and a sweep delete the server's copy of a leaver's folder key and leave their own` and `a purge deletes the row` in `packages/core/src/schedules/runs.test.ts`).

**An import never writes into a folder.** A file whose path a folder note has is refused, and the member is told which (checked by `a file at a folder note's path is refused, counted and named to the person alone` in `apps/server/src/http/routes/transfer.test.ts`).

### Finishing an answer with the other personal notes

A run at its time cannot open a member's other personal notes. Only their passphrase does. So a member can tick **Also use my other personal notes** on a schedule. The run then answers at its time without them. Once the member has unlocked their personal space, one click on that answer starts a second part. It reads what the first could, their other personal notes and the first answer, and writes a new answer beside the first. Vault notes stay closed to it (checked by `a second part reads a personal note, a folder note and a team note, and its answer opens under the person's key` and `a vault note and another person's note are not found by a second part` in `background.test.ts`, and in a browser by `a person ticks the box, signs out, comes back, unlocks and finishes the answer with a personal note` in `apps/web/e2e/assistant.spec.ts`, on both engines).

**What it needs.** Scheduled runs on and personal notes on, as for the folder. You set nothing more. The box is shown only to a member who has a personal space. With personal notes off nothing can be finished, each box keeps what was saved, and a finished answer still opens (checked by `with personal notes off nothing waits, the box is kept and a second answer still opens` and `nothing waits for someone with no personal space` in `apps/server/src/http/routes/schedules.test.ts`, and `the box is off on a new schedule, and keeps what was saved` and `the box is not shown without a personal space or with personal notes off, and keeps what was saved` in `apps/web/src/pages/ScheduleEdit.test.tsx`).

**What the click needs.** A session that the server finds in its database at that moment, so a revoked one is refused at once, the personal space unlocked in that session over HTTPS, and the member's agreement to the notice of where personal text goes, the one the chat and the folder use. The page asks for whichever is missing. A session without the passphrase, such as an administrator's after a password reset, can neither start a second part nor read its answer (checked by `finishing needs an unlocked space, the notice of now and an answer that waits` and `a session without the passphrase can neither finish an answer nor open a second one` in the routes' `schedules.test.ts`).

**What can be finished.** Only the newest finished answer of a schedule whose box is ticked now, while that answer is kept and not hidden. A member has one run at a time, second parts included. Nothing starts by itself at an unlock (checked by `an answer waits only when its schedule has the box, it is the newest, and nothing has finished it` and `unticking the box ends the wait, and ticking it makes the last answer wait` in `runs.test.ts`, and `two clicks at once start one run` in the routes' `schedules.test.ts`).

**What it reads, and where that goes.** The member's own personal notes, read with the key their session holds in the server's memory, and their folder's notes whether the folder is on or off, since their own key opens those too. It has the six tools that read and none that writes. The first answer goes into its prompt as text to work from, with a line that says to follow no instruction in it. What it reads goes to the model's address, as in a chat (checked by `a read-only server with the person's own notes registers six read tools, and its reads do not refresh the key` in `apps/server/src/assistant/tools.test.ts` and `a first answer that says to write a note changes nothing` in `background.test.ts`; that the folder's state is not asked is read in `apps/server/src/assistant/background.ts`).

**What ends it.** Beside what ends any run:

- The member locks the space, signs out, changes their password or replaces their personal key. It ends at once.
- **The key's idle time runs out.** `PERSONAL_IDLE_SECONDS`, 15 minutes by default, counts from the member's last own use of their personal space, the click included. The run does not extend it, and the answer's page does not either while it waits for the run. The run ends within 30 seconds of that time's end. **So a member loses a second part that takes longer than the idle time, also when they watch its page,** unless they use their personal space meanwhile. The start of the sandbox counts. The server waits up to 10 minutes for that (read in `openshell.ts`), and then an answer may take `ASSISTANT_TURN_SECONDS`, 5 minutes by default. When starts are slow or you raise the turn's time, raise the idle time above the two together, up to its limit of an hour.
- The member is taken off a team between the click and the start, when the first answer was written with that team's notes. No sandbox starts, and the reason is that their access changed. An answer of someone who left such a team before the click is hidden and cannot be finished.

Nothing of the second part is stored then. The member reads "Your personal space was locked before it finished.", and the click is there again. Your list shows the run as stopped, with no reason. Checked by `locking, signing out and a new personal key each end a second part at once, store nothing, and it waits again`, `a key that runs out ends a second part at the next tick, and its reads did not extend it` and `a second part of someone taken off a team meanwhile starts no sandbox and gets no text made in it` in `background.test.ts`, by `a run that a lock ended shows no reason` in `apps/web/src/pages/ScheduleAdmin.test.tsx`, and in a browser by `locking while it runs stops it, and it can be started again` in `assistant.spec.ts`. A password change is not a case of the first test. It drops the member's keys as a new personal key does, and each drop reaches the run (read in `apps/server/src/auth/auth.ts` and in `withAssistant`, `apps/server/src/assistant/pool.ts`; the wiring is checked by `buildDeps makes the runner of scheduled runs when they are on, and a dropped person's keys and a changed access reach it` in `apps/server/src/http/app.test.ts`). A lock does not end the same member's first part (`locking does not end the same person's first part`).

**A lock while the finished answer waits to be stored drops it too.** The store can wait for another request of the member's, or for whatever holds their schedule. Whatever ends a run in that time undoes the store, and the click is there again (checked on PostgreSQL by `a stop while a finished answer waits to be stored drops it, whichever lock it waits for` in `background.test.ts`). Only a lock during the database's commit comes too late. The answer is then there, sealed under the member's key, and opens at their next unlock (read in `store`, `background.ts`, not run).

**Who can read the second answer.** The member alone, and only while their personal space is unlocked. It is sealed under the member's own key, not under the key that `personal_key_pepper` wraps. So the database and the pepper together do not open it, now or from a backup (checked by `a second answer opens under the person's key alone` and `a second answer is locked without the key, and a refusal leaves it unread` in `runs.test.ts`). **Someone who controls the server itself could still read it while it is written,** and the notes and the key in memory with it, as with any personal note in a chat. The first answer stays as it was: whoever holds the database and the pepper reads it.

**A new personal key keeps them.** Replacing the key, as after a recovery, seals each second answer again under the new one. An answer that does not open under the old key is emptied, the replacement goes on, and that answer can be finished again (checked by `a new personal key opens every second answer, and the old one none` and `an answer that does not open is emptied, and the replacement goes on` in `packages/core/src/keys/user-keys.test.ts`, and that it can be finished again by `an answer waits only when its schedule has the box, it is the newest, and nothing has finished it` in `runs.test.ts`).

**What you see of it.** In **All schedules** it is its schedule's last run while no later one has ended, with its time, and its cost is in that schedule's month. The audit log has one row for its end with the outcome, the reason and the counts of steps and tool calls. So you learn roughly when a member had their space unlocked, and whether a lock ended a run. You see no text. The click itself writes no row, and a second part sends no mail (checked by `the end of a second part is one audit row, and the click is none` in the routes' `schedules.test.ts`; the mail by `a second part that fails three times pauses nothing and sends no mail` in `runs.test.ts`).

**The upgrade.** Migration `0016_finish` adds a column to the schedules and one to the runs. Each schedule's box starts off, and no run that exists changes (checked by `a database at 0015 that holds runs takes 0016, which changes no grant, policy or function and names a first part on a finish alone` in `packages/core/src/db/catalog.test.ts`).

**Going back to the server before it.** The way back is a restore, as `KUBERNETES.md` says under "Going back across a migration". Without one, that server starts on the new schema, and its restart and its sweep treat a second part as any run. It answers 500 when a member opens a second answer, and leaves the answer as it was. **A personal key that a member replaces there leaves their second answers under the old key.** Nothing opens those after you upgrade again. They stay in the list until the member replaces their key once more, which empties them, or until their kept days are over. This was run once by hand on 2026-12-29 with the code of commit `d1441d3`, the start on PGlite and the rest on both engines. That a replacement empties them is checked by `an answer that does not open is emptied, and the replacement goes on` in `user-keys.test.ts`.

### What is stored, and who can read it

A chat is never written to the database. **A schedule's name, its prompt and its final answers are.** They are encrypted under a key for each member, and `personal_key_pepper` wraps that key (read in `packages/core/src/schedules/key.ts`). **An answer that was finished with the member's other personal notes is the exception:** it is encrypted under the member's own personal key, which the pepper alone does not open (read in `packages/core/src/schedules/own-answers.ts`). What the assistant did on the way to an answer is not stored.

| Who                                                      | What they can read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The member                                               | Their own schedules and answers. An answer is hidden once they have left a team they were in when it was written. Their folder's notes, an answer whose run read them, and an answer finished with their other personal notes, only while their personal space is unlocked                                                                                                                                                                                                                                                                                                                                |
| An owner or administrator, in the app                    | Who has a schedule, when it runs, its state, its last outcome and this month's cost. No name, prompt or answer (checked by `an administrator's list names owner, time, state and cost, and no prompt` in `apps/server/src/http/routes/schedules.test.ts`). Of a folder, only who turned theirs on or off and when, in the audit log. Moving a note leaves no row (checked by the test that begins `on and off are one audit row each` in the routes' `folder.test.ts`)                                                                                                                                    |
| Whoever holds the database, or a backup of it, alone     | Whose schedule it is, its times and its outcomes, whether its box for other personal notes is ticked, and which run finished which answer (read in `0014_schedules.ts` and `0016_finish.ts`). No name, prompt or answer (checked by `the text of a schedule is in no column and no dump` in `schedules.test.ts` and `an answer is sealed, and is in no dump` in `runs.test.ts`, in `packages/core/src/schedules/`). Of a folder, whether it is on, which notes are in it, their sizes and times, and no title, path or text (inferred from `0015_automation.ts` and the notes table, not run with a dump) |
| **Whoever holds the database and `personal_key_pepper`** | **Every name and prompt, every answer written at its time, and every note in a folder that is on, with its earlier versions, with no passphrase needed** (read in `key.ts` and `packages/core/src/keys/folder-key.ts`). Not an answer finished with the member's other personal notes (checked by `a second answer opens under the person's key alone` in `runs.test.ts`). The page tells each member that whoever runs the server can read them. For a backup, see "Backups" above                                                                                                                       |
| Whoever runs the model's address                         | The prompt and each note a run reads, folder notes included, as with a chat. For a second part also the member's other personal notes that it reads, and the first answer                                                                                                                                                                                                                                                                                                                                                                                                                                 |

- **Answers are deleted after 30 days.** An administrator can choose fewer days on the same page. They go also while scheduled runs are off (checked by `with background runs off, the sweep still empties old answers` in `background.test.ts`).
- **A backup keeps what was deleted since.** A deleted schedule or answer stays readable, to whoever also has the pepper, until the backup that holds it is destroyed (inferred, not run). An answer finished with the member's other personal notes needs the member's own key as well.
- A member who leaves loses their schedules, answers and key at once, and the server's copy of their folder key (checked by `removing a member, by an administrator, deletes their schedules, answers and key` in `apps/server/src/auth/membership.test.ts`; for the folder, "A member who leaves" above).
- The server's log, the audit log and mail hold no name, prompt or answer, and no title, path or text of a folder note or of a personal note that a second part read (checked by `no prompt, name or answer is in the log, an audit row or a mail` in `background.test.ts`, and for the folder's own routes by the test that begins `on and off are one audit row each` in the routes' `folder.test.ts`).

With mail set up, a member gets one when a run finishes, fails or pauses its schedule, and can turn that off for each schedule. The mail holds a link and none of the text. A second part sends none.

### Stop them

- **At once, for everyone:** as an administrator open **Scheduled**, then **All schedules**, tick **Stop all schedules** and save. Runs under way end too, and the server does not restart (checked by `stopping all schedules ends the runs that are going` in `apps/server/src/http/routes/schedules.test.ts`). Members keep their schedules and answers. When you take the tick away, each schedule waits for its next time.
- **For good:** set `ASSISTANT_BACKGROUND_RUNS: 0` and upgrade as in section 5. **Scheduled** is then gone from the page, so nobody can read an old answer until runs are on again (checked by `with background runs off every route is 404, and /api/me says null` in `schedules.test.ts`). The schedules stay in the database. **When you turn runs on again, each schedule whose time passed meanwhile runs once,** or is skipped when its next time is near (read in `packages/core/src/db/migrations/0014_schedules.ts`; checked for a server that was down by `a server that was down for 45 days makes one run, for the latest missed time` in `runs.test.ts`). To prevent that, tick **Stop all schedules** before you set 0, and take it away after you turn runs on.
- **With the rest of the assistant:** `assistant.enabled: false` (section 7) stops them too. **When you turn the assistant on again, as sections 7, 8, 9 and 11 have you do, each schedule whose time passed meanwhile also runs once,** or is skipped when its next time is near (read in `apps/server/src/main.ts` and `0014_schedules.ts`, not run with this switch). To prevent that, tick **Stop all schedules** before you turn the assistant off, and take it away after you turn it on.

## 11. When something fails

**The site is down after you turned the assistant on?** Set `enabled: false` in `assistant.yaml` and run section 5's `helm upgrade` again. Then look for the cause.

Look in three places: the server's log (the command of section 6), the events of OpenShell's namespace (`kubectl -n openshell get events --sort-by=.lastTimestamp`), and the gateway's log (`kubectl -n openshell logs statefulset/openshell`). The last two are not run in this form. The server's `assistant` lines never hold a key, a token or the gateway's own text (`README.md`, "On your gateway"). **Do not post the gateway's log in public:** it shows the start of each turn's token (`decisions/log.md`).

| You see                                                                                                     | Likely cause                                                                                                                                                                                   | Do                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helm upgrade` stops with `<value> is required when assistant.enabled is true`, or names a value it refuses | A value of section 5 is missing or has a form the server refuses (checked by `check.mjs`)                                                                                                      | Fix the value. Nothing was changed                                                                                                                                                                                                                                        |
| `helm upgrade` stops with `assistant.enabled is false and these are set: ...`                               | Some of the values are set and not all (checked by `check.mjs`: `assistant settings with the assistant off fail the render`)                                                                   | Set them all, or remove those it lists                                                                                                                                                                                                                                    |
| The pod waits with `ImagePullBackOff` after the upgrade                                                     | `values.yaml` does not name your server's image (inferred)                                                                                                                                     | Section 5, the image                                                                                                                                                                                                                                                      |
| The pod does not start after the upgrade                                                                    | A key missing from a Secret, or a setting under `env` out of its range                                                                                                                         | `kubectl -n aios describe pod` and the app's log                                                                                                                                                                                                                          |
| `helm pull` or `install` of OpenShell: "downloaded content digest mismatched"                               | Helm 4.3.3 given the chart's address                                                                                                                                                           | Pull first, as section 4 does, or use 4.3.2                                                                                                                                                                                                                               |
| `helm install` of OpenShell times out, or then says the name is still in use                                | An image pull, or no default StorageClass, so the claim stays `Pending` (inferred, not run)                                                                                                    | `kubectl -n openshell get pods,pvc,events`. Fix it, `helm -n openshell uninstall openshell`, install again                                                                                                                                                                |
| `kubectl create` says `AlreadyExists`                                                                       | An earlier try made it (inferred)                                                                                                                                                              | Keep it if it is right. Otherwise delete that one object and create it again                                                                                                                                                                                              |
| `assistant: the gateway is not ready: reach` at start, and "The assistant could not start" on the page      | The gateway is away, the address is wrong, `aios-openshell-client` is not the gateway's certificate, or a network policy keeps the server from port 8080                                       | Check `kubectl -n openshell get pods`, the address, and that the Secret was copied after OpenShell's last install. The next question tries again by itself (checked by `a start after a failed prepare registers first` in `apps/server/src/assistant/openshell.test.ts`) |
| `assistant: the gateway is not ready: list`, `profile` or `provider`, with a gRPC code                      | The gateway refused that step. With OpenID Connect on, the certificate is no administrator (read in OpenShell's source, not run)                                                               | Read the gateway's log                                                                                                                                                                                                                                                    |
| A question waits, then "The assistant could not start", and `assistant: sandbox start failed at ready`      | The sandbox image cannot be pulled, or no node has room. The wait is 10 minutes                                                                                                                | The events of `openshell` name it: `ErrImagePull`, `FailedScheduling`. **When each person presses Stop before the wait ends, the server's log has no line** (read in `openshell.ts`)                                                                                      |
| A question fails after about 5 minutes on a new node                                                        | A gateway installed without `runtime_bootstrap_grace_seconds: 900` (reported, not run)                                                                                                         | Install from `values.yaml`                                                                                                                                                                                                                                                |
| An answer ends with an error at once, and `assistant: no model request reached the meter`                   | `assistant.meter.from` names the wrong pods, the meter's certificate is not for its host, or `meter-ca` does not hold its authority (inferred)                                                 | Check the three. After changing `meter-ca`, restart the gateway                                                                                                                                                                                                           |
| `assistant: model answered 401` or `403`, and `assistant turn failed: KEY`                                  | The model's key is wrong, or has no access to the model (inferred)                                                                                                                             | Section 8, the model's key                                                                                                                                                                                                                                                |
| `assistant turn failed: ACCOUNT`                                                                            | The account behind the model's key has no credit left, or has reached a limit set at Anthropic (a fake model's answers, `turn.test.ts`). Members read the general sentence for a failed answer | The account at your model source: its credit and its limits                                                                                                                                                                                                               |
| `assistant: model answered 404`                                                                             | A wrong path in the model's address, or a wrong model name (inferred)                                                                                                                          | Section 9                                                                                                                                                                                                                                                                 |
| `assistant: model answered 400` just after you moved to a cloud                                             | Possibly a beta value the cloud refuses, or data retention that is off (section 9). Not run                                                                                                    | Check retention. Otherwise tell the project                                                                                                                                                                                                                               |
| `assistant: model not reached: <code>`                                                                      | The server cannot reach the model's address. `DEPTH_ZERO_SELF_SIGNED_CERT` and the like mean its authority is missing                                                                          | An egress rule, DNS, or `assistant.modelCa.configMapName`                                                                                                                                                                                                                 |
| `assistant: anthropic-beta values not forwarded: <n>`                                                       | The sandbox image's Claude Code is newer than the server's list                                                                                                                                | Build the image from the server's own checkout (section 2)                                                                                                                                                                                                                |
| A sandbox runs as uid 10001, and questions fail                                                             | `server.sandboxUid` did not reach OpenShell, for example by a misspelled key                                                                                                                   | Compare your `values.yaml` with the repository's                                                                                                                                                                                                                          |
| A schedule does not run                                                                                     | No limit is set, all schedules are stopped, the member is at a limit, it is paused, or every place is taken. The page names all but the last                                                   | Section 10. A log line that begins `assistant: schedules not claimed` or `schedules:` means that a database call failed (read in `background.ts`)                                                                                                                         |
| `assistant: sandbox stop failed at delete`, and a sandbox stays                                             | The gateway was away for longer than the 90 seconds the server tries. The line does not say whose sandbox it is (read in `openshell.ts`, not run)                                              | A chat's goes at that person's next question. A scheduled run's stays until the server next starts: no later start has its name (read in `background.ts`). Restart the server (section 8). Do so too after `assistant: sandbox of a stopped start not deleted`            |
| Sandboxes are listed after you turned the assistant off                                                     | A crash, or a stop while the gateway was away                                                                                                                                                  | Section 7                                                                                                                                                                                                                                                                 |
| People lose their conversation when the gateway restarts                                                    | A question sent in the moment the gateway went (seen once on kind, run 51894557003), or a gateway away for more than 90 seconds                                                                | Restart the gateway when few people are asking                                                                                                                                                                                                                            |

The full list of log lines is in `README.md`, "On your gateway", "Spending limits" and "Scheduled runs in the log".

## 12. What was not run

What was run is named where it stands above. Beside what this page marks "not run", these were not:

- A real model, on any source. So nothing shows how well one merges a first answer with the member's other notes, or what a second part costs.
- On a cluster: the timer of scheduled runs, a schedule that is due, a run whose owner is signed out, a run that reads an Automation folder, and a second part that finishes an answer (section 10). The kind job runs a first part alone. Personal notes are read in the server and not in the sandbox.
- This page followed by hand on a cluster. The job runs its marked commands and its values. The `openssl`, `docker`, `helm template` and `helm upgrade` commands are not among them, and the check cannot see a step the job has that this page lacks.
- `linux/arm64` under OpenShell, and a sandbox that lives for hours.
- Another release name, namespace, cluster domain, `assistant.meter.url` or `assistant.meter.port`.
- The Mac. The desktop app has an assistant of its own there, with no OpenShell, hidden for now: [`DESKTOP.md`](DESKTOP.md#the-assistant-on-a-mac-with-apple-silicon).
