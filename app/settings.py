"""Paths and user settings.

Everything persistent lives under ILLM_ROOT (/workspace on RunPod), so engines,
models, logs and settings survive pod restarts.
"""
from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path

REPO_DIR = Path(__file__).resolve().parent.parent
ROOT = Path(os.environ.get("ILLM_ROOT", "/workspace")).resolve()
STATE = ROOT / "illm"
ENGINES = ROOT / "engines"
MODELS = ROOT / "models"
OLLAMA_MODELS = ROOT / "ollama"
HF_HOME = ROOT / "hf-cache"
LOGS = STATE / "logs"
JOB_LOGS = LOGS / "jobs"
DEPLOY_LOGS = LOGS / "deploy"
DB_PATH = STATE / "app.db"
SETTINGS_FILE = STATE / "settings.json"
BIN_DIR = STATE / "bin"

PORT = int(os.environ.get("ILLM_PORT", "7860"))
OLLAMA_PORT = int(os.environ.get("ILLM_OLLAMA_PORT", "11434"))

# Must be set before huggingface_hub is imported anywhere.
os.environ.setdefault("HF_HOME", str(HF_HOME))
os.environ.setdefault("HF_XET_CHUNK_CACHE_SIZE_BYTES", "0")  # don't keep a second copy of downloads

DEFAULTS = {
    "hf_token": "",
    "vllm_version": "",      # empty = latest
    "vllm_python": "3.12",
    "tabby_python": "3.11",
    "llamacpp_ref": "",      # empty = master
    "ollama_context_length": "8192",
    "log_content": "0",      # "1" = store prompt/response text in the request log
}
VALIDATORS = {
    "vllm_version": re.compile(r"^[\w.+\-]*$"),
    "vllm_python": re.compile(r"^3\.\d{1,2}$"),
    "tabby_python": re.compile(r"^3\.\d{1,2}$"),
    "llamacpp_ref": re.compile(r"^[\w.\-/]*$"),
    "hf_token": re.compile(r"^[\w\-]*$"),
    "ollama_context_length": re.compile(r"^\d{0,7}$"),
    "log_content": re.compile(r"^[01]$"),
}

_lock = threading.RLock()


def ensure_dirs() -> None:
    for p in (STATE, ENGINES, MODELS, OLLAMA_MODELS, HF_HOME, LOGS, JOB_LOGS, DEPLOY_LOGS, BIN_DIR):
        p.mkdir(parents=True, exist_ok=True)


def load() -> dict:
    with _lock:
        data = dict(DEFAULTS)
        if SETTINGS_FILE.exists():
            try:
                data.update(json.loads(SETTINGS_FILE.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                pass
        return data


def update(changes: dict) -> dict:
    """Apply validated changes. Raises ValueError on bad input."""
    with _lock:
        data = load()
        for key, value in changes.items():
            if key not in DEFAULTS or value is None:
                continue
            value = str(value).strip()
            if not VALIDATORS[key].match(value):
                raise ValueError(f"Invalid value for {key}")
            data[key] = value
        SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
        SETTINGS_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
        try:
            os.chmod(SETTINGS_FILE, 0o600)
        except OSError:
            pass
        return data


def public() -> dict:
    """Settings safe to send to the browser (token is never echoed back)."""
    data = load()
    token = data.pop("hf_token", "")
    data["hf_token_set"] = bool(token)
    data["paths"] = {
        "root": str(ROOT), "models": str(MODELS), "engines": str(ENGINES),
        "ollama_models": str(OLLAMA_MODELS), "hf_cache": str(HF_HOME), "logs": str(LOGS),
    }
    return data


def subprocess_env(extra: dict | None = None) -> dict:
    """Environment for install scripts, download workers and engine processes."""
    s = load()
    env = os.environ.copy()
    env.pop("VIRTUAL_ENV", None)  # never leak the panel's venv into engine installs
    env.update({
        "ILLM_ROOT": str(ROOT),
        "ILLM_STATE": str(STATE),
        "ILLM_ENGINES": str(ENGINES),
        "ILLM_MODELS": str(MODELS),
        "OLLAMA_MODELS": str(OLLAMA_MODELS),
        "HF_HOME": str(HF_HOME),
        "HF_HUB_DISABLE_PROGRESS_BARS": "1",
        "HF_XET_CHUNK_CACHE_SIZE_BYTES": "0",
        "UV_CACHE_DIR": str(STATE / "uv-cache"),
        "UV_PYTHON_INSTALL_DIR": str(STATE / "python"),
        "UV_LINK_MODE": "copy",
        "PYTHONUNBUFFERED": "1",
        "VLLM_VERSION": s["vllm_version"],
        "VLLM_PYTHON": s["vllm_python"],
        "TABBY_PYTHON": s["tabby_python"],
        "LLAMACPP_REF": s["llamacpp_ref"],
    })
    env["PATH"] = str(BIN_DIR) + os.pathsep + env.get("PATH", "")
    if s["hf_token"]:
        env["HF_TOKEN"] = s["hf_token"]
    if extra:
        env.update(extra)
    return env
