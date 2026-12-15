"""Model catalog, Hugging Face search and repo inspection (format, size, engines, VRAM fit)."""
from __future__ import annotations

import copy
import fnmatch
import json
import re
import threading
import time
from pathlib import Path

import yaml
from huggingface_hub import HfApi, ModelInfo, hf_hub_download

from . import settings, system
from .errors import UserError

CATALOG_FILE = settings.REPO_DIR / "config" / "catalog.yaml"
GB = 1024 ** 3
CACHE_TTL = 1800

FORMAT_ENGINES = {
    "safetensors": ["vllm"], "pytorch": ["vllm"], "awq": ["vllm"], "gptq": ["vllm"], "fp8": ["vllm"],
    "compressed-tensors": ["vllm"], "bitsandbytes": ["vllm"], "mxfp4": ["vllm"], "awq_marlin": ["vllm"],
    "gptq_marlin": ["vllm"], "modelopt": ["vllm"], "modelopt_fp4": ["vllm"], "fbgemm_fp8": ["vllm"],
    "quark": ["vllm"], "torchao": ["vllm"], "experts_int8": ["vllm"],
    "gguf": ["llamacpp", "ollama"], "exl2": ["tabbyapi"], "exl3": ["tabbyapi"],
}
ENGINE_ORDER = ["vllm", "llamacpp", "ollama", "tabbyapi"]
QUANT_LABELS = {
    "awq": "AWQ (4-bit)", "gptq": "GPTQ", "fp8": "FP8", "compressed-tensors": "Compressed tensors",
    "bitsandbytes": "bitsandbytes", "mxfp4": "MXFP4", "exl2": "EXL2", "exl3": "EXL3",
}
# Files never needed by vLLM / TabbyAPI (duplicates in other formats, original checkpoints, etc.).
WEIGHT_IGNORE = ["*.gguf", "*.pth", "*.pt", "original/*", "*.onnx", "*.onnx_data", "onnx/*", "*.h5",
                 "*.msgpack", "*.ot", "*.tflite", "*.mlmodel", "openvino/*", "coreml/*"]

_cache: dict[tuple[str, str], tuple[float, dict]] = {}
_cache_lock = threading.Lock()

_REPO_RE = re.compile(r"^[A-Za-z0-9][\w.\-]*/[\w.\-]+$")
_URL_RE = re.compile(r"^(?:https?://)?(?:www\.)?(?:huggingface\.co|hf\.co)/(?:models/)?([^/\s?#]+/[^/\s?#]+)")
_PARAM_RE = re.compile(r"(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*([BbMm])(?![A-Za-z])")
_SPLIT_RE = re.compile(r"-\d{5}-of-\d{5}(?=\.gguf$)", re.I)
_QUANT_RE = re.compile(r"(?:UD-)?(?:I?Q\d+_[A-Z0-9]+(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4(?:_MOE)?|TQ\d_\d)", re.I)


def _token() -> str | None:
    return settings.load()["hf_token"] or None


def _api() -> HfApi:
    return HfApi(token=_token())


def normalize_repo(text: str) -> str:
    s = (text or "").strip()
    m = _URL_RE.match(s)
    if m:
        s = m.group(1)
    s = s.strip("/")
    if not _REPO_RE.match(s):
        raise UserError("Enter a Hugging Face repo id like owner/model-name (or paste its URL).")
    return s


def params_from_name(name: str) -> int | None:
    for m in _PARAM_RE.finditer(name.split("/")[-1]):
        v = float(m.group(1))
        return int(v * (1e9 if m.group(2).lower() == "b" else 1e6))
    return None


