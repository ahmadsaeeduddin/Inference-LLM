"""Manage the local Ollama daemon (used for pulls now, for serving in Phase 3)."""
from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import time
from collections.abc import Callable
from pathlib import Path

import httpx

from . import settings
from .jobs import Job
from .settings import ENGINES, LOGS, OLLAMA_MODELS, OLLAMA_PORT, STATE, subprocess_env

BIN = ENGINES / "ollama" / "bin" / "ollama"
BASE = f"http://127.0.0.1:{OLLAMA_PORT}"
PID_FILE = STATE / "ollama.pid"
SIG_FILE = STATE / "ollama.env.json"
LOG_FILE = LOGS / "ollama.log"

_proc: subprocess.Popen | None = None
_start_lock = asyncio.Lock()
_fail = {"until": 0.0, "error": ""}


def installed() -> bool:
    return BIN.exists()


async def is_up() -> bool:
    try:
        async with httpx.AsyncClient(timeout=1.5) as c:
            r = await c.get(f"{BASE}/api/version")
            return r.status_code == 200
    except httpx.HTTPError:
        return False


def _daemon_env() -> dict:
    """Settings the daemon is started with. Changing them requires a daemon restart."""
    return {
        "OLLAMA_HOST": f"127.0.0.1:{OLLAMA_PORT}",
        "OLLAMA_MODELS": str(OLLAMA_MODELS),
        "OLLAMA_KEEP_ALIVE": "-1",  # deployed models stay loaded until stopped from the panel
        "OLLAMA_CONTEXT_LENGTH": settings.load()["ollama_context_length"] or "8192",
    }


async def ensure_running(force: bool = False, restart_if_changed: bool = False) -> None:
    global _proc
    async with _start_lock:
        wanted = _daemon_env()
        if await is_up():
            current = None
            try:
                current = json.loads(SIG_FILE.read_text())
            except (OSError, ValueError):
                pass
            if not restart_if_changed or current == wanted:
                return
            await asyncio.to_thread(stop)  # restart so new settings (context length…) apply
        if not installed():
            raise RuntimeError("Ollama is not installed. Install it on the Installation tab first.")
        if not force and time.time() < _fail["until"]:
            raise RuntimeError(_fail["error"])
        env = subprocess_env(wanted)
        SIG_FILE.write_text(json.dumps(wanted))
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        kw = {"start_new_session": True} if os.name != "nt" else {}
        with open(LOG_FILE, "ab") as logf:
            _proc = subprocess.Popen([str(BIN), "serve"], env=env, stdout=logf, stderr=subprocess.STDOUT,
                                     stdin=subprocess.DEVNULL, **kw)
        PID_FILE.write_text(str(_proc.pid))
        for _ in range(60):
            await asyncio.sleep(0.5)
            if _proc.poll() is not None:
                break
            if await is_up():
                _fail["until"] = 0
                return
        msg = f"Ollama failed to start (see {LOG_FILE})"
        _fail.update(until=time.time() + 60, error=msg)
        raise RuntimeError(msg)


def stop() -> None:
    """Stop the daemon we started (blocking; call via asyncio.to_thread)."""
    global _proc
    pid = None
    if _proc is not None and _proc.poll() is None:
        pid = _proc.pid
    elif PID_FILE.exists():
        try:
            pid = int(PID_FILE.read_text().strip())
        except ValueError:
            pid = None
    if pid:
        for sig in (signal.SIGTERM, getattr(signal, "SIGKILL", signal.SIGTERM)):
            try:
                if hasattr(os, "killpg"):
                    os.killpg(pid, sig)
                else:
                    os.kill(pid, sig)
            except (ProcessLookupError, PermissionError, OSError):
                break
            deadline = time.time() + 5
            while time.time() < deadline and _alive(pid):
                time.sleep(0.25)
            if not _alive(pid):
                break
    _proc = None
    PID_FILE.unlink(missing_ok=True)


def _alive(pid: int) -> bool:
    if _proc is not None and _proc.pid == pid:
        return _proc.poll() is None
    if os.name == "nt":
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


async def list_models() -> dict:
    if not installed():
        return {"installed": False, "running": False, "models": []}
    try:
        await ensure_running()
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.get(f"{BASE}/api/tags")
            r.raise_for_status()
            models = r.json().get("models") or []
        return {"installed": True, "running": True, "models": [
            {"name": m.get("name") or m.get("model"), "size": m.get("size"),
             "modified_at": m.get("modified_at"), "details": m.get("details") or {}}
            for m in models]}
    except Exception as e:  # noqa: BLE001
        return {"installed": True, "running": False, "error": str(e), "models": []}


async def delete_model(name: str) -> None:
    await ensure_running(force=True)
    async with httpx.AsyncClient(timeout=60) as c:
        r = await c.request("DELETE", f"{BASE}/api/delete", json={"model": name, "name": name})
        if r.status_code >= 400:
            raise RuntimeError(f"Ollama could not delete {name}: {r.text[:300]}")


