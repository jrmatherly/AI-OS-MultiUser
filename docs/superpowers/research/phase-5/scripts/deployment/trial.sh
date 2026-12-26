#!/usr/bin/env bash
# trial.sh: run A of ../../deployment.md. Installs OpenShell 0.1.14 and our chart on the kind cluster that
# .github/workflows/openshell-trial.yml makes, asks questions through our meter, and prints what it measured.
# Run only by that workflow. Its log is public: no set -x, and no secret is ever printed.
# Kept as it ran, and it no longer runs: the workflow is gone, and ask.mjs, front.mjs and model.yaml moved to
# deploy/chart/ci/fake-model/, where deploy/chart/ci/assistant-test.sh uses them, changed. `git show 9dfcaef:<path>` has them as they ran.
if [ "$(kubectl config current-context 2>/dev/null)" != kind-aios-ci ]; then
  echo "refusing: the context is not kind-aios-ci" >&2
  exit 1
fi
set -euo pipefail

k() { kubectl --context kind-aios-ci "$@"; }
h() { helm --kube-context kind-aios-ci "$@"; }
ok() { echo "ok: $1"; }
note() { echo "MEASURED: $1"; }
failures=()
bad() { # name evidence...
  echo "FAILED: $1" >&2
  failures+=("$1")
  shift
  printf '  %s\n' "$@" >&2
}
die() { bad "$@"; exit 1; }

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../../../.." && pwd)"
ci="$root/deploy/chart/ci"
tmp="${RUNNER_TEMP:?run this from the workflow}/trial"
rm -rf "$tmp"
mkdir -p "$tmp/logs"
s="$tmp/secrets"
(umask 077 && mkdir "$s")
put() { echo "::add-mask::$2"; (umask 077 && printf '%s' "$2" >"$s/$1"); }
secret() { # name keys...
  local name="$1" args=() key
  shift
  for key in "$@"; do args+=("--from-file=$key=$s/$key"); done
  k -n aios create secret generic "$name" "${args[@]}"
}
sql() { k -n aios exec deploy/postgres -- psql -U postgres -d aios -tAc "$1"; }

SERVER=aios.aios.svc.cluster.local
MODEL=model.model.svc.cluster.local

# --- certificates: one private authority for the meter and the fake model ---
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=aios-trial-ca -keyout "$s/ca.key" -out "$tmp/ca.crt" 2>/dev/null
grep -q 'CA:TRUE' <<<"$(openssl x509 -in "$tmp/ca.crt" -noout -text)" || die "the trial's authority is an authority"
leaf() { # name host
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$1" -keyout "$s/$1.key" -out "$tmp/$1.csr" 2>/dev/null
  openssl x509 -req -in "$tmp/$1.csr" -CA "$tmp/ca.crt" -CAkey "$s/ca.key" -CAcreateserial -days 2 -out "$tmp/$1.crt" \
    -extfile <(printf 'basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' "$2") 2>/dev/null
}
leaf meter "$SERVER"
leaf model "$MODEL"

# --- Agent Sandbox and OpenShell ---
curl -fsSL --retry 3 -o "$tmp/sandbox.yaml" https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml
echo "725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96  $tmp/sandbox.yaml" | sha256sum -c -
k apply --server-side -f "$tmp/sandbox.yaml"
k -n agent-sandbox-system rollout status deployment/agent-sandbox-controller --timeout=180s
k wait --for=condition=Established crd/sandboxes.agents.x-k8s.io --timeout=60s

k create namespace openshell
k -n openshell create configmap meter-ca --from-file=ca.crt="$tmp/ca.crt"
# TLS, client certificates and no unauthenticated users are the chart's defaults, and stay.
h -n openshell install openshell \
  oci://quay.io/ai-openshell/charts/openshell:0.1.14@sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a \
  -f "$here/openshell-values.yaml" --wait --timeout 5m
ok "OpenShell's chart installs on kind"

# --- the fake model ---
k create namespace model
k -n model create configmap fake --from-file="$here/front.mjs" --from-file="$root/apps/server/src/testing/model.ts"
k -n model create secret tls model-tls --cert="$tmp/model.crt" --key="$s/model.key"
k -n model apply -f "$here/model.yaml"
k -n model rollout status deployment/model --timeout=120s

