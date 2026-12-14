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


def _s(v) -> str:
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


def disk_usage(path) -> dict:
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


def summary() -> dict:
    vm = psutil.virtual_memory()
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
        "ram": {"total": vm.total, "used": vm.total - vm.available},
        "cpu_count": psutil.cpu_count(),
        "pod": pod_info(),
        "root": str(ROOT),
        "time": time.time(),
    }
