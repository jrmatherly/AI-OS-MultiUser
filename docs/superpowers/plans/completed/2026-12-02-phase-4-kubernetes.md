# Phase 4, Kubernetes: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An organization installs the server on its own Kubernetes cluster with one `helm install`, and CI shows on every change that the install passes its probes.

**Architecture:** A Helm chart at `deploy/chart/` renders one Deployment with one replica and the `Recreate` strategy, a Service, an Ingress and a NetworkPolicy. Migrations run in an init container that alone mounts the owner credential, so the old pod is gone before a schema changes, as in compose. The chart creates no Secret and no database: it takes the names of Secrets the operator made and mounts them as files. A tag `server-v<version>` publishes the image and the chart to the GitHub Container Registry. One script installs the chart into a throwaway kind cluster in CI and checks it.

**Tech Stack:** Helm 4.3.2, kubeconform 0.8.0 with Kubernetes 1.35.0 schemas, kind through `helm/kind-action`, Traefik as the test ingress controller, PostgreSQL 18, and for the database example CloudNativePG 1.30.2. The server changes are TypeScript, as phases 1 to 3.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", "Owner decisions", "### Deployment", "### Personal-space encryption" and "Phases" before any task. The "Owner decisions" table is settled. This plan covers the Helm chart in the Phase 4 row and the first line of that row's "Done when": a Helm install passes its probes.

**Skeleton:** `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`. This is the first of its four plans. Identity, recovery and the vault each get their own.

**Research:** `docs/superpowers/research/phase-4/kubernetes.md`, and "Phase 4 research (2026-12-01)" in `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`. A finding there is a lead. "Checked for this plan" below lists the ones this plan read or ran again. Any other fact a task depends on is marked **Spike first** in that task: check it before building on it, and record the result in the research record with "Ran it".

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Checked for this plan (2026-12-01)

The plan's author checked these. Each is "read" (in the file named) or "ran it".

| Fact | How |
|---|---|
| `/healthz` and `/startupz` answer with no check. `/readyz` answers 200 only when `public.aios_migrations` holds `latestMigration` | read `apps/server/src/http/routes/health.ts` |
| The server listens only after bootstrap, client pruning and seeding, and migrates at start only when it holds `MIGRATE_DATABASE_URL` or runs on PGlite | read `apps/server/src/main.ts:46-69` |
| `SIGTERM` stops the unlock store, closes the listener, closes the database and exits 0 | read `main.ts:70-77` |
| `migrate` takes a session advisory lock, applies each migration in its own transaction and skips the ones recorded, so a second run is safe. There are no down migrations | read `packages/core/src/db/migrate.ts:36-102` |
| A migration run needs `DATABASE_URL`, `AUTH_DATABASE_URL` and `MIGRATE_DATABASE_URL` (it opens all three pools), and `BETTER_AUTH_SECRETS` (`authMigrationsFor` builds the real auth object, which parses them) | read `migrate.ts:40-43`, `db/connect.ts:112-145`, `apps/server/src/migrate-all.ts:40-58`, `apps/server/src/auth/auth.ts:286` |
| A migration run never reads the pepper. Outside tests and testing helpers, only `config.ts` and `apps/server/src/http/routes/personal.ts` name `personalKeyPepper`. `loadConfig` still refuses to start without it | ran `grep -rl personalKeyPepper apps/server/src packages/core/src`: those two, plus six test files and helpers; read `packages/core/src/config/config.ts:55-58` |
| `createAuth` hands its `config` to `buildSso` (`SsoDeps.config: Config`) and to `MCP_RESOURCE(config: Config)` | read `apps/server/src/auth/auth.ts:855,861`, `auth/sso-rules.ts:31`, `connector/resource.ts:4` |
| Under Vitest, Better Auth gives `127.0.0.1` when no address resolves, because `NODE_ENV` is `test`. The shared bucket `no-trusted-ip` appears only in production | read `getIP` in the installed `ip.mjs`; a reviewer read Vitest's `process.env.NODE_ENV ??= "test"` |
| Biome's `files.includes` holds `deploy/**`, and Biome 2.6.9 fails to parse a YAML file with Helm template actions | read `biome.json`; a reviewer ran Biome on such a file: 7 parse errors |
| Every setting reads from `NAME` or `NAME_FILE`, never both, with trailing whitespace trimmed | read `packages/core/src/config/env.ts:8-23` |
| The server passes Better Auth `ipAddressHeaders: [config.clientIpHeader]` and no `trustedProxies` | read `auth.ts:412` |
| Better Auth 1.7.29's `getIPFromHeader`: with no trusted proxies, a header holding two addresses gives no address. With `trustedProxies: ["10.42.0.0/16"]`, `192.0.2.1, 203.0.113.9` gives `203.0.113.9`, the rightmost untrusted hop. `192.0.2.1, 10.42.0.9, 10.42.0.7` gives `192.0.2.1`: when every hop to the right is trusted, a forged leftmost value wins | ran it against the installed `@better-auth/core/dist/utils/ip.mjs` |
| Unlock is refused unless the first value of `X-Forwarded-Proto`, or else the request URL, is `https`, except when `PUBLIC_URL` is a localhost address | read `personal.ts:37-41` |
| The image runs `node dist/main.js` as uid 1000 and exposes 8787. Compose adds a read-only root, no capabilities and `ulimits: {core: 0}` | read `deploy/Containerfile:29-36`, `deploy/compose.yaml:5-9,74` |
| The server's production dependencies hold no native module, so the build stage of the image does not depend on the target architecture | ran `find node_modules/.pnpm -name '*.node'`: only `rolldown`, `lightningcss` and `fsevents`, all build tools |
| The research's scratch chart still lints and renders a Deployment, a Service and an Ingress on Helm 4.3.2 | ran `helm lint` and `helm template` with `KUBECONFIG` set to the kept empty file |
| Helm 4.3.2: without `--wait` the default is `hookOnly`, and `--wait` alone means `watcher`. `--timeout` defaults to 5 minutes | ran `helm install --help` |
| A values schema with `additionalProperties: false` refuses `--set replicas=2` and an unlisted `env` name. It also refuses `global`, which Helm passes to a subchart, and any key under a map it closes, such as `nodeSelector.disk` | ran `helm template` on a scratch chart with `KUBECONFIG=/dev/null` |
| `urlParse` gives `hostname` without the port and `host` with it | the same scratch chart |
| With a trusted range that covers the client, a single-value header gives no address: `10.42.0.7` with `10.42.0.0/16` trusted | ran it against the same Better Auth file |
| No workflow builds a server image. CI already runs containers with `docker` on GitHub's Linux runners | read `.github/workflows/ci.yml`, `desktop.yml`, `desktop-release.yml` |
| `kind` is not installed on this Mac. `helm`, `kubectl`, `kubeconform` 0.8.0 and `actionlint` are | ran `command -v` |

Not checked, and so a spike in the task named: anything a cluster does (Task 1), what an ingress controller sends to the app (Task 1, spike 4), whether kind's network enforces a NetworkPolicy (Task 1, spike 5), the multi-architecture build (Task 7), CloudNativePG (Task 9).

## Calls made in this plan

The spec does not settle these. Each is open to the owner's correction. The owner decided calls 7 and 12 to 16 on 2026-12-01, on the plan's recommendations, and they are in the spec's "Owner decisions" table.

1. **The chart lives at `deploy/chart/`** and is named `aios`. The guide is `deploy/KUBERNETES.md`, beside `DESKTOP.md` and `CONNECTOR.md`.
2. **Migration is an init container, with `Recreate`.** A hook Job would run while the old pod still serves, so old code would meet a new schema during every upgrade. The cost: the pod's spec names the owner Secret for the pod's whole life. It is mounted into the init container only.
3. **Three Secrets, by name, all required:** `secrets.app` (keys `app_database_url`, `auth_database_url`, `auth_secrets`), `secrets.pepper` (key `personal_key_pepper`) and `secrets.owner` (key `owner_database_url`). The pepper has its own Secret so that it can be backed up and restricted apart from the rest, and so the init container never mounts it. Three optional ones: `secrets.bootstrap` (`bootstrap_admin_email`, `bootstrap_admin_password`), `secrets.oidc` (`auth_oidc_providers`) and `secrets.smtp` (`smtp_url`). The required keys are compose's file names. The three optional Secrets' keys are new names: compose has no such files.
4. **The migration stops needing the pepper** (Task 2). It still needs the auth secrets, because it builds the real auth object to read its schema.
5. **Database URLs stay whole URLs.** The operator writes them into the Secrets. No password-file setting is added: the research found no evidence that the step is error-prone, and Task 9 shows it with CloudNativePG.
6. **The client's address comes from `X-Forwarded-For`** (Tasks 3 and 5). The chart sets `CLIENT_IP_HEADER=x-forwarded-for`. `clientAddress.trustedProxies` is empty by default, which is right when the controller replaces the header with the one address it saw. It is filled only with proxies in front of the controller, such as a load balancer whose address the controller appends. The controller's own address never appears in the header, and a range that holds clients or pods lets them forge an address ("Checked for this plan").
7. **A NetworkPolicy is on by default** (decided by the owner, 2026-12-01) and admits the app port only from the ingress controller, which the operator must name: by namespace, or by a list of raw peers for a controller on the host network or a load balancer that reaches pods directly. The app trusts `X-Forwarded-Proto` and the address header as they arrive, so a pod that can reach port 8787 directly can claim HTTPS and any address. `networkPolicy.enabled=false` turns it off for a cluster whose network does not enforce policies.
8. **The chart ships an Ingress and no Gateway API route.** `ingress.enabled=false` leaves routing to the operator. The guide carries an `HTTPRoute` example marked "not run". No controller-specific annotation is set by default.
9. **No PodDisruptionBudget.** On one replica it either protects nothing or blocks every node drain. The guide says so.
10. **`replicas` is not a value.** The schema refuses it.
11. **Core dumps are turned off in the chart's command**, since a Kubernetes container has no ulimit field: `sh -c 'ulimit -c 0 && exec node dist/main.js'`.
12. **The image is `ghcr.io/jrmatherly/ai-os-multiuser/server`** and the chart is pushed to `oci://ghcr.io/jrmatherly/ai-os-multiuser/charts`. Both carry the server's version and nothing else: no `latest`, so nothing moves under an install. *Decided by the owner, 2026-12-01.*
13. **A release is a signed tag `server-v<version>`,** as the desktop app's is `desktop-v<version>`. The version is `apps/server/package.json`'s, 0.1.0 today. The chart's `version` and `appVersion` equal it. *Decided by the owner, 2026-12-01.*
14. **The image is built for `linux/amd64` and `linux/arm64`,** with the build stage on the runner's own architecture. *Decided by the owner, 2026-12-01.*
15. **The proof is CI, on kind.** No cluster is created on the owner's Mac, and nothing is installed on the owner's home cluster. *Decided by the owner, 2026-12-01.*
16. **Traefik is the controller the tests use.** The chart depends on no controller. Ingress NGINX is retired (reported by the research, not re-read). *Decided by the owner, 2026-12-01.*
17. **CI builds with `docker`,** as `ci.yml` already does. The owner's decision "Podman, never Docker Desktop" is about a person's machine and its licence.
18. **The chart check is a Node script** with one new root dev dependency, `yaml`. Asserting on rendered YAML with `grep` would pass on a key in the wrong container.

