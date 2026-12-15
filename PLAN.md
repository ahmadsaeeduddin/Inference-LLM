# Inference-LLM — Plan

A self-contained LLM hosting kit for a GPU pod (RunPod). The pod runs one command, then everything
else (installing engines, downloading models, serving, testing, endpoints, logs, metrics) is done
from a web control panel.

## 1. Decisions (settled)

| Topic | Decision |
|---|---|
| Target hardware | RunPod Linux pods, NVIDIA GPUs with 32–48 GB VRAM (RTX 6000 Ada 48 GB, L40/L40S 48 GB, 32 GB cards). Must also work on bigger cards. |
| Engines | **vLLM** (main), **llama.cpp server**, **Ollama**, **TabbyAPI (ExLlamaV2)** |
| Dropped engines | LM Studio (desktop GUI app, cannot run headless on a pod), MLX (Apple Silicon only) |
| Security | **Deferred.** No auth in v1, but every API route goes through one middleware so auth can be added later in one place. |
| Metrics | Built-in charts in the UI only. No Prometheus/Grafana in v1. |
| Persistence | Everything under `/workspace` (RunPod volume): models, engine installs, SQLite DB, settings. |

## 2. Target models

Models are listed in `config/catalog.yaml`, not hard-coded. Anyone can also paste any Hugging Face
repo ID in the UI. The app reads the repo's file list from the Hugging Face API and detects the format
(safetensors / AWQ / GPTQ / FP8 / GGUF / EXL2), the size, and which engines can run it.

### Download sources

| Source | Used for | How |
|---|---|---|
| **Hugging Face** (primary) | Every engine: safetensors / AWQ / GPTQ / FP8 → vLLM, GGUF → llama.cpp & Ollama, EXL2 → TabbyAPI | `huggingface_hub` into `/workspace/models/<repo>`; optional HF token for gated repos; plain HTTP (Xet disabled) so progress and resume are reliable |
| **Ollama library** (secondary) | Quick one-click pulls of models published at ollama.com | `ollama pull <name>` into `/workspace/ollama`; serves on Ollama only |

- One copy per model: Hugging Face downloads go to `/workspace/models` and any compatible engine serves them from there.
- llama.cpp loads a GGUF file in place.
- Ollama needs a GGUF **imported** into its own store (`ollama create` with a Modelfile), which **copies** the file. The UI shows the extra disk cost before importing. To avoid the copy, serve the GGUF with llama.cpp instead.
- Ollama can also pull GGUF straight from Hugging Face (`ollama pull hf.co/<user>/<repo>:<quant>`). This is offered as a shortcut in the Ollama source.

Initial catalog entries (repo IDs provided by the user, verified by the app on first load):

| Repo | Expected format | Engine |
|---|---|---|
| `huihui-ai/Huihui-Qwen3.8-27B-abliterated` | safetensors BF16 | vLLM (with on-the-fly FP8 on 48 GB cards) |
| `0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF` | GGUF (choose a quant file) | llama.cpp / Ollama |
| `HauhauCS/Qwen3.6-35B-A3B-Uncensored-HauhauCS-Aggressive` | detect | detect |

Rough VRAM needs (weights only; the KV cache needs more on top):

| Model | BF16 | FP8 / Q8 | 4-bit (AWQ / Q4_K_M) |
|---|---|---|---|
| 27B dense | ~54 GB ❌ | ~27–29 GB ✅ on 48 GB, tight on 32 GB | ~16–17 GB ✅ |
| 35B-A3B MoE | ~70 GB ❌ | ~35–37 GB ✅ on 48 GB, ❌ on 32 GB | ~20–21 GB ✅ |

The library shows a green / yellow / red "fits" badge per quantization against the detected GPU.

New Qwen architectures need a recent vLLM, so the installer installs the latest vLLM by default, with
an optional version pin in settings.

## 3. Architecture

```
setup.sh  (run once on a fresh pod; safe to re-run)
  ├─ system deps (git, cmake, build tools), uv
  ├─ control-panel venv + requirements
  └─ starts the Control Panel  →  port 7860 (the only port to expose in the RunPod template)

Control Panel  (FastAPI, one process, port 7860)
  ├─ /            → UI (static HTML/JS/CSS, no build step)
  ├─ /api/*       → control APIs used by the UI
  ├─ /v1/*        → OpenAI-compatible GATEWAY (logs + metrics on every call)
  └─ background jobs (installs, downloads, engine processes) with live logs over SSE

Engines  (internal ports 9001+, not exposed; reached only through the gateway)
  vLLM        → own venv  /workspace/engines/vllm/.venv
  llama.cpp   → built with CUDA in /workspace/engines/llama.cpp
  Ollama      → official binary, OLLAMA_MODELS=/workspace/ollama
  TabbyAPI    → git clone + own venv in /workspace/engines/tabbyapi
```

Each engine gets its own virtual environment because they pin different torch/CUDA versions.

### Repo layout

