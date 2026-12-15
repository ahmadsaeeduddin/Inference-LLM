"use strict";
/* Serve tab: deployments and the serve form. */

/* ================================================================ Serve (Phase 3) */
function selFor(data, sourceKey, engine) {
  const s = data.sources.find((x) => x.key === sourceKey) || data.sources[0];
  if (!s) return null;
  const installed = s.engines.filter((e) => data.engines[e] && data.engines[e].installed);
  return { sourceKey: s.key, engine: s.engines.includes(engine) ? engine : (installed[0] || s.engines[0]) };
}

async function renderServe() {
  const [data, deps] = await Promise.all([api("/api/serve/sources"), api("/api/deployments")]);
  state.serve = state.serve || {};
  state.serve.data = data;
  const keep = state.serve.sel || {};
  state.serve.sel = selFor(data, keep.sourceKey, keep.engine);
  state.serve.depsHtml = deploymentsHtml(deps);
  return `<div id="deploy-list">${state.serve.depsHtml}</div>
    <div class="section-title">Start a model</div>
    <div class="card" id="serve-form">${serveFormHtml()}</div>`;
}

async function updateServe() {
  const deps = await api("/api/deployments");
  const el = $("#deploy-list");
  const html = deploymentsHtml(deps);
  if (el && html !== state.serve.depsHtml) { el.innerHTML = html; state.serve.depsHtml = html; }
}

function deploymentsHtml(deps) {
  if (!deps.length) return `<div class="card"><p class="muted small" style="margin:0">Nothing is served yet. Pick a downloaded model below and press <b>Start serving</b>.</p></div>`;
  return `<div class="grid two">${deps.map(depCard).join("")}</div>`;
}

function depCard(d) {
  const active = ["starting", "ready", "stopping"].includes(d.status);
  const timing = d.status === "starting" ? `starting for ${fmtDur(d.starting_for)}`
    : d.status === "ready" ? `up for ${fmtDur(d.uptime)}` : d.stopped ? `stopped ${ago(d.stopped)}` : "";
  const opts = Object.entries(d.options || {}).filter(([, v]) => v !== "" && v !== false && v != null)
    .map(([k, v]) => `<span class="chip">${esc(k)}=${esc(v === true ? "on" : String(v).split("/").pop())}</span>`).join("");
  return `<div class="card">
    <div class="card-head"><div><div class="card-title mono">${esc(d.served_name)}${d.vision ? ` ${visionChip}` : ""}</div><div class="small muted">${esc(d.title)}</div></div>
      <span class="badge ${statusClass(d.status)}">${esc(d.status)}</span></div>
    <div class="kv"><div>Engine</div><div>${esc(d.engine_title)}${d.port ? ` <span class="muted small">· internal port ${d.port}</span>` : ""}</div>
      <div>State</div><div>${esc(timing)}${d.restarts ? ` · restarted ${d.restarts}×` : ""}</div></div>
    ${opts ? `<div style="margin-top:8px">${opts}</div>` : ""}
    ${d.status === "starting" ? `<div class="info-box">Loading the model onto the GPU. The first start can take 2–10 minutes for big models. Open the log to follow along.</div>` : ""}
    ${d.error && !active ? `<div class="err-box">${esc(d.error)}</div>` : ""}
    <div class="row gap wrap" style="margin-top:12px">
      <button class="btn sm" data-action="dep-log" data-id="${esc(d.id)}" data-title="${esc(d.served_name)}">Log</button>
      ${d.status === "ready" ? `<button class="btn sm primary" data-action="dep-chat" data-name="${esc(d.served_name)}">Chat</button>` : ""}
      ${active ? `<button class="btn sm danger" data-action="dep-stop" data-id="${esc(d.id)}" data-name="${esc(d.served_name)}">Stop</button>`
        : `<button class="btn sm" data-action="dep-restart" data-id="${esc(d.id)}">Restart</button>
           <button class="btn sm ghost danger" data-action="dep-remove" data-id="${esc(d.id)}" data-name="${esc(d.served_name)}">Remove</button>`}
    </div></div>`;
}