## Global Constraints

- **Settled, not to be reopened:** one server replica; a public server image on the GitHub Container Registry; Podman and never Docker Desktop on a person's machine; secrets as mounted files.
- **Never touch a cluster that is not the test's own.** No task runs `kubectl` or `helm` against a real cluster. The current kubectl context on the owner's Mac may be his home cluster. Rendering commands (`helm lint`, `helm template`, `kubeconform`) run with `KUBECONFIG=/dev/null`. Cluster commands run only inside the `kubernetes` workflow, and `install-test.sh` refuses any context but `kind-aios-ci` and passes that context to every command.
- **Never on the owner's Mac:** a container or a Podman machine started for this plan, `sudo`, opening `deploy/secrets/` or `deploy/.env`, touching the volumes `aios_*` and `aios-scratch_*`.
- **The chart creates no Secret.** No template has `kind: Secret`, and none calls `lookup`, `randAlphaNum`, `randBytes` or `genPrivateKey`. A missing Secret name fails the render with a message that names the value.
- **Secrets reach the server as files.** Every setting that holds a secret is passed as `NAME_FILE`. No rendered `env` entry carries a URL, a secret, a pepper or a password.
- **The app container never holds the owner URL.** `MIGRATE_DATABASE_URL_FILE` and the owner volume appear in the init container only.
- **The init container never holds the pepper.**
- **One replica, `Recreate`.** Never a `RollingUpdate`, never two pods.
- **Pod security.** Both containers: `runAsNonRoot: true`, `runAsUser: 1000`, `runAsGroup: 1000`, `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile.type: RuntimeDefault`. The pod: `automountServiceAccountToken: false`, `enableServiceLinks: false`, `fsGroup: 1000`. The test namespace enforces the `restricted` Pod Security Standard.
- **Pinned versions.** Helm 4.3.2 and kubeconform 0.8.0 in `mise.toml` and in the workflows. PostgreSQL 18. Every action in a workflow is pinned to a commit with its version in a comment, as `desktop-release.yml` does. Read each commit with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>`. When the answer's `object.type` is `tag`, the tag is annotated: read the commit with `git/tags/<sha>`.
- **CI logs are public.** `install-test.sh` never uses `set -x`, makes every Secret with `--from-file` from files under `$RUNNER_TEMP`, and prints at most the last 50 lines of a container's log on failure. Its secrets are throwaway values.
- **Names in examples are generic:** `aios.example.com`, `192.0.2.0/24` and `203.0.113.0/24` for addresses.
- **Every statement in `deploy/KUBERNETES.md` says how it is known:** checked in CI (name the check), read in a named file, inferred from a named document, or not run.
- **Every rule in `.claude/rules/server.md` and in phases 1 to 3's Global Constraints still holds.**

## Conventions for every task

- **Branch:** `phase-4-kubernetes`, created in Task 1 from `main` after this plan has merged. One commit per task. Stage only the files the task names.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, see them pass, run the whole suite, commit.
- **Run commands, local:** `docker start aios-test-pg`, then `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/server test <pattern>` (and `@aios/core`), `pnpm turbo run typecheck`, `RTK_DISABLED=1 pnpm lint` under `set -o pipefail`, `KUBECONFIG=/dev/null node deploy/chart/check.mjs`, `actionlint`. One suite at a time. Do not set `CI` locally.
- **Run commands, cluster:** there is no local cluster. Push the branch and open a pull request, ready for review. The `kubernetes` workflow runs `deploy/chart/ci/install-test.sh`. Read the result with `gh run view <id> --log-failed`. A cluster check counts as run only when a workflow run shows it, and the task's commit message or the research record names the run id.
- **Test lists.** Each test is a name and the exact result it asserts. One per line.
- **A behaviour's test must fail when the behaviour is removed.** Remove it once and watch the test fail before the commit. For a cluster check that means one pushed commit that breaks it, and its failing run id in the research record.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use.
- **Spikes** are recorded in the research record under `### Kubernetes plan, Task <n>` with the status word "Ran it" and the run id.

## Review Focus

Failure modes the spec implies and an operator would hit. Each has a test in the task named.

1. **The install runs before the database is reachable, or with a wrong owner password.** The init container fails, `helm install --wait` exits non-zero, no app container starts, and the init container's log holds no URL and no password. Fixing the Secret and deleting the pod brings it to Ready. Task 6.
2. **The chart is rendered twice by a GitOps tool, or uninstalled.** Two renders are byte-identical, no render holds a Secret, and after `helm uninstall` the operator's Secrets are still there. A new pepper would lose every personal space for good. Tasks 4 and 6.
3. **Someone asks for two replicas.** `--set replicas=2` fails the render. The guide says what `kubectl scale` would break. Task 4.
4. **A client sends its own `X-Forwarded-For`, `X-Real-IP` or `X-Forwarded-Proto`.** Its rate-limit key is its real address, and plain HTTP is not taken for HTTPS. Tasks 3 and 5.
5. **The pod is deleted or its node is drained.** The pod stops within its grace period, a new one is Ready within 60 seconds, and the guide says every personal space is locked. Task 6.

## Landing Order

```
1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 10
                    9 after 6, before 10
```

Task 1 builds the workflow and the cluster fixture that every later cluster check uses. Tasks 2 and 3 touch only the server, and go one after the other: both edit `config.ts`, `config.test.ts`, `auth.ts` and `deploy/README.md`, and Task 3's field belongs to the type Task 2 makes. Tasks 4, 5 and 6 edit the same chart and script, so they go one after another. Task 7 needs the owner for the first tag. Everything before it is buildable without the owner.

## File Structure

```
deploy/chart/
  Chart.yaml  values.yaml  values.schema.json  .helmignore
  templates/_helpers.tpl        names, labels, the shared env and security context
  templates/deployment.yaml     the init container, the app container, the probes
  templates/service.yaml
  templates/ingress.yaml
  templates/networkpolicy.yaml
  templates/NOTES.txt           the first administrator, and what an upgrade does
  check.mjs                     renders the chart and asserts on the result. No cluster
  ci/values.yaml                the values the cluster test installs with
  ci/postgres.yaml              postgres:18 with initdb/roles.sh, for the test only
  ci/install-test.sh            installs into kind-aios-ci and checks it
deploy/examples/cloudnative-pg.yaml   a database on CloudNativePG 1.30.2 (Task 9)
deploy/KUBERNETES.md            install, secrets, database, backups, upgrade, limits
deploy/Containerfile            the build stage runs on the build platform
deploy/compose.yaml             migrate loses the pepper
.github/workflows/kubernetes.yml       render check, then the cluster test
.github/workflows/server-release.yml   the tag that publishes the image and the chart
packages/core/src/config/config.ts     MigrationConfig, loadMigrationConfig, clientIpTrustedProxies
apps/server/src/migrate-all.ts         loads the migration config
apps/server/src/auth/auth.ts           passes trustedProxies
mise.toml                       helm and kubeconform
```

---

### Task 1: A cluster in CI that runs the server

Nothing in this repository has ever run on a Kubernetes API server. The research rendered a scratch chart and stopped there. This task gets the real image to Ready on kind with that scratch chart, and answers six questions the chart's design rests on. The workflow, the database fixture and the script stay. The scratch chart is replaced in Task 6.

