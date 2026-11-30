#!/usr/bin/env bash
# Starts the stack at PUBLIC_URL from ./.env, which the first run writes as https://localhost:8443.
# Makes ./secrets on the first run and never overwrites a file in it.
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v podman >/dev/null 2>&1; then
  echo "up.sh needs podman (https://podman.io). Install it, start a machine on macOS or Windows (podman machine init && podman machine start), then run this again." >&2
  exit 1
fi
export PODMAN_COMPOSE_WARNING_LOGS=false
compose() { podman compose -f compose.yaml "$@"; }

[ -e .env ] || printf 'PUBLIC_URL=https://localhost:8443\n' >.env
url="$(sed -n 's/^PUBLIC_URL=//p' .env)"
# Lower case only, so no other spelling of a loopback name slips past the case below.
if ! [[ "$url" =~ ^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$ ]] || [[ "$url" =~ ^https://[0-9.]+(:|$) ]]; then
  echo "Set PUBLIC_URL in deploy/.env to https://<host> or https://<host>:<port>: a lower-case host name, not an IP address, with no trailing dot and no path." >&2
  exit 1
fi
# A PUBLIC_URL already in the shell would win over .env inside compose.
export PUBLIC_URL="$url"

# Addresses or CIDR ranges of proxies in front of this one, separated by spaces. Empty trusts none.
TRUSTED_PROXIES="$(sed -n 's/^TRUSTED_PROXIES=//p' .env)"
# Only the first line would be checked below, and Caddy would read them all.
if [[ "$TRUSTED_PROXIES" == *$'\n'* ]]; then
  echo "deploy/.env has more than one TRUSTED_PROXIES line. Keep one." >&2
  exit 1
fi
export TRUSTED_PROXIES
read -ra proxies <<<"$TRUSTED_PROXIES"
# The odd expansion keeps bash 3.2 (macOS) from calling an empty array unbound.
for p in ${proxies[@]+"${proxies[@]}"}; do
  ok=
  # No leading zeros: Caddy refuses them.
  if [[ "$p" =~ ^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})(/(0|[1-9][0-9]?))?$ ]]; then
    ok=1
    for i in 1 2 3 4; do ((BASH_REMATCH[i] <= 255)) || ok=; done
    [ -z "${BASH_REMATCH[6]}" ] || ((BASH_REMATCH[6] <= 32)) || ok=
  elif [[ "$p" =~ ^[0-9A-Fa-f]*:[0-9A-Fa-f:]*:[0-9A-Fa-f]*(/(0|[1-9][0-9]{0,2}))?$ ]]; then
    ok=1
    [ -z "${BASH_REMATCH[2]}" ] || ((BASH_REMATCH[2] <= 128)) || ok=
    # At most one "::" and eight groups.
    rest="${p%/*}"
    [[ "$rest" != *:::* && "${rest#*::}" != *::* ]] || ok=
    colons="${rest//[^:]/}"
    ((${#colons} <= 7)) || ok=
  fi
  if [ -z "$ok" ]; then
    echo "Set TRUSTED_PROXIES in deploy/.env to addresses or CIDR ranges separated by spaces, such as 10.0.0.5 192.168.1.0/24 fd00::/8, or leave it empty. Not understood: $p" >&2
    exit 1
  fi
done

hostport="${url#https://}"
host="${hostport%:*}"
port="${hostport##*:}"
[ "$host" = "$hostport" ] && port=443
# localhost names stay on the loopback address; any other name listens on every interface.
case "$host" in localhost | *.localhost) bind=127.0.0.1: ;; *) bind= ;; esac
export AIOS_PUBLISH="$bind$port:$port"

rand_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
put() { # name value: written once, read-only for everyone (containers read them as other users)
  [ -e "secrets/$1" ] && return
  local tmp
  tmp="$(mktemp "secrets/.$1.XXXXXX")"
  printf '%s' "$2" >"$tmp"
  chmod 0444 "$tmp"
  mv "$tmp" "secrets/$1"
}
url_for() { printf 'postgres://%s:%s@db:5432/aios' "$1" "$(cat "secrets/$1_password")"; }

umask 077
mkdir -p secrets
chmod 700 secrets
put postgres_password "$(rand_hex)"
for role in aios_owner aios_auth aios_app; do put "${role}_password" "$(rand_hex)"; done
put owner_database_url "$(url_for aios_owner)"
put auth_database_url "$(url_for aios_auth)"
put app_database_url "$(url_for aios_app)"
put auth_secrets "1:$(rand_hex)"
put personal_key_pepper "$(head -c 32 /dev/urandom | base64)"

since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
if ! compose up -d --build; then
  # The server answers but its health check fails: the first start stopped before initdb/roles.sh finished.
  db="$(compose ps -q db)"
  if [ -n "$db" ] && compose exec -T db pg_isready -q -h 127.0.0.1 -U postgres &&
    ! podman healthcheck run "$db" >/dev/null 2>&1 &&
    ! compose exec -T db psql -h 127.0.0.1 -U postgres -d aios -tAc "select 1 from pg_tables where tablename = 'aios_migrations'" 2>/dev/null | grep -qx 1; then
    echo >&2
    echo "The database's first start was interrupted before its set-up finished, so the database aios or its roles do not exist and nothing was ever stored in it." >&2
    echo "Delete this empty database and start again:" >&2
    echo "  podman compose -f deploy/compose.yaml down -v && ./deploy/up.sh" >&2
    echo "down -v deletes the database. Use it only for this case, never on a stack that has held data." >&2
  fi
  exit 1
fi

echo "Waiting for $url/readyz ..."
for _ in $(seq 1 90); do
  if curl -fsSk -m 5 "$url/readyz" 2>/dev/null | grep -q '"ok":true'; then
    echo "Ready at $url"
    [ -n "$bind" ] && echo "Its certificate comes from Caddy's own authority, so your browser will ask you to accept it."
    # Printed only by a start that has not finished setup, so a later run prints none.
    compose logs --no-log-prefix --since "$since" app | grep 'one-time token' || true
    exit 0
  fi
  sleep 2
done
echo "Not ready after 3 minutes. See: podman compose -f deploy/compose.yaml logs" >&2
exit 1
