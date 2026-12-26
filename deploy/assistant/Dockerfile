# The image each member's OpenShell sandbox runs: Node and Claude Code, which the server drives over stdio.
# docker build -t aios-assistant:<tag> deploy/assistant
FROM docker.io/library/node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl procps && rm -rf /var/lib/apt/lists/*
# npm's release-age rule does not apply inside an image build, so the version is pinned here.
RUN npm install -g @anthropic-ai/claude-code@2.1.334
# node:24 already owns uid 1000. On Kubernetes OpenShell runs the sandbox as this uid: sandboxUid in openshell/values.yaml.
RUN useradd -u 1001 -m -s /bin/bash sandbox && mkdir -p /sandbox && chown sandbox:sandbox /sandbox
