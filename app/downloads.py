"""Model downloads: Hugging Face (into /workspace/models) and Ollama pulls."""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

from . import catalog, ollama_daemon
from .errors import ConflictError, NotFoundError, UserError
from .jobs import Job, manager, run_process
from .settings import MODELS, REPO_DIR, subprocess_env

MANIFEST = ".illm.json"
GB = 1024 ** 3
_ID_RE = re.compile(r"^[\w.\-]+$")
_OLLAMA_NAME_RE = re.compile(r"^[\w.\-:/@]+$")


def local_id_for(repo: str, variant: dict) -> str:
    base = repo.replace("/", "__")
    vid = variant["id"]
    if vid == "full":
        return base
    return base + "__" + re.sub(r"[^\w.\-]+", "_", vid.split(":", 1)[1])


def model_dir(local_id: str) -> Path:
    if not _ID_RE.match(local_id or ""):
        raise UserError("Invalid model id")
    return MODELS / local_id


def read_manifest(d: Path) -> dict | None:
    try:
        return json.loads((d / MANIFEST).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write_manifest(d: Path, data: dict) -> None:
    (d / MANIFEST).write_text(json.dumps(data, indent=2), encoding="utf-8")


def dir_size(p: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(p):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def _guess_format(d: Path) -> str:
    names = [f.name for f in d.rglob("*") if f.is_file()][:2000]
    if any(n.endswith(".gguf") for n in names):
        return "gguf"
    if any(n.endswith(".safetensors") for n in names):
        return "safetensors"
    return "unknown"


def list_local() -> list[dict]:
    out = []
    if not MODELS.exists():
        return out
    for d in sorted(MODELS.iterdir()):
        if not d.is_dir() or d.name.startswith("."):
            continue
        m = read_manifest(d)
        if not m:
            fmt = _guess_format(d)
            m = {"id": d.name, "title": d.name, "repo": None, "label": "added manually", "format": fmt,
                 "engines": catalog.FORMAT_ENGINES.get(fmt, []), "status": "complete" if fmt != "unknown" else "unknown"}
        active = manager.active("download", d.name)
        m["downloading"] = bool(active)
        m["job_id"] = active[0].id if active else None
        if m.get("status") == "downloading" and not active:
            m["status"] = "interrupted"
        m["disk_bytes"] = dir_size(d)
        m["path"] = str(d)
        out.append(m)
    return out


def annotate(info: dict) -> dict:
    """Mark which variants of an inspected repo are already downloaded / downloading."""
    for v in info["variants"]:
        lid = local_id_for(info["repo"], v)
        d = MODELS / lid
        m = read_manifest(d) if d.exists() else None
        downloading = bool(manager.active("download", lid))
        status = (m or {}).get("status")
        if status == "downloading" and not downloading:
            status = "interrupted"
        v.update(local_id=lid, local_status=status, downloading=downloading)
    info["disk_free"] = shutil.disk_usage(MODELS).free
    return info


async def _monitor(job: Job, d: Path, total: int) -> None:
    last_t = time.time()
    last_b = await asyncio.to_thread(dir_size, d)
    speed = 0.0
    while True:
        await asyncio.sleep(1.0)
        b = await asyncio.to_thread(dir_size, d)
        t = time.time()
        inst = max(0.0, (b - last_b) / (t - last_t)) if t > last_t else 0.0
        speed = inst if speed == 0 else speed * 0.7 + inst * 0.3
        last_t, last_b = t, b
        job.progress = {"done": b, "total": total, "speed": speed,
                        "eta": (total - b) / speed if speed > 100_000 and total > b else None}


async def start_hf(repo: str, variant_id: str) -> dict:
    info = await asyncio.to_thread(catalog.inspect, repo)
    variant = next((v for v in info["variants"] if v["id"] == variant_id), None)
    if not variant:
        raise NotFoundError(f"Variant '{variant_id}' not found in {info['repo']}")
    lid = local_id_for(info["repo"], variant)
    if manager.active("download", lid):
        raise ConflictError("This model is already downloading")
    d = MODELS / lid
    d.mkdir(parents=True, exist_ok=True)
    expected = int(variant.get("size") or 0)
    have = await asyncio.to_thread(dir_size, d)
    free = shutil.disk_usage(MODELS).free
    need = max(0, expected - have)
    if need + GB > free:
        raise UserError(f"Not enough disk space: need ≈{need / GB:.1f} GB, only {free / GB:.1f} GB free on the volume.")

    revision = variant.get("revision") or info.get("sha") or None
    previous = read_manifest(d) or {}
    manifest = {
        "id": lid, "source": "huggingface", "repo": info["repo"], "title": info["repo"].split("/")[-1],
        "revision": revision, "variant_id": variant["id"], "label": variant["label"],
        "format": variant["format"], "engines": variant["engines"],
        "include": variant.get("include"), "exclude": variant.get("exclude"),
        "files": variant.get("include"), "subdir": variant.get("subdir"), "expected_bytes": expected, "size_estimated": bool(variant.get("size_estimated")),
        "params": info.get("params"), "architecture": info.get("architecture"),
        "vision": bool(info.get("vision")),
        "serve_options": variant.get("serve_options"),
        "status": "downloading", "started": previous.get("started") or time.time(), "finished": None,
    }
    write_manifest(d, manifest)
    job = manager.create("download", lid, f"{info['repo']} · {variant['label']}",
                         meta={"repo": info["repo"], "variant": variant["label"], "local_id": lid})

    async def run(j: Job) -> None:
        cmd = [sys.executable, "-m", "app.hf_worker", "--repo", info["repo"], "--local-dir", str(d)]
        if revision:
            cmd += ["--revision", revision]
        for p in variant.get("include") or []:
            cmd += ["--include", p]
        for p in variant.get("exclude") or []:
            cmd += ["--exclude", p]
        j.progress = {"done": have, "total": expected, "speed": 0, "eta": None}
        mon = asyncio.create_task(_monitor(j, d, expected))
        try:
            # Plain HTTP instead of Xet: files are written sequentially, so on-disk size = real progress,
            # and interrupted files resume from where they stopped.
            await run_process(j, cmd, env=subprocess_env({"HF_HUB_DISABLE_XET": "1"}), cwd=REPO_DIR)
        finally:
            mon.cancel()

    def done(j: Job) -> None:
        m = read_manifest(d) or manifest
        m["status"] = {"succeeded": "complete", "failed": "failed"}.get(j.status, "partial")
        m["disk_bytes"] = dir_size(d)
        if m["status"] == "complete":
            m["finished"] = time.time()
        write_manifest(d, m)

    manager.run(job, run, on_done=[done])
    return job.to_dict()


async def delete_local(local_id: str) -> None:
    d = model_dir(local_id)
    if not d.exists():
        raise NotFoundError("Model not found")
    if manager.active("download", local_id):
        raise ConflictError("Cancel the running download first")
    from . import serving
    if serving.manager.active_for_model(local_id):
        raise ConflictError("This model is being served. Stop it on the Serve tab first.")
    await asyncio.to_thread(shutil.rmtree, d, True)


async def start_ollama_pull(name: str) -> dict:
    name = (name or "").strip()
    if not name or not _OLLAMA_NAME_RE.match(name):
        raise UserError("Enter an Ollama model name like qwen3:8b or hf.co/<user>/<repo>:<quant>")
    if not ollama_daemon.installed():
        raise UserError("Ollama is not installed. Install it on the Installation tab first.")
    if manager.active("ollama-pull", name):
        raise ConflictError(f"{name} is already being pulled")
    job = manager.create("ollama-pull", name, f"Ollama · {name}", meta={"name": name})
    manager.run(job, lambda j: ollama_daemon.pull(j, name))
    return job.to_dict()
