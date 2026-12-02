#!/usr/bin/env bash
# install-test.sh [chart directory, default deploy/chart]
# Installs the chart on the kind cluster the kubernetes workflow makes, then checks what an operator relies on.
# Run only by that workflow. Its log is public: no set -x, and no secret is ever printed.
#   AIOS_IMAGE          the server image, already in the cluster (default aios:ci)
#   AIOS_SKIP_POSTGRES  1: the caller made the database and the Secrets aios-app, aios-pepper and aios-owner in namespace aios
#   AIOS_PSQL_POD       where `psql -U postgres -d aios` runs as a superuser (default deploy/postgres, the fixture)
#   AIOS_PSQL_NAMESPACE the namespace of AIOS_PSQL_POD (default aios)
if [ "$(kubectl config current-context 2>/dev/null)" != kind-aios-ci ]; then
  echo "refusing: the context is not kind-aios-ci" >&2
  exit 1
fi
set -euo pipefail

k() { kubectl --context kind-aios-ci "$@"; }
h() { helm --kube-context kind-aios-ci "$@"; }

ok() { echo "ok: $1"; }
failed() { # name evidence...
  echo "FAILED: $1" >&2
  shift
  printf '%s\n' "$@" >&2
  reported=1
  exit 1
}

here="$(cd "$(dirname "$0")" && pwd)"
chart="${1:-deploy/chart}"
image="${AIOS_IMAGE:-aios:ci}"
psql_pod="${AIOS_PSQL_POD:-deploy/postgres}"
psql_ns="${AIOS_PSQL_NAMESPACE:-aios}"
tmp="${RUNNER_TEMP:?run this from the kubernetes workflow}/aios-ci"
rm -rf "$tmp"
mkdir -p "$tmp"
secrets="$tmp/secrets"
(umask 077 && mkdir "$secrets")

# shortcut: an image named by digest is not split, pass a tag until a caller needs a digest.
release_args=(-f "$here/values.yaml" --set "image.repository=${image%:*}" --set "image.tag=${image##*:}")

# Masked first: PostgreSQL logs a failed statement whole, and a failure prints the end of its log.
put() {
  echo "::add-mask::$2"
  (umask 077 && printf '%s' "$2" >"$secrets/$1")
}
from_files() { for key in "$@"; do printf -- '--from-file=%s=%s\n' "$key" "$secrets/$key"; done; }
secret() { # name keys...
  local name="$1"
  shift
  mapfile -t args < <(from_files "$@")
  k -n aios create secret generic "$name" "${args[@]}"
}
sql() { k -n "$psql_ns" exec "$psql_pod" -- psql -U postgres -d aios -tAc "$1"; }
ms() { date +%s%3N; }
seconds_since() { awk -v a="$1" -v b="$(ms)" 'BEGIN { printf "%.1f", (b - a) / 1000 }'; }
under() { awk -v s="$1" -v max="$2" 'BEGIN { exit !(s < max) }'; }

# --- set-up ---
if [ "${AIOS_SKIP_POSTGRES:-}" != 1 ]; then
  k create namespace aios
  k label namespace aios pod-security.kubernetes.io/enforce=restricted
  # Hex, so a password needs no escaping inside a URL.
  for role in postgres aios_owner aios_auth aios_app; do put "${role}_password" "$(openssl rand -hex 24)"; done
  url_for() { printf 'postgres://%s:%s@postgres.aios.svc:5432/aios' "$1" "$(cat "$secrets/$1_password")"; }
  put owner_database_url "$(url_for aios_owner)"
  put auth_database_url "$(url_for aios_auth)"
  put app_database_url "$(url_for aios_app)"
  put auth_secrets "1:$(openssl rand -base64 32)"
  put personal_key_pepper "$(openssl rand -base64 32)"

  secret aios-db-passwords postgres_password aios_owner_password aios_auth_password aios_app_password
  k -n aios create configmap aios-initdb --from-file=roles.sh="$here/../../initdb/roles.sh"
  k -n aios apply -f "$here/postgres.yaml"
  k -n aios wait --for=condition=Available deployment/postgres --timeout=180s
  # As compose's health check: schema auth is roles.sh's last step. Over TCP, because during set-up the server listens on its socket only.
  roles_ready() {
    k -n aios exec deploy/postgres -- psql -h 127.0.0.1 -U postgres -d aios -tAc \
      "select 1 from pg_roles, pg_namespace where rolname = 'aios_app' and nspname = 'auth'" 2>/dev/null | grep -qx 1
  }
  for _ in $(seq 1 60); do
    if roles_ready; then break; fi
    sleep 2
  done
  roles_ready || failed "the database roles exist" "$(k -n aios logs deploy/postgres --tail=50)"
  ok "the database roles exist"

  secret aios-app app_database_url auth_database_url auth_secrets
  secret aios-pepper personal_key_pepper
  secret aios-owner owner_database_url