**Files:**
- Create: `.github/workflows/kubernetes.yml`, `deploy/chart/ci/postgres.yaml`, `deploy/chart/ci/install-test.sh`
- Modify: `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `deploy/Containerfile`; `deploy/initdb/roles.sh`; the scratch chart `docs/superpowers/research/phase-4/scripts/kubernetes/aios/`.
- Produces:
  - Workflow `kubernetes`, on `pull_request` and on `push` to `main`, with `paths` covering everything the image is built from and the chart: `deploy/**`, `apps/server/**`, `apps/web/**`, `packages/**`, `.claude/skills/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `mise.toml` and its own file. Because of the filter it must not be made a required check: a pull request that skips it would wait forever. `permissions: contents: read`. One job here, `install`, on `ubuntu-latest`, `timeout-minutes: 30`: check out, `docker build -f deploy/Containerfile -t aios:ci .`, create the cluster with `helm/kind-action` and `cluster_name: aios-ci`, `kind load docker-image aios:ci --name aios-ci`, install Helm 4.3.2, run `deploy/chart/ci/install-test.sh`. On failure it prints `kubectl --context kind-aios-ci -n aios get pods,events` and the logs of every container.
  - `install-test.sh [chart directory, default deploy/chart]`. `set -euo pipefail`. Its first statement: exit 1 with "refusing: the context is not kind-aios-ci" unless `kubectl config current-context` prints exactly `kind-aios-ci`. It defines `k() { kubectl --context kind-aios-ci "$@"; }` and `h() { helm --kube-context kind-aios-ci "$@"; }`, with no namespace in them because the script also works in `traefik`, `echo` and `client`, and calls nothing else against the cluster. Each check is a function named for what it asserts and prints `ok: <name>` or `FAILED: <name>` with the evidence, then exits 1.
  - What the script sets up, in order: namespace `aios` labelled `pod-security.kubernetes.io/enforce=restricted`; three random role passwords and one for the `postgres` superuser (`openssl rand -hex 24`: hex, so a password needs no escaping inside a URL); Secret `aios-db-passwords` and ConfigMap `aios-initdb` made from `deploy/initdb/roles.sh`; `postgres.yaml`; wait for the roles as compose's health check does; Secrets `aios-app`, `aios-pepper` and `aios-owner` with the keys from "Calls made in this plan" 3, the URLs pointing at `postgres.aios.svc:5432/aios`, the auth secret `1:` followed by `openssl rand -base64 32`, the pepper `openssl rand -base64 32`.
  - `postgres.yaml`: a Deployment and Service named `postgres`, image `postgres:18`, `POSTGRES_PASSWORD_FILE` set as compose does, the four password files mounted at `/run/secrets/` where `roles.sh` reads them, `roles.sh` at `/docker-entrypoint-initdb.d/`, and an `emptyDir` at `/var/lib/postgresql`, the path compose uses for this image. `automountServiceAccountToken: false`: the token would otherwise be mounted under `/run/secrets` too. It should meet the `restricted` standard with `runAsUser: 999` and `fsGroup: 999` (from review, not run: spike 1 shows it). It is a test fixture and the guide says so.

Decisions:
- In this task the script installs the scratch chart, with `--set image=aios:ci`, the Secret names above and `imagePullPolicy` left at its default (the tag is not `latest`, so the kubelet uses the loaded image). The scratch chart mounts one app Secret holding four keys, so this task makes `aios-app` with the pepper in it too. Task 6 splits it.
- The scratch chart has no `imagePullPolicy`, no core-dump command and no NetworkPolicy. Spikes 2, 3 and 5 need them: add them to a copy under `$RUNNER_TEMP`, not to the kept research script.
- `helm install aios <chart> --wait --timeout 5m`. Never `--rollback-on-failure`: a failed install must stay for the failure step to print.
- **Spike first**, each answered by a workflow run and recorded with its run id:
  1. **Order and readiness.** The init container finishes before the app container starts, the pod reaches Ready, and `helm install --wait` exits 0 only then. Record the seconds from install to Ready. If the Secret files are not readable by uid 1000 with `defaultMode: 0440` and `fsGroup: 1000`, record what mode works under the `restricted` standard.
  2. **Core dumps and signals.** With the command `sh -c 'ulimit -c 0 && exec node dist/main.js'`, `/proc/1/cmdline` in the app container starts with `node`, `/proc/1/limits` shows `Max core file size` with soft and hard limits of 0, and `kubectl delete pod` returns in under 20 seconds. If `sh` stays as process 1, the pod takes its whole grace period to stop: then set the limit another way and say so in "Calls made in this plan". Also delete a pod while its init container is still migrating (hold it there with a wrong database host) and record how long the pod takes to go. `node` as process 1 ignores `SIGTERM` until a handler is registered (inferred from how Linux treats process 1), `main.ts` registers its handlers only after it listens, and `migrate-all.ts` registers none. If that deletion takes the whole grace period, Task 4 adds the handlers named there.
  3. **Upgrade order.** Run `helm upgrade --wait` with one changed pod annotation while a loop lists the pods every half second. Record whether any sample shows the old pod's `app` container running while the new pod exists. `Recreate` promises none (Kubernetes' Deployment documentation, not re-read). If a sample shows both, stop and report: the design rests on this.
  4. **What a controller sends.** Install Traefik with its chart and a `traefik/whoami` echo server behind an Ingress. From a pod outside the namespace, send through Traefik's plain-HTTP entry point with `X-Forwarded-For: 192.0.2.1`, `X-Real-IP: 192.0.2.2` and `X-Forwarded-Proto: https`. Record the three headers as the echo server received them, and the address Traefik's own pod has. Expected, and what Tasks 5 and 6 assume: `X-Forwarded-For` is the sender's real address alone, and `X-Forwarded-Proto` is `http` (a reviewer read Traefik's `forwarded_header.go`: for a peer it does not trust it deletes the incoming `X-Forwarded-*` headers. Not run). Repeat with Traefik's `forwardedHeaders.trustedIPs` set to the sender's address, to see the appended form. If the default sends the client's own `X-Forwarded-For` through unchanged, call 6 is wrong: stop and report. If it appends, Task 6 trusts one address that is not the sender's, and the guide's table changes to match.
  5. **NetworkPolicy.** Apply a policy that admits port 8787 only from Traefik's namespace. From a pod in a third namespace, `GET http://aios.aios.svc/healthz` must time out, and through Traefik it must answer. If kind's network does not enforce it, record that, and Task 5 creates the cluster with a network that does or drops the live check and says "not run".
  6. **A failed migration.** Replace `aios-owner` with a wrong password and upgrade with a new pod annotation and `--wait --timeout 90s`. The annotation matters: a changed Secret alone starts no new pod, and Helm would exit 0. Record Helm's exit code and message, the pod's status, and what the init container logged.
- If spike 1 fails for a reason the scratch chart cannot fix in a day, stop and report before Task 4.

- [ ] **Step 1:** `git switch -c phase-4-kubernetes main`. Write the workflow, the fixture and the script up to `helm install --wait` and one check, `the pod is Ready with no restart`. Run `actionlint` and `shellcheck deploy/chart/ci/install-test.sh` if `command -v shellcheck` finds it.
- [ ] **Step 2:** Push and open a pull request. Expected: the `install` job passes. Break it once (point `aios-app`'s `app_database_url` at a wrong host) and see the job fail at `--wait`, then put it back.
- [ ] **Step 3:** Add spikes 2 to 6 as steps of the script, one push each or together. Read each answer from the run's log.
- [ ] **Step 4:** Record all six in the research record with run ids. Apply the matching decision for each one that did not come out as expected.
- [ ] **Step 5:** Commit: "Run the server on a kind cluster in CI and record what the chart rests on".

### Task 2: Migrate without the pepper

`loadConfig` refuses to start without `PERSONAL_KEY_PEPPER`, so today the migration container must mount it beside the owner credential. Nothing in a migration reads it.

**Files:**
- Modify: `packages/core/src/config/config.ts`, `packages/core/src/config/config.test.ts`, `packages/core/src/index.ts` (the export), `packages/core/src/db/migrate.ts`, `packages/core/src/db/connect.ts`, `apps/server/src/migrate-all.ts`, `apps/server/src/auth/auth.ts`, `apps/server/src/auth/sso-rules.ts`, `apps/server/src/connector/resource.ts`, `apps/server/src/migrate-all.test.ts`, `deploy/compose.yaml`, `deploy/README.md`

**Interfaces:**
- Consumes: `schema`, `readEnv`, `Config`, `loadConfig` in `config.ts`.
- Produces, in `config.ts`, both exported from `@aios/core`:
  ```ts
  /** Everything a migration reads. The pepper is not in it. */
  export type MigrationConfig = Omit<Config, "personalKeyPepper">;
  export function loadMigrationConfig(env?: NodeJS.ProcessEnv): MigrationConfig;
  ```

Decisions:
- `loadMigrationConfig` applies every rule `loadConfig` applies except the pepper's. It does not read `PERSONAL_KEY_PEPPER` or `PERSONAL_KEY_PEPPER_FILE` at all, so a file that is not mounted cannot fail it. Share the body with `loadConfig`. Do not copy it.
- The parameter type of `migrate`, `openDatabase`, `openPglite`, `openPostgres`, `migrateAll`, `authMigrationsFor` and `createAuth`'s `config` becomes `MigrationConfig`. So does what `createAuth` hands its `config` to: `SsoDeps.config` in `sso-rules.ts`, with any function there that takes it, and `MCP_RESOURCE` in `connector/resource.ts`. If the typecheck names another, widen that one too. No body changes. A `Config` is still accepted, so `main.ts`, `standalone.ts` and every test compile unchanged. The typecheck is the proof that none of them reads the pepper.
- `migrate-all.ts`'s entry point calls `loadMigrationConfig()`.
- `compose.yaml`: `PERSONAL_KEY_PEPPER_FILE` moves from the shared `x-app` environment to the `app` service, and `personal_key_pepper` leaves the `migrate` service's `secrets`.
- `deploy/README.md`: the `migrate` row of "What runs" says it gets the owner URL, the two other URLs and the auth secrets, and not the pepper.
- The compose change is checked by rendering only: `PUBLIC_URL=https://localhost:8443 podman compose --env-file /dev/null -f deploy/compose.yaml config`. A live run would restart the kept stack, which needs the owner's word. The cluster test in Task 6 is the live proof that a migration runs with no pepper mounted.

Tests:
- `config.test.ts`:
  - `loadMigrationConfig accepts an environment with no pepper`: with `PUBLIC_URL`, the three URLs and `BETTER_AUTH_SECRETS` set, it returns, and the result has no `personalKeyPepper` key.
  - `loadMigrationConfig does not read the pepper's file`: with `PERSONAL_KEY_PEPPER_FILE` naming a path that does not exist, it returns.
  - `loadMigrationConfig still refuses a missing auth secret`: throws `ConfigError` naming `BETTER_AUTH_SECRETS`.
  - `loadConfig still refuses a missing pepper`: throws `ConfigError` naming `PERSONAL_KEY_PEPPER`.
- `migrate-all.test.ts`, on both engines. The file is a pure unit file today, and `forEachEngine` hands over a database that is already migrated, so this test makes its own: `createTestDatabase` for PostgreSQL, and for PGlite a `memory://<uuid>` folder opened before migrating, because that folder is freed when its last user closes (`packages/core/src/db/connect.ts:47-77`). The env is built from those URLs, with no pepper in it:
  - `a migration runs from a configuration with no pepper`: `migrateAll(loadMigrationConfig(env))` resolves on that fresh database, and `public.aios_migrations` holds `latestMigration`.

- [ ] **Step 1:** Write the tests. Run `@aios/core` then `@aios/server`. Expected: fail, `loadMigrationConfig` is not exported.
- [ ] **Step 2:** Implement. Run both packages on both engines, then typecheck.
- [ ] **Step 3:** Edit `compose.yaml`. Run the `config` command above and read that `migrate` lists four secrets and no pepper variable, and `app` still has both.
- [ ] **Step 4:** Whole suite, lint. Commit: "Let a migration run without the personal-space pepper".

### Task 3: Read the client's address behind a proxy chain

Behind an ingress controller the client's address arrives in `X-Forwarded-For`, after whatever the client wrote there. Today the server gives Better Auth one header name and no trusted proxies, so a header with two values yields no address and the request falls into the bucket every such client shares.

**Files:**
- Modify: `packages/core/src/config/config.ts`, `packages/core/src/config/config.test.ts`, `apps/server/src/auth/auth.ts`, `deploy/README.md`, and every file that builds a `Config` literal, each of which gains `clientIpTrustedProxies: []`. `git grep -l clientIpHeader` lists them today: `apps/server/src/testing/kit.ts`, `apps/server/src/auth/auth.test.ts`, `packages/core/src/testing/engines.ts`, `packages/core/src/db/dump.test.ts`, `packages/core/src/db/session-role.test.ts`, `packages/core/src/testing/dump.test.ts`. The typecheck names any other
- Create: `apps/server/src/auth/client-address.test.ts`

**Interfaces:**
- Consumes: `Config`, the zod `schema`, `ConfigError`; `createAuth`'s `advanced.ipAddress` block at `auth.ts:412`.
- Produces:
  - Setting `CLIENT_IP_TRUSTED_PROXIES`: addresses or CIDR ranges, separated by commas or spaces. Unset or empty means none.
  - `Config.clientIpTrustedProxies: string[]`, also in `MigrationConfig`.

Decisions:
- Each entry must be an IPv4 or IPv6 address, alone or with `/<prefix>` where the prefix is digits within the family's width. Anything else throws `ConfigError("Missing or invalid: CLIENT_IP_TRUSTED_PROXIES")` at start. Use `node:net`'s `isIP`. Better Auth drops an entry it cannot parse with only a log warning (`better-auth/dist/context/create-context.mjs`), which would turn a typo into "trust nothing".
- `auth.ts` passes `trustedProxies` only when the list is not empty. With an empty list the behaviour is today's, so the compose stack and the desktop app do not change.
- The setting is named apart from Caddy's `TRUSTED_PROXIES` in `deploy/.env`, which configures the bundled proxy and not the server.
- `deploy/README.md`, "Client addresses": one paragraph for the setting, and the Kubernetes bullet now points to `deploy/KUBERNETES.md`. Its claim that the controller's addresses go in Caddy's `TRUSTED_PROXIES` is wrong for a cluster, where there is no Caddy: remove it.
- What the list must hold is every proxy in front of the last one whose address the last one appends. The last proxy's own address is never in the header: it is only the connection's source. When every hop to the right of a forged value is trusted, the forged value is taken, and a lone address inside a trusted range gives no address at all ("Checked for this plan"). So a range must never cover clients or pods. The guide says this in Task 8.

