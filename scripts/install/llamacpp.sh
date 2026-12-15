#!/usr/bin/env bash
# Build llama.cpp's server with CUDA for this pod's GPU.
source "$(dirname "$0")/../lib.sh"

DIR="$ILLM_ENGINES/llama.cpp"
SRC="$DIR/src"
BIN="$DIR/bin"

apt_install git cmake build-essential ca-certificates

if ! command -v nvcc >/dev/null 2>&1; then
  for c in /usr/local/cuda/bin /usr/local/cuda-*/bin; do
    if [ -x "$c/nvcc" ]; then export PATH="$c:$PATH"; break; fi
  done
fi
command -v nvcc >/dev/null 2>&1 || die "nvcc (CUDA compiler) not found. Use a RunPod image with the CUDA toolkit, e.g. the 'RunPod PyTorch' template (…-devel-…)."
log "CUDA compiler: $(nvcc --version | tail -n1)"

mkdir -p "$DIR"
rm -f "$DIR/.installed.json"
git_checkout https://github.com/ggml-org/llama.cpp "$SRC" "${LLAMACPP_REF:-}"

ARCH="$(gpu_compute_cap)"
CMAKE_ARGS=(
  -DGGML_CUDA=ON
  -DGGML_CUDA_NCCL=OFF
  -DCMAKE_BUILD_TYPE=Release
  -DBUILD_SHARED_LIBS=OFF
  -DLLAMA_CURL=OFF
  -DLLAMA_BUILD_TESTS=OFF
)
if [ -n "$ARCH" ]; then
  log "Building for this GPU only (sm_$ARCH) to keep the build fast"
  CMAKE_ARGS+=("-DCMAKE_CUDA_ARCHITECTURES=$ARCH")
else
  warn "Could not detect GPU arch; building for llama.cpp's default set (slower)"
fi

JOBS=$(nproc); [ "$JOBS" -gt 16 ] && JOBS=16
rm -rf "$SRC/build"
log "Configuring"
cmake -S "$SRC" -B "$SRC/build" "${CMAKE_ARGS[@]}"
log "Compiling with $JOBS jobs (5–15 minutes; CUDA kernels are slow to compile)"
cmake --build "$SRC/build" --config Release -j"$JOBS" --target llama-server llama-cli

mkdir -p "$BIN"
cp -f "$SRC/build/bin/llama-server" "$SRC/build/bin/llama-cli" "$BIN/"

VER=$("$BIN/llama-server" --version 2>&1 | grep -m1 -i "version" || true)
log "Built: ${VER:-unknown version}"
write_marker "$DIR" engine llamacpp version "${VER:-unknown}" commit "$(git -C "$SRC" rev-parse --short HEAD)" cuda_arch "${ARCH:-default}" cuda on
log "llama.cpp installed at $BIN"
