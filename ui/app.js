"use strict";

/* ================================================================ helpers */
const $ = (sel, root = document) => root.querySelector(sel);
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const ACTIVE = ["queued", "running"];

function fmtBytes(b) {
  if (b == null || isNaN(b)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = Number(b), i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i >= 3 ? 1 : 0)} ${u[i]}`;
}
const fmtNum = (n) => n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
const fmtParams = (p) => !p ? "—" : p >= 1e9 ? `${+(p / 1e9).toFixed(1)}B` : `${Math.round(p / 1e6)}M`;
function fmtDur(s) {
  if (s == null || !isFinite(s)) return "—";
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
function ago(ts) {
  if (!ts) return "—";
  const s = Date.now() / 1000 - ts;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
const pct = (a, b) => (b ? Math.min(100, Math.max(0, (a / b) * 100)) : 0);
const bar = (used, total, cls = "") => `<div class="bar ${cls}"><span style="width:${pct(used, total).toFixed(1)}%"></span></div>`;
const ENGINE_TITLES = { vllm: "vLLM", llamacpp: "llama.cpp", ollama: "Ollama", tabbyapi: "TabbyAPI" };
const FORMAT_TITLES = {
  safetensors: "Safetensors", pytorch: "PyTorch .bin", awq: "AWQ", gptq: "GPTQ", fp8: "FP8",
  "compressed-tensors": "Compressed", bitsandbytes: "bitsandbytes", mxfp4: "MXFP4", gguf: "GGUF",
  exl2: "EXL2", exl3: "EXL3", unknown: "Unknown",
};
const engineChip = (e) => `<span class="chip eng">${esc(ENGINE_TITLES[e] || e)}</span>`;
const fmtChip = (f) => `<span class="chip fmt">${esc(FORMAT_TITLES[f] || f || "?")}</span>`;
function statusClass(s) {
  if (["succeeded", "complete", "installed", "success", "ready"].includes(s)) return "ok";
  if (["failed", "crashed"].includes(s)) return "bad";
  if (["running", "queued", "downloading", "starting", "stopping"].includes(s)) return "busy";
  if (["cancelled", "partial", "interrupted"].includes(s)) return "warn";
  return "";
}

async function api(path, opts = {}) {
  const init = { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } };
  if (init.body && typeof init.body !== "string") init.body = JSON.stringify(init.body);
  const r = await fetch(path, init);
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { detail: text }; }
  if (!r.ok) {
    const d = data && data.detail;
    throw new Error(typeof d === "string" ? d : d ? JSON.stringify(d) : `${r.status} ${r.statusText}`);
  }
  return data;
}

function toast(msg, kind = "info", ms = 4500) {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/* ================================================================ state + routing */
const state = {
  tab: null, timer: null, renderToken: 0, lastHtml: "",
  system: null, catalog: null, inspect: new Map(),
  libSource: "hf", searchQuery: "", searchFormat: "", searchResults: null, versions: new Map(), versionsFilter: "all",
  logJob: null, logKind: "job", logOffset: 0, logTimer: null, modalRepo: null,
  serve: null, chat: [], pgModel: "", pgAbort: null, pgSettings: { system: "", temperature: 0.7, top_p: 0.95, max_tokens: 2048 },
};

const TABS = [
  { id: "overview", title: "Overview", render: renderOverview, poll: 5000 },
  { id: "install", title: "Installation", render: renderInstall, poll: 2500 },
  { id: "library", title: "Model Library", render: renderLibrary, after: afterLibrary },
  { id: "downloads", title: "Downloads", render: renderDownloads, poll: 1500 },
  { sep: true },
  { id: "serve", title: "Serve", render: renderServe, update: updateServe, poll: 2500 },
  { id: "playground", title: "Playground", render: renderPlayground, after: afterPlayground },
  { id: "endpoints", title: "Endpoints", render: renderEndpoints, poll: 5000 },
  { id: "logs", title: "Logs", phase: 5 },
  { id: "metrics", title: "Metrics", phase: 5 },
  { sep: true },
  { id: "settings", title: "Settings", render: renderSettings },
];

function renderNav() {
  $("#nav").innerHTML = TABS.map((t) => t.sep ? `<div class="nav-sep"></div>` :
    `<a href="#${t.id}" class="nav-item ${t.phase ? "disabled" : ""} ${state.tab === t.id ? "active" : ""}">
      <span>${esc(t.title)}</span>${t.phase ? `<span class="soon">Phase ${t.phase}</span>` : ""}</a>`).join("");
}

function go() {
  const id = (location.hash || "#overview").slice(1);
  const tab = TABS.find((t) => t.id === id) || TABS[0];
  state.tab = tab.id;
  state.lastHtml = "";
  clearTimeout(state.timer);
  renderNav();
  $("#page-title").textContent = tab.title;
  const view = $("#view");
  if (tab.phase) {
    view.innerHTML = `<div class="card empty"><h3>${esc(tab.title)} arrives in Phase ${tab.phase}</h3>
      <p class="muted">This tab is planned in PLAN.md and not built yet.</p></div>`;
    return;
  }
  view.innerHTML = `<div class="loading">Loading…</div>`;
  refresh(true);
}

async function refresh(first = false) {
  const tab = TABS.find((t) => t.id === state.tab);
  if (!tab || !tab.render) return;
  clearTimeout(state.timer);
  const token = ++state.renderToken;
  try {
    if (!first && tab.update) {
      await tab.update();
      if (tab.poll && token === state.renderToken && state.tab === tab.id) state.timer = setTimeout(() => refresh(false), tab.poll);
      return;
    }
    const html = await tab.render(first);
    if (token !== state.renderToken || state.tab !== tab.id) return;
    if (html !== state.lastHtml) {
      $("#view").innerHTML = html;
      state.lastHtml = html;
      if (tab.after) tab.after();
    }
  } catch (e) {
    if (token !== state.renderToken) return;
    if (first || !state.lastHtml) $("#view").innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    else console.warn(e);
  }
  if (tab.poll && token === state.renderToken && state.tab === tab.id) {
    state.timer = setTimeout(() => refresh(false), tab.poll);
  }
}

function renderChrome(sys) {
  const pod = sys.pod || {};
  const g = (sys.gpu.gpus || [])[0];
  $("#topbar-right").innerHTML = [
    pod.pod_id ? `<span class="badge">Pod ${esc(pod.pod_id)}</span>` : "",
    g ? `<span class="badge">${esc(g.name)}${sys.gpu.gpus.length > 1 ? ` ×${sys.gpu.gpus.length}` : ""}</span>` : `<span class="badge warn">No GPU</span>`,
  ].join("");
  $("#sidebar-foot").innerHTML = pod.public_url
    ? `Public URL<br><a href="${esc(pod.public_url)}" target="_blank" rel="noopener">${esc(pod.public_url.replace("https://", ""))}</a>`
    : `Running on ${esc(pod.hostname || "local machine")}`;
}

/* ================================================================ Overview */
async function renderOverview() {
  const [sys, engines, dl, deps] = await Promise.all([api("/api/system"), api("/api/engines"), api("/api/downloads"), api("/api/deployments")]);
  state.system = sys;
  renderChrome(sys);
  const gpu = sys.gpu;
  const gpuHtml = gpu.available && gpu.gpus.length
    ? gpu.gpus.map((g) => `
      <div style="margin-bottom:12px">
        <div class="row between"><b>${esc(g.name)}</b><span class="muted small">GPU ${g.index}${g.compute_cap ? ` · sm_${esc(g.compute_cap.replace(".", ""))}` : ""}</span></div>
        ${bar(g.mem_used, g.mem_total, pct(g.mem_used, g.mem_total) > 90 ? "hot" : "")}
        <div class="row between small muted"><span>VRAM ${fmtBytes(g.mem_used)} / ${fmtBytes(g.mem_total)}</span>
          <span>${g.util ?? "—"}% util · ${g.temp ?? "—"}°C${g.power_w != null ? ` · ${g.power_w} W` : ""}</span></div>
      </div>`).join("") + `<div class="small muted">Driver ${esc(gpu.driver || "—")} · CUDA ${esc(gpu.cuda || "—")}</div>`
    : `<div class="warn-box">No NVIDIA GPU detected${gpu.error ? `: ${esc(gpu.error)}` : ""}. Engines need a GPU pod.</div>`;

  const disks = sys.disks.map((d) => `
    <div style="margin-bottom:12px">
      <div class="row between small"><span>${esc(d.label || d.path)}</span><span class="muted">${fmtBytes(d.free)} free</span></div>
      ${bar(d.used, d.total, pct(d.used, d.total) > 90 ? "hot" : "")}
      <div class="small muted">${fmtBytes(d.used)} used of ${fmtBytes(d.total)}</div>
    </div>`).join("");

  const installed = engines.filter((e) => e.installed);
  const complete = dl.local.filter((m) => m.status === "complete");
  const engineRows = engines.map((e) => `
    <div class="row between" style="padding:5px 0">
      <span>${esc(e.title)} <span class="muted small">${esc(e.role)}</span></span>
      ${e.job ? `<span class="badge busy">Installing</span>` : e.installed ? `<span class="badge ok">${esc(shortVersion(e.version))}</span>` : `<span class="badge">Not installed</span>`}
    </div>`).join("");

  const steps = [
    [installed.length > 0, `Install at least one engine`, "#install"],
    [complete.length > 0, `Download a model`, "#library"],
    [deps.some((d) => d.status === "ready"), `Serve it`, "#serve"],
    [false, `Chat with it, then share the endpoint`, "#playground"],
  ];
  const live = deps.filter((d) => ["starting", "ready", "stopping"].includes(d.status));
  const servingCard = `<div class="card"><div class="card-head"><h3>Serving</h3><a href="#serve" class="small">Manage →</a></div>
    ${live.length ? live.map((d) => `<div class="row between" style="padding:5px 0"><span class="mono">${esc(d.served_name)}</span>
      <span class="row gap"><span class="muted small">${esc(d.engine_title)}</span><span class="badge ${statusClass(d.status)}">${esc(d.status)}</span></span></div>`).join("")
      : `<p class="muted small" style="margin:0">Nothing is being served yet.</p>`}</div>`;
  const pod = sys.pod;
  return `
  <div class="grid three">
    <div class="card"><h3>GPU</h3>${gpuHtml}</div>
    <div class="card"><h3>Storage</h3>${disks}
      <div class="small muted">RAM ${fmtBytes(sys.ram.used)} / ${fmtBytes(sys.ram.total)} · ${sys.cpu_count} CPUs</div></div>
    <div class="card"><h3>Pod</h3>
      <div class="kv">
        <div>Provider</div><div>${pod.provider ? "RunPod" : "—"}</div>
        <div>Pod ID</div><div>${esc(pod.pod_id || "—")}</div>
        <div>Public URL</div><div>${pod.public_url ? `<a href="${esc(pod.public_url)}" target="_blank" rel="noopener">${esc(pod.public_url)}</a>` : `<span class="muted">not on RunPod</span>`}</div>
        <div>Panel port</div><div>${esc(pod.port)}</div>
        <div>Data root</div><div class="mono">${esc(sys.root)}</div>
      </div>
    </div>
    <div class="card"><div class="card-head"><h3>Engines</h3><a href="#install" class="small">Manage →</a></div>${engineRows}</div>
    <div class="card"><div class="card-head"><h3>Models</h3><a href="#downloads" class="small">Manage →</a></div>
      <div class="row gap" style="gap:28px">
        <div><div class="big">${complete.length}</div><div class="small muted">downloaded</div></div>
        <div><div class="big">${dl.active.length}</div><div class="small muted">downloading</div></div>
      </div>
      <div class="small muted" style="margin-top:8px">${fmtBytes(dl.disk.free)} free for models</div>
    </div>
    ${servingCard}
    <div class="card"><h3>Getting started</h3>
      <ol class="steps">${steps.map(([done, text, href], i) => `<li class="${done ? "done" : ""}"><span class="dot">${done ? "✓" : i + 1}</span>
        ${href ? `<a href="${href}">${esc(text)}</a>` : `<span class="muted">${esc(text)}</span>`}</li>`).join("")}</ol>
    </div>
  </div>`;
}
const shortVersion = (v) => (v || "installed").replace(/^version:\s*/i, "").slice(0, 28);

/* ================================================================ Installation */
async function renderInstall() {
  const engines = await api("/api/engines");
  const tails = {};
  await Promise.all(engines.filter((e) => e.job).map(async (e) => {
    try { tails[e.name] = await api(`/api/jobs/${e.job.id}/log?tail=10`); } catch { /* ignore */ }
  }));
  return `
    <p class="lead">Install inference engines on this pod. Everything goes under <code>/workspace/engines</code>, so installs survive pod restarts.
    You only need the engines for the model formats you plan to use: <b>vLLM</b> for Hugging Face safetensors/AWQ/FP8, <b>llama.cpp</b> or <b>Ollama</b> for GGUF, <b>TabbyAPI</b> for EXL2/EXL3.</p>
    <div class="grid two">${engines.map((e) => engineCard(e, tails[e.name])).join("")}</div>`;
}

function engineCard(e, tail) {
  const job = e.job;
  const last = e.last_job;
  let badge;
  if (job) badge = `<span class="badge busy">Installing · ${fmtDur(job.elapsed)}</span>`;
  else if (e.installed) badge = `<span class="badge ok">Installed</span>`;
  else if (last && last.status === "failed") badge = `<span class="badge bad">Install failed</span>`;
  else if (last && ["cancelled", "interrupted"].includes(last.status)) badge = `<span class="badge warn">Install ${esc(last.status)}</span>`;
  else badge = `<span class="badge">Not installed</span>`;

  const m = e.marker || {};
  const details = e.installed ? `
    <div class="kv" style="margin:10px 0">
      <div>Version</div><div>${esc(shortVersion(e.version))}</div>
      ${m.torch ? `<div>PyTorch</div><div>${esc(m.torch)}</div>` : ""}
      ${m.commit ? `<div>Commit</div><div class="mono">${esc(m.commit)}</div>` : ""}
      ${m.cuda_arch ? `<div>Built for</div><div>sm_${esc(m.cuda_arch)}</div>` : ""}
      ${m.backends ? `<div>Backends</div><div>${esc(m.backends)}</div>` : ""}
      <div>Installed</div><div>${esc((m.installed_at || "").replace("T", " ").replace("Z", " UTC"))}</div>
      <div>Path</div><div class="mono">${esc(e.path)}</div>
    </div>` : "";
  const warnings = e.warnings.map((w) => `<div class="warn-box">${esc(w)}</div>`).join("");
  const check = e.check ? `<div class="${e.check.ok ? "info-box" : "err-box"}"><b>${e.check.ok ? "✓ Check passed" : "✗ Check failed"}</b>
      <span class="muted small"> · ${ago(e.check.checked_at)}</span><pre class="log-tail">${esc(e.check.output)}</pre></div>` : "";
  const failed = !job && !e.installed && last && last.status === "failed"
    ? `<div class="err-box">Last install failed${last.error ? `: ${esc(last.error)}` : ""}. Open the log to see why.</div>` : "";
  const tailHtml = job && tail ? `<pre class="log-tail">${esc(tail.lines.join("\n"))}${tail.live ? "\n" + esc(tail.live) : ""}</pre>` : "";

  const buttons = job
    ? `<button class="btn sm" data-action="log" data-job="${esc(job.id)}" data-title="${esc(job.title)}">Full log</button>
       <button class="btn sm danger" data-action="cancel" data-job="${esc(job.id)}">Cancel</button>`
    : `<button class="btn sm ${e.installed ? "" : "primary"}" data-action="install" data-engine="${esc(e.name)}" ${e.installed ? 'data-reinstall="1"' : ""}>${e.installed ? "Reinstall" : "Install"}</button>
       ${e.installed ? `<button class="btn sm" data-action="check" data-engine="${esc(e.name)}">Run check</button>` : ""}
       ${last ? `<button class="btn sm ghost" data-action="log" data-job="${esc(last.id)}" data-title="${esc(last.title)}">Last log</button>` : ""}
       ${e.installed ? `<button class="btn sm ghost danger" data-action="uninstall" data-engine="${esc(e.name)}">Uninstall</button>` : ""}`;

  return `<div class="card">
    <div class="card-head">
      <div><div class="card-title">${esc(e.title)}</div><div class="small muted">${esc(e.role)} · ${esc(e.estimate)}</div></div>
      ${badge}
    </div>
    <div class="small">${esc(e.description)}</div>
    <div style="margin-top:8px">${e.formats.map((f) => `<span class="chip fmt">${esc(f)}</span>`).join("")}</div>
    ${details}${warnings}${failed}${check}${tailHtml}
    <div class="row gap wrap" style="margin-top:12px">${buttons}</div>
  </div>`;
}

/* ================================================================ Model Library */
async function renderLibrary() {
  if (!state.catalog) state.catalog = await api("/api/catalog");
  const seg = `<div class="segmented">
      <button class="${state.libSource === "hf" ? "active" : ""}" data-action="lib-source" data-source="hf">Hugging Face</button>
      <button class="${state.libSource === "ollama" ? "active" : ""}" data-action="lib-source" data-source="ollama">Ollama library</button>
    </div>`;
  if (state.libSource === "ollama") return seg + ollamaPanel();
  return `${seg}
    <div class="card">
      <div class="row gap">
        <input id="hf-q" placeholder="Search Hugging Face (e.g. qwen abliterated) or paste a repo id / URL" value="${esc(state.searchQuery)}">
        <select id="hf-format" style="width:auto" title="Only show repos in this format">
          ${[["", "Any format"], ["fp8", "FP8"], ["awq", "AWQ"], ["gptq", "GPTQ"], ["gguf", "GGUF"], ["exl2", "EXL2"], ["exl3", "EXL3"]]
            .map(([v, l]) => `<option value="${v}" ${state.searchFormat === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        <button class="btn primary" data-action="hf-search">Search</button>
        <button class="btn" data-action="hf-open-input" title="Open the exact repo id typed in the box">Open repo</button>
      </div>
      <div class="small muted" style="margin-top:8px">Tip: choose <b>FP8</b> to find pre-quantized FP8 repos. They download at half the size of BF16 and run on vLLM.
        Each model's detail window also lists its FP8 / AWQ / GGUF versions.</div>
      <div id="hf-results">${state.searchResults ? searchResultsHtml(state.searchResults) : ""}</div>
    </div>
    ${state.catalog.groups.map((g) => `
      <div class="section-title">${esc(g.name)}</div>
      ${g.description ? `<p class="lead small">${esc(g.description)}</p>` : ""}
      <div class="grid three">${g.models.map((m) => `
        <div class="card cat-card" data-action="hf-open" data-repo="${esc(m.repo)}" data-cat-repo="${esc(m.repo)}">
          <div class="card-title">${esc(m.title)}</div>
          <div class="small muted mono ellipsis">${esc(m.repo)}</div>
          ${m.notes ? `<div class="notes">${esc(m.notes)}</div>` : ""}
          <div class="cat-body small muted">Reading repo…</div>
        </div>`).join("")}</div>`).join("")}`;
}

function afterLibrary() {
  const cards = [...document.querySelectorAll("[data-cat-repo]")];
  let i = 0;
  const worker = async () => { while (i < cards.length) await fillCard(cards[i++]); };
  worker(); worker(); worker();
}

async function fillCard(el) {
  const repo = el.dataset.catRepo;
  const body = el.querySelector(".cat-body");
  try {
    let info = state.inspect.get(repo);
    if (!info) {
      info = await api(`/api/hf/inspect?repo=${encodeURIComponent(repo)}`);
      state.inspect.set(repo, info);
    }
    if (el.isConnected) body.innerHTML = cardSummary(info);
  } catch (e) {
    if (el.isConnected) body.innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
}

function cardSummary(info) {
  const opts = info.variants.flatMap((v) => v.serve_options);
  const count = (s) => opts.filter((o) => o.fit && o.fit.status === s).length;
  const sizes = info.variants.filter((v) => !v.mmproj && v.size).map((v) => v.size);
  const range = sizes.length ? (sizes.length === 1 ? fmtBytes(sizes[0]) : `${fmtBytes(Math.min(...sizes))} – ${fmtBytes(Math.max(...sizes))}`) : "—";
  const downloaded = info.variants.filter((v) => v.local_status === "complete").length;
  let fitText;
  if (!opts.length) fitText = `<span class="muted">No downloadable weights detected</span>`;
  else if (opts[0].fit && opts[0].fit.status === "unknown") fitText = `<span class="muted">GPU fit unknown (no GPU)</span>`;
  else fitText = `<span class="ok-text">${count("fits")} fit</span> · <span style="color:var(--warn)">${count("tight")} tight</span> · <span class="muted">${count("no") + count("multi")} too big</span> <span class="muted">(of ${opts.length} options)</span>`;
  return `
    <div style="margin-bottom:6px">${fmtChip(info.format)}<span class="chip">${fmtParams(info.params)} params</span>${info.engines.map(engineChip).join("")}</div>
    <div>${info.variants.length} download option${info.variants.length === 1 ? "" : "s"} · ${range}</div>
    <div>${fitText}</div>
    ${downloaded ? `<div class="ok-text">✓ ${downloaded} downloaded</div>` : ""}
    ${info.warnings.length ? `<div style="color:var(--warn)">⚠ ${esc(info.warnings[0])}</div>` : ""}`;
}

function searchResultsHtml(results) {
  if (!results.length) return `<p class="muted small" style="margin:12px 0 0">No models found.</p>`;
  return `<div class="table-wrap" style="margin-top:12px"><table>
    <tr><th>Model</th><th>Params</th><th>Hints</th><th>Downloads</th><th>Likes</th><th></th></tr>
    ${results.map((r) => `<tr>
      <td class="mono">${esc(r.id)}${r.gated ? ` <span class="badge warn">gated</span>` : ""}</td>
      <td>${fmtParams(r.params)}</td>
      <td>${r.hints.map((h) => `<span class="chip hint">${esc(h)}</span>`).join("")}</td>
      <td>${fmtNum(r.downloads)}</td><td>${fmtNum(r.likes)}</td>
      <td class="right"><button class="btn sm" data-action="hf-open" data-repo="${esc(r.id)}">Open</button></td>
    </tr>`).join("")}</table></div>`;
}

async function doSearch() {
  const q = ($("#hf-q")?.value || "").trim();
  if (!q) return;
  state.searchQuery = q;
  state.searchFormat = $("#hf-format")?.value || "";
  const box = $("#hf-results");
  box.innerHTML = `<div class="loading">Searching…</div>`;
  try {
    state.searchResults = await api(`/api/hf/search?q=${encodeURIComponent(q)}&format=${encodeURIComponent(state.searchFormat)}`);
    box.innerHTML = searchResultsHtml(state.searchResults);
  } catch (e) {
    box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
  }
  state.lastHtml = ""; // view content changed outside refresh()
}

function ollamaPanel() {
  const examples = ["qwen3:8b", "qwen3:0.6b", "hf.co/unsloth/Qwen3-0.6B-GGUF:Q4_K_M"];
  return `<div class="card narrow">
    <h3>Pull from Ollama</h3>
    <p class="small muted">Type a model name from <a href="https://ollama.com/library" target="_blank" rel="noopener">ollama.com/library</a>,
      or pull a GGUF straight from Hugging Face with <code>hf.co/&lt;user&gt;/&lt;repo&gt;:&lt;quant&gt;</code>.
      Models are stored in <code>/workspace/ollama</code> and can only be served by Ollama.</p>
    <div class="row gap">
      <input id="ollama-name" placeholder="e.g. qwen3:8b">
      <button class="btn primary" data-action="ollama-pull">Pull</button>
    </div>
    <div style="margin-top:10px" class="small muted">Examples:
      ${examples.map((x) => `<a href="#" class="chip" data-action="ollama-example" data-name="${esc(x)}">${esc(x)}</a>`).join("")}</div>
    <div class="info-box">Tip: for GGUF files you downloaded from Hugging Face, prefer <b>llama.cpp</b>. Importing them into Ollama makes a second copy on disk.</div>
    <p class="small muted">Progress shows on the <a href="#downloads">Downloads</a> tab. Requires Ollama to be installed.</p>
  </div>`;
}

/* ---------------- repo detail modal */
async function openRepo(repoText) {
  const repo = (repoText || "").trim();
  if (!repo) return toast("Enter a repo id like owner/model-name", "bad");
  openModal(`<div class="modal-head"><h2 class="mono">${esc(repo)}</h2><button class="btn ghost" data-action="close-modal">Close</button></div>
    <div class="loading">Reading repo from Hugging Face…</div>`, "wide");
  state.modalRepo = repo; // set after openModal(), which resets modal state
  state.versionsFilter = "all";
  await refreshRepoModal();
}

async function refreshRepoModal() {
  const repo = state.modalRepo;
  if (!repo) return;
  try {
    const info = await api(`/api/hf/inspect?repo=${encodeURIComponent(repo)}`);
    if (state.modalRepo !== repo) return;
    state.inspect.set(repo, info);
    const box = $("#modal-root .modal");
    if (box) box.innerHTML = repoDetail(info);
    loadVersions(info.repo);
  } catch (e) {
    const box = $("#modal-root .modal");
    if (box && state.modalRepo === repo) {
      box.innerHTML = `<div class="modal-head"><h2 class="mono">${esc(repo)}</h2><button class="btn ghost" data-action="close-modal">Close</button></div>
        <div class="err-box">${esc(e.message)}</div>`;
    }
  }
}

function fitPill(o) {
  const f = o.fit || {};
  const txt = { fits: "Fits", tight: "Tight", multi: "Multi-GPU", no: "Too big", unknown: "?" }[f.status] || "?";
  const tip = f.need_min ? `Needs ≈${fmtBytes(f.need_min)} to load, ≈${fmtBytes(f.need_ok)} for comfortable context. ${f.reason || ""}` : (f.reason || "");
  return `<div class="fit fit-${esc(f.status || "unknown")}" title="${esc(tip)}"><span>${esc(o.label)}</span><b>${txt}</b>
    ${f.need_min ? `<span class="muted">≈${fmtBytes(f.need_min)}</span>` : ""}</div>`;
}

function variantAction(info, v) {
  if (v.downloading) return `<span class="badge busy">Downloading</span>`;
  if (v.local_status === "complete") return `<span class="badge ok">Downloaded</span>`;
  const resume = ["partial", "failed", "interrupted", "downloading"].includes(v.local_status);
  return `<button class="btn sm ${resume ? "" : "primary"}" data-action="download-hf" data-repo="${esc(info.repo)}" data-variant="${esc(v.id)}">${resume ? "Resume" : "Download"}</button>`;
}

function repoDetail(info) {
  const g = info.gpu || {};
  const meta = [
    ["Format", FORMAT_TITLES[info.format] || info.format],
    ["Parameters", fmtParams(info.params) + (info.params_source ? ` (from ${info.params_source})` : "")],
    ["Architecture", info.architecture || "—"],
    ["Precision", info.dtype || info.quant_method || "—"],
    ["License", info.license || "—"],
    ["Downloads", fmtNum(info.downloads)],
    ["Updated", info.last_modified ? info.last_modified.slice(0, 10) : "—"],
    ["Gated", info.gated ? String(info.gated) : "No"],
  ];
  const rows = info.variants.map((v) => `<tr>
      <td><b>${esc(v.label)}</b>${v.parts > 1 ? ` <span class="muted small">(${v.parts} files)</span>` : ""}
        ${v.revision ? `<div class="small muted">branch <span class="mono">${esc(v.revision)}</span></div>` : ""}
        ${v.file_label && v.file_label !== v.label ? `<div class="small muted mono">${esc(v.file_label)}</div>` : ""}</td>
      <td>${v.size ? (v.size_estimated ? "≈" : "") + fmtBytes(v.size) : "—"}</td>
      <td>${v.engines.map(engineChip).join("")}</td>
      <td>${v.serve_options.map(fitPill).join("") || `<span class="muted small">add-on file</span>`}</td>
      <td class="right">${variantAction(info, v)}</td>
    </tr>`).join("");
  return `
    <div class="modal-head">
      <div><h2 class="mono">${esc(info.repo)}</h2>
        <a class="small" href="${esc(info.url)}" target="_blank" rel="noopener">Open on Hugging Face ↗</a></div>
      <div class="row gap"><button class="btn sm ghost" data-action="repo-refresh">Refresh</button>
        <button class="btn ghost" data-action="close-modal">Close</button></div>
    </div>
    <div class="kv" style="grid-template-columns:110px 1fr 110px 1fr">${meta.map(([k, v]) => `<div>${esc(k)}</div><div>${esc(v)}</div>`).join("")}</div>
    <div style="margin-top:10px">Runs on: ${info.engines.map(engineChip).join("") || `<span class="muted">no supported engine</span>`}</div>
    ${info.warnings.map((w) => `<div class="warn-box">${esc(w)}</div>`).join("")}
    <div class="small muted" style="margin:10px 0">
      ${g.name ? `VRAM fit is checked against <b>${esc(g.name)}</b> (${fmtBytes(g.vram)}${g.count > 1 ? ` ×${g.count}` : ""}). Hover a fit label for details.` : "No GPU detected, so VRAM fit is unknown."}
      Free disk: <b>${fmtBytes(info.disk_free)}</b>.
    </div>
    ${info.variants.length ? `<div class="table-wrap"><table>
      <tr><th>Option</th><th>Download</th><th>Engines</th><th>Runs as · VRAM fit</th><th></th></tr>${rows}</table></div>`
      : `<div class="err-box">Nothing downloadable was found in this repo.</div>`}
    <div class="section-title">Quantized versions of this model (FP8 · AWQ · GPTQ · GGUF · EXL2)</div>
    <div id="repo-versions"><div class="loading">Looking up versions on Hugging Face…</div></div>`;
}

async function loadVersions(repo) {
  try {
    let v = state.versions.get(repo);
    if (!v) {
      v = await api(`/api/hf/versions?repo=${encodeURIComponent(repo)}`);
      state.versions.set(repo, v);
    }
    if (state.modalRepo === repo) renderVersions(v);
  } catch (e) {
    const box = $("#repo-versions");
    if (box && state.modalRepo === repo) box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
  }
}

function renderVersions(v) {
  const box = $("#repo-versions");
  if (!box) return;
  if (!v.versions.length) {
    box.innerHTML = `<p class="muted small">No quantized versions are linked to this model on Hugging Face. Try the search box with the FP8 filter.</p>`;
    return;
  }
  const f = state.versionsFilter;
  const filters = [["all", `All (${v.versions.length})`], ...Object.entries(v.counts).filter(([, n]) => n).map(([k, n]) => [k, `${k} (${n})`])];
  const rows = v.versions.filter((r) => f === "all" || r.hints.includes(f));
  box.innerHTML = `
    <div class="row gap wrap" style="margin-bottom:8px">${filters.map(([k, l]) =>
      `<button class="btn sm ${f === k ? "primary" : "ghost"}" data-action="versions-filter" data-filter="${esc(k)}" data-repo="${esc(v.repo)}">${esc(l)}</button>`).join("")}</div>
    ${v.counts.FP8 ? `<div class="info-box">FP8 versions download at about half the size of BF16 and load faster on vLLM. Quality is usually very close to the original.</div>` : ""}
    <div class="table-wrap" style="max-height:340px;overflow-y:auto"><table>
      <tr><th>Repo</th><th>Format</th><th>Downloads</th><th></th></tr>
      ${rows.length ? rows.map((r) => `<tr><td class="mono">${esc(r.id)}</td>
        <td>${r.hints.map((h) => `<span class="chip hint">${esc(h)}</span>`).join("") || `<span class="muted small">other</span>`}</td>
        <td>${fmtNum(r.downloads)}</td>
        <td class="right"><button class="btn sm" data-action="hf-open" data-repo="${esc(r.id)}">Open</button></td></tr>`).join("")
        : `<tr><td colspan="4" class="muted small">None in this format.</td></tr>`}
    </table></div>`;
}

/* ================================================================ Downloads */
async function renderDownloads() {
  const [dl, ol] = await Promise.all([
    api("/api/downloads"),
    api("/api/ollama/models").catch((e) => ({ installed: true, error: e.message, models: [] })),
  ]);
  const active = dl.active.length ? dl.active.map(activeRow).join("")
    : `<p class="muted small" style="margin:0">No downloads running. Start one from the <a href="#library">Model Library</a>.</p>`;
  const recent = dl.recent.filter((j) => j.status !== "succeeded").slice(0, 5);
  const recentHtml = recent.length ? `<div class="section-title">Recent problems</div><div class="card">${recent.map((j) => `
    <div class="row between" style="padding:5px 0"><span>${esc(j.title)} <span class="badge ${statusClass(j.status)}">${esc(j.status)}</span>
      <span class="small muted">${ago(j.ended)}</span>${j.error ? `<div class="small err">${esc(j.error)}</div>` : ""}</span>
      <button class="btn sm ghost" data-action="log" data-job="${esc(j.id)}" data-title="${esc(j.title)}">Log</button></div>`).join("")}</div>` : "";

  const local = dl.local.length ? `<div class="table-wrap"><table>
      <tr><th>Model</th><th>Option</th><th>Format</th><th>Engines</th><th>Size</th><th>Status</th><th></th></tr>
      ${dl.local.map(localRow).join("")}</table></div>`
    : `<p class="muted small" style="margin:0">No models downloaded yet.</p>`;

  let ollamaHtml;
  if (!ol.installed) ollamaHtml = `<p class="muted small" style="margin:0">Ollama is not installed. <a href="#install">Install it</a> to pull from the Ollama library.</p>`;
  else if (ol.error) ollamaHtml = `<div class="err-box">${esc(ol.error)}</div>`;
  else if (!ol.models.length) ollamaHtml = `<p class="muted small" style="margin:0">No Ollama models yet. Pull one from the <a href="#library">Model Library</a> → Ollama library.</p>`;
  else ollamaHtml = `<div class="table-wrap"><table><tr><th>Name</th><th>Size</th><th>Details</th><th>Modified</th><th></th></tr>
      ${ol.models.map((m) => `<tr><td class="mono">${esc(m.name)}</td><td>${fmtBytes(m.size)}</td>
        <td>${[m.details.family, m.details.parameter_size, m.details.quantization_level].filter(Boolean).map((x) => `<span class="chip">${esc(x)}</span>`).join("")}</td>
        <td class="small muted">${esc((m.modified_at || "").slice(0, 10))}</td>
        <td class="right"><button class="btn sm ghost danger" data-action="delete-ollama" data-name="${esc(m.name)}">Delete</button></td></tr>`).join("")}
      </table></div>`;

  return `
    <div class="card"><div class="row between small"><span>Model storage <span class="mono muted">${esc(dl.disk.path)}</span></span>
      <span class="muted">${fmtBytes(dl.disk.free)} free of ${fmtBytes(dl.disk.total)}</span></div>
      ${bar(dl.disk.used, dl.disk.total, pct(dl.disk.used, dl.disk.total) > 90 ? "hot" : "")}</div>
    <div class="section-title">Active</div><div class="card">${active}</div>
    ${recentHtml}
    <div class="section-title">Hugging Face models</div><div class="card">${local}</div>
    <div class="section-title">Ollama models</div><div class="card">${ollamaHtml}</div>`;
}

function activeRow(j) {
  const p = j.progress || {};
  const total = p.total || 0, done = p.done || 0;
  return `<div class="dl-row">
    <div class="row between"><div><b>${esc(j.title)}</b>
      <div class="small muted">${j.kind === "ollama-pull" ? "Ollama" : "Hugging Face"} · running for ${fmtDur(j.elapsed)}</div></div>
      <div class="row gap"><button class="btn sm ghost" data-action="log" data-job="${esc(j.id)}" data-title="${esc(j.title)}">Log</button>
        <button class="btn sm danger" data-action="cancel" data-job="${esc(j.id)}">Cancel</button></div></div>
    ${bar(done, total || 1, total ? "" : "indeterminate")}
    <div class="row between small muted"><span>${fmtBytes(done)}${total ? ` / ${fmtBytes(total)} · ${pct(done, total).toFixed(1)}%` : ""}</span>
      <span>${p.speed ? `${fmtBytes(p.speed)}/s` : ""}${p.eta ? ` · ETA ${fmtDur(p.eta)}` : ""}</span></div>
    ${j.live ? `<div class="small mono muted ellipsis">${esc(j.live)}</div>` : ""}
  </div>`;
}

function localRow(m) {
  const st = m.downloading ? "downloading" : m.status;
  const canResume = !m.downloading && m.repo && m.variant_id && ["partial", "failed", "interrupted"].includes(st);
  const size = `${fmtBytes(m.disk_bytes)}${m.expected_bytes && st !== "complete" ? ` <span class="muted">/ ${m.size_estimated ? "≈" : ""}${fmtBytes(m.expected_bytes)}</span>` : ""}`;
  return `<tr>
    <td><b>${esc(m.title || m.id)}</b><div class="small muted mono ellipsis" style="max-width:340px" title="${esc(m.path)}">${esc(m.repo || m.path)}</div></td>
    <td>${esc(m.label || "")}</td>
    <td>${fmtChip(m.format)}</td>
    <td>${(m.engines || []).map(engineChip).join("")}</td>
    <td>${size}</td>
    <td><span class="badge ${statusClass(st)}">${esc(st)}</span></td>
    <td class="right"><div class="row gap" style="justify-content:flex-end">
      ${m.downloading ? `<button class="btn sm ghost" data-action="log" data-job="${esc(m.job_id)}" data-title="${esc(m.title || m.id)}">Log</button>` : ""}
      ${canResume ? `<button class="btn sm" data-action="download-hf" data-repo="${esc(m.repo)}" data-variant="${esc(m.variant_id)}">Resume</button>` : ""}
      <button class="btn sm ghost" data-action="copy" data-text="${esc(m.path)}" title="Copy the folder path">Path</button>
      ${m.downloading ? "" : `<button class="btn sm ghost danger" data-action="delete-local" data-id="${esc(m.id)}" data-title="${esc(m.title || m.id)}">Delete</button>`}
    </div></td></tr>`;
}

/* ================================================================ Settings */
async function renderSettings() {
  const s = await api("/api/settings");
  const field = (id, label, value, hint, ph = "") => `<label class="field"><span>${esc(label)}</span>
    <input id="${id}" value="${esc(value)}" placeholder="${esc(ph)}" autocomplete="off">${hint ? `<div class="small muted" style="margin-top:4px">${hint}</div>` : ""}</label>`;
  return `
    <div class="card narrow">
      <h3>Hugging Face</h3>
      <label class="field"><span>Access token ${s.hf_token_set ? `<span class="badge ok">saved</span>` : ""}</span>
        <input id="set-hf" type="password" autocomplete="off" placeholder="${s.hf_token_set ? "•••••••• (type to replace)" : "hf_…"}">
        <div class="small muted" style="margin-top:4px">Only needed for gated or private repos (e.g. official Llama). Create a <b>read</b> token at
          <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener">huggingface.co/settings/tokens</a>. Stored on the pod volume, never shown again.</div></label>
      ${s.hf_token_set ? `<label class="check" style="margin-bottom:14px"><input type="checkbox" id="set-hf-clear"> Remove the saved token</label>` : ""}
      <h3 style="margin-top:10px">Engine install options</h3>
      ${field("set-vllm", "vLLM version", s.vllm_version, "Empty = latest (recommended for new Qwen models). Example: <code>0.11.0</code>", "latest")}
      ${field("set-vllm-py", "vLLM Python version", s.vllm_python, "", "3.12")}
      ${field("set-tabby-py", "TabbyAPI Python version", s.tabby_python, "", "3.11")}
      ${field("set-llama-ref", "llama.cpp git tag/branch", s.llamacpp_ref, "Empty = latest master. Example: <code>b6500</code>", "master")}
      ${field("set-ollama-ctx", "Ollama context length (tokens)", s.ollama_context_length, "Applies to every Ollama model. Takes effect the next time an Ollama model is started on the Serve tab.", "8192")}
      <p class="small muted">These apply the next time you install or reinstall an engine.</p>
      <button class="btn primary" data-action="save-settings">Save settings</button>
    </div>
    <div class="card narrow"><h3>Paths on this pod</h3>
      <div class="kv">${Object.entries(s.paths).map(([k, v]) => `<div>${esc(k.replace("_", " "))}</div><div class="mono">${esc(v)}</div>`).join("")}</div>
    </div>`;
}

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
    <div class="card-head"><div><div class="card-title mono">${esc(d.served_name)}</div><div class="small muted">${esc(d.title)}</div></div>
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
  const opt = (s) => `<option value="${esc(s.key)}" ${s.key === sel.sourceKey ? "selected" : ""}>${esc(s.title)}${s.label ? " · " + esc(s.label) : ""} (${esc(FORMAT_TITLES[s.format] || s.format)}, ${fmtBytes(s.size)})</option>`;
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
    <div style="margin-bottom:14px">${src.serve_options.map(fitPill).join("")}</div>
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

/* ================================================================ Playground (Phase 4) */
async function renderPlayground() {
  const models = await api("/v1/models");
  state.pgModels = models.data.map((m) => m.id);
  if (!state.pgModels.includes(state.pgModel)) state.pgModel = state.pgModels[0] || "";
  if (!state.pgModels.length) {
    return `<div class="card empty"><h3>No model is being served</h3>
      <p class="muted">Start one on the <a href="#serve">Serve</a> tab, then chat with it here.</p></div>`;
  }
  const s = state.pgSettings;
  return `<div class="pg">
    <div class="card pg-side">
      <label class="field"><span>Model</span><select id="pg-model">${state.pgModels.map((m) =>
        `<option value="${esc(m)}" ${m === state.pgModel ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></label>
      <label class="field"><span>System prompt</span><textarea id="pg-system" rows="4" placeholder="Optional">${esc(s.system)}</textarea></label>
      <div class="row gap"><label class="field grow"><span>Temperature</span><input id="pg-temp" value="${esc(s.temperature)}"></label>
        <label class="field grow"><span>Top-p</span><input id="pg-topp" value="${esc(s.top_p)}"></label></div>
      <label class="field"><span>Max tokens</span><input id="pg-max" value="${esc(s.max_tokens)}"></label>
      <button class="btn ghost" data-action="pg-clear">Clear chat</button>
      <p class="small muted">Chats go through the same <code>/v1</code> gateway your apps use, so a working chat means the endpoint works.</p>
    </div>
    <div class="card pg-main">
      <div id="pg-messages" class="pg-messages"></div>
      <div class="row gap" style="align-items:stretch;margin-top:12px">
        <textarea id="pg-text" class="grow" rows="3" placeholder="Message… (Enter to send, Shift+Enter for a new line)"></textarea>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn primary" id="pg-send" data-action="pg-send" ${state.pgAbort ? "disabled" : ""}>Send</button>
          <button class="btn danger" id="pg-stop" data-action="pg-stop" ${state.pgAbort ? "" : "disabled"}>Stop</button>
        </div>
      </div>
    </div></div>`;
}
function afterPlayground() { renderMessages(); }

function splitThink(m) {
  let thinking = m.reasoning || "", answer = m.content || "";
  const open = answer.indexOf("<think>");
  if (open !== -1) {  // engine without a reasoning parser: thinking is inline
    const close = answer.indexOf("</think>", open);
    if (close === -1) { thinking += answer.slice(open + 7); answer = answer.slice(0, open); }
    else { thinking += answer.slice(open + 7, close); answer = answer.slice(0, open) + answer.slice(close + 8); }
  } else if (answer.includes("</think>")) {  // chat template opened <think> itself
    const close = answer.indexOf("</think>");
    thinking += answer.slice(0, close);
    answer = answer.slice(close + 8);
  }
  return { thinking: thinking.trim(), answer: answer.replace(/^\s+/, "") };
}

function statsText(s) {
  const parts = [];
  if (s.ttft != null) parts.push(`first token ${s.ttft.toFixed(2)} s`);
  if (s.tps != null) parts.push(`${s.tps.toFixed(1)} tokens/s${s.estimated ? " (est.)" : ""}`);
  if (s.prompt != null) parts.push(`${s.prompt} prompt + ${s.completion} completion tokens`);
  parts.push(`total ${s.total.toFixed(1)} s`);
  return parts.join(" · ");
}

function msgHtml(m, i) {
  if (m.role === "user") return `<div class="msg user"><div class="msg-role">You</div><div class="msg-body">${esc(m.content)}</div></div>`;
  const { thinking, answer } = splitThink(m);
  const thinkingNow = m.streaming && !answer;
  return `<div class="msg assistant" id="msg-${i}"><div class="msg-role">${esc(m.model || "Assistant")}</div>
    ${thinking ? `<details class="think" ${thinkingNow || m.thinkOpen ? "open" : ""}><summary>Thinking${thinkingNow ? "…" : ""}</summary><div class="msg-body muted">${esc(thinking)}</div></details>` : ""}
    <div class="msg-body">${esc(answer)}${m.streaming ? `<span class="cursor">▍</span>` : ""}</div>
    ${m.note ? `<div class="small muted">${esc(m.note)}</div>` : ""}
    ${m.error ? `<div class="err-box">${esc(m.error)}</div>` : ""}
    ${m.stats ? `<div class="msg-stats">${esc(statsText(m.stats))}</div>` : ""}</div>`;
}

function renderMessages() {
  const box = $("#pg-messages");
  if (!box) return;
  box.innerHTML = state.chat.length ? state.chat.map(msgHtml).join("")
    : `<div class="muted small" style="padding:40px;text-align:center">Send a message to <b>${esc(state.pgModel)}</b> to check that it works.</div>`;
  box.scrollTop = box.scrollHeight;
}

function updateMsg(i) {
  const el = $(`#msg-${i}`), box = $("#pg-messages");
  if (!el || !box) return;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 80;
  const det = el.querySelector("details");
  if (det) state.chat[i].thinkOpen = det.open;
  el.outerHTML = msgHtml(state.chat[i], i);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function setPgBusy(busy) {
  const send = $("#pg-send"), stop = $("#pg-stop");
  if (send) send.disabled = busy;
  if (stop) stop.disabled = !busy;
}

function readPgSettings() {
  const num = (id, def) => { const v = parseFloat($(id)?.value); return isFinite(v) ? v : def; };
  const s = state.pgSettings;
  s.system = $("#pg-system")?.value || "";
  s.temperature = num("#pg-temp", 0.7);
  s.top_p = num("#pg-topp", 0.95);
  s.max_tokens = Math.round(num("#pg-max", 2048));
}

async function pgSend() {
  if (state.pgAbort) return;
  const input = $("#pg-text");
  const text = (input?.value || "").trim();
  if (!text) return;
  readPgSettings();
  const s = state.pgSettings;
  const model = $("#pg-model").value;
  state.pgModel = model;
  const history = [];
  if (s.system) history.push({ role: "system", content: s.system });
  for (const m of state.chat) history.push({ role: m.role, content: m.role === "assistant" ? splitThink(m).answer : m.content });
  history.push({ role: "user", content: text });
  state.chat.push({ role: "user", content: text });
  const msg = { role: "assistant", content: "", reasoning: "", model, streaming: true };
  state.chat.push(msg);
  const idx = state.chat.length - 1;
  input.value = "";
  renderMessages();
  const ctrl = new AbortController();
  state.pgAbort = ctrl;
  setPgBusy(true);
  const t0 = performance.now();
  let tFirst = null, usage = null, pieces = 0, raf = null;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = null; updateMsg(idx); }); };
  try {
    const res = await fetch("/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
      body: JSON.stringify({ model, messages: history, stream: true, temperature: s.temperature, top_p: s.top_p, max_tokens: s.max_tokens }),
    });
    if (!res.ok) {
      const t = await res.text();
      let m = t;
      try { const j = JSON.parse(t); m = (j.error && j.error.message) || j.detail || t; } catch { /* keep text */ }
      throw new Error(`${res.status}: ${m}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
        if (j.usage) usage = j.usage;
        const delta = (j.choices && j.choices[0] && j.choices[0].delta) || {};
        const r = delta.reasoning_content || delta.reasoning || "";
        const c = delta.content || "";
        if (r || c) {
          if (tFirst == null) tFirst = performance.now();
          pieces++;
          msg.reasoning += r;
          msg.content += c;
          schedule();
        }
      }
    }
  } catch (e) {
    if (e.name === "AbortError") msg.note = "Stopped.";
    else msg.error = e.message;
  }
  const tEnd = performance.now();
  const genSec = tFirst ? (tEnd - tFirst) / 1000 : 0;
  const outTok = usage && usage.completion_tokens != null ? usage.completion_tokens : pieces;
  msg.streaming = false;
  msg.stats = {
    ttft: tFirst ? (tFirst - t0) / 1000 : null, total: (tEnd - t0) / 1000,
    prompt: usage ? usage.prompt_tokens : null, completion: usage ? usage.completion_tokens : null,
    estimated: !usage, tps: genSec > 0.05 && outTok ? outTok / genSec : null,
  };
  state.pgAbort = null;
  setPgBusy(false);
  updateMsg(idx);
}

/* ================================================================ Endpoints (Phase 4) */
async function renderEndpoints() {
  const [sys, models, deps] = await Promise.all([api("/api/system"), api("/v1/models"), api("/api/deployments")]);
  const base = `${sys.pod.public_url || location.origin}/v1`;
  const name = (models.data[0] && models.data[0].id) || "MODEL_NAME";
  const curl = `curl ${base}/chat/completions \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${name}", "messages": [{"role": "user", "content": "Hello!"}]}'`;
  const py = `from openai import OpenAI  # pip install openai\n\nclient = OpenAI(base_url="${base}", api_key="not-needed")\n\nresp = client.chat.completions.create(\n    model="${name}",\n    messages=[{"role": "user", "content": "Hello!"}],\n)\nprint(resp.choices[0].message.content)`;
  const pyStream = `stream = client.chat.completions.create(\n    model="${name}",\n    messages=[{"role": "user", "content": "Write a short poem."}],\n    stream=True,\n)\nfor chunk in stream:\n    if chunk.choices and chunk.choices[0].delta.content:\n        print(chunk.choices[0].delta.content, end="", flush=True)`;
  const js = `const res = await fetch("${base}/chat/completions", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify({\n    model: "${name}",\n    messages: [{ role: "user", content: "Hello!" }],\n  }),\n});\nconsole.log((await res.json()).choices[0].message.content);`;
  const snippet = (title, code) => `<div class="card"><div class="card-head"><h3>${esc(title)}</h3>
    <button class="btn sm" data-action="copy" data-text="${esc(code)}">Copy</button></div><pre class="code">${esc(code)}</pre></div>`;
  const shown = deps.filter((d) => ["starting", "ready", "stopping"].includes(d.status));
  const rows = shown.length ? shown.map((d) => `<tr><td class="mono">${esc(d.served_name)}</td><td>${esc(d.engine_title)}</td>
      <td class="small muted">${esc(d.title)}</td><td><span class="badge ${statusClass(d.status)}">${esc(d.status)}</span></td>
      <td class="right"><button class="btn sm ghost" data-action="copy" data-text="${esc(d.served_name)}">Copy name</button></td></tr>`).join("")
    : `<tr><td colspan="5" class="muted small">No models are being served. Start one on the <a href="#serve">Serve</a> tab.</td></tr>`;
  return `
    <div class="card"><h3>Base URL</h3>
      <div class="row gap"><code class="endpoint grow">${esc(base)}</code><button class="btn sm" data-action="copy" data-text="${esc(base)}">Copy</button></div>
      <p class="small muted">OpenAI-compatible: works with the OpenAI SDKs, LangChain, LlamaIndex, Open WebUI and most tools that accept a custom OpenAI base URL. Choose the model with the <code>model</code> field.</p>
      <div class="warn-box">No authentication yet. Anyone who has this URL can use your GPU. Any API key value is accepted for now.</div>
      ${sys.pod.public_url ? `<div class="info-box">RunPod's proxy drops requests that stay silent for about 100 seconds. Use <code>"stream": true</code> for long answers.</div>` : ""}
    </div>
    <div class="card"><h3>Models you can call</h3><div class="table-wrap"><table>
      <tr><th>model</th><th>Engine</th><th>Source</th><th>Status</th><th></th></tr>${rows}</table></div></div>
    <div class="card"><h3>Routes</h3><div class="table-wrap"><table>
      <tr><th>Method</th><th>Path</th><th>Use</th></tr>
      <tr><td>GET</td><td class="mono">/v1/models</td><td>List served models</td></tr>
      <tr><td>POST</td><td class="mono">/v1/chat/completions</td><td>Chat (supports <code>stream</code>, tools if enabled)</td></tr>
      <tr><td>POST</td><td class="mono">/v1/completions</td><td>Raw text completion</td></tr>
      <tr><td>POST</td><td class="mono">/v1/embeddings</td><td>Embeddings (only for embedding models)</td></tr>
    </table></div></div>
    ${snippet("curl", curl)}
    ${snippet("Python (openai SDK)", py)}
    ${snippet("Python: streaming", pyStream)}
    ${snippet("JavaScript (fetch)", js)}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast("Copied to clipboard");
}

/* ================================================================ modals + logs */
function openModal(html, cls = "") {
  closeModal();
  $("#modal-root").innerHTML = `<div class="modal-backdrop"><div class="modal ${cls}">${html}</div></div>`;
}
function closeModal() {
  clearTimeout(state.logTimer);
  state.logJob = null;
  state.modalRepo = null;
  $("#modal-root").innerHTML = "";
}

function openLog(jobId, title, kind = "job") {
  openModal(`<div class="modal-head"><h2>${esc(title || "Job log")}</h2>
      <div class="row gap"><span id="log-status" class="badge">…</span><span id="log-cancel"></span>
      <button class="btn ghost" data-action="close-modal">Close</button></div></div>
    <pre class="log" id="log-pre"></pre><div class="log-live" id="log-live"></div>`, "wide");
  state.logJob = jobId;
  state.logKind = kind;
  state.logOffset = kind === "deploy" ? null : 0;
  pollLog();
}

async function pollLog() {
  const jobId = state.logJob;
  if (!jobId) return;
  let d = null;
  const base = state.logKind === "deploy" ? `/api/deployments/${jobId}/log` : `/api/jobs/${jobId}/log`;
  try { d = await api(state.logOffset == null ? base : `${base}?offset=${state.logOffset}`); }
  catch (e) { const l = $("#log-live"); if (l) l.textContent = e.message; }
  if (state.logJob !== jobId) return;
  if (d) {
    const pre = $("#log-pre");
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 40;
    if (d.lines.length) pre.append(document.createTextNode(d.lines.join("\n") + "\n"));
    state.logOffset = d.next;
    $("#log-live").textContent = d.live || "";
    $("#log-status").textContent = d.status;
    $("#log-status").className = `badge ${statusClass(d.status)}`;
    if (d.truncated && !pre.dataset.noted) { pre.dataset.noted = "1"; pre.prepend(document.createTextNode("… (earlier lines omitted)\n")); }
    const isDeploy = state.logKind === "deploy";
    $("#log-cancel").innerHTML = !isDeploy && ACTIVE.includes(d.status)
      ? `<button class="btn sm danger" data-action="cancel" data-job="${esc(jobId)}">Cancel</button>` : "";
    if (atBottom) pre.scrollTop = pre.scrollHeight;
    if (!isDeploy && !ACTIVE.includes(d.status)) return;
  }
  state.logTimer = setTimeout(pollLog, state.logKind === "deploy" ? 1500 : 1000);
}

async function doOllamaPull() {
  const name = ($("#ollama-name")?.value || "").trim();
  if (!name) return toast("Enter a model name", "bad");
  const r = await api("/api/downloads/ollama", { method: "POST", body: { name } });
  toast(`Pull started: ${r.target}. Follow it on the Downloads tab.`, "ok");
}

/* ================================================================ events */
document.addEventListener("click", async (e) => {
  if (e.target.classList && e.target.classList.contains("modal-backdrop")) return closeModal();
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const d = el.dataset;
  if (el.tagName === "A") e.preventDefault();
  try {
    switch (d.action) {
      case "install": {
        if (d.reinstall && !confirm("Reinstall this engine? The current install is replaced.")) return;
        el.disabled = true;
        await api(`/api/engines/${d.engine}/install`, { method: "POST" });
        toast("Install started", "ok");
        refresh();
        break;
      }
      case "check": {
        el.disabled = true; el.textContent = "Checking…";
        const r = await api(`/api/engines/${d.engine}/check`, { method: "POST" });
        toast(r.ok ? "Check passed" : "Check failed: see the card for details", r.ok ? "ok" : "bad");
        refresh();
        break;
      }
      case "uninstall": {
        if (!confirm("Uninstall this engine and delete its files? Downloaded models are kept.")) return;
        el.disabled = true; el.textContent = "Removing…";
        await api(`/api/engines/${d.engine}/uninstall`, { method: "POST" });
        toast("Uninstalled", "ok");
        refresh();
        break;
      }
      case "log": openLog(d.job, d.title); break;
      case "cancel": {
        el.disabled = true;
        await api(`/api/jobs/${d.job}/cancel`, { method: "POST" });
        toast("Cancelling…");
        refresh();
        break;
      }
      case "close-modal": closeModal(); break;
      case "lib-source": state.libSource = d.source; refresh(); break;
      case "hf-search": await doSearch(); break;
      case "hf-open": await openRepo(d.repo); break;
      case "versions-filter": {
        state.versionsFilter = d.filter;
        const v = state.versions.get(d.repo);
        if (v) renderVersions(v);
        break;
      }
      case "hf-open-input": await openRepo($("#hf-q")?.value); break;
      case "repo-refresh": {
        const repo = state.modalRepo;
        el.disabled = true;
        await api(`/api/hf/inspect?repo=${encodeURIComponent(repo)}&refresh=true`);
        state.inspect.delete(repo);
        await refreshRepoModal();
        break;
      }
      case "download-hf": {
        el.disabled = true;
        const r = await api("/api/downloads/hf", { method: "POST", body: { repo: d.repo, variant_id: d.variant } });
        toast(`Download started: ${r.title}`, "ok");
        state.inspect.delete(d.repo);
        if (state.modalRepo) await refreshRepoModal();
        else refresh();
        break;
      }
      case "ollama-pull": await doOllamaPull(); break;
      case "ollama-example": { const i = $("#ollama-name"); if (i) { i.value = d.name; i.focus(); } break; }
      case "delete-local": {
        if (!confirm(`Delete ${d.title} from disk?`)) return;
        await api(`/api/models/local/${encodeURIComponent(d.id)}`, { method: "DELETE" });
        state.inspect.clear();
        toast("Deleted", "ok");
        refresh();
        break;
      }
      case "delete-ollama": {
        if (!confirm(`Delete Ollama model ${d.name}?`)) return;
        await api(`/api/ollama/models?name=${encodeURIComponent(d.name)}`, { method: "DELETE" });
        toast("Deleted", "ok");
        refresh();
        break;
      }
      case "copy": await copyText(d.text); break;
      case "serve-engine": state.serve.sel.engine = d.engine; rerenderServeForm(); break;
      case "serve-start": await serveStart(el); break;
      case "serve-reload": {
        state.serve.data = await api("/api/serve/sources");
        state.serve.sel = selFor(state.serve.data, state.serve.sel && state.serve.sel.sourceKey, state.serve.sel && state.serve.sel.engine);
        rerenderServeForm();
        toast("Model list reloaded");
        break;
      }
      case "dep-log": openLog(d.id, d.title, "deploy"); break;
      case "dep-chat": state.pgModel = d.name; location.hash = "#playground"; break;
      case "dep-stop": {
        if (!confirm(`Stop serving ${d.name}? This frees its GPU memory.`)) return;
        el.disabled = true; el.textContent = "Stopping…";
        await api(`/api/deployments/${d.id}/stop`, { method: "POST" });
        toast("Stopped", "ok");
        await updateServe();
        break;
      }
      case "dep-restart": {
        el.disabled = true; el.textContent = "Starting…";
        const r = await api(`/api/deployments/${d.id}/restart`, { method: "POST" });
        toast(`Restarting ${r.served_name}…`, "ok");
        await updateServe();
        break;
      }
      case "dep-remove": {
        if (!confirm(`Remove ${d.name} from the list? (The model files stay on disk.)`)) return;
        await api(`/api/deployments/${d.id}`, { method: "DELETE" });
        await updateServe();
        break;
      }
      case "pg-send": await pgSend(); break;
      case "pg-stop": if (state.pgAbort) state.pgAbort.abort(); break;
      case "pg-clear": if (state.pgAbort) state.pgAbort.abort(); state.chat = []; renderMessages(); break;
      case "save-settings": {
        const body = {
          vllm_version: $("#set-vllm").value.trim(), vllm_python: $("#set-vllm-py").value.trim(),
          tabby_python: $("#set-tabby-py").value.trim(), llamacpp_ref: $("#set-llama-ref").value.trim(),
          ollama_context_length: $("#set-ollama-ctx").value.trim(),
        };
        const tok = $("#set-hf").value.trim();
        if (tok) body.hf_token = tok;
        if ($("#set-hf-clear")?.checked) body.hf_token = "";
        await api("/api/settings", { method: "PUT", body });
        state.inspect.clear();
        toast("Settings saved", "ok");
        refresh(true);
        break;
      }
    }
  } catch (err) {
    toast(err.message, "bad", 8000);
    if (el.isConnected) el.disabled = false;
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeModal();
  if (e.key === "Enter" && e.target.id === "hf-q") doSearch();
  if (e.key === "Enter" && e.target.id === "ollama-name") doOllamaPull().catch((err) => toast(err.message, "bad", 8000));
  if (e.key === "Enter" && !e.shiftKey && e.target.id === "pg-text") { e.preventDefault(); pgSend(); }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "sv-source" && state.serve) {
    state.serve.sel = selFor(state.serve.data, e.target.value, state.serve.sel && state.serve.sel.engine);
    rerenderServeForm();
  }
  if (e.target.id === "pg-model") state.pgModel = e.target.value;
});
document.addEventListener("input", (e) => {
  if (e.target.id === "hf-q") state.searchQuery = e.target.value;
});

window.addEventListener("hashchange", () => { closeModal(); go(); });

(async function boot() {
  try { renderChrome(await api("/api/system")); } catch { /* shown by the tab */ }
  go();
})();
