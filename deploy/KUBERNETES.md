# Installing the AIOS server on Kubernetes

This page is for an operator who installs the server on their own cluster with the Helm chart in `deploy/chart`. It covers the install, the Secrets, the client's address, upgrades and backups. The server's own rules are in [`README.md`](README.md). This page links to them and adds only what differs on a cluster.

**Nothing is published yet.** No tag `server-v0.1.0` exists, so the registry holds no image and no chart. Every command here that pulls from `ghcr.io` is marked "not run from the public registry". Until the first release, build the image from `deploy/Containerfile`, push it to a registry your cluster can pull from, and install the chart from a checkout. Section 4 shows both forms.

Each statement says how it is known:

- **checked in CI**: a named check of `deploy/chart/ci/install-test.sh`, run by job `install` of workflow `kubernetes` (`.github/workflows/kubernetes.yml`). The name is the text of the check's `ok:` line. Run 46890722427 printed every name used here. The cluster is kind v0.33.0 (its node image is `kindest/node:v1.37.0`, read in that run's log), with Helm v4.3.2, Traefik chart 42.3.1 with its default values, and `postgres:18`.
- **checked by `deploy/chart/check.mjs`**: a named check that renders the chart with no cluster, run by job `render` of the same workflow.
- **ran it**: a row of the research record, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, with its run number.
- **checked here**: a command run on a Mac on 2026-12-02 with Helm v4.3.2 and no cluster (`helm template`, `kubectl --dry-run=client`, both with `KUBECONFIG=/dev/null`).
- **read in** a file: read in the code, not run.
- **inferred from** a named document: read in someone else's documentation, not run.
- **from review**: said by a reviewer of the plan, not run.
- **not run**: nobody has checked it.

The examples use a release named `aios` in a namespace named `aios`. The chart then names its Deployment, Service, Ingress and NetworkPolicy `aios` (read in `deploy/chart/templates/_helpers.tpl`).

## 1. What you need

| What                                  | Checked with                                                              | Anything else                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kubernetes                            | v1.37.0, on kind (checked in CI)                                          | Any older version: not run. The chart sets no `kubeVersion` (read in `deploy/chart/Chart.yaml`), so Helm does not refuse an older cluster.                        |
| Helm                                  | v4.3.2 (checked in CI)                                                    | Helm 3: not run.                                                                                                                                                  |
| An ingress controller                 | Traefik v3.7.17, chart 42.3.1, default values (checked in CI)             | Any other controller: not run. Section 6 says what the server needs from one.                                                                                     |
| PostgreSQL 18                         | The image `postgres:18` (checked in CI)                                   | Any older version, and any managed service: not run.                                                                                                              |
| A network that enforces NetworkPolicy | kind's (checked in CI: `the app cannot be reached around the controller`) | On a network that does not enforce it, a NetworkPolicy has no effect (inferred from Kubernetes' "Network Policies" page). Section 6 says what that exposes.       |
| A node architecture                   | `linux/amd64` (checked in CI)                                             | `linux/arm64`: the image started under emulation and stopped at its missing configuration, as it should (ran it: run 46905096729). It is not tested on a cluster. |

The pod runs in a namespace that enforces the `restricted` Pod Security Standard (checked in CI: `helm install --wait exits 0 and the pod is Ready`, in a namespace the script labels `pod-security.kubernetes.io/enforce=restricted`).

## 2. The database

The chart creates no database. You bring PostgreSQL 18 and make three roles, the database `aios` and the schema `auth` in it before the first install.

**Your own PostgreSQL 18.** A superuser runs lines 9 to 17 of `deploy/initdb/roles.sh`, with your passwords. Section 3 makes the three password files. From the folder that holds them, and from a checkout of this repository:

```sh
{
  printf '%s\n' \
    '\set owner_pw `cat aios_owner_password`' \
    '\set auth_pw `cat aios_auth_password`' \
    '\set app_pw `cat aios_app_password`'
  sed -n '9,17p' <checkout>/deploy/initdb/roles.sh
} > roles.sql
psql -v ON_ERROR_STOP=1 -h <host> -U <superuser> -d postgres -f roles.sql
```

