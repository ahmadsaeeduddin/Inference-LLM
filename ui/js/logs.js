"use strict";
/* Logs tab: request log table and request detail. */

/* ================================================================ Logs (Phase 5) */
const fmtMs = (ms) => ms == null ? "—" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
const fmtClock = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtFull = (ts) => new Date(ts * 1000).toLocaleString();

function reqStatus(r) {
  if (r.status === 499) return `<span class="badge warn" title="${esc(r.error || "")}">stopped</span>`;
  const bad = !r.status || r.status >= 400 || r.error;
  return `<span class="badge ${bad ? "bad" : "ok"}" title="${esc(r.error || "")}">${r.status || "fail"}</span>`;
}

function logsQuery(extra = "") {
  const f = state.lg;
  return `model=${encodeURIComponent(f.model)}&status=${encodeURIComponent(f.status)}&q=${encodeURIComponent(f.q)}${extra}`;
}

function logRowsHtml(rows) {
  if (!rows.length) return `<tr><td colspan="10" class="muted small">No requests ${state.lg.model || state.lg.status || state.lg.q ? "match these filters" : "yet. Send one from the Playground or any app using the endpoint"}.</td></tr>`;
  return rows.map((r) => `<tr class="click" data-action="lg-open" data-id="${r.id}">
    <td title="${esc(fmtFull(r.ts))}">${esc(fmtClock(r.ts))}</td>
    <td class="mono">${esc(r.model || "—")}</td>
    <td class="small">${esc(r.path || "")}${r.stream ? ` <span class="chip">stream</span>` : ""}${r.images ? ` <span class="chip hint">${r.images} img</span>` : ""}</td>
    <td>${reqStatus(r)}</td>
    <td class="num">${fmtMs(r.ttft_ms)}</td>
    <td class="num">${fmtMs(r.total_ms)}</td>
    <td class="num">${r.prompt_tokens ?? "—"} → ${r.completion_tokens ?? "—"}</td>
    <td class="num">${r.tps != null ? r.tps.toFixed(1) : "—"}</td>
    <td class="small muted mono">${esc(r.client || "")}</td></tr>`).join("");
}

const LOG_HEAD = `<tr><th>Time</th><th>Model</th><th>Endpoint</th><th>Status</th><th class="num">First token</th>
  <th class="num">Total</th><th class="num">Tokens in → out</th><th class="num">Tokens/s</th><th>Client</th></tr>`;

function inflightText(inf) {
  const e = Object.entries(inf || {});
  return e.length ? `In progress now: ${e.map(([m, n]) => `${esc(m)} ×${n}`).join(", ")}` : "No requests in progress.";
}