function serveFormHtml() {
  const data = state.serve.data, sel = state.serve.sel;
  if (!sel) return `<p class="muted" style="margin:0">No downloaded models yet. Download one from the <a href="#library">Model Library</a> first (Hugging Face, or pull one with Ollama).</p>`;
  const src = data.sources.find((s) => s.key === sel.sourceKey);
  const local = data.sources.filter((s) => s.kind === "local"), oll = data.sources.filter((s) => s.kind === "ollama");
  const opt = (s) => `<option value="${esc(s.key)}" ${s.key === sel.sourceKey ? "selected" : ""}>${esc(s.title)}${s.label ? " · " + esc(s.label) : ""} (${esc(FORMAT_TITLES[s.format] || s.format)}, ${fmtBytes(s.size)})${s.vision ? " · vision" : ""}</option>`;
  const engButtons = src.engines.map((e) => {
    const m = data.engines[e] || {};
    return `<button class="${e === sel.engine ? "active" : ""}" data-action="serve-engine" data-engine="${esc(e)}">${esc(m.title || e)}${m.installed ? "" : " (not installed)"}</button>`;
  }).join("");
  const meta = data.engines[sel.engine] || {};
  const sugg = (src.suggested || {})[sel.engine] || {};
  const fields = (meta.options || []).map((o) => optionField(o, o.key in sugg ? sugg[o.key] : o.default, src)).join("");
  const g = (data.gpu.gpus || [])[0];
  return `
    <label class="field"><span>Model</span><select id="sv-source">
      ${local.length ? `<optgroup label="Hugging Face downloads">${local.map(opt).join("")}</optgroup>` : ""}
      ${oll.length ? `<optgroup label="Ollama models">${oll.map(opt).join("")}</optgroup>` : ""}
    </select></label>
    ${src.path ? `<div class="small muted mono" style="margin:-8px 0 10px">${esc(src.path)}</div>` : ""}
    <div style="margin-bottom:14px">${src.serve_options.map((option) => fitPill(option)).join("")}${src.vision ? visionChip : ""}</div>
    ${src.vision && sel.engine === "llamacpp" ? `<div class="info-box">Image input is on: the vision add-on (mmproj) is selected below. Set it to None for text only.</div>` : ""}
    ${src.vision && sel.engine === "ollama" && src.kind === "local" ? `<div class="warn-box">Imported GGUFs are text-only in Ollama. Use <b>llama.cpp</b> to send images to this model.</div>` : ""}
    ${!src.vision && src.format === "gguf" && src.kind === "local" ? `<div class="small muted" style="margin:-6px 0 12px">Text-only as downloaded. If this repo has an <b>mmproj</b> file, download it too to enable image input.</div>` : ""}
    <div class="field"><span class="small muted">Engine</span><div><div class="segmented" style="margin:6px 0 0">${engButtons}</div></div></div>
    ${meta.installed ? "" : `<div class="warn-box">${esc(meta.title || sel.engine)} is not installed. <a href="#install">Install it</a> first.</div>`}
    ${meta.note ? `<div class="info-box">${esc(meta.note)}</div>` : ""}
    ${sel.engine === "ollama" && src.kind === "local" ? `<div class="warn-box">Ollama first <b>imports</b> this GGUF into its own storage. That copies the file
      (≈${fmtBytes(src.ollama_copy_bytes)} extra disk) and takes a few minutes. <b>llama.cpp</b> serves the same file directly, with no copy.
      Brand-new architectures are often supported by llama.cpp before Ollama.</div>` : ""}
    <label class="field"><span>Served name (what clients send as <code>model</code>)</span><input id="sv-name" value="${esc(src.served_name)}"></label>
    <div class="grid two" style="gap:0 18px">${fields}</div>
    ${g ? `<p class="small muted">GPU right now: ${fmtBytes(g.mem_used)} used of ${fmtBytes(g.mem_total)} (${esc(g.name)}).</p>` : ""}
    <div class="row gap"><button class="btn primary" data-action="serve-start" ${meta.installed ? "" : "disabled"}>Start serving</button>
      <button class="btn ghost" data-action="serve-reload">Reload model list</button></div>`;
}

function optionField(o, value, src) {
  const help = o.help ? `<div class="small muted" style="margin-top:4px">${esc(o.help)}</div>` : "";
  const attrs = `data-opt="${esc(o.key)}" data-type="${esc(o.type)}"`;
  if (o.type === "bool") {
    return `<label class="check" style="margin:4px 0 16px;white-space:normal"><input type="checkbox" ${attrs} ${value ? "checked" : ""}> ${esc(o.label)}</label>`;
  }
  if (o.type === "select") {
    const choices = o.dynamic === "mmproj" ? [["", (src.mmproj || []).length ? "None" : "None (no mmproj downloaded)"], ...(src.mmproj || []).map((m) => [m.path, m.label])] : o.choices;
    return `<label class="field"><span>${esc(o.label)}</span><select ${attrs}>${choices.map(([v, l]) =>
      `<option value="${esc(v)}" ${String(v) === String(value ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>${help}</label>`;
  }
  return `<label class="field"><span>${esc(o.label)}</span><input ${attrs} value="${esc(value ?? "")}">${help}</label>`;
}

function rerenderServeForm() {
  const el = $("#serve-form");
  if (el) el.innerHTML = serveFormHtml();
}

async function serveStart(btn) {
  const options = {};
  document.querySelectorAll("#serve-form [data-opt]").forEach((el) => {
    options[el.dataset.opt] = el.dataset.type === "bool" ? el.checked : el.value;
  });
  btn.disabled = true;
  btn.textContent = "Starting…";
  const r = await api("/api/deployments", { method: "POST", body: {
    source_key: state.serve.sel.sourceKey, engine: state.serve.sel.engine,
    served_name: $("#sv-name").value.trim(), options } });
  toast(`Starting ${r.served_name}…`, "ok");
  btn.disabled = false;
  btn.textContent = "Start serving";
  await updateServe();
  openLog(r.id, `${r.served_name} · ${r.engine_title}`, "deploy");
}
