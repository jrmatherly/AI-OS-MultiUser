#!/usr/bin/env bash
# assistant-test.sh
# Installs OpenShell and the chart with the assistant on, on the kind cluster the kubernetes workflow makes, as an
# operator does. Then people ask questions, through a gateway restart, a schedule, a server crash and a failed start.
# The cluster holds the images aios:ci and aios-assistant:sandbox-test, and no namespace openshell.
# Run only by that workflow. Its log is public: no set -x, and no secret is ever printed.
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
  [ $# = 0 ] || printf '  %s\n' "$@" >&2
}
die() { bad "$@"; exit 1; }

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
openshell="$root/deploy/assistant/openshell"
node=aios-ci-control-plane
tmp="${RUNNER_TEMP:?run this from the kubernetes workflow}/assistant"
rm -rf "$tmp"
mkdir -p "$tmp"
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

# === Only for the test: a throwaway authority, a fake model, and a database that dies with its pod ===

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=aios-ci-ca -keyout "$s/ca.key" -out "$tmp/ca.crt" 2>/dev/null
leaf() { # name host
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$1" -keyout "$s/$1.key" -out "$tmp/$1.csr" 2>/dev/null
  openssl x509 -req -in "$tmp/$1.csr" -CA "$tmp/ca.crt" -CAkey "$s/ca.key" -CAcreateserial -days 2 -out "$tmp/$1.crt" \
    -extfile <(printf 'basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' "$2") 2>/dev/null
}
leaf meter aios.aios.svc.cluster.local
leaf model model.test.svc.cluster.local

k create namespace test
k -n test create configmap fake --from-file="$here/fake-model/ask.mjs" --from-file="$here/fake-model/front.mjs" \
  --from-file="$root/apps/server/src/testing/model.ts"
k -n test create secret tls model-tls --cert="$tmp/model.crt" --key="$s/model.key"
k -n test apply -f "$here/fake-model/model.yaml"

k create namespace aios
k label namespace aios pod-security.kubernetes.io/enforce=restricted
for role in postgres aios_owner aios_auth aios_app; do put "${role}_password" "$(openssl rand -hex 24)"; done
secret aios-db-passwords postgres_password aios_owner_password aios_auth_password aios_app_password
k -n aios create configmap aios-initdb --from-file=roles.sh="$root/deploy/initdb/roles.sh"
k -n aios apply -f "$here/postgres.yaml"

# === As an operator does it: OpenShell, in a namespace of its own ===

k create namespace openshell
k label namespace openshell pod-security.kubernetes.io/enforce=restricted
put key-encryption-key "$(openssl rand -base64 32)"
k -n openshell create secret generic openshell-kek --from-file=key-encryption-key="$s/key-encryption-key"
k -n openshell create configmap meter-ca --from-file=ca.crt="$tmp/ca.crt"
"$here/openshell.sh"

# Before the policy, so the refusals further down are the policy's: this network enforces one, and the address is right.
k -n test rollout status deployment/model --timeout=120s
connect="const s = require('node:net').connect(+process.argv[2], process.argv[1]); s.setTimeout(5000);
  s.on('connect', () => { console.log('reached'); process.exit(); });
  for (const e of ['timeout', 'error']) s.on(e, (x) => { console.log('refused', x?.code ?? e); process.exit(); });"
gateway_ip="$(k -n openshell get svc openshell -o jsonpath='{.spec.clusterIP}')"
elsewhere() { k -n test exec deploy/model -- node -e "$connect" "$1" "$2" 2>&1 || true; }
out="$(elsewhere "$gateway_ip" 8080)"
if [ "$out" = reached ]; then ok "without its policy the gateway is open to a pod elsewhere"; else bad "without its policy the gateway is open to a pod elsewhere" "$out"; fi

k apply -f "$openshell/policies.yaml"

# === As an operator does it: the Secrets and the chart ===

