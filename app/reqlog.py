"""Request log + metrics (Phase 5).

The gateway calls `record(info)` once per API request. Rows are queued in memory and written to SQLite
in batches by a background task, so logging never slows a request down. A second task samples the GPU
and the engines' own load gauges every few seconds for the Metrics tab (kept in memory, last 24 h).
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import re
import time
from collections import deque
from collections.abc import Iterator
from typing import Any

import httpx

from . import db, settings, system

RETENTION_DAYS = 30
CONTENT_CAP = 64_000           # max characters of prompt / response text stored per request
SAMPLE_EVERY = 5               # seconds between GPU / engine samples
SAMPLES_KEEP = 24 * 3600 // SAMPLE_EVERY

_queue: list[tuple] = []
_inflight: dict[str, int] = {}
_samples: deque = deque(maxlen=SAMPLES_KEEP)
_tasks: list[asyncio.Task] = []

COLS = ("ts", "model", "engine", "path", "stream", "client", "status", "error", "ttft_ms", "total_ms",
        "prompt_tokens", "completion_tokens", "tps", "images", "request", "response")
LIST_COLS = ("id",) + COLS[:-2]


# ---------------------------------------------------------------- called by the gateway
def started(model: str) -> None:
    _inflight[model] = _inflight.get(model, 0) + 1


def ended(model: str) -> None:
    _inflight[model] = max(0, _inflight.get(model, 0) - 1)


def inflight() -> dict[str, int]:
    return {k: v for k, v in _inflight.items() if v}


def log_content() -> bool:
    return settings.load().get("log_content") == "1"


def count_images(body: dict) -> int:
    n = 0
    for m in body.get("messages") or []:
        if isinstance(m, dict) and isinstance(m.get("content"), list):
            n += sum(1 for p in m["content"] if isinstance(p, dict) and p.get("type") in ("image_url", "input_image", "image"))
    return n


def request_text(body: dict) -> str:
    """The request as JSON, with images replaced by a placeholder (they can be megabytes of base64)."""
    def strip(v: Any) -> Any:
        if isinstance(v, dict):
            if v.get("type") in ("image_url", "input_image", "image"):
                return {"type": v.get("type"), "image_url": "[image]"}
            return {k: strip(x) for k, x in v.items()}
        if isinstance(v, list):
            return [strip(x) for x in v]
        if isinstance(v, str) and v.startswith("data:") and len(v) > 200:
            return "[data]"
        return v
    return json.dumps(strip(body), ensure_ascii=False)[:CONTENT_CAP]


def _sse_events(raw: bytes) -> Iterator[Any]:
    for line in raw.decode("utf-8", "replace").splitlines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data and data != "[DONE]":
                try:
                    yield json.loads(data)
                except ValueError:
                    continue


def usage_from_stream(tail: bytes) -> dict | None:
    usage = None
    for ev in _sse_events(tail):
        if isinstance(ev, dict) and ev.get("usage"):
            usage = ev["usage"]
    return usage


def text_from_stream(raw: bytes) -> str:
    out = []
    for ev in _sse_events(raw):
        for ch in (ev.get("choices") or []) if isinstance(ev, dict) else []:
            delta = ch.get("delta") or {}
            r = delta.get("reasoning_content") or delta.get("reasoning")
            if r:
                out.append(r)
            if delta.get("content"):
                out.append(delta["content"])
            if ch.get("text"):
                out.append(ch["text"])
    return "".join(out)[:CONTENT_CAP]


def text_from_json(raw: bytes) -> str:
    try:
        data = json.loads(raw)
    except ValueError:
        return raw.decode("utf-8", "replace")[:CONTENT_CAP]
    parts = []
    for ch in data.get("choices") or []:
        msg = ch.get("message") or {}
        for k in ("reasoning_content", "reasoning"):
            if msg.get(k):
                parts.append(f"<think>{msg[k]}</think>")
        if msg.get("content"):
            parts.append(msg["content"] if isinstance(msg["content"], str) else json.dumps(msg["content"]))
        if ch.get("text"):
            parts.append(ch["text"])
    return ("\n".join(parts) or json.dumps(data)[:2000])[:CONTENT_CAP]


def record(info: dict) -> None:
    """Queue one finished request. `info` comes from the gateway (see gateway.forward)."""
    start = info.get("start") or time.time()
    end = info.get("end") or time.time()
    usage = info.get("usage") or {}
    pt, ct = usage.get("prompt_tokens"), usage.get("completion_tokens")
    total_ms = (end - start) * 1000
    ttft_ms = (info["first_token"] - start) * 1000 if info.get("first_token") else None
    gen_s = (end - info["first_token"]) if info.get("first_token") else (end - start)
    tps = round(ct / gen_s, 2) if ct and gen_s > 0.05 else None
    status = info.get("status") or 0
    error = info.get("error")
    if not error and status >= 400 and info.get("error_body"):
        error = info["error_body"][:500]
    _queue.append((start, info.get("model"), info.get("engine"), info.get("path"), int(bool(info.get("stream"))),
                   info.get("client"), status, error, ttft_ms, total_ms, pt, ct, tps, info.get("images") or 0,
                   info.get("request_text"), info.get("response_text")))


# ---------------------------------------------------------------- background tasks
def flush() -> None:
    global _queue
    if not _queue:
        return
    rows, _queue = _queue, []
    db.executemany(f"INSERT INTO requests ({', '.join(COLS)}) VALUES ({', '.join('?' * len(COLS))})", rows)


def prune() -> None:
    db.execute("DELETE FROM requests WHERE ts < ?", (time.time() - RETENTION_DAYS * 86400,))


async def _flusher() -> None:
    last_prune = 0.0
    while True:
        await asyncio.sleep(2)
        try:
            await asyncio.to_thread(flush)
            if time.time() - last_prune > 3600:
                await asyncio.to_thread(prune)
                last_prune = time.time()
        except Exception:  # noqa: BLE001 - logging must never take the panel down
            pass


_PROM_RE = re.compile(r"^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})?\s+([-+0-9.eEnaNIf]+)")
_GAUGES = {   # engine metric name -> our name. Several names cover different engine versions.
    "vllm:num_requests_running": "running", "vllm:num_requests_waiting": "waiting",
    "vllm:gpu_cache_usage_perc": "kv_cache", "vllm:kv_cache_usage_perc": "kv_cache",
    "llamacpp:requests_processing": "running", "llamacpp:requests_deferred": "waiting",
    "llamacpp:kv_cache_usage_ratio": "kv_cache",
}


def _parse_prom(text: str) -> dict:
    out: dict[str, float] = {}
    for line in text.splitlines():
        if not line or line[0] == "#":
            continue
        m = _PROM_RE.match(line)
        if m and m.group(1) in _GAUGES:
            key = _GAUGES[m.group(1)]
            try:
                out[key] = out.get(key, 0.0) + float(m.group(3))
            except ValueError:
                pass
    return out


async def _engine_gauges(client: httpx.AsyncClient) -> dict:
    from . import serving  # late import: serving imports this module indirectly via the gateway
    out = {}
    for d in serving.manager.ready():
        if d.engine not in ("vllm", "llamacpp") or not d.port:
            continue
        try:
            r = await client.get(f"http://127.0.0.1:{d.port}/metrics")
            if r.status_code == 200:
                out[d.served_name] = _parse_prom(r.text)
        except httpx.HTTPError:
            continue
    return out


async def _sampler() -> None:
    async with httpx.AsyncClient(timeout=3) as client:
        while True:
            try:
                g = await asyncio.to_thread(system.gpu_info)
                gpus = [{"util": x.get("util"), "mem_used": x.get("mem_used"), "mem_total": x.get("mem_total"),
                         "temp": x.get("temp"), "power": x.get("power_w")} for x in g.get("gpus") or []]
                _samples.append({"t": time.time(), "gpus": gpus, "engines": await _engine_gauges(client),
                                 "inflight": inflight()})
            except Exception:  # noqa: BLE001
                pass
            await asyncio.sleep(SAMPLE_EVERY)


def start() -> None:
    _tasks.extend([asyncio.create_task(_flusher()), asyncio.create_task(_sampler())])


async def stop() -> None:
    for t in _tasks:
        t.cancel()
    await asyncio.gather(*_tasks, return_exceptions=True)
    _tasks.clear()
    flush()


# ---------------------------------------------------------------- queries for the UI
def _where(model: str = "", status: str = "", since: float | None = None, before_id: int | None = None,
           q: str = "") -> tuple[str, list]:
    parts, args = [], []
    if model:
        parts.append("model = ?")
        args.append(model)
    if status == "ok":
        parts.append("status < 400 AND status > 0")
    elif status == "error":
        parts.append("status != 499 AND (status >= 400 OR status = 0 OR error IS NOT NULL)")
    if since:
        parts.append("ts >= ?")
        args.append(since)
    if before_id:
        parts.append("id < ?")
        args.append(before_id)
    if q:
        parts.append("(request LIKE ? OR response LIKE ? OR error LIKE ? OR client LIKE ?)")
        args += [f"%{q}%"] * 4
    return (" WHERE " + " AND ".join(parts)) if parts else "", args


def list_requests(limit: int = 100, before_id: int | None = None, model: str = "", status: str = "",
                  q: str = "") -> dict:
    flush()
    where, args = _where(model, status, None, before_id, q)
    limit = max(1, min(limit, 500))
    rows = db.query(f"SELECT {', '.join(LIST_COLS)}, length(request) AS req_len, length(response) AS resp_len "
                    f"FROM requests{where} ORDER BY id DESC LIMIT ?", tuple(args + [limit]))
    models = [r["model"] for r in db.query("SELECT DISTINCT model FROM requests WHERE model IS NOT NULL ORDER BY model")]
    return {"rows": rows, "models": models, "more": len(rows) == limit, "log_content": log_content(),
            "inflight": inflight()}


def get_request(rid: int) -> dict | None:
    flush()
    rows = db.query(f"SELECT id, {', '.join(COLS)} FROM requests WHERE id = ?", (rid,))
    return rows[0] if rows else None


def export_csv(model: str = "", status: str = "", q: str = "") -> str:
    flush()
    where, args = _where(model, status, None, None, q)
    buf = io.StringIO()
    w = csv.writer(buf)
    cols = ("id",) + COLS[:-2]
    w.writerow(("time_utc",) + cols)
    for r in db.query(f"SELECT {', '.join(cols)} FROM requests{where} ORDER BY id DESC LIMIT 100000", tuple(args)):
        w.writerow((time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(r["ts"])),) + tuple(r[c] for c in cols))
    return buf.getvalue()


def clear() -> None:
    _queue.clear()
    db.execute("DELETE FROM requests")


RANGES = {"15m": (900, 15), "1h": (3600, 60), "6h": (6 * 3600, 300), "24h": (86400, 900), "7d": (7 * 86400, 3600)}


def _is_error(r: dict) -> bool:
    """499 = the caller stopped the answer (e.g. Stop in the Playground): a cancel, not an error."""
    st = r["status"] or 0
    return st != 499 and (st >= 400 or st == 0 or bool(r["error"]))


def _pct(vals: list[float], p: float) -> float | None:
    if not vals:
        return None
    vals = sorted(vals)
    k = (len(vals) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(vals) - 1)
    return vals[lo] + (vals[hi] - vals[lo]) * (k - lo)


def metrics(rng: str = "1h", model: str = "") -> dict:
    flush()
    span, step = RANGES.get(rng, RANGES["1h"])
    now = time.time()
    t0 = (now - span) // step * step + step
    where, args = _where(model, "", t0)
    rows = db.query(f"SELECT ts, model, status, error, ttft_ms, total_ms, prompt_tokens, completion_tokens, tps "
                    f"FROM requests{where} ORDER BY ts", tuple(args))
    n_buckets = int(span // step)
    buckets = [{"t": t0 + i * step, "requests": 0, "errors": 0, "tokens_out": 0, "tokens_in": 0,
                "_lat": [], "_ttft": [], "_tps": []} for i in range(n_buckets)]
    per_model: dict[str, dict] = {}
    lat, ttft, tps = [], [], []
    for r in rows:
        i = int((r["ts"] - t0) // step)
        if not 0 <= i < n_buckets:
            continue
        b = buckets[i]
        is_err = _is_error(r)
        b["requests"] += 1
        b["errors"] += is_err
        b["tokens_out"] += r["completion_tokens"] or 0
        b["tokens_in"] += r["prompt_tokens"] or 0
        pm = per_model.setdefault(r["model"] or "?", {"model": r["model"], "requests": 0, "errors": 0,
                                                      "tokens_in": 0, "tokens_out": 0, "_tps": [], "_ttft": []})
        pm["requests"] += 1
        pm["errors"] += is_err
        pm["tokens_in"] += r["prompt_tokens"] or 0
        pm["tokens_out"] += r["completion_tokens"] or 0
        if not is_err and (r["status"] or 0) < 400:  # cancelled (499) answers would skew the timings
            if r["total_ms"] is not None:
                b["_lat"].append(r["total_ms"])
                lat.append(r["total_ms"])
            if r["ttft_ms"] is not None:
                b["_ttft"].append(r["ttft_ms"])
                ttft.append(r["ttft_ms"])
                pm["_ttft"].append(r["ttft_ms"])
            if r["tps"]:
                b["_tps"].append(r["tps"])
                tps.append(r["tps"])
                pm["_tps"].append(r["tps"])
    series = []
    for b in buckets:
        series.append({
            "t": b["t"], "requests": b["requests"], "errors": b["errors"],
            "tokens_out": b["tokens_out"], "tokens_in": b["tokens_in"],
            "throughput": round(b["tokens_out"] / step, 2),
            "lat_p50": _pct(b["_lat"], .5), "lat_p95": _pct(b["_lat"], .95),
            "ttft_p50": _pct(b["_ttft"], .5), "ttft_p95": _pct(b["_ttft"], .95),
            "tps_avg": round(sum(b["_tps"]) / len(b["_tps"]), 2) if b["_tps"] else None,
        })
    total = sum(b["requests"] for b in buckets)
    errors = sum(b["errors"] for b in buckets)
    models = []
    for pm in sorted(per_model.values(), key=lambda x: -x["requests"]):
        models.append({"model": pm["model"], "requests": pm["requests"], "errors": pm["errors"],
                       "tokens_in": pm["tokens_in"], "tokens_out": pm["tokens_out"],
                       "tps_avg": round(sum(pm["_tps"]) / len(pm["_tps"]), 1) if pm["_tps"] else None,
                       "ttft_p50": _pct(pm["_ttft"], .5)})
    cutoff = now - span
    samples = [s for s in _samples if s["t"] >= cutoff]
    if len(samples) > 400:  # thin out for the browser
        k = len(samples) / 400
        samples = [samples[int(i * k)] for i in range(400)]
    return {
        "range": rng, "step": step, "start": t0, "now": now, "series": series,
        "summary": {
            "requests": total, "errors": errors, "error_rate": errors / total if total else None,
            "tokens_in": sum(b["tokens_in"] for b in buckets), "tokens_out": sum(b["tokens_out"] for b in buckets),
            "lat_p50": _pct(lat, .5), "lat_p95": _pct(lat, .95), "ttft_p50": _pct(ttft, .5), "ttft_p95": _pct(ttft, .95),
            "tps_avg": round(sum(tps) / len(tps), 1) if tps else None,
        },
        "models": models,
        "all_models": [r["model"] for r in db.query("SELECT DISTINCT model FROM requests WHERE model IS NOT NULL ORDER BY model")],
        "samples": samples, "sample_every": SAMPLE_EVERY, "inflight": inflight(),
    }