# --- the server, from the product's chart, with the fixture database of install-test.sh ---
k create namespace aios
k label namespace aios pod-security.kubernetes.io/enforce=restricted
for role in postgres aios_owner aios_auth aios_app; do put "${role}_password" "$(openssl rand -hex 24)"; done
url_for() { printf 'postgres://%s:%s@postgres.aios.svc:5432/aios' "$1" "$(cat "$s/$1_password")"; }
put owner_database_url "$(url_for aios_owner)"
put auth_database_url "$(url_for aios_auth)"
put app_database_url "$(url_for aios_app)"
put auth_secrets "1:$(openssl rand -base64 32)"
put personal_key_pepper "$(openssl rand -base64 32)"
put bootstrap_admin_password "$(openssl rand -hex 24)"
printf 'owner@example.com' >"$s/bootstrap_admin_email"
put assistant_model_key "$(openssl rand -hex 24)"
put assistant_meter_key "$(openssl rand -hex 24)"
secret aios-db-passwords postgres_password aios_owner_password aios_auth_password aios_app_password
secret aios-app app_database_url auth_database_url auth_secrets
secret aios-pepper personal_key_pepper
secret aios-owner owner_database_url
secret aios-bootstrap bootstrap_admin_email bootstrap_admin_password
secret aios-assistant assistant_model_key assistant_meter_key
k -n aios create secret tls meter-tls --cert="$tmp/meter.crt" --key="$s/meter.key"
k -n aios create configmap model-ca --from-file=ca.crt="$tmp/ca.crt"
# The gateway's own client certificate, copied as an operator would copy it.
k -n openshell get secret openshell-client-tls -o json |
  jq '{apiVersion, kind, type, data, metadata: {name: .metadata.name}}' | k -n aios apply -f - >/dev/null
k -n aios create configmap aios-initdb --from-file=roles.sh="$root/deploy/initdb/roles.sh"
k -n aios apply -f "$ci/postgres.yaml"
k -n aios rollout status deployment/postgres --timeout=180s
for try in $(seq 1 60); do
  [ "$(k -n aios exec deploy/postgres -- psql -h 127.0.0.1 -U postgres -d aios -tAc \
    "select 1 from pg_roles, pg_namespace where rolname = 'aios_app' and nspname = 'auth'" 2>/dev/null)" = 1 ] && break
  [ "$try" = 60 ] && die "the database roles exist"
  sleep 2
done
h -n aios install aios "$root/deploy/chart" -f "$ci/values.yaml" -f "$here/aios-values.yaml"
# What the chart cannot do yet: the gateway's client certificate, and an authority for the model's address.
k -n aios patch deployment aios --patch-file "$here/aios-patch.yaml"
k -n aios rollout status deployment/aios --timeout=180s
ok "the server starts with the assistant on"

app() { k -n aios exec -i deploy/aios -c app -- "$@"; }
app node --input-type=module - <"$here/provider.mjs" || die "the server's certificate makes the profile and the provider"
ok "the server's certificate makes the profile and the provider"

# --- what the sandbox pods log, kept because a failed start deletes them ---
boundary=(-n openshell -l openshell.ai/boundary-role)
(
  while sleep 3; do
    k "${boundary[@]}" get pods -o wide >>"$tmp/logs/pods.txt" 2>/dev/null || true
    for pod in $(k "${boundary[@]}" get pods -o name 2>/dev/null); do
      k -n openshell logs "$pod" --all-containers --tail=200 >"$tmp/logs/${pod#pod/}.log" 2>/dev/null || true
    done
  done
) &
watcher=$!
trap 'kill "$watcher" 2>/dev/null || true' EXIT

# A question that could not even be asked is an answer too, so the checks after it still run.
ask() { app node --input-type=module - "$@" <"$here/ask.mjs" || echo '{"ending":"NOT ASKED","texts":[]}'; }
answered() { jq -e --arg t "$2" '.ending == "done" and (.texts | index($t) != null)' <<<"$1" >/dev/null; }