- The first command was checked here: `roles.sql` holds the three `\set` lines and the nine lines of the script. The `psql` command was not run. The script itself, with the same statements, runs in CI against `postgres:18` (checked in CI: `the database roles exist`).
- `psql` reads each password from its file, so none is on a command line (read in `deploy/initdb/roles.sh`).
- Why a superuser:
  - `aios_owner` is created with `BYPASSRLS`, and "only superuser roles or roles with `BYPASSRLS` can specify `BYPASSRLS`" (inferred from PostgreSQL 18's `CREATE ROLE` page).
  - The schema `auth` must be owned by `aios_auth`, and `aios_owner` may not create a schema owned by another role (read in `deploy/initdb/roles.sh`).
- What each role may do is in the table of roles in [`README.md`, "What runs"](README.md#what-runs).
- A managed PostgreSQL service whose administrator is not a superuser: not run.
- A TLS connection to the database (for example `sslmode` in the URL): not run.

CloudNativePG: not run. What the database must hold is in `deploy/initdb/roles.sh`.

**Keep statement logging off** (`log_statement`, `log_min_duration_statement`). Search terms reach the database as query parameters. See the last rule of [`README.md`, "If you put your own proxy in front"](README.md#if-you-put-your-own-proxy-in-front).

## 3. The three Secrets

The chart creates no Secret (checked by `deploy/chart/check.mjs`: `no render holds a Secret`, `no template can generate a value`). You create three and give the chart their names.

| Value in the chart | Example name  | Keys                                                    | Mounted in                              |
| ------------------ | ------------- | ------------------------------------------------------- | --------------------------------------- |
| `secrets.app`      | `aios-app`    | `app_database_url`, `auth_database_url`, `auth_secrets` | the server and the migration            |
| `secrets.pepper`   | `aios-pepper` | `personal_key_pepper`                                   | the server only                         |
| `secrets.owner`    | `aios-owner`  | `owner_database_url`                                    | the migration only (the init container) |

**The chart never makes the pepper. You make it once, before the first install. A lost pepper loses every personal space for good: nobody can recover it, the administrator included. Store a copy offline, away from the database's backups, before the first person signs in. Never replace it.**

How that is known: [`README.md`, "Backups"](README.md#backups) and ["Restore"](README.md#restore), where a replaced pepper was checked on the compose stack. A wrong pepper looks the same as a lost one until the right one is back.

### Make the values

Run this once, on a machine you trust, in an empty folder. Every command here was checked here with throwaway values.

```sh
umask 077
for role in aios_owner aios_auth aios_app; do
  printf '%s' "$(openssl rand -hex 24)" > "${role}_password"
done
printf '%s' "$(openssl rand -base64 32)" > personal_key_pepper
printf '1:%s' "$(openssl rand -base64 32)" > auth_secrets

db=<host>:5432
printf 'postgres://aios_owner:%s@%s/aios' "$(cat aios_owner_password)" "$db" > owner_database_url
printf 'postgres://aios_auth:%s@%s/aios' "$(cat aios_auth_password)" "$db" > auth_database_url
printf 'postgres://aios_app:%s@%s/aios' "$(cat aios_app_password)" "$db" > app_database_url
```

- The pepper must be 32 bytes in base64 (read in `packages/core/src/config/config.ts`). `openssl rand -base64 32` gives that (checked here: the file decodes to 32 bytes).
- `auth_secrets` is `<version>:<secret>`. See `BETTER_AUTH_SECRETS` in [`README.md`, "Configuration"](README.md#configuration) for rotation.
- Use hex passwords, as above, or percent-encode them. The characters `@ : / # ?` in a password break a hand-written URL (inferred from RFC 3986; CI uses hex for this reason, read in `deploy/chart/ci/install-test.sh`).
- The files are mode `0600` (checked here). Run section 2 now, from this folder, to make the roles.

### Create the Secrets

```sh
kubectl create namespace aios
kubectl -n aios create secret generic aios-app \
  --from-file=app_database_url --from-file=auth_database_url --from-file=auth_secrets
kubectl -n aios create secret generic aios-pepper --from-file=personal_key_pepper
kubectl -n aios create secret generic aios-owner --from-file=owner_database_url
```

- Checked here with `--dry-run=client -o yaml`: each command printed a Secret with exactly the keys in the table. Against a cluster, CI makes its Secrets the same way, with `--from-file` (read in `deploy/chart/ci/install-test.sh`).
- Then copy `personal_key_pepper` and `auth_secrets` to offline storage, and remove this folder from the machine.
- Use three Secrets, not one. Separate Secrets can be backed up apart (section 8) and given different access rules.
- Each volume mounts only its own keys (read in `deploy/chart/templates/deployment.yaml`, the `items` of each volume). So:
  - A key you add to a Secret does not reach the pod.
  - A key missing from a Secret fails the pod at start (inferred from Kubernetes' "Secrets" page: a pod that names a missing key "fails during startup"; not run).
  - Naming one Secret for all three values still keeps the owner URL out of the server's container and the pepper out of the migration's (checked by `deploy/chart/check.mjs`: `one Secret for everything still keeps the owner URL and the pepper apart`).
- Where the values end up (checked in CI: `the app holds no owner URL`, `the app holds the pepper and the migration did not`).
- Secrets reach the server as files, never as environment values (checked by `deploy/chart/check.mjs`: `secrets arrive as files`).

### What can lose or leak the pepper

- **Deleting the namespace deletes the pepper with it.** Deleting a namespace "deletes everything under the namespace" (inferred from Kubernetes' "Namespaces Walkthrough" task page; not run). `helm uninstall` does not delete your Secrets (checked in CI: `uninstall leaves the operator's Secrets`).
- **Mark the pepper's Secret immutable**, so an edit cannot swap it at the next restart:

  ```sh
  kubectl -n aios patch secret aios-pepper -p '{"immutable":true}'
  ```

  Checked here with `kubectl patch --local` on the Secret's YAML: the result holds `immutable: true`. Not run on a cluster. An immutable Secret cannot be made mutable again, only deleted and created again (inferred from Kubernetes' "Secrets" page).

- **Who can read it.**
  - Anyone with `get secrets` in the namespace reads the pepper and the owner URL. So does anyone who may create a pod in the namespace, a Deployment included (inferred from Kubernetes' "Secrets" page).
  - Anyone holding an etcd snapshot reads them too, unless the cluster encrypts Secrets at rest: by default they are "stored unencrypted" in etcd (inferred from the same page). An etcd snapshot kept beside a database backup is the case the pepper exists to prevent.
- **`exec` is control of the server.** Anyone who can `exec` into the pod, or attach an ephemeral container to it, controls the server and can read the keys of the spaces that are unlocked (from review; see "Who can read what" in [`README.md`, "Limits"](README.md#limits)). Grant `pods/exec` in this namespace as you would grant the database's superuser.

### Optional Secrets

| Value in the chart  | Keys                                                | Also set                       | See                                                       |
| ------------------- | --------------------------------------------------- | ------------------------------ | --------------------------------------------------------- |
| `secrets.bootstrap` | `bootstrap_admin_email`, `bootstrap_admin_password` |                                | Section 5                                                 |
| `secrets.oidc`      | `auth_oidc_providers`                               |                                | [`README.md`, "Single sign-on"](README.md#single-sign-on) |
| `secrets.smtp`      | `smtp_url`                                          | `env.SMTP_FROM`, a plain value | [`README.md`, "Mail"](README.md#mail)                     |

- The keys are read in `deploy/chart/values.yaml` and `deploy/chart/templates/deployment.yaml`.
- An optional Secret reaches both containers, because the migration checks the same settings as the server (checked by `deploy/chart/check.mjs`: `an optional Secret reaches both containers`).
- `smtp_url` without `env.SMTP_FROM`, or the reverse, stops both containers at start: the two are set together or not at all (read in `packages/core/src/config/config.ts`; not run on a cluster).
- `env.AUTH_PASSWORD_LOGIN=false` needs `secrets.oidc`: with no sign-in method both containers stop at start (read in `packages/core/src/config/config.ts`; not run on a cluster).
- None of the three was installed on a cluster. The render with all three was checked here.

## 4. Install

A values file, `values.yaml`:

```yaml
publicUrl: https://aios.example.com

secrets:
  app: aios-app
  pepper: aios-pepper
  owner: aios-owner

ingress:
  className: traefik

networkPolicy:
  ingressNamespace: traefik
```

Once a release is published, install the chart from the registry:

```sh
helm install aios oci://ghcr.io/jrmatherly/ai-os-multiuser/charts/aios --version 0.1.0 \
  -n aios -f values.yaml --wait --timeout 5m
```

Not run from the public registry: the first release has not been tagged. The path is read in `.github/workflows/server-release.yml`. Whether the registry serves the chart and the image to a cluster with no sign-in is not run either. If it does not, sign in with `helm registry login ghcr.io` and set `imagePullSecrets`.

Until then, from a checkout, with an image you built from `deploy/Containerfile` and pushed to your own registry:

```sh
helm install aios deploy/chart -n aios -f values.yaml \
  --set image.repository=<your registry>/aios --set image.tag=<your tag> \
  --wait --timeout 5m
```

This is the form CI runs, with its own image and values (checked in CI: `helm install --wait exits 0 and the pod is Ready`). Rendering this page's `values.yaml` with `helm template` gave a NetworkPolicy, a Service, a Deployment and an Ingress (checked here).

`ingress.className` is your controller's class. Empty uses the cluster's default class (read in `deploy/chart/values.yaml`). `networkPolicy.ingressNamespace` is the namespace your controller's pods run in.

- **Always pass `--wait`.** Without it Helm 4 does not wait for the pod to be ready: its default is `hookOnly` (checked here: `helm install --help`). With it Helm returned only once the pod was Ready (ran it: run 46810363212).
- **A bare install fails at render** until you name the controller. One of these is required (checked by `deploy/chart/check.mjs`: `a policy with no source is refused`; checked here):
  - `networkPolicy.ingressNamespace`: the controller's namespace.
  - `networkPolicy.from`: raw NetworkPolicy peers.
  - `networkPolicy.enabled=false`: no policy.

  Section 6 says what each admits.

- **A missing Secret name fails at render** with a message that names the value, for example `secrets.pepper is required: the name of a Secret you created` (checked by `deploy/chart/check.mjs`: `a missing value fails the render and names itself`; checked here).
- **`publicUrl`** (each line checked here, and by `deploy/chart/check.mjs`: `an http publicUrl is refused off localhost`, `a publicUrl with no host is refused`, `an address as host is refused with an Ingress`):
  - It must be `https://<name>`. `http` is refused except on `localhost`, `127.0.0.1` and `[::1]`.
  - With no scheme, as in `aios.example.com`, the render fails with "publicUrl has no host".
  - An IP address as host fails the render while the Ingress is on. Use a name, or set `ingress.enabled=false`.
  - A path in it is ignored by the Ingress, which serves `/` (checked here with `https://aios.example.com/notes`). The server itself was not run with a path.
- **Plain settings** go under `env`. The chart accepts only `AUTH_PASSWORD_LOGIN`, `AUTH_DESKTOP_SIGN_IN`, `AUTH_OAUTH_CLIENT_HOSTS`, `AUTH_OAUTH_CLIENTS`, `PERSONAL_IDLE_SECONDS` and `SMTP_FROM`, and refuses any other name (checked by `deploy/chart/check.mjs`: `an unknown env name is refused`). Their meaning is in [`README.md`, "Configuration"](README.md#configuration).
  - Put them in the values file. On the command line use `--set-string`, which passes the value as text. `--set` splits a value at each comma: `--set env.AUTH_OAUTH_CLIENT_HOSTS=claude.ai,example.com` failed with `key "com" has no value`, and `--set-string 'env.AUTH_OAUTH_CLIENT_HOSTS=claude.ai\,example.com'` rendered the whole value (checked here).
- **`podAnnotations` and `nodeSelector` values must be strings.** `--set podAnnotations.restarted=1` is refused with "got number, want string". Use `--set-string` (checked here; checked by `deploy/chart/check.mjs`: `a map value that is not a string is refused`).
- **`replicas` is not a value.** The chart runs one pod and refuses the key (checked by `deploy/chart/check.mjs`: `replicas is refused`, `one replica, recreated`). See section 9.
- **To pin the image**, set `image.digest` to its `sha256:` digest. It is used in place of the tag (checked by `deploy/chart/check.mjs`: `the image follows appVersion, and a digest wins`). A tag in the registry can be overwritten by anyone who may push there (read in `.github/workflows/server-release.yml`).

### Verify the image

The release workflow attests the image it pushes, and only a pushed tag `server-v<version>` publishes (read in `.github/workflows/server-release.yml`). To check an image came from that workflow:

```sh
gh attestation verify oci://ghcr.io/jrmatherly/ai-os-multiuser/server:0.1.0 \
  --repo jrmatherly/AI-OS-MultiUser \
  --signer-workflow jrmatherly/AI-OS-MultiUser/.github/workflows/server-release.yml
```

Not run from the public registry: the first release has not been tagged. The flags are the ones the workflow itself uses to check an image already in the registry, and that step is not run either. Whether the command works with no GitHub sign-in is not run. The chart is not attested (read in the same workflow).

## 5. The first administrator

There are two ways, as in [`README.md`, "Finish setup"](README.md#finish-setup).

**With the token.** The server logs a one-time token when it starts. Read it, open `<publicUrl>/setup`, and create the administrator:

```sh
kubectl -n aios logs deploy/aios -c app | grep 'one-time token'
```

- The command is the one the chart prints after an install (read in `deploy/chart/templates/NOTES.txt`). Not run on a cluster: CI's checks do not finish setup.
- A token lasts one hour. Until setup is done, each start logs a new token and voids the last (read in `apps/server/src/auth/bootstrap.ts`). When it has expired, restart for a new one:

  ```sh
  kubectl -n aios rollout restart deploy/aios
  ```

- **Who can read it:** anyone with `pods/log` in the namespace, and whatever collects the cluster's logs. A log collector keeps the line after the pod is gone (from review). So finish setup soon, and treat the collected logs of that hour as holding a credential until setup is done. After setup the token opens nothing, and no later start logs one (read in `apps/server/src/auth/bootstrap.ts`).

**From a Secret.** Before the first install:

```sh
kubectl -n aios create secret generic aios-bootstrap \
  --from-file=bootstrap_admin_email --from-file=bootstrap_admin_password
```

Set `secrets.bootstrap: aios-bootstrap`. The server creates the administrator when it starts and logs no token. That administrator must choose a new password at first sign-in. The password must be 12 to 128 characters. See "Finish setup" for how each is known. Not run on a cluster.

Afterwards, clear `secrets.bootstrap`, upgrade, and delete the Secret. While it is still set, each start logs a warning (read in `apps/server/src/auth/bootstrap.ts`). The upgrade restarts the pod, which locks every personal space (section 7).

## 6. The client's address

The server limits sign-in attempts per client address. It reads that address from the header named by `clientAddress.header`, which is `x-forwarded-for` by default (read in `deploy/chart/values.yaml`). The background is in [`README.md`, "Client addresses"](README.md#client-addresses), under `CLIENT_IP_TRUSTED_PROXIES`.

Find your case:

| What sits in front of the server                                                                 | Set                                                                                                                                          | How it is known                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A controller that replaces the header with the one address it saw. Traefik does this by default. | Leave `clientAddress.trustedProxies` empty.                                                                                                  | Ran it (run 46810363212): Traefik dropped the sender's `X-Forwarded-For`, `X-Real-IP` and `X-Forwarded-Proto`, and sent the sender's own address alone and `http`. Checked in CI: `a forged address does not become the rate-limit key`.               |
| A controller that appends to what the client sent, with nothing in front of it.                  | Set the controller to replace the header. Or set `clientAddress.header` to a header the controller overwrites. Leave `trustedProxies` empty. | Not run with any controller. Left alone, the header holds two values and the server takes no address from it, so every client shares one limit (see `CLIENT_IP_TRUSTED_PROXIES` in "Client addresses").                                                |
| A load balancer in front of the controller, and the controller appends the balancer's address.   | List the balancer's addresses in `clientAddress.trustedProxies`. Tell the controller to trust the balancer too.                              | Ran it (run 46810363212) for Traefik's side: with `forwardedHeaders.trustedIPs` naming the sender, Traefik appended the sender's address to the list it was sent and passed `X-Real-IP` through. The server behind such a chain on a cluster: not run. |

Every controller but Traefik: not run.

**Two rules for `trustedProxies`.**

1. **The controller's own address is never in the header.** The last proxy is the connection's source, not an entry. So do not list the controller, or the pod range it runs in. List only proxies in front of it.
2. **A range must never hold clients or pods.** Anyone inside it can pick their address, or loses theirs.

The examples were run against Better Auth 1.7.29's own address parser, with no cluster (ran it: the research record, "Kubernetes plan: what its author checked" and the review under it):

| `X-Forwarded-For` as it arrives      | `trustedProxies` | The address the server takes | Why                                                                       |
| ------------------------------------ | ---------------- | ---------------------------- | ------------------------------------------------------------------------- |
| `192.0.2.1, 203.0.113.9`             | empty            | none                         | Two values and no proxy to believe.                                       |
| `192.0.2.1, 203.0.113.9`             | `10.42.0.0/16`   | `203.0.113.9`                | The rightmost entry that is not a trusted proxy.                          |
| `192.0.2.1, 10.42.0.9, 10.42.0.7`    | `10.42.0.0/16`   | `192.0.2.1`                  | Every hop to the right is trusted, so the client's own value is believed. |
| one address inside the trusted range | that range       | none                         | The range covers the client itself.                                       |

A client with no address shares one limit with every such client.

**Setting the list.**

- In a values file:

  ```yaml
  clientAddress:
    trustedProxies:
      - 203.0.113.0/24
  ```

- The chart refuses an entry that is not an address or a range, a host name included (checked by `deploy/chart/check.mjs`: `a trusted proxy that is not a range is refused`; checked here).
- `--set clientAddress.trustedProxies={}` does not clear the list. It gives a list holding one empty string, which the chart refuses. To clear it use a values file, or `--set-json 'clientAddress.trustedProxies=[]'` (both checked here).
- The server itself refuses at start what the chart's pattern lets through: an entry that is not an address or range, an address with a zone such as `fe80::1%eth0`, and an IPv4-mapped IPv6 address with a prefix above 32 (read in `packages/core/src/config/config.ts`, `isAddressOrRange`; see "Client addresses" for the tests).

**A Service in front of the controller can hide every client.** With `externalTrafficPolicy: Cluster`, a node replaces the packet's source address with its own before the controller sees it, so every client arrives as a node (inferred from Kubernetes' tutorial "Using Source IP"; not run). No setting of this chart recovers the address then. Change the Service, or use a balancer that passes the address on.

### TLS

The chart's Ingress carries TLS only when you name a Secret. One complete example, with cert-manager:

```yaml
ingress:
  className: traefik
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt
  tlsSecretName: aios-tls
```

- Checked here: the Ingress renders with the annotation and a `tls` entry for `aios.example.com` and `aios-tls`. Also checked by `deploy/chart/check.mjs`: `TLS names the given Secret`.
- cert-manager stores the certificate in the Secret that `tls` names, for the issuer the annotation names (inferred from cert-manager's "Annotated Ingress resource" page). Not run: no check used a certificate or a TLS entry point.
- With `tlsSecretName` empty the Ingress has no `tls` key, and TLS is left to the controller (read in `deploy/chart/templates/ingress.yaml`).
- **Plain HTTP must redirect to HTTPS at the controller.** The personal space refuses a request that arrived over plain HTTP (see the first rule of [`README.md`, "If you put your own proxy in front"](README.md#if-you-put-your-own-proxy-in-front)). How to redirect depends on the controller: not run.
- A client cannot pass plain HTTP off as HTTPS through Traefik's defaults (checked in CI: `plain HTTP is not passed off as HTTPS`).

### The network policy

The server trusts the client-address header and `X-Forwarded-Proto` as they arrive. So only the controller may reach its port, 8787. The chart's NetworkPolicy admits one source, which you name:

| Your controller                                               | Set                                                                 | How it is known                                                                                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs as pods in its own namespace                             | `networkPolicy.ingressNamespace: <that namespace>`                  | Checked in CI: `the app cannot be reached around the controller`. A pod in another namespace timed out, and a pod in the controller's namespace got an answer.   |
| Runs on the host network                                      | `networkPolicy.from` with an `ipBlock` for the nodes' addresses     | Not run. Most network plugins treat such a pod's traffic as the node's (inferred from Kubernetes' "Network Policies" page, which calls the behaviour undefined). |
| A load balancer reaches pods directly, with no controller pod | `networkPolicy.from` with an `ipBlock` for the balancer's addresses | Not run. Whether the policy sees the balancer's address or a rewritten one depends on the network plugin and the cloud (inferred from the same page).            |

For example:

```yaml
networkPolicy:
  from:
    - ipBlock:
        cidr: 192.0.2.0/24
```

- **`ingressNamespace` admits every pod in that namespace**, not only the controller's (read in `deploy/chart/templates/networkpolicy.yaml`). Keep other workloads out of it.
- **A raw peer is admitted as written.** An empty selector (`namespaceSelector: {}` or `podSelector: {}`), or an `ipBlock` that covers the pod range, admits every pod. Any of them can then claim HTTPS and any client address (read in `deploy/chart/values.yaml` and `networkpolicy.yaml`; checked by `deploy/chart/check.mjs`: `raw peers replace the namespace`).
- **`networkPolicy.enabled=false`**, or a network that does not enforce policies, leaves port 8787 open to every pod in the cluster, with the same result.
- The pod's own node always reaches it, whatever the policy says (inferred from Kubernetes' "Network Policies" page). The kubelet's probes still passed under the policy (ran it: run 46810363212).
- The policy has no egress rule, so the server reaches a database anywhere (checked by `deploy/chart/check.mjs`: `only the ingress namespace reaches the app`).

### Rules for any controller

The controller stands where Caddy stands in the compose stack. It must meet the rules in [`README.md`, "If you put your own proxy in front"](README.md#if-you-put-your-own-proxy-in-front), under "A proxy that replaces Caddy":

- Overwrite `X-Forwarded-Proto` with what it served. Never append to it.
- Allow request bodies of 50 MiB on `/api/import`, and 8 MiB on the other `/api/` paths and `/mcp`.
- Allow a read timeout of 120 seconds on `/api/import` and `/api/export`.
- Log no request body for the paths listed there.

Traefik's defaults were checked in CI for the address and for `X-Forwarded-Proto` only. Its body limits, timeouts and access log: not run.

## 7. Upgrade

1. Back up first (section 8).
2. Upgrade, with the same values file:

   ```sh
   helm upgrade aios oci://ghcr.io/jrmatherly/ai-os-multiuser/charts/aios --version <new version> \
     -n aios -f values.yaml --wait --timeout 5m
   ```

   Not run from the public registry: the first release has not been tagged. From a checkout, name `deploy/chart` and your image, as in section 4. That form is what CI runs (checked in CI: `an upgrade replaces the pod and passes`).

What happens:

- **The site is down while it upgrades.** The old pod stops before the new one's init container migrates, so no old server runs against a new schema (read in `deploy/chart/templates/deployment.yaml`: one replica, `Recreate`; ran it: run 46810363212, where no sample showed the old server beside the new pod). It is down for as long as the migrations take.
- **Every personal space locks.** The new pod is a new process. People unlock again with their passphrase (see "Locking" in [`README.md`, "Limits"](README.md#limits)).
- **A failed upgrade is an outage until you fix it.** The old pod is gone before the new init container runs. If the migration fails, no server runs at all (checked in CI: `a failed migration fails the upgrade and says nothing secret`, which sees no running `app` container).
  - `helm upgrade --wait` exits non-zero when its timeout ends (checked in CI, the same check).
  - The cause is in the init container's log, which held no password and no database URL in that check:

    ```sh
    kubectl -n aios logs deploy/aios -c migrate
    ```

    CI reads the same log by the pod's name (read in `deploy/chart/ci/install-test.sh`). The `deploy/aios` form was not run.

  - Helm's timeout ends Helm's wait, not the pod. The pod went on retrying after Helm gave up (ran it: run 46810363212). Give `--timeout` more than your migration needs.
  - After the cause is fixed, delete the pod. In the check, a new pod was Ready within 60 seconds of the right Secret going back (read in `deploy/chart/ci/install-test.sh`, part of the same check).
  - Or restore the backup (section 8).
- **Going back across a migration is a restore, not `helm rollback`.** Nothing undoes a schema change: a migration has only a forward step (read in `packages/core/src/db/migrate.ts`). And the old code reports ready on a newer schema, because `/readyz` asks only whether the database records the last migration that code knows (read in `apps/server/src/http/routes/health.ts`). So a rollback would look healthy while old code runs on a schema it was never run against. Not run.
- **Do not use `--rollback-on-failure` on an upgrade that carries a migration**, for the same reason: it rolls back to the previous release on failure (checked here: `helm upgrade --help`). Not run.
- A migration that is stopped part-way is safe to run again. Each migration is one transaction, and the init container exits at once on `SIGTERM` (read in `packages/core/src/db/migrate.ts` and `apps/server/src/migrate-all.ts`; checked in CI: `a pod deleted while migrating goes within 30 seconds`).

## 8. Backups

Back up two things, and keep them apart:

1. **The database.** A dump made as a superuser, which reads both schemas: `aios_owner` cannot read the schema `auth`. Or your own backup tool. What the dump holds and what it does not is in [`README.md`, "Backups"](README.md#backups). The `pg_dump` there was checked on the compose stack. A dump from a cluster: not run.
2. **The pepper and the auth secrets**, offline, away from the database's backups. Section 3 has you copy them before the first install.

**A cluster backup tool that captures Secrets puts the pepper beside the database.** That is the case the pepper exists to prevent: whoever holds both can guess passphrases against the stored keys offline (read in the research record, "Threat model"). Velero is the example. It includes every object by default, Secrets too (inferred from Velero's "Resource filtering" page). Exclude the pepper's Secret:

```sh
kubectl -n aios label secret aios-pepper velero.io/exclude-from-backup=true
```

- The label and its effect are inferred from the same Velero page. Checked here with `kubectl label --local`: the Secret gets the label. Not run on a cluster, and not run with Velero.
- An etcd snapshot holds the pepper too (section 3).
- The same goes for `aios-app` if you want sessions and stored provider tokens kept out of that backup. What each lost secret costs is in the table of [`README.md`, "Backups"](README.md#backups).

**Test a restore.** A restore on a cluster was not run. The steps that were checked are the compose stack's, in [`README.md`, "Restore"](README.md#restore). On a cluster they come to this (inferred from those steps, not run):

1. `helm uninstall aios -n aios`. Your Secrets stay (checked in CI: `uninstall leaves the operator's Secrets`).
2. Make a new, empty database with section 2.
3. Load the dump as "Restore" says: drop the empty schema `auth` first, in one transaction with the load.
4. Put back the same pepper and auth secrets, if they are gone. A database restored with another pepper loses every personal space for good.
5. Install again (section 4). The server logs no token, because setup is in the dump.

## 9. Limits

The server's limits are in [`README.md`, "Limits"](README.md#limits). These are the ones a cluster changes or adds.

- **One replica.** The chart runs one pod and replaces it by `Recreate`, never two at once (checked by `deploy/chart/check.mjs`: `one replica, recreated`, `replicas is refused`). `kubectl scale` to two goes around the chart, and breaks three things (inferred from "One replica" in "Limits"; not run):
  - Two unlock stores. A person unlocks in one pod and the next request reaches the other, which holds no key.
  - The key-material limit is kept per process, so it doubles.
  - Two servers starting together before setup could both run bootstrap (read in `apps/server/src/auth/bootstrap.ts`).
- **Every restart locks every personal space.** That means every upgrade, every node drain, every deleted pod, and every change to the values that changes the pod. A deleted pod stops within its grace period and its successor comes back (checked in CI: `a deleted pod stops in time and comes back`).
- **No PodDisruptionBudget.** The chart has none (read in `deploy/chart/templates/`). With one pod, a budget that keeps one available would refuse every node drain. Kubernetes' own advice for a single instance is to use no budget and accept the downtime (inferred from Kubernetes' "Specifying a Disruption Budget for your Application" page).
- **A changed Secret takes effect at the next pod start.** The server reads each file once, when it starts (read in `packages/core/src/config/env.ts`). Changing a Secret starts no new pod: a Deployment rolls only when its pod template changes (from review: the research record, "Kubernetes plan: review"). Restart with `kubectl -n aios rollout restart deploy/aios`, which locks every space.
- **Core dumps are off**, through the process's own limit (checked in CI: `core dumps are off and node is process 1`). A dump would hold the keys of unlocked spaces. On a node whose `core_pattern` pipes to a handler, the kernel hands a dump to the handler whatever the limit, so check your nodes if that matters (from review, not run).
- **Memory.** The chart requests 100m of CPU and 256Mi of memory and sets no limit (read in `deploy/chart/values.yaml`). An import can take about 300 MiB (see "Imports" in "Limits"). Set `resources` for your own load. No limit was run.
- **The pod's file system.** The root is read-only and `/tmp` is in memory, 64Mi at most (checked in CI: `the root is read-only and /tmp is not`; the size is read in `deploy/chart/templates/deployment.yaml`).
- **Readiness.** `/readyz` can hang when the database stalls (see "Readiness" in "Limits"). The chart's readiness probe has its own 6-second timeout (checked by `deploy/chart/check.mjs`: `the three probes`). The liveness probe calls `/healthz`, which answers whenever the process serves, so a database outage restarts no pod and locks no space (read in `deploy/chart/templates/deployment.yaml` and `apps/server/src/http/routes/health.ts`; not run).

## 10. Gateway API

Not run. The chart has no Gateway API template. To use a Gateway, set `ingress.enabled=false` and add your own `HTTPRoute` to the chart's Service, `aios` on port 80 (read in `deploy/chart/templates/service.yaml`):

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: aios
  namespace: aios
spec:
  parentRefs:
    - name: <your Gateway>
      namespace: <its namespace>
  hostnames:
    - aios.example.com
  rules:
    - backendRefs:
        - name: aios
          port: 80
```

- The shape is inferred from Kubernetes' "Gateway API" page. Nothing here was applied to a cluster.
- With `ingress.enabled=false` the chart renders no Ingress (checked by `deploy/chart/check.mjs`: `no Ingress when it is turned off`).
- Everything in section 6 still applies to the Gateway's proxy: the client's address, `X-Forwarded-Proto`, TLS, and the network policy, which must admit the Gateway's pods and nothing else.

## 11. What was run, and what was not

**Run.** Job `install` of workflow `kubernetes` runs these checks on kind, behind Traefik. Each name is the check's `ok:` line in `deploy/chart/ci/install-test.sh`:

1. `the database roles exist` (the fixture's set-up, before the install)
2. `helm install --wait exits 0 and the pod is Ready`
3. `the three probe paths answer inside the pod`
4. `the app runs as uid 1000`
5. `the root is read-only and /tmp is not`
6. `core dumps are off and node is process 1`
7. `the app holds no owner URL`
8. `the app holds the pepper and the migration did not`
9. `aios_app holds exactly its grants`
10. `the sign-in page and the security header arrive through the controller`
11. `a forged address does not become the rate-limit key`
12. `plain HTTP is not passed off as HTTPS`
13. `the app cannot be reached around the controller`
14. `an upgrade replaces the pod and passes`
15. `a deleted pod stops in time and comes back`
16. `a pod deleted while migrating goes within 30 seconds`
17. `a failed migration fails the upgrade and says nothing secret`
18. `uninstall leaves the operator's Secrets`

Job `render` runs `deploy/chart/check.mjs`, which renders the chart with no cluster. The release workflow runs both again on the image it is about to publish (read in `.github/workflows/server-release.yml`).

**Not run.**

- Any pull from the public registry: the first release has not been tagged.
- Any cluster but kind, and any managed Kubernetes.
- Any Kubernetes version but v1.37.0, and Helm 3.
- Any controller but Traefik, and Traefik with anything but its default values on its plain-HTTP entry point.
- A real TLS certificate, a TLS entry point, cert-manager, and a redirect from HTTP.
- The Gateway API.
- `linux/arm64` on a cluster.
- A load balancer in front of the controller, and a controller on the host network.
- A network that does not enforce NetworkPolicy.
- Argo CD and Flux.
- Finishing setup on a cluster, by token or from `secrets.bootstrap`. Single sign-on and mail on a cluster.
- A backup and a restore on a cluster, Velero, and an etcd snapshot.
- A managed PostgreSQL, CloudNativePG, and TLS to the database.
- A real upgrade between two released versions: CI upgrades a release to itself with a changed annotation.
