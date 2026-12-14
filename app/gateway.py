"""OpenAI-compatible gateway (Phase 4): one public /v1 API in front of every deployment.

Clients pick a model with the `model` field (= the deployment's served name); the gateway forwards the
request to that engine's internal port and streams the answer back. Phase 5 hooks request logging and
metrics into `_finish()`.
"""
from __future__ import annotations

import time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from . import serving

router = APIRouter()
FORWARD = {"chat/completions", "completions", "embeddings"}
_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(connect=10, read=None, write=60, pool=None),
                                    limits=httpx.Limits(max_connections=500, max_keepalive_connections=50))
    return _client


async def close() -> None:
    if _client is not None:
        await _client.aclose()


def _error(status: int, message: str, code: str | None = None, typ: str = "invalid_request_error") -> JSONResponse:
    return JSONResponse({"error": {"message": message, "type": typ, "code": code}}, status_code=status)


def check_auth(_request: Request) -> JSONResponse | None:
    """Auth hook. Security is deferred (see PLAN.md): every request is allowed for now."""
    return None


def _finish(info: dict) -> None:
    """Called once per request with timing/usage info. Phase 5 stores it for the Logs and Metrics tabs."""


@router.get("/v1/models")
async def list_models(request: Request):
    if (denied := check_auth(request)) is not None:
        return denied
    return {"object": "list", "data": [
        {"id": d.served_name, "object": "model", "created": int(d.ready or d.created or 0),
         "owned_by": d.engine, "engine": d.engine, "source": d.title}
        for d in serving.manager.ready()]}


@router.post("/v1/{path:path}")
async def forward(path: str, request: Request):
    if (denied := check_auth(request)) is not None:
        return denied
    if path not in FORWARD:
        return _error(404, f"Unsupported endpoint /v1/{path}. Supported: " + ", ".join(f"/v1/{p}" for p in sorted(FORWARD)))
    try:
        body = await request.json()
        assert isinstance(body, dict)
    except Exception:  # noqa: BLE001
        return _error(400, "Request body must be a JSON object")

    name = body.get("model")
    dep = serving.manager.route(name)
    if dep is None:
        available = [d.served_name for d in serving.manager.ready()]
        if not available:
            return _error(503, "No model is being served. Start one on the Serve tab.", "no_model_ready")
        return _error(404, f"Model '{name}' is not being served. Available: {', '.join(available)}", "model_not_found")

    base, upstream_model = serving.manager.upstream(dep)
    body["model"] = upstream_model
    stream = bool(body.get("stream"))
    if stream and path in ("chat/completions", "completions"):
        opts = body.get("stream_options") if isinstance(body.get("stream_options"), dict) else {}
        opts.setdefault("include_usage", True)  # token counts in the last chunk (for stats)
        body["stream_options"] = opts
    url = f"{base}/v1/{path}"
    info = {"model": dep.served_name, "engine": dep.engine, "path": path, "stream": stream,
            "client": request.client.host if request.client else None, "start": time.time()}

    if not stream:
        try:
            r = await client().post(url, json=body)
        except httpx.HTTPError as e:
            info.update(status=502, error=str(e))
            _finish(info)
            return _error(502, f"{dep.engine} did not answer: {e}", "upstream_error", "server_error")
        info.update(status=r.status_code, end=time.time())
        try:
            info["usage"] = r.json().get("usage")
        except ValueError:
            pass
        _finish(info)
        return Response(r.content, status_code=r.status_code, media_type=r.headers.get("content-type", "application/json"))

    try:
        upstream = await client().send(client().build_request("POST", url, json=body), stream=True)
    except httpx.HTTPError as e:
        info.update(status=502, error=str(e))
        _finish(info)
        return _error(502, f"{dep.engine} did not answer: {e}", "upstream_error", "server_error")
    if upstream.status_code >= 400:
        content = await upstream.aread()
        await upstream.aclose()
        info.update(status=upstream.status_code, end=time.time())
        _finish(info)
        return Response(content, status_code=upstream.status_code,
                        media_type=upstream.headers.get("content-type", "application/json"))

    async def relay():
        info["status"] = upstream.status_code
        try:
            async for chunk in upstream.aiter_bytes():
                if "first_byte" not in info:
                    info["first_byte"] = time.time()
                info["tail"] = (info.get("tail", b"") + chunk)[-4096:]  # last chunks carry usage
                yield chunk
        finally:
            await upstream.aclose()
            info["end"] = time.time()
            _finish(info)

    return StreamingResponse(relay(), status_code=upstream.status_code, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
