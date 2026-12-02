# Phase 4 research: Kubernetes

Versions checked on 2026-12-01: Helm 4.3.2 locally (docs pages are for 4.3.1), kubectl 1.37.3 client, kubeconform 0.8.0 against Kubernetes 1.35.0 schemas, CloudNativePG 1.30.2 (1.31.0-rc1 is a preview), kind 0.33.0, minikube 1.39.0, k3d 5.9.0, helm/kind-action 1.15.2, Gateway API 1.7.0, Better Auth 1.7.29, PostgreSQL 18.

Status words are the research record's: **Ran it**, **Checked at source**, **Reported**, **Not verified**. "Ran it" here means `helm lint`, `helm template`, `helm install --dry-run=client` (with an empty `KUBECONFIG`) and `kubeconform` on a throwaway chart now kept in `scripts/kubernetes/aios/`. It shows rendering, not a cluster. No cluster was started.

A correction to the brief: the server does not take `TRUSTED_PROXIES`. Caddy does (`deploy/Caddyfile:8`). The server reads one header, `CLIENT_IP_HEADER` (default `x-real-ip`), and passes it to Better Auth as `ipAddressHeaders` with no trusted proxies (`apps/server/src/auth/auth.ts:412`).

## Chart and probes

| Finding | Source | Status |
|---|---|---|
| `/healthz` and `/startupz` answer `{ok:true}` with no check. `/readyz` answers 200 only when `aios_migrations` holds the latest migration this code knows, else 503 | `apps/server/src/http/routes/health.ts:10-27` | Checked at source |
| The server listens only after migrate (when it holds the owner URL), bootstrap, client pruning and seeding. So `/startupz` answering means start-up finished, and a startup probe must cover that time | `apps/server/src/main.ts:46-69` | Checked at source |
| `/readyz` hangs when the database stalls on a held connection (no answer in 40 s). A readiness probe needs its own `timeoutSeconds`, so a hang counts as a failure | `deploy/README.md:447` | Reported |
| Liveness on `/healthz` stays healthy while the database is down, which is what liveness should do: a dead database must not restart the pod and lock every space | `deploy/README.md:90`, `health.ts:10` | Checked at source |
| Compose sets `ulimits: {core: 0}`. A Kubernetes container has no ulimit field: the 1.35 container schema has none. Core dumps off needs another route, such as `sh -c 'ulimit -Hc 0; ulimit -c 0; exec node dist/main.js'` in the chart's command, or the node's `core_pattern` | `deploy/compose.yaml:74`; scratch: property list of `container-v1.json` (1.35.0 strict) | Ran it |
| The image runs as uid 1000 with a read-only root. Podman gave it in-memory `/tmp`; Kubernetes does not, so the chart needs an `emptyDir` on `/tmp` | `deploy/Containerfile:34`, `deploy/README.md:86` | Checked at source |
| A Deployment with `replicas: 1`, `strategy: Recreate`, restricted security context, init container, three probes, Service, Ingress and an optional PDB lints and validates | scratch `aios/templates/deployment.yaml`, `service.yaml` | Ran it |
| `SIGTERM` stops the unlock store (zero-fills every key), closes the server and exits. Requests still open get the pod's grace period, 30 s by default. An import or export can take 120 s | `main.ts:70-77`, `deploy/README.md:414` | Checked at source |
| Two app processes starting together before setup could both bootstrap. The code marks this as a shortcut to upgrade before a second replica | `apps/server/src/auth/bootstrap.ts:94-95`, `deploy/README.md:431` | Checked at source |
| Default `RollingUpdate` (25% surge rounds up to 1) runs two pods during every upgrade. That breaks the one-process assumption above, so the chart must set `Recreate` | Kubernetes Deployment defaults | Not verified (default read from memory, not re-read) |
| No workflow builds or publishes the server image. `compose.yaml` builds `localhost/aios:latest` locally. A chart needs an image a cluster can pull | `.github/workflows/` (ci, desktop, desktop-release), `deploy/compose.yaml:6,50-53` | Checked at source |
| The first administrator's one-time token is printed to the log. In Kubernetes anyone with `pods/log` in the namespace can read it for an hour | `main.ts:56-59`, `deploy/README.md:105-111` | Checked at source |

## Secrets