```
setup.sh                 bootstrap (idempotent)
start.sh                 start the control panel (used after pod restarts)
requirements.txt
config/
  catalog.yaml           curated models
  settings.example.yaml  ports, paths, HF token, defaults
app/
  main.py                FastAPI app, mounts UI + routers
  settings.py
  db.py                  SQLite (requests log, downloads, served models)
  jobs.py                background job runner + log streaming (SSE)
  system.py              GPU info (pynvml), disk space, pod/URL detection
  installer.py           install / check / uninstall per engine
  catalog.py             catalog + HF search + format detection + VRAM fit
  downloads.py           download manager (huggingface_hub), progress, cancel, delete
  engines/
    base.py              Engine interface: install, is_installed, start, stop, health, supports(format)
    vllm.py
    llamacpp.py
    ollama.py
    tabby.py
  gateway.py             /v1/* proxy, routing by model name, streaming, request logging
  metrics.py             rolling stats + GPU sampler + vLLM /metrics scraper
ui/
  index.html
  style.css
  js/                    one plain script per tab (core.js first, main.js last)
```

## 4. UI tabs

1. **Overview**: GPU name, VRAM used/total, disk free, engines installed, models downloaded, models serving.
2. **Installation**: one card per engine with status (not installed / installing / ✅ installed + version / ❌ failed), Install / Reinstall / Check buttons, live install log.
3. **Model Library**: catalog + Hugging Face search. Each model shows format, size, compatible engines and the "fits" badge. For GGUF repos, pick which quant file to download.
4. **Downloads**: progress bars, speed, cancel; list of downloaded models with size and Delete.
5. **Serve**: pick a downloaded model, then an engine (only compatible ones), then options (context length, GPU memory %, quantization, max concurrent sequences). Start / Stop, live engine log, health status.
6. **Playground**: chat with any served model (streaming), with system prompt, temperature, max tokens; shows TTFT, tokens/s and token counts for each reply.
7. **Endpoints**: public base URL (`https://<RUNPOD_POD_ID>-7860.proxy.runpod.net/v1`), list of served model names, copy-ready snippets (curl, Python `openai`, JavaScript).
8. **Logs**: table of every `/v1` request: time, model, engine, client IP, status, prompt and completion tokens, TTFT, total latency, tokens/s. Filter by model or status; click a row for details. Storing prompt and response text is an on/off setting.
9. **Metrics**: charts for requests/min, tokens/s, TTFT p50/p95, latency p50/p95, errors, GPU util / VRAM / temp / power, and for vLLM also running/waiting requests and KV-cache usage.

## 5. Gateway behaviour

- Exposes `/v1/models`, `/v1/chat/completions`, `/v1/completions`, `/v1/embeddings` (when supported).
- Routes by the `model` field to whichever engine is serving that model.
- Supports streaming (SSE) end to end and measures TTFT on the first chunk.
- Reads token usage from the engine response, asking for `stream_options.include_usage` when streaming.
- Logs every request to SQLite and updates the in-memory metrics.
- Auth middleware hook is present but disabled (v1).

## 6. Build phases (each phase is tested on a real pod before moving on)

Status: Phases 1–4 built and tested on a pod (served and chatted with a GGUF via Ollama). Phase 5 built
(`app/reqlog.py`: request log in SQLite, 30-day retention, optional prompt/answer text; metrics endpoint; GPU and
engine-gauge sampler kept in memory for 24 h; Logs + Metrics tabs) together with vision support (detection per repo,
Vision badges, mmproj auto-select for llama.cpp, image upload in the Playground, vision catalog group); awaiting pod test.
Repo polish done: MIT license, docs/, tests/ + CI, contributor templates, failure explanations, UI split per tab.
Planned next: see "Development phase" in README.md.

| Phase | Scope | Done when |
|---|---|---|
| 1 | `setup.sh`, `start.sh`, FastAPI skeleton, job runner, Overview + Installation tabs, installers for all 4 engines | Fresh pod: one command, then the UI opens through the RunPod URL, each engine installs from the UI with a live log, and status survives a restart |
| 2 | Catalog, HF search, format detection, VRAM fit, download manager, Library + Downloads tabs | The target Qwen models download (safetensors and one GGUF quant), with progress, cancel and delete working |
| 3 | Engine adapters + Serve tab (vLLM first, then llama.cpp, Ollama, TabbyAPI) | A 27B abliterated model is served on vLLM (FP8) on a 48 GB card, and a GGUF is served on llama.cpp |
| 4 | Gateway, Playground, Endpoints tab | Chat works in the UI, and a curl from another machine works against the public URL |
| 5 | Request logging, metrics collection, Logs + Metrics tabs | Requests appear in Logs, and the charts update live under load |

## 7. Known risks / notes

- **No auth in v1**: anyone who learns the pod URL can use the GPU and the control panel. Add auth before sharing the URL widely.
- **RunPod proxy timeout**: the HTTP proxy drops requests that stay silent for about 100 s. Prefer streaming for long generations.
- **llama.cpp CUDA build** takes several minutes the first time. It is cached in `/workspace`, so it is built only once per volume.
- **vLLM GGUF support** is limited. GGUF models are served with llama.cpp or Ollama, not vLLM.
- **Disk**: a 27B BF16 checkpoint is ~55 GB. The pod volume should be at least 150–200 GB.
- **Gated / private HF repos**: need an HF token, set in Settings.
