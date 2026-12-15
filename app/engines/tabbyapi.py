from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

import yaml

from ..settings import ENGINES, STATE
from .base import Engine

if TYPE_CHECKING:
    from ..serving import Deployment


class TabbyAPI(Engine):
    name = "tabbyapi"
    title = "TabbyAPI"
    start_timeout = 900
    health_paths = ["/health", "/v1/models"]
    note = "Experimental in this panel. Serves EXL2/EXL3 models."
    options = [
        {"key": "max_seq_len", "label": "Max context length (tokens)", "type": "int", "default": 16384,
         "min": 512, "max": 1048576},
        {"key": "cache_mode", "label": "KV cache precision", "type": "select", "default": "FP16",
         "choices": [["FP16", "FP16"], ["Q8", "Q8"], ["Q6", "Q6"], ["Q4", "Q4"]]},
        {"key": "gpu_split_auto", "label": "Split across GPUs automatically", "type": "bool", "default": True},
    ]

    def __init__(self) -> None:
        self.dir = ENGINES / "tabbyapi"

    def installed(self) -> bool:
        return (self.dir / ".venv" / "bin" / "python").exists() and (self.dir / ".installed.json").exists()

    def command(self, dep: Deployment, port: int) -> tuple[list[str], dict, str | None]:
        o = dep.options
        model = Path(dep.model_path)
        cfg = {
            "network": {"host": "127.0.0.1", "port": port, "disable_auth": True},
            "model": {"model_dir": str(model.parent), "model_name": model.name, "max_seq_len": o["max_seq_len"],
                      "cache_mode": o["cache_mode"], "gpu_split_auto": o["gpu_split_auto"]},
        }
        cfg_dir = STATE / "tabby-configs"
        cfg_dir.mkdir(parents=True, exist_ok=True)
        cfg_path = cfg_dir / f"{dep.id}.yml"
        cfg_path.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")
        cmd = [str(self.dir / ".venv" / "bin" / "python"), str(self.dir / "src" / "main.py"), "--config", str(cfg_path)]
        return cmd, {}, str(self.dir / "src")