# --- one question, cold, then one warm ---
# Every image is on the node first, so the cold time is a start and not a download.
for image in sandbox supervisor; do docker exec aios-ci-control-plane crictl pull "quay.io/ai-openshell/$image:0.1.14" >/dev/null; done
cold="$(ask '[{"text":"cold answer"}]')"
echo "$cold"
answered "$cold" "cold answer" || die "the first question is answered through the meter over TLS" "$cold"
ok "the first question is answered through the meter over TLS"
note "cold question: first text $(jq .firstText <<<"$cold") s, whole turn $(jq .total <<<"$cold") s (every image already on the node)"
chat="$(jq -r .chat <<<"$cold")"
warm="$(ask '[{"text":"warm answer"}]' "$chat")"
echo "$warm"
if answered "$warm" "warm answer"; then
  ok "a second question in the same conversation is answered"
  note "warm question: first text $(jq .firstText <<<"$warm") s, whole turn $(jq .total <<<"$warm") s"
else bad "a second question in the same conversation is answered" "$warm"; fi

# --- the pods ---
k "${boundary[@]}" get pods --show-labels
k "${boundary[@]}" get pods -o json | jq -c '.items[] | {pod: .metadata.name, role: .metadata.labels["openshell.ai/boundary-role"],
  qos: .status.qosClass, uid: [.spec.securityContext.runAsUser, .spec.containers[].securityContext.runAsUser],
  resources: [.spec.containers[].resources], volumes: [.spec.volumes[]? | keys - ["name"] | .[]]}'
workload="$(k "${boundary[@]}" get pods -o json | jq -r '.items[] | select(.metadata.labels["openshell.ai/boundary-role"] != "supervisor") | .metadata.name' | head -1)"
[ -n "$workload" ] || bad "there is a workload pod"
memory() { # when
  local pod uid pods
  pods="$(k "${boundary[@]}" get pods -o json | jq -r '.items[] | .metadata.name + " " + .metadata.uid')"
  [ -n "$pods" ] || { echo "no sandbox pods"; return 1; }
  while read -r pod uid; do
    docker exec aios-ci-control-plane sh -c '
      d="$(find /sys/fs/cgroup -type d -name "*pod$1*" | head -1)"
      [ -n "$d" ] || { echo "no cgroup"; exit 1; }
      mib() { echo "$(($1 / 1048576)) MiB"; }
      echo "now $(mib "$(cat "$d/memory.current")"), anonymous $(mib "$(awk "/^anon /{print \$2}" "$d/memory.stat")"), peak $(mib "$(cat "$d/memory.peak")")"
    ' _ "${uid//-/_}" </dev/null | sed "s/^/MEASURED: memory $1, $pod: /" || return 1
  done <<<"$pods"
}
memory "idle after two answers" || bad "memory is read"

# --- who reaches the meter ---
meter_ip="$(k -n aios get svc aios -o jsonpath='{.spec.clusterIP}')"
connect="const s = require('node:net').connect(8788, '$meter_ip'); s.setTimeout(5000);
  s.on('connect', () => { console.log('reached'); process.exit(); });
  for (const e of ['timeout', 'error']) s.on(e, (x) => { console.log('refused', x?.code ?? e); process.exit(); });"
# First from a pod with the one label the policy admits, so a wrong address or port cannot pass for a refusal.
k -n openshell run control --image=aios:ci --restart=Never --labels=openshell.ai/boundary-role=supervisor --command -- sleep 3600
k -n openshell wait --for=condition=Ready pod/control --timeout=60s
out="$(k -n openshell exec control -- node -e "$connect" 2>&1)" || true
if [ "$out" = reached ]; then ok "a pod labelled as a supervisor reaches the meter"; else bad "a pod labelled as a supervisor reaches the meter" "$out"; fi
k -n openshell delete pod control --grace-period=0 --force 2>/dev/null
if out="$(k -n openshell exec "$workload" -c agent -- node -e "$connect" 2>&1)" && [[ "$out" == refused* ]]; then
  ok "the workload pod does not reach the meter by itself ($out)"
