#!/usr/bin/env bash
# openshell.sh [extra-values.yaml]
# Installs Agent Sandbox and OpenShell on the kind cluster the kubernetes workflow makes, and waits for both.
# Makes namespace openshell with Secret openshell-kek and ConfigMap meter-ca. A caller that made the namespace made both.
# Run only by that workflow. Its log is public: no set -x, and no secret is ever printed.
if [ "$(kubectl config current-context 2>/dev/null)" != kind-aios-ci ]; then
  echo "refusing: the context is not kind-aios-ci" >&2
  exit 1
fi
set -euo pipefail

k() { kubectl --context kind-aios-ci "$@"; }
h() { helm --kube-context kind-aios-ci "$@"; }

root="$(cd "$(dirname "$0")/../../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

curl -fsSL --retry 3 -o "$tmp/sandbox.yaml" https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v1.0.3/sandbox.yaml
echo "725fafdabe6aac202a89dc57f1cfe0e2e92f3164c8c2bd343fffca52f7039d96  $tmp/sandbox.yaml" | sha256sum -c -
k apply --server-side -f "$tmp/sandbox.yaml"
k -n agent-sandbox-system rollout status deployment/agent-sandbox-controller --timeout=180s
k wait --for=condition=Established crd/sandboxes.agents.x-k8s.io --timeout=60s

if [ -z "$(k get namespace openshell --ignore-not-found -o name)" ]; then
  k create namespace openshell
  k label namespace openshell pod-security.kubernetes.io/enforce=restricted
  openssl rand -base64 32 | tr -d '\n' |
    k -n openshell create secret generic openshell-kek --from-file=key-encryption-key=/dev/stdin
  # The gateway needs an authority to start. This one signs nothing, so its key is thrown away.
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=aios-ci-unused -keyout /dev/null -out "$tmp/ca.crt" 2>/dev/null
  k -n openshell create configmap meter-ca --from-file=ca.crt="$tmp/ca.crt"
fi
k -n openshell get secret/openshell-kek configmap/meter-ca -o name

# Pulled first: Helm 4.3.3 checks the wrong digest when it is given this address itself, and refuses the chart.
h pull oci://quay.io/ai-openshell/charts/openshell:0.1.14@sha256:a3d29262c9dc3bd4ebb642657ad67ceac1604463645437bbb40ad30c16692b8a \
  --destination "$tmp"
h -n openshell install openshell "$tmp"/openshell*.tgz \
  -f "$root/deploy/assistant/openshell/values.yaml" ${1:+-f "$1"} --wait --timeout 5m
echo "ok: OpenShell is ready"
