#!/usr/bin/env bash
# One-command bootstrap for a fresh GPU pod. Safe to re-run (also after a pod restart).
#   bash setup.sh
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$REPO_DIR/scripts/lib.sh"
PANEL_PY="${PANEL_PYTHON:-3.12}"

log "Inference-LLM setup"
log "Data root: $ILLM_ROOT"
[ -d "$ILLM_ROOT" ] || warn "$ILLM_ROOT does not exist; creating it (on RunPod this should be your volume)"
mkdir -p "$ILLM_STATE/logs" "$ILLM_ENGINES" "$ILLM_ROOT/models" "$ILLM_ROOT/ollama" "$ILLM_ROOT/hf-cache"

if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader 2>/dev/null \
    | sed 's/^/    GPU: /' || nvidia-smi -L
else
  warn "nvidia-smi not found: no NVIDIA GPU visible. The panel will run, but engines need a GPU."
fi
df -h "$ILLM_ROOT" | tail -n1 | awk '{print "    Volume: " $4 " free of " $2}'

apt_install curl ca-certificates git
ensure_uv

VENV="$ILLM_STATE/venv-panel"
if [ ! -x "$VENV/bin/python" ]; then
  log "Creating control panel venv (Python $PANEL_PY)"
  uv venv "$VENV" --python "$PANEL_PY"
fi
log "Installing control panel requirements"
uv pip install --python "$VENV/bin/python" -r "$REPO_DIR/requirements.txt"

chmod +x "$REPO_DIR"/start.sh "$REPO_DIR"/setup.sh "$REPO_DIR"/scripts/install/*.sh 2>/dev/null || true
bash "$REPO_DIR/start.sh" restart
