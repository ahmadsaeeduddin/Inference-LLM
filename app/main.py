"""Inference-LLM control panel: FastAPI app serving the UI and the control API."""
from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.types import Receive, Scope, Send

from . import __version__, settings

settings.ensure_dirs()

from . import catalog, downloads, gateway, installer, jobs, ollama_daemon, reqlog, serving, system  # noqa: E402
from .errors import UserError  # noqa: E402


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    jobs.manager.init()
    await serving.manager.init()
    reqlog.start()
    yield
    await reqlog.stop()
    await serving.manager.shutdown()  # engines keep running; the panel re-attaches on next start
    await gateway.close()


app = FastAPI(title="Inference-LLM Control Panel", version=__version__, lifespan=lifespan)


class _ApiCORS(CORSMiddleware):
    """CORS for the OpenAI-compatible API only (/v1/*), so web pages on other
    origins (e.g. a local tool at http://127.0.0.1:8766) can call it from the
    browser. The control API (/api/*) stays same-origin."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope.get("path", "").startswith("/v1"):
            await super().__call__(scope, receive, send)
        else:
            await self.app(scope, receive, send)


app.add_middleware(
    _ApiCORS,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    max_age=600,
)


@app.exception_handler(UserError)
async def _user_error(_req: Request, exc: UserError):
    return JSONResponse({"detail": str(exc)}, status_code=exc.status)


# ---------------------------------------------------------------- system
@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/system")
def get_system():
    return system.summary()


# ---------------------------------------------------------------- engines
@app.get("/api/engines")
def get_engines():
    return installer.all_status()


@app.post("/api/engines/{name}/install")
async def install_engine(name: str):
    return await installer.install(name)


@app.post("/api/engines/{name}/check")
async def check_engine(name: str):
    return await installer.deep_check(name)


@app.post("/api/engines/{name}/uninstall")
async def uninstall_engine(name: str):
    return await installer.uninstall(name)


# ---------------------------------------------------------------- jobs
@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    j = jobs.manager.get_dict(job_id)
    if not j:
        raise HTTPException(404, "Job not found")
    return j


@app.get("/api/jobs/{job_id}/log")
def get_job_log(job_id: str, offset: int | None = None, tail: int | None = None):
    r = jobs.manager.read_log(job_id, offset, tail)
    if r is None:
        raise HTTPException(404, "Job not found")
    return r


@app.post("/api/jobs/{job_id}/cancel")
async def cancel_job(job_id: str):
    return {"cancelled": await jobs.manager.cancel(job_id)}


# ---------------------------------------------------------------- library
@app.get("/api/catalog")
def get_catalog():
    return catalog.load_catalog()


@app.get("/api/hf/search")
def hf_search(q: str, format: str = "", limit: int = 40):
    return catalog.search(q, format, limit)


@app.get("/api/hf/versions")
def hf_versions(repo: str):
    return catalog.versions(repo)


@app.get("/api/hf/inspect")
def hf_inspect(repo: str, refresh: bool = False):
    return downloads.annotate(catalog.inspect(repo, refresh=refresh))


# ---------------------------------------------------------------- downloads
class HFDownload(BaseModel):
    repo: str
    variant_id: str


class OllamaPull(BaseModel):
    name: str


@app.post("/api/downloads/hf")
async def download_hf(body: HFDownload):
    return await downloads.start_hf(body.repo, body.variant_id)


@app.post("/api/downloads/ollama")
async def download_ollama(body: OllamaPull):
    return await downloads.start_ollama_pull(body.name)


@app.get("/api/downloads")
def get_downloads():
    kinds = ["download", "ollama-pull"]
    return {
        "active": [j.to_dict() for j in jobs.manager.active() if j.kind in kinds],
        "recent": [j for j in jobs.manager.recent(kinds, 10) if j["status"] not in jobs.ACTIVE],
        "local": downloads.list_local(),
        "disk": system.disk_usage(settings.MODELS),
    }


@app.delete("/api/models/local/{local_id}")
async def delete_local_model(local_id: str):
    await downloads.delete_local(local_id)
    return {"deleted": local_id}


@app.get("/api/ollama/models")
async def ollama_models():
    return await ollama_daemon.list_models()


@app.delete("/api/ollama/models")
async def delete_ollama_model(name: str):
    await ollama_daemon.delete_model(name)
    return {"deleted": name}


# ---------------------------------------------------------------- serving (Phase 3)
class DeploymentIn(BaseModel):
    source_key: str
    engine: str
    served_name: str = ""
    options: dict = {}


@app.get("/api/serve/sources")
async def serve_sources():
    return await serving.list_sources()


@app.get("/api/deployments")
def list_deployments():
    return serving.manager.list()


@app.post("/api/deployments")
async def create_deployment(body: DeploymentIn):
    return await serving.manager.create(body.source_key, body.engine, body.served_name, body.options)


@app.post("/api/deployments/{dep_id}/stop")
async def stop_deployment(dep_id: str):
    return await serving.manager.stop(dep_id)


@app.post("/api/deployments/{dep_id}/restart")
async def restart_deployment(dep_id: str):
    return await serving.manager.restart(dep_id)


@app.delete("/api/deployments/{dep_id}")
async def remove_deployment(dep_id: str):
    await serving.manager.remove(dep_id)
    return {"removed": dep_id}


@app.get("/api/deployments/{dep_id}/log")
def deployment_log(dep_id: str, offset: int | None = None):
    return serving.manager.read_log(dep_id, offset)


# ---------------------------------------------------------------- request log + metrics (Phase 5)
@app.get("/api/requests")
def list_requests(limit: int = 100, before_id: int | None = None, model: str = "", status: str = "", q: str = ""):
    return reqlog.list_requests(limit, before_id, model, status, q)


@app.get("/api/requests.csv")
def requests_csv(model: str = "", status: str = "", q: str = ""):
    return Response(reqlog.export_csv(model, status, q), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="requests.csv"'})


@app.get("/api/requests/{rid}")
def get_request(rid: int):
    row = reqlog.get_request(rid)
    if not row:
        raise HTTPException(404, "Request not found")
    return row


@app.delete("/api/requests")
def clear_requests():
    reqlog.clear()
    return {"cleared": True}


@app.get("/api/metrics")
def get_metrics(range: str = "1h", model: str = ""):  # noqa: A002 - query parameter name
    return reqlog.metrics(range, model)


# ---------------------------------------------------------------- gateway (Phase 4): /v1/*
app.include_router(gateway.router)


# ---------------------------------------------------------------- settings
class SettingsIn(BaseModel):
    hf_token: str | None = None
    vllm_version: str | None = None
    vllm_python: str | None = None
    tabby_python: str | None = None
    llamacpp_ref: str | None = None
    ollama_context_length: str | None = None
    log_content: str | None = None


@app.get("/api/settings")
def get_settings():
    return settings.public()


@app.put("/api/settings")
def put_settings(body: SettingsIn):
    try:
        settings.update(body.model_dump(exclude_none=True))
    except ValueError as e:
        raise UserError(str(e)) from e
    catalog.clear_cache()  # gated repos may become readable with a new token
    return settings.public()


# ---------------------------------------------------------------- UI (mounted last)
app.mount("/", StaticFiles(directory=settings.REPO_DIR / "ui", html=True), name="ui")
