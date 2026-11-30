#!/usr/bin/env bash
# Checks a running stack: ./deploy/smoke.sh [base URL]
set -euo pipefail
cd "$(dirname "$0")/.."
base="${1:-https://localhost:8443}"
export PODMAN_COMPOSE_WARNING_LOGS=false
compose() { podman compose -f deploy/compose.yaml "$@"; }
curl -fsSk "$base/readyz" | grep -q '"ok":true'
test "$(curl -fsSk -o /dev/null -w '%{http_code}' "$base/sign-in")" = 200
curl -fsSkI "$base/" | grep -qi '^content-security-policy:'
if curl -fsS -m 3 "http://localhost:8787/healthz" >/dev/null 2>&1; then echo "app port is published"; exit 1; fi
uid="$(compose exec -T app id -u)"; test "$uid" != 0
if compose exec -T app printenv MIGRATE_DATABASE_URL_FILE >/dev/null 2>&1; then echo "app holds the owner URL"; exit 1; fi
# What the tests assume of aios_app: no temporary tables, no row-security bypass, no DELETE on notes.
roles="$(compose exec -T db psql -U postgres -d aios -tAc "
  select has_database_privilege('aios_app', 'aios', 'TEMP'), rolbypassrls, rolsuper,
         has_table_privilege('aios_app', 'app.notes', 'DELETE'),
         has_table_privilege('aios_app', 'app.note_revisions', 'DELETE')
  from pg_roles where rolname = 'aios_app'")"
if [ "$roles" != "f|f|f|f|f" ]; then echo "aios_app holds more than it should: $roles"; exit 1; fi
echo "smoke ok"
