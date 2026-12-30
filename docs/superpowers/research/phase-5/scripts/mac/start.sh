#!/bin/bash
# Starts OpenShell v0.1.12's gateway with the VM driver, as mac-driver.md ran it.
# Usage: start.sh <folder>, short enough that <folder>/vm is at most 80 bytes. Fetches the two programs into <folder>/bin
# and checks them. TOOLS is the folder of mke2fs, debugfs and e2fsck, Homebrew's when unset.
set -euo pipefail
P="$(cd "$1" && pwd)"
export XDG_CONFIG_HOME="$P/xdg/config" XDG_DATA_HOME="$P/xdg/data" XDG_STATE_HOME="$P/xdg/state"
export OPENSHELL_TELEMETRY_ENABLED=false PATH="${TOOLS:-/opt/homebrew/opt/e2fsprogs/sbin}:/usr/bin:/bin"
mkdir -p "$P/vm" "$P/bin"
get() { # name, sha256
  [ -x "$P/bin/$1" ] && return
  local f="$P/$1.tar.gz"
  curl -fsSL -o "$f" "https://github.com/ai-openshell/openshell/releases/download/v0.1.12/$1-aarch64-apple-darwin.tar.gz"
  echo "$2  $f" | shasum -a 256 -c -
  tar xzf "$f" -C "$P/bin" "$1"
}
get openshell-gateway 5b38d9f77a8ed0eee448dea8d2266dae0f4bbc880f6769e7604bf595c93ef6cc
get openshell-driver-vm f1c11371e44e00e1597b40b822dfb88ef1939ec04836a08e0e515d2700f22788
[ -d "$P/tls" ] || "$P/bin/openshell-gateway" generate-certs --output-dir "$P/tls"
sed "s#\$P#$P#g" "$(dirname "$0")/gateway.toml" >"$P/gateway.toml"
exec "$P/bin/openshell-gateway" --config "$P/gateway.toml" --port 17699 \
  --tls-cert "$P/tls/server/tls.crt" --tls-key "$P/tls/server/tls.key" --tls-client-ca "$P/tls/ca.crt"