async function renderLogs() {
  const f = state.lg;
  const d = await api(`/api/requests?limit=100&${logsQuery()}`);
  f.rows = d.rows; f.more = d.more; f.paged = false;
  const on = d.log_content;
  return `
    <div class="row gap wrap filters">
      <select id="lg-model" style="width:auto"><option value="">All models</option>${d.models.map((m) =>
        `<option value="${esc(m)}" ${m === f.model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
      <select id="lg-status" style="width:auto">${[["", "All results"], ["ok", "Succeeded"], ["error", "Errors only"]].map(([v, l]) =>
        `<option value="${v}" ${v === f.status ? "selected" : ""}>${l}</option>`).join("")}</select>
      <input id="lg-q" class="grow" style="min-width:220px" placeholder="Search prompts, answers, errors, client IP (Enter)" value="${esc(f.q)}">
      <button class="btn" data-action="lg-refresh">Refresh</button>
      <a class="btn ghost" href="/api/requests.csv?${logsQuery()}" download>Export CSV</a>
      <button class="btn ghost danger" data-action="lg-clear">Clear log</button>
    </div>
    <div class="card">
      <div class="row between gap">
        <div><b>Save prompt &amp; answer text</b> <span class="badge ${on ? "ok" : ""}">${on ? "On" : "Off"}</span>
          <div class="small muted">Off: only timings, token counts and errors are logged. On: the text of each request and answer is stored too
          (searchable, visible when you click a row). Images are never stored. Entries older than 30 days are deleted.</div></div>
        <button class="btn sm" data-action="lg-content" data-on="${on ? "0" : "1"}">${on ? "Turn off" : "Turn on"}</button>
      </div>
    </div>
    <div class="card">
      <div class="row between" style="margin-bottom:8px"><span class="small muted" id="lg-inflight">${inflightText(d.inflight)}</span>
        <span class="small muted">Click a row for details · updates every 4 s</span></div>
      <div class="table-wrap"><table class="log-table">${LOG_HEAD}<tbody id="lg-body">${logRowsHtml(d.rows)}</tbody></table></div>
      <div id="lg-more" style="margin-top:10px">${d.more ? `<button class="btn sm ghost" data-action="lg-older">Load older</button>` : ""}</div>
    </div>`;
}

async function updateLogs() {
  const f = state.lg;
  if (f.paged) return;  // the user is reading older pages: don't jump
  const d = await api(`/api/requests?limit=100&${logsQuery()}`);
  const body = $("#lg-body");
  if (!body) return;
  const html = logRowsHtml(d.rows);
  if (html !== f.lastRows) { body.innerHTML = html; f.lastRows = html; }
  f.rows = d.rows;
  $("#lg-inflight").innerHTML = inflightText(d.inflight);
  $("#lg-more").innerHTML = d.more ? `<button class="btn sm ghost" data-action="lg-older">Load older</button>` : "";
}

async function logsOlder() {
  const f = state.lg;
  const last = f.rows[f.rows.length - 1];
  if (!last) return;
  const d = await api(`/api/requests?limit=100&before_id=${last.id}&${logsQuery()}`);
  f.rows = f.rows.concat(d.rows);
  f.paged = true;
  $("#lg-body").insertAdjacentHTML("beforeend", logRowsHtml(d.rows));
  $("#lg-more").innerHTML = (d.more ? `<button class="btn sm ghost" data-action="lg-older">Load older</button> ` : "")
    + `<button class="btn sm ghost" data-action="lg-refresh">Back to newest (resume live updates)</button>`;
}

function prettyJson(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

async function openRequest(id) {
  const r = await api(`/api/requests/${id}`);
  const kv = [
    ["Time", fmtFull(r.ts)], ["Model", r.model], ["Engine", ENGINE_TITLES[r.engine] || r.engine],
    ["Endpoint", `/v1/${r.path}${r.stream ? " (streaming)" : ""}`], ["Status", r.status],
    ["First token", fmtMs(r.ttft_ms)], ["Total time", fmtMs(r.total_ms)],
    ["Prompt tokens", r.prompt_tokens ?? "—"], ["Answer tokens", r.completion_tokens ?? "—"],
    ["Speed", r.tps != null ? `${r.tps.toFixed(1)} tokens/s` : "—"], ["Images", r.images || 0], ["Client", r.client || "—"],
  ];
  openModal(`<div class="modal-head"><h2>Request #${r.id}</h2><button class="btn ghost" data-action="close-modal">Close</button></div>
    <div class="kv" style="grid-template-columns:110px 1fr 110px 1fr">${kv.map(([k, v]) => `<div>${esc(k)}</div><div>${esc(v)}</div>`).join("")}</div>
    ${r.error ? `<div class="err-box" style="white-space:pre-wrap">${esc(r.error)}</div>` : ""}
    ${r.request || r.response ? `
      <div class="section-title">Request</div><pre class="code" style="max-height:300px">${esc(prettyJson(r.request || ""))}</pre>
      <div class="section-title">Answer</div><pre class="code" style="max-height:300px;white-space:pre-wrap">${esc(r.response || "")}</pre>`
      : `<p class="small muted">The prompt and answer text weren't saved for this request. Turn on <b>Save prompt &amp; answer text</b> on this tab to keep them for new requests.</p>`}`, "wide");
}
