"""Deployments (Phase 3): start/stop model servers, watch their health, route gateway traffic to them.

A deployment = one model served by one engine under a "served name" (the `model` field clients send).
Process engines (vLLM, llama.cpp, TabbyAPI) run as their own process on an internal port (9001+);
Ollama models are loaded into the shared Ollama daemon. Engine processes run in their own session,
so they keep serving if the panel restarts; the panel re-attaches to them on startup.
"""
from __future__ import annotations

import asyncio
import copy
import json
import os
import re
import shlex
import signal
import socket
import subprocess
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx

from . import catalog, db, downloads, failures, ollama_daemon, system
from .engines import ENGINES
from .errors import ConflictError, NotFoundError, UserError
from .jobs import clean_line
from .settings import DEPLOY_LOGS, OLLAMA_MODELS as OLLAMA_MODELS_DIR, OLLAMA_PORT, STATE, subprocess_env

ACTIVE = ("starting", "ready", "stopping")
PORT_RANGE = range(9001, 9100)
GB = 1024 ** 3
_NAME_RE = re.compile(r"^[A-Za-z0-9][\w.\-:/]{0,127}$")
_ERR_RE = re.compile(r"(error|exception|out of memory|traceback|failed|cannot|unable)", re.I)

FIELDS = ("id", "engine", "source_kind", "source_id", "served_name", "title", "model_path", "options", "port",
          "status", "pid", "created", "started", "ready", "stopped", "exit_code", "error", "command", "restarts",
          "vision")


def ollama_name(dep: Deployment) -> str:
    """Model name inside the Ollama daemon: the pulled name, or the name a downloaded GGUF was imported as."""
    return (dep.options or {}).get("ollama_name") or dep.source_id


def _same_ollama_model(a: str, b: str) -> bool:
    norm = lambda n: n if ":" in n.split("/")[-1] else f"{n}:latest"  # noqa: E731
    return norm(a) == norm(b)


class Deployment:
    def __init__(self, **kw: object) -> None:
        for f in FIELDS:
            setattr(self, f, kw.get(f))
        self.options = self.options or {}
        self.restarts = self.restarts or 0
        self._proc: subprocess.Popen | None = None
        self._task: asyncio.Task | None = None

    @property
    def log_path(self) -> Path:
        return DEPLOY_LOGS / f"{self.id}.log"

    def to_dict(self) -> dict:
        d = {f: getattr(self, f) for f in FIELDS}
        now = time.time()
        d["uptime"] = now - self.ready if self.status == "ready" and self.ready else None
        d["starting_for"] = now - self.started if self.status == "starting" and self.started else None
        d["engine_title"] = ENGINES[self.engine].title if self.engine in ENGINES else self.engine
        return d


# ---------------------------------------------------------------- sources (what can be served)
def _gguf_files(m: dict, d: Path) -> list[str]:
    files = m.get("files") or [str(p.relative_to(d)).replace("\\", "/") for p in d.rglob("*.gguf")]
    return sorted(f for f in files if f.lower().endswith(".gguf"))


def _model_path(m: dict, d: Path) -> str | None:
    if m.get("format") == "gguf":
        main = [f for f in _gguf_files(m, d) if "mmproj" not in f.lower()]
        return str(d / main[0]) if main else None  # split GGUF: llama.cpp loads the rest from part 1
    if m.get("subdir"):
        return str(d / m["subdir"])
    return str(d)


def _default_name(m: dict) -> str:
    base = re.sub(r"[-_.]?gguf$", "", m.get("title") or m["id"], flags=re.I)
    label = m.get("label") or ""
    if m.get("format") == "gguf" and label:
        base = label if len(label) > 14 else f"{base}-{label}"
    if m.get("subdir"):
        base = f"{base}-{m['subdir']}"
    return re.sub(r"[^\w.\-:/]+", "-", base).strip("-")[:100] or m["id"][:100]


