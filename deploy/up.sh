#!/usr/bin/env bash
# Starts the stack on https://localhost:8443. Makes ./secrets on the first run and never overwrites a file in it.
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v podman >/dev/null 2>&1; then
  echo "up.sh needs podman (https://podman.io). Install it, start a machine on macOS or Windows (podman machine init && podman machine start), then run this again." >&2
  exit 1
fi
export PODMAN_COMPOSE_WARNING_LOGS=false

rand_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
put() { # name value: written once, read-only for everyone (containers read them as other users)
  [ -e "secrets/$1" ] && return
  printf '%s' "$2" >"secrets/$1"
  chmod 0444 "secrets/$1"
}
url() { printf 'postgres://%s:%s@db:5432/aios' "$1" "$(cat "secrets/$1_password")"; }

umask 077
mkdir -p secrets
chmod 700 secrets
put postgres_password "$(rand_hex)"
for role in aios_owner aios_auth aios_app; do put "${role}_password" "$(rand_hex)"; done
put owner_database_url "$(url aios_owner)"
put auth_database_url "$(url aios_auth)"
put app_database_url "$(url aios_app)"
put auth_secrets "1:$(rand_hex)"
put personal_key_pepper "$(head -c 32 /dev/urandom | base64)"

since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
podman compose -f compose.yaml up -d --build

echo "Waiting for https://localhost:8443/readyz ..."
for _ in $(seq 1 90); do
  if curl -fsSk -m 5 https://localhost:8443/readyz 2>/dev/null | grep -q '"ok":true'; then
    echo "Ready at https://localhost:8443 (a self-signed certificate: your browser will ask you to accept it)."
    # Printed only by a start that has not finished setup, so a later run prints none.
    podman compose -f compose.yaml logs --no-log-prefix --since "$since" app | grep 'one-time token' || true
    exit 0
  fi
  sleep 2
done
echo "Not ready after 3 minutes. See: podman compose -f deploy/compose.yaml logs" >&2
exit 1