| Finding | Source | Status |
|---|---|---|
| Every setting can come from a file: `loadConfig` reads each schema key through `readEnv`, which takes `NAME` or `NAME_FILE`, refuses both, and trims trailing whitespace | `packages/core/src/config/config.ts:84-86`, `env.ts:8-23` | Checked at source |
| The app needs four files: `DATABASE_URL`, `AUTH_DATABASE_URL`, `BETTER_AUTH_SECRETS`, `PERSONAL_KEY_PEPPER` (32 bytes, base64). Optional ones that hold secrets: `AUTH_OIDC_PROVIDERS`, `SMTP_URL`, `BOOTSTRAP_ADMIN_EMAIL` and `_PASSWORD` | `config.ts:35-63`, `deploy/compose.yaml:12-15` | Checked at source |
| The migration also needs the pepper and the auth secrets, because `loadConfig` requires them even though migrating does not use the pepper. Compose mounts both into `migrate` | `config.ts:41,55-58`, `apps/server/src/migrate-all.ts:62`, `deploy/compose.yaml:58-65` | Checked at source |
| The database URLs are whole URLs with the password inside. CloudNativePG's role secrets are `basic-auth` type (username, password). So an operator-made password does not drop in: someone writes a URL secret beside it, or the app learns a separate password file | `packages/core/src/db/connect.ts:119-123`; CNPG `declarative_role_management.md` (release-1.30) | Checked at source |
| A chart that generates the pepper with `lookup` gets a new random value on every `helm template` run, because `lookup` finds nothing without a cluster. Under a GitOps tool that renders with `helm template`, each sync would replace the pepper and lose every personal space | scratch `aios/templates/pepper.yaml`: two renders gave different values | Ran it |
| Helm hook resources and resources with `helm.sh/resource-policy: keep` are left behind by `helm uninstall`. A chart-owned pepper Secret without `keep` is deleted by uninstall | Helm 4.3.1 "Chart Hooks"; "Chart Development Tips and Tricks" | Checked at source |
| Losing the pepper makes every personal space unreadable for good; a wrong pepper shows "Decryption failed" and a 500 on `/api/personal/key-material`. Losing `auth_secrets` ends every session | `deploy/README.md:304-309` | Reported (checked by the phase 1 runs, not here) |
| The pepper exists so a stolen database cannot be attacked by guessing passphrases. Stored beside the database backup, it no longer does that | design "Personal-space encryption", Wrapping | Checked at source |

## Ingress and client address

| Finding | Source | Status |
|---|---|---|
| Unlock is refused unless `X-Forwarded-Proto`'s first value, or the request URL, is `https`, except when `PUBLIC_URL` is localhost. The app trusts the header as sent, so only the ingress may reach the pod | `apps/server/src/http/routes/personal.ts:37-51`, `deploy/README.md:410-412` | Checked at source |
| Better Auth 1.7.29 can read `X-Forwarded-For` safely: with `advanced.ipAddress.trustedProxies` it walks the list from the right and skips trusted hops. Without it, it trusts only a single-value header, so `a, b` gives no address and the request falls into the shared `no-trusted-ip` bucket | `@better-auth/core/dist/utils/ip.mjs` (`getIPFromHeader`) | Checked at source |
| The server passes only `ipAddressHeaders`, never `trustedProxies` | `auth.ts:412` | Checked at source |
| So behind an ingress controller today: with `CLIENT_IP_HEADER=x-forwarded-for`, a client that sends its own `X-Forwarded-For` lands in the shared bucket. It cannot pick an address, but anyone can evade the per-address ceiling and share everyone's bucket. With `x-real-ip`, the result depends on whether the controller overwrites a client's `X-Real-IP` | the two rows above | Not verified (inferred from code; no controller run) |
| Ingress NGINX was retired in March 2026: no further releases or security fixes. Kubernetes recommends Gateway API; other Ingress controllers remain | Kubernetes blog, "Ingress NGINX Retirement: What You Need to Know" (2025-11-11), and the 2026-01-29 Steering statement | Reported (search summary of the official posts; pages not opened) |
| Gateway API's latest release is v1.7.0 (2026-10-29) | GitHub releases, kubernetes-sigs/gateway-api | Checked at source |
| A Service with `externalTrafficPolicy: Local` keeps the client's source address; `Cluster` hides it | `deploy/README.md:362` | Not verified (README marks it inferred) |
| The app port must not be reachable except through the ingress, since it trusts both headers. A NetworkPolicy does that only where the CNI enforces it | `deploy/README.md:412` | Not verified for any CNI |

