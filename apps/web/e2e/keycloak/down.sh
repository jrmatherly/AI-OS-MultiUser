#!/usr/bin/env bash
# Stops and removes the container up.sh started. It has no volume.
set -euo pipefail
podman rm -f aios-e2e-keycloak >/dev/null
