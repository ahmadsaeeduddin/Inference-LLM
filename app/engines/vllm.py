from __future__ import annotations

from typing import TYPE_CHECKING

from ..errors import UserError
from ..settings import ENGINES, STATE
from .base import Engine

if TYPE_CHECKING:
    from ..serving import Deployment

UNQUANTIZED = ("safetensors", "pytorch")


class VLLM(Engine):
    name = "vllm"
    title = "vLLM"
    start_timeout = 1800  # big models + CUDA graph capture can take several minutes
    note = "First start of a model takes 2–10 min (loading weights, compiling, CUDA graphs). Later starts are faster."
    options = [
        {"key": "max_model_len", "label": "Max context length (tokens)", "type": "int", "default": 16384,
         "min": 512, "max": 1048576, "help": "Longest prompt + answer. Higher needs more KV-cache memory."},
        {"key": "gpu_memory_utilization", "label": "GPU memory to use (0–1)", "type": "float", "default": 0.9,
         "min": 0.1, "max": 0.98, "help": "Fraction of each GPU's memory vLLM reserves for weights + KV cache."},
        {"key": "quantization", "label": "Quantize on load", "type": "select", "default": "",
         "choices": [["", "No (use weights as downloaded)"], ["fp8", "FP8 (halves weight memory)"]],
         "help": "Only for BF16/FP16 models. FP8 lets a 27B model fit on a 48 GB card."},
        {"key": "kv_cache_dtype", "label": "KV cache precision", "type": "select", "default": "auto",
         "choices": [["auto", "Auto (same as model)"], ["fp8", "FP8 (≈2× more context)"]]},
        {"key": "max_num_seqs", "label": "Max concurrent requests", "type": "int", "default": 64, "min": 1, "max": 1024},
        {"key": "tensor_parallel_size", "label": "GPUs to split across", "type": "int", "default": 1, "min": 1, "max": 8},
        {"key": "reasoning_parser", "label": "Reasoning parser", "type": "select", "default": "",
         "choices": [["", "None"], ["qwen3", "qwen3 (Qwen thinking models)"], ["glm45", "glm45 (GLM thinking models)"],
                     ["deepseek_r1", "deepseek_r1"]],
         "help": "Only for models that think (Qwen3, QwQ, '-Thinking' models). Leave it off for '-Instruct' models, "
                 "or their whole answer shows up as Thinking."},
        {"key": "tool_call_parser", "label": "Tool calling", "type": "select", "default": "",
         "choices": [["", "Off"], ["hermes", "hermes (Qwen 2.5/3)"], ["qwen3_coder", "qwen3_coder"],
                     ["llama3_json", "llama3_json"], ["mistral", "mistral"]]},
        {"key": "images_per_prompt", "label": "Images per request (vision models)", "type": "select", "default": "",
         "choices": [["", "Engine default"], ["1", "1"], ["4", "4"], ["8", "8"], ["0", "0 = text only (frees memory)"]],
         "help": "Ignored for text-only models. 0 skips the vision encoder and leaves more memory for context."},
        {"key": "enforce_eager", "label": "Skip CUDA graphs (faster start, slower generation)", "type": "bool", "default": False},
        {"key": "trust_remote_code", "label": "Trust remote code (only for models that need it)", "type": "bool", "default": False},
        {"key": "extra_args", "label": "Extra vLLM arguments", "type": "text", "default": "",
         "help": "Passed as-is, e.g. --enable-prefix-caching --max-num-batched-tokens 8192"},
    ]

    def __init__(self) -> None:
        self.venv = ENGINES / "vllm" / ".venv"

    def installed(self) -> bool:
        return (self.venv / "bin" / "vllm").exists() and (ENGINES / "vllm" / ".installed.json").exists()

    def suggest(self, source: dict, gpu: dict) -> dict:
        opts = super().suggest(source, gpu)
        so = source.get("serve_options") or []
        native = so[0].get("fit", {}).get("status") if so else None
        fp8 = next((o.get("fit", {}).get("status") for o in so if "on-the-fly" in o["label"]), None)
        chosen = native
        if source.get("format") in UNQUANTIZED and native in ("no", "multi", "tight") and fp8 in ("fits", "tight"):
            opts["quantization"] = "fp8"
            chosen = fp8
        if chosen == "tight":
            opts["max_model_len"] = 8192
        if chosen == "multi" and len(gpu.get("gpus") or []) > 1:
            opts["tensor_parallel_size"] = len(gpu["gpus"])
        g0 = (gpu.get("gpus") or [{}])[0]
        if g0.get("mem_total"):
            free_frac = 1 - g0.get("mem_used", 0) / g0["mem_total"]
            opts["gpu_memory_utilization"] = round(max(0.1, min(0.9, free_frac - 0.04)), 2)
        hint = f"{source.get('architecture') or ''} {source.get('title') or ''}".lower()
        name = f"{source.get('title') or ''} {source.get('repo') or ''}".lower()
        # Qwen3 "Instruct" models (2507, VL-Instruct) never think: with the parser on, the whole answer
        # would be filed as reasoning. Hybrid Qwen3 and "Thinking" models do think.
        if ("qwen3" in hint or "qwq" in hint) and "instruct" not in name:
            opts["reasoning_parser"] = "qwen3"
        elif "glm" in name and "thinking" in name:
            opts["reasoning_parser"] = "glm45"
        return opts

    def validate(self, opts: dict, source: dict) -> dict:
        out = super().validate(opts, source)
        if out["quantization"] == "fp8" and source.get("format") not in UNQUANTIZED:
            raise UserError(f"This model is already quantized ({source.get('format')}); set 'Quantize on load' to No.")
        self.extra_args(out["extra_args"])
        return out

    def command(self, dep: Deployment, port: int) -> tuple[list[str], dict, str | None]:
        o = dep.options
        cmd = [str(self.venv / "bin" / "vllm"), "serve", dep.model_path,
               "--served-model-name", dep.served_name, "--host", "127.0.0.1", "--port", str(port),
               "--max-model-len", str(o["max_model_len"]),
               "--gpu-memory-utilization", str(o["gpu_memory_utilization"]),
               "--max-num-seqs", str(o["max_num_seqs"]),
               "--tensor-parallel-size", str(o["tensor_parallel_size"])]
        if o["quantization"]:
            cmd += ["--quantization", o["quantization"]]
        if o["kv_cache_dtype"] != "auto":
            cmd += ["--kv-cache-dtype", o["kv_cache_dtype"]]
        if o["reasoning_parser"]:
            cmd += ["--reasoning-parser", o["reasoning_parser"]]
        if o["tool_call_parser"]:
            cmd += ["--enable-auto-tool-choice", "--tool-call-parser", o["tool_call_parser"]]
        if o.get("images_per_prompt") not in (None, ""):
            cmd += ["--limit-mm-per-prompt", '{"image": %d}' % int(o["images_per_prompt"])]
        if o["enforce_eager"]:
            cmd += ["--enforce-eager"]
        if o["trust_remote_code"]:
            cmd += ["--trust-remote-code"]
        cmd += self.extra_args(o["extra_args"])
        env = {"VLLM_CACHE_ROOT": str(STATE / "vllm-cache"), "VLLM_NO_USAGE_STATS": "1", "DO_NOT_TRACK": "1"}
        return cmd, env, None
