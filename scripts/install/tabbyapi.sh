#!/usr/bin/env bash
# Install TabbyAPI (ExLlamaV2/V3 server) from source into its own venv.
source "$(dirname "$0")/../lib.sh"

DIR="$ILLM_ENGINES/tabbyapi"
SRC="$DIR/src"
VENV="$DIR/.venv"
PYVER="${TABBY_PYTHON:-3.11}"

apt_install git curl ca-certificates
ensure_uv
mkdir -p "$DIR"
rm -f "$DIR/.installed.json"
git_checkout https://github.com/theroyallab/tabbyAPI "$SRC" "${TABBY_REF:-}"

if [ -d "$VENV" ]; then
  log "Removing previous venv"
  rm -rf "$VENV"
fi
log "Creating Python $PYVER venv"
uv venv "$VENV" --python "$PYVER"

# Pick the newest CUDA extra TabbyAPI offers (names change between releases, e.g. cu121 / cu12 / cu128).
EXTRA=$("$VENV/bin/python" - "$SRC/pyproject.toml" <<'EOF'
import re, sys, tomllib
extras = tomllib.load(open(sys.argv[1], "rb")).get("project", {}).get("optional-dependencies", {})
cuda = [k for k in extras if re.fullmatch(r"cu\d+", k)]
cuda.sort(key=lambda k: int(k[2:].ljust(3, "0")), reverse=True)
print(cuda[0] if cuda else "")
EOF
)
if [ -n "$EXTRA" ]; then
  log "Installing TabbyAPI with extra [$EXTRA] (3–8 minutes)"
  (cd "$SRC" && uv pip install --python "$VENV/bin/python" ".[$EXTRA]")
else
  warn "No CUDA extra found in pyproject.toml; installing base requirements"
  (cd "$SRC" && uv pip install --python "$VENV/bin/python" ".")
fi

log "Verifying ExLlama backends"
"$VENV/bin/python" - <<'EOF'
import importlib, torch
print("torch", torch.__version__, "| GPU visible:", torch.cuda.is_available())
found = []
for m in ("exllamav2", "exllamav3"):
    try:
        mod = importlib.import_module(m)
        found.append(f"{m} {getattr(mod, '__version__', '?')}")
    except Exception as e:
        print(f"{m}: not available ({type(e).__name__}: {e})")
print("backends:", ", ".join(found) or "none")
if not found:
    raise SystemExit("Neither exllamav2 nor exllamav3 could be imported")
EOF

BACKENDS=$("$VENV/bin/python" -c "
import importlib
out=[]
for m in ('exllamav2','exllamav3'):
    try: out.append(m+' '+getattr(importlib.import_module(m),'__version__','?'))
    except Exception: pass
print(', '.join(out))" 2>/dev/null | tail -n1)
write_marker "$DIR" engine tabbyapi version "$(git -C "$SRC" rev-parse --short HEAD)" backends "$BACKENDS" extra "$EXTRA"
log "TabbyAPI installed ($BACKENDS)"