fi

# Traefik with its defaults, an echo server behind it, and two pods to send from: one in namespace
# client, which the policy shuts out, and one in namespace traefik, which it admits.
# The fetch is the one step that leaves the runner, so it alone gets three attempts.
for attempt in 1 2 3; do
  rm -rf "$tmp"/traefik*  # helm refuses to untar over an earlier attempt
  h pull oci://ghcr.io/traefik/helm/traefik:42.3.1@sha256:a702a4316735397ecd1c3ed5287cccf87cdbc69abb0451c0b2d371408473bc33 --untar --untardir "$tmp" && break
  [ "$attempt" = 3 ] && failed "the Traefik chart is fetched" "three attempts failed"
  sleep 5
done
h -n traefik install traefik "$tmp/traefik" --create-namespace --set service.spec.type=ClusterIP \
  --set image.digest=sha256:f4bb143d1135a579b630ed491e17ec50f6f7c9c6a30585ff3d385471d2a86f5a --set versionOverride=v3.7.17 --wait --timeout 5m >/dev/null
k create namespace echo
k -n echo apply -f - <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata: {name: whoami}
spec:
  selector: {matchLabels: {app: whoami}}
  template:
    metadata: {labels: {app: whoami}}
    spec:
      containers: [{name: whoami, image: docker.io/traefik/whoami:v1.12.0@sha256:c4717a8d1f0134a7444e24f881160e033991f23027c6c5a9a3f8fd22e70d1d44, ports: [{containerPort: 80}]}]
---
apiVersion: v1
kind: Service
metadata: {name: whoami}
spec:
  selector: {app: whoami}
  ports: [{port: 80}]
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: {name: whoami}
spec:
  ingressClassName: traefik
  rules: [{host: echo.example.test, http: {paths: [{path: /, pathType: Prefix, backend: {service: {name: whoami, port: {number: 80}}}}]}}]
YAML
k -n echo rollout status deployment/whoami --timeout=3m >/dev/null
k create namespace client
k -n client run probe --image=docker.io/curlimages/curl:8.23.0@sha256:3fb7e13e5d179a845c97d78204f3f1064d1907037f26a3ebf91710571151fd93 --restart=Never --command -- sleep 3600
k -n traefik run inside --image=docker.io/curlimages/curl:8.23.0@sha256:3fb7e13e5d179a845c97d78204f3f1064d1907037f26a3ebf91710571151fd93 --restart=Never --command -- sleep 3600
k -n client wait --for=condition=Ready pod/probe --timeout=3m >/dev/null
k -n traefik wait --for=condition=Ready pod/inside --timeout=3m >/dev/null
client_ip="$(k -n client get pod probe -o jsonpath='{.status.podIP}')"
probe() { k -n client exec probe -- curl -sS -m 5 "$@"; }
via() { probe -H 'Host: aios.example.com' "http://traefik.traefik.svc$1" "${@:2}"; }
until_200() { # curl args: retries until Traefik routes the request
  for _ in $(seq 1 30); do
    [ "$(probe -o /dev/null -w '%{http_code}' "$@" 2>/dev/null)" = 200 ] && return 0
    sleep 2
  done
  return 1
}
until_200 -H 'Host: echo.example.test' http://traefik.traefik.svc/ || failed "Traefik routes to the echo server"

pods=(-n aios get pods -l app.kubernetes.io/instance=aios)
pod_fields() { k "${pods[@]}" -o jsonpath="$1"; }
# The pod that is not being deleted.
pod_name() { pod_fields '{range .items[*]}{.metadata.name} {.metadata.deletionTimestamp}{"\n"}{end}' | awk 'NF == 1 { print $1 }' | tail -1; }
# One pod, Ready, within the seconds given. Not rollout status, which can still report a deleted pod as available.
wait_ready() {
  local t
  t="$(ms)"
  while under "$(seconds_since "$t")" "$1"; do
    [ "$(pod_fields '{range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}')" = True ] && return 0
    sleep 1
  done
  return 1
}

