#!/usr/bin/env bash
# install-test.sh [chart directory, default deploy/chart]
# Installs the server on the kind cluster the kubernetes workflow makes, then checks it.
# Run only by that workflow. Its log is public: no set -x, and no secret is ever printed.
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
  exit 1
}

here="$(cd "$(dirname "$0")" && pwd)"
tmp="${RUNNER_TEMP:?run this from the kubernetes workflow}/aios-ci"
rm -rf "$tmp"
mkdir -p "$tmp"
# The chart is copied so the checks can patch it without touching the source.
cp -R "${1:-deploy/chart}" "$tmp/chart"
chart="$tmp/chart"

# What the spikes need and the scratch chart lacks: the app command (spike 2), a pod annotation
# that an upgrade can change (spikes 3 and 6) and a NetworkPolicy (spike 5).
deployment="$chart/templates/deployment.yaml"
awk '/containerPort: 8787/ && !done { print "          command: [sh, -c, '\''ulimit -c 0 && exec node dist/main.js'\'']"; done = 1 } { print }' \
  "$deployment" >"$deployment.new"
mv "$deployment.new" "$deployment"
sed -i 's#^    metadata: {labels: {app: aios}}$#    metadata: {labels: {app: aios}, annotations: {aios-ci/run: {{ .Values.run | quote }}}}#' "$deployment"
if ! grep -q 'exec node dist/main.js' "$deployment" || ! grep -q 'aios-ci/run' "$deployment"; then
  failed "the chart copy is patched" "$(cat "$deployment")"
fi
printf 'run: "0"\nnetworkPolicy: false\n' >>"$chart/values.yaml"
cat >"$chart/templates/networkpolicy.yaml" <<'YAML'
{{- if .Values.networkPolicy }}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: aios}
spec:
  podSelector: {matchLabels: {app: aios}}
  policyTypes: [Ingress]
  ingress:
    - from: [{namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: traefik}}}]
      ports: [{port: 8787}]
{{- end }}
YAML

# --- set-up ---
k create namespace aios
k label namespace aios pod-security.kubernetes.io/enforce=restricted

secrets="$tmp/secrets"
(umask 077 && mkdir "$secrets")
# Masked first: PostgreSQL logs a failed statement whole, and a failure prints the end of its log.
put() {
  echo "::add-mask::$2"
  (umask 077 && printf '%s' "$2" >"$secrets/$1")
}
# Hex, so a password needs no escaping inside a URL.
for role in postgres aios_owner aios_auth aios_app; do put "${role}_password" "$(openssl rand -hex 24)"; done
url_for() { printf 'postgres://%s:%s@postgres.aios.svc:5432/aios' "$1" "$(cat "$secrets/$1_password")"; }
put owner_database_url "$(url_for aios_owner)"
put auth_database_url "$(url_for aios_auth)"
put app_database_url "$(url_for aios_app)"
put auth_secrets "1:$(openssl rand -base64 32)"
put personal_key_pepper "$(openssl rand -base64 32)"

from_files() { for key in "$@"; do printf -- '--from-file=%s=%s\n' "$key" "$secrets/$key"; done; }
secret() { # name keys...
  local name="$1"
  shift
  mapfile -t args < <(from_files "$@")
  k -n aios create secret generic "$name" "${args[@]}"
}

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

# Task 6 splits the pepper into aios-pepper; the scratch chart still reads it from aios-app.
secret aios-app app_database_url auth_database_url auth_secrets personal_key_pepper
secret aios-pepper personal_key_pepper
secret aios-owner owner_database_url

# --- install ---
release_args=(--set image=aios:ci --set secrets.app=aios-app --set secrets.owner=aios-owner)
# Never --rollback-on-failure: a failed install stays for the workflow's failure step to print.
t0="$(date +%s)"
h -n aios install aios "$chart" "${release_args[@]}" --wait --timeout 5m
install_seconds="$(($(date +%s) - t0))"

pod_fields() { k -n aios get pods -l app=aios -o jsonpath="$1"; }