## Migration job

| Finding | Source | Status |
|---|---|---|
| Migration takes a session advisory lock, applies each numbered migration in its own transaction, runs Better Auth's DDL as `aios_auth` in one transaction, and is safe to run again | `packages/core/src/db/migrate.ts:44-102,108-134` | Checked at source |
| There are no down migrations. Each run applies what is missing and nothing is undone | `migrate.ts:20-29` | Checked at source |
| The server migrates at start-up only if it holds `MIGRATE_DATABASE_URL`. `smoke.sh` fails if the app holds the owner URL | `main.ts:49-52`, `deploy/smoke.sh:32-35` | Checked at source |
| Compose stops the old app before `migrate`, so old code never runs on a new schema. If `migrate` fails the site stays down | `deploy/README.md:480-485` | Reported |
| A `pre-install` or `pre-upgrade` hook runs after rendering and before resources are created or updated. A failed hook fails the release. Hook resources are not part of the release; the default delete policy is `before-hook-creation` | Helm 4.3.1 "Chart Hooks" | Checked at source |
| `helm install --dry-run=client` lists the migration Job under HOOKS, apart from MANIFEST. On a first install the hook runs before any chart resource exists, so every Secret it mounts must already be there, and a database the chart itself creates (a CNPG `Cluster`) would not exist yet | scratch `aios/templates/migrate-job.yaml`, dry-run output | Ran it (rendering; install-time order from the docs row above) |
| A pre-upgrade hook Job runs while the old pod still serves. That is the case compose avoids: old code on a new schema, for the length of the migration. With `Recreate` and an init container, the old pod is gone before the new pod's init container migrates, as in compose | Helm "Chart Hooks"; scratch `deployment.yaml` | Checked at source (Helm order), Not verified (no cluster run) |
| Helm 4 flags: `--wait` defaults to `hookOnly`; `--wait` alone means `watcher`; `--rollback-on-failure` replaces `--atomic` and implies `watcher`; `--timeout` (5m) bounds each operation, hook Jobs included | Helm 4.3.1 `helm upgrade` reference | Checked at source |
| Rollback, either way: `helm rollback` puts back the old image, and the schema stays new. The old code's `/readyz` checks its own last migration, which is present, so it reports ready on a newer schema | `health.ts:15-22`, `migrate.ts:31-32` | Checked at source (no rollback run) |
| Where the owner credential lives. Hook Job: only in the Job's pod, for the migration, and in a Secret the app pod never mounts. Init container: mounted only into the init container, but the Secret is referenced by the app pod's spec for its whole life, so the kubelet holds it on that node and anyone who can read the pod spec sees its name. Migrate at start: in the app, which the project forbids | scratch `deployment.yaml` (volume mounted in the init container only), `smoke.sh:32-35` | Ran it (rendering) |

## Database