# --- install: every later check needs it, so a failure here stops the run ---
name="helm install --wait exits 0 and the pod is Ready"
t0="$(date +%s)"
# Never --rollback-on-failure: a failed install stays for the workflow's failure step to print.
h -n aios install aios "$chart" "${release_args[@]}" --wait --timeout 120s || failed "$name" "helm install exited non-zero"
echo "helm install --wait took $(($(date +%s) - t0))s"
ready="$(pod_fields '{range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}')"
restarts="$(pod_fields '{range .items[*]}{range .status.initContainerStatuses[*]}{.restartCount}{end}{range .status.containerStatuses[*]}{.restartCount}{end}{"\n"}{end}')"
[ "$ready" = True ] && [ "$restarts" = 00 ] || failed "$name" "Ready: $ready" "restarts (migrate, app): $restarts"
ok "$name"

svc="$(k -n aios get svc -l app.kubernetes.io/instance=aios -o jsonpath='{.items[0].metadata.name}')"
app() { k -n aios exec "deploy/$svc" -c app -- "$@"; }

# --- the checks: each runs in a subshell, so a failure is recorded and the next still runs ---
probe_paths() {
  name="the three probe paths answer inside the pod"
  local out
  # shellcheck disable=SC2016 # JavaScript, expanded in the pod
  out="$(app node --input-type=module -e '
for (const p of ["/healthz", "/startupz", "/readyz"]) {
  const r = await fetch(`http://127.0.0.1:8787${p}`);
  console.log(p, r.status, await r.text());
}' 2>&1)" || failed "$name" "$out"
  for p in /healthz /startupz /readyz; do
    grep -qxF "$p 200 {\"ok\":true}" <<<"$out" || failed "$name" "$out"
  done
  ok "$name"
}

uid_1000() {
  name="the app runs as uid 1000"
  local uid
  uid="$(app id -u)"
  [ "$uid" = 1000 ] || failed "$name" "id -u: $uid"
  ok "$name"
}

read_only_root() {
  name="the root is read-only and /tmp is not"
  if app touch /x 2>/dev/null; then failed "$name" "touch /x succeeded"; fi
  app touch /tmp/x || failed "$name" "touch /tmp/x failed"
  ok "$name"
}

no_core_dumps() {
  name="core dumps are off and node is process 1"
  local cmdline core soft hard
  cmdline="$(app cat /proc/1/cmdline | tr '\0' ' ')"
  core="$(app cat /proc/1/limits | grep 'Max core file size')"
  read -r _ _ _ _ soft hard _ <<<"$core"
  [ "${cmdline%% *}" = node ] && [ "$soft:$hard" = 0:0 ] || failed "$name" "/proc/1/cmdline: $cmdline" "/proc/1/limits: $core"
  ok "$name"
}

no_owner_url() {
  name="the app holds no owner URL"
  local held
  # Prints only the names of what it finds, never a value. "checked" shows the command ran.
  # shellcheck disable=SC2016 # expanded in the pod
  held="$(app sh -c 'for v in MIGRATE_DATABASE_URL_FILE MIGRATE_DATABASE_URL; do printenv "$v" >/dev/null && echo "$v"; done
    test -e /run/secrets/owner && echo /run/secrets/owner; find /run/secrets -name owner_database_url; echo checked')"
  [ "$held" = checked ] || failed "$name" "the app container holds: ${held%checked}"
  ok "$name"
}

pepper_where_it_belongs() {
  name="the app holds the pepper and the migration did not"
  local mounts sources keys s
  app test -f /run/secrets/pepper/personal_key_pepper || failed "$name" "no /run/secrets/pepper/personal_key_pepper in the app container"
  mounts="$(pod_fields '{.items[0].spec.initContainers[?(@.name=="migrate")].volumeMounts[*].name}')"
  [[ " $mounts " == *" app "* && " $mounts " != *" pepper "* ]] || failed "$name" "migrate mounts: $mounts"
  # Whatever the volumes are named: each Secret key migrate's mounts hold. A volume with no items holds the whole Secret.
  sources="$(k "${pods[@]}" -o json | jq -r '.items[0].spec as $s
    | [$s.initContainers[] | select(.name == "migrate") | .volumeMounts[].name] as $m
    | $s.volumes[] | select(.name as $n | $m | index($n)) | .secret // empty
    | if .items then .items[].key else "secret:" + .secretName end')"
  keys="$(while read -r s; do
    case "$s" in
      secret:*) k -n aios get secret "${s#secret:}" -o json | jq -r '.data | keys[]' ;;
      ?*) echo "$s" ;;
    esac
  done <<<"$sources")"
  if grep -qx personal_key_pepper <<<"$keys"; then failed "$name" "migrate's mounts hold the keys:" "$keys"; fi
  grep -qx app_database_url <<<"$keys" || failed "$name" "migrate's mounts hold no app_database_url, so this read the wrong container:" "$keys"
  ok "$name"
}

