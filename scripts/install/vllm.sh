#!/usr/bin/env bash
# Install vLLM into its own venv on the volume.
source "$(dirname "$0")/../lib.sh"

DIR="$ILLM_ENGINES/vllm"
VENV="$DIR/.venv"
PYVER="${VLLM_PYTHON:-3.12}"
SPEC="vllm"
[ -n "${VLLM_VERSION:-}" ] && SPEC="vllm==${VLLM_VERSION}"

command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader \
  || warn "nvidia-smi not found: vLLM needs an NVIDIA GPU"

apt_install curl ca-certificates
ensure_uv
mkdir -p "$DIR"
rm -f "$DIR/.installed.json"
if [ -d "$VENV" ]; then
  log "Removing previous venv"
  rm -rf "$VENV"
fi

log "Creating Python $PYVER venv at $VENV"
uv venv "$VENV" --python "$PYVER"

log "Installing $SPEC (several GB of wheels; usually 3–10 minutes)"
uv pip install --python "$VENV/bin/python" "$SPEC" --torch-backend=auto

log "Verifying import and GPU access"
"$VENV/bin/python" - <<'EOF'
import torch, vllm
print("vllm ", vllm.__version__)
print("torch", torch.__version__, "| CUDA", torch.version.cuda)
ok = torch.cuda.is_available()
print("GPU visible to torch:", ok, "|", torch.cuda.get_device_name(0) if ok else "-")
if not ok:
    raise SystemExit("PyTorch cannot see the GPU (driver/CUDA mismatch?)")
EOF

VER=$("$VENV/bin/python" -c "import vllm; print(vllm.__version__)" 2>/dev/null | tail -n1)
TORCH=$("$VENV/bin/python" -c "import torch; print(torch.__version__)" 2>/dev/null | tail -n1)
write_marker "$DIR" engine vllm version "$VER" torch "$TORCH" python "$PYVER"
log "vLLM $VER installed"
