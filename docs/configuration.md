# Configuration

Most things are set in the panel. This page lists everything that can be changed, and where.

## Environment variables

Set these before `setup.sh` / `start.sh`, e.g. `ILLM_ROOT=$HOME/illm bash setup.sh`.

| Variable | Default | Meaning |
|---|---|---|
| `ILLM_ROOT` | `/workspace` | Data root: models, engines, database, settings, logs. Put it on persistent storage. |
| `ILLM_PORT` | `7860` | Port of the panel and the `/v1` gateway |
| `ILLM_OLLAMA_PORT` | `11434` | Port of the internal Ollama daemon |
| `PANEL_PYTHON` | `3.12` | Python version for the panel's own virtual environment |

## Panel settings

Set in **Settings** (plus the logging switch on **Logs**). They are stored in `<ILLM_ROOT>/illm/settings.json`.
[`config/settings.example.json`](../config/settings.example.json) shows every key with its default.

| Key | Default | Meaning |
|---|---|---|
| `hf_token` | empty | Hugging Face token for gated or private repos. Never sent back to the browser. |
| `vllm_version` | empty = latest | Pin a vLLM version, e.g. `0.11.0`. Applies on the next install or reinstall. |
| `vllm_python` | `3.12` | Python version for vLLM's environment |
| `tabby_python` | `3.11` | Python version for TabbyAPI's environment |
| `llamacpp_ref` | empty = master | Git tag or branch of llama.cpp to build, e.g. `b6500` |
| `ollama_context_length` | `8192` | Context length for all Ollama models. Applies the next time an Ollama model is started. |
| `log_content` | `0` | `1` = store prompt and answer text in the request log (**Logs → Save prompt & answer text**) |

## Model catalog

[`config/catalog.yaml`](../config/catalog.yaml) is the curated list shown in **Model Library**. Add your own groups or models:

```yaml
groups:
  - name: My models
    description: Shown above the list
    models:
      - repo: Qwen/Qwen3-0.6B
        title: Qwen3 0.6B          # optional
        notes: Tiny, for testing    # optional
```

Restart the panel (`bash start.sh restart`) after editing it.

## Engine options

Per-model options (context length, GPU memory, quantization, parsers, mmproj, extra arguments…) are set on the **Serve** form, and stored with each deployment.

- **Extra arguments** are passed to the engine as-is, except `--host` and `--port`, which the panel manages.

## Where things live

| Path under `ILLM_ROOT` | Contents |
|---|---|
| `models/` | Hugging Face downloads (one folder per model variant) |
| `engines/` | vLLM, llama.cpp and TabbyAPI installs |
| `ollama/` | Ollama's model store |
| `hf-cache/` | Hugging Face cache |
| `illm/app.db` | Deployments, jobs and the request log (SQLite) |
| `illm/settings.json` | Panel settings |
| `illm/logs/` | Panel, install and engine logs |