app_grants() {
  name="aios_app holds exactly its grants"
  local roles
  # The query deploy/smoke.sh runs: no temporary tables, no row-security bypass, no DELETE on notes or the audit log.
  roles="$(sql "
    select has_database_privilege('aios_app', 'aios', 'TEMP'), rolbypassrls, rolsuper,
           has_table_privilege('aios_app', 'app.notes', 'DELETE'),
           has_table_privilege('aios_app', 'app.note_revisions', 'DELETE'),
           has_table_privilege('aios_app', 'app.audit_log', 'DELETE')
    from pg_roles where rolname = 'aios_app'")"
  [ "$roles" = "f|f|f|f|f|f" ] || failed "$name" "got: $roles"
  ok "$name"
}

through_the_controller() {
  name="the sign-in page and the security header arrive through the controller"
  local code headers
  until_200 -H 'Host: aios.example.com' http://traefik.traefik.svc/healthz || failed "$name" "Traefik never routed /healthz to the server"
  code="$(via /sign-in -o /dev/null -w '%{http_code}')"
  headers="$(via / -o /dev/null -D -)"
  [ "$code" = 200 ] || failed "$name" "/sign-in answered $code"
  grep -qi '^content-security-policy:' <<<"$headers" || failed "$name" "/ answered without content-security-policy:" "$headers"
  ok "$name"
}

forged_address() {
  name="a forged address does not become the rate-limit key"
  local start code key
  # The database's clock, so only the row this request wrote or touched counts, even on a database used before.
  start="$(sql 'select (extract(epoch from clock_timestamp()) * 1000)::bigint')"
  code="$(via /api/auth/get-session -o /dev/null -w '%{http_code}' -H 'X-Forwarded-For: 192.0.2.1' -H 'X-Real-IP: 192.0.2.2')"
  [ "$code" = 200 ] || failed "$name" "GET /api/auth/get-session answered $code"
  key="$(sql "select key from auth.\"rateLimit\" where key like '%|/get-session' and \"lastRequest\" >= $start")"
  [[ "$key" == "$client_ip|/get-session" ]] || failed "$name" "keys written by this request: ${key:-none}" "the client pod: $client_ip"
  ok "$name"
}

plain_http() {
  name="plain HTTP is not passed off as HTTPS"
  local proto
  proto="$(probe -H 'Host: echo.example.test' -H 'X-Forwarded-Proto: https' http://traefik.traefik.svc/ |
    tr -d '\r' | awk 'tolower($1) == "x-forwarded-proto:" { print $2 }')"
  [ "$proto" = http ] || failed "$name" "the echo server got X-Forwarded-Proto: $proto"
  ok "$name"
}

around_the_controller() {
  name="the app cannot be reached around the controller"
  local url="http://$svc.aios.svc/healthz" inside rc out
  inside="$(k -n traefik exec inside -- curl -sS -m 5 -o /dev/null -w '%{http_code}' "$url" 2>&1)" || true
  [ "$inside" = 200 ] || failed "$name" "from namespace traefik, $url answered: $inside"
  if out="$(probe -o /dev/null -w '%{http_code}' "$url" 2>&1)"; then rc=0; else rc=$?; fi
  # 28 is a timeout: the policy dropped the packets. Anything else, a bad name included, is not this check passing.
  [ "$rc" = 28 ] || failed "$name" "from namespace client, curl exited $rc: $out"
  ok "$name"
}

