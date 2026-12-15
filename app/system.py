"""Host information: GPUs (NVML), disks, RAM, RunPod pod details."""
from __future__ import annotations

import os
import platform
import shutil
import time

import psutil

from .settings import MODELS, PORT, ROOT

_nvml_state: dict = {"ok": None, "error": None}


def _nvml() -> bool:
    if _nvml_state["ok"] is None:
        try:
            import pynvml
            pynvml.nvmlInit()
            _nvml_state["ok"] = True
        except Exception as e:  # noqa: BLE001 - no driver / no GPU
            _nvml_state.update(ok=False, error=str(e))
    return bool(_nvml_state["ok"])


def _s(v: object) -> str:
    return v.decode() if isinstance(v, bytes) else str(v)


def gpu_info() -> dict:
    if not _nvml():
        return {"available": False, "error": _nvml_state["error"], "gpus": [], "total_vram": 0, "max_gpu_vram": 0}
    import pynvml
    out: dict = {"available": True, "gpus": []}
    try:
        out["driver"] = _s(pynvml.nvmlSystemGetDriverVersion())
    except Exception:  # noqa: BLE001
        pass
    try:
        v = pynvml.nvmlSystemGetCudaDriverVersion()
        out["cuda"] = f"{v // 1000}.{(v % 1000) // 10}"
    except Exception:  # noqa: BLE001
        pass
    for i in range(pynvml.nvmlDeviceGetCount()):
        h = pynvml.nvmlDeviceGetHandleByIndex(i)
        g: dict = {"index": i, "name": _s(pynvml.nvmlDeviceGetName(h))}
        try:
            m = pynvml.nvmlDeviceGetMemoryInfo(h)
            g.update(mem_total=int(m.total), mem_used=int(m.used))
        except Exception:  # noqa: BLE001
            g.update(mem_total=0, mem_used=0)
        for key, fn in (
            ("util", lambda: pynvml.nvmlDeviceGetUtilizationRates(h).gpu),
            ("temp", lambda: pynvml.nvmlDeviceGetTemperature(h, pynvml.NVML_TEMPERATURE_GPU)),
            ("power_w", lambda: round(pynvml.nvmlDeviceGetPowerUsage(h) / 1000)),
            ("power_limit_w", lambda: round(pynvml.nvmlDeviceGetEnforcedPowerLimit(h) / 1000)),
            ("compute_cap", lambda: "%d.%d" % pynvml.nvmlDeviceGetCudaComputeCapability(h)),
        ):
            try:
                g[key] = fn()
            except Exception:  # noqa: BLE001
                g[key] = None
        out["gpus"].append(g)
    out["total_vram"] = sum(g["mem_total"] for g in out["gpus"])
    out["max_gpu_vram"] = max((g["mem_total"] for g in out["gpus"]), default=0)
    return out


def compute_cap() -> str | None:
    """First GPU's compute capability without the dot, e.g. '89' for Ada."""
    info = gpu_info()
    if info["gpus"] and info["gpus"][0].get("compute_cap"):
        return info["gpus"][0]["compute_cap"].replace(".", "")
    return None


def disk_usage(path: str | os.PathLike) -> dict:
    try:
        u = shutil.disk_usage(path)
        return {"path": str(path), "total": u.total, "used": u.used, "free": u.free}
    except OSError:
        return {"path": str(path), "total": 0, "used": 0, "free": 0}


def pod_info() -> dict:
    pod_id = os.environ.get("RUNPOD_POD_ID")
    return {
        "provider": "runpod" if pod_id else None,
        "pod_id": pod_id,
        "public_url": f"https://{pod_id}-{PORT}.proxy.runpod.net" if pod_id else None,
        "hostname": platform.node(),
        "port": PORT,
    }


def _read(path: str) -> str | None:
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return None


def _stat_value(path: str, key: str) -> int:
    text = _read(path) or ""
    for line in text.splitlines():
        k, _, v = line.partition(" ")
        if k == key and v.strip().isdigit():
            return int(v)
    return 0


def ram_info() -> dict:
    """RAM of this pod, not of the whole host.

    Inside a container /proc/meminfo (what psutil reads) shows the host machine,
    which RunPod shares between many pods. The pod's real limit and usage live in
    its cgroup. "used" matches `docker stats`: usage minus reclaimable file cache.
    """
    vm = psutil.virtual_memory()
    host = {"total": vm.total, "used": vm.total - vm.available, "scope": "host"}
    if os.name == "nt":
        return host
    # cgroup v2
    limit = _read("/sys/fs/cgroup/memory.max")
    usage = _read("/sys/fs/cgroup/memory.current")
    cache = _stat_value("/sys/fs/cgroup/memory.stat", "inactive_file")
    if limit is None:  # cgroup v1
        limit = _read("/sys/fs/cgroup/memory/memory.limit_in_bytes")
        usage = _read("/sys/fs/cgroup/memory/memory.usage_in_bytes")
        cache = _stat_value("/sys/fs/cgroup/memory/memory.stat", "total_inactive_file")
    if not (limit and limit.isdigit() and usage and usage.isdigit()):
        return host  # no limit set ("max") or no cgroup files
    total = int(limit)
    if total <= 0 or total >= vm.total:  # v1 reports a huge number when unlimited
        return host
    used = max(0, int(usage) - cache)
    return {"total": total, "used": min(used, total), "scope": "pod"}


def cpu_info() -> dict:
    """CPUs this pod may use: cgroup quota, else CPU affinity, else host count."""
    host = psutil.cpu_count() or 0
    quota = None
    v2 = _read("/sys/fs/cgroup/cpu.max")  # "200000 100000" or "max 100000"
    if v2:
        q, _, p = v2.partition(" ")
        if q.isdigit() and p.isdigit() and int(p) > 0:
            quota = int(q) / int(p)
    else:
        q = _read("/sys/fs/cgroup/cpu/cpu.cfs_quota_us")
        p = _read("/sys/fs/cgroup/cpu/cpu.cfs_period_us")
        if q and p and q.lstrip("-").isdigit() and p.isdigit() and int(q) > 0 and int(p) > 0:
            quota = int(q) / int(p)
    if quota:
        return {"count": max(1, round(quota)), "host": host, "scope": "pod"}
    try:
        n = len(os.sched_getaffinity(0))
        if n and n < host:
            return {"count": n, "host": host, "scope": "pod"}
    except (AttributeError, OSError):
        pass
    return {"count": host, "host": host, "scope": "host"}


def summary() -> dict:
    cpu = cpu_info()
    disks = [disk_usage(ROOT)]
    if os.name != "nt":
        container = disk_usage("/")
        if container["total"] != disks[0]["total"]:
            container["label"] = "Container disk (/) — wiped on pod restart"
            disks.append(container)
    disks[0]["label"] = f"Volume ({ROOT}) — persistent"
    return {
        "gpu": gpu_info(),
        "disks": disks,
        "models_disk": disk_usage(MODELS),
        "ram": ram_info(),
        "cpu_count": cpu["count"],
        "cpu": cpu,
        "pod": pod_info(),
        "root": str(ROOT),
        "time": time.time(),
    }