async def list_sources() -> dict:
    gpu = system.gpu_info()
    local = await asyncio.to_thread(downloads.list_local)
    mmproj: dict[str, list[dict]] = {}
    out: list[dict] = []
    for m in local:
        if m.get("status") != "complete":
            continue
        d = Path(m["path"])
        if "mmproj" in (m.get("variant_id") or "").lower():
            files = _gguf_files(m, d)
            if files:
                mmproj.setdefault(m.get("repo") or "", []).append({"path": str(d / files[0]), "label": m.get("label") or files[0]})
            continue
        path = _model_path(m, d)
        if not path:
            continue
        engines = list(m.get("engines") or catalog.FORMAT_ENGINES.get(m.get("format"), []))
        ollama_copy = None
        if m.get("format") == "gguf" and "ollama" in engines:
            parts = [f for f in _gguf_files(m, d) if "mmproj" not in f.lower()]
            if len(parts) > 1:
                engines.remove("ollama")  # Ollama cannot load split (multi-file) GGUFs
            else:
                ollama_copy = m.get("disk_bytes")
        so = copy.deepcopy(m.get("serve_options") or [])
        if not so and m.get("disk_bytes"):
            so = [{"label": "As downloaded", "bytes": m["disk_bytes"]}]
        for o in so:
            o["fit"] = catalog.fit(o.get("bytes"), gpu)
        out.append({
            "key": f"local:{m['id']}", "kind": "local", "id": m["id"], "title": m.get("title") or m["id"],
            "label": m.get("label"), "repo": m.get("repo"), "format": m.get("format"),
            "engines": engines, "ollama_copy_bytes": ollama_copy,
            "path": path, "size": m.get("disk_bytes"), "params": m.get("params"),
            "architecture": m.get("architecture"), "serve_options": so, "served_name": _default_name(m),
            "vision": m.get("vision"),
        })
    for s in out:
        s["mmproj"] = mmproj.get(s.get("repo") or "", []) if s["format"] == "gguf" else []
        if s["format"] == "gguf":
            s["vision"] = bool(s["mmproj"])  # GGUF sees images only with a downloaded mmproj file
        elif s["vision"] is None:  # downloaded before vision detection existed: guess from the architecture
            arch = (s.get("architecture") or "") + " " + (s.get("repo") or "")
            s["vision"] = bool(re.search(r"VL|Vision|ConditionalGeneration|Llava|Gemma3|Pixtral|Mllama", arch))
    if ollama_daemon.installed():
        ol = await ollama_daemon.list_models()
        caps = await asyncio.gather(*(ollama_daemon.capabilities(om["name"]) for om in ol.get("models", [])))
        for om, cap in zip(ol.get("models", []), caps):
            name = om["name"]
            details = om.get("details") or {}
            out.append({
                "key": f"ollama:{name}", "kind": "ollama", "id": name, "title": name,
                "label": " ".join(filter(None, [details.get("parameter_size"), details.get("quantization_level")])),
                "repo": None, "format": "ollama", "engines": ["ollama"], "path": None, "size": om.get("size"),
                "params": None, "architecture": details.get("family"), "mmproj": [],
                "serve_options": [{"label": "As pulled", "bytes": om.get("size"), "fit": catalog.fit(om.get("size"), gpu)}],
                "served_name": name, "vision": "vision" in cap,
            })
    for s in out:
        s["suggested"] = {e: ENGINES[e].suggest(s, gpu) for e in s["engines"] if e in ENGINES}
    return {
        "sources": out,
        "gpu": gpu,
        "engines": {n: {"title": e.title, "installed": e.installed(), "options": e.options, "note": e.note}
                    for n, e in ENGINES.items()},
    }


# ---------------------------------------------------------------- process helpers
def _pid_alive(pid: int | None) -> bool:
    if not pid or os.name == "nt":
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:  # a zombie counts as dead
        with open(f"/proc/{pid}/stat") as f:
            return f.read().split(") ")[-1][:1] != "Z"
    except OSError:
        return True


def _pid_matches(pid: int | None, cmd: list | None) -> bool:
    if not _pid_alive(pid) or not cmd:
        return False
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            line = f.read().replace(b"\0", b" ").decode(errors="replace")
    except OSError:
        return False
    return Path(cmd[0]).name in line or (len(cmd) > 1 and Path(cmd[1]).name in line)


