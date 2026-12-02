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

# --- set-up ---
k create namespace aios
k label namespace aios pod-security.kubernetes.io/enforce=restricted

secrets="$tmp/secrets"
(umask 077 && mkdir "$secrets")
put() { (umask 077 && printf '%s' "$2" >"$secrets/$1"); }
# Hex, so a password needs no escaping inside a URL.
for role in postgres aios_owner aios_auth aios_app; do put "${role}_password" "$(openssl rand -hex 24)"; done
url_for() { printf 'postgres://%s:%s@postgres.aios.svc:5432/aios' "$1" "$(cat "$secrets/$1_password")"; }
put owner_database_url "$(url_for aios_owner)"
put auth_database_url "$(url_for aios_auth)"
put app_database_url "$(url_for aios_app | sed s/postgres.aios.svc/nowhere.aios.svc/)"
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
h -n aios install aios "$chart" "${release_args[@]}" --wait --timeout 5m

pod_fields() { k -n aios get pods -l app=aios -o jsonpath="$1"; }

the_pod_is_ready_with_no_restart() {
  local name="the pod is Ready with no restart"
  local ready restarts
  ready="$(pod_fields '{range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}')"
  restarts="$(pod_fields '{range .items[*]}{range .status.containerStatuses[*]}{.restartCount}{"\n"}{end}{end}')"
  [ "$ready" = True ] && [ "$restarts" = 0 ] || failed "$name" "Ready: $ready" "restarts: $restarts"
  ok "$name"
}
the_pod_is_ready_with_no_restart