the_pod_is_ready_with_no_restart() {
  local name="the pod is Ready with no restart"
  local ready restarts
  ready="$(pod_fields '{range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}')"
  restarts="$(pod_fields '{range .items[*]}{range .status.initContainerStatuses[*]}{.restartCount}{end}{range .status.containerStatuses[*]}{.restartCount}{end}{"\n"}{end}')"
  [ "$ready" = True ] && [ "$restarts" = 00 ] || failed "$name" "Ready: $ready" "restarts: $restarts"
  ok "$name"
}
the_pod_is_ready_with_no_restart

# The spikes are answered in the research record. They run again only when the workflow is started by hand with them on.
[ "${AIOS_SPIKES:-}" = 1 ] || exit 0

# --- spikes: questions the chart's design rests on. Each prints what it saw; the research record keeps the answers. ---
# expect prints ok, or UNEXPECTED with the evidence, and goes on: a spike records, it does not stop the run.
expect() { # name evidence command...: runs the command as the test
  local name="$1" evidence="$2"
  shift 2
  if "$@"; then echo "ok: $name"; else printf 'UNEXPECTED: %s\n  %s\n' "$name" "$evidence"; fi
}
ms() { date +%s%3N; }
seconds_since() { awk -v a="$1" -v b="$(ms)" 'BEGIN { printf "%.1f", (b - a) / 1000 }'; }
app() { k -n aios exec deploy/aios -c app -- "$@"; }
sql() { k -n aios exec deploy/postgres -- psql -h 127.0.0.1 -U postgres -d aios -tAc "$1"; }
# The pod that is not being deleted.
pod_name() { pod_fields '{range .items[*]}{.metadata.name} {.metadata.deletionTimestamp}{"\n"}{end}' | awk 'NF == 1 { print $1 }' | tail -1; }
# One pod, Ready. Not rollout status, which can still report the deleted pod as available.
wait_ready() {
  for _ in $(seq 1 150); do
    [ "$(pod_fields '{range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}')" = True ] && return 0
    sleep 2
  done
  failed "a new pod becomes Ready" "$(k -n aios get pods -l app=aios)"
}

echo "--- spike 1: order and readiness"
echo "spike 1: helm install --wait took ${install_seconds}s"
created="$(pod_fields '{.items[0].metadata.creationTimestamp}')"
ready_at="$(pod_fields '{.items[0].status.conditions[?(@.type=="Ready")].lastTransitionTime}')"
init_done="$(pod_fields '{.items[0].status.initContainerStatuses[0].state.terminated.finishedAt}')"
init_exit="$(pod_fields '{.items[0].status.initContainerStatuses[0].state.terminated.exitCode}')"
app_started="$(pod_fields '{.items[0].status.containerStatuses[0].state.running.startedAt}')"
echo "spike 1: pod created $created, init finished $init_done (exit $init_exit), app started $app_started, Ready $ready_at"
# RFC 3339 times in UTC compare as strings.
init_first() { [ "$init_exit" = 0 ] && [ -n "$app_started" ] && [[ ! "$init_done" > "$app_started" ]]; }
expect "the init container exits 0 before the app container starts" \
  "init finished $init_done exit $init_exit, app started $app_started" init_first
echo "spike 1: the app container's secret files, as uid $(app id -u) gid $(app id -g) groups $(app id -G):"
app stat -L -c '  %a %u:%g %n' /run/secrets/aios/app_database_url /run/secrets/aios/personal_key_pepper

echo "--- spike 2: core dumps and signals"
cmdline="$(app cat /proc/1/cmdline | tr '\0' ' ')"
echo "spike 2: /proc/1/cmdline: $cmdline"
expect "process 1 in the app container is node" "$cmdline" test "${cmdline%% *}" = node
core="$(app cat /proc/1/limits | grep 'Max core file size')"
echo "spike 2: $core"
read -r _ _ _ _ soft hard _ <<<"$core"
expect "the core file size limit is 0, soft and hard" "$core" test "$soft:$hard" = 0:0
grace="$(k -n aios get deployment aios -o jsonpath='{.spec.template.spec.terminationGracePeriodSeconds}')"
echo "spike 2: terminationGracePeriodSeconds $grace"
pod="$(pod_name)"
t="$(ms)"
k -n aios delete pod "$pod" --timeout=120s
took="$(seconds_since "$t")"
echo "spike 2: deleting the Ready pod took ${took}s"
expect "kubectl delete pod returns in under 20 seconds" "${took}s" awk -v s="$took" 'BEGIN { exit !(s < 20) }'
wait_ready