upgrade_replaces_pod() {
  name="an upgrade replaces the pod and passes"
  local old now
  old="$(pod_name)"
  h -n aios upgrade aios "$chart" "${release_args[@]}" --set podAnnotations.run=upgrade --wait --timeout 120s >/dev/null ||
    failed "$name" "helm upgrade exited non-zero" "$(k "${pods[@]}")"
  now="$(pod_fields '{range .items[*]}{.metadata.name}{"\n"}{end}')"
  [ "$(wc -l <<<"$now")" = 1 ] && [ -n "$now" ] && [ "$now" != "$old" ] || failed "$name" "before: $old" "after: $now"
  ok "$name"
}

deleted_pod_returns() {
  name="a deleted pod stops in time and comes back"
  local t took back
  t="$(ms)"
  k -n aios delete pod "$(pod_name)" --timeout=60s >/dev/null
  took="$(seconds_since "$t")"
  t="$(ms)"
  wait_ready 60 || failed "$name" "deleted in ${took}s, no new pod Ready within 60s" "$(k "${pods[@]}")"
  back="$(seconds_since "$t")"
  echo "deleting the Ready pod took ${took}s; its successor was Ready ${back}s later"
  under "$took" 30 || failed "$name" "deleting the pod took ${took}s"
  ok "$name"
}

# Held on migrate's advisory lock (LOCK_KEY in packages/core/src/db/migrate.ts), not a wrong host:
# the 5 s connect timeout would end the init container by itself.
# Ends the session that holds the lock, however the check ends. The sleep bounds a session that connects after this ran.
stop_lock() {
  kill "$lock_pid" 2>/dev/null || true
  sql "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'aios-ci-lock'" >/dev/null || true
}
lock_rows() { sql "select count(*) from pg_locks where locktype = 'advisory' and objid = 7301001 and $1"; }
deleted_while_migrating() {
  name="a pod deleted while migrating goes within 30 seconds"
  local pod state waiting t took
  k -n "$psql_ns" exec "$psql_pod" -- env PGAPPNAME=aios-ci-lock psql -U postgres -d aios \
    -c 'select pg_advisory_lock(7301001)' -c 'select pg_sleep(300)' >/dev/null 2>&1 &
  lock_pid=$!
  on_exit=stop_lock
  held_by_us="granted and pid in (select pid from pg_stat_activity where application_name = 'aios-ci-lock')"
  for _ in $(seq 1 30); do
    [ "$(lock_rows "$held_by_us")" = 1 ] && break
    sleep 1
  done
  [ "$(lock_rows "$held_by_us")" = 1 ] || failed "$name" "the test session never held the lock"
  k -n aios delete pod "$(pod_name)" --timeout=60s >/dev/null
  for _ in $(seq 1 120); do
    pod="$(pod_name)"
    state="$(k -n aios get pod "$pod" -o jsonpath='{.status.initContainerStatuses[?(@.name=="migrate")].state}' 2>/dev/null || true)"
    waiting="$(lock_rows 'not granted')"
    [ "$waiting" = 1 ] && [[ "$state" == *'"running"'* ]] && break
    sleep 1
  done
  # A pod that was never held proves nothing about its handler.
  [ "$waiting" = 1 ] && [[ "$state" == *'"running"'* ]] ||
    failed "$name" "not held: waiting lock rows $waiting, migrate state of $pod: $state"
  echo "held: $pod's migrate is running and its session waits on the lock"
  t="$(ms)"
  # Gives up at the 30 s this check allows, so a missing handler fails below with the time it took.
  k -n aios delete pod "$pod" --timeout=30s >/dev/null || true
  took="$(seconds_since "$t")"
  stop_lock
  echo "deleting the pod while its init container waited to migrate took ${took}s (terminationGracePeriodSeconds 130)"
  under "$took" 30 || failed "$name" "deleting the pod took ${took}s"
  wait_ready 60 || failed "$name" "no pod Ready within 60s after the lock went" "$(k "${pods[@]}")"
  ok "$name"
}