def load_catalog() -> dict:
    try:
        data = yaml.safe_load(CATALOG_FILE.read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError) as e:
        raise UserError(f"Could not read {CATALOG_FILE.name}: {e}") from e
    groups = []
    for g in data.get("groups") or []:
        models = [{"repo": m["repo"], "title": m.get("title") or m["repo"].split("/")[-1],
                   "notes": m.get("notes", ""), "tags": m.get("tags") or []}
                  for m in g.get("models") or [] if isinstance(m, dict) and m.get("repo")]
        groups.append({"name": g.get("name", ""), "description": g.get("description", ""), "models": models})
    return {"groups": groups}


def fit(weight_bytes: int | None, gpu: dict) -> dict:
    """Rough VRAM check: weights + runtime overhead + room for the KV cache."""
    if not weight_bytes:
        return {"status": "unknown", "reason": "Size unknown"}
    need_min = weight_bytes * 1.05 + 1.5 * GB
    need_ok = need_min + max(4 * GB, 0.2 * weight_bytes)
    vram = gpu.get("max_gpu_vram") or 0
    total = gpu.get("total_vram") or 0
    n = len(gpu.get("gpus") or [])
    res = {"need_min": int(need_min), "need_ok": int(need_ok), "vram": vram}
    if not vram:
        res.update(status="unknown", reason="No GPU detected")
    elif need_ok <= vram * 0.92:
        res.update(status="fits", reason="Fits with room for context (KV cache)")
    elif need_min <= vram * 0.92:
        res.update(status="tight", reason="Loads, but leaves little room for context: use a shorter max context")
    elif n > 1 and need_ok <= total * 0.92:
        res.update(status="multi", reason=f"Needs all {n} GPUs (tensor parallel)")
    else:
        res.update(status="no", reason="Too big for this GPU")
    return res


def _hf_error(e: Exception, repo: str) -> UserError:
    name = type(e).__name__
    if name == "RepositoryNotFoundError":
        return UserError(f"Repo '{repo}' not found (or it is private). Check the id, or add an HF token in Settings.")
    if name == "GatedRepoError":
        return UserError(f"'{repo}' is gated: accept its license on huggingface.co and add your HF token in Settings.")
    if name == "RevisionNotFoundError":
        return UserError(f"Branch/revision not found in '{repo}'.")
    return UserError(f"Hugging Face error for '{repo}': {e}")


def _dir(name: str) -> str:
    return name.rsplit("/", 1)[0] if "/" in name else ""


