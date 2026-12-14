#!/usr/bin/env bash
# Shared helpers for setup/start/install scripts. Source it; don't run it.
set -euo pipefail

: "${ILLM_ROOT:=/workspace}"
: "${ILLM_STATE:=$ILLM_ROOT/illm}"
: "${ILLM_ENGINES:=$ILLM_ROOT/engines}"
export ILLM_ROOT ILLM_STATE ILLM_ENGINES
export PATH="$ILLM_STATE/bin:$PATH"
export UV_CACHE_DIR="${UV_CACHE_DIR:-$ILLM_STATE/uv-cache}"
export UV_PYTHON_INSTALL_DIR="${UV_PYTHON_INSTALL_DIR:-$ILLM_STATE/python}"
export UV_LINK_MODE=copy
export DEBIAN_FRONTEND=noninteractive

log()  { echo "==> $*"; }
warn() { echo "WARN: $*"; }
die()  { echo "ERROR: $*"; exit 1; }

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then SUDO="sudo"; fi

# Install apt packages that are not installed yet.
# (Container packages are wiped on pod restart, so every script re-checks what it needs.)
apt_install() {
  local missing=() p
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  [ ${#missing[@]} -eq 0 ] && return 0
  command -v apt-get >/dev/null 2>&1 || die "apt-get not found; install manually: ${missing[*]}"
  log "Installing system packages: ${missing[*]}"
  $SUDO apt-get update -y -qq
  $SUDO apt-get install -y -qq --no-install-recommends "${missing[@]}"
}

# uv (fast Python package manager) lives on the volume so it survives restarts.
ensure_uv() {
  if ! command -v uv >/dev/null 2>&1; then
    log "Installing uv into $ILLM_STATE/bin"
    mkdir -p "$ILLM_STATE/bin"
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$ILLM_STATE/bin" UV_NO_MODIFY_PATH=1 INSTALLER_NO_MODIFY_PATH=1 sh
  fi
  uv --version
}

# First GPU's compute capability without the dot, e.g. 89 for RTX 6000 Ada / L40.
gpu_compute_cap() {
  nvidia-smi --query-gpu=compute_cap --format=csv,noheader 2>/dev/null | head -n1 | tr -d ' .' || true
}

# write_marker DIR key value [key value ...]  -> DIR/.installed.json
write_marker() {
  local dir="$1"; shift
  local json esc
  json="{\"installed_at\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\""
  while [ $# -gt 1 ]; do
    esc=$(printf '%s' "$2" | tr -d '\n\r' | sed 's/\\/\\\\/g; s/"/\\"/g')
    json+=", \"$1\": \"$esc\""
    shift 2
  done
  printf '%s}\n' "$json" > "$dir/.installed.json"
}

# git_checkout URL DIR [REF]  -> shallow clone or update to REF (default branch if empty)
git_checkout() {
  local url="$1" dir="$2" ref="${3:-}"
  if [ -d "$dir/.git" ]; then
    log "Updating $(basename "$dir") source"
    if [ -n "$ref" ]; then
      git -C "$dir" fetch --depth 1 origin "$ref"
    else
      git -C "$dir" fetch --depth 1 origin HEAD
    fi
    git -C "$dir" checkout -f FETCH_HEAD
  else
    log "Cloning $url"
    rm -rf "$dir"
    if [ -n "$ref" ]; then
      git clone --depth 1 --branch "$ref" "$url" "$dir"
    else
      git clone --depth 1 "$url" "$dir"
    fi
  fi
  log "Source at commit $(git -C "$dir" rev-parse --short HEAD)"
}