# The aios-owner Secret as the check found it, whoever made it, so the same one goes back.
saved="$secrets/owner.json"
put_owner_back() { k -n aios replace -f "$saved" >/dev/null || true; }
failed_migration() {
  name="a failed migration fails the upgrade and says nothing secret"
  local t rc out took running pod wrong log
  (umask 077 && k -n aios get secret aios-owner -o json | jq 'del(.metadata.resourceVersion, .metadata.uid, .metadata.creationTimestamp, .metadata.managedFields)' >"$saved")
  on_exit=put_owner_back
  put wrong_password "$(openssl rand -hex 24)"
  wrong="$(cat "$secrets/wrong_password")"
  (umask 077 && jq -r '.data.owner_database_url' "$saved" | base64 -d |
    sed -E "s#^(postgres(ql)?://[^:/@]+:)[^@]*@#\1$wrong@#" >"$secrets/owner_database_url")
  grep -qF ":$wrong@" "$secrets/owner_database_url" || failed "$name" "could not put a wrong password into the owner URL"
  k -n aios create secret generic aios-owner --from-file=owner_database_url="$secrets/owner_database_url" \
    --dry-run=client -o json | k -n aios replace -f - >/dev/null

  t="$(ms)"
  if out="$(h -n aios upgrade aios "$chart" "${release_args[@]}" --set podAnnotations.run=failed-migration --wait --timeout 90s 2>&1)"; then rc=0; else rc=$?; fi
  took="$(seconds_since "$t")"
  running="$(pod_fields '{range .items[*]}{.status.containerStatuses[?(@.name=="app")].state.running.startedAt}{end}')"
  pod="$(pod_name)"
  log="$secrets/migrate.log"
  { k -n aios logs "$pod" -c migrate 2>/dev/null || true; k -n aios logs "$pod" -c migrate --previous 2>/dev/null || true; } >"$log"
  echo "helm upgrade exited $rc after ${took}s; it printed:"
  printf '%s\n' "$out" | tail -5 | sed 's/^/  /'

  # Put back before judging, so a failure here leaves a working release for the checks after it.
  put_owner_back
  k -n aios delete pod "$pod" --timeout=60s >/dev/null
  wait_ready 60 || failed "$name" "with the right Secret back, no pod Ready within 60s" "$(k "${pods[@]}")"

  [ "$rc" != 0 ] || failed "$name" "helm upgrade exited 0"
  [ -z "$running" ] || failed "$name" "an app container ran with the wrong owner password (started $running)"
  grep -q 28P01 "$log" || failed "$name" "the migrate log does not show the password failure (28P01); it has $(wc -l <"$log") lines"
  if grep -qF "$wrong" "$log"; then failed "$name" "the migrate log holds the wrong password"; fi
  if grep -qF 'postgres://' "$log"; then failed "$name" "the migrate log holds a postgres:// URL"; fi
  ok "$name"
}

uninstall_keeps_secrets() {
  name="uninstall leaves the operator's Secrets"
  local left
  h -n aios uninstall aios --wait --timeout 120s >/dev/null || failed "$name" "helm uninstall exited non-zero"
  left="$(k -n aios get secret aios-app aios-pepper aios-owner -o name 2>&1 || true)"
  [ "$(grep -c '^secret/' <<<"$left")" = 3 ] || failed "$name" "after uninstall: $left"
  ok "$name"
}

failures=()
# Runs one check in a subshell. Any non-zero exit, from failed or from a bare command under set -e,
# prints FAILED with the check's name; the check's on_exit cleanup runs however it ends; the next check still runs.
check() {
  set +e
  (
    set -eE
    name="$1" reported="" on_exit="" why="no command failed"
    trap 'why="line $LINENO: $BASH_COMMAND exited $?"' ERR
    trap 'rc=$?; [ -z "$on_exit" ] || $on_exit; [ "$rc" = 0 ] || [ -n "$reported" ] || echo "FAILED: $name ($why)" >&2' EXIT
    "$1"
  )
  local rc=$?
  set -e
  [ "$rc" = 0 ] || failures+=("$1 (exit $rc)")
}
for c in probe_paths uid_1000 read_only_root no_core_dumps no_owner_url pepper_where_it_belongs app_grants \
  through_the_controller forged_address plain_http around_the_controller upgrade_replaces_pod deleted_pod_returns \
  deleted_while_migrating failed_migration; do
  check "$c"
done
if [ "${#failures[@]}" -gt 0 ]; then
  echo "not run: uninstall leaves the operator's Secrets, because an earlier check failed; the release is left for the failure step"
  printf 'FAILED checks: %s\n' "${failures[*]}" >&2
  exit 1
fi
check uninstall_keeps_secrets
if [ "${#failures[@]}" -gt 0 ]; then
  printf 'FAILED checks: %s\n' "${failures[*]}" >&2
  exit 1
fi
echo "every check passed"