url_for() { printf 'postgres://%s:%s@postgres.aios.svc:5432/aios' "$1" "$(cat "$s/$1_password")"; }
put owner_database_url "$(url_for aios_owner)"
put auth_database_url "$(url_for aios_auth)"
put app_database_url "$(url_for aios_app)"
put auth_secrets "1:$(openssl rand -base64 32)"
put personal_key_pepper "$(openssl rand -base64 32)"
put bootstrap_admin_password "$(openssl rand -hex 24)"
printf 'owner@example.com' >"$s/bootstrap_admin_email"
secret aios-app app_database_url auth_database_url auth_secrets
secret aios-pepper personal_key_pepper
secret aios-owner owner_database_url
secret aios-bootstrap bootstrap_admin_email bootstrap_admin_password

put assistant_model_key "$(openssl rand -hex 24)"
put assistant_meter_key "$(openssl rand -hex 24)"
secret aios-assistant assistant_model_key assistant_meter_key
k -n aios create secret tls aios-meter-tls --cert="$tmp/meter.crt" --key="$s/meter.key"
# The gateway's own client certificate, which OpenShell's install made.
for f in ca.crt tls.crt tls.key; do
  (umask 077 && k -n openshell get secret openshell-client-tls -o "go-template={{index .data \"$f\" | base64decode}}" >"$s/$f")
done
secret aios-openshell-client ca.crt tls.crt tls.key
# Only for the test: the fake model's certificate comes from a private authority.
k -n aios create configmap model-ca --from-file=ca.crt="$tmp/ca.crt"

for try in $(seq 1 60); do
  [ "$(k -n aios exec deploy/postgres -- psql -h 127.0.0.1 -U postgres -d aios -tAc \
    "select 1 from pg_roles, pg_namespace where rolname = 'aios_app' and nspname = 'auth'" 2>/dev/null)" = 1 ] && break
  [ "$try" = 60 ] && die "the database roles exist"
  sleep 2
done

chart() { # install or upgrade, then more arguments
  h -n aios "$1" aios "$root/deploy/chart" -f "$here/values.yaml" -f "$here/assistant-values.yaml" "${@:2}" --wait --timeout 5m >/dev/null
}
restart_gateway() {
  k -n openshell rollout restart statefulset/openshell >/dev/null
  k -n openshell rollout status statefulset/openshell --timeout=180s >/dev/null
}

# --- the gateway is away when the server starts ---
k -n openshell scale statefulset/openshell --replicas=0
k -n openshell wait --for=delete pod/openshell-0 --timeout=120s
chart install || die "the server starts with the gateway away" "helm install exited non-zero"

# === The people, and what they are told ===

person() { k -n test exec -i deploy/model -- node /fake/ask.mjs "$@" </dev/null; }
k -n test exec -i deploy/model -- node /fake/ask.mjs setup <"$s/bootstrap_admin_password" || die "the administrator signs in and three members join"
person note owner || die "a note is written and read with the gateway away"
ok "the server starts with the gateway away, and serves notes"

# A question that could not even be asked is an answer too, so the checks after it still run.
ask() { person ask "$@" || echo '{"ending":"NOT ASKED","texts":[]}'; }
expect() { # name answer text
  if jq -e --arg t "$3" '.ending == "done" and .texts == [$t]' <<<"$2" >/dev/null; then ok "$1"; else bad "$1" "$2"; return 1; fi
}
chat_of() { jq -r '.chat // ""' <<<"$1"; }
# What it says of the assistant, of schedules and of its own errors, which name no value, and each request that ended in
# 500 with its time. Better Auth's own words are cut out.
server_log() { # since
  echo "the server's log since $1:"
  k -n aios logs deployment/aios -c app | grep -E '^(assistant|schedules|error|database|better-auth error)| 500 [0-9]+ms$' | sed -E 's/^(better-auth error: )".*"/\1.../; s/^/  /' || true
}
sandboxes() { # how many, or "unknown": a failed count is not none
  local names
  if names="$(k -n openshell get sandboxes.agents.x-k8s.io -o name)"; then grep -c . <<<"$names" || true; else echo unknown; fi
}
wait_for_sandboxes() { # how many: leaves the last count in `left`
  for _ in $(seq 1 30); do
    left="$(sandboxes)"
    [ "$left" = "$1" ] && return
    sleep 1
  done
}

