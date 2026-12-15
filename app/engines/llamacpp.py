from __future__ import annotations

from typing import TYPE_CHECKING

from ..errors import UserError
from ..settings import ENGINES
from .base import Engine

if TYPE_CHECKING:
    from ..serving import Deployment


class LlamaCpp(Engine):
    name = "llamacpp"
    title = "llama.cpp"
    start_timeout = 600
    note = "Context is split between parallel requests: total context = context per request × parallel requests."
    options = [
        {"key": "ctx_per_request", "label": "Context per request (tokens)", "type": "int", "default": 16384,
         "min": 512, "max": 1048576},
        {"key": "parallel", "label": "Parallel requests (slots)", "type": "int", "default": 2, "min": 1, "max": 64},
        {"key": "n_gpu_layers", "label": "Layers on GPU", "type": "int", "default": 999, "min": 0, "max": 999,
         "help": "999 = all layers on the GPU (fastest)."},
        {"key": "cache_type", "label": "KV cache precision", "type": "select", "default": "f16",
         "choices": [["f16", "F16 (default)"], ["q8_0", "Q8_0 (≈2× more context)"], ["q4_0", "Q4_0 (≈4× more context)"]]},
        {"key": "mmproj", "label": "Vision add-on (mmproj)", "type": "select", "default": "", "dynamic": "mmproj",
         "help": "Download the repo's mmproj file to enable image input."},
        {"key": "extra_args", "label": "Extra llama-server arguments", "type": "text", "default": "",
         "help": "Passed as-is, e.g. --temp 0.7 --top-k 20"},
    ]

    def __init__(self) -> None:
        self.bin = ENGINES / "llama.cpp" / "bin" / "llama-server"

    def installed(self) -> bool:
        return self.bin.exists() and (ENGINES / "llama.cpp" / ".installed.json").exists()

    def suggest(self, source: dict, gpu: dict) -> dict:
        opts = super().suggest(source, gpu)
        if self.best_fit(source) == "tight":
            opts.update(ctx_per_request=8192, parallel=1)
        mm = source.get("mmproj") or []
        if mm:  # turn image input on automatically: prefer the higher-precision projector
            rank = lambda m: next((i for i, k in enumerate(("f16", "bf16", "q8", "f32")) if k in m["label"].lower()), 9)  # noqa: E731
            opts["mmproj"] = sorted(mm, key=rank)[0]["path"]
        return opts

    def validate(self, opts: dict, source: dict) -> dict:
        out = super().validate(opts, source)
        allowed = {m["path"] for m in source.get("mmproj") or []}
        if out["mmproj"] and out["mmproj"] not in allowed:
            raise UserError("Unknown mmproj file")
        self.extra_args(out["extra_args"])
        return out

    def command(self, dep: Deployment, port: int) -> tuple[list[str], dict, str | None]:
        o = dep.options
        cmd = [str(self.bin), "-m", dep.model_path, "--host", "127.0.0.1", "--port", str(port),
               "--alias", dep.served_name,
               "-c", str(o["ctx_per_request"] * o["parallel"]), "-np", str(o["parallel"]),
               "-ngl", str(o["n_gpu_layers"]), "--jinja", "--metrics"]
        if o["cache_type"] != "f16":
            cmd += ["-ctk", o["cache_type"], "-ctv", o["cache_type"]]
        if o["mmproj"]:
            cmd += ["--mmproj", o["mmproj"]]
        cmd += self.extra_args(o["extra_args"])
        return cmd, {}, None