Tests:
- `config.test.ts`:
  - `no trusted proxies by default`: `clientIpTrustedProxies` is `[]`.
  - `trusted proxies split on commas and spaces`: `"10.42.0.0/16, 192.0.2.7 2001:db8::/32"` gives those three strings.
  - `a trusted proxy that is not an address or a range is refused`: each of `"10.42.0.0/33"`, `"example.com"`, `"10.42.0.0/"` and `"10.0.0.0/8x"` throws `ConfigError` naming `CLIENT_IP_TRUSTED_PROXIES`.
- `client-address.test.ts`, on both engines, with `CLIENT_IP_HEADER` `x-forwarded-for`. No test reads a rate-limit key today. The kit already takes the two settings through `Overrides.config` (`apps/server/src/testing/kit.ts:88`). `kit.request` takes no headers, so each test sends `GET /api/auth/get-session` through `kit.app.request`, as `desktop.test.ts` does, and reads the newest `auth."rateLimit"` key ending `|/get-session`, the row `deploy/smoke.sh:47-49` reads. Under Vitest `NODE_ENV` is `test`, and Better Auth then gives `127.0.0.1` wherever production would give no address ("Checked for this plan"):
  - `with a trusted proxy the key is the rightmost untrusted address`: trusted `10.42.0.0/16`, a request with `x-forwarded-for: 192.0.2.1, 203.0.113.9` writes a rate-limit key that starts `203.0.113.9|`.
  - `a trusted hop on the right is skipped`: `192.0.2.1, 203.0.113.9, 10.42.0.7` gives the same key.
  - `without a trusted proxy a two-value header gives no address`: the key starts `127.0.0.1|`, the test-mode stand-in for the shared bucket, and not `192.0.2.1|` or `203.0.113.9|`. This pins today's behaviour. The cluster check in Task 6 sees the real `no-trusted-ip`.
  - `a single value still works without a trusted proxy`: `203.0.113.9` gives `203.0.113.9|`.
  - `a lone address inside a trusted range gives no address`: trusted `10.42.0.0/16`, header `10.42.0.7`, the key starts `127.0.0.1|`. This pins why a range must not cover clients.

- [ ] **Step 1:** Write the tests. Run. Expected: fail, the first on `clientIpTrustedProxies` being undefined.
- [ ] **Step 2:** Implement. Run both packages on both engines.
- [ ] **Step 3:** Whole suite, typecheck, lint. Commit: "Take the client's address from a forwarded chain when its proxies are named".

### Task 4: The chart's workload

**Files:**
- Create: `deploy/chart/Chart.yaml`, `values.yaml`, `values.schema.json`, `.helmignore`, `templates/_helpers.tpl`, `templates/deployment.yaml`, `templates/service.yaml`, `templates/NOTES.txt`, `deploy/chart/check.mjs`
- Modify: `package.json` and `pnpm-lock.yaml` (dev dependency `yaml`, exact version from `npm view yaml version`), `mise.toml` (`helm = "4.3.2"`, `kubeconform = "0.8.0"`), `biome.json` (`files.includes` gains `"!deploy/chart/templates/**"`: Biome cannot parse a Helm template, and `pnpm lint` would fail. It still formats `values.schema.json` and `check.mjs`), `.github/workflows/kubernetes.yml` (job `render`)

**Interfaces:**
- Consumes: the image's command and port (`deploy/Containerfile`); `loadMigrationConfig` (Task 2); the answers to Task 1's spikes 1 and 2.
- Produces:
  - Chart `aios`, `version` and `appVersion` `0.1.0`, `sources` naming the repository so the pushed chart links to it. No `kubeVersion`: nothing in the chart needs a floor, and CI runs one version.
  - `.helmignore` holds `check.mjs` and `ci/`, so `helm package` ships neither the checks nor the test fixture.
  - Values (the whole list for this task):
    ```yaml
    publicUrl: ""                 # required. https, or http on localhost
    image:
      repository: ghcr.io/jrmatherly/ai-os-multiuser/server
      tag: ""                     # default: the chart's appVersion
      digest: ""                  # when set, used instead of the tag
      pullPolicy: IfNotPresent
    imagePullSecrets: []
    secrets:
      app: ""                     # required
      pepper: ""                  # required
      owner: ""                   # required
      bootstrap: ""
      oidc: ""
      smtp: ""
    env: {}                       # plain settings, from the list below
    resources:
      requests: { cpu: 100m, memory: 256Mi }
    podAnnotations: {}
    nodeSelector: {}
    tolerations: []
    affinity: {}
    ```
  - `env` accepts only these names, and the schema refuses any other: `AUTH_PASSWORD_LOGIN`, `AUTH_DESKTOP_SIGN_IN`, `AUTH_OAUTH_CLIENT_HOSTS`, `AUTH_OAUTH_CLIENTS`, `PERSONAL_IDLE_SECONDS`, `SMTP_FROM`. A value may be a string, an integer or a boolean, since `--set env.PERSONAL_IDLE_SECONDS=600` arrives as a number, and the template quotes it.
  - Helpers: `aios.name`, `aios.labels`, `aios.selectorLabels`, `aios.image`, `aios.env.shared` (what both containers get), `aios.securityContext`.
  - Resource names: Deployment and Service `<release>-aios`, shortened to the release name when it already contains `aios`. Service port 80 named `http`, target port `http` (8787).
  - `node deploy/chart/check.mjs`: exits 0 and prints `chart ok`, or prints each failed assertion by name and exits 1. It runs `helm` and `kubeconform` with `KUBECONFIG=/dev/null` in their environment and refuses to start if `helm version --short` does not begin `v4.3.2`. It exports nothing.