# --- the first questions ---
k -n openshell scale statefulset/openshell --replicas=1
k -n openshell rollout status statefulset/openshell --timeout=180s
SKILL='{"tool":"Skill","input":{"skill":"aios:onboard-organization"}}'
cold="$(ask owner "{\"turns\":[$SKILL,{\"text\":\"cold\"}]}")"
expect "once the gateway is back a question is answered" "$cold" cold || die "nothing after this can pass"
if jq -e '.skills == ["onboard-organization"]' <<<"$cold" >/dev/null; then ok "the organization's skill is used"; else bad "the organization's skill is used" "$cold"; fi
chat="$(chat_of "$cold")"
warm="$(ask owner '{"turns":[{"text":"warm"}]}' "$chat")"
expect "a second question in the same conversation is answered" "$warm" warm || true
note "a question: first text after $(jq .firstText <<<"$cold") s in a new sandbox, $(jq .firstText <<<"$warm") s in a running one (the fake model answers at once, the images are on the node)"

# --- who reaches the meter and the gateway ---
boundary=(-n openshell -l openshell.ai/boundary-role)
workload="$(k -n openshell get pods -l openshell.ai/boundary-role=workload -o jsonpath='{.items[0].metadata.name}')"
[ -n "$workload" ] || bad "there is a workload pod"
k -n openshell apply -f - >/dev/null <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: control
  labels: { openshell.ai/boundary-role: supervisor }
spec:
  automountServiceAccountToken: false
  securityContext: { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: RuntimeDefault } }
  containers:
    - name: control
      image: aios:ci
      command: [sleep, "3600"]
      securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: [ALL] } }
YAML
k -n openshell wait --for=condition=Ready pod/control --timeout=60s >/dev/null
meter_ip="$(k -n aios get svc aios -o jsonpath='{.spec.clusterIP}')"
reach() { # name ip port
  local out
  # The one label the policy admits goes first, so a wrong address or port cannot pass for a refusal.
  out="$(k -n openshell exec control -- node -e "$connect" "$2" "$3" 2>&1)" || true
  if [ "$out" = reached ]; then ok "a pod labelled as a supervisor reaches $1"; else bad "a pod labelled as a supervisor reaches $1" "$out"; fi
  # This one may be refused by OpenShell's own policy, so only the pod elsewhere tests ours.
  out="$(k -n openshell exec "$workload" -c agent -- node -e "$connect" "$2" "$3" 2>&1)" || true
  if [[ "$out" == refused* ]]; then ok "the workload pod does not reach $1 by itself"; else bad "the workload pod does not reach $1 by itself" "$out"; fi
  out="$(elsewhere "$2" "$3")"
  if [[ "$out" == refused* ]]; then ok "a pod elsewhere does not reach $1"; else bad "a pod elsewhere does not reach $1" "$out"; fi
}
reach "the meter" "$meter_ip" 8788
reach "the gateway" "$gateway_ip" 8080

# --- the pods in OpenShell's namespace ---
k -n openshell get pods -o json | jq -c '.items[] | {pod: .metadata.name, qos: .status.qosClass, requests: [.spec.containers[].resources.requests]}'
others="$(k -n openshell get pods -o json | jq -r '.items[] | select(.status.qosClass != "Burstable") | .metadata.name')"
if [ -z "$others" ]; then ok "every pod in openshell is Burstable"; else bad "every pod in openshell is Burstable" "$others"; fi
if out="$(k -n openshell run refused --image=aios:ci --dry-run=server 2>&1)"; then bad "openshell enforces the restricted standard" "$out"
elif grep -q 'violates PodSecurity "restricted' <<<"$out"; then ok "openshell enforces the restricted standard"
else bad "openshell enforces the restricted standard" "$out"; fi
k -n openshell delete pod control --grace-period=0 --force >/dev/null 2>&1