| Finding | Source | Status |
|---|---|---|
| What the product needs, beyond what migrations do: three login roles (`aios_owner` with `BYPASSRLS`, `aios_auth`, `aios_app`, none superuser), database `aios` owned by `aios_owner`, schema `auth` owned by `aios_auth`, and `TEMPORARY` revoked from `PUBLIC` on `aios` | `deploy/initdb/roles.sh:9-17` | Checked at source |
| Migration 0001 creates the roles and schema only if missing, and as the database owner revokes `TEMPORARY` again. On PostgreSQL a superuser must already have made the roles and schema `auth`, since `aios_owner` cannot create a schema owned by `aios_auth` | `packages/core/src/db/migrations/0001_schemas.ts:4-28` | Checked at source |
| CloudNativePG 1.30 can declare all of it: `managed.roles` or the `DatabaseRole` resource with `bypassrls`, `login`, `passwordSecret`; a `Database` resource with `owner` and `schemas` each with an `owner`; or `postInitApplicationSQL` run as superuser at creation | CNPG release-1.30 `cloudnative-pg.v1.md` (`bypassrls`, `schemas`, `postInitApplicationSQL`), `declarative_role_management.md`, `declarative_database_management.md` | Checked at source |
| Whether those pieces apply in an order that works (schema `auth` needs `aios_auth` to exist first; an initdb owner made low-privilege and then given `BYPASSRLS` by a managed role) was not tried | none | Not verified |
| CloudNativePG 1.30.x is the supported line (released 2026-06-29, end of life about March 2027), supporting Kubernetes 1.34 to 1.36. Its support table says PostgreSQL 15 to 18 on `main` and 15 to 19 on the release-1.30 branch | CNPG `supported_releases.md` on `main` and `release-1.30` | Checked at source |
| The default image moved: v1.30.0 defaulted to PostgreSQL 18.4, v1.30.2 to 18.7, and the release-1.30 branch now defaults to 19.0. Guidance must pin `imageName` to an 18 image, or the next patch creates PostgreSQL 19 clusters | `pkg/versions/versions.go` at v1.30.0, v1.30.2, release-1.30 | Checked at source |
| CloudNativePG backs up through the Barman Cloud Plugin (object store) or volume snapshots. The in-tree object store support is deprecated since 1.26 | CNPG release-1.30 `backup.md` | Checked at source |
| Zalando postgres-operator v2.0.3 and Crunchy PGO v6.0.4 are current. Their PostgreSQL 18 support and how each declares `BYPASSRLS` roles were not read | GitHub releases | Not verified |
| A dump holds no roles; restore needs the roles first, then `drop schema auth` and the dump in one transaction. A dump must be taken as a role that can read both schemas, since `aios_owner` cannot read `auth` | `deploy/README.md:298,313-335` | Reported |
| The CI and test suites run on `postgres:18` | `.github/workflows/ci.yml:13` | Checked at source |

## Replicas

| Finding | Source | Status |
|---|---|---|
| Unlocked keys are in a per-process `Map` keyed by session id, swept for idle time, zero-filled on drop. `KeyBus.dropSession` and `dropUser` act on that one map | `packages/core/src/keys/unlock-store.ts:37-101` | Checked at source |
| The key-material limiter (10 per user per 10 minutes, the brake on fetching a wrapped key to guess offline) is also in process memory. With N replicas a caller gets about N times the attempts | `apps/server/src/http/routes/personal.ts:184-207` | Checked at source |
| Better Auth's rate limits are stored in the database, so they already work across replicas | `auth.ts:398-400` | Checked at source |
| Session cookie cache is on for 60 s, so a revoked session can still read on a replica for up to a minute. That is true with one replica already | `auth.ts:394`, `deploy/README.md:467` | Checked at source |
| With two replicas a revocation, ban or removal drops the key only on the replica that handled it. The other keeps the key until its idle timeout (15 minutes by default), unusable once the session is refused but still in memory. That conflicts with phase 4's "loses access and their unlocked key within one request" unless drops are broadcast | `unlock-store.ts:90-93`, skeleton "Done when" | Checked at source (inferred effect) |
| A restart, an upgrade or a node drain of the single pod locks every unlocked space; people type their passphrase again. Compose measured ready in 11 to 13 s | `deploy/README.md:433,480-484`, design "Open and unverified" | Reported |
| A PodDisruptionBudget on one replica: either none (drains evict it, with downtime) or `maxUnavailable: 0` (drains block until someone deletes the PDB). A percentage `maxUnavailable` gives one replica no protection | Kubernetes "Specifying a Disruption Budget for your Application" | Checked at source |
| The spec puts several replicas under "Later, named but not committed" and keeps phase 1 at one replica | design "Phases", "Personal-space encryption" last paragraph | Checked at source |

## How to prove an install

