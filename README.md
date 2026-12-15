# Inference-LLM

<p align="center">
  <a href="https://github.com/ahmadsaeeduddin/Inference-LLM/actions/workflows/tests.yml"><img src="https://github.com/ahmadsaeeduddin/Inference-LLM/actions/workflows/tests.yml/badge.svg" alt="tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-415816" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/python-3.12-415816" alt="Python 3.12">
  <img src="https://img.shields.io/badge/engines-vLLM%20%C2%B7%20llama.cpp%20%C2%B7%20Ollama%20%C2%B7%20TabbyAPI-415816" alt="engines">
</p>

<p align="center">
  <img src="docs/showcase/showcase.gif" alt="Inference-LLM in 40 seconds: one-command setup, engine install, model library with VRAM fit, serving, a vision chat in the Playground, metrics, and the OpenAI-compatible endpoint" width="100%">
</p>
<p align="center"><sub>40-second tour. For full quality, open <a href="docs/showcase/index.html"><code>docs/showcase/index.html</code></a> in a browser (Space pauses, ← → jump between scenes). The data shown is sample data.</sub></p>

**Instant local LLM control for your GPU pod.** Run one command on a fresh GPU machine and get a web
control panel for the rest: install inference engines, download models, serve them, chat with them,
and share an OpenAI-compatible endpoint. Every request is logged and charted.

```bash
git clone https://github.com/ahmadsaeeduddin/Inference-LLM.git /workspace/Inference-LLM
bash /workspace/Inference-LLM/setup.sh
```

Then open `https://<POD_ID>-7860.proxy.runpod.net`. No SSH sessions, no hand-written `vllm serve`
flags, no Docker images to rebuild.