else bad "the workload pod does not reach the meter by itself" "$out"; fi
k create namespace client
k -n client run probe --image=aios:ci --restart=Never --command -- sleep 3600
k -n client wait --for=condition=Ready pod/probe --timeout=60s
if out="$(k -n client exec probe -- node -e "$connect" 2>&1)" && [[ "$out" == refused* ]]; then
  ok "another pod does not reach the meter ($out)"
else bad "another pod does not reach the meter" "$out"; fi

# --- the network record ---
rows="$(sql "select data from app.audit_log where type = 'assistant.network' order by seq")"
echo "$rows"
if [ -n "$rows" ] && jq -se --arg host "$SERVER" 'all(.unparsed == 0 and .lost == false) and any(.[].requests[]; .host == $host and .allowed > 0)' <<<"$rows" >/dev/null; then
  ok "the network record names the meter, and every line was read"
else bad "the network record names the meter, and every line was read" "$rows"; fi

# --- would the sandbox pods pass the restricted standard? The server answers with the pods that would not. ---
pss="$(k label --dry-run=server --overwrite namespace openshell pod-security.kubernetes.io/enforce=restricted 2>&1)"
if grep -qi 'warning' <<<"$pss"; then bad "every pod in openshell meets the restricted standard" "$pss"; else ok "every pod in openshell meets the restricted standard"; fi

# --- a gateway restart, idle and then in the middle of a turn ---
restart_gateway() {
  k -n openshell rollout restart statefulset/openshell >/dev/null
  k -n openshell rollout status statefulset/openshell --timeout=180s
}
restart_gateway
# The gateway refuses the sandbox until its supervisor has a session again, and says so only through the pod's readiness.
t0="$(date +%s%3N)"
if [ -n "$(k -n openshell get pods -l openshell.ai/boundary-role=supervisor -o name)" ] &&
  k -n openshell wait --for=condition=Ready pod -l openshell.ai/boundary-role=supervisor --timeout=180s >/dev/null; then
  note "the supervisor was Ready $((($(date +%s%3N) - t0) / 1000)) s after the gateway's restart finished"
else bad "the supervisor is Ready again within 180 s of a gateway restart"; fi
after="$(ask '[{"text":"after idle restart"}]' "$chat")"
echo "$after"
if answered "$after" "after idle restart"; then ok "the same conversation goes on after a gateway restart, once the supervisor is Ready"; else bad "the same conversation goes on after a gateway restart, once the supervisor is Ready" "$after"; fi

ask '[{"hang":true}]' >"$tmp/hung.json" &
hung=$!
sleep 15
workload="$(k -n openshell get pods -l openshell.ai/boundary-role=workload -o jsonpath='{.items[0].metadata.name}')"
if k -n openshell exec "$workload" -c agent -- pgrep -f claude >/dev/null; then memory "during a turn" || bad "memory is read during a turn"
else bad "claude runs while memory is read"; fi
restart_gateway
wait "$hung" || true
echo "OBSERVED: a turn cut by a gateway restart: $(cat "$tmp/hung.json")"
# At once, not after a wait: what a person who asks just after a restart gets.
for try in 1 2 3; do
  after="$(ask '[{"text":"after busy restart"}]')"
  echo "attempt $try: $after"
  answered "$after" "after busy restart" && break
  sleep 10
done
if answered "$after" "after busy restart"; then ok "a new question is answered after that, on attempt $try"; else bad "a new question is answered after that" "$after"; fi

# --- a crashed server's sandboxes ---
echo "the server's log, before its pod goes:"
k -n aios logs deployment/aios -c app | grep -E '^assistant:|assistant/turns' | sed 's/^/  /' || true
k -n aios delete pod -l app.kubernetes.io/instance=aios --grace-period=0 --force 2>/dev/null
k -n aios rollout status deployment/aios --timeout=180s
sleep 30
echo "OBSERVED: sandbox pods 30 s after the server was killed and came back: $(k "${boundary[@]}" get pods -o name | wc -l)"

if [ "${#failures[@]}" -gt 0 ]; then
  printf 'FAILED checks:\n' >&2
  printf '  %s\n' "${failures[@]}" >&2
  exit 1
fi
echo "every check passed"
