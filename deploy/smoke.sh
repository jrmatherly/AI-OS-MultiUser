#!/usr/bin/env bash
# Checks a running stack: ./deploy/smoke.sh [base URL, default PUBLIC_URL from deploy/.env]
set -euo pipefail
cd "$(dirname "$0")/.."
base="${1:-$(sed -n 's/^PUBLIC_URL=//p' deploy/.env 2>/dev/null)}"
if [ -z "$base" ]; then echo "No PUBLIC_URL in deploy/.env. Run ./deploy/up.sh first."; exit 1; fi
export PODMAN_COMPOSE_WARNING_LOGS=false
compose() { podman compose -f deploy/compose.yaml "$@"; }
curl -fsSk "$base/readyz" | grep -q '"ok":true'
test "$(curl -fsSk -o /dev/null -w '%{http_code}' "$base/sign-in")" = 200
curl -fsSkI "$base/" | grep -qi '^content-security-policy:'
if curl -fsS -m 3 "http://localhost:8787/healthz" >/dev/null 2>&1; then echo "app port is published"; exit 1; fi
uid="$(compose exec -T app id -u)"
if [ "$uid" = 0 ]; then echo "the app runs as root"; exit 1; fi
if compose exec -T app sh -c 'printenv MIGRATE_DATABASE_URL_FILE || printenv MIGRATE_DATABASE_URL || test -e /run/secrets/owner_database_url' >/dev/null 2>&1; then
  echo "app holds the owner URL"
  exit 1
fi
# What the tests assume of aios_app: no temporary tables, no row-security bypass, no DELETE on notes or the audit log.
roles="$(compose exec -T db psql -U postgres -d aios -tAc "
  select has_database_privilege('aios_app', 'aios', 'TEMP'), rolbypassrls, rolsuper,
         has_table_privilege('aios_app', 'app.notes', 'DELETE'),
         has_table_privilege('aios_app', 'app.note_revisions', 'DELETE'),
         has_table_privilege('aios_app', 'app.audit_log', 'DELETE')
  from pg_roles where rolname = 'aios_app'")"
if [ "$roles" != "f|f|f|f|f|f" ]; then echo "aios_app holds more than it should: $roles"; exit 1; fi
# Addresses a client claims must not become its rate-limit key. 192.0.2.0/24 is reserved for documentation.
curl -fsSk -o /dev/null -H 'X-Forwarded-For: 192.0.2.1' -H 'X-Real-IP: 192.0.2.2' "$base/api/auth/get-session"
# Only keys used in the last 10 seconds, so an old row cannot pass or fail this run.
keys="$(compose exec -T db psql -U postgres -d aios -tAc "
  select key from auth.\"rateLimit\"
  where key like '%|/get-session' and \"lastRequest\" > extract(epoch from now()) * 1000 - 10000")"
if [ -z "$keys" ]; then echo "no rate-limit key for /get-session"; exit 1; fi
if grep -q '^no-trusted-ip|' <<<"$keys"; then
  echo "the app could not tell the client's address, so every client shares one rate limit: check CLIENT_IP_HEADER and the proxy's X-Real-IP"
  exit 1
fi
if grep -q '^192\.0\.2\.' <<<"$keys"; then
  echo "a client-sent X-Forwarded-For or X-Real-IP reached the app as the client's address: check TRUSTED_PROXIES in deploy/.env"
  exit 1
fi
echo "smoke ok"
