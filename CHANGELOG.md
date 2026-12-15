# Changelog

All notable changes to this project are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

_Nothing yet._

## [0.1.0] - 2026-12-15

First public version.

### Added
- One-command bootstrap (`setup.sh`) and panel process manager (`start.sh`); everything persists under `/workspace`.
- Engine installer for vLLM, llama.cpp (CUDA build), Ollama and TabbyAPI, each in its own environment, with live logs.
- Model library:
  - curated catalog and Hugging Face search with a format filter;
  - repo inspection (safetensors, FP8, AWQ, GPTQ, GGUF, EXL2), quantized versions, and a VRAM fit label per variant;
  - vision detection.
- Downloads with progress, speed, ETA, cancel and resume; Ollama library pulls; importing a GGUF into Ollama.
- Serve form with per-engine options and smart defaults (reasoning parser, FP8 on load, context length, mmproj, images per prompt). Deployments keep running across panel restarts.
- OpenAI-compatible gateway at `/v1` with routing by model name, streaming and usage injection. CORS is enabled for `/v1` only.
- Playground with streaming, a thinking/answer split, image attachments (paste, drop, attach), TTFT and tokens/s.
- Endpoints page with copy-ready curl, Python and JavaScript snippets.
- Request logs (filter, detail, CSV export, optional content logging) and metrics charts (latency, TTFT, throughput, errors, GPU, VRAM, power, KV cache).
- RAM and CPU figures read from the pod's cgroup limits instead of the host machine's.
- README with an animated showcase and a real screenshot of the Overview page.
- MIT license, contributing guide, security policy, issue and pull request templates.
- Documentation in `docs/`: getting started, vision models, API usage, configuration, troubleshooting.
- Unit tests (`tests/`, no GPU needed) and a GitHub Actions workflow that runs them on every push and pull request.
- Plain-English reasons when an engine fails to start: out of memory, context too long, port in use, trust remote code, unknown architecture, gated repo and more (`app/failures.py`).
- `config/settings.example.json` documenting every setting.
- `.gitattributes` keeps shell scripts LF-only, so a Windows checkout cannot break them on the pod.

### Changed
- The frontend is split from one 1,800-line `app.js` into one file per tab under `ui/js/`, still with no build step.
- Type hints on the engine adapters, gateway, jobs and request log.

[Unreleased]: https://github.com/ahmadsaeeduddin/Inference-LLM/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ahmadsaeeduddin/Inference-LLM/releases/tag/v0.1.0