| Finding | Source | Status |
|---|---|---|
| Installed: `helm` 4.3.2, `kubectl` 1.37.3, `kubeconform` (needs `mise x kubeconform@0.8.0 --`: no global version is set), `podman`, `talosctl`. Not found by `command -v`: `kind`, `k3d`, `minikube`, `limactl`, `colima`, `vfkit` | `command -v` on this Mac | Ran it |
| kind picks Podman with `KIND_EXPERIMENTAL_PROVIDER=podman`, which runs rootless by default and "needs extra setup". Rootless needs Podman 3+, cgroup v2 and the `cpu` controller delegated (default with systemd 252+). macOS is not mentioned | kind "Rootless" and "Quick Start" pages | Checked at source |
| minikube's Podman driver on macOS needs a Podman machine and points `podman system connection default` at the root connection, which changes the default for every other Podman command, the compose stack included | minikube `docs/drivers/podman.md` | Checked at source |
| `kind create cluster` writes a context into the active kubeconfig and switches to it. The current context may be the owner's home cluster, so a spike must run with its own `KUBECONFIG` file | kind Quick Start | Not verified (switching behaviour from memory) |
| Helm 4's default `--wait` is `hookOnly`, so a plain `helm install` does not wait for probes. "Passes its probes" needs `helm install --wait` (watcher), and `--timeout` above the startup probe's budget | Helm 4.3.1 `helm upgrade` reference | Checked at source |
| The done-when needs no ingress: `--wait` waits for the Deployment's readiness. Unlock through a port-forward works only with a localhost `PUBLIC_URL`, since the app trusts `X-Forwarded-Proto` or treats localhost as secure | `personal.ts:37-41` | Checked at source |
| helm/kind-action v1.15.2 (2026-11-04) is current for creating a kind cluster in GitHub Actions | GitHub releases | Checked at source |

## What the plan must decide