def _weights_variant(vid: str, fmt: str, dtype: str, scope: list[tuple[str, int]], include: list[str] | None,
                     exclude: list[str], prefix: str = "") -> dict:
    """A Hugging Face weights download (safetensors/.bin family, served by vLLM)."""
    st = [(n, s) for n, s in scope if n.endswith(".safetensors") and not _ignored(n, exclude)]
    bins = [(n, s) for n, s in scope if re.search(r"(^|/)(pytorch_model|model)[\w\-.]*\.bin$", n)]
    wbytes = sum(s for _, s in st) or sum(s for _, s in bins)
    size = sum(s for n, s in scope if not _ignored(n, exclude))
    opts = []
    if fmt in ("safetensors", "pytorch"):
        label = _dtype_label(dtype)
        opts.append({"label": f"{label} (as downloaded)", "bytes": wbytes})
        if label in ("BF16", "FP16", "Full precision") and wbytes:
            opts.append({"label": "FP8 (vLLM on-the-fly)", "bytes": wbytes // 2, "hint": "--quantization fp8"})
        vlabel = f"Full weights ({label})"
    else:
        vlabel = QUANT_LABELS.get(fmt, fmt.upper())
        opts.append({"label": f"{vlabel} (as downloaded)", "bytes": wbytes})
    return {"id": vid, "label": prefix + vlabel, "format": fmt, "engines": FORMAT_ENGINES.get(fmt, []),
            "revision": None, "include": include, "exclude": exclude, "size": size, "serve_options": opts}


def _read_config(repo: str, revision: str | None, filename: str = "config.json") -> dict:
    try:
        path = hf_hub_download(repo, filename, revision=revision, token=_token())
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - gated repo, network hiccup, bad json
        return {}


def _ignored(name: str, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatch(name, p) for p in patterns)


def _dtype_label(dtype: str) -> str:
    d = dtype.lower()
    if "bfloat16" in d or d == "bf16":
        return "BF16"
    if "float16" in d or d == "fp16":
        return "FP16"
    if "float32" in d:
        return "FP32"
    return "Full precision"


def _gguf_variants(gguf_files: list[tuple[str, int]]) -> list[dict]:
    groups: dict[str, list[tuple[str, int]]] = {}
    for n, s in gguf_files:
        key = re.sub(r"\.gguf$", "", _SPLIT_RE.sub("", n), flags=re.I)
        groups.setdefault(key, []).append((n, s))
    out = []
    for key, files in groups.items():
        base = key.split("/")[-1]
        is_mmproj = "mmproj" in base.lower()
        matches = list(_QUANT_RE.finditer(base)) or list(_QUANT_RE.finditer(key))
        label = matches[-1].group(0).upper() if matches else base
        size = sum(s for _, s in files)
        out.append({
            "id": "gguf:" + key, "label": f"mmproj {label} (vision add-on)" if is_mmproj else label,
            "file_label": base, "format": "gguf",
            "engines": ["llamacpp"] if is_mmproj else ["llamacpp", "ollama"],
            "revision": None, "include": sorted(n for n, _ in files), "exclude": None,
            "size": size, "parts": len(files), "mmproj": is_mmproj,
            "serve_options": [] if is_mmproj else [{"label": label, "bytes": size}],
        })
    labels = [v["label"] for v in out]
    for v in out:
        if labels.count(v["label"]) > 1:
            v["label"] = v["file_label"]
        for o in v["serve_options"]:
            o["label"] = v["label"]
    out.sort(key=lambda v: (v["mmproj"], v["size"]))
    return out


def _bpw_of(branch: str) -> float | None:
    m = re.search(r"(\d+(?:[._]\d+)?)\s*bpw", branch, re.I) or re.fullmatch(r"(\d+(?:[._]\d+)?)", branch)
    return float(m.group(1).replace("_", ".")) if m else None


def _vision(cfg: dict, names: set[str], variants: list[dict], pipeline: str | None, tags: list[str]) -> tuple[bool, str | None]:
    """Can this repo take images as input? (Returns flag + how to enable it.)"""
    has_mmproj = any(v.get("mmproj") for v in variants)
    weights_vision = bool(
        cfg.get("vision_config") or cfg.get("visual") or cfg.get("vision_tower") or cfg.get("mm_vision_tower")
        or "preprocessor_config.json" in names
        or pipeline == "image-text-to-text" or "image-text-to-text" in tags)
    has_weights = any(not v.get("format") == "gguf" for v in variants)
    if has_mmproj:
        return True, "GGUF: download the 'mmproj (vision add-on)' file too, then pick it on the Serve form (llama.cpp)."
    if weights_vision and has_weights:
        return True, "Image input works on vLLM with these weights as-is."
    if weights_vision:
        return False, "The original model sees images, but this repo has no mmproj file, so these GGUFs are text-only."
    return False, None


def _inspect(repo: str, revision: str | None) -> dict:
    api = _api()
    try:
        info = api.model_info(repo, revision=revision, files_metadata=True)
    except Exception as e:  # noqa: BLE001
        raise _hf_error(e, repo) from e

    files = [(s.rfilename, int(s.size or 0)) for s in (info.siblings or [])]
    names = {n for n, _ in files}
    gpu = system.gpu_info()
    warnings: list[str] = []

    cfg = _read_config(repo, info.sha or revision) if "config.json" in names else {}
    if not cfg:
        cfg = getattr(info, "config", None) or {}
    text_cfg = cfg.get("text_config") or {}
    qc = cfg.get("quantization_config") or text_cfg.get("quantization_config") or {}
    qm = str(qc.get("quant_method") or "").lower()
    dtype = str(cfg.get("torch_dtype") or cfg.get("dtype") or text_cfg.get("torch_dtype") or text_cfg.get("dtype") or "")
    lname = repo.lower()

    st_files = [(n, s) for n, s in files if n.endswith(".safetensors")]
    gguf_files = [(n, s) for n, s in files if n.lower().endswith(".gguf")]
    # Some repos hold extra complete models in subfolders (each with its own config.json).
    sub_models = sorted({_dir(n) for n, _ in st_files} - {""})
    sub_models = [d for d in sub_models if f"{d}/config.json" in names]
    in_sub = lambda n: any(n.startswith(d + "/") for d in sub_models)  # noqa: E731
    main_files = [(n, s) for n, s in files if not in_sub(n)]
    main_st = [(n, s) for n, s in main_files if n.endswith(".safetensors")]
    # Mistral repos often hold the model twice: Hugging Face shards + Mistral-format consolidated.safetensors.
    # vLLM loads the Hugging Face copy, so skip the duplicate (halves the download).
    dup_mistral = "config.json" in names and any(not _dir(n) and n.startswith("consolidated") for n, _ in main_st) \
        and any(not n.startswith("consolidated") for n, _ in main_st)
    if dup_mistral:
        main_st = [(n, s) for n, s in main_st if not n.startswith("consolidated")]
    bin_files = [(n, s) for n, s in main_files if re.search(r"(^|/)(pytorch_model|model)[\w\-.]*\.bin$", n)]

    if qm in ("exl2", "exl3") or "exl2" in lname or "exl3" in lname:
        fmt = "exl3" if (qm == "exl3" or "exl3" in lname) else "exl2"
    elif main_st:
        fmt = qm or "safetensors"
    elif gguf_files:
        fmt = "gguf"
    elif bin_files:
        fmt = "pytorch"
    else:
        fmt = "unknown"

    st_bytes = sum(s for _, s in main_st)
    params, params_src = None, None
    st_info = getattr(info, "safetensors", None)
    if st_info is not None and fmt in ("safetensors", "pytorch") and not sub_models and getattr(st_info, "total", None):
        params, params_src = int(st_info.total), "safetensors metadata"
    if not params:
        p = params_from_name(repo)
        if p:
            params, params_src = p, "model name"
    if not params and fmt == "safetensors" and st_bytes:
        params, params_src = int(st_bytes / (4 if "32" in dtype else 2)), "file size"

    variants: list[dict] = []
    if fmt in ("exl2", "exl3"):
        if main_st:
            dl = [(n, s) for n, s in main_files if not _ignored(n, WEIGHT_IGNORE)]
            bits = qc.get("bits")
            variants.append({
                "id": "full", "label": f"main branch{f' ({bits:g} bpw)' if isinstance(bits, (int, float)) else ''}",
                "format": fmt, "engines": ["tabbyapi"], "revision": None, "include": None, "exclude": WEIGHT_IGNORE,
                "size": sum(s for _, s in dl), "serve_options": [{"label": QUANT_LABELS[fmt], "bytes": st_bytes}]})
        try:
            branches = [b.name for b in api.list_repo_refs(repo).branches]
        except Exception:  # noqa: BLE001
            branches = []
        for b in sorted(branches, key=lambda x: _bpw_of(x) or 0):
            bpw = _bpw_of(b) if b != "main" else None
            if not bpw:
                continue
            est = int(params * bpw / 8) if params else 0
            variants.append({
                "id": f"rev:{b}", "label": b, "format": fmt, "engines": ["tabbyapi"], "revision": b,
                "include": None, "exclude": WEIGHT_IGNORE, "size": est, "size_estimated": True,
                "serve_options": [{"label": f"{bpw:g} bpw", "bytes": est}]})
        if not variants:
            warnings.append("EXL repo but no weights on main and no '<n>bpw' branches were found.")
    elif fmt in ("pytorch",) or main_st:
        exclude = list(WEIGHT_IGNORE) + (["*.bin"] if main_st else []) + [f"{d}/*" for d in sub_models] \
            + (["consolidated*.safetensors", "params.json"] if dup_mistral else [])
        variants.append(_weights_variant("full", fmt, dtype, main_files, None, exclude))

    for d in sub_models:
        sub_cfg = _read_config(repo, info.sha or revision, f"{d}/config.json")
        sub_text = sub_cfg.get("text_config") or {}
        sub_qc = sub_cfg.get("quantization_config") or sub_text.get("quantization_config") or {}
        sub_fmt = str(sub_qc.get("quant_method") or "").lower() or "safetensors"
        sub_dtype = str(sub_cfg.get("torch_dtype") or sub_cfg.get("dtype") or sub_text.get("torch_dtype") or "")
        scope = [(n, s) for n, s in files if n.startswith(d + "/")]
        v = _weights_variant(f"dir:{d}", sub_fmt, sub_dtype, scope, [f"{d}/*"], WEIGHT_IGNORE, prefix=f"{d}/ · ")
        v["subdir"] = d
        variants.append(v)
        if fmt == "unknown":
            fmt = sub_fmt

    if gguf_files:
        variants += _gguf_variants(gguf_files)
    for v in variants:
        if not v["engines"]:
            warnings.append(f"'{v['label']}' uses quantization '{v['format']}', which none of the supported engines can load.")
    if not variants:
        warnings.append("No supported weight files (safetensors, GGUF, .bin) were found in this repo.")

    for v in variants:
        for o in v["serve_options"]:
            o["fit"] = fit(o["bytes"], gpu)

    gated = getattr(info, "gated", False)
    if gated and not _token():
        warnings.append("Gated repo: accept its license on huggingface.co and add your HF token in Settings before downloading.")

    lic = None
    cd = getattr(info, "card_data", None)
    if cd is not None:
        try:
            lic = cd.get("license")
        except Exception:  # noqa: BLE001
            lic = None
    lm = getattr(info, "last_modified", None)
    vision, vision_note = _vision(cfg, names, variants, getattr(info, "pipeline_tag", None), info.tags or [])
    engines = sorted({e for v in variants for e in v["engines"]}, key=ENGINE_ORDER.index)
    return {
        "repo": info.id or repo, "revision": revision or "main", "sha": info.sha,
        "url": f"https://huggingface.co/{info.id or repo}",
        "format": fmt, "quant_method": qm or None, "dtype": dtype or None,
        "params": params, "params_source": params_src,
        "architecture": (cfg.get("architectures") or [None])[0], "model_type": cfg.get("model_type"),
        "gated": gated, "private": getattr(info, "private", False),
        "downloads": getattr(info, "downloads", None), "likes": getattr(info, "likes", None),
        "license": lic, "pipeline_tag": getattr(info, "pipeline_tag", None),
        "last_modified": lm.isoformat() if lm else None,
        "total_size": sum(s for _, s in files), "file_count": len(files),
        "engines": engines, "variants": variants, "warnings": warnings,
        "vision": vision, "vision_note": vision_note,
        "gpu": {"name": gpu["gpus"][0]["name"] if gpu.get("gpus") else None,
                "vram": gpu.get("max_gpu_vram") or 0, "count": len(gpu.get("gpus") or [])},
    }


def inspect(repo_text: str, revision: str | None = None, refresh: bool = False) -> dict:
    repo = normalize_repo(repo_text)
    key = (repo, revision or "")
    with _cache_lock:
        hit = _cache.get(key)
    if hit and not refresh and time.time() - hit[0] < CACHE_TTL:
        return copy.deepcopy(hit[1])
    data = _inspect(repo, revision)
    with _cache_lock:
        _cache[key] = (time.time(), data)
    return copy.deepcopy(data)


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def _hints(model_id: str, tags: list[str]) -> list[str]:
    low = model_id.lower()
    tagset = {t.lower() for t in tags}
    hints = []
    for key, label in (("gguf", "GGUF"), ("exl3", "EXL3"), ("exl2", "EXL2"), ("awq", "AWQ"), ("gptq", "GPTQ"),
                       ("fp8", "FP8"), ("mlx", "MLX")):
        if key in low or key in tagset:
            hints.append(label)
    if "mlx" in [h.lower() for h in hints]:
        hints.append("Apple only")
    return hints


SEARCH_FORMATS = {"fp8": "FP8", "awq": "AWQ", "gptq": "GPTQ", "gguf": "GGUF", "exl2": "EXL2", "exl3": "EXL3"}


def _row(m: ModelInfo) -> dict:
    tags = list(getattr(m, "tags", None) or [])
    return {
        "id": m.id, "downloads": getattr(m, "downloads", None), "likes": getattr(m, "likes", None),
        "pipeline_tag": getattr(m, "pipeline_tag", None), "params": params_from_name(m.id),
        "hints": _hints(m.id, tags), "gated": getattr(m, "gated", None),
    }


def _list(**kwargs) -> list:
    try:
        return list(_api().list_models(**kwargs))
    except Exception as e:  # noqa: BLE001
        raise UserError(f"Hugging Face search failed: {e}") from e


def search(query: str, fmt: str = "", limit: int = 40) -> list[dict]:
    """Search Hugging Face. With fmt (fp8, awq, gguf…) only repos of that format are returned:
    repos tagged with it, plus repos whose name contains it (many FP8 repos are only named '-FP8')."""
    q = (query or "").strip()
    if not q:
        raise UserError("Type something to search for.")
    fmt = (fmt or "").lower()
    if fmt and fmt not in SEARCH_FORMATS:
        raise UserError(f"Unknown format filter '{fmt}'")
    limit = max(1, min(limit, 100))
    found: dict[str, dict] = {}
    if not fmt:
        for m in _list(search=q, sort="downloads", limit=limit):
            found[m.id] = _row(m)
    else:
        for m in _list(search=q, filter=fmt, sort="downloads", limit=limit):
            found[m.id] = _row(m)
        for m in _list(search=q, sort="downloads", limit=300):
            if fmt in m.id.lower() and m.id not in found:
                found[m.id] = _row(m)
        found = {k: v for k, v in found.items() if SEARCH_FORMATS[fmt] in v["hints"]}
    rows = sorted(found.values(), key=lambda r: r["downloads"] or 0, reverse=True)
    return rows[:limit]


def versions(repo_text: str, limit: int = 100) -> dict:
    """Quantized versions (FP8, AWQ, GPTQ, GGUF, EXL2…) of a model, via Hugging Face's model tree.

    Quantized repos carry a 'base_model:quantized:<original>' tag. If the given repo is itself a quantized
    copy, its original's other versions are listed too.
    """
    repo = normalize_repo(repo_text)
    bases = [repo]
    try:
        for t in _api().model_info(repo).tags or []:
            if t.startswith("base_model:quantized:"):
                bases.append(t.split(":", 2)[2])
    except Exception:  # noqa: BLE001 - versions are a nice-to-have; inspect reports repo errors
        pass
    found: dict[str, dict] = {}
    for base in dict.fromkeys(bases):
        for m in _list(filter=f"base_model:quantized:{base}", sort="downloads", limit=limit):
            if m.id != repo:
                found[m.id] = _row(m)
    rows = sorted(found.values(), key=lambda r: r["downloads"] or 0, reverse=True)
    counts = {label: sum(1 for r in rows if label in r["hints"]) for label in SEARCH_FORMATS.values()}
    return {"repo": repo, "bases": list(dict.fromkeys(bases)), "versions": rows, "counts": counts}