# Held on migrate's advisory lock (LOCK_KEY in packages/core/src/db/migrate.ts), not a wrong host:
# the 5 s connect timeout in packages/core/src/config/config.ts would end the init container before the grace period.
k -n aios exec deploy/postgres -- env PGAPPNAME=aios-ci-lock psql -h 127.0.0.1 -U postgres -d aios \
  -c 'select pg_advisory_lock(7301001)' -c 'select pg_sleep(900)' >/dev/null 2>&1 &
lock=$!
for _ in $(seq 1 30); do
  [ "$(sql "select count(*) from pg_locks where locktype = 'advisory' and objid = 7301001 and granted")" = 1 ] && break
  sleep 1
done
k -n aios delete pod "$(pod_name)" --timeout=120s >/dev/null
for _ in $(seq 1 120); do
  [ "$(sql "select count(*) from pg_locks where locktype = 'advisory' and objid = 7301001 and not granted")" = 1 ] && break
  sleep 1
done
pod="$(pod_name)"
echo "spike 2: init container of $pod: $(k -n aios get pod "$pod" -o jsonpath='{.status.initContainerStatuses[0].state}'), waiting on the lock: $(sql "select count(*) from pg_locks where locktype = 'advisory' and objid = 7301001 and not granted")"
t="$(ms)"
k -n aios delete pod "$pod" --timeout=120s
took="$(seconds_since "$t")"
echo "spike 2: deleting the pod while its init container waited to migrate took ${took}s (grace period ${grace:-30}s)"
sql "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'aios-ci-lock'" >/dev/null
wait "$lock" || true
wait_ready

