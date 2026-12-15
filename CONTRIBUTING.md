# Contributing to Inference-LLM

Thanks for helping! Bug reports, docs fixes, new catalog models and code are all welcome.

## Ways to help

- **Report a bug** with the [bug form](https://github.com/ahmadsaeeduddin/Inference-LLM/issues/new?template=bug_report.yml). Include your GPU, the engine, the model and the engine log.
- **Add a model to the catalog.** Edit [`config/catalog.yaml`](config/catalog.yaml) and say in the PR which GPU you served it on.
- **Pick an item** from the [development phase list](README.md#development-phase) in the README.

## Project layout in one minute

| Path | What lives there |
|---|---|
| `app/main.py` | FastAPI app: control API (`/api/*`) and the UI mount |
| `app/gateway.py` | OpenAI-compatible `/v1/*` gateway (routing, streaming, request logging) |
| `app/engines/` | One adapter per engine: option schema, smart defaults, launch command |
| `app/serving.py` | Deployments: start, watch, stop, restart, re-attach after a panel restart |
| `app/catalog.py` | Hugging Face inspection: formats, variants, size, VRAM fit, vision |
| `app/reqlog.py` | Request log (SQLite) and metrics |
| `app/failures.py` | Plain-English explanations for engine start failures |
| `ui/js/` | Frontend, one plain script per tab. `core.js` loads first and `main.js` last. |
| `scripts/install/` | Engine installers (bash, run on the pod) |
| `tests/` | Unit tests (no GPU needed) |

## Development setup

You do not need a GPU to work on most of the code.

```bash
python -m venv .venv && source .venv/bin/activate    # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
pytest                                                # runs in about a second
```

To run the panel itself (Linux/WSL, ideally with an NVIDIA GPU):

```bash
export ILLM_ROOT="$HOME/illm-dev"
bash setup.sh            # then open http://127.0.0.1:7860
bash start.sh restart    # after backend changes; the UI just needs a browser refresh
```

## Guidelines

- **Keep it simple.** The frontend has no build step and no framework; please keep it that way.
- **New engine option?** Add it to the engine's `options` list in `app/engines/<engine>.py`. The Serve form renders it automatically. Map it to a flag in `command()` and add a test in `tests/test_engines.py`.
- **New failure pattern?** Add a rule to `app/failures.py` with a test case in `tests/test_failures.py`.
- **UI changes:** bump the `?v=` number on the script and style tags in `ui/index.html` so browsers fetch the new files.
- **Shell scripts must stay LF**; `.gitattributes` handles this.
- Never commit tokens, pod URLs or `settings.json`.

## Pull requests

1. Fork, then create a branch from `main`.
2. Make the change and add or adjust tests.
3. Run `pytest`.
4. Open the PR and fill in the template. Say which GPU and engine you tested on, if you did.
5. Add a line to the `Unreleased` section of [`CHANGELOG.md`](CHANGELOG.md).
