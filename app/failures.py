"""Turn an engine's crash log into a plain-English reason and a fix.

Engines fail with long tracebacks. `explain()` scans the end of the log for known failure patterns and
returns a short message the UI can show on the deployment card. Unknown failures fall back to the last
error-looking line of the log (see serving.DeploymentManager._error_hint).
"""
from __future__ import annotations

import re
from collections.abc import Iterable

# (pattern, message). First match wins, so specific patterns come before general ones.
RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(maximum model length|max_model_len|max_position_embeddings|derived max_model_len|"
                r"larger than the maximum|context size .* exceeds|n_ctx.*(greater|larger) than)", re.I),
     "The context length is too large for this model or GPU. Lower 'Max context length' and start again."),
    (re.compile(r"(no available memory for the cache blocks|not enough (kv cache|memory) for|"
                r"kv cache.*(insufficient|not enough)|increase gpu_memory_utilization)", re.I),
     "Not enough GPU memory left for the KV cache. Lower 'Max context length', raise 'GPU memory to use', "
     "or pick a smaller / FP8 / 4-bit version of the model."),
    (re.compile(r"(cuda out of memory|outofmemoryerror|out of memory|cudaMalloc failed|"
                r"failed to allocate .* buffer|unable to allocate .*cuda)", re.I),
     "Out of GPU memory. Pick a smaller quantization (FP8, AWQ, Q4), turn on 'Quantize on load: FP8', "
     "lower 'Max context length', or stop other models first."),
    (re.compile(r"(address already in use|bind.*failed|errno 98)", re.I),
     "The port is already in use (often a previous engine that did not exit). Stop or remove the old "
     "deployment, or restart the pod."),
    (re.compile(r"(trust_remote_code|trust-remote-code)", re.I),
     "This model needs custom code from its repo. Turn on 'Trust remote code' (only for repos you trust)."),
    (re.compile(r"(cuda driver version is insufficient|driver version is insufficient|"
                r"no kernel image is available|unsupported gpu architecture|CUDA error: no kernel image)", re.I),
     "This engine build does not match the GPU or its driver. Reinstall the engine from the Installation tab; "
     "if it persists, pin an older engine version in Settings."),
    (re.compile(r"(bfloat16 is only supported|bf16 is not supported|compute capability.*(bfloat16|bf16))", re.I),
     "This GPU does not support BF16. Add '--dtype half' to the extra arguments."),
    (re.compile(r"(fp8.*(not supported|requires)|compute capability.*fp8)", re.I),
     "FP8 is not supported on this GPU. Turn off 'Quantize on load' and FP8 KV cache, or use an AWQ/GGUF version."),
    (re.compile(r"(unknown model architecture|unknown architecture|model architectures? \[.*\] (are|is) not supported|"
                r"is not supported for now|no model architecture|unrecognized model)", re.I),
     "The engine does not know this model's architecture yet. Reinstall the engine to get the latest version "
     "(Installation tab), or try another engine."),
    (re.compile(r"(gated repo|401 client error|access to model .* is restricted|invalid (user )?token)", re.I),
     "Hugging Face refused access. Accept the model's license on huggingface.co and add your HF token in Settings."),
    (re.compile(r"(no such file or directory.*(model|gguf|safetensors|config\.json)|"
                r"(config\.json|model) not found|failed to load model|unable to load model|error loading model)", re.I),
     "The engine could not load the model files. Check the download finished (Downloads tab) and delete and "
     "download it again if it was interrupted."),
    (re.compile(r"(mmproj|clip).*(fail|error|not found)", re.I),
     "The vision projector (mmproj) failed to load. Use the mmproj file that belongs to this model, "
     "or serve it without image support."),
    (re.compile(r"(command not found|no such file or directory: '?/workspace/engines)", re.I),
     "The engine is not installed correctly. Reinstall it from the Installation tab."),
]


def explain(lines: Iterable[str]) -> str | None:
    """Plain-English reason for a failed start, or None if no known pattern matches.

    Later lines are checked first: the last error in a log is usually the real cause."""
    lines = [l for l in lines if l and not l.startswith("[panel")]
    for line in reversed(lines):
        for pattern, message in RULES:
            if pattern.search(line):
                return message
    return None