echo "--- spike 3: upgrade order"
old="$(pod_name)"
samples="$tmp/samples"
(while :; do
  echo "$(date +%T.%3N) $(pod_fields '{range .items[*]}{.metadata.name}[{range .status.containerStatuses[*]}{.name}={.state}{end}];{end}')"
  sleep 0.5
done) >"$samples" 2>&1 &
sampler=$!
h -n aios upgrade aios "$chart" "${release_args[@]}" --set run=3 --wait --timeout 5m >/dev/null
kill "$sampler"
echo "spike 3: $(wc -l <"$samples") samples, old pod $old; each change in what they showed:"
cut -d' ' -f2- "$samples" | sed -E 's/"startedAt":"[^"]*"//g' | uniq | sed 's/^/  /'
# A sample is bad when it lists the old pod with its app container running and any other pod beside it.
both="$(awk -v old="$old" 'index($0, old "[app={\"running\"") && gsub(/;/, ";") > 1' "$samples")"
expect "no sample shows the old pod's app container running while the new pod exists" "$both" test -z "$both"

echo "--- spike 4: what a controller sends"
h -n traefik install traefik traefik --repo https://traefik.github.io/charts --version 42.3.1 \
  --create-namespace --set service.spec.type=ClusterIP --wait --timeout 5m >/dev/null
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
      containers: [{name: whoami, image: traefik/whoami:v1.12.0, ports: [{containerPort: 80}]}]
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
k -n client run probe --image=curlimages/curl:8.23.0 --restart=Never --command -- sleep 3600
k -n client wait --for=condition=Ready pod/probe --timeout=3m >/dev/null
probe() { k -n client exec probe -- curl -sS -m 5 "$@"; }
until_200() { # curl args: retries until Traefik routes the request
  for _ in $(seq 1 30); do
    [ "$(probe -o /dev/null -w '%{http_code}' "$@" 2>/dev/null)" = 200 ] && return 0
    sleep 2
  done
  return 1
}
echo_headers() {
  probe -H 'Host: echo.example.test' -H 'X-Forwarded-For: 192.0.2.1' -H 'X-Real-IP: 192.0.2.2' \
    -H 'X-Forwarded-Proto: https' http://traefik.traefik.svc/ | grep -iE '^(x-forwarded-for|x-real-ip|x-forwarded-proto):' | tr -d '\r'
}
client_ip="$(k -n client get pod probe -o jsonpath='{.status.podIP}')"
traefik_ip="$(k -n traefik get pods -l app.kubernetes.io/name=traefik -o jsonpath='{.items[0].status.podIP}')"
echo "spike 4: the sender's pod is $client_ip, Traefik's pod is $traefik_ip"
until_200 -H 'Host: echo.example.test' http://traefik.traefik.svc/ || failed "Traefik routes to the echo server"
got="$(echo_headers)"
echo "spike 4: Traefik's default sent:"
echo "  ${got//$'\n'/$'\n'  }"
xff="$(grep -i '^x-forwarded-for:' <<<"$got" | cut -d' ' -f2-)"
proto="$(grep -i '^x-forwarded-proto:' <<<"$got" | cut -d' ' -f2-)"
expect "by default X-Forwarded-For is the sender's address alone and X-Forwarded-Proto is http" \
  "$got" test "$xff:$proto" = "$client_ip:http"
h -n traefik upgrade traefik traefik --repo https://traefik.github.io/charts --version 42.3.1 --reuse-values \
  --set "ports.web.forwardedHeaders.trustedIPs={$client_ip}" --wait --timeout 5m >/dev/null
until_200 -H 'Host: echo.example.test' http://traefik.traefik.svc/ || failed "Traefik routes to the echo server after the upgrade"
got="$(echo_headers)"
echo "spike 4: with forwardedHeaders.trustedIPs={$client_ip}, Traefik sent:"
echo "  ${got//$'\n'/$'\n'  }"

echo "--- spike 5: NetworkPolicy"
k -n aios apply -f - <<'YAML'
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: {name: aios-plain}
spec:
  ingressClassName: traefik
  rules: [{host: aios-plain.example.test, http: {paths: [{path: /, pathType: Prefix, backend: {service: {name: aios, port: {name: http}}}}]}}]
YAML
direct() { probe -o /dev/null -w '%{http_code}' http://aios.aios.svc/healthz 2>&1; }
until_200 -H 'Host: aios-plain.example.test' http://traefik.traefik.svc/healthz || failed "Traefik routes to the server"
code="$(direct)" || failed "the server answers from the client namespace before the policy" "$code"
echo "spike 5: before the policy, a direct GET /healthz from namespace client: $code"
release_args+=(--set networkPolicy=true)
# run stays 3, so the pod spec is unchanged and the pod keeps running.
h -n aios upgrade aios "$chart" "${release_args[@]}" --set run=3 --wait --timeout 5m >/dev/null
sleep 5
if code="$(direct)"; then rc=0; else rc=$?; fi
echo "spike 5: with the policy, a direct GET /healthz: curl exit $rc, $code"
expect "the policy stops a direct request from a third namespace" "curl exit $rc: $code" test "$rc" = 28
via="$(probe -o /dev/null -w '%{http_code}' -H 'Host: aios-plain.example.test' http://traefik.traefik.svc/healthz 2>&1 || true)"
echo "spike 5: with the policy, GET /healthz through Traefik: $via"
expect "a request through Traefik still answers" "$via" test "$via" = 200
sleep 20
state="$(pod_fields '{.items[0].status.conditions[?(@.type=="Ready")].status} {.items[0].status.containerStatuses[0].restartCount}')"
expect "the pod stays Ready with no restart under the policy (its probes still reach it)" "Ready, restarts: $state" test "$state" = "True 0"

echo "--- spike 6: a failed migration"
put owner_database_url "postgres://aios_owner:wrong-password@postgres.aios.svc:5432/aios"
k -n aios delete secret aios-owner >/dev/null
secret aios-owner owner_database_url
t="$(ms)"
if out="$(h -n aios upgrade aios "$chart" "${release_args[@]}" --set run=6 --wait --timeout 90s 2>&1)"; then rc=0; else rc=$?; fi
echo "spike 6: helm upgrade exited $rc after $(seconds_since "$t")s:"
printf '%s\n' "$out" | tail -5 | sed 's/^/  /'
expect "helm upgrade fails when the migration fails" "exit $rc" test "$rc" != 0
k -n aios get pods -l app=aios
pod="$(pod_name)"
echo "spike 6: init container of $pod: $(k -n aios get pod "$pod" -o jsonpath='{.status.initContainerStatuses[0].restartCount} restarts, {.status.initContainerStatuses[0].state}')"
echo "spike 6: what the init container logged (last 50 lines):"
k -n aios logs "$pod" -c migrate --tail=50 || true
