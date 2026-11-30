#!/usr/bin/env bash
# Starts Keycloak with the test realm for a local browser test run, then waits for it.
# Run the tests with E2E_OIDC_ISSUER=http://127.0.0.1:8180/realms/aios, and ./down.sh after.
set -euo pipefail
cd "$(dirname "$0")"
name=aios-e2e-keycloak
issuer=http://127.0.0.1:8180/realms/aios

start=$(date +%s)
podman run -d --name "$name" --memory 1g -p 127.0.0.1:8180:8080 \
  -e KC_HOSTNAME=http://127.0.0.1:8180 \
  -v "$PWD/aios-realm.json:/opt/keycloak/data/import/aios-realm.json:ro" \
  quay.io/keycloak/keycloak:26.8.2 start-dev --import-realm >/dev/null

until curl -fsS -m 5 "$issuer/.well-known/openid-configuration" >/dev/null 2>&1; do
  if (($(date +%s) - start > 180)); then
    podman logs "$name" 2>&1 | tail -n 80 >&2
    echo "Keycloak did not answer in 180 s. Stop it with ./down.sh." >&2
    exit 1
  fi
  sleep 1
done
echo "Keycloak ready in $(($(date +%s) - start)) s. Run the tests with E2E_OIDC_ISSUER=$issuer"