Decisions:
- `values.schema.json` has `additionalProperties: false` at the root and on `image`, `secrets`, `env`, `ingress`, `clientAddress` and `networkPolicy`, so `replicas`, a mistyped key or an unknown `env` name fails the render. The root also allows `global` (an object, unused), which Helm passes when the chart is a dependency. The free-form maps stay open: `podAnnotations`, `nodeSelector`, `affinity`, `resources`, `ingress.annotations`, and the items of `tolerations` and `imagePullSecrets`.
- Required values use `required` with these messages: `publicUrl is required`, `secrets.app is required: the name of a Secret you created`, and the same form for `secrets.pepper` and `secrets.owner`.
- The Deployment: `replicas: 1`, `strategy: {type: Recreate}`, `terminationGracePeriodSeconds: 130` (an export may run 120 seconds), `revisionHistoryLimit: 3`, and the pod security settings from Global Constraints.
- Volumes: `app` from `secrets.app`, `pepper` from `secrets.pepper`, `owner` from `secrets.owner`, each `defaultMode` as Task 1's spike 1 settled, and one for each optional Secret that is named. `tmp` is an `emptyDir` with `medium: Memory` and `sizeLimit: 64Mi` on `/tmp`: the root is read-only and compose gives the app an in-memory `/tmp`.
- Each Secret is mounted whole, read-only, as its own folder: `/run/secrets/app`, `/run/secrets/pepper`, `/run/secrets/owner`, `/run/secrets/bootstrap`, `/run/secrets/oidc`, `/run/secrets/smtp`. A `_FILE` variable names the key inside it, for example `DATABASE_URL_FILE=/run/secrets/app/app_database_url`. No `subPath`.
- Both containers get the same settings, with two exceptions: only `migrate` gets the owner URL, and only `app` gets the pepper. The migration's configuration applies the same rules as the server's (a sign-in method exists, `SMTP_URL` comes with `SMTP_FROM`), so a setting given to one container alone would fail the other.
- Shared env: `PUBLIC_URL`, `DATABASE_URL_FILE`, `AUTH_DATABASE_URL_FILE`, `BETTER_AUTH_SECRETS_FILE`, each `env` entry, and for each optional Secret that is named its `_FILE` variables (`BOOTSTRAP_ADMIN_EMAIL_FILE`, `BOOTSTRAP_ADMIN_PASSWORD_FILE`, `AUTH_OIDC_PROVIDERS_FILE`, `SMTP_URL_FILE`). Shared volumes: `app` and the optional ones.
- The init container `migrate`: the app's image, `command: [node, dist/migrate-all.js]`, the shared env plus `MIGRATE_DATABASE_URL_FILE`, the shared volumes plus `owner`. No pepper volume and no pepper variable.
- The app container `app`: `command: [sh, -c, "ulimit -c 0 && exec node dist/main.js"]` (or what Task 1's spike 2 settled), the shared env plus `PERSONAL_KEY_PEPPER_FILE`, the shared volumes plus `pepper` and `tmp`.
- Probes, on port `http`:
  - `startupProbe`: `/startupz`, `periodSeconds: 2`, `failureThreshold: 60`. The server listens only after bootstrap and seeding, and the migration has already run.
  - `livenessProbe`: `/healthz`, `periodSeconds: 10`, `timeoutSeconds: 3`, `failureThreshold: 3`. It stays healthy while the database is down, so a dead database does not restart the pod and lock every space.
  - `readinessProbe`: `/readyz`, `periodSeconds: 5`, `timeoutSeconds: 6`, `failureThreshold: 2`. The server's own connect timeout is 5 seconds, and `/readyz` can hang on a stalled held connection, so the probe's timeout is what turns a hang into "not ready".
- **Only if Task 1's spike 2 showed a pod deleted during start-up or migration takes its whole grace period:** `apps/server/src/main.ts` registers `SIGTERM` and `SIGINT` at the top of `main()` to exit 0 until the listener exists, and `migrate-all.ts`'s entry point exits 143 on `SIGTERM`. A migration killed this way is safe: each one is a transaction. Add both files to this task's list, and to Task 6 the check `a pod deleted while migrating goes within 30 seconds`.
- `NOTES.txt`: how to read the one-time token (`kubectl logs`, and that anyone who can read the pod's log can use it for an hour) or that `secrets.bootstrap` was used; that an upgrade stops the site while it migrates and locks every personal space; that a rollback does not undo a migration, so going back across one is a restore; and a pointer to `deploy/KUBERNETES.md`.
- The `render` job in `kubernetes.yml`: check out, pnpm and Node as `ci.yml` does, `pnpm install --frozen-lockfile`, Helm 4.3.2, kubeconform 0.8.0 downloaded from its release with its SHA-256 checked, `node deploy/chart/check.mjs`. The `install` job `needs: render`.

Tests (`check.mjs`; "minimal" is `publicUrl=https://aios.example.com` and the three required Secret names. Task 5 adds its one required value to it):
- `helm lint --strict passes` on minimal.
- `kubeconform -strict passes` on minimal and on a render with every optional Secret named, against Kubernetes 1.35.0.
- `a missing value fails the render and names itself`: leaving out each of `publicUrl`, `secrets.app`, `secrets.pepper` and `secrets.owner` exits non-zero with that value's message.
- `replicas is refused`: `--set replicas=2` exits non-zero.
- `the chart renders as a dependency and with free-form maps`: `--set global.x=1`, `--set nodeSelector.disk=ssd`, `--set podAnnotations.a=b` and `--set env.PERSONAL_IDLE_SECONDS=600` together render, and the env value arrives as the string `"600"`.
- `the package holds no test file`: `helm package` into a temporary folder, and the archive lists neither `check.mjs` nor anything under `ci/`.
- `an unknown env name is refused`: `--set env.MIGRATE_DATABASE_URL=x` and `--set env.PERSONAL_KEY_PEPPER=x` each exit non-zero.
- `no render holds a Secret`: no document of kind `Secret` in either render.
- `two renders are identical`: the same values rendered twice give the same bytes.
- `no template can generate a value`: no file under `templates/` contains `lookup`, `randAlpha`, `randBytes`, `randNumeric`, `genPrivateKey` or `uuidv4`.
- `one replica, recreated`: the Deployment has `replicas` 1 and `strategy.type` `Recreate`, and no `rollingUpdate` key.
- `an optional Secret reaches both containers`: with `secrets.smtp=aios-smtp` and `env.SMTP_FROM` set, both containers have `SMTP_URL_FILE` and `SMTP_FROM`, and both mount `smtp`.
- `the three probes`: the `app` container's startup, liveness and readiness probes have the paths, periods, timeouts and thresholds above.
- `the app container cannot migrate`: its env has no name starting `MIGRATE_`, and its volume mounts do not include `owner`.
- `the init container cannot open a personal space`: its env has no name starting `PERSONAL_KEY_PEPPER`, and its volume mounts do not include `pepper`.
- `secrets arrive as files`: in both containers, every env name matching `/(URL|SECRETS|PEPPER|PASSWORD|PROVIDERS)$/` is absent, except `PUBLIC_URL`.
- `both containers are restricted`: each has every security field from Global Constraints, and the pod has `automountServiceAccountToken: false`.
- `the root is read-only and /tmp is writable`: `readOnlyRootFilesystem` is true and `tmp` is mounted at `/tmp` in the app container.
- `the image follows appVersion, and a digest wins`: minimal renders `…/server:0.1.0`; with `image.digest=sha256:` and 64 zeros it renders `…/server@sha256:…` and no tag.
- `the chart's version is the server's`: `Chart.yaml`'s `version` and `appVersion` equal `apps/server/package.json`'s `version`.

- [ ] **Step 1:** Add the `yaml` dependency and the mise pins. Write `check.mjs` with every test above. Run it. Expected: fail at the first test, there is no chart.
- [ ] **Step 2:** Write the chart. Run until `chart ok`.
- [ ] **Step 3:** Remove one behaviour at a time (the `Recreate` line, the pepper mount's exclusion, `additionalProperties`) and see the matching test fail. Put each back.
- [ ] **Step 4:** Add the `render` job. `actionlint`. Whole suite, typecheck, lint. Commit: "Add a Helm chart for the server with its probes and its migration container".

### Task 5: The Ingress, the network policy and the client's address

**Files:**
- Create: `deploy/chart/templates/ingress.yaml`, `deploy/chart/templates/networkpolicy.yaml`
- Modify: `deploy/chart/values.yaml`, `values.schema.json`, `templates/_helpers.tpl`, `templates/deployment.yaml`, `deploy/chart/check.mjs`

**Interfaces:**
- Consumes: `CLIENT_IP_TRUSTED_PROXIES` (Task 3); the chart (Task 4); the answers to Task 1's spikes 4 and 5.
- Produces these values:
  ```yaml
  ingress:
    enabled: true
    className: ""            # the cluster's default class when empty
    annotations: {}
    tlsSecretName: ""        # an existing kubernetes.io/tls Secret; empty leaves TLS to the controller
  clientAddress:
    header: x-forwarded-for
    trustedProxies: []       # proxies in front of the controller. Never a range that holds clients or pods
  networkPolicy:
    enabled: true
    ingressNamespace: ""     # the ingress controller's namespace
    from: []                 # or raw NetworkPolicy peers, used in place of the namespace
  ```

Decisions:
- The Ingress is `networking.k8s.io/v1`, one rule, host taken from `publicUrl` with `urlParse`'s `hostname` (`host` would carry the port, which an Ingress refuses), path `/` with `pathType: Prefix`, backend the Service's port `http`. When `tlsSecretName` is set, one `tls` entry with that host. No annotation is set by the chart.
- `publicUrl` must be `https` unless its host is `localhost`, `127.0.0.1` or `[::1]`: the same rule as the server's `isSecureUrl`, so a mistake fails at render and not at start. With the Ingress on, a `publicUrl` whose hostname is an IP address fails the render: an Ingress host must be a name.
- The app container gets `CLIENT_IP_HEADER` from `clientAddress.header`, and `CLIENT_IP_TRUSTED_PROXIES` as the list joined with commas when it is not empty.
- `clientAddress.trustedProxies` may be empty. The schema requires each entry to look like an address or a range, and the server checks it again at start. The values file's comment and the guide say what belongs in it (call 6).
- The NetworkPolicy selects the app's pods, has `policyTypes: [Ingress]`, and admits TCP 8787 from one source. When `networkPolicy.from` is empty, that is namespaces whose `kubernetes.io/metadata.name` label equals `networkPolicy.ingressNamespace`. When `from` is set, it is those peers as written, so an `ipBlock` can name a controller on the host network or a load balancer that reaches pods directly, neither of which a namespace selector matches (from review, not run). While the policy is enabled, both empty fails the render with a message that names the two values and says `networkPolicy.enabled=false` is the way out. It writes no egress rule: the database may be anywhere.
- Nothing in the chart is specific to Traefik.

Tests (`check.mjs`):
- `the Ingress serves the host in publicUrl`: with `publicUrl=https://aios.example.com`, the rule's host is `aios.example.com` and the backend is the Service on port `http`.
- `TLS names the given Secret`: with `tlsSecretName=aios-tls`, `tls[0]` is that Secret and that host. Without it there is no `tls` key.
- `no Ingress when it is turned off`: `ingress.enabled=false` renders none, and the render passes with an empty `clientAddress.trustedProxies`.
- `an http publicUrl is refused off localhost`: `http://aios.example.com` exits non-zero. `http://localhost:8080` renders, with host `localhost`.
- `the Ingress host carries no port`: `publicUrl=https://aios.example.com:8443` renders host `aios.example.com`.
- `an address as host is refused with an Ingress`: `publicUrl=https://192.0.2.10` exits non-zero, and renders with `ingress.enabled=false`.
- `no trusted proxy is the default`: minimal renders no `CLIENT_IP_TRUSTED_PROXIES` in either container.
- `a trusted proxy that is not a range is refused`: `clientAddress.trustedProxies={example.com}` exits non-zero.
- `the app is told where its proxies are`: with `trustedProxies={10.42.0.0/16,192.0.2.7}`, the app container has `CLIENT_IP_HEADER` `x-forwarded-for` and `CLIENT_IP_TRUSTED_PROXIES` `10.42.0.0/16,192.0.2.7`. The init container has neither.
- `only the ingress namespace reaches the app`: the NetworkPolicy has one ingress rule, one port 8787, and one `namespaceSelector` with that label.
- `raw peers replace the namespace`: with `networkPolicy.from` holding one `ipBlock` of `192.0.2.0/24` and no namespace, the rule's `from` is that block.
- `a policy with no source is refused`: both empty exits non-zero with its message. `networkPolicy.enabled=false` renders none.
- `kubeconform -strict passes` on every render above that succeeds.

- [ ] **Step 1:** Add the tests. Run. Expected: fail, the values are unknown to the schema.
- [ ] **Step 2:** Implement. Run until `chart ok`. Update Task 4's "minimal" in `check.mjs` with `networkPolicy.ingressNamespace=traefik`.
- [ ] **Step 3:** Remove the refusal of a policy with no source once and see its test fail. Put it back.
- [ ] **Step 4:** Whole suite, lint. Commit: "Add the chart's Ingress and network policy, and name its proxies".

### Task 6: The install test

Task 1's script installs the research's scratch chart. This task points it at the real chart and makes it the standing proof of "a Helm install passes its probes".

**Files:**
- Create: `deploy/chart/ci/values.yaml`
- Modify: `deploy/chart/ci/install-test.sh`, `.github/workflows/kubernetes.yml`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: the chart (Tasks 4 and 5); the fixture and the guard (Task 1); the spike answers.
- Produces: `install-test.sh` as the one entry point for a cluster test. Task 7 and Task 9 call it. It takes three environment variables besides its argument: `AIOS_IMAGE` (default `aios:ci`); `AIOS_SKIP_POSTGRES=1`, which skips the fixture when the caller has made the database and the three Secrets itself; and `AIOS_PSQL_POD`, the pod in which `psql -U postgres -d aios` runs as a superuser (default: the fixture's). The failed-migration check saves the `aios-owner` Secret it finds and puts that same one back, so it works on a Secret the caller made.

Decisions:
- `ci/values.yaml`: `publicUrl: https://aios.example.com`, `image.repository` and `image.tag` split from `AIOS_IMAGE` by the script with `--set`, the Secret names `aios-app`, `aios-pepper` and `aios-owner`, `ingress.className: traefik`, `networkPolicy.ingressNamespace: traefik`, and `clientAddress.trustedProxies` as Task 1's spike 4 showed is right for Traefik's default: empty if Traefik sends the sender's address alone. Never the pod range, which holds the test's own client.
- The script installs Traefik from its chart at the version Task 1 used, into namespace `traefik`, before the server, and keeps Task 1's `traefik/whoami` echo server behind it in namespace `echo`.
- Requests "through the controller" go from a `curlimages/curl` pod in namespace `client` to Traefik's Service with `Host: aios.example.com`. Requests "around the controller" go from the same pod straight to the server's Service.
- The live NetworkPolicy check runs only if Task 1's spike 5 found that the cluster enforces policies. Otherwise the script prints `not run: this cluster does not enforce NetworkPolicy` and the guide carries that sentence.
- Each timing the script asserts has room: Ready within 120 seconds of install, a deleted pod's successor Ready within 60, pod deletion within 30.
- The workflow's `install` job now runs `install-test.sh deploy/chart`. Its name in the checks list is `install`, and the guide and the spec name it as the proof.

Checks, in the order the script runs them (each is a function, and each failure prints the evidence):
- `helm install --wait exits 0 and the pod is Ready`, with `restartCount` 0 for both containers.
- `the three probe paths answer inside the pod`: `node -e` with `fetch` on `http://127.0.0.1:8787/healthz`, `/startupz` and `/readyz` each answers 200 with `"ok":true`.
- `the app runs as uid 1000`: `id -u` prints `1000`.
- `the root is read-only and /tmp is not`: `touch /x` fails and `touch /tmp/x` succeeds.
- `core dumps are off and node is process 1`: `/proc/1/limits` and `/proc/1/cmdline`, as in Task 1's spike 2.
- `the app holds no owner URL`: `printenv MIGRATE_DATABASE_URL_FILE`, `printenv MIGRATE_DATABASE_URL` and `test -e /run/secrets/owner` all fail, as `deploy/smoke.sh:32` checks for compose.
- `the app holds the pepper and the migration did not`: `/run/secrets/pepper/personal_key_pepper` exists in the app container, and the pod's spec lists no `pepper` mount for `migrate`.
- `aios_app holds exactly its grants`: the query at `deploy/smoke.sh:37-43` through `psql` in the fixture prints `f|f|f|f|f|f`.
- `the sign-in page and the security header arrive through the controller`: `/sign-in` answers 200 and `/` carries `content-security-policy`.
- `a forged address does not become the rate-limit key`: through the controller, `GET /api/auth/get-session` with `X-Forwarded-For: 192.0.2.1` and `X-Real-IP: 192.0.2.2`. The newest `auth."rateLimit"` key ending `|/get-session` starts with the client pod's address. It does not start `192.0.2.` and it is not `no-trusted-ip`.
- `plain HTTP is not passed off as HTTPS`: through the controller's plain entry point with `X-Forwarded-Proto: https`, the echo server receives `X-Forwarded-Proto: http`.
- `the app cannot be reached around the controller`: the same `GET http://<service>.aios.svc/healthz` first answers 200 from a pod in namespace `traefik`, then from the client pod `curl --max-time 5` exits with code 28, a timeout. Any other failure fails the check: a mistyped name must not pass it. Only when the cluster enforces policies.
- `an upgrade replaces the pod and passes`: `helm upgrade --wait` with a new `podAnnotations` value exits 0, exactly one pod exists afterwards, and its name differs.
- `a deleted pod stops in time and comes back`: deletion returns within 30 seconds and a new pod is Ready within 60.
- `a failed migration fails the upgrade and says nothing secret`: with `aios-owner` holding a wrong password and a new `podAnnotations` value, so that a new pod starts, `helm upgrade --wait --timeout 90s` exits non-zero, no pod has a running `app` container, and the `migrate` container's log contains neither the wrong password nor the string `postgres://`. Then the right Secret goes back, the pod is deleted, and a new one is Ready.
- `uninstall leaves the operator's Secrets`: after `helm uninstall --wait`, `aios-app`, `aios-pepper` and `aios-owner` still exist. This runs last.

- [ ] **Step 1:** Write `ci/values.yaml`. Rewrite the script around the checks above, keeping the guard as its first statement. `actionlint`, and `shellcheck` if it is installed.
- [ ] **Step 2:** Push. Expected: the `install` job passes with every `ok:` line. Record the run id.
- [ ] **Step 3:** One push that breaks three things at once is not a test of three checks. For each of `the app holds no owner URL` (mount `owner` in the app container), `a forged address does not become the rate-limit key` (set `clientAddress.header` to a header Traefik does not set, and see `no-trusted-ip`) and `core dumps are off` (drop the `ulimit`), push the break alone, see that check and only that check fail, and record the run id. Put each back.
- [ ] **Step 4:** Record in the research record: the seconds from install to Ready, how long the failed upgrade took to fail, and what Helm printed. Commit: "Install the chart on kind in CI and check what an operator relies on".

### Task 7: Publish the image and the chart

**Files:**
- Create: `.github/workflows/server-release.yml`
- Modify: `deploy/Containerfile`, `apps/server/CHANGELOG.md` (create it with a 0.1.0 entry if there is none), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `install-test.sh` and its `AIOS_IMAGE` (Task 6); `deploy/chart/check.mjs` (Task 4); `desktop-release.yml` as the model for triggers, permissions and pinned actions.
- Produces:
  - On a pushed tag `server-v*`: image `ghcr.io/<owner>/<repository, lower case>/server:<version>` for `linux/amd64` and `linux/arm64` with a build provenance attestation, and chart `oci://ghcr.io/<owner>/<repository, lower case>/charts/aios` at the same version.
  - On `workflow_dispatch`: everything except the two pushes, so the workflow can be tried without publishing.

Decisions:
- A tag, never a pull request, as the desktop release: only someone who can push to the repository starts it.
- `permissions` at the top: `contents: read`. The `release` job adds `packages: write`, `id-token: write` and `attestations: write`.
- Jobs, in order:
  1. `check`: the tag equals `server-v` plus `apps/server/package.json`'s version, `Chart.yaml`'s `version` and `appVersion` equal it (`check.mjs` already asserts this), `apps/server/CHANGELOG.md` has a heading for it, and the tagged commit is on `main` (`git merge-base --is-ancestor "$GITHUB_SHA" origin/main` after a full fetch), so a tag on a side branch publishes nothing.
  2. `release`, needing `check`, one job so the tested and the published image come from one builder cache: set up Buildx, build `linux/amd64` with `--load`, load it into kind and run `install-test.sh` on it. Then log in to `ghcr.io` with `GITHUB_TOKEN`, look in the registry (below), build and push both architectures from the same cache with the labels `org.opencontainers.image.source` (the repository URL), `.version` and `.revision`, attest provenance for the pushed digest with `actions/attest-build-provenance`, then `helm package deploy/chart` and `helm push`. It prints the image digest in the job summary. The `amd64` image that was tested and the one pushed share their layers. The `arm64` one is not tested on a cluster, and the guide says so.
- No `latest` tag, and a released version never changes. After logging in and before pushing anything, the job asks the registry for both the image tag (`docker manifest inspect`) and the chart version (`helm show chart`). Only an answer that says the manifest is unknown counts as absent: any other failure stops the job, so a network or sign-in error is never read as "not there". It pushes only what is absent, so a run that pushed the image and then failed can be run again for the chart. If both exist it stops.
- `Containerfile`: the build stage becomes `FROM --platform=$BUILDPLATFORM docker.io/library/node:24-slim AS build`. The final stage is unchanged and has no `RUN`, so no emulator is needed to build the other architecture.
- **Spike first**, each recorded:
  1. `podman build -f deploy/Containerfile` still accepts the file with `$BUILDPLATFORM`. This Mac may not start a container for this plan, so read it in Buildah's documentation of automatic platform arguments and mark it "inferred" until the owner's next `./deploy/up.sh` shows it. If Buildah needs `ARG BUILDPLATFORM` declared, declare it: Docker accepts that too.
  2. On `workflow_dispatch`, the `arm64` image starts: the `release` job, before any push and after `docker/setup-qemu-action` (pinned) and a single-platform `--load` build of `linux/arm64`, runs `docker run --rm --platform linux/arm64 <image> node -e "import('./dist/main.js')"` with no configuration and expects the `ConfigError` text `Missing or invalid`, which shows the server's own code loaded on that architecture.
  3. Whether a package pushed with `GITHUB_TOKEN` is created private. GitHub's documentation says a new package is private until its visibility is changed (not re-read for this plan). Record what the first real tag does.
  4. Whether `gh attestation verify` works for a public image with no GitHub sign-in, as Task 10 and the guide assume. If it needs a token, the guide says so.
- The first tag is the owner's to push, and so is making the two packages public in the repository's package settings. The task ends with the dry run. Task 10 records the real release.

Tests:
- `actionlint` passes on the workflow.
- A `workflow_dispatch` run on the branch passes `check` and `release` up to the pushes, and its log shows both pushes skipped.
- `the tag check refuses a wrong version`: run the `check` job's script locally with `GITHUB_REF_NAME=server-v9.9.9` and see it exit non-zero.

- [ ] **Step 1:** Write the workflow with pinned actions. `actionlint`.
- [ ] **Step 2:** Change the `Containerfile`. The `kubernetes` workflow's `install` job is the test that the image still builds and runs.
- [ ] **Step 3:** Dispatch the workflow on the branch. Run spikes 1 and 2. Record them.
- [ ] **Step 4:** Commit: "Add the release workflow for the server image and chart".

### Task 8: The guide

**Files:**
- Create: `deploy/KUBERNETES.md`
- Modify: `deploy/README.md` (a pointer under "Start it", the "One replica" paragraph, the proxy section's Kubernetes mention), `README.md` (one line under how to deploy)

**Interfaces:**
- Consumes: every earlier task's results and run ids; `deploy/README.md`'s sections "Backups", "Restore", "If you put your own proxy in front", "Limits" and "Upgrade", which already state most of the server's rules with how each is known.

Decisions:
- The guide does not repeat `deploy/README.md`. Where a rule is the same on a cluster (body limits, read timeouts, what a lost secret costs), it links to the section and adds only what differs.
- Each statement says how it is known, in the words `deploy/README.md` uses: "checked in CI" with the check's name from Task 6, "read in" a file, "inferred from" a named document, or "not run".
- Sections, in this order, with what each must say:
  1. **What you need.** Kubernetes 1.33 or newer (inferred: the chart's `kubeVersion`; CI runs the version kind ships). An ingress controller. A PostgreSQL 18 database. Helm 4. A network that enforces NetworkPolicy, or the switch to turn the policy off and what that exposes.
  2. **The database.** The chart creates none. Two paths. Your own PostgreSQL 18: a superuser runs the statements of `deploy/initdb/roles.sh` lines 9 to 17 with your own passwords, and why a superuser must (the schema `auth` owned by `aios_auth`, and `BYPASSRLS` for `aios_owner`). CloudNativePG: `deploy/examples/cloudnative-pg.yaml`, as Task 9 leaves it. Keep statement logging off, with the link to the reason.
  3. **The three Secrets.** The exact `kubectl create secret generic … --from-file=` commands, reading files the operator made. How to make the pepper (`openssl rand -base64 32`) and the auth secret, once, before the first install. Use hex role passwords, or percent-encode them: `@ : / # ?` in a password breaks a hand-written URL. A paragraph in bold: the chart never makes the pepper, a lost or replaced pepper loses every personal space for good, store a copy offline before the first person signs in. Then, each marked with how it is known:
     - Deleting the namespace deletes the pepper with it. `helm uninstall` does not (checked in CI).
     - Mark the pepper's Secret immutable (`kubectl patch secret <name> -p '{"immutable":true}'`), so an edit cannot swap it at the next restart.
     - Who can read it: anyone with `get secrets` in the namespace reads the pepper and the owner URL, and so does anyone holding an etcd snapshot unless the cluster encrypts Secrets at rest. An etcd snapshot kept beside a database backup is the case the pepper exists to prevent.
     - Anyone who can `exec` into the pod, or attach an ephemeral container to it, controls the server and can read keys that are unlocked. Grant `pods/exec` in this namespace as you would grant the database's superuser.
  4. **Install.** The `helm install --wait --timeout 5m` command from the published chart, with a values file holding `publicUrl`, the Secret names and `networkPolicy.ingressNamespace`. That `env` values given with `--set` are safest as `--set-string`. That plain `helm install` on Helm 4 does not wait for readiness. How to verify the image's attestation with `gh attestation verify`.
  5. **The first administrator.** The token in the pod's log for an hour and who can read it (anyone with `pods/log` in the namespace, and whatever collects the cluster's logs, which keeps the line after the pod is gone), or `secrets.bootstrap`.
  6. **The client's address.** A table of three cases. The controller replaces the header with the one address it saw (Traefik's default, if Task 1's spike 4 recorded that): leave `trustedProxies` empty. The controller appends to what the client sent and nothing is in front of it: set the controller to replace the header, or set `clientAddress.header` to a header it overwrites. A load balancer in front whose address the controller appends: list the balancer's addresses, and tell the controller to trust the balancer too. Under it, the two rules with their examples from "Checked for this plan": the controller's own address is never in the header, and a range that holds clients or pods lets them forge an address or lose theirs. One complete TLS example (`ingress.tlsSecretName` with a cert-manager annotation), and that plain HTTP must redirect: the personal space refuses it. The network policy's three cases: a controller in its own namespace (`ingressNamespace`), a controller on the host network and a load balancer that reaches pods directly (`from` with an `ipBlock`). That a Service with `externalTrafficPolicy: Cluster` in front of the controller hides every client behind a node's address (inferred, as `deploy/README.md` says). The rules for any controller, linking "If you put your own proxy in front": overwrite `X-Forwarded-Proto`, the body limits, the timeouts, no body logging.
  7. **Upgrade.** Back up first. `helm upgrade --wait`. The site is down while the migration runs, and every personal space locks (checked in CI: `an upgrade replaces the pod and passes`). A failed migration leaves the site down and `kubectl logs -c migrate` says why (checked in CI). Going back across a migration is a restore, not `helm rollback`: nothing undoes a schema change, and the old code reports ready on the newer schema (read in `health.ts` and `migrate.ts`). Do not use `--rollback-on-failure` on an upgrade that carries a migration.
  8. **Backups.** A dump as a role that reads both schemas, as "Backups" describes, or the operator's own backup tool. The pepper and the auth secrets are backed up apart from the database, offline. A cluster backup tool that captures Secrets (Velero is the example) puts the pepper beside the database, which is the case the pepper exists to prevent: exclude `secrets.pepper`'s Secret from it. Test a restore.
  9. **Limits.** Core dumps are off through the process's own limit. On a node whose `core_pattern` pipes to a handler, the kernel hands a dump to the handler whatever the limit, so check the node if that matters (from review, not run). One replica, and what `kubectl scale` to two would break (two unlock stores, the key-material limit doubled, two bootstraps), linking "Limits". Every restart, upgrade and node drain locks every space. No PodDisruptionBudget, and why. A changed Secret takes effect at the next pod start: the server reads its files once.
  10. **Gateway API.** An `HTTPRoute` example to use with `ingress.enabled=false`, marked "not run".
  11. **What was run, and what was not.** The `install` job's checks by name. Not run: any cluster but kind, any controller but Traefik, any managed Kubernetes, Argo CD and Flux, a real TLS certificate, a restore on a cluster.
- No test file. The check is a reviewer who reads each "checked in CI" against the script and each "read in" against the file.

- [ ] **Step 1:** Write the guide. For each "checked in CI", grep `install-test.sh` for the check's name and see it there.
- [ ] **Step 2:** Run every command in the guide that needs no cluster (`helm template` with the guide's values file and `KUBECONFIG=/dev/null`, `openssl`). The `kubectl create secret` commands run with `--dry-run=client -o yaml` and `KUBECONFIG=/dev/null`.
- [ ] **Step 3:** Edit the three pointers. Lint. Commit: "Add the Kubernetes install guide".

### Task 9: A database on CloudNativePG

The research read that CloudNativePG 1.30 can declare the three roles, the database and the schema, and did not try whether the pieces apply in an order that works. This task tries it. If it does not work inside the budget below, the example is not shipped and the guide says CloudNativePG was not run.

**Files:**
- Create: `deploy/examples/cloudnative-pg.yaml`
- Modify: `.github/workflows/kubernetes.yml` (job `cloudnative-pg`), `deploy/chart/check.mjs`, `deploy/KUBERNETES.md`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `install-test.sh` with `AIOS_SKIP_POSTGRES=1` and `AIOS_PSQL_POD` (Task 6); `deploy/initdb/roles.sh` as the statement of what must exist.
- Produces: one manifest an operator applies after installing the operator: a `Cluster` with `imageName` pinned to a PostgreSQL 18 image, the three roles (`aios_owner` with `bypassrls`, none superuser), the database `aios` owned by `aios_owner`, the schema `auth` owned by `aios_auth`, and `TEMPORARY` revoked from `PUBLIC` on `aios`. The role passwords come from three `kubernetes.io/basic-auth` Secrets the operator makes first.

Decisions:
- One instance in the example, and the guide says a production cluster wants more and a backup target. This plan tests neither. The guide also warns, in bold, about what deleting the `Cluster` resource or running `kubectl delete -f` on the example does to its volumes and data. A reviewer said from memory that it deletes them: read CloudNativePG's own page on it before writing the sentence.
- `imageName` is pinned because the research read that the operator's default image moved to PostgreSQL 19 on its release branch.
- The job `cloudnative-pg` runs on `workflow_dispatch` and when `deploy/examples/**` or the workflow changes, not on every pull request. It creates kind, installs the operator at 1.30.2 from its release manifest, makes the three password Secrets, applies the example, waits for the cluster to be healthy, writes the three URL Secrets from those passwords and the cluster's read-write Service name, then runs `install-test.sh` with `AIOS_SKIP_POSTGRES=1`.
- The script's `aios_app holds exactly its grants` check needs `psql` as a superuser. The job passes the CloudNativePG primary's pod name in `AIOS_PSQL_POD`, which Task 6 already reads.
- **Spike first:** whether declarative roles, the `Database` resource and its `schemas` apply in a working order, or whether `postInitApplicationSQL` is needed for the schema and the revoke. Try the declarative form first. Record which worked and the run id.
- **Budget:** one working day. If neither form passes `install-test.sh`, delete the example and the job, and write in the guide: "CloudNativePG: not run. What the database must hold is in `deploy/initdb/roles.sh`." Record what failed.
- Zalando's and Crunchy's operators are not tried. The guide names neither.

Tests:
- The `cloudnative-pg` job passes, every check of `install-test.sh` included, and its run id is in the guide beside the example.
- `the example pins PostgreSQL 18`: `check.mjs` gains one assertion that `deploy/examples/cloudnative-pg.yaml`'s `imageName` contains `:18`.

- [ ] **Step 1:** Write the example in the declarative form and the job. Dispatch it. Read the result.
- [ ] **Step 2:** If it fails on ordering, move the schema and the revoke to `postInitApplicationSQL` and dispatch again. Stop at the budget.
- [ ] **Step 3:** Write the guide's CloudNativePG paragraph from what ran. Record the spike. Commit: "Add a CloudNativePG example that the install test passes", or "Record that CloudNativePG was not run".

### Task 10: The record, and the first release

**Files:**
- Modify: `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md` ("Phases" paragraph, "### Deployment", "Open and unverified"), `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, `deploy/KUBERNETES.md`, this plan (a revision note for whatever building changed)

**Interfaces:**
- Consumes: every task's run ids and spike results.

Decisions:
- The spec's "Phases" paragraph says the Kubernetes plan was built and names the `install` job as the proof of "a Helm install passes its probes". "### Deployment" names the chart's path and the guide. "Open and unverified" gains what Task 8's last section lists as not run.
- The skeleton's Kubernetes block is marked built, with this plan's path. Its done-when line for Helm is marked met, naming the job.
- The first release needs the owner twice: his word to push the signed tag `server-v0.1.0` (`git tag -m "AIOS server 0.1.0" server-v0.1.0`), and his own hand to make the two packages public. Until both are done, the guide's install command is marked "not run from the public registry".
- After the release, from a machine with no GitHub sign-in: `helm show chart oci://ghcr.io/jrmatherly/ai-os-multiuser/charts/aios --version 0.1.0` and `docker manifest inspect` (or `skopeo inspect`) on the image both answer, and `gh attestation verify` passes. These contact only the registry, never a cluster. Record them.
- An install on a real cluster is not part of this plan. If the owner wants one on his home cluster, it is his to run or to ask for by name, with the guide.

- [ ] **Step 1:** Write the record changes. Whole suite, typecheck, lint, `check.mjs`.
- [ ] **Step 2:** Open the pull request for the branch. Two reviewers, one for security (the Secrets, the network policy, the client address, the workflows' permissions) and one for whether an operator could follow the guide. Check each finding against the code or a run before folding it in.
- [ ] **Step 3:** After the owner merges and gives his word, tag and push. Read the release run. Ask the owner to make the packages public.
- [ ] **Step 4:** Run the three registry checks. Record them in the guide and the research record on a small follow-up branch.

## Left out, on purpose

- **Several replicas.** The spec lists them as later and not committed. If they come, the research names the smallest honest version: session affinity, a broadcast of key drops, a database-backed key-material limit and a bootstrap claim that holds across processes.
- **A database in the chart.** The chart would then own data, and `helm uninstall` would be a way to lose it.
- **A PodDisruptionBudget, an autoscaler, a ServiceMonitor.** None helps one replica.
- **A Gateway API route in the chart.** An example in the guide, not run.
- **A password-file setting for the database URLs.** See call 5.
- **A local cluster on the owner's Mac.** kind on a rootless Podman machine on macOS is not documented by kind, and it would need a second Podman machine. CI is the proof.
- **Zalando's and Crunchy's operators, Argo CD and Flux, managed Kubernetes.** Not run, and the guide says so.
- **OpenShell on Kubernetes.** Phase 5.
- **A `helm test` hook.** The checks live in `install-test.sh`, so the shipped chart carries no test pod.

## Not verified when this plan was written

- Anything a cluster does. Task 1 is the first time this server meets a Kubernetes API server.
- That `Recreate` never overlaps two pods. It is Kubernetes' documented behaviour, not re-read. Task 1, spike 3.
- What Traefik sends to a backend. A reviewer read in its source that it replaces a client's `X-Forwarded-For` with the address it saw. Not run. Task 1, spike 4. Call 6's empty default rests on it.
- That a namespace selector does not match a controller on the host network, a load balancer that reaches pods directly, or Cilium's ingress traffic. From review, from memory. It is why `networkPolicy.from` exists.
- That `node` as process 1 ignores `SIGTERM` before a handler is registered. Task 1, spike 2.
- That the `postgres:18` fixture starts under the `restricted` standard as described. Task 1, spike 1.
- That kind's network enforces a NetworkPolicy. Task 1, spike 5.
- That the `restricted` Pod Security Standard admits the pod as specified, and the mode at which uid 1000 can read a Secret file. Task 1, spike 1.
- `helm/kind-action`'s current version, Traefik's chart version and every action's commit. Each task reads them when it pins them.
- That Ingress NGINX is retired. Reported by the research from a search summary. Nothing in the chart depends on it.
- The CloudNativePG facts. All are the researcher's, read at source by them and not re-read here. Task 9 runs them or drops the example.
- That Buildah accepts `--platform=$BUILDPLATFORM`. Task 7, spike 1.
- That a package pushed with `GITHUB_TOKEN` starts private. Task 7, spike 3.

## Decided by the owner (2026-12-01)

The owner was shown six choices with a recommendation each and answered: "i defer to your researched, identified, validated and confirmed findings and recommendations". They are in the spec's "Owner decisions" table, marked "phase 4".

1. **Names.** `ghcr.io/jrmatherly/ai-os-multiuser/server` for the image and `…/charts/aios` for the chart.
2. **Releases.** A signed tag `server-v<version>`, first 0.1.0, pushed on the owner's word. He makes the two packages public.
3. **Architectures.** `amd64` and `arm64`.
4. **Where the proof runs.** CI on kind only.
5. **The test controller.** Traefik.
6. **The network policy.** On by default.

## Review (2026-12-01)

Two reviewers read the first draft, one for Kubernetes and security and one for whether it could be built against the code. Each finding was checked against the code, a run or the installed packages before it was folded in, or is marked "from review, not run" where it could not be. What changed is listed in the research record under "Kubernetes plan: review".

## Revision after building (2026-12-02)

Tasks 1 to 9 and Step 1 of Task 10 are built. The text above is the plan as written and is not changed. Each line here is one place the build departs from it, with the reason and where the evidence is. Run ids are GitHub Actions runs of this repository. "The research record" is `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, under "Kubernetes plan, Task <n>".

How it landed:

- **Two pull requests, not one branch.** Task 1 landed alone as pull request 28, at the owner's word, so the workflow was on `main` before the chart was built (merge `c94c6ee`, read in `git log`). Tasks 2 to 10 are together on branch `phase-4-kubernetes-build`, pull request 29, also at his word. "Conventions for every task" names one branch, `phase-4-kubernetes`.
- **More than one commit per task.** A cluster check counts only when a run shows it fail, so each break and its put-back is a pushed commit, and each review's fixes are a commit of their own (read in `git log c94c6ee..`). "Conventions for every task" says one commit per task.

Task 1:

- **Spike 2 held the pod on the migration's lock, not on a wrong database host.** The 5-second connect timeout would end the init container long before the grace period. The research record, Task 1, row 2b, run 46810363212.
- **The spikes left the install script.** After Task 1's review they ran only when the workflow was started by hand with `spikes` on (`AIOS_SPIKES=1`). Task 6 removed them, as the plan's "replaced in Task 6" allows. `AIOS_SPIKES` and the `spikes` input are gone: neither word is in `deploy/chart/ci/install-test.sh` or `.github/workflows/kubernetes.yml` (searched here). Their answers stay in the research record, Task 1.

Task 2:

- **The compose file was rendered with `docker compose`, not `podman compose`.** No Podman machine is started for this plan. From the build's ledger, not checked again here.

Task 3:

- **The trusted-proxy check refuses two more forms.** An address with a zone, such as `fe80::1%eth0`, and an IPv4-mapped address with a prefix above 32, such as `::ffff:10.0.0.0/104`. Each passed the check the plan describes, and Better Auth drops each with only a warning, which is the failure the check exists to prevent. Read in `isAddressOrRange` in `packages/core/src/config/config.ts`. Commit `d63f3e4`.
- **A test the plan does not list** holds the server's check to Better Auth's: `Better Auth takes every trusted proxy the config accepts` in `apps/server/src/auth/client-address.test.ts`. It goes through the real auth object, because Better Auth's own check is not exported to the server.

Task 4:

- **Each Secret volume mounts only its own keys, with `items`.** This replaces "Each Secret is mounted whole" in Task 4. One Secret named for `secrets.app`, `secrets.pepper` and `secrets.owner` at once would have put the owner URL in the app container and the pepper in the init container, against two lines of "Global Constraints". Read in `deploy/chart/templates/deployment.yaml`. Commit `6862fa9`. Call 3 still holds as written. What follows from the change: a key an operator adds to a Secret beyond the ones call 3 names is not mounted.
- **The `SIGTERM` handlers were added.** Task 4's conditional applied, because Task 1's spike 2 measured 30.7 s for a pod held in migration. `apps/server/src/main.ts` exits on `SIGTERM` and `SIGINT` until it listens, and `apps/server/src/migrate-all.ts` exits 143 (read in both files). No unit test covers them. The cluster check below is the proof.
- **The chart has no `kubeVersion`,** as Task 4 says (read in `deploy/chart/Chart.yaml`). Task 8's "Kubernetes 1.33 or newer (inferred: the chart's `kubeVersion`)" cited a field that does not exist, and was dropped. The guide says v1.37.0 was checked in CI and that any older version was not run.
- **`podAnnotations` and `nodeSelector` values must be strings.** Task 4 lists both among the free-form maps. Their keys stay free. Kubernetes takes only strings there, so another type now fails at render and not at install. Read in `deploy/chart/values.schema.json`.

Task 5:

- **A `publicUrl` with no host is refused,** with `publicUrl has no host`. The review found that such a URL rendered an Ingress with an empty host, which matches every name (from the build's ledger). The refusal is read in `deploy/chart/templates/_helpers.tpl`, and the check `a publicUrl with no host is refused` in `deploy/chart/check.mjs`. Commit `ecdc5e3`.

Task 6:

- **One check was added:** `a pod deleted while migrating goes within 30 seconds`, as Task 4's conditional asks. The pod went in 0.8 s with a grace period of 130 s (read in the log of run 46888956114). Not run: the check with the handler removed.
- **The log has eighteen `ok:` lines, not the plan's sixteen checks.** The two more are the fixture's `the database roles exist` and the check above. `deploy/KUBERNETES.md` section 11 lists them.
- **Each check runs in its own subshell under one wrapper,** so a check that dies prints `FAILED: <name>` and the rest still run. The plan has each failure exit 1. The uninstall check runs only when every check before it passed, so a failed release stays for the failure step. The research record, Task 6, runs 46888956114 and 46889809478.

Task 7:

- **A third trigger: `pull_request`** on `.github/workflows/server-release.yml`, `deploy/Containerfile` and `deploy/release-check.sh`. Task 7 says "A tag, never a pull request" and tests with a `workflow_dispatch` run on the branch. A workflow can be started by hand only once its file is on `main`, so that test could not run before the merge. A pull request run publishes nothing.
- **Two jobs after `check`, not one `release` job.** `dry-run` runs on a pull request or by hand, with `contents: read` and `packages: read`. `release` runs only on a pushed `server-v*` tag and alone holds the write scopes and the publishing steps. A pull request run then never holds a token that could publish. Read in the workflow. Run 46905096729: `check` and `dry-run` passed, `release` skipped (read with `gh run view`).
- **An image already in the registry is used only if its attestation verifies** for this tag and this workflow. Otherwise `release` stops. The plan pushes "only what is absent" and takes what is present on trust. The chart is not attested, so a chart already there is still taken on trust. Not run: it needs a tag and a published image.
- **The chart-absence check uses `docker manifest inspect`, not `helm show chart`.** For a chart that is absent Helm prints `not found`, which is not the `manifest unknown` the plan requires before counting something as absent. The research record, Task 7, run locally against public paths.
- **Spike 2 runs `node dist/main.js`, not `node -e "import('./dist/main.js')"`.** `main()` runs only when `main.js` is node's own script (read in `apps/server/src/main.ts`), so the import printed no error. Runs 46895167593 (the import, failed) and 46895667352 (passing).
- **A file the plan does not list:** `deploy/release-check.sh` holds the tag and changelog check, so it can be run locally as Task 7's third test asks.
- **`ARG BUILDPLATFORM` is declared** in `deploy/Containerfile`, as spike 1 allows. Inferred from containers/common's documentation. Not run under Podman.

Task 8:

- **Section 1 states the version CI ran,** not a floor. See Task 4 above.
- **The restore steps never route through the block that makes a pepper.** The review of the first draft found that its restore steps led through the block that makes a new pepper (from the build's ledger), and a new pepper loses every restored personal space. The pepper block is now separate, marked once ever and guarded by `noclobber`, and Restore is its own steps that take the pepper from the offline copy. Read in `deploy/KUBERNETES.md` sections 3 and 8. Commit `4069d33`. The restore itself was not run on a cluster.

Task 9:

- **The job is chosen by a `changes` job, not by a path filter.** `cloudnative-pg` runs when started by hand, or when `changes` finds `deploy/examples/` or the workflow in the diff. A job cannot carry a path filter of its own, and the workflow's filter also decides `render` and `install`. The rule is the plan's. Read in `.github/workflows/kubernetes.yml`. Run 46919133586.
- **The job has its own database check before any migration:** step `The example holds what roles.sh makes`. Migration 0001 itself revokes `TEMPORARY` from `PUBLIC` (read in `packages/core/src/db/migrations/0001_schemas.ts`), so the install test's `aios_app holds exactly its grants` would pass on an example that left the revoke out. With the example's revoke removed, the new step failed: run 46917954353.
- **The last round of this task ran after the outage.** Commits `34a5445` and `694dc1a` widen that check, make `changes` answer yes when its diff fails, and add a wait on the `Database` resource. GitHub Actions was in an outage on 2026-12-02, and this line first said neither commit had a run. `34a5445` has one that passed, 46931864894. `694dc1a` has none of its own. Later commits moved the database to namespace `aios-db`, granted `CONNECT` by name and named the images by digest. Run 46951607268, on the branch head `9afc5b4`, passed `changes`, `render`, `install` and `cloudnative-pg` with all of it. Its lines are in the research record, "Kubernetes plan, the runs at the branch head".

Task 10:

- **Only Step 1 is done.** Steps 2 to 4 wait for the review of pull request 29, the owner's merge and his word for the tag. No tag `server-v0.1.0` exists (`git ls-remote --tags origin 'server-v*'` printed nothing).

Where the sections that are not edited now differ from the code:

- **"Global Constraints", "Never touch a cluster that is not the test's own":** "Cluster commands run only inside the `kubernetes` workflow". `server-release.yml` also creates a kind cluster named `aios-ci` and runs `install-test.sh` on it, in `dry-run` and in `release`, as Task 7 asks. The rule's intent holds: the script still refuses any context but `kind-aios-ci`.
- **"Calls made in this plan":** no call contradicts the code. Call 3 reads differently since Task 4's change, as said above.
- **"Not verified when this plan was written":** Task 1 answered the cluster lines. Two stay open and need the first tag: whether a package pushed with `GITHUB_TOKEN` starts private, and `gh attestation verify` with no GitHub sign-in.

What is still open after the build is in the spec, under "Open and unverified", "From the Kubernetes plan's build".