> **Status: in active development.** Built and tested on RunPod (NVIDIA A40 48 GB, RTX 6000 Ada /
> L40 48 GB, 32 GB cards). Quick setup on other cloud GPU providers and on your own laptop or
> workstation is the next target. See [Development phase](#development-phase).

---

## Why this exists

Renting a GPU pod is easy. Getting a model running on it is not. You have to:

- choose an engine,
- fight its CUDA and torch versions,
- work out whether the model fits in VRAM,
- download 30 GB without losing progress,
- remember the right flags,
- expose a port,
- and find out why the client gets `invalid model name`.

Then the pod restarts and half of it is gone.

Inference-LLM turns that into a repeatable, point-and-click workflow:

| Problem | What Inference-LLM does |
|---|---|
| Every pod starts from zero | **One idempotent bootstrap** (`setup.sh`). Safe to re-run after a pod restart. Everything lives on the persistent volume. |
| Engines conflict with each other | **Each engine gets its own isolated environment** (vLLM, llama.cpp, Ollama, TabbyAPI). Install, reinstall or check versions from the UI with a live log. |
| "Will this model fit?" | **Hugging Face repo inspection.** Detects the format (safetensors, FP8, AWQ, GPTQ, GGUF, EXL2), lists the quantized variants, estimates size, labels VRAM fit for *your* GPU, and shows which engines can run it. |
| Hand-tuned launch commands | **Serve from a form.** Pick model → engine → options, with sensible defaults (context length, GPU memory, reasoning parser, vision projector, images per prompt). |
| Different APIs per engine | **One OpenAI-compatible gateway** at `/v1`. It routes by `model` name, so clients never need to know which engine is behind it. |
| No visibility | **Built-in request logs and metrics.** TTFT, latency p95, tokens/s, errors, GPU utilisation, VRAM, temperature and power, all charted in the panel. No Prometheus or Grafana to set up. |
| Sharing a model is fiddly | **Endpoints page** with the public URL and copy-ready `curl`, Python and JavaScript snippets, including image input. CORS is enabled on `/v1`, so browser tools can call it directly. |

## Strong points

- **One command, then all in the browser.** After `setup.sh`, everything else is done from the panel.
- **Survives pod restarts.**
  - Models, engines, settings, logs and the SQLite database all live under `/workspace`.
  - Running engines keep serving while the panel restarts; the panel re-attaches to them.
- **Four engines behind one API:**
  - **vLLM** for production throughput;
  - **llama.cpp** for GGUF and low VRAM;
  - **Ollama** for its one-click model library;
  - **TabbyAPI** for EXL2.
- **Works with any Hugging Face model.**
  - Ships with a curated catalog: Qwen3 targets, small test models, and vision models from the Qwen-VL, Gemma 3, Mistral Small and GLM-V families.
  - You can also paste any repo ID or search the Hub, filtered by format.
- **Vision (image input) built in.**
  - vLLM vision models work as-is.
  - For llama.cpp, the matching `mmproj` projector is picked automatically.
  - The Playground accepts paste, drag-and-drop or attached images.
- **Reasoning-model aware.**
  - Reasoning parsers (`qwen3`, `glm45`) are suggested per model.
  - The Playground shows the thinking separately from the answer.
- **Observability included.**
  - Every `/v1` call is stored: model, client, status, TTFT, latency, tokens and tokens/s.
  - Prompt and response storage is optional.
  - You can filter, inspect and export the log to CSV.
- **No build step, few dependencies.**
  - FastAPI backend, plain HTML/JS/CSS frontend.
  - `uv` manages every Python environment.
- **Honest about resources.** The panel reads the pod's own cgroup limits, so RAM and CPU show your share, not the host machine's.

## Screenshots

![The Overview page on a RunPod A40 pod: GPU, VRAM, the pod's own RAM share, storage, installed engines and active deployments](docs/screenshots/overview.png)
<p align="center"><sub>The real Overview page on an NVIDIA A40 pod, with the pod ID and URL blurred.</sub></p>

## Quick start

### On RunPod (recommended today)

1. Create a pod with an NVIDIA GPU and a **network volume mounted at `/workspace`**.
2. Expose **HTTP port 7860** in the pod template.
3. In the pod terminal:

   ```bash
   cd /workspace
   git clone https://github.com/ahmadsaeeduddin/Inference-LLM.git
   bash Inference-LLM/setup.sh
   ```

4. Open the URL it prints: `https://<RUNPOD_POD_ID>-7860.proxy.runpod.net`.

**After a pod restart:** `bash /workspace/Inference-LLM/setup.sh`. This reinstalls the system
packages the container lost; everything on the volume is reused.

### On another cloud GPU or your own machine (in development)

Any Linux machine with an NVIDIA GPU and `apt` should work (Ubuntu, Debian, WSL2 with CUDA). Point the
data root at a folder you own:

```bash
export ILLM_ROOT="$HOME/illm"          # where models, engines and state live
git clone https://github.com/ahmadsaeeduddin/Inference-LLM.git
bash Inference-LLM/setup.sh
# open http://127.0.0.1:7860
```

This path is less tested than RunPod. Please open an issue if a step fails on your setup.

## Typical workflow

![The model library: search Hugging Face, see the format and size of each model and whether it fits your GPU, then download](docs/showcase/poster.png)

1. **Engines** → install vLLM and/or llama.cpp, Ollama, TabbyAPI. Each one installs in the background with a live log.
2. **Models** → pick from the catalog or search Hugging Face. Choose a variant (FP8, GGUF quant, …) and download it. Progress survives page reloads.
3. **Serve** → choose the model and a compatible engine, adjust options, then start. Status goes `starting → ready`.
4. **Playground** → chat with it, attach images to vision models, and watch TTFT and tokens/s per reply.
5. **Endpoints** → copy the public base URL and snippets for your app.
6. **Logs / Metrics** → see every request and how the GPU is coping.

## Using the API

The gateway is OpenAI-compatible, so any OpenAI SDK or tool works:

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://<POD_ID>-7860.proxy.runpod.net/v1",
    api_key="not-needed-yet",
)

reply = client.chat.completions.create(
    model="GLM-4.6V-Flash",            # the served name, as listed by GET /v1/models
    messages=[{"role": "user", "content": "Hello!"}],
)
print(reply.choices[0].message.content)
```

```bash
curl https://<POD_ID>-7860.proxy.runpod.net/v1/models
```

- Streaming, token usage and image inputs (`image_url` with a URL or base64 data URI) are passed through to the engine.
- `/v1/models` also reports whether each model accepts images.

## Architecture

```
setup.sh ──► system deps + uv + panel venv ──► start.sh (panel on :7860)

Control panel (FastAPI, single process, port 7860)
 ├─ /        UI (static HTML/JS/CSS)
 ├─ /api/*   control API (engines, models, downloads, deployments, logs, metrics)
 └─ /v1/*    OpenAI-compatible gateway ─► routes by model name, logs every call

Engines (internal ports 9001–9099, reached only through the gateway)
 ├─ vLLM        own venv          /workspace/engines/vllm
 ├─ llama.cpp   built with CUDA   /workspace/engines/llama.cpp
 ├─ Ollama      official binary   models in /workspace/ollama
 └─ TabbyAPI    own venv          /workspace/engines/tabbyapi
```

### Data layout (`ILLM_ROOT`, default `/workspace`)

| Path | Contents |
|---|---|
| `models/` | Hugging Face downloads, one copy shared by all engines |
| `engines/` | Engine installs |
| `ollama/` | Ollama model store |
| `hf-cache/` | Hugging Face cache |
| `illm/` | Panel venv, `app.db` (deployments, request log), `settings.json`, logs |

### Repository layout

| Path | Purpose |
|---|---|
| `setup.sh`, `start.sh` | Bootstrap and panel process manager (`start`, `stop`, `restart`, `status`, `logs`, `fg`) |
| `scripts/install/*.sh` | Per-engine installers |
| `app/` | Backend: catalog and HF inspection, downloads, installer, serving, gateway, request log and metrics |
| `app/engines/` | One adapter per engine (launch flags, health, defaults) |
| `app/failures.py` | Turns engine crash logs into plain-English reasons |
| `config/catalog.yaml` | Curated model catalog: edit to add your own |
| `config/settings.example.json` | Every panel setting with its default |
| `ui/` | Frontend: `index.html`, `style.css`, and `js/`, one plain script per tab (no build step) |
| `tests/` | Unit tests (no GPU needed); run with `pytest` |
| `docs/` | Guides: getting started, vision, API, configuration, troubleshooting |

## Operations

```bash
bash start.sh status     # is the panel up? prints local and public URLs
bash start.sh restart    # restart the panel; served models keep running
bash start.sh logs       # follow the panel log
bash start.sh stop
```

| Variable | Default | Meaning |
|---|---|---|
| `ILLM_ROOT` | `/workspace` | Data root (put it on persistent storage) |
| `ILLM_PORT` | `7860` | Panel and gateway port |
| `PANEL_PYTHON` | `3.12` | Python version for the panel venv |

The Hugging Face token and engine versions are set in the panel's **Settings**. See [docs/configuration.md](docs/configuration.md) for every option.

## Documentation

| Guide | |
|---|---|
| [Getting started](docs/getting-started.md) | From a fresh pod to a model answering on a public URL |
| [Vision models](docs/vision.md) | Sending images to Qwen-VL, Gemma 3, Mistral Small and GLM-V |
| [Using the API](docs/api.md) | Python, JavaScript, curl, streaming, thinking models |
| [Configuration](docs/configuration.md) | Environment variables, settings, catalog, data layout |
| [Troubleshooting](docs/troubleshooting.md) | Out of memory, failed starts, port in use, CORS, line endings |

## Supported hardware

- **Tested:**
  - NVIDIA A40 48 GB;
  - RTX 6000 Ada and L40/L40S 48 GB;
  - 32 GB cards.
- **Larger GPUs** should work. Smaller ones work with GGUF or 4-bit models.
- **VRAM fit labels** are guidance only: the KV cache and context length also use VRAM.
- **Not supported:** AMD/ROCm and Apple Silicon.

## Development phase

### Done

- [x] One-command bootstrap, engine installer, model library, downloads
- [x] Serving on vLLM, llama.cpp and Ollama; Playground; shareable endpoints
- [x] Request logs, metrics charts, vision (image input) models
- [x] Plain-English reasons when an engine fails to start
- [x] Unit tests with CI, docs, contributing guide, MIT license

### Yet to be developed

These are planned but **not built yet**. Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

| Feature | What it will do |
|---|---|
| **Authentication** | API keys for `/v1` (created and revoked in Settings), a password for the panel. *Today the panel and API are open to anyone with the URL.* |
| **One-click RunPod template / Docker image** | Deploy from RunPod's template list without a terminal. The same image runs on Vast.ai, Lambda, Paperspace and bare-metal servers. |
| **Laptop / workstation mode** | A tested path for desktop Linux and WSL2: smaller default models, with Ollama and llama.cpp first when VRAM is under 16 GB. |
| **Multi-GPU control** | Choose which GPU each model runs on. Split one model across 2× / 4× GPUs (tensor parallel) from the Serve form. |
| **More input types** | Audio (speech-to-text models) and video input in the Playground and the API. |
| **Usage per API key** | Token and request counts per key, for sharing one pod between people or apps. |
| **More screenshots** | Real screenshots of Serve, Playground and Metrics next to the Overview one. |
| **TabbyAPI end-to-end testing** | Verify EXL2 / EXL3 serving on a real pod. |

## Security notice

There is **no authentication yet**. Anyone who has your pod URL can use the panel and the API.

- Don't put a pod with this panel on a URL you share publicly until API keys land.
- Stop the pod when you're not using it.
- Details and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Contributing

Bug reports, catalog additions and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); security issues go through [SECURITY.md](SECURITY.md). Changes are listed in the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE)