async def pull(job: Job, name: str) -> None:
    await ensure_running(force=True)
    job.log(f"Pulling {name} with Ollama (models stored in {OLLAMA_MODELS})")
    layers: dict[str, tuple[int, int]] = {}
    last_status = None
    last_t, last_done, speed = time.time(), 0, 0.0
    async with httpx.AsyncClient(timeout=httpx.Timeout(None, connect=10)) as c:
        async with c.stream("POST", f"{BASE}/api/pull", json={"model": name, "name": name, "stream": True}) as r:
            if r.status_code >= 400:
                body = (await r.aread()).decode(errors="replace")
                raise RuntimeError(f"Ollama returned {r.status_code}: {body[:300]}")
            async for line in r.aiter_lines():
                if not line.strip():
                    continue
                d = json.loads(line)
                if d.get("error"):
                    raise RuntimeError(d["error"])
                status = d.get("status", "")
                digest = d.get("digest")
                if digest and d.get("total"):
                    if digest not in layers:
                        job.log(status)
                    layers[digest] = (int(d.get("completed") or 0), int(d["total"]))
                    done = sum(a for a, _ in layers.values())
                    total = sum(b for _, b in layers.values())
                    now = time.time()
                    if now - last_t >= 1:
                        inst = (done - last_done) / (now - last_t)
                        speed = inst if speed == 0 else speed * 0.7 + inst * 0.3
                        last_t, last_done = now, done
                    job.progress = {"done": done, "total": total, "speed": max(speed, 0),
                                    "eta": (total - done) / speed if speed > 0 else None}
                    job.live = status
                elif status != last_status:
                    job.log(status)
                last_status = status
    if last_status != "success":
        raise RuntimeError("Pull ended without success")


async def load(name: str) -> None:
    """Load a model into VRAM and keep it there (used by Ollama deployments)."""
    await ensure_running(force=True, restart_if_changed=True)
    async with httpx.AsyncClient(timeout=httpx.Timeout(900, connect=10)) as c:
        r = await c.post(f"{BASE}/api/generate", json={"model": name, "keep_alive": -1})
        if r.status_code >= 400:
            raise RuntimeError(f"Ollama could not load {name}: {r.text[:300]}")


async def unload(name: str) -> None:
    if not await is_up():
        return
    async with httpx.AsyncClient(timeout=60) as c:
        await c.post(f"{BASE}/api/generate", json={"model": name, "keep_alive": 0})


async def loaded_models() -> list[str]:
    try:
        async with httpx.AsyncClient(timeout=5) as c:
            r = await c.get(f"{BASE}/api/ps")
            return [m.get("name") or m.get("model") for m in (r.json().get("models") or [])]
    except (httpx.HTTPError, ValueError):
        return []


async def has_model(name: str) -> bool:
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.post(f"{BASE}/api/show", json={"model": name, "name": name})
            return r.status_code == 200
    except httpx.HTTPError:
        return False


async def import_gguf(name: str, gguf_path: str, log_path: str | Path, log: Callable[[str], None]) -> None:
    """Import a downloaded GGUF into Ollama (`ollama create`). This copies the file into Ollama's store."""
    await ensure_running(force=True, restart_if_changed=True)
    if await has_model(name):
        log(f"'{name}' was already imported into Ollama; reusing it.")
        return
    mf_dir = STATE / "ollama-modelfiles"
    mf_dir.mkdir(parents=True, exist_ok=True)
    modelfile = mf_dir / f"{name}.Modelfile"
    modelfile.write_text(f"FROM {gguf_path}\n", encoding="utf-8")
    log(f"Importing {gguf_path} into Ollama as '{name}' (copies the file; can take a few minutes)…")
    env = subprocess_env({"OLLAMA_HOST": f"127.0.0.1:{OLLAMA_PORT}"})
    with open(log_path, "ab") as logf:
        proc = await asyncio.create_subprocess_exec(str(BIN), "create", name, "-f", str(modelfile), env=env,
                                                    stdout=logf, stderr=asyncio.subprocess.STDOUT,
                                                    stdin=asyncio.subprocess.DEVNULL)
        try:
            rc = await proc.wait()
        except asyncio.CancelledError:
            proc.kill()
            raise
    if rc != 0:
        raise RuntimeError(f"`ollama create` failed (exit code {rc}). This model's architecture may not be "
                           "supported by Ollama yet: serve the GGUF with llama.cpp instead.")
    log("Import finished.")


async def capabilities(name: str) -> list[str]:
    """What an Ollama model can do, e.g. ['completion', 'vision'] (empty if unknown)."""
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.post(f"{BASE}/api/show", json={"model": name, "name": name})
            if r.status_code == 200:
                return list(r.json().get("capabilities") or [])
    except (httpx.HTTPError, ValueError):
        pass
    return []