# --- the gateway restarts, and people ask at once ---
# A turn's row is written as it ends, and its last lines arrive about four seconds later: the next turn's row has them.
rows() { # the owner's
  sql "select data from app.audit_log where type = 'assistant.network'
    and actor_id = (select id from auth.\"user\" where email = 'owner@example.com') order by seq"
}
sleep 6
ask owner '{"turns":[{"text":"settled"}]}' "$chat" >/dev/null
rows="$(rows)"
echo "$rows"
if jq -se 'all(.unparsed == 0 and .lost == false) and any(.[].requests[]; .host == "aios.aios.svc.cluster.local" and .allowed > 0)' <<<"$rows" >/dev/null; then
  ok "the network record names the meter, and every line was read"
else bad "the network record names the meter, and every line was read" "$rows"; fi
member="$(ask m1 '{"turns":[{"text":"member"}]}')"
expect "a member with no skill is answered" "$member" member || true
# So the server has read every line of the questions so far when the gateway goes.
sleep 6
restart_gateway
person script '[{"text":"after"},{"text":"after"}]'
ask owner '{}' "$chat" >"$tmp/owner.json" &
asked=$!
ask m1 '{}' "$(chat_of "$member")" >"$tmp/m1.json"
wait "$asked"
expect "asked just after a gateway restart, the same conversation goes on, with a skill" "$(cat "$tmp/owner.json")" after || true
expect "asked just after a gateway restart, the same conversation goes on, with no skill" "$(cat "$tmp/m1.json")" after || true
note "a question asked as the gateway's restart finished: first text after $(jq '.firstText // "no"' "$tmp/owner.json") s and $(jq '.firstText // "no"' "$tmp/m1.json") s"
# The owner made four requests before the restart, all read by then, so the rows up to the one that says `lost` hold them
# and a request in a later row was made after it. No more than were made in all, or one was counted twice.
made=5 recorded=no
while [ "$made" -lt 11 ] && [ "$recorded" = no ]; do
  sleep 5
  ask owner '{"turns":[{"text":"recorded"}]}' "$chat" >/dev/null
  made=$((made + 1))
  rows="$(rows)"
  if jq -se --argjson made "$made" '
    def asked: [.[].requests[] | select(.host == "aios.aios.svc.cluster.local" and .path == "/v1/messages").allowed] | add // 0;
    (map(.lost) | index(true)) as $cut
    | $cut != null and (.[:$cut + 1] | asked) >= 4 and (.[$cut + 1:] | asked) > 0 and asked <= $made' <<<"$rows" >/dev/null; then recorded=yes; fi
done
echo "$rows"
if [ "$recorded" = yes ]; then ok "the network record goes on after a gateway restart, and keeps what it had"
else bad "the network record goes on after a gateway restart, and keeps what it had" "after $made requests"; fi

# --- the gateway restarts under a question ---
person script '[{"hang":true}]'
ask owner '{}' "$chat" >"$tmp/hung.json" &
asked=$!
person begun || bad "the question is under way when the gateway restarts"
restart_gateway
wait "$asked"
cut="$(cat "$tmp/hung.json")"
if jq -e '.ending == "MODEL"' <<<"$cut" >/dev/null; then ok "a question under way when the gateway restarts ends with its error"; else bad "a question under way when the gateway restarts ends with its error" "$cut"; fi
expect "the next question in that conversation is answered" "$(ask owner '{"turns":[{"text":"next"}]}' "$chat")" next || true

# --- a scheduled run beside an open chat ---
# After the checks of the network record, because a run adds rows of the same person. The fake model gives its turns to
# whoever asks next, so nobody asks until the run has ended.
before="$(sandboxes)"
[[ "$before" =~ ^[1-9] ]] || bad "the chat's sandbox runs before a schedule does" "$before"
ran="$(person schedule owner scheduled)" || ran='{"outcome":"NOT RUN"}'
# A run ends a little before its sandbox is gone, and later checks count sandboxes.
wait_for_sandboxes "$before"
open="$(ask owner '{"turns":[{"text":"still open"}]}' "$chat")"
if jq -e '.outcome == "done" and .same' <<<"$ran" >/dev/null && [ "$left" = "$before" ]; then
  expect "a schedule runs while its owner has a chat open, and the chat goes on" "$open" "still open" || true
else bad "a schedule runs while its owner has a chat open, and the chat goes on" "$ran" "$before sandboxes before, $left after"; fi

# --- a second start of the server, with nothing changed ---
server_log "its first start"
k -n aios rollout restart deployment/aios >/dev/null
k -n aios rollout status deployment/aios --timeout=180s >/dev/null
first="$(ask owner '{"turns":[{"text":"again"}]}')"
expect "a second start of the server, with nothing changed, answers" "$first" again || true

# --- memory ---
# Reads the sandbox pods' cgroups on the node 20 times a second until `measured`. The working set is what the kubelet
# evicts by: everything the pod holds but file pages the kernel can drop.
measure() {
  local pod uid dir
  dirs="" names=()
  while read -r pod uid; do
    dir="$(docker exec "$node" find /sys/fs/cgroup -type d -name "*pod${uid//-/_}*" </dev/null | head -1)"
    [ -n "$dir" ] || { bad "the memory of $pod can be read"; continue; }
    dirs+="$dir "
    names+=("$pod")
  done < <(k "${boundary[@]}" get pods -o json | jq -r '.items[] | "\(.metadata.labels["openshell.ai/boundary-role"]):\(.metadata.name) \(.metadata.uid)"')
  # A failed kubectl up there is not seen by set -e, and no pod at all would be measured as 0 MiB.
  [ "${#names[@]}" -gt 0 ] || die "the memory of the sandboxes' pods can be read"
  docker exec "$node" touch /tmp/measuring
  # shellcheck disable=SC2016 # awk's own fields
  docker exec "$node" awk -v dirs="$dirs" 'BEGIN {
    n = split(dirs, d, " ")
    while ((getline line < "/tmp/measuring") >= 0) {
      close("/tmp/measuring"); all = 0
      for (i = 1; i <= n; i++) {
        anon = file = now = 0
        f = d[i] "/memory.stat"
        while ((getline line < f) > 0) { split(line, p, " "); if (p[1] == "anon") anon = p[2]; if (p[1] == "inactive_file") file = p[2] }
        close(f)
        f = d[i] "/memory.current"; getline now < f; close(f)
        set = now - file; all += set
        if (set > sets[i]) sets[i] = set
        if (anon > anons[i]) anons[i] = anon
      }
      if (all > most) most = all
      samples++
      system("sleep 0.05")
    }
    for (i = 1; i <= n; i++) {
      f = d[i] "/memory.peak"; getline peak < f
      printf "working set %.0f MiB, anonymous %.0f MiB, with every file page since it started %.0f MiB\n", sets[i] / 1048576, anons[i] / 1048576, peak / 1048576
    }
    printf "all pods at one moment %.0f MiB, in %d samples\n", most / 1048576, samples
  }' >"$tmp/memory" &
  sampler=$!
}
measured() { # what
  local i=0 line
  docker exec "$node" rm -f /tmp/measuring
  wait "$sampler" || bad "memory is read"
  while read -r line; do
    note "$1, ${names[$i]:-together}: at most $line"
    i=$((i + 1))
  done <"$tmp/memory"
}
long="$(printf 'word %.0s' $(seq 1 2048))"
measure
chat="$(chat_of "$first")"
for turn in $(seq 1 30); do
  last="$(ask owner "{\"turns\":[{\"text\":\"$long\"}],\"pad\":10240}" "$chat")"
  jq -e '.ending == "done"' <<<"$last" >/dev/null || { bad "a conversation of 30 turns of 20 KB is answered" "turn $turn" "$last"; break; }
done
measured "30 turns of 20 KB, 10 of question and 10 of answer"
note "the last of the 30 turns: first text after $(jq .firstText <<<"$last") s"
jq -e '.ending == "done"' <<<"$last" >/dev/null && ok "a conversation of 30 turns of 20 KB is answered"

# --- four people at once ---
four() { # text
  local who turns="" pids=()
  for who in owner m1 m2 m3; do turns+="{\"text\":\"$1 $who\",\"gapMs\":5000},"; done
  person script "[${turns%,}]"
  for who in owner m1 m2 m3; do ask "$who" '{}' >"$tmp/four.$who.json" & pids+=($!); done
  wait "${pids[@]}"
  # Each of the four texts is given once, so four different ones are four people's own.
  jq -se 'all(.ending == "done") and (map(.texts[]) | length == 4 and (unique | length == 4))' "$tmp"/four.*.json >/dev/null
}
if four "one of four"; then ok "four people who ask at once get four answers"; else bad "four people who ask at once get four answers" "$(cat "$tmp"/four.*.json)"; fi
measure
four "again" || bad "four people ask at once again" "$(cat "$tmp"/four.*.json)"
measured "four people's turns at once"

# --- the server is killed ---
before="$(sandboxes)"
[ "$before" = 4 ] || bad "four sandboxes run before the server is killed" "$before"
# From the node: a pod's own signals would let the server stop its sandboxes first.
docker exec "$node" sh -c 'kill -9 "$(crictl inspect -o go-template --template "{{.info.pid}}" \
  "$(crictl ps -q --name "^app$" --label io.kubernetes.pod.namespace=aios)")"'
left="$(sandboxes)"
[ "$left" = 4 ] || bad "a killed server stops no sandbox, so there is something to clean up" "$left are left"
# Asked, not read from the pod's status, which is Ready for a moment after the process has gone.
for _ in $(seq 1 60); do
  [ "$(person get owner /api/assistant 2>/dev/null)" = 200 ] && break
  sleep 1
done
expect "after a crash the server answers" "$(ask owner '{"turns":[{"text":"after the crash"}]}')" "after the crash" || true
wait_for_sandboxes 1
if [ "$left" = 1 ]; then ok "a crash leaves no sandbox behind"; else bad "a crash leaves no sandbox behind" "$left sandboxes, and one person asked"; fi

# --- one person's start fails under another's turn ---
k -n openshell create quota one-sandbox --hard=count/sandboxes.agents.x-k8s.io=1
for _ in $(seq 1 30); do
  [ "$(k -n openshell get quota one-sandbox -o json | jq -r '.status.used["count/sandboxes.agents.x-k8s.io"]')" = 1 ] && break
  sleep 1
done
person script '[{"text":"undisturbed","gapMs":20000}]'
ask owner '{}' >"$tmp/running.json" &
asked=$!
person begun || bad "a turn runs while another person's start fails"
failed="$(ask m1 '{}')"
running=yes
kill -0 "$asked" 2>/dev/null || running=no
wait "$asked"
if jq -e '.ending == "SANDBOX"' <<<"$failed" >/dev/null && [ "$running" = yes ]; then
  expect "one person's failed start leaves another's turn alone" "$(cat "$tmp/running.json")" undisturbed || true
else bad "one person's failed start leaves another's turn alone" "the start that should fail: $failed" "the other turn still ran: $running"; fi
k -n openshell delete quota one-sandbox
expect "the person whose start failed is answered next time" "$(ask m1 '{"turns":[{"text":"recovered"}]}')" recovered || true

server_log "the crash"

# --- the switch ---
before="$(sandboxes)"
[[ "$before" =~ ^[1-9] ]] || bad "a sandbox runs before the assistant is turned off" "$before"
chart upgrade --set assistant.enabled=false
wait_for_sandboxes 0
off="$(person get owner /api/assistant)"
person note owner || bad "notes are served with the assistant off"
if [ "$left" = 0 ] && [ "$off" = 404 ]; then ok "the switch alone turns the assistant off, and no sandbox is left"
else bad "the switch alone turns the assistant off, and no sandbox is left" "$left sandboxes" "GET /api/assistant: $off"; fi
chart upgrade
expect "the switch turns it on again" "$(ask owner '{"turns":[{"text":"on again"}]}')" "on again" || true

if [ "${#failures[@]}" -gt 0 ]; then
  printf 'FAILED checks:\n' >&2
  printf '  %s\n' "${failures[@]}" >&2
  exit 1
fi
echo "every check passed"
