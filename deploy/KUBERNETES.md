# Installing the AIOS server on Kubernetes

This page is for an operator who installs the server on their own cluster with the Helm chart in `deploy/chart`. It covers the install, the Secrets, the client's address, upgrades and backups. The server's own rules are in [`README.md`](README.md). This page links to them and adds only what differs on a cluster. Turning the assistant on has its own page, [`ASSISTANT.md`](ASSISTANT.md).

**Nothing is published yet.** No tag `server-v0.1.0` exists, so the registry holds no image and no chart. Every command here that pulls from `ghcr.io` is marked "not run from the public registry". Until the first release, build the image from `deploy/Containerfile`, push it to a registry your cluster can pull from, and install the chart from a checkout. Section 4 shows both forms.

Each statement says how it is known:

- **checked in CI**: a named check of `deploy/chart/ci/install-test.sh`, run by job `install` of workflow `kubernetes` (`.github/workflows/kubernetes.yml`). The name is the text of the check's `ok:` line. Run 46951607268, on commit `9afc5b4`, printed every name used here and `every check passed`. So did run 51741306302, on commit `502a14b`, on 2026-12-25 (read in both runs' logs). The cluster is kind v0.33.0 (its node image is `kindest/node:v1.37.0`, read in both runs' logs), with Helm v4.3.2 and `postgres:18`. The controller is Traefik, chart 42.3.1, with its defaults except `service.spec.type=ClusterIP`. The script pulls the chart from `oci://ghcr.io/traefik/helm/traefik` by tag and digest, and names Traefik's image by digest (read in `install-test.sh`). So every client in CI was a pod inside the cluster. None came through a node port or a load balancer.
- **checked by `deploy/chart/check.mjs`**: a named check that renders the chart with no cluster, run by job `render` of the same workflow.
- **ran it**: a row of the research record, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, with its run number.
- **checked here**: a command run on a Mac on 2026-12-02 with Helm v4.3.2 and no cluster (`helm template`, `kubectl --dry-run=client`, both with `KUBECONFIG=/dev/null`).
- **read in** a file: read in the code, not run.
- **inferred from** a named document: read in someone else's documentation, not run.
- **from review**: said by a reviewer of the plan, not run.
- **not run**: nobody has checked it.

The examples use a release named `aios` in a namespace named `aios`. The chart then names its Deployment, Service, Ingress and NetworkPolicy `aios` (read in `deploy/chart/templates/_helpers.tpl`).

## 1. What you need

| What                                  | Checked with                                                                                                                                                                                                                                                                 | Anything else                                                                                                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kubernetes                            | v1.37.0, on kind (checked in CI)                                                                                                                                                                                                                                             | v1.35.8 too, by `assistant-test.sh` (run 51897361110). Others: not run. The chart sets no `kubeVersion` (read in `Chart.yaml`), so Helm refuses none.             |
| Helm                                  | v4.3.2 (checked in CI)                                                                                                                                                                                                                                                       | Helm 3: not run.                                                                                                                                                  |
| An ingress controller                 | Traefik v3.7.17, chart 42.3.1, its defaults except `service.spec.type=ClusterIP` (checked in CI). The chart is pulled from `oci://ghcr.io/traefik/helm/traefik` by tag and digest, and the image is set by digest with `versionOverride=v3.7.17` (read in `install-test.sh`) | Any other controller: not run. Section 6 says what the server needs from one.                                                                                     |
| PostgreSQL 18                         | The image `postgres:18` (checked in CI)                                                                                                                                                                                                                                      | Any older version, and any managed service: not run.                                                                                                              |
| A network that enforces NetworkPolicy | kind's (checked in CI: `the app cannot be reached around the controller`)                                                                                                                                                                                                    | On a network that does not enforce it, a NetworkPolicy has no effect (inferred from Kubernetes' "Network Policies" page). Section 6 says what that exposes.       |
| A node architecture                   | `linux/amd64` (checked in CI)                                                                                                                                                                                                                                                | `linux/arm64`: the image started under emulation and stopped at its missing configuration, as it should (ran it: run 46905096729). It is not tested on a cluster. |

The pod runs in a namespace that enforces the `restricted` Pod Security Standard (checked in CI: `helm install --wait exits 0 and the pod is Ready`, in a namespace the script labels `pod-security.kubernetes.io/enforce=restricted`).

## 2. The database

The chart creates no database. You bring PostgreSQL 18 and make three roles, the database `aios` and the schema `auth` in it before the first install.

**Your own PostgreSQL 18.** A superuser runs lines 9 to 19 of `deploy/initdb/roles.sh`, with your passwords. The block "Database passwords and URLs" in section 3 makes the three password files.

