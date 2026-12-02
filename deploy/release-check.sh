#!/usr/bin/env bash
# release-check.sh: run by the server-release workflow before anything is built. Its log is public.
# On a tag: the tag is server-v plus apps/server/package.json's version. Always: apps/server/CHANGELOG.md has
# a "## <version>" heading. deploy/chart/check.mjs asserts that the chart's version and appVersion are the same.
# A pull request or a run started by hand on a branch has no tag, so the tag comparison is skipped and says so.
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node -p "require('./apps/server/package.json').version")"

if [ "${GITHUB_EVENT_NAME:-}" = pull_request ] || [ "${GITHUB_REF_TYPE:-}" = branch ]; then
  echo "skipped: the tag check, no tag on a ${GITHUB_EVENT_NAME:-local} run of ${GITHUB_REF_NAME:-?}"
elif [ "${GITHUB_REF_NAME:-}" != "server-v$version" ]; then
  echo "refusing: the tag is ${GITHUB_REF_NAME:-unset}, and apps/server/package.json's version is $version" >&2
  exit 1
else
  echo "ok: the tag ${GITHUB_REF_NAME} is the server's version"
fi

if ! grep -qxF "## $version" apps/server/CHANGELOG.md; then
  echo "refusing: apps/server/CHANGELOG.md has no heading \"## $version\"" >&2
  exit 1
fi
echo "ok: apps/server/CHANGELOG.md has a section for $version"
