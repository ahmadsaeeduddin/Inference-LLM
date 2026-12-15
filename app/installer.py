"""Install / check / uninstall inference engines. Installs run scripts/install/<engine>.sh as jobs."""
from __future__ import annotations

import asyncio
import json
import shutil
import time

from . import ollama_daemon, system
from .errors import ConflictError, NotFoundError
from .jobs import Job, manager, run_process
from .settings import ENGINES, REPO_DIR, subprocess_env

SCRIPTS = REPO_DIR / "scripts" / "install"

ENGINE_META = {
    "vllm": {
        "title": "vLLM",
        "role": "Main production engine",
        "description": "High-throughput GPU server with continuous batching and PagedAttention. "
                       "Serves Hugging Face models: safetensors (BF16/FP16), AWQ, GPTQ, FP8.",
        "formats": ["safetensors", "awq", "gptq", "fp8"],
        "estimate": "≈3–10 min · ≈10 GB",
        "dir": ENGINES / "vllm",
    },
    "llamacpp": {
        "title": "llama.cpp",
        "role": "GGUF server",
        "description": "Fast C++ server for GGUF quantized models. Compiled from source with CUDA for this GPU.",
        "formats": ["gguf"],
        "estimate": "≈5–15 min (compiles) · ≈1 GB",
        "dir": ENGINES / "llama.cpp",
    },
    "ollama": {
        "title": "Ollama",
        "role": "Easy GGUF server + model library",
        "description": "Wrapper around llama.cpp with its own model library (ollama.com). "
                       "Can also pull GGUF straight from Hugging Face.",
        "formats": ["gguf", "ollama library"],
        "estimate": "≈1–3 min · ≈2–4 GB",
        "dir": ENGINES / "ollama",
    },
    "tabbyapi": {
        "title": "TabbyAPI",
        "role": "ExLlama server",
        "description": "OpenAI-compatible server for ExLlamaV2/V3 quantized models (EXL2/EXL3).",
        "formats": ["exl2", "exl3"],
        "estimate": "≈3–8 min · ≈6 GB",
        "dir": ENGINES / "tabbyapi",
    },
}

_checks: dict[str, dict] = {}


def _meta(name: str) -> dict:
    if name not in ENGINE_META:
        raise NotFoundError(f"Unknown engine: {name}")
    return ENGINE_META[name]


def _ensure_not_serving(name: str, title: str) -> None:
    from . import serving  # local import: serving imports engines which import this package's modules
    active = serving.manager.active_for_engine(name)
    if active:
        names = ", ".join(d.served_name for d in active)
        raise ConflictError(f"{title} is serving {names}. Stop it on the Serve tab first.")


def _required_files(name: str) -> list:
    d = ENGINE_META[name]["dir"]
    return {
        "vllm": [d / ".venv" / "bin" / "python"],
        "llamacpp": [d / "bin" / "llama-server"],
        "ollama": [d / "bin" / "ollama"],
        "tabbyapi": [d / ".venv" / "bin" / "python", d / "src" / "main.py"],
    }[name]


def _marker(name: str) -> dict | None:
    p = ENGINE_META[name]["dir"] / ".installed.json"
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def status(name: str) -> dict:
    meta = _meta(name)
    marker = _marker(name)
    files_ok = all(p.exists() for p in _required_files(name))
    installed = bool(marker) and files_ok
    warnings = []
    if marker and not files_ok:
        warnings.append("Install marker found but files are missing. Reinstall.")
    if name == "llamacpp" and installed:
        built, current = marker.get("cuda_arch"), system.compute_cap()
        if built and current and built != current:
            warnings.append(f"Built for GPU arch sm_{built}, but this GPU is sm_{current}. Reinstall to rebuild for this GPU.")
        if marker.get("cuda") == "off":
            warnings.append("Built without CUDA (CPU only).")
    active = manager.active("install", name)
    return {
        "name": name,
        "title": meta["title"],
        "role": meta["role"],
        "description": meta["description"],
        "formats": meta["formats"],
        "estimate": meta["estimate"],
        "path": str(meta["dir"]),
        "installed": installed,
        "version": (marker or {}).get("version"),
        "marker": marker,
        "warnings": warnings,
        "job": active[0].to_dict() if active else None,
        "last_job": manager.latest("install", name),
        "check": _checks.get(name),
    }


def all_status() -> list[dict]:
    return [status(n) for n in ENGINE_META]


async def install(name: str) -> dict:
    meta = _meta(name)
    if manager.active("install", name):
        raise ConflictError(f"{meta['title']} is already being installed")
    _ensure_not_serving(name, meta["title"])
    if name == "ollama":
        await asyncio.to_thread(ollama_daemon.stop)
    _checks.pop(name, None)
    job = manager.create("install", name, f"Install {meta['title']}")

    async def run(j: Job) -> None:
        await run_process(j, ["bash", SCRIPTS / f"{name}.sh"], env=subprocess_env(), cwd=REPO_DIR)

    manager.run(job, run, on_done=[lambda j: _checks.pop(name, None)])
    return job.to_dict()


async def uninstall(name: str) -> dict:
    meta = _meta(name)
    if manager.active("install", name):
        raise ConflictError(f"{meta['title']} is being installed; cancel that first")
    _ensure_not_serving(name, meta["title"])
    if name == "ollama":
        await asyncio.to_thread(ollama_daemon.stop)
    await asyncio.to_thread(shutil.rmtree, meta["dir"], True)
    _checks.pop(name, None)
    return status(name)


_CHECK_CMDS = {
    "vllm": (lambda d: [d / ".venv/bin/python", "-c",
                        "import torch, vllm; print('vllm', vllm.__version__); "
                        "print('torch', torch.__version__, 'cuda', torch.version.cuda); "
                        "print('cuda_available', torch.cuda.is_available()); "
                        "print('gpu', torch.cuda.get_device_name(0) if torch.cuda.is_available() else '-')"], 240),
    "llamacpp": (lambda d: [d / "bin/llama-server", "--version"], 60),
    "ollama": (lambda d: [d / "bin/ollama", "--version"], 30),
    "tabbyapi": (lambda d: [d / ".venv/bin/python", "-c",
                            "import importlib, torch\n"
                            "print('torch', torch.__version__, 'cuda_available', torch.cuda.is_available())\n"
                            "found = False\n"
                            "for m in ('exllamav2', 'exllamav3'):\n"
                            "    try:\n"
                            "        mod = importlib.import_module(m); found = True\n"
                            "        print(m, getattr(mod, '__version__', '?'))\n"
                            "    except Exception as e:\n"
                            "        print(m, 'not available:', type(e).__name__, e)\n"
                            "raise SystemExit(0 if found else 1)\n"], 240),
}


async def deep_check(name: str) -> dict:
    meta = _meta(name)
    build, timeout = _CHECK_CMDS[name]
    cmd = [str(c) for c in build(meta["dir"])]
    ok, text = False, ""
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, env=subprocess_env())
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), timeout)
            text = out.decode(errors="replace")
            ok = proc.returncode == 0
        except asyncio.TimeoutError:
            proc.kill()
            text = f"Timed out after {timeout}s"
    except (FileNotFoundError, PermissionError, OSError) as e:
        text = f"Not installed ({e})"
    if name == "vllm" and ok and "cuda_available True" not in text:
        ok = False
        text += "\nPyTorch cannot see the GPU."
    lines = [l for l in text.splitlines() if l.strip()]
    result = {"ok": ok, "output": "\n".join(lines[-25:]), "checked_at": time.time()}
    _checks[name] = result
    return result