1. **Migration: init container plus `Recreate`, not a hook Job.** It matches what compose guarantees today: the old pod is gone before migrations run, so old code never meets a new schema. It works on a first install where Secrets or a database are created in the same apply. It also works under GitOps tools that render templates. Cost: the owner Secret is referenced by the app pod's spec. Keep it in its own Secret mounted only into the init container, and keep a smoke check that the app container has no owner file or variable. A hook Job keeps the credential off the app pod but lets old code serve a new schema during every upgrade, unless the project adopts expand-only migrations, which it has no rule for.
2. **Rollback across a migration is a restore, not `helm rollback`.** Neither option undoes a schema change. Say so in the chart's notes and README. Do not recommend `--rollback-on-failure` for upgrades that carry a migration.
3. **Migrate without the pepper.** Give migration a config loader that does not require `PERSONAL_KEY_PEPPER` (and, if possible, `BETTER_AUTH_SECRETS`), so the migration container never mounts the pepper. Small change, removes the key from one more place, and compose benefits too.
4. **Secrets only by reference.** The chart takes the names of existing Secrets (app, owner, optional bootstrap, OIDC, SMTP) and mounts them as files with `_FILE` variables. It never generates the pepper or the auth secret; `required` fails the render when the name is missing. Generating them is unsafe under `helm template` (ran it: new value each render) and under `helm uninstall`.
5. **Database URL shape.** Either document that the operator writes URL Secrets, or teach the app a password file next to a URL without one. The second makes CloudNativePG's `basic-auth` role Secrets usable directly. Recommend documenting first and adding the password file only if the spike shows the URL step is error-prone.
6. **Client address behind an ingress.** Add `trustedProxies` to the server (one setting, passed to Better Auth's `advanced.ipAddress.trustedProxies`) and default `CLIENT_IP_HEADER` to `x-forwarded-for` in the chart, with the controller's pod range as trusted. That uses Better Auth's right-to-left walk instead of relying on each controller to overwrite `X-Real-IP`. Without it, any client can push its requests into the shared bucket.
7. **Ingress object.** Ship `networking.k8s.io/v1` Ingress, with TLS from a named Secret or cert-manager annotations passed through, and an optional Gateway API `HTTPRoute`. Do not depend on ingress-nginx annotations. Document the headers the controller must set: `X-Forwarded-Proto` overwritten, body limit at least 50 MiB on `/api/import`, read timeout at least 120 s on import and export, no body logging on the personal routes (`deploy/README.md:404-416`).
8. **One replica, made safe.** `replicas: 1` fixed (not a value), `strategy: Recreate`, PDB off by default with an opt-in `maxUnavailable: 0` value, `terminationGracePeriodSeconds` of about 130 to cover an export. Document that any restart locks every space. Optional NetworkPolicy admitting only the ingress controller's namespace.
9. **Probes.** startup `/startupz` (with an init container, start-up is short; still allow a few minutes), liveness `/healthz` with a short timeout, readiness `/readyz` with `timeoutSeconds` of about 6, since the app's connect timeout is 5 s.
10. **Core dumps.** Set the command to lower the core limit before `exec node`, since Kubernetes has no ulimit field.
11. **Bootstrap.** Prefer `BOOTSTRAP_ADMIN_*_FILE` from a Secret in the chart's notes; if the token route is used, say the token is in `kubectl logs` for an hour.
12. **Database guidance, not database resources.** The chart creates no PostgreSQL. Two documented paths: an organization's existing PostgreSQL 18, with `deploy/initdb/roles.sh` as the SQL a DBA runs; and an example CloudNativePG 1.30 manifest (outside the chart) with `imageName` pinned to an 18 image, the three roles, database and schema `auth`. Backup guidance must say: back up the pepper and the auth secrets separately from database backups, offline, and test a restore; a cluster backup tool that captures Secrets puts the pepper next to the database.
13. **Phase 4 does not build several replicas.** The spec lists it as later and not committed, and nothing in phase 4's done-when needs it. If it comes later, the smallest honest version is session affinity plus a database `LISTEN/NOTIFY` broadcast for `dropSession` and `dropUser`, a database-backed key-material limiter, and a bootstrap claim that holds across processes. A pod lost still locks its users.

## For the owner

1. **Confirm one replica for phase 4.** Options:
   - One replica (recommended). Cost: every restart, upgrade or node drain locks every unlocked space and the site is down for about 15 s; no high availability.
   - Several replicas with affinity and a drop broadcast. Cost: a design round, plus a pod failure still locks its users; drains still lock the users on the drained pod.
   - Several replicas with a shared store of unlocked keys, wrapped under a cluster secret. Cost: whoever gets that store and that secret gets every unlocked key without any passphrase. Today that needs the server process's memory. This weakens "anyone holding the database or a backup" if the store sits with the database, and it would need its own threat-model entry.
2. **Publish a server image.** The chart needs an image a cluster can pull, and none is built today. Options: public images on the repository's GitHub Container Registry, beside the public desktop releases (cost: a public release channel to keep signed and patched); or build-it-yourself instructions only (cost: every organization runs its own build, and the CI proof needs its own build step anyway).

## Spikes the plan should schedule

- **The done-when on this Mac.** Create a separate Podman machine for the cluster (do not change the default one or its connection), run kind 0.33.0 with `KIND_EXPERIMENTAL_PROVIDER=podman` and its own `KUBECONFIG` file, load the image with `podman save` and `kind load image-archive`, install a plain `postgres:18` with `roles.sh` as an init script, then `helm install --wait --timeout 10m`. Settles: whether kind on a rootless Podman machine works at all, how much memory the machine needs, and that the probes pass. Fallback if rootless fails: a rootful second machine. `talosctl cluster create` is installed but its provisioners were not checked.
- **The same in CI.** A job on a GitHub-hosted Linux runner with helm/kind-action v1.15.2, the image built in the job, the same Postgres fixture and `helm install --wait`, then a `helm test` pod that checks `/readyz`, that the app container has no owner URL, and the `aios_app` grants from `smoke.sh`. Settles: the done-when, repeatably.
- **Upgrade and failure.** Install, write a note, then upgrade to an image with one extra migration, then to one whose migration fails. Settles: `Recreate` plus init container behaviour, how long the site is down, what `--wait` reports, and what a failed migration leaves.
- **CloudNativePG 1.30.2 on kind.** The three roles (`aios_owner` with `bypassrls`), database `aios`, schema `auth` owned by `aios_auth`, `imageName` pinned to 18. Settles: whether the declarative pieces apply in a working order, and whether migrations then pass unchanged.
- **One ingress controller.** Traefik or a Gateway API implementation in kind, with a client sending its own `X-Forwarded-For` and `X-Real-IP`. Settles: what reaches the app, before and after adding `trustedProxies`, and that `X-Forwarded-Proto` is overwritten.
- **NetworkPolicy.** Only if the chart ships one: check the CI cluster's CNI enforces it.

## Not checked

- Any cluster: nothing was installed, started or contacted. The owner's home cluster was not touched.
- Install-time ordering of hooks and init containers on a real API server; the rows marked Ran it are rendering only.
- Ingress controllers' header handling (Traefik, Envoy Gateway, HAProxy, cloud load balancers), session affinity support, and Gateway API filters.
- Zalando and Crunchy operators' PostgreSQL 18 support and role features.
- Argo CD or Flux handling of Helm hooks.
- Managed Kubernetes behaviour with a PDB that blocks drains.
- Whether `pg` reads a password file (`PGPASSFILE`) for a URL without a password.
- Talos and k3s as local test targets.
