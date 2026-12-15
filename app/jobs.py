"""Background jobs (engine installs, model downloads, Ollama pulls) with live, persisted logs."""
from __future__ import annotations

import asyncio
import codecs
import json
import os
import re
import signal
import time
import uuid
from pathlib import Path
from typing import Awaitable, Callable

from . import db
from .settings import JOB_LOGS

_ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[=>]")
MAX_LINES = 4000
ACTIVE = ("queued", "running")


def clean_line(raw: str) -> str:
    """Strip ANSI codes and keep only the last state of carriage-return progress lines."""
    if "\r" in raw:
        parts = [p for p in raw.split("\r") if p.strip()]
        raw = parts[-1] if parts else ""
    return _ANSI.sub("", raw).rstrip()


class Job:
    def __init__(self, kind: str, target: str, title: str, meta: dict | None = None) -> None:
        self.id = uuid.uuid4().hex[:12]
        self.kind = kind
        self.target = target
        self.title = title
        self.meta = dict(meta or {})
        self.status = "queued"
        self.created = time.time()
        self.started: float | None = None
        self.ended: float | None = None
        self.exit_code: int | None = None
        self.error: str | None = None
        self.progress: dict | None = None
        self.live = ""  # current in-place progress line (\r updates)
        self.lines: list[str] = []
        self.base = 0  # absolute index of self.lines[0]
        self.cancel_requested = False
        self.log_path = JOB_LOGS / f"{self.id}.log"
        self.on_done: list[Callable] = []
        self._fh = None
        self._proc: asyncio.subprocess.Process | None = None
        self._task: asyncio.Task | None = None

    @property
    def active(self) -> bool:
        return self.status in ACTIVE

    def log(self, text: str) -> None:
        for raw in str(text).split("\n"):
            line = clean_line(raw)
            self.lines.append(line)
            if self._fh:
                try:
                    self._fh.write(line + "\n")
                    self._fh.flush()
                except OSError:
                    pass
        overflow = len(self.lines) - MAX_LINES
        if overflow > 0:
            del self.lines[:overflow]
            self.base += overflow

    def read(self, offset: int | None = None, tail: int | None = None) -> dict:
        end = self.base + len(self.lines)
        if tail is not None:
            offset = max(self.base, end - tail)
        offset = self.base if offset is None else offset
        truncated = offset < self.base
        offset = max(offset, self.base)
        return {"offset": offset, "next": end, "lines": self.lines[offset - self.base:],
                "live": self.live, "truncated": truncated, "status": self.status}

    def to_dict(self) -> dict:
        return {
            "id": self.id, "kind": self.kind, "target": self.target, "title": self.title,
            "status": self.status, "created": self.created, "started": self.started,
            "ended": self.ended, "exit_code": self.exit_code, "error": self.error,
            "progress": self.progress, "meta": self.meta, "live": self.live,
            "elapsed": ((self.ended or time.time()) - self.started) if self.started else 0,
        }


def _row(r: dict) -> dict:
    d = dict(r)
    try:
        d["meta"] = json.loads(d.get("meta") or "{}")
    except ValueError:
        d["meta"] = {}
    d["progress"] = None
    d["live"] = ""
    d["elapsed"] = (d["ended"] - d["started"]) if d.get("ended") and d.get("started") else 0
    d.pop("log_path", None)
    return d


def _signal(pid: int, sig: int) -> None:
    try:
        if hasattr(os, "killpg"):
            os.killpg(pid, sig)  # whole process group: kills compilers / pip children too
        else:
            os.kill(pid, sig)
    except (ProcessLookupError, PermissionError, OSError):
        pass


async def run_process(job: Job, cmd: list, env: dict | None = None, cwd: str | Path | None = None, check: bool = True) -> int:
    """Run a command, streaming its output into the job log."""
    cmd = [str(c) for c in cmd]
    job.log("$ " + " ".join(cmd))
    kw = {"start_new_session": True} if os.name != "nt" else {}
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        stdin=asyncio.subprocess.DEVNULL, env=env, cwd=str(cwd) if cwd else None, **kw)
    job._proc = proc
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    buf = ""
    try:
        while True:
            chunk = await proc.stdout.read(8192)
            if not chunk:
                break
            buf += decoder.decode(chunk)
            if "\n" in buf:
                *complete, buf = buf.split("\n")
                for raw in complete:
                    job.log(raw)
            if len(buf) > 65536:
                buf = buf[-8192:]
            job.live = clean_line(buf)[-300:]
        buf += decoder.decode(b"", final=True)
        if buf.strip():
            job.log(buf)
        rc = await proc.wait()
    finally:
        job._proc = None
        job.live = ""
    job.exit_code = rc
    if job.cancel_requested:
        raise RuntimeError("cancelled")
    if check and rc != 0:
        raise RuntimeError(f"Command failed with exit code {rc}")
    return rc