**Turn statement logging off first** (`log_statement`, `log_min_duration_statement`), and keep it off. A logged `create role` holds the password: it "might also be logged in the client's command history or the server log" (inferred from PostgreSQL 18's `CREATE ROLE` page). Later, search terms reach the database as query parameters. See the last rule of [`README.md`, "If you put your own proxy in front"](README.md#if-you-put-your-own-proxy-in-front).

From the folder that holds the password files, and from a checkout of this repository:

```sh
{
  printf '%s\n' \
    '\set owner_pw `cat aios_owner_password`' \
    '\set auth_pw `cat aios_auth_password`' \
    '\set app_pw `cat aios_app_password`'
  sed -n '9,19p' <checkout>/deploy/initdb/roles.sh
} > roles.sql
psql -v ON_ERROR_STOP=1 -h <host> -U <superuser> -d postgres -f roles.sql
```

- The first command was checked here: `roles.sql` holds the three `\set` lines and the eleven lines of the script. The `psql` command was not run. The script itself, with the same statements, runs in CI against `postgres:18` (checked in CI: `the database roles exist`).
- `psql` reads each password from its file, so none is on a command line (read in `deploy/initdb/roles.sh`).
- `aios_auth` and `aios_app` get `CONNECT` on `aios` by name. While `PUBLIC` holds `CONNECT`, as on a new PostgreSQL database, this changes nothing. It keeps the script and the CloudNativePG example one description of the database (see "CloudNativePG 1.31" below).
- The file's `\connect aios` opens a second connection, which may ask for the superuser's password again. Not run.
- The statements are written for a new server. On one that already has these roles or the database `aios`: not run.
- Why a superuser:
  - `aios_owner` is created with `BYPASSRLS`, and "only superuser roles or roles with `BYPASSRLS` can specify `BYPASSRLS`" (inferred from PostgreSQL 18's `CREATE ROLE` page).
  - The schema `auth` must be owned by `aios_auth`, and `aios_owner` may not create a schema owned by another role (read in `deploy/initdb/roles.sh`).
- What each role may do is in the table of roles in [`README.md`, "What runs"](README.md#what-runs).
- A managed PostgreSQL service whose administrator is not a superuser: not run.
- A TLS connection to the database (for example `sslmode` in the URL): not run.

**On CloudNativePG 1.30.2.** `deploy/examples/cloudnative-pg.yaml` makes the same database with the CloudNativePG operator: a `Cluster` with one instance of PostgreSQL 18.7, the three roles, the database `aios` and the schema `auth`. Job `cloudnative-pg` of workflow `kubernetes` installs the operator on kind, applies the example in its own namespace, `aios-db`, and runs the checks of `install-test.sh` against it (ran it: run 46951607268, on commit `9afc5b4`, which printed `ok: the example holds what roles.sh makes (try 1)`, then seventeen `ok:` lines of `install-test.sh` and `every check passed`). The eighteenth, `the database roles exist`, belongs to the fixture the job skips.

**Deleting the example can delete the database.** `kubectl delete -f` on the example removed the `Cluster` and its volume claim. On kind's default storage class the volume went too, and the Secrets you made stayed: 15 seconds after the delete, `aios-db` listed only the three password Secrets and `kubectl get pv` printed `No resources found` (ran it: run 46951607268, step "Delete the example and list what is left"). The job prints the storage class's reclaim policy before it deletes: `kind's storage class reclaims with: Delete` (ran it: the same run). Whether a volume and its data outlive their claim depends on the storage class's reclaim policy: `Retain` keeps the volume, `Delete` removes it (inferred from Kubernetes' "Persistent Volumes" page). A storage class that retains volumes: not run. CloudNativePG's own documentation does not say what deleting a `Cluster` does: its FAQ entry on whether the data directory is wiped reads "TODO" (read in `docs/src/faq.md` at `v1.30.2`).

**With CloudNativePG, keep the database and the pepper in different namespaces.** The pepper exists so that whoever holds the database does not also hold it (section 3, "Who can read it").

- Anyone who may write the `Cluster` resource controls the database as its superuser. CloudNativePG's Security page says a Cluster writer "gains superuser-level influence", for example by setting `superuser: true` in `managed.roles`, and that granting write access to a `Cluster` "is equivalent to granting them control over the resulting Pods" (inferred from CloudNativePG 1.30's Security page, "Trusted Cluster Resource Writers"). A pod can mount any Secret in its namespace (inferred from Kubernetes' "Secrets" page), so in the namespace of `aios-pepper` that is the pepper too.
- So the `Cluster` and its three password Secrets go in a namespace of their own, `aios-db`, and the server and its three Secrets in `aios`. The same page says "A Cluster writer can therefore read those Secrets, confined by Namespace Isolation to the Cluster's own namespace" (read in `docs/src/security.md` at `v1.30.2`). That is why the split works: a writer of the `Cluster` in `aios-db` gets no pod in `aios` (inferred from its "Namespace Isolation": instance Pods are always made in the Cluster's namespace).
- The password Secrets must be in the `Cluster`'s namespace: a role's `passwordSecret` has a `name` and no namespace (read in the `Cluster` CRD of `cnpg-1.30.2.yaml`).
- Job `cloudnative-pg` checks the split: `aios-db` holds no `aios-pepper`, and `aios` holds no `Cluster` and no password Secret (ran it: run 46951607268, step "The server's namespace holds no database and the database's no pepper", which printed `ok: aios-db holds no aios-pepper, and aios holds no Cluster and no password Secret`).
- Grant write access to `clusters.postgresql.cnpg.io` in `aios-db` as you would grant the database's superuser.

What the split does not buy:

- The operator's own service account, `cnpg-manager` in `cnpg-system`, may `create`, `delete`, `get`, `list`, `patch`, `update` and `watch` Secrets and create `pods/exec` in every namespace: its ClusterRole `cnpg-manager` is bound cluster-wide (read in `cnpg-1.30.2.yaml`). So it can read, change or delete the pepper's Secret in `aios`, wherever the database runs. Whoever controls the operator holds both. Grant control of `cnpg-system` as you would grant the pepper and the database together.
- A cluster administrator holds both namespaces, and so does a GitOps controller that applies both (from review).
- A stricter install runs the operator for one namespace only: `WATCH_NAMESPACE` "Specifies the namespace(s) where the operator should watch for resources" (read in `docs/src/operator_conf.md` at `v1.30.2`), and the Helm chart's `config.clusterWide=false` narrows it to the namespace it is deployed in (read in `charts/cloudnative-pg/values.yaml` of the chart 0.29.2, for operator 1.30.2). `operator_conf.md` warns: "CloudNativePG does NOT currently support running multiple operators on the same cluster". So this suits a cluster where this database is the operator's only work. What Secrets such an install's account may read: not checked. Not run.
- If your cluster puts a NetworkPolicy around `aios-db`, it must admit the pods of namespace `aios` on port 5432, or the server cannot reach the database. The chart's own policy has no egress rule (read in `deploy/chart/templates/networkpolicy.yaml`). Not run.

With the operator installed, and from the folder that holds the three password files of section 3. The block makes the database's namespace `aios-db`, with the label section 1 relies on. Section 3 makes the server's namespace `aios`, as it does for any database. Run the block in bash or zsh: `${role//_/-}` is not in POSIX `sh` (checked here: bash and zsh print `aios-owner-password`, dash answers `Bad substitution`):

```sh
kubectl create namespace aios-db
kubectl label namespace aios-db pod-security.kubernetes.io/enforce=restricted
for role in aios_owner aios_auth aios_app; do
  printf '%s' "$role" > "$role.username"
  kubectl -n aios-db create secret generic "${role//_/-}-password" --type=kubernetes.io/basic-auth \
    --from-file=username="$role.username" --from-file=password="${role}_password"
  kubectl -n aios-db label secret "${role//_/-}-password" cnpg.io/reload=true
done
kubectl -n aios-db apply -f <checkout>/deploy/examples/cloudnative-pg.yaml
kubectl -n aios-db wait --for=condition=Ready cluster/aios-db --timeout=300s
kubectl -n aios-db wait --for=jsonpath='{.status.applied}'=true database/aios-db-aios --timeout=120s
kubectl -n aios-db get cluster aios-db -o jsonpath='{.status.managedRolesStatus.byStatus.reconciled}'
```

- The job runs these commands with other file names, in bash (read in `.github/workflows/kubernetes.yml`). It installs the operator with `kubectl apply --server-side -f` on the release's `cnpg-1.30.2.yaml`, after checking its SHA-256.
- Straight after the operator is installed, the `kubectl apply` of the example can fail, because the operator's webhook may not answer yet. Wait ten seconds and apply again. The job tries up to six times, ten seconds apart (read in `.github/workflows/kubernetes.yml`, step "Make the database"). Run 46951607268 needed one try: its log holds one `created` line for the `Cluster` and one for the `Database`, and no error before them (ran it).
- `Ready` comes before the roles and the schema. Install the chart only when the `Database` is applied and the last command lists `aios_owner`, `aios_auth` and `aios_app` (ran it: run 46951607268, where the wait on the `Database` returned about 21 seconds after the wait on `Ready`, by the log's timestamps, and the job printed `reconciled roles: ["aios_auth","aios_app","aios_owner"]`). Without them, migration 0001 cannot make the schema `auth`, because `aios_owner` may not create a schema for another role (read in `deploy/initdb/roles.sh`).
- The database's host for the URLs in section 3 is `aios-db-rw.aios-db.svc`, the read-write Service in `aios-db`: `db=aios-db-rw.aios-db.svc:5432`. The job's URLs use it, and every check passed (ran it: run 46951607268).
- Before any migration, the example alone holds what `roles.sh` makes (ran it: run 46951607268, step "The example holds what roles.sh makes", which passed on its first try and printed the lines it compared, `memberships|0`, `other roles|cnpg_metrics_exporter,postgres,streaming_replica` and `connect|aios_app,aios_auth` among them):
  - the three roles log in, inherit, have no connection limit and no expiry, and none is superuser or has `CREATEROLE`, `CREATEDB` or `REPLICATION`; only `aios_owner` has `BYPASSRLS`;
  - none is a member of another role, and no role is a member of them. A member of `aios_owner` would bypass row-level security;
  - `aios` is owned by `aios_owner`, `auth` by `aios_auth`, and `aios_app` has no `TEMP` on `aios`;
  - the only other roles that are not built in are the three CloudNativePG makes: `postgres`, `streaming_replica` and `cnpg_metrics_exporter`;
  - `aios_auth` and `aios_app` hold `CONNECT` on `aios` by a grant to them, not only through `PUBLIC`.
- The roles, the database and the schema are declared (`managed.roles`, a `Database` resource with `schemas`). The grant of `CONNECT` and the revoke of `TEMPORARY` are in `postInitApplicationSQL`, because the `Database` resource of 1.30.2 has no field for a database's privileges (read in the `Database` CRD of `cnpg-1.30.2.yaml`: its `spec` and its `schemas` have none). Those statements run once, as the superuser, when the cluster is created (inferred from CloudNativePG 1.30's "Bootstrap" page). A cluster made another way, from a backup for example, does not run them: not run.
- **A role's password lives in its Secret.** The label `cnpg.io/reload=true` makes the operator apply a changed password at once, and the operator brings `managed.roles` back to their specification from time to time (inferred from CloudNativePG 1.30's "PostgreSQL Role management" page). The server reads its URLs only at start (section 9). So to change a password: change it in its basic-auth Secret, rewrite that role's URL in `aios-app` or `aios-owner`, and restart the pod straight after. Between the two, new connections fail. Not run.
- `imageName` is pinned. Operator 1.30.2 defaults to PostgreSQL 18.7, and the 1.30 release branch to 19.0 (read in CloudNativePG's `pkg/versions/versions.go`, recorded in `docs/superpowers/research/phase-4/kubernetes.md`). `deploy/chart/check.mjs` checks the pin: `the example pins PostgreSQL 18`.
- The database pod ran under the `restricted` Pod Security Standard (ran it: run 46951607268, in namespace `aios-db`, which the job labelled, and the cluster became `Ready`).
- One instance only. A production cluster wants more instances and a backup target. Neither was run.
- **CloudNativePG 1.31.** Release 1.31.0, of December 10, 2026, revokes `CONNECT` from `PUBLIC` on the application database of a cluster bootstrapped with `initdb`, and on every database a `Database` resource creates. It says: "Any other role, such as a managed role, must own the database or be granted `CONNECT`" (read in `docs/src/release_notes/v1.31.md` at `v1.31.0`). `aios_owner` owns `aios`. `aios_auth` and `aios_app` own nothing, so the example grants them `CONNECT` by name. Not run on 1.31.
  - The grant survives the revoke. The operator creates the application database, revokes `CONNECT` from `PUBLIC` on it, and only then runs `postInitApplicationSQL` (read in `pkg/management/postgres/initdb.go` at `v1.31.0-rc1`, `ConfigureNewInstance`). The `Database` resource finds `aios` already there and only updates it: the revoke is for a database it creates (read in `internal/management/controller/database_controller.go` at the same tag, `reconcilePostgresDatabase`).
  - The grant needs the roles to exist, so `postInitApplicationSQL` makes `aios_auth` and `aios_app` without login. `managed.roles` then finds each and alters it to its specification, login and password included (read in `internal/management/controller/roles/roles.go` at `v1.30.2`, `evaluateNextRoleActions`). It does the same to `aios_owner` today, which the operator makes with only `LOGIN` (read in `pkg/management/postgres/initdb.go` at `v1.30.2`).
  - Checked here, on PostgreSQL 18.7 with CloudNativePG's order of statements replayed by hand: with the grant, the three roles connect and the job's check prints its expected lines for the roles, the owners, the memberships and `CONNECT`, on the order of 1.30.2 and of 1.31.0-rc1. With 1.31.0-rc1's revoke and without the grant, `aios_auth` and `aios_app` are refused and the check prints `connect|none`. On CloudNativePG 1.30.2 the job's check printed `connect|aios_app,aios_auth`, and the server then passed every check with its three roles (ran it: run 46951607268).
  - The example stays valid on 1.30.2. 1.31's own form, `.spec.permissions` on the `Database`, is not in 1.30.2's CRD (read in `cnpg-1.30.2.yaml`), and `kubectl apply` refuses a field the CRD does not have (inferred from its `--validate` default, `strict`).
  - A known difference: on 1.30.2 `PUBLIC` keeps `CONNECT` on `aios`, `postgres` and `template1`. 1.30.2 revokes none of it (read in its `initdb.go`), and the example does not revoke it either. On 1.31 the operator grants `CONNECT` back to its own roles, `cnpg_metrics_exporter` and, on `postgres`, `streaming_replica` (read in the 1.31.0 release notes). 1.30.2 does not, so a revoke here could cut them off. Not run.
  - An existing cluster keeps its privileges: "Existing databases are never changed, so an operator upgrade does not change any privilege" (read in the same release notes). Its `postInitApplicationSQL` and a compose database's `roles.sh` ran once, before this grant was in them. To make such a database the same as a new one, before or after moving to 1.31, run as the superuser in `aios`: `grant connect on database aios to aios_auth, aios_app;`. Not run.
- **Kubernetes version.** CloudNativePG 1.30 supports Kubernetes 1.34 to 1.36, and lists 1.37 as "Tested, but not supported" (inferred from its `supported_releases.md` at `v1.30.2`). The chart together with CloudNativePG is checked only on v1.37.0, which 1.30 does not support. On v1.35.8, which it does, the chart ran with the test's own PostgreSQL (section 1), and not with CloudNativePG. CloudNativePG 1.31 supports 1.35 to 1.37 (inferred from the same file at `v1.31.0`), and the example is not run on it.

## 3. The three Secrets

The chart creates no Secret (checked by `deploy/chart/check.mjs`: `no render holds a Secret`, `no template can generate a value`). You create three and give the chart their names.

| Value in the chart | Example name  | Keys                                                    | Mounted in                              |
| ------------------ | ------------- | ------------------------------------------------------- | --------------------------------------- |
| `secrets.app`      | `aios-app`    | `app_database_url`, `auth_database_url`, `auth_secrets` | the server and the migration            |
| `secrets.pepper`   | `aios-pepper` | `personal_key_pepper`                                   | the server only                         |
| `secrets.owner`    | `aios-owner`  | `owner_database_url`                                    | the migration only (the init container) |

**The chart never makes the pepper. You make it once, before the first install. A lost pepper loses every personal space, and every schedule and its answers, for good: nobody can recover them, the administrator included. Store a copy offline, away from the database's backups, before the first person signs in. Never replace it.**

How that is known: [`README.md`, "Backups"](README.md#backups) and ["Restore"](README.md#restore), where a replaced pepper was checked on the compose stack. A wrong pepper looks the same as a lost one until the right one is back.

**A wrong pepper is not detected at start.** The server checks only that the pepper is 32 bytes (read in `packages/core/src/config/config.ts`). It starts, reports ready, and each person's unlock then fails with **Decryption failed** (read in `packages/core/src/keys/user-keys.ts`; the message is in the table of "Backups"). Not run on a cluster.

### Make the values

Two blocks, on a machine you trust, in one empty folder. They are apart on purpose: the first may be run again, the second never. Every command in both was checked here with throwaway values.

**Database passwords and URLs.** Run this for the first install, and again whenever you make a new database, a restore included. Each run makes new passwords.

```sh
umask 077
for role in aios_owner aios_auth aios_app; do
  printf '%s' "$(openssl rand -hex 24)" > "${role}_password"
done

db=<host>:5432
printf 'postgres://aios_owner:%s@%s/aios' "$(cat aios_owner_password)" "$db" > owner_database_url
printf 'postgres://aios_auth:%s@%s/aios' "$(cat aios_auth_password)" "$db" > auth_database_url
printf 'postgres://aios_app:%s@%s/aios' "$(cat aios_app_password)" "$db" > app_database_url
```

- Use hex passwords, as above, or percent-encode them. The characters `@ : / # ?` in a password break a hand-written URL (inferred from RFC 3986; CI uses hex for this reason, read in `deploy/chart/ci/install-test.sh`).
- The files are mode `0600` (checked here). Run section 2 now, from this folder, to make the roles.
- These files can be made again. A lost role password costs no data: set a new one in PostgreSQL and rewrite the URL (see the table of [`README.md`, "Backups"](README.md#backups)). On CloudNativePG, set it in its Secret instead: see section 2.

**The pepper and the auth secrets, once ever.** Run this block once, for the first install only. **Never run it again, a restore included.** A restore takes both from your offline copy (section 8).

```sh
umask 077
set -o noclobber
printf '%s' "$(openssl rand -base64 32)" > personal_key_pepper
printf '1:%s' "$(openssl rand -base64 32)" > auth_secrets
```

- `set -o noclobber` makes the shell refuse to write over a file that exists, so a second run in the same folder fails and changes nothing (checked here in bash and zsh). It cannot protect you in another folder.
- The pepper must be 32 bytes in base64 (read in `packages/core/src/config/config.ts`). `openssl rand -base64 32` gives that (checked here: the file decodes to 32 bytes).
- `auth_secrets` is `<version>:<secret>`. See `BETTER_AUTH_SECRETS` in [`README.md`, "Configuration"](README.md#configuration) for rotation.

### Create the Secrets

On CloudNativePG these Secrets go here too, in `aios`, not in the database's namespace `aios-db` (section 2).

```sh
kubectl create namespace aios
kubectl label namespace aios pod-security.kubernetes.io/enforce=restricted
kubectl -n aios create secret generic aios-app \
  --from-file=app_database_url --from-file=auth_database_url --from-file=auth_secrets
kubectl -n aios create secret generic aios-pepper --from-file=personal_key_pepper
kubectl -n aios create secret generic aios-owner --from-file=owner_database_url
```

- The label is the one section 1 relies on. CI's script labels its namespace the same way (read in `deploy/chart/ci/install-test.sh`). The line here: not run.
- Checked here with `--dry-run=client -o yaml`: each `create secret` command printed a Secret with exactly the keys in the table. Against a cluster, CI makes its Secrets the same way, with `--from-file` (read in `deploy/chart/ci/install-test.sh`).
- Use three Secrets, not one. Separate Secrets can be backed up apart (section 8) and given different access rules.
- Each volume mounts only its own keys (read in `deploy/chart/templates/deployment.yaml`, the `items` of each volume). So:
  - A key you add to a Secret does not reach the pod.
  - A key missing from a Secret fails the pod at start (inferred from Kubernetes' "Secrets" page: a pod that names a missing key "fails during startup"; not run).
  - Naming one Secret for all three values still keeps the owner URL out of the server's container and the pepper out of the migration's (checked by `deploy/chart/check.mjs`: `one Secret for everything still keeps the owner URL and the pepper apart`).
- The server's container holds the pepper and no owner URL, and the migration's holds no pepper (checked in CI: `the app holds no owner URL`, `the app holds the pepper and the migration did not`).
- Secrets reach the server as files, never as environment values (checked by `deploy/chart/check.mjs`: `secrets arrive as files`).

Then, in this order:

1. Copy `personal_key_pepper` and `auth_secrets` to offline storage, away from where the database's backups go. Whoever has the pepper and a backup can read every scheduled prompt in it and every answer written at its time, and every note in an Automation folder that was on, with no passphrase (read in `packages/core/src/schedules/key.ts` and `packages/core/src/keys/folder-key.ts`; [`ASSISTANT.md`, "The Automation folder"](ASSISTANT.md#the-automation-folder)).
2. Check the copy. From this folder, `cmp personal_key_pepper <the copy>` prints nothing when they match, and `base64 -d < <the copy> | wc -c` prints 32 (both checked here).
3. Only then remove this folder from the machine. The role passwords and URLs go with it, and can be made again.

### What can lose or leak the pepper

- **Deleting the namespace deletes the pepper with it.** Deleting a namespace "deletes everything under the namespace" (inferred from Kubernetes' "Namespaces Walkthrough" task page; not run). `helm uninstall` does not delete your Secrets (checked in CI: `uninstall leaves the operator's Secrets`).
- **Mark the pepper's Secret immutable**, so an edit cannot swap it at the next restart:

  ```sh
  kubectl -n aios patch secret aios-pepper -p '{"immutable":true}'
  ```

  Checked here with `kubectl patch --local` on the Secret's YAML: the result holds `immutable: true`. Not run on a cluster. An immutable Secret cannot be made mutable again, only deleted and created again (inferred from Kubernetes' "Secrets" page).

- **Who can read it.**
  - Anyone with `get`, `list` or `watch` on Secrets in the namespace reads the pepper and the owner URL: "`list` and `watch` access also effectively allow for users to reveal the Secret contents" (inferred from Kubernetes' "Role Based Access Control Good Practices" page). So does anyone who may create a pod in the namespace, a Deployment included (inferred from Kubernetes' "Secrets" page).
  - Anyone holding an etcd snapshot reads them too, unless the cluster encrypts Secrets at rest: by default they are "stored unencrypted" in etcd (inferred from the same page). An etcd snapshot kept beside a database backup is the case the pepper exists to prevent.
  - On CloudNativePG, the operator's own account, and anyone who may write a `Cluster` in this namespace. Section 2 keeps the `Cluster` in `aios-db` for that reason.
- **`exec` is control of the server.** Anyone who can `exec` into the pod, or add an ephemeral container to it, controls the server and can read the keys of the spaces that are unlocked (from review; see "Who can read what" in [`README.md`, "Limits"](README.md#limits)). Grant these in this namespace as you would grant the database's superuser:
  - `pods/exec` (the subresource is named in Kubernetes' "Using RBAC Authorization" page).
  - `pods/ephemeralcontainers`, with `patch` or `update`. It is not in the default `admin` and `edit` roles (inferred from Kubernetes' "Ephemeral Containers" page).
  - `pods/portforward`, with `create`. Port-forwarding "can provide direct network access to workloads and may bypass network-level controls" (inferred from Kubernetes' "Use Port Forwarding to Access Applications in a Cluster" page). Whether it gets past this chart's NetworkPolicy: not run. If it does, its holder can reach port 8787 and claim HTTPS and any client address (section 6).

### Optional Secrets

| Value in the chart  | Keys                                                | Also set                       | See                                                       |
| ------------------- | --------------------------------------------------- | ------------------------------ | --------------------------------------------------------- |
| `secrets.bootstrap` | `bootstrap_admin_email`, `bootstrap_admin_password` |                                | Section 5                                                 |
| `secrets.oidc`      | `auth_oidc_providers`                               |                                | [`README.md`, "Single sign-on"](README.md#single-sign-on) |
| `secrets.saml`      | `auth_saml_providers`                               |                                | [`IDENTITY.md`, "SAML"](IDENTITY.md#saml)                 |
| `secrets.scim`      | `auth_scim_tokens`                                  | `env.AUTH_SCIM_PROVIDER`       | [`IDENTITY.md`, "SCIM"](IDENTITY.md#scim)                 |
| `secrets.smtp`      | `smtp_url`                                          | `env.SMTP_FROM`, a plain value | [`README.md`, "Mail"](README.md#mail)                     |

- The keys are read in `deploy/chart/values.yaml` and `deploy/chart/templates/deployment.yaml`.
- An optional Secret reaches both containers, because the migration checks the same settings as the server (checked by `deploy/chart/check.mjs`: `an optional Secret reaches both containers`, `the SAML Secret reaches both containers`, and `the SCIM Secret reaches both containers`).
- `auth_scim_tokens` without `env.AUTH_SCIM_PROVIDER`, or the reverse, stops both containers at start (checked by `packages/core/src/config/config.test.ts`: `a SCIM token needs its provider`; not run on a cluster).
- `smtp_url` without `env.SMTP_FROM`, or the reverse, stops both containers at start: the two are set together or not at all (read in `packages/core/src/config/config.ts`; not run on a cluster).
- `env.AUTH_PASSWORD_LOGIN=false` needs `secrets.oidc` or `secrets.saml`: with no sign-in method both containers stop at start (read in `packages/core/src/config/config.ts`; not run on a cluster).
- Of the five, only `secrets.bootstrap` was installed on a cluster (run in the kind job, run 51897361110, by `deploy/chart/ci/assistant-test.sh`). The render with all five was checked here.

### The assistant

To turn the assistant on, follow [`ASSISTANT.md`](ASSISTANT.md): it installs OpenShell, makes these Secrets and sets these values, in order. This section is the reference for the chart's values. The assistant's model requests go through the meter, a second listener in the server. See [`README.md`, "The assistant (not finished)"](README.md#the-assistant-not-finished). One value turns the assistant on, `assistant.enabled`, which is `false` by default. "Required" below means required when it is `true`.

| Value                                             | Does                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assistant.enabled` (`false`)                     | The one switch. Off, nothing about the assistant is rendered.                                                                                                                                                                                                                                                                                                                      |
| `assistant.image` (required)                      | The sandbox image you built from `deploy/assistant`, with a tag other than `latest`, or a digest. `ASSISTANT_IMAGE`.                                                                                                                                                                                                                                                               |
| `assistant.model` (required)                      | The model's name. `ASSISTANT_MODEL`.                                                                                                                                                                                                                                                                                                                                               |
| `assistant.openshell.url` (required)              | The gateway's address: `https`, on a name or an IPv4 address. `ASSISTANT_OPENSHELL_URL`.                                                                                                                                                                                                                                                                                           |
| `assistant.openshell.tlsSecretName` (required)    | A Secret with the keys `ca.crt`, `tls.crt` and `tls.key`: the gateway's authority, and the client certificate and key the server presents. Mounted in the app container only, as a folder. `ASSISTANT_OPENSHELL_CA`, `_CERT` and `_KEY` name its files.                                                                                                                            |
| `secrets.assistant` (required)                    | A Secret with the keys `assistant_model_key` (the organization's model key) and `assistant_meter_key` (the meter's access key, at least 32 characters), mounted in the app container only. `ASSISTANT_MODEL_KEY_FILE` and `ASSISTANT_METER_KEY_FILE` name them.                                                                                                                    |
| `assistant.meter.port` (8788)                     | A second container port and a second Service port, both named `meter`. The app container gets `ASSISTANT_METER_PORT` and `ASSISTANT_METER_HOST: 0.0.0.0`. The Service's first port stays 80 to `http`. 80 and 8787, the server's own port, are refused.                                                                                                                            |
| `assistant.meter.url`                             | The meter's address as OpenShell's supervisors call it: an `https` origin with no path. Unset, it is the Service's full name, `https://<service>.<namespace>.svc.cluster.local:<port>`. Set it when your cluster's domain is another. `ASSISTANT_METER_URL`.                                                                                                                       |
| `assistant.meter.from` (required with the policy) | With `networkPolicy.enabled=true`, the NetworkPolicy peers admitted to the meter's port and no other. The ingress controller's peers are not admitted to it. Name OpenShell's supervisor pods, which call the meter, as shown below. The pods that run `claude` do not call it, and naming those blocks every question. With the policy off it is not required and limits nothing. |
| `assistant.meter.tlsSecretName` (required)        | A `kubernetes.io/tls` Secret for the host of the meter's address, mounted in the app container only. `ASSISTANT_METER_TLS_CERT` and `ASSISTANT_METER_TLS_KEY` name its two files.                                                                                                                                                                                                  |
| `assistant.modelCa.configMapName`                 | A ConfigMap whose key `ca.crt` holds a private authority, trusted for the model's address alone. `ASSISTANT_MODEL_CA`. The server reads it once, at start, so restart the server after changing it.                                                                                                                                                                                |

The table's sources. Checked by `deploy/chart/check.mjs`: `with the assistant off nothing about it is rendered`, `the gateway's address, the image and the model reach the app container`, `the gateway's certificate reaches the app container and not the init container`, `each file the assistant's settings name is mounted there`, `a changed meter port reaches the listener, the container, the Service and the policy`, `the meter's port is not the server's or the Service's own`, `the meter's address is the Service's full name, or the one given`, `the model's authority is mounted and named only when set`, and for the forms of the addresses and the image `a value the server would refuse fails the render`. The access key's 32 characters are read in `packages/core/src/config/assistant.ts`. That the supervisor pod calls the meter, and the pod that runs `claude` does not, is from the kind trial's record, `docs/superpowers/research/phase-5/deployment.md`. That naming the wrong pods blocks every question is inferred, not run. That the authority is read once is read in `apps/server/src/main.ts`.

The peer for OpenShell in a namespace `openshell`. Keep both selectors in one list entry: a label alone matches pods in the server's own namespace, and two entries would admit every pod in OpenShell's.

```yaml
assistant:
  meter:
    from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: openshell
        podSelector:
          matchLabels:
            openshell.ai/boundary-role: supervisor
```

- A required value that is missing, or an address or image the server would refuse, fails the render and is named. With one pod and `Recreate`, a server that refuses to start is the whole site down (checked by `deploy/chart/check.mjs`: `with the assistant on, each required value is named when it is missing` and `a value the server would refuse fails the render`). The render cannot see inside a Secret or a ConfigMap, and of the values under `env` it checks four. `ASSISTANT_BACKGROUND_RUNS` must be a whole number from 0 to 16. `ASSISTANT_PERSONAL_NOTES` set to `true` needs `ASSISTANT_MODEL_OPERATOR`. `ASSISTANT_MODEL_OPERATOR` must be one line of at most 200 characters: YAML's `>` ends it with a line break, which is refused, and `>-` does not. `ASSISTANT_MODEL_BASE_URL` must be `https`, have no user name, query, fragment or space, and stop before `/v1` (checked by `check.mjs`: `background runs outside 0 to 16 fail the render`, `personal notes without the model's operator fail the render`, `an operator line the server would refuse fails the render` and `a model address the server would refuse fails the render`). Any other wrong value there, such as a number out of its range, stops the server, and so the site (read in `packages/core/src/config/assistant.ts`).
- To turn the assistant off, set `assistant.enabled` to `false` and leave the other values. Nothing about it is then rendered, `ASSISTANT_*` names under `env` included, and the install notes say it is off (checked by `check.mjs`: `the switch alone turns a working install off`; run in the kind job, run 51897361110: `the switch alone turns the assistant off, and no sandbox is left` and `the switch turns it on again`). Then check that no sandbox is left, which a crash can prevent: [`ASSISTANT.md`, "Turn it off"](ASSISTANT.md#7-turn-it-off). With the switch off and only some of the required values set, or an optional value or an `ASSISTANT_*` name without them, the render fails and lists every value to remove: that is a half-finished setup. `assistant.meter.port` alone is ignored, unless it is 80 or 8787, which the schema always refuses (checked by `check.mjs`: `assistant settings with the assistant off fail the render`; the port is read in `_helpers.tpl`).
- The other settings go under `env`: `ASSISTANT_MODEL_BASE_URL`, `ASSISTANT_MODEL_OPERATOR`, `ASSISTANT_IDLE_SECONDS`, `ASSISTANT_MAX_SANDBOXES`, `ASSISTANT_BACKGROUND_RUNS` ([`ASSISTANT.md`, "Scheduled runs"](ASSISTANT.md#10-scheduled-runs)), `ASSISTANT_TURN_SECONDS`, `ASSISTANT_PERSONAL_NOTES` and `ASSISTANT_APPROVAL_SECONDS`. The schema refuses there what the values above set, and either key's name, so a key reaches the pod only from the Secret (checked by `check.mjs`: `env refuses what the assistant's values set`).
- The server reads a changed client certificate for the gateway without a restart, but OpenShell does not make a new one by itself. A new certificate for the meter needs a restart. [`ASSISTANT.md`, "Rotate a key"](ASSISTANT.md#rotate-a-key) has both.
- The init container gets neither key and no assistant volume. The migration reads no `ASSISTANT_*` variable, so the organization's key stays out of it (checked by `check.mjs`: `with the assistant on the app container, the Service and the policy each gain the meter's port, and the init container gains neither key`; the second sentence is read in `loadMigrationConfig`, `packages/core/src/config/config.ts`).
- The meter's NetworkPolicy rule lists `assistant.meter.from` and not the ingress namespace, and the rule for 8787 is unchanged (checked by `check.mjs`: `the meter's rule admits only its own peers, on its own port`). The meter is not routed through the Ingress, which would put the organization's key on the internet (read in `deploy/chart/templates/ingress.yaml`).
- The meter's certificate must be for the host of its address, such as `aios.aios.svc.cluster.local`, from an authority OpenShell's supervisors trust. [`ASSISTANT.md`, section 3](ASSISTANT.md#3-make-the-certificates-and-the-secrets) makes both. `host.openshell.internal` does not resolve on a cluster unless OpenShell's `server.hostGatewayIP` is set (from `docs/superpowers/research/phase-5/deployment.md`, where it is reported, not run).
- These values were rendered and checked by `check.mjs` and `kubeconform`, and installed with nothing patched on kind, on Kubernetes 1.35.8 and 1.37.0, with OpenShell 0.1.14 and a fake model (run in the kind job, run 51897361110: `deploy/chart/ci/assistant-test.sh`, with the values in `assistant-values.yaml` beside it). `assistant.meter.url` and another `assistant.meter.port` were not run on a cluster.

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

Until then, this is the only install that works. From the root of a checkout, build the image and push it to a registry your cluster can pull from:

```sh
docker build -f deploy/Containerfile -t <your registry>/aios:<your tag> .
docker push <your registry>/aios:<your tag>
```

- The build is the command CI runs, with CI's own tag (read in `.github/workflows/kubernetes.yml`; checked in CI, where the image it builds passes every check). The compose stack builds the same file with Podman (read in `deploy/Containerfile`).
- The push, and a pull from your own registry: not run. CI loads its image into kind directly.
- CI builds on `linux/amd64`. A build on, or for, another architecture: not run here. See section 1 for `linux/arm64`.
- `docker build` builds for the machine it runs on. On an Apple-silicon Mac that is `linux/arm64`, and an `amd64` node cannot start such an image: it fails with `exec format error` (from review; not run). Pass `--platform linux/amd64`, or whatever your nodes are, not your machine. The release workflow sets `platforms: linux/amd64` on its build (read in `.github/workflows/server-release.yml`). The flag was not run on a Mac here.
- If the registry needs a sign-in, make a `docker-registry` Secret in `aios` and name it in `values.yaml`. The chart puts the list in the pod as written (checked here: the render):

  ```yaml
  imagePullSecrets:
    - name: aios-registry
  ```

Then install:

```sh
helm install aios deploy/chart -n aios -f values.yaml \
  --set image.repository=<your registry>/aios --set-string image.tag=<your tag> \
  --wait --timeout 5m
```

This is the form CI runs, with its own image and values (checked in CI: `helm install --wait exits 0 and the pod is Ready`). Rendering this page's `values.yaml` with `helm template` gave a NetworkPolicy, a Service, a Deployment and an Ingress (checked here). Use `--set-string` for the tag: `--set image.tag=20261202` is refused with "got number, want string" (checked here).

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
- **Plain settings** go under `env`. The chart accepts only `AUTH_PASSWORD_LOGIN`, `AUTH_DESKTOP_SIGN_IN`, `AUTH_OAUTH_CLIENT_HOSTS`, `AUTH_OAUTH_CLIENTS`, `AUTH_SCIM_PROVIDER`, `AUTH_PASSKEYS`, `VAULT`, `RECOVERY_MODE`, `RECOVERY_THRESHOLD`, `RECOVERY_CUSTODIANS`, `PERSONAL_IDLE_SECONDS`, `SMTP_FROM` and the plain `ASSISTANT_*` settings listed in "The assistant" (section 3), and refuses any other name (checked by `deploy/chart/check.mjs`: `an unknown env name is refused`, `AUTH_SCIM_PROVIDER is an accepted env name`, `AUTH_PASSKEYS is an accepted env name`, `VAULT is an accepted env name` and `the recovery settings reach both containers`). Their meaning is in [`README.md`, "Configuration"](README.md#configuration).
  - Put them in the values file. On the command line use `--set-string`, which passes the value as text. `--set` splits a value at each comma: `--set env.AUTH_OAUTH_CLIENT_HOSTS=claude.ai,example.com` failed with `key "com" has no value`, and `--set-string 'env.AUTH_OAUTH_CLIENT_HOSTS=claude.ai\,example.com'` rendered the whole value (checked here).
- **The vault** is one of those plain settings, `env.VAULT`, on unless set to `false`. Off stops anyone making a vault or writing a vault note; people keep reading, exporting and deleting the ones they have, and nothing is deleted. Read [`VAULT.md`](VAULT.md) before you turn it off. The vault was not run on a cluster.
- **Recovery through custodians** is three of those plain settings, and none is a secret: `env.RECOVERY_MODE`, `env.RECOVERY_THRESHOLD` and `env.RECOVERY_CUSTODIANS`. In a values file, write the custodians as one string, entries separated by spaces. On the command line, use `--set-string` and separate the entries with spaces too, because `--set` and `--set-string` both split a value at each unescaped comma, as the bullet above shows (checked here for `AUTH_OAUTH_CLIENT_HOSTS`; `deploy/chart/check.mjs`: `the recovery settings reach both containers` sets a value with spaces and reads it back whole in both containers). Read [`RECOVERY.md`](RECOVERY.md) before you set them. Recovery through custodians was not run on a cluster.
- **`podAnnotations` and `nodeSelector` values must be strings.** `--set podAnnotations.restarted=1` is refused with "got number, want string". Use `--set-string` (checked here; checked by `deploy/chart/check.mjs`: `a map value that is not a string is refused`).
- **`replicas` is not a value.** The chart runs one pod and refuses the key (checked by `deploy/chart/check.mjs`: `replicas is refused`, `one replica, recreated`). See section 9.
- **To pin the image**, set `image.digest` to its `sha256:` digest. It is used in place of the tag (checked by `deploy/chart/check.mjs`: `the image follows appVersion, and a digest wins`). A tag in the registry can be overwritten by anyone who may push there (read in `.github/workflows/server-release.yml`).

### Verify the image

The release workflow attests the image it pushes, and only a pushed tag `server-v<version>` publishes (read in `.github/workflows/server-release.yml`). To check an image came from that workflow:

```sh
gh attestation verify oci://ghcr.io/jrmatherly/ai-os-multiuser/server:0.1.0 \
  --repo jrmatherly/AI-OS-MultiUser \
  --source-ref refs/tags/server-v0.1.0 \
  --signer-workflow jrmatherly/AI-OS-MultiUser/.github/workflows/server-release.yml
```

Not run from the public registry: the first release has not been tagged. The flags are the ones the workflow itself uses to check an image already in the registry, where it passes `--source-ref "$GITHUB_REF"`, the tag that started it (read in `.github/workflows/server-release.yml`). That step is not run either. `--source-ref` names the tag the image must have been built from. Without it, an older release's image pushed again under a newer version would pass (from review; not run). The workflow checks by digest and this command by tag: not run. Whether the command works with no GitHub sign-in is not run. The chart is not attested (read in the same workflow).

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

**From a Secret.** Before the first install, in a folder made with `umask 077`:

```sh
printf '%s' '<email>' > bootstrap_admin_email
printf '%s' '<password>' > bootstrap_admin_password
kubectl -n aios create secret generic aios-bootstrap \
  --from-file=bootstrap_admin_email --from-file=bootstrap_admin_password
```

Set `secrets.bootstrap: aios-bootstrap`. The server creates the administrator when it starts and logs no token. That administrator must choose a new password at first sign-in. The password must be 12 to 128 characters. See "Finish setup" for how each is known. The three commands were checked here with `--dry-run=client`. The Secret, the first sign-in and the new password were run in the kind job, run 51897361110, by `deploy/chart/ci/assistant-test.sh`. Typing the password on a command line leaves it in the shell's history, so write the file with an editor if that matters.

Afterwards, clear `secrets.bootstrap`, upgrade, and delete the Secret. While it is still set, each start logs a warning (read in `apps/server/src/auth/bootstrap.ts`). The upgrade restarts the pod, which locks every personal space (section 7).

## 6. The client's address

The server limits sign-in attempts per client address. It reads that address from the header named by `clientAddress.header`, which is `x-forwarded-for` by default (read in `deploy/chart/values.yaml`). The background is in [`README.md`, "Client addresses"](README.md#client-addresses), under `CLIENT_IP_TRUSTED_PROXIES`.

Find your case:

| What sits in front of the server                                                                     | Set                                                                                                                                          | How it is known                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A controller that replaces the header with the one address it saw. Traefik does this by default.     | Leave `clientAddress.trustedProxies` empty.                                                                                                  | Ran it (run 46810363212): Traefik dropped the sender's `X-Forwarded-For`, `X-Real-IP` and `X-Forwarded-Proto`, and sent the sender's own address alone and `http`. Checked in CI: `a forged address does not become the rate-limit key`. In both the sender was a pod, so the address Traefik saw was a pod's.                                                                              |
| A controller that appends to what the client sent, with nothing in front of it.                      | Set the controller to replace the header. Or set `clientAddress.header` to a header the controller overwrites. Leave `trustedProxies` empty. | Not run with any controller. Left alone, a client that sends its own header arrives with two values and gets no address, so such clients share one limit. A client that sends none arrives with one value, which is taken (the first two rows of the next table).                                                                                                                           |
| A load balancer in front of the controller, and the controller appends the balancer's address.       | List the balancer's addresses in `clientAddress.trustedProxies`. Tell the controller to trust the balancer too.                              | Ran it (run 46810363212) for Traefik's side: with `forwardedHeaders.trustedIPs` naming the sender, Traefik appended the sender's address to the list it was sent and passed `X-Real-IP` through. The server behind such a chain on a cluster: not run.                                                                                                                                      |
| A load balancer that reaches the pod directly and passes HTTP through unchanged, with no controller. | Do not use this setup. Put a proxy in front that overwrites both `X-Forwarded-For` and `X-Forwarded-Proto`.                                  | From review; not run. The balancer leaves both headers to the client. One `X-Forwarded-For` value is taken as sent (the first row of the next table), so a caller picks its own address: it gets around every limit kept per address, or uses up someone else's. It can also claim `https` (read in `apps/server/src/auth/auth.ts` for the address header; see "The network policy" below). |

Every controller but Traefik: not run.

**Two rules for `trustedProxies`.**

1. **The controller's own address is never in the header.** The last proxy is the connection's source, not an entry. So do not list the controller, or the pod range it runs in. List only proxies in front of it.
2. **A range must never hold clients or pods.** Anyone inside it can pick their address, or loses theirs. A range with prefix `/0`, such as `0.0.0.0/0` or `::/0`, holds everyone, so the server refuses it at start (checked by `packages/core/src/config/config.test.ts`: `a trusted proxy that is not an address or a range is refused`). The chart's pattern lets it through (checked here: the render).

In these examples a client is in `198.51.100.0/24`, the load balancer in front of the controller is in `203.0.113.0/24`, and `192.0.2.1` is a value a client wrote itself. None is a pod range. Each row was run here against Better Auth 1.7.29's own address parser, `getIPFromHeader`, with no cluster (checked here).

| `X-Forwarded-For` as it arrives        | `trustedProxies`                               | The address the server takes | Why                                                                                |
| -------------------------------------- | ---------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------- |
| `198.51.100.7`                         | empty                                          | `198.51.100.7`               | One value is taken as sent.                                                        |
| `192.0.2.1, 198.51.100.7`              | empty                                          | none                         | Two values and no proxy to believe.                                                |
| `198.51.100.7, 203.0.113.9`            | `203.0.113.0/24`, the balancer                 | `198.51.100.7`               | The balancer is skipped, and the entry before it is the client.                    |
| `192.0.2.1, 198.51.100.7, 203.0.113.9` | `203.0.113.0/24`, the balancer                 | `198.51.100.7`               | The rightmost entry that is not a trusted proxy. What the client wrote is ignored. |
| `192.0.2.1, 198.51.100.7`              | `198.51.100.0/24`, **wrong: it holds clients** | `192.0.2.1`                  | The client itself is skipped as a proxy, so the value it wrote is believed.        |
| `198.51.100.7`                         | `198.51.100.0/24`, **wrong: it holds clients** | none                         | The range covers the client itself.                                                |

A client with no address shares one limit with every such client.

**Setting the list.**

- In a values file:

  ```yaml
  clientAddress:
    trustedProxies:
      - 203.0.113.0/24
  ```

- The chart refuses an entry that holds anything but hex digits, dots, colons and one `/<prefix>`, so `example.com` is refused (checked by `deploy/chart/check.mjs`: `a trusted proxy that is not a range is refused`; checked here). A name made only of those characters, such as `bad.cafe`, renders (checked here). The server refuses it at start: see the last bullet.
- `--set clientAddress.trustedProxies={}` does not clear the list. It gives a list holding one empty string, which the chart refuses. To clear it use a values file, or `--set-json 'clientAddress.trustedProxies=[]'` (both checked here).
- The chart also refuses an address with a zone, such as `fe80::1%eth0` (checked here). The server itself refuses at start what the chart's pattern lets through: text made of those characters that is not an address or range, a range with prefix `/0`, and an IPv4-mapped IPv6 address with a prefix above 32 (read in `packages/core/src/config/config.ts`, `isAddressOrRange`; see "Client addresses" for the tests).

**A Service in front of the controller can hide every client.** By default a Service of type `NodePort` or `LoadBalancer` replaces the packet's source address with a node's before the controller sees it, so every client arrives as a node. Some cloud balancers replace it with their own instead (both inferred from Kubernetes' tutorial "Using Source IP"; not run). No setting of this chart recovers the address then. Set the Service's `externalTrafficPolicy` to `Local`, which the same page says keeps the client's address, or use a balancer that passes the address on. CI's Traefik had neither kind of Service, so none of this was run.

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

| Your controller                                               | Set                                                                 | How it is known                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs as pods in its own namespace                             | `networkPolicy.ingressNamespace: <that namespace>`                  | Checked in CI: `the app cannot be reached around the controller`. A pod in another namespace timed out, and a pod in the controller's namespace got an answer.                                                                                                                                                                                                                              |
| Runs on the host network                                      | `networkPolicy.from` with an `ipBlock` for the nodes' addresses     | Not run. Most network plugins treat such a pod's traffic as the node's (inferred from Kubernetes' "Network Policies" page, which calls the behaviour undefined).                                                                                                                                                                                                                            |
| A load balancer reaches pods directly, with no controller pod | `networkPolicy.from` with an `ipBlock` for the balancer's addresses | Not run. Whether the policy sees the balancer's address or a rewritten one depends on the network plugin and the cloud (inferred from the same page). A balancer that passes HTTP through unchanged must not be the source: put a proxy that overwrites `X-Forwarded-For` and `X-Forwarded-Proto` in front, or do not use this setup (see the last row of the first table of this section). |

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
- **With `networkPolicy.enabled=false`, nothing limits who reaches the meter's port** either. `assistant.meter.from` is not required and does nothing, and the meter listens on `0.0.0.0` (read in `_helpers.tpl`, `networkpolicy.yaml` and `deployment.yaml`). The meter's access key and a live turn's token are then the only guards, so any pod can open connections to it but cannot spend.
- The pod's own node always reaches it, whatever the policy says (inferred from Kubernetes' "Network Policies" page). The kubelet's probes still passed under the policy (ran it: run 46810363212).
- This policy sets no egress rule, so it does not limit where the server connects (checked by `deploy/chart/check.mjs`: `only the ingress namespace reaches the app`). Another policy in the namespace still can.
- `kubectl port-forward` may get around the policy. See `pods/portforward` in section 3. Not run.

### Rules for any controller

The controller stands where Caddy stands in the compose stack. It must meet the rules in [`README.md`, "If you put your own proxy in front"](README.md#if-you-put-your-own-proxy-in-front), under "A proxy that replaces Caddy":

- Overwrite `X-Forwarded-Proto` with what it served. Never append to it.
- Allow request bodies of 50 MiB on `/api/import`, and 8 MiB on the other `/api/` paths and `/mcp`.
- Allow a read timeout of 120 seconds on `/api/import` and `/api/export`.
- With the assistant on, do not buffer or compress the response of `/api/assistant/chats/`, and allow more than 15 seconds between two reads. [`README.md`, "The assistant (not finished)"](README.md#the-assistant-not-finished) says what Traefik's and ingress-nginx's defaults do, read from their documentation and not run.
- Log no request body for the paths listed there.

Traefik was checked in CI for the address and for `X-Forwarded-Proto` only, on its plain-HTTP entry point, from pods inside the cluster. Its body limits, timeouts and access log: not run.

## 7. Upgrade

1. Back up first (section 8).
2. Upgrade, with the same values file:

   ```sh
   helm upgrade aios oci://ghcr.io/jrmatherly/ai-os-multiuser/charts/aios --version <new version> \
     -n aios -f values.yaml --wait --timeout 5m
   ```

   Not run from the public registry: the first release has not been tagged. From a checkout, name `deploy/chart` and your image, as in section 4. That form is what CI runs (checked in CI: `an upgrade replaces the pod and passes`).

   **With the assistant on, follow [`ASSISTANT.md`, "A new server version"](ASSISTANT.md#a-new-server-version) instead.** The sandbox image moves with the server, and the command needs `-f assistant.yaml` too: without it the upgrade turns the assistant off.

What happens:

- **The site is down while it upgrades.** The old pod stops before the new one's init container migrates, so no old server runs against a new schema (read in `deploy/chart/templates/deployment.yaml`: one replica, `Recreate`; ran it: run 46810363212, where no sample showed the old server beside the new pod). It is down for as long as the migrations take.
- **Every personal space locks.** The new pod is a new process. People unlock again with their passphrase (see "Locking" in [`README.md`, "Limits"](README.md#limits)).
- **A failed upgrade is an outage until you fix it.** The old pod is gone before the new init container runs. If the migration fails, no server runs at all (checked in CI: `a failed migration fails the upgrade and says nothing secret`, which sees no running `app` container).
  - `helm upgrade --wait` exits non-zero (checked in CI, the same check). In the plan's first run of it, Helm ended at its timeout with `context deadline exceeded` (ran it: run 46810363212).
  - The cause is in the init container's log, which held no password and no database URL in that check:

    ```sh
    kubectl -n aios logs deploy/aios -c migrate
    ```

    CI reads the same log by the pod's name (read in `deploy/chart/ci/install-test.sh`). The `deploy/aios` form was not run.

  - The init container was restarted three times within Helm's 90-second wait (ran it: run 46810363212). Whether the pod goes on retrying after Helm gives up: not run. Give `--timeout` more than your migration needs.
  - **Do not `helm rollback`.** Each migration commits by itself, so the ones before the one that failed are already in the database, which may now be newer than the old code (read in `packages/core/src/db/migrate.ts`: `apply` runs each migration in its own transaction). Fix forward, or restore the backup.
  - After the cause is fixed, delete the pod. In the check, a new pod was Ready within 60 seconds of the right Secret going back (read in `deploy/chart/ci/install-test.sh`, part of the same check).
  - Or restore the backup (section 8).
- **Going back across a migration is a restore, not `helm rollback`.** Nothing undoes a schema change: a migration has only a forward step (read in `packages/core/src/db/migrate.ts`). And the old code reports ready on a newer schema, because `/readyz` asks only whether the database records the last migration that code knows (read in `apps/server/src/http/routes/health.ts`). So a rollback would look healthy while old code runs on a schema it was never run against. Not run.
- **Do not use `--rollback-on-failure` on an upgrade that carries a migration**, for the same reason: it rolls back to the previous release on failure (checked here: `helm upgrade --help`). Not run.
- A migration stopped part-way is safe to run again: each migration is one transaction, and one that is recorded is skipped (read in `packages/core/src/db/migrate.ts`; not run part-way). The init container exits at once on `SIGTERM` (read in `apps/server/src/migrate-all.ts`; checked in CI: `a pod deleted while migrating goes within 30 seconds`, on a pod that was waiting for the migration lock, before any migration ran).

## 8. Backups

Back up two things, and keep them apart:

1. **The database.** A dump made as a superuser, which reads both schemas: `aios_owner` cannot read the schema `auth`. Or your own backup tool. What the dump holds and what it does not is in [`README.md`, "Backups"](README.md#backups). The `pg_dump` there was checked on the compose stack. A dump from a cluster: not run.

   For a PostgreSQL you reach over the network as a superuser, the same dump is:

   ```sh
   (umask 077 && pg_dump -h <host> -U <superuser> aios > "aios-$(date +%Y%m%d-%H%M%S).sql")
   ```

   Not run. It is the command of "Backups" without the `podman compose exec`, with a host.

   **On the CloudNativePG example this command has no one to log in as.** The example does not set `enableSuperuserAccess` (read in `deploy/examples/cloudnative-pg.yaml`), and that field is "disabled by default": the operator then sets the password of `postgres` to NULL (inferred from the API reference of CloudNativePG 1.30.2, `docs/src/cloudnative-pg.v1.md`). So the superuser has no login over the network there. Make the dump from inside the primary pod, or use CloudNativePG's own backup. Neither was run, and this page gives no command for either.
2. **The pepper and the auth secrets**, offline, away from the database's backups. Section 3 has you copy them before the first install.

**A cluster backup tool that captures Secrets puts the pepper beside the database.** That is the case the pepper exists to prevent: whoever holds both can guess passphrases against the stored keys offline (read in the research record, "Threat model"), and can read every scheduled prompt and every answer written at its time, and every note in an Automation folder that is on, with nothing to guess (read in `packages/core/src/schedules/key.ts` and `packages/core/src/keys/folder-key.ts`). Velero is the example. It includes every object by default, Secrets too (inferred from Velero's "Resource filtering" page). Exclude the pepper's Secret:

```sh
kubectl -n aios label secret aios-pepper velero.io/exclude-from-backup=true
```

- The label and its effect are inferred from the same Velero page. Checked here with `kubectl label --local`: the Secret gets the label. Not run on a cluster, and not run with Velero.
- An etcd snapshot holds the pepper too (section 3).
- The same goes for `aios-app` if you want sessions and stored provider tokens kept out of that backup. What each lost secret costs is in the table of [`README.md`, "Backups"](README.md#backups).

### Restore

**Test a restore before you need one.** A restore on a cluster was not run. The steps that were checked are the compose stack's, in [`README.md`, "Restore"](README.md#restore). On a cluster they come to the steps below (inferred from those steps; not run, except where a step says otherwise).

**A restore never makes a pepper. The pepper and the auth secrets come from your offline copy. A new pepper makes every restored personal space, schedule and answer unreadable for good.**

1. Get the dump, and your offline copies of `personal_key_pepper` and `auth_secrets`. Without that copy of the pepper, stop: the personal spaces, schedules and answers in the dump cannot be opened by anyone.
2. If the release is still there, `helm uninstall aios -n aios`. Your Secrets stay (checked in CI: `uninstall leaves the operator's Secrets`).
3. Make a new, empty database on a new PostgreSQL server. In a new folder, run the block "Database passwords and URLs" of section 3, and only that block. Then run section 2. **Never run the pepper block on a restore.**

   On CloudNativePG the three password Secrets of the old database are still in `aios-db` (section 2: deleting the example leaves them). Section 2's `kubectl create secret` lines would fail with `AlreadyExists`, and the new `Cluster` would start with the old passwords while the new URL files hold new ones. So delete them first, and leave the first two lines of section 2's block out, since `aios-db` exists:

   ```sh
   kubectl -n aios-db delete secret aios-owner-password aios-auth-password aios-app-password
   ```

   Not run. If you deleted the namespace `aios-db` instead, the Secrets went with it (section 3, "What can lose or leak the pepper"), and section 2's block runs whole.

4. Load the dump as "Restore" says: drop the empty schema `auth` first, in one transaction with the load. For a PostgreSQL you reach over the network as a superuser:

   ```sh
   psql -h <host> -U <superuser> -d aios -q -v ON_ERROR_STOP=1 --single-transaction -c 'drop schema auth' -f - < aios-<date>.sql
   ```

   Not run. It is the command of "Restore" without the `podman compose exec`, with a host. On the CloudNativePG example the superuser has no login over the network (section 8), so the load is made from inside the primary pod: not run, and this page gives no command for it.

5. Copy your offline `auth_secrets` and `personal_key_pepper` into that folder. Copy them. Do not make them.
6. Replace the two Secrets that hold database URLs. `aios-app` gets the new URLs and the old `auth_secrets`:

   ```sh
   kubectl -n aios delete secret aios-app aios-owner --ignore-not-found
   kubectl -n aios create secret generic aios-app \
     --from-file=app_database_url --from-file=auth_database_url --from-file=auth_secrets
   kubectl -n aios create secret generic aios-owner --from-file=owner_database_url
   ```

7. Make sure `aios-pepper` is the pepper that goes with this database. If the Secret exists, compare it with your copy:

   ```sh
   kubectl -n aios get secret aios-pepper -o jsonpath='{.data.personal_key_pepper}' | base64 -d | cmp - personal_key_pepper
   ```

   It prints nothing and exits 0 when they match. The `base64 -d | cmp` part was checked here on a Secret's YAML, with a matching file and with another. The `kubectl get` was not run. If the Secret is missing, or differs, make it from your copy, after deleting the one that differs:

   ```sh
   kubectl -n aios create secret generic aios-pepper --from-file=personal_key_pepper
   ```

8. Install again (section 4). The server logs no token, because setup is in the dump.
9. Before you tell anyone the site is back, have one person unlock their personal space. The server starts and reports ready with a wrong pepper. While scheduled runs are on, a person who has a schedule also sees a wrong pepper: **Scheduled** shows **Decryption failed** in place of their schedules, and the app logs `error: GET /api/schedules Error` (read in `packages/core/src/schedules/key.ts` and `apps/server/src/http/errors.ts`). An unlock that answers **Decryption failed** to the right passphrase means the pepper is not the one this database was written with. Then delete `aios-pepper`, create it from the right copy with step 7's command, and delete the pod. An immutable Secret cannot be edited (section 3). Not run.

- While a wrong pepper is in place, keep people off the site. A person who sets up a personal space then gets a key wrapped under the wrong pepper, which the right one will not open (read in `packages/core/src/keys/user-keys.ts`, `saveUserKey`; not run). The same holds for a person who makes their first schedule: with the right pepper back, neither that schedule nor its answers open (read in `packages/core/src/schedules/key.ts`, `ensureScheduleKey`; not run).
- A wrong `auth_secrets` costs less: every session ends, and stored provider tokens are unreadable (see the table of [`README.md`, "Backups"](README.md#backups)).
- Restoring into the same PostgreSQL server needs the database `aios` and the three roles dropped first, since section 2's statements make them. Not run.

## 9. Limits

The server's limits are in [`README.md`, "Limits"](README.md#limits). These are the ones a cluster changes or adds.

- **One replica.** The chart runs one pod and replaces it by `Recreate`, never two at once (checked by `deploy/chart/check.mjs`: `one replica, recreated`, `replicas is refused`). `kubectl scale` to two goes around the chart, and breaks three things (inferred from "One replica" in "Limits"; not run):
  - Two unlock stores. A person unlocks in one pod and the next request reaches the other, which holds no key.
  - The key-material limit is kept per process, so it doubles.
  - Two servers starting together before setup could both run bootstrap (read in `apps/server/src/auth/bootstrap.ts`).
- **Every restart locks every personal space.** That means every upgrade, every node drain, every deleted pod, and every change to the values that changes the pod. A deleted pod stops within its grace period and its successor comes back (checked in CI: `a deleted pod stops in time and comes back`). A stopping server takes no new connection and ends at once every connection that has sent no request, so a browser's spare connection cannot hold it. A request under way may finish, and the server waits for the client to read its answer, such as an export's download (checked by `apps/server/src/http/close.test.ts`). Both get up to 125 seconds, inside the pod's 130 (read in `apps/server/src/main.ts`, `STOP_GRACE_MS`). Not run: a download through the stop of a pod, and what an ingress controller in front of the pod does with one. It was run through the stop of the app's container under Podman (see `README.md`, under "Stop the stack and keep the data").
- **No PodDisruptionBudget.** The chart has none (read in `deploy/chart/templates/`). With one pod, a budget that keeps one available would refuse every node drain. Kubernetes' own advice for a single instance is to use no budget and accept the downtime (inferred from Kubernetes' "Specifying a Disruption Budget for your Application" page).
- **A changed Secret takes effect at the next pod start.** The server reads each file once, when it starts (read in `packages/core/src/config/env.ts`). The one exception is the Secret in `assistant.openshell.tlsSecretName`, which it reads for each new connection to the gateway (read in `apps/server/src/assistant/openshell.ts`). Changing a Secret starts no new pod: a Deployment rolls only when its pod template changes (from review: the research record, "Kubernetes plan: review"). Restart with `kubectl -n aios rollout restart deploy/aios`, which locks every space.
- **Core dumps are off**, through the process's own limit (checked in CI: `core dumps are off and node is process 1`). A dump would hold the keys of unlocked spaces. On a node whose `core_pattern` pipes to a handler, the kernel hands a dump to the handler whatever the limit, so check your nodes if that matters (from review, not run).
- **Memory.** The chart requests 100m of CPU and 256Mi of memory and sets no limit (read in `deploy/chart/values.yaml`). An import can take about 300 MiB (see "Imports" in "Limits"). Set `resources` for your own load. No limit was run.
- **The pod's file system.** The root is read-only and `/tmp` is in memory, 64Mi at most (checked in CI: `the root is read-only and /tmp is not`; the size is read in `deploy/chart/templates/deployment.yaml`).
- **Readiness.** `/readyz` can hang when the database stalls, and it waits 8 seconds for a new connection before it answers `503` (see "Readiness" in "Limits"). The chart's readiness probe gives up after 6 seconds and counts either as not ready (checked by `deploy/chart/check.mjs`: `the three probes`; that a probe with no answer in time has failed is Kubernetes' rule, not run). The liveness probe calls `/healthz`, which answers whenever the process serves, so a database outage restarts no pod and locks no space (read in `deploy/chart/templates/deployment.yaml` and `apps/server/src/http/routes/health.ts`; not run).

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

- Any pull from the public registry: the first release has not been tagged. A push to, and a pull from, your own registry, and `imagePullSecrets`.
- Any cluster but kind, and any managed Kubernetes.
- Any Kubernetes version but v1.37.0 and v1.35.8, and Helm 3.
- Any controller but Traefik, and Traefik with any values but CI's, or on any entry point but its plain-HTTP one.
- A client from outside the cluster: through a node port, a load balancer, or any Service with an `externalTrafficPolicy`. Every client in CI was a pod.
- A real TLS certificate, a TLS entry point, cert-manager, and a redirect from HTTP.
- The Gateway API.
- `linux/arm64` on a cluster.
- A load balancer in front of the controller, and a controller on the host network.
- A network that does not enforce NetworkPolicy.
- Argo CD and Flux.
- Finishing setup on a cluster by token. Single sign-on and mail on a cluster.
- A backup and a restore on a cluster, Velero, and an etcd snapshot. A server started on a cluster with a wrong pepper.
- `kubectl port-forward` against the network policy, and an ephemeral container.
- A managed PostgreSQL, and TLS to the database. CloudNativePG with more than one instance, with a backup target, restored, or with a password changed through its Secret.
- A real upgrade between two released versions: CI upgrades a release to itself with a changed annotation.
- The check `a pod deleted while migrating goes within 30 seconds` with the `SIGTERM` handler removed. It passes with the handler, and it has not been shown to fail without it.
- Renovate moving the pinned digests. `deploy/Containerfile` names `node:24-slim` by tag and digest, and so do the images and the Traefik chart that CI pulls (read there, in `deploy/chart/ci/` and in the workflows; the digests were resolved with `crane digest` on 2026-12-02). So a release builds on the base the install test saw. Jobs `install` and `cloudnative-pg` passed with the pinned forms (ran it: run 46951607268, whose log shows the build resolve `node:24-slim` at its digest and Helm pull the Traefik chart at its digest; the other images' digests are in the files the run used and are not printed in its log). `renovate.json` describes how the pins move; it does nothing until the Renovate app is enabled for the repository (not run). The operator image inside CloudNativePG's release manifest is still named by tag: the manifest's checksum does not pin it (read in `cnpg-1.30.2.yaml`).

What is still open for the product, beyond this list, is in the design, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, under "Open and unverified".
