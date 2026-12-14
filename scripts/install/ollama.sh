#!/usr/bin/env bash
# Install the Ollama binary onto the volume (the official installer puts it on the container disk,
# which is wiped on pod restart).
source "$(dirname "$0")/../lib.sh"

DIR="$ILLM_ENGINES/ollama"
case "$(uname -m)" in
  x86_64) A=amd64 ;;
  aarch64|arm64) A=arm64 ;;
  *) die "Unsupported CPU architecture: $(uname -m)" ;;
esac

apt_install curl ca-certificates zstd tar

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
NEW="$DIR.new"
rm -rf "$NEW"; mkdir -p "$NEW"

if [ -n "${OLLAMA_VERSION:-}" ]; then
  BASE="https://github.com/ollama/ollama/releases/download/v${OLLAMA_VERSION}"
else
  BASE="https://ollama.com/download"
fi

log "Downloading Ollama for linux-$A (≈1–2 GB including CUDA libraries)"
if curl -fL --retry 3 -sS -o "$TMP/ollama.tar.zst" "$BASE/ollama-linux-$A.tar.zst"; then
  log "Extracting (.tar.zst)"
  tar --use-compress-program=unzstd -xf "$TMP/ollama.tar.zst" -C "$NEW"
elif curl -fL --retry 3 -sS -o "$TMP/ollama.tgz" "$BASE/ollama-linux-$A.tgz"; then
  log "Extracting (.tgz)"
  tar -xzf "$TMP/ollama.tgz" -C "$NEW"
else
  die "Could not download Ollama from $BASE"
fi

[ -x "$NEW/bin/ollama" ] || die "Archive did not contain bin/ollama"
rm -rf "$DIR"
mv "$NEW" "$DIR"

VER=$("$DIR/bin/ollama" --version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[^ ]*' | tail -n1 || true)
write_marker "$DIR" engine ollama version "${VER:-unknown}"
log "Ollama ${VER:-} installed at $DIR/bin/ollama (models will be stored in ${OLLAMA_MODELS:-$ILLM_ROOT/ollama})"