def _signal_group(pid: int, sig: int) -> None:
    try:
        if hasattr(os, "killpg"):
            os.killpg(pid, sig)
        else:
            os.kill(pid, sig)
    except OSError:
        pass


class DeploymentManager:
    def __init__(self) -> None:
        self.deps: dict[str, Deployment] = {}

    # ------------------------------------------------------------ persistence
    def _save(self, dep: Deployment) -> None:
        data = json.dumps({f: getattr(dep, f) for f in FIELDS})
        db.execute("INSERT OR REPLACE INTO deployments (id, data, created) VALUES (?,?,?)", (dep.id, data, dep.created))

    async def init(self) -> None:
        for row in db.query("SELECT data FROM deployments ORDER BY created"):
            try:
                dep = Deployment(**json.loads(row["data"]))
            except (ValueError, TypeError):
                continue
            self.deps[dep.id] = dep
            if dep.status not in ACTIVE:
                continue
            eng = ENGINES.get(dep.engine)
            if eng and eng.process and _pid_matches(dep.pid, dep.command):
                if dep.status == "stopping":
                    await asyncio.to_thread(self._kill_sync, dep)
                    self._mark_stopped(dep)
                else:
                    self._log(dep, "Panel restarted: re-attached to the running server.")
                    dep._task = asyncio.create_task(self._watch(dep))
            elif eng and not eng.process and any(_same_ollama_model(ollama_name(dep), n)
                                                 for n in await ollama_daemon.loaded_models()):
                dep.status = "ready"
                dep._task = asyncio.create_task(self._watch(dep))
            else:
                self._mark_stopped(dep, "Stopped because the panel or pod restarted. Press Restart to start it again.")

    async def shutdown(self) -> None:
        for dep in self.deps.values():  # engines keep running; only stop watching them
            if dep._task:
                dep._task.cancel()

    # ------------------------------------------------------------ queries
    def list(self) -> list[dict]:
        return [d.to_dict() for d in sorted(self.deps.values(), key=lambda d: d.created or 0, reverse=True)]

    def get(self, dep_id: str) -> Deployment:
        dep = self.deps.get(dep_id)
        if not dep:
            raise NotFoundError("Deployment not found")
        return dep

    def ready(self) -> list[Deployment]:
        return [d for d in self.deps.values() if d.status == "ready"]

    def active_for_engine(self, engine: str) -> list[Deployment]:
        return [d for d in self.deps.values() if d.engine == engine and d.status in ACTIVE]

    def active_for_model(self, local_id: str) -> list[Deployment]:
        return [d for d in self.deps.values() if d.source_kind == "local" and d.source_id == local_id and d.status in ACTIVE]

    def route(self, name: str | None) -> Deployment | None:
        ready = self.ready()
        if name:
            for d in ready:
                if d.served_name == name:
                    return d
            return None
        return ready[0] if len(ready) == 1 else None

    def upstream(self, dep: Deployment) -> tuple[str, str]:
        return ENGINES[dep.engine].upstream(dep)

    # ------------------------------------------------------------ lifecycle
    async def create(self, source_key: str, engine: str, served_name: str, options: dict) -> dict:
        eng = ENGINES.get(engine)
        if not eng:
            raise NotFoundError(f"Unknown engine: {engine}")
        if not eng.installed():
            raise UserError(f"{eng.title} is not installed. Install it on the Installation tab first.")
        data = await list_sources()
        source = next((s for s in data["sources"] if s["key"] == source_key), None)
        if not source:
            raise NotFoundError("Model not found among completed downloads")
        if engine not in source["engines"]:
            raise UserError(f"{eng.title} cannot serve {source['format']} models")
        name = (served_name or source["served_name"]).strip()
        self._check_name(name)
        opts = eng.validate(options or {}, source)
        if engine == "ollama" and source["kind"] == "local":
            need = int(source.get("ollama_copy_bytes") or 0)
            free = system.disk_usage(OLLAMA_MODELS_DIR)["free"]
            if need + GB > free:
                raise UserError(f"Importing into Ollama copies the file: needs ≈{need / GB:.1f} GB free, "
                                f"only {free / GB:.1f} GB left. Serve it with llama.cpp instead (no copy).")
            slug = re.sub(r"[^a-z0-9._-]+", "-", name.lower()).strip("-._")[:60] or "model"
            opts.update(import_from=source["path"], ollama_name=f"illm-{slug}")
        dep = Deployment(id=uuid.uuid4().hex[:8], engine=engine, source_kind=source["kind"], source_id=source["id"],
                         served_name=name, title=f"{source['title']}" + (f" · {source['label']}" if source.get("label") else ""),
                         model_path=source.get("path"), options=opts, status="stopped", created=time.time(),
                         vision=bool(opts.get("mmproj")) if engine == "llamacpp"
                         else bool(source.get("vision")) and not opts.get("import_from")
                         and str(opts.get("images_per_prompt", "")) != "0")
        if engine == "vllm" and not source.get("vision"):
            dep.options["images_per_prompt"] = ""  # the flag is an error on text-only models
        self._precheck(dep)
        self.deps[dep.id] = dep
        await self._launch(dep)
        return dep.to_dict()

    async def restart(self, dep_id: str) -> dict:
        dep = self.get(dep_id)
        if dep.status in ACTIVE:
            await self.stop(dep_id)
        eng = ENGINES[dep.engine]
        if not eng.installed():
            raise UserError(f"{eng.title} is not installed anymore.")
        if dep.model_path and not Path(dep.model_path).exists():
            raise UserError("The model files are gone (deleted?). Remove this deployment.")
        self._check_name(dep.served_name, exclude=dep.id)
        self._precheck(dep)
        if dep.engine == "ollama" and dep.source_kind == "local" and not dep.options.get("import_from"):
            # deployments created before GGUF import existed: fill in the import settings
            slug = re.sub(r"[^a-z0-9._-]+", "-", dep.served_name.lower()).strip("-._")[:60] or "model"
            dep.options = {**dep.options, "import_from": dep.model_path, "ollama_name": f"illm-{slug}"}
        dep.restarts += 1
        await self._launch(dep)
        return dep.to_dict()

    async def stop(self, dep_id: str) -> dict:
        dep = self.get(dep_id)
        if dep.status not in ACTIVE:
            return dep.to_dict()
        dep.status = "stopping"
        self._save(dep)
        if dep._task:
            dep._task.cancel()
        if ENGINES[dep.engine].process:
            self._log(dep, "Stopping…")
            await asyncio.to_thread(self._kill_sync, dep)
        else:
            try:
                await ollama_daemon.unload(ollama_name(dep))
            except Exception:  # noqa: BLE001
                pass
        self._mark_stopped(dep)
        return dep.to_dict()

    async def remove(self, dep_id: str) -> None:
        dep = self.get(dep_id)
        if dep.status in ACTIVE:
            raise ConflictError("Stop the deployment before removing it")
        if dep.engine == "ollama" and dep.options.get("import_from"):
            still_used = any(d.id != dep.id and ollama_name(d) == ollama_name(dep) for d in self.deps.values())
            if not still_used:
                try:
                    await ollama_daemon.delete_model(ollama_name(dep))  # frees the imported copy
                except Exception:  # noqa: BLE001
                    pass
        db.execute("DELETE FROM deployments WHERE id=?", (dep.id,))
        self.deps.pop(dep.id, None)
        for p in (dep.log_path, STATE / "tabby-configs" / f"{dep.id}.yml"):
            try:
                p.unlink()
            except OSError:
                pass

    # ------------------------------------------------------------ internals
    def _check_name(self, name: str, exclude: str | None = None) -> None:
        if not _NAME_RE.match(name or ""):
            raise UserError("Served name may contain letters, digits and . _ - : / (max 128 chars)")
        for d in self.deps.values():
            if d.id != exclude and d.served_name == name and d.status in ACTIVE:
                raise ConflictError(f"'{name}' is already being served; pick another served name")

    def _precheck(self, dep: Deployment) -> None:
        if dep.engine != "vllm":
            return
        gpus = system.gpu_info().get("gpus") or []
        if not gpus:
            raise UserError("No NVIDIA GPU detected; vLLM needs a GPU.")
        tp = int(dep.options.get("tensor_parallel_size") or 1)
        if tp > len(gpus):
            raise UserError(f"'GPUs to split across' is {tp} but this pod has {len(gpus)} GPU(s).")
        util = float(dep.options.get("gpu_memory_utilization") or 0.9)
        for g in gpus[:tp]:
            total, free = g["mem_total"], g["mem_total"] - g["mem_used"]
            if util * total > free + 0.5 * GB:
                suggestion = max(0.1, free / total - 0.03)
                raise UserError(
                    f"GPU {g['index']} has {free / GB:.1f} GB free of {total / GB:.1f} GB, but vLLM would reserve "
                    f"{util:.0%} ({util * total / GB:.1f} GB). Lower 'GPU memory to use' to {suggestion:.2f} or stop other models.")

    def _free_port(self) -> int:
        used = {d.port for d in self.deps.values() if d.status in ACTIVE}
        for p in PORT_RANGE:
            if p in used:
                continue
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                try:
                    s.bind(("127.0.0.1", p))
                    return p
                except OSError:
                    continue
        raise UserError("No free internal port (9001–9099)")

    def _log(self, dep: Deployment, msg: str) -> None:
        dep.log_path.parent.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        with open(dep.log_path, "a", encoding="utf-8") as f:
            f.write(f"[panel {stamp}] {msg}\n")

    def _mark_stopped(self, dep: Deployment, error: str | None = None) -> None:
        dep.status = "stopped"
        dep.stopped = time.time()
        dep.pid = None
        if error:
            dep.error = error
        self._save(dep)

    async def _launch(self, dep: Deployment) -> None:
        eng = ENGINES[dep.engine]
        dep.status, dep.started, dep.ready, dep.stopped = "starting", time.time(), None, None
        dep.exit_code, dep.error, dep._proc = None, None, None
        if eng.process:
            dep.port = self._free_port()
            cmd, env_extra, cwd = eng.command(dep, dep.port)
            dep.command = cmd
            self._log(dep, f"===== Starting {eng.title} on internal port {dep.port} as '{dep.served_name}'")
            self._log(dep, "$ " + " ".join(shlex.quote(c) for c in cmd))
            kw = {"start_new_session": True} if os.name != "nt" else {}
            try:
                with open(dep.log_path, "ab") as logf:
                    dep._proc = subprocess.Popen(cmd, env=subprocess_env(env_extra), cwd=cwd, stdout=logf,
                                                 stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, **kw)
            except OSError as e:
                dep.status, dep.error = "failed", f"Could not start {eng.title}: {e}"
                self._save(dep)
                raise UserError(dep.error) from e
            dep.pid = dep._proc.pid
        else:
            dep.port, dep.command, dep.pid = OLLAMA_PORT, ["ollama", "load", ollama_name(dep)], None
            self._log(dep, f"===== Serving '{ollama_name(dep)}' with the Ollama daemon as '{dep.served_name}'")
        self._save(dep)
        dep._task = asyncio.create_task(self._watch(dep))

    def _exit_code(self, dep: Deployment) -> int | None:
        if dep._proc is not None:
            return dep._proc.poll()
        return None if _pid_alive(dep.pid) else -1

    async def _healthy(self, dep: Deployment) -> bool:
        base, _ = self.upstream(dep)
        async with httpx.AsyncClient(timeout=3) as c:
            for path in ENGINES[dep.engine].health_paths:
                try:
                    if (await c.get(base + path)).status_code == 200:
                        return True
                except httpx.HTTPError:
                    pass
        return False

    def _error_hint(self, dep: Deployment) -> str | None:
        try:
            with open(dep.log_path, "rb") as f:
                f.seek(max(0, f.seek(0, 2) - 65536))
                lines = [clean_line(l) for l in f.read().decode(errors="replace").splitlines()]
        except OSError:
            return None
        hits = [l for l in lines if _ERR_RE.search(l) and not l.startswith("[panel")]
        last = hits[-1][-300:] if hits else None
        reason = failures.explain(lines[-400:])
        if reason and last:
            return f"{reason} Last error: {last}"
        return reason or last

    async def _watch(self, dep: Deployment) -> None:
        eng = ENGINES[dep.engine]
        try:
            if not eng.process:
                if dep.status == "starting":
                    try:
                        if dep.options.get("import_from"):
                            await ollama_daemon.import_gguf(ollama_name(dep), dep.options["import_from"],
                                                            dep.log_path, lambda msg: self._log(dep, msg))
                        self._log(dep, f"Loading '{ollama_name(dep)}' into GPU memory…")
                        await ollama_daemon.load(ollama_name(dep))
                    except asyncio.CancelledError:
                        raise
                    except Exception as e:  # noqa: BLE001
                        dep.status, dep.error = "failed", str(e)
                        self._log(dep, f"Failed: {e}")
                        self._save(dep)
                        return
                    if dep.status != "starting":
                        return
                    dep.status, dep.ready = "ready", time.time()
                    self._log(dep, "Ready")
                    self._save(dep)
                while dep.status == "ready":
                    await asyncio.sleep(10)
                    if dep.status == "ready" and not await ollama_daemon.is_up():
                        dep.status, dep.error = "crashed", "The Ollama daemon stopped"
                        self._save(dep)
                return

            deadline = (dep.started or time.time()) + eng.start_timeout
            while dep.status == "starting":
                code = self._exit_code(dep)
                if code is not None:
                    dep.status, dep.exit_code = "failed", code
                    dep.error = self._error_hint(dep) or f"{eng.title} exited with code {code}"
                    dep.pid = None
                    self._save(dep)
                    return
                if await self._healthy(dep):
                    if dep.status != "starting":
                        return
                    dep.status, dep.ready = "ready", time.time()
                    self._log(dep, f"Ready after {dep.ready - dep.started:.0f}s")
                    self._save(dep)
                    break
                if time.time() > deadline:
                    dep.error = f"Not ready after {eng.start_timeout // 60} minutes; stopped it. See the log."
                    await asyncio.to_thread(self._kill_sync, dep)
                    dep.status, dep.pid = "failed", None
                    self._save(dep)
                    return
                await asyncio.sleep(2)
            while dep.status == "ready":
                await asyncio.sleep(5)
                code = self._exit_code(dep)
                if code is not None and dep.status == "ready":
                    dep.status, dep.exit_code, dep.pid = "crashed", code, None
                    dep.error = self._error_hint(dep) or f"{eng.title} exited with code {code}"
                    self._log(dep, f"Server exited unexpectedly (code {code})")
                    self._save(dep)
        except asyncio.CancelledError:
            pass

    def _kill_sync(self, dep: Deployment) -> None:
        pid = dep.pid
        if not pid:
            return
        for sig, wait in ((signal.SIGTERM, 20), (getattr(signal, "SIGKILL", signal.SIGTERM), 5)):
            _signal_group(pid, sig)
            deadline = time.time() + wait
            while time.time() < deadline:
                if dep._proc is not None:
                    if dep._proc.poll() is not None:
                        return
                elif not _pid_alive(pid):
                    return
                time.sleep(0.25)

    # ------------------------------------------------------------ logs
    def read_log(self, dep_id: str, offset: int | None = None) -> dict:
        dep = self.get(dep_id)
        path = dep.log_path
        size = path.stat().st_size if path.exists() else 0
        if offset is None or offset > size:
            start = max(0, size - 200_000)
        else:
            start = offset
        data = b""
        if size > start:
            with open(path, "rb") as f:
                f.seek(start)
                data = f.read(min(size - start, 512_000))
        consumed = 0
        if offset is None and start > 0:  # drop the partial first line of a tail read
            nl = data.find(b"\n")
            consumed = nl + 1 if nl >= 0 else 0
            data = data[consumed:]
        last_nl = data.rfind(b"\n")
        complete, rest = (data[:last_nl + 1], data[last_nl + 1:]) if last_nl >= 0 else (b"", data)
        text = complete.decode("utf-8", "replace")
        lines = [clean_line(l) for l in text.split("\n")[:-1]] if text else []
        return {"offset": start, "next": start + consumed + len(complete), "lines": lines,
                "live": clean_line(rest.decode("utf-8", "replace"))[-300:], "truncated": start > 0 and offset is None,
                "status": dep.status}


manager = DeploymentManager()