class JobManager:
    def __init__(self) -> None:
        self.jobs: dict[str, Job] = {}

    def init(self) -> None:
        db.execute("UPDATE jobs SET status='interrupted', ended=? WHERE status IN ('queued','running')",
                   (time.time(),))

    def create(self, kind: str, target: str, title: str, meta: dict | None = None) -> Job:
        job = Job(kind, target, title, meta)
        job.log_path.parent.mkdir(parents=True, exist_ok=True)
        job._fh = open(job.log_path, "a", encoding="utf-8")
        self.jobs[job.id] = job
        db.execute(
            "INSERT INTO jobs (id, kind, target, title, status, created, log_path, meta) VALUES (?,?,?,?,?,?,?,?)",
            (job.id, kind, target, title, job.status, job.created, str(job.log_path), json.dumps(job.meta)))
        self._prune()
        return job

    def _save(self, job: Job) -> None:
        db.execute("UPDATE jobs SET status=?, started=?, ended=?, exit_code=?, error=?, meta=? WHERE id=?",
                   (job.status, job.started, job.ended, job.exit_code, job.error, json.dumps(job.meta), job.id))

    def _prune(self, keep: int = 200) -> None:
        done = sorted((j for j in list(self.jobs.values()) if not j.active), key=lambda j: j.created)
        for j in done[:-keep]:
            self.jobs.pop(j.id, None)

    def run(self, job: Job, fn: Callable[[Job], Awaitable], on_done: list[Callable] | None = None) -> Job:
        if on_done:
            job.on_done.extend(on_done)

        async def wrapper() -> None:
            job.status = "running"
            job.started = time.time()
            self._save(job)
            try:
                await fn(job)
                job.status = "cancelled" if job.cancel_requested else "succeeded"
            except asyncio.CancelledError:
                job.status = "cancelled"
            except Exception as e:  # noqa: BLE001 - every failure must end up in the job log
                if job.cancel_requested:
                    job.status = "cancelled"
                else:
                    job.status = "failed"
                    job.error = str(e) or type(e).__name__
                    job.log(f"ERROR: {job.error}")
            finally:
                job.ended = time.time()
                job.live = ""
                job.log(f"--- {job.status} after {job.ended - (job.started or job.ended):.0f}s ---")
                for cb in job.on_done:
                    try:
                        r = cb(job)
                        if asyncio.iscoroutine(r):
                            await r
                    except Exception as e:  # noqa: BLE001
                        job.log(f"(post-step error: {e})")
                self._save(job)
                if job._fh:
                    job._fh.close()
                    job._fh = None

        job._task = asyncio.create_task(wrapper())
        return job

    async def cancel(self, job_id: str) -> bool:
        job = self.jobs.get(job_id)
        if not job or not job.active:
            return False
        job.cancel_requested = True
        job.log("Cancel requested…")
        proc = job._proc
        if proc is not None and proc.returncode is None:
            _signal(proc.pid, signal.SIGTERM)
            try:
                await asyncio.wait_for(proc.wait(), 10)
            except asyncio.TimeoutError:
                _signal(proc.pid, getattr(signal, "SIGKILL", signal.SIGTERM))
        elif job._task:
            job._task.cancel()
        return True

    # ---- queries ----
    def active(self, kind: str | None = None, target: str | None = None) -> list[Job]:
        return [j for j in list(self.jobs.values())
                if j.active and (kind is None or j.kind == kind) and (target is None or j.target == target)]

    def get_dict(self, job_id: str) -> dict | None:
        j = self.jobs.get(job_id)
        if j:
            return j.to_dict()
        rows = db.query("SELECT * FROM jobs WHERE id=?", (job_id,))
        return _row(rows[0]) if rows else None

    def latest(self, kind: str, target: str) -> dict | None:
        mem = [j for j in list(self.jobs.values()) if j.kind == kind and j.target == target]
        if mem:
            return max(mem, key=lambda j: j.created).to_dict()
        rows = db.query("SELECT * FROM jobs WHERE kind=? AND target=? ORDER BY created DESC LIMIT 1", (kind, target))
        return _row(rows[0]) if rows else None

    def recent(self, kinds: list[str], limit: int = 20) -> list[dict]:
        marks = ",".join("?" * len(kinds))
        rows = db.query(f"SELECT * FROM jobs WHERE kind IN ({marks}) ORDER BY created DESC LIMIT ?", (*kinds, limit))
        out = []
        for r in rows:
            j = self.jobs.get(r["id"])
            out.append(j.to_dict() if j else _row(r))
        return out

    def read_log(self, job_id: str, offset: int | None = None, tail: int | None = None) -> dict | None:
        j = self.jobs.get(job_id)
        if j:
            return j.read(offset, tail)
        rows = db.query("SELECT status, log_path FROM jobs WHERE id=?", (job_id,))
        if not rows:
            return None
        try:
            lines = Path(rows[0]["log_path"]).read_text(encoding="utf-8", errors="replace").splitlines()
        except (OSError, TypeError):
            lines = []
        end = len(lines)
        if tail is not None:
            offset = max(0, end - tail)
        offset = offset or 0
        return {"offset": offset, "next": end, "lines": lines[offset:], "live": "",
                "truncated": False, "status": rows[0]["status"]}


manager = JobManager()
