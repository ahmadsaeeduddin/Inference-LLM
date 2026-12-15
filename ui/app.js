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
const visionChip = `<span class="chip vision" title="Accepts images as input">Vision</span>`;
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
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (r.headers.get("content-type")?.includes("text/html") || /^\s*</.test(text)) {
      throw new Error(`This server returned a web page for ${path}. Open the panel from its API server, or run node scripts/preview-ui.cjs for a local frontend preview.`);
    }
    if (r.ok) throw new Error(`Invalid response from ${path} (expected JSON).`);
    data = { detail: text };
  }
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
  pgImages: [], pgVision: {},
  lg: { model: "", status: "", q: "", rows: [], more: false, paged: false, lastRows: "" },
  mx: { range: "1h", model: "", data: null },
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
  { id: "logs", title: "Logs", render: renderLogs, update: updateLogs, poll: 4000 },
  { id: "metrics", title: "Metrics", render: renderMetrics, update: updateMetrics, after: afterMetrics, poll: 5000 },
  { sep: true },
  { id: "settings", title: "Settings", render: renderSettings },
];

function renderNav() {
  const link = (id) => {
    const tab = TABS.find((t) => t.id === id);
    const current = state.tab === id ? ' aria-current="page"' : "";
    return `<a class="nav-item" href="#${id}"${current}>${esc(tab.title)}</a>`;
  };
  const menu = (title, ids) => `<details class="nav-menu">
    <summary class="${ids.includes(state.tab) ? "selected" : ""}">${title}</summary>
    <div class="nav-options">${ids.map(link).join("")}</div></details>`;
  $("#nav").innerHTML = link("overview") + menu("Workspace", ["install", "library", "downloads", "serve"])
    + menu("Operations", ["playground", "endpoints", "logs", "metrics"]) + link("settings");
  if (state.tab === "library") $(".catalog-link").setAttribute("aria-current", "page");
  else $(".catalog-link").removeAttribute("aria-current");
}

document.addEventListener("click", (event) => {
  document.querySelectorAll(".nav-menu[open]").forEach((menu) => {
    if (!menu.contains(event.target) || event.target.closest("a")) menu.open = false;
  });
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const menu = $(".nav-menu[open]");
  if (menu) { menu.open = false; $("summary", menu).focus(); }
});

function go() {
  const id = (location.hash || "#overview").slice(1);
  const tab = TABS.find((t) => t.id === id) || TABS[0];
  state.tab = tab.id;
  state.lastHtml = "";
  clearTimeout(state.timer);
  const tip = $("#chart-tip");
  if (tip) tip.style.display = "none";
  renderNav();
  document.body.dataset.page = tab.id;
  $("#page-title").textContent = tab.id === "overview" ? "System overview." : tab.title;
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
  const nextStep = steps.find(([done]) => !done);
  const memory = sys.ram;
  const readouts = [
    [installed.length, "Engines installed", "#install"],
    [complete.length, "Local models", "#downloads"],
    [live.length, "Active deployments", "#serve"],
  ];
  return `
  <section class="monitor-stage" aria-label="System memory and activity">
    <div class="monitor">
      <div class="monitor-surface">
        <div class="monitor-cap"><span><i aria-hidden="true"></i> Resource monitor</span><a href="#metrics">View metrics ↗</a></div>
        <div class="memory-reading"><span>System RAM in use</span><strong>${fmtBytes(memory.used)}</strong></div>
        <div class="memory-scale">${bar(memory.used, memory.total)}<div><span>0</span><span>${fmtBytes(memory.total)} total</span></div></div>
      </div>
      <div class="readouts">${readouts.map(([n, label, url]) => `<a href="${url}"><strong>${n}</strong><span>${label}</span></a>`).join("")}</div>
    </div>
  </section>
  <div class="system-heading"><h2>Machine details</h2><a class="next-step" href="${nextStep[2]}">${esc(nextStep[1])} →</a></div>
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
    <div style="margin-bottom:6px">${fmtChip(info.format)}<span class="chip">${fmtParams(info.params)} params</span>${info.vision ? visionChip : ""}${info.engines.map(engineChip).join("")}</div>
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
  const examples = ["qwen3:8b", "qwen3:0.6b", "qwen2.5vl:7b", "qwen3-vl:8b", "gemma3:4b", "hf.co/unsloth/Qwen3-0.6B-GGUF:Q4_K_M"];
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

function fitPill(o, scale) {
  const f = o.fit || {};
  const txt = { fits: "Fits", tight: "Tight", multi: "Multi-GPU", no: "Too big", unknown: "?" }[f.status] || "?";
  const tip = f.need_min ? `Needs ≈${fmtBytes(f.need_min)} to load, ≈${fmtBytes(f.need_ok)} for comfortable context. ${f.reason || ""}` : (f.reason || "");
  const ruler = f.vram && f.need_min && scale ? `<div class="fit-ruler" aria-hidden="true">
    <i style="width:${pct(f.need_ok, scale)}%"></i><b style="width:${pct(f.need_min, scale)}%"></b>
    <em style="left:${pct(f.vram, scale)}%"></em></div>` : "";
  return `<div class="fit fit-${esc(f.status || "unknown")}" title="${esc(tip)}"><span>${esc(o.label)}</span><b>${txt}</b>
    ${f.need_min ? `<span class="muted">≈${fmtBytes(f.need_min)}</span>` : ""}${ruler}</div>`;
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
  // All options in this repository share one scale, including options larger than the GPU.
  const fitScale = info.variants.reduce((largest, variant) =>
    variant.serve_options.reduce((n, option) => Math.max(n, option.fit?.need_ok || 0), largest), g.vram || 0);
  const rows = info.variants.map((v) => `<tr>
      <td><b>${esc(v.label)}</b>${v.parts > 1 ? ` <span class="muted small">(${v.parts} files)</span>` : ""}
        ${v.revision ? `<div class="small muted">branch <span class="mono">${esc(v.revision)}</span></div>` : ""}
        ${v.file_label && v.file_label !== v.label ? `<div class="small muted mono">${esc(v.file_label)}</div>` : ""}</td>
      <td>${v.size ? (v.size_estimated ? "≈" : "") + fmtBytes(v.size) : "—"}</td>
      <td>${v.engines.map(engineChip).join("")}</td>
      <td>${v.serve_options.map((option) => fitPill(option, fitScale)).join("") || `<span class="muted small">add-on file</span>`}</td>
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
    <div style="margin-top:10px">Runs on: ${info.engines.map(engineChip).join("") || `<span class="muted">no supported engine</span>`}${info.vision ? ` ${visionChip}` : ""}</div>
    ${info.vision_note ? `<div class="${info.vision ? "info-box" : "warn-box"}"><b>Image input:</b> ${esc(info.vision_note)}</div>` : ""}
    ${info.warnings.map((w) => `<div class="warn-box">${esc(w)}</div>`).join("")}
    <div class="small muted" style="margin:10px 0">
      ${g.name ? `VRAM fit is checked against <b>${esc(g.name)}</b> (${fmtBytes(g.vram)}${g.count > 1 ? ` ×${g.count}` : ""}). On each ruler, solid shows estimated load memory, shading adds context headroom, and the tick marks single-GPU capacity.` : "No GPU detected, so VRAM fit is unknown."}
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

/* ================================================================ Playground (Phase 4) */
async function renderPlayground() {
  const models = await api("/v1/models");
  state.pgModels = models.data.map((m) => m.id);
  state.pgVision = Object.fromEntries(models.data.map((m) => [m.id, !!m.vision]));
  if (!state.pgModels.includes(state.pgModel)) state.pgModel = state.pgModels[0] || "";
  if (!state.pgModels.length) {
    return `<div class="card empty"><h3>No model is being served</h3>
      <p class="muted">Start one on the <a href="#serve">Serve</a> tab, then chat with it here.</p></div>`;
  }
  const s = state.pgSettings;
  return `<div class="pg">
    <div class="card pg-side">
      <label class="field"><span>Model</span><select id="pg-model">${state.pgModels.map((m) =>
        `<option value="${esc(m)}" ${m === state.pgModel ? "selected" : ""}>${esc(m)}${state.pgVision[m] ? " (vision)" : ""}</option>`).join("")}</select></label>
      <div id="pg-vision" style="margin:-6px 0 14px">${visionNote(state.pgModel)}</div>
      <label class="field"><span>System prompt</span><textarea id="pg-system" rows="4" placeholder="Optional">${esc(s.system)}</textarea></label>
      <div class="row gap"><label class="field grow"><span>Temperature</span><input id="pg-temp" value="${esc(s.temperature)}"></label>
        <label class="field grow"><span>Top-p</span><input id="pg-topp" value="${esc(s.top_p)}"></label></div>
      <label class="field"><span>Max tokens</span><input id="pg-max" value="${esc(s.max_tokens)}"></label>
      <button class="btn ghost" data-action="pg-clear">Clear chat</button>
      <p class="small muted">Chats go through the same <code>/v1</code> gateway your apps use, so a working chat means the endpoint works.</p>
    </div>
    <div class="card pg-main">
      <div id="pg-messages" class="pg-messages"></div>
      <div id="pg-attach" class="pg-attach" style="display:none"></div>
      <div class="row gap" style="align-items:stretch;margin-top:12px">
        <textarea id="pg-text" class="grow" rows="3" placeholder="Message… (Enter to send, Shift+Enter for a new line, paste or drop images)"></textarea>
        <input type="file" id="pg-file" accept="image/*" multiple hidden>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn ghost" data-action="pg-attach" title="Attach images (or paste / drag them in)">Image</button>
          <button class="btn primary" id="pg-send" data-action="pg-send" ${state.pgAbort ? "disabled" : ""}>Send</button>
          <button class="btn danger" id="pg-stop" data-action="pg-stop" ${state.pgAbort ? "" : "disabled"}>Stop</button>
        </div>
      </div>
    </div></div>`;
}
function afterPlayground() { renderMessages(); renderAttach(); bindPlaygroundDrops(); }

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
  if (m.role === "user") return `<div class="msg user"><div class="msg-role">You</div>
    ${m.images && m.images.length ? `<div class="msg-imgs">${m.images.map((u) => `<img src="${esc(u)}" alt="">`).join("")}</div>` : ""}
    ${m.content ? `<div class="msg-body">${esc(m.content)}</div>` : ""}</div>`;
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
  const images = state.pgImages.slice();
  if (!text && !images.length) return;
  readPgSettings();
  const s = state.pgSettings;
  const model = $("#pg-model").value;
  state.pgModel = model;
  const history = [];
  if (s.system) history.push({ role: "system", content: s.system });
  const userContent = (m) => (m.images && m.images.length
    ? [...(m.content ? [{ type: "text", text: m.content }] : []), ...m.images.map((u) => ({ type: "image_url", image_url: { url: u } }))]
    : m.content);
  for (const m of state.chat) history.push({ role: m.role, content: m.role === "assistant" ? splitThink(m).answer : userContent(m) });
  const userMsg = { role: "user", content: text, images };
  history.push({ role: "user", content: userContent(userMsg) });
  state.chat.push(userMsg);
  state.pgImages = [];
  renderAttach();
  const msg = { role: "assistant", content: "", reasoning: "", model, streaming: true };
  state.chat.push(msg);
  const idx = state.chat.length - 1;
  input.value = "";
  renderMessages();
  const ctrl = new AbortController();
  state.pgAbort = ctrl;
  setPgBusy(true);
  const t0 = performance.now();
  let tFirst = null, usage = null, pieces = 0, raf = null, finish = null;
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
        if (j.choices && j.choices[0] && j.choices[0].finish_reason) finish = j.choices[0].finish_reason;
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
  if (!msg.error && finish && finish !== "length" && !splitThink(msg).answer && msg.reasoning.trim()) {
    // finished with only "thinking": the reasoning parser is on for a model that doesn't think
    msg.content = msg.reasoning;
    msg.reasoning = "";
    msg.note = "The engine labelled this whole answer as thinking. This model doesn't think: serve it again with Reasoning parser = None.";
  }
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
  const vis = models.data.find((m) => m.vision);
  const visName = vis ? vis.id : "VISION_MODEL_NAME";
  const pyVision = `import base64\n\nimg = base64.b64encode(open("photo.jpg", "rb").read()).decode()\nresp = client.chat.completions.create(\n    model="${visName}",\n    messages=[{"role": "user", "content": [\n        {"type": "text", "text": "What is in this image?"},\n        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img}"}},\n    ]}],\n)\nprint(resp.choices[0].message.content)`;
  const shown = deps.filter((d) => ["starting", "ready", "stopping"].includes(d.status));
  const rows = shown.length ? shown.map((d) => `<tr><td class="mono">${esc(d.served_name)}${d.vision ? ` ${visionChip}` : ""}</td><td>${esc(d.engine_title)}</td>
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
    ${snippet(vis ? `Python: ask about an image (${vis.id} accepts images)` : "Python: ask about an image (needs a model with the Vision badge)", pyVision)}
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

/* ================================================================ Metrics (Phase 5) */
// Chart inks for the light panel surface.
const CH = { s: ["#48651b", "#884725", "#276879"], bad: "#ac3632", grid: "#dcded4", axis: "#9fa695", ink2: "#566152" };
const RANGE_LABELS = { "15m": "15 min", "1h": "1 hour", "6h": "6 hours", "24h": "24 hours", "7d": "7 days" };
const charts = new Map();
const GB = 1024 ** 3;

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= m * p + 1e-9) return m * p;
  return 10 * p;
}
function axisTime(t, span) {
  const d = new Date(t * 1000);
  if (span > 2 * 86400) return d.toLocaleDateString([], { weekday: "short", day: "numeric" });
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
const roundTop = (x, y, w, h, r) => {
  r = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

/* c = {id, kind: "line"|"stack", xs: [unix s], domain: [t0, t1], step?, gap?, yMax?, fmt, series: [{name, color, values}]} */
function chartSvg(c) {
  const W = 600, H = 200, L = 48, T = 12, B = 24;
  const multi = c.series.length > 1;
  const R = c.kind === "line" ? 64 : 12;
  const pw = W - L - R, ph = H - T - B;
  const [x0, x1] = c.domain;
  const X = (t) => L + ((t - x0) / (x1 - x0)) * pw;
  let maxV = 0;
  if (c.kind === "stack") c.xs.forEach((_, i) => { maxV = Math.max(maxV, c.series.reduce((a, s) => a + (s.values[i] || 0), 0)); });
  else c.series.forEach((s) => s.values.forEach((v) => { if (v != null && v > maxV) maxV = v; }));
  const yMax = c.yMax || niceMax(maxV);
  const Y = (v) => T + ph - (Math.min(v, yMax) / yMax) * ph;
  Object.assign(c, { W, H, L, R, T, B, pw, ph, X, Y, yMax });
  const hasData = c.series.some((s) => s.values.some((v) => v != null && v > 0));
  let g = "";
  for (const f of [0, 0.5, 1]) {
    const y = Y(yMax * f);
    g += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${f === 0 ? CH.axis : CH.grid}" stroke-width="1"/>`;
    g += `<text x="${L - 6}" y="${y + 4}" text-anchor="end" class="ch-tick">${esc(c.fmt(yMax * f, true))}</text>`;
  }
  const span = x1 - x0;
  for (let k = 0; k <= 4; k++) {
    const t = x0 + (span * k) / 4;
    g += `<text x="${X(t)}" y="${H - 6}" text-anchor="${k === 0 ? "start" : k === 4 ? "end" : "middle"}" class="ch-tick">${esc(axisTime(t, span))}</text>`;
  }
  let marks = "";
  if (c.kind === "stack") {
    const band = (c.step / span) * pw;
    const bw = Math.max(2, Math.min(24, band * 0.72));
    c.bw = bw;
    c.xs.forEach((t, i) => {
      let base = Y(0), first = true;
      const segs = c.series.map((s) => s.values[i] || 0);
      const lastIdx = segs.reduce((a, v, k) => (v > 0 ? k : a), -1);
      segs.forEach((v, k) => {
        if (v <= 0) return;
        const full = (Math.min(v, yMax) / yMax) * ph;
        const gap = first ? 0 : 2;
        const h = Math.max(1, full - gap);
        const y = base - gap - h;
        const x = X(t) - bw / 2;
        marks += k === lastIdx ? `<path d="${roundTop(x, y, bw, h, 4)}" fill="${c.series[k].color}"/>`
          : `<rect x="${x}" y="${y}" width="${bw}" height="${h}" fill="${c.series[k].color}"/>`;
        base = y;
        first = false;
      });
    });
  } else {
    const labels = [];
    c.series.forEach((s) => {
      let d = "", prev = null, lastPt = null;
      const pts = c.xs.map((t, i) => (s.values[i] == null ? null : [X(t), Y(s.values[i]), t]));
      pts.forEach((p, i) => {
        if (!p) { prev = null; return; }
        const brk = !prev || (c.gap && p[2] - prev[2] > c.gap);
        d += `${brk ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`;
        const next = pts[i + 1];
        const isolated = brk && (!next || (c.gap && next[2] - p[2] > c.gap));
        if (isolated) marks += `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="${s.color}" stroke="#ffffff" stroke-width="2"/>`;
        prev = p;
        lastPt = { p, v: s.values[i] };
      });
      if (d) marks += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (lastPt) labels.push({ y: lastPt.p[1], text: multi ? s.name : c.fmt(lastPt.v) });
    });
    labels.sort((a, b) => a.y - b.y);
    let lastY = -99;
    for (const l of labels) {  // direct labels at the line ends; skipped when they would collide
      if (l.y - lastY < 13) continue;
      marks += `<text x="${W - R + 6}" y="${l.y + 4}" class="ch-end">${esc(l.text)}</text>`;
      lastY = l.y;
    }
  }
  const empty = hasData ? "" : `<text x="${L + pw / 2}" y="${T + ph / 2}" text-anchor="middle" class="ch-empty">${esc(c.empty || "No data in this time range yet")}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(c.title || "")}">
    ${g}${marks}${empty}
    <rect class="ch-band" x="0" y="${T}" width="0" height="${ph}" fill="#455820" opacity="0.09" visibility="hidden"/>
    <line class="ch-xh" x1="0" x2="0" y1="${T}" y2="${T + ph}" stroke="${CH.ink2}" stroke-width="1" visibility="hidden"/>
    <rect class="ch-hit" data-chart="${esc(c.id)}" x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent" tabindex="0"/>
  </svg>`;
}

function chartCard(c) {
  charts.set(c.id, c);
  const legend = c.series.length > 1 ? `<div class="ch-legend">${c.series.map((s) =>
    `<span><i class="${c.kind === "stack" ? "sq" : "ln"}" style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>` : "";
  const rows = c.xs.map((t, i) => [t, c.series.map((s) => s.values[i])]).filter(([, vs]) => vs.some((v) => v != null && v !== 0));
  const table = `<details class="ch-table"><summary>Show as table</summary><div class="table-wrap" style="max-height:220px;overflow-y:auto"><table>
    <tr><th>Time</th>${c.series.map((s) => `<th class="num">${esc(s.name)}</th>`).join("")}</tr>
    ${rows.length ? rows.slice().reverse().map(([t, vs]) => `<tr><td>${esc(fmtFull(t))}</td>${vs.map((v) => `<td class="num">${v == null ? "—" : esc(c.fmt(v))}</td>`).join("")}</tr>`).join("")
      : `<tr><td colspan="${c.series.length + 1}" class="muted small">No data</td></tr>`}</table></div></details>`;
  return `<div class="card chart-card"><div class="ch-title">${esc(c.title)}</div>
    ${c.sub ? `<div class="small muted">${esc(c.sub)}</div>` : ""}${legend}${chartSvg(c)}${table}</div>`;
}

function chartTip() {
  let tip = $("#chart-tip");
  if (!tip) { tip = document.createElement("div"); tip.id = "chart-tip"; tip.className = "chart-tip"; document.body.appendChild(tip); }
  return tip;
}

function nearestIndex(xs, t) {
  let best = -1, bd = Infinity;
  xs.forEach((x, i) => { const dd = Math.abs(x - t); if (dd < bd) { bd = dd; best = i; } });
  return best;
}

function showChartPoint(hit, c, i, clientX, clientY) {
  const svg = hit.ownerSVGElement;
  if (i < 0 || i >= c.xs.length) return hideChartPoint(hit);
  const x = c.X(c.xs[i]);
  if (c.kind === "stack") {
    const band = svg.querySelector(".ch-band");
    const w = Math.max(c.bw + 6, 10);
    band.setAttribute("x", x - w / 2); band.setAttribute("width", w); band.setAttribute("visibility", "visible");
  } else {
    const xh = svg.querySelector(".ch-xh");
    xh.setAttribute("x1", x); xh.setAttribute("x2", x); xh.setAttribute("visibility", "visible");
  }
  const tip = chartTip();
  tip.replaceChildren();
  const head = document.createElement("div");
  head.className = "tip-head";
  const t = c.xs[i];
  head.textContent = c.step ? `${fmtFull(t - c.step / 2)} – ${new Date((t + c.step / 2) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : fmtFull(t);
  tip.appendChild(head);
  c.series.forEach((s) => {
    const row = document.createElement("div");
    row.className = "tip-row";
    const key = document.createElement("i");
    key.style.background = s.color;
    const val = document.createElement("b");
    val.textContent = s.values[i] == null ? "—" : c.fmt(s.values[i]);
    const name = document.createElement("span");
    name.textContent = s.name;
    row.append(key, val, name);
    tip.appendChild(row);
  });
  const r = svg.getBoundingClientRect();
  const px = clientX ?? (r.left + (x / c.W) * r.width);
  const py = clientY ?? (r.top + r.height / 3);
  tip.style.display = "block";
  const tw = tip.offsetWidth;
  tip.style.left = `${Math.min(window.innerWidth - tw - 8, px + 14)}px`;
  tip.style.top = `${Math.max(8, py - 10)}px`;
  hit.dataset.idx = i;
}

function hideChartPoint(hit) {
  const svg = hit.ownerSVGElement;
  svg.querySelector(".ch-xh").setAttribute("visibility", "hidden");
  svg.querySelector(".ch-band").setAttribute("visibility", "hidden");
  chartTip().style.display = "none";
  delete hit.dataset.idx;
}

function bindCharts(root) {
  root.querySelectorAll(".ch-hit").forEach((hit) => {
    const pick = (e) => {
      const c = charts.get(hit.dataset.chart);
      if (!c) return;
      const r = hit.ownerSVGElement.getBoundingClientRect();
      const sx = ((e.clientX - r.left) / r.width) * c.W;
      const t = c.domain[0] + ((sx - c.L) / c.pw) * (c.domain[1] - c.domain[0]);
      showChartPoint(hit, c, nearestIndex(c.xs, t), e.clientX, e.clientY);
    };
    hit.addEventListener("pointermove", pick);
    hit.addEventListener("pointerleave", () => hideChartPoint(hit));
    hit.addEventListener("blur", () => hideChartPoint(hit));
    hit.addEventListener("focus", () => { const c = charts.get(hit.dataset.chart); if (c && c.xs.length) showChartPoint(hit, c, c.xs.length - 1); });
    hit.addEventListener("keydown", (e) => {
      const c = charts.get(hit.dataset.chart);
      if (!c || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      const cur = hit.dataset.idx != null ? +hit.dataset.idx : c.xs.length - 1;
      showChartPoint(hit, c, Math.max(0, Math.min(c.xs.length - 1, cur + (e.key === "ArrowRight" ? 1 : -1))));
    });
  });
}

const fmtSec = (v) => v == null ? "—" : v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(v < 10 ? 2 : 1)} s`;
const fmtInt = (v) => v == null ? "—" : v >= 1000 ? fmtNum(Math.round(v)) : String(Math.round(v * 10) / 10);
const tile = (label, value, sub = "") => `<div class="card tile"><div class="tile-label">${esc(label)}</div>
  <div class="tile-value">${value}</div>${sub ? `<div class="small muted">${sub}</div>` : ""}</div>`;

function metricsBody(d) {
  charts.clear();
  const s = d.summary;
  const n = d.series.length;
  const domain = [d.start, d.start + n * d.step];
  const xs = d.series.map((b) => b.t + d.step / 2);
  const stepTxt = d.step >= 3600 ? `${d.step / 3600} h` : d.step >= 60 ? `${d.step / 60} min` : `${d.step} s`;
  const col = (k, f = (v) => v) => d.series.map((b) => (b[k] == null ? null : f(b[k])));
  const inflight = Object.values(d.inflight || {}).reduce((a, v) => a + v, 0);
  const tiles = `<div class="tiles">
    ${tile("Requests", fmtNum(s.requests), `in the last ${RANGE_LABELS[d.range]}`)}
    ${tile("Errors", s.error_rate == null ? "—" : `${(s.error_rate * 100).toFixed(s.error_rate < 0.1 ? 1 : 0)}%`, `${s.errors} failed`)}
    ${tile("Generation speed", s.tps_avg == null ? "—" : `${s.tps_avg} <small>tok/s</small>`, "average per request")}
    ${tile("First token", fmtSec(s.ttft_p50 == null ? null : s.ttft_p50 / 1000), s.ttft_p95 == null ? "median" : `median · p95 ${fmtSec(s.ttft_p95 / 1000)}`)}
    ${tile("Response time", fmtSec(s.lat_p50 == null ? null : s.lat_p50 / 1000), s.lat_p95 == null ? "median" : `median · p95 ${fmtSec(s.lat_p95 / 1000)}`)}
    ${tile("Tokens", fmtNum(s.tokens_out), `generated · ${fmtNum(s.tokens_in)} in prompts`)}
    ${tile("In progress", String(inflight), "requests right now")}
  </div>`;

  const reqChart = chartCard({ id: "requests", title: "Requests", sub: `per ${stepTxt}`, kind: "stack", xs, domain, step: d.step,
    fmt: (v) => fmtInt(v), empty: "No requests in this time range yet",
    series: [{ name: "Succeeded", color: CH.s[0], values: d.series.map((b) => b.requests - b.errors) },
             { name: "Errors", color: CH.bad, values: col("errors") }] });
  const tputChart = chartCard({ id: "throughput", title: "Throughput", sub: `generated tokens per second, all requests (averaged per ${stepTxt})`,
    kind: "line", xs, domain, fmt: (v) => fmtInt(v),
    series: [{ name: "tokens/s", color: CH.s[0], values: d.series.map((b) => (b.requests ? b.throughput : null)) }] });
  const ttftChart = chartCard({ id: "ttft", title: "Time to first token", sub: "how long until the answer starts", kind: "line", xs, domain,
    fmt: (v) => fmtSec(v),
    series: [{ name: "median", color: CH.s[0], values: col("ttft_p50", (v) => v / 1000) },
             { name: "p95", color: CH.s[1], values: col("ttft_p95", (v) => v / 1000) }] });
  const latChart = chartCard({ id: "latency", title: "Response time", sub: "full request, start to last token", kind: "line", xs, domain,
    fmt: (v) => fmtSec(v),
    series: [{ name: "median", color: CH.s[0], values: col("lat_p50", (v) => v / 1000) },
             { name: "p95", color: CH.s[1], values: col("lat_p95", (v) => v / 1000) }] });

  const sm = d.samples || [];
  const sx = sm.map((p) => p.t);
  const gap = (d.sample_every || 5) * 3;
  const nGpu = Math.min(3, Math.max(0, ...sm.map((p) => (p.gpus || []).length)));
  const gpuName = (k) => (nGpu > 1 ? `GPU ${k}` : "GPU");
  const memTotal = Math.max(0, ...sm.flatMap((p) => (p.gpus || []).map((g) => g.mem_total || 0)));
  const sampNote = "sampled every 5 s since the panel started";
  const gpuUtil = chartCard({ id: "gpu-util", title: "GPU utilization", sub: sampNote, kind: "line", xs: sx, domain, gap, yMax: 100,
    fmt: (v) => `${Math.round(v)}%`, empty: "No GPU samples yet",
    series: Array.from({ length: Math.max(1, nGpu) }, (_, k) => ({ name: gpuName(k), color: CH.s[k],
      values: sm.map((p) => (p.gpus[k] ? p.gpus[k].util : null)) })) });
  const gpuMem = chartCard({ id: "gpu-mem", title: "GPU memory used", sub: memTotal ? `of ${fmtBytes(memTotal)} per GPU` : sampNote,
    kind: "line", xs: sx, domain, gap, yMax: memTotal ? memTotal / GB : undefined, fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} GB`, empty: "No GPU samples yet",
    series: Array.from({ length: Math.max(1, nGpu) }, (_, k) => ({ name: gpuName(k), color: CH.s[k],
      values: sm.map((p) => (p.gpus[k] && p.gpus[k].mem_used != null ? p.gpus[k].mem_used / GB : null)) })) });

  const eng = (p, key, agg) => {
    const vals = Object.entries(p.engines || {}).filter(([m]) => !state.mx.model || m === state.mx.model).map(([, g]) => g[key]).filter((v) => v != null);
    return vals.length ? vals.reduce(agg) : null;
  };
  const hasEngine = sm.some((p) => Object.keys(p.engines || {}).length);
  const queue = chartCard({ id: "queue", title: "Engine queue", sub: "requests being generated vs waiting for a slot (vLLM, llama.cpp)", kind: "line",
    xs: sx, domain, gap, fmt: (v) => fmtInt(v), empty: hasEngine ? "Idle" : "No vLLM or llama.cpp model is serving",
    series: [{ name: "running", color: CH.s[0], values: sm.map((p) => eng(p, "running", (a, b) => a + b)) },
             { name: "waiting", color: CH.s[1], values: sm.map((p) => eng(p, "waiting", (a, b) => a + b)) }] });
  const kv = chartCard({ id: "kv", title: "KV cache used", sub: "context memory in use; near 100% means new requests must wait", kind: "line",
    xs: sx, domain, gap, yMax: 100, fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)}%`, empty: hasEngine ? "Idle" : "No vLLM or llama.cpp model is serving",
    series: [{ name: "KV cache", color: CH.s[0], values: sm.map((p) => { const v = eng(p, "kv_cache", Math.max); return v == null ? null : v * 100; }) }] });

  const models = d.models.length ? d.models.map((m) => `<tr><td class="mono">${esc(m.model)}</td><td class="num">${m.requests}</td>
      <td class="num">${m.errors}</td><td class="num">${fmtNum(m.tokens_in)}</td><td class="num">${fmtNum(m.tokens_out)}</td>
      <td class="num">${m.tps_avg ?? "—"}</td><td class="num">${fmtSec(m.ttft_p50 == null ? null : m.ttft_p50 / 1000)}</td></tr>`).join("")
    : `<tr><td colspan="7" class="muted small">No requests in this time range.</td></tr>`;
  return `${tiles}
    <div class="section-title">API traffic</div>
    <div class="grid two">${reqChart}${tputChart}${ttftChart}${latChart}</div>
    <div class="section-title">GPU and engines</div>
    <div class="grid two">${gpuUtil}${gpuMem}${queue}${kv}</div>
    <div class="section-title">By model</div>
    <div class="card"><div class="table-wrap"><table>
      <tr><th>Model</th><th class="num">Requests</th><th class="num">Errors</th><th class="num">Prompt tokens</th>
        <th class="num">Generated tokens</th><th class="num">Avg tok/s</th><th class="num">Median first token</th></tr>${models}</table></div></div>
    <p class="small muted">Request numbers come from the <code>/v1</code> gateway log (kept 30 days). GPU and engine charts are kept in memory for 24 hours and restart empty when the panel restarts.</p>`;
}

async function renderMetrics() {
  const m = state.mx;
  const d = await api(`/api/metrics?range=${m.range}&model=${encodeURIComponent(m.model)}`);
  m.data = d;
  const models = Array.from(new Set([...(d.all_models || []), ...(m.model ? [m.model] : [])]));
  return `<div class="row gap wrap filters">
      <div class="segmented" style="margin:0">${Object.entries(RANGE_LABELS).map(([k, l]) =>
        `<button class="${k === m.range ? "active" : ""}" data-action="mx-range" data-range="${k}">${l}</button>`).join("")}</div>
      <select id="mx-model" style="width:auto"><option value="">All models</option>${models.map((x) =>
        `<option value="${esc(x)}" ${x === m.model ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
      <span class="small muted">Updates every 5 s</span>
    </div>
    <div id="mx-body">${metricsBody(d)}</div>`;
}
function afterMetrics() { bindCharts($("#view")); }

async function updateMetrics() {
  const m = state.mx;
  if ($("#chart-tip")?.style.display === "block") return;  // don't redraw under the reader's pointer
  const d = await api(`/api/metrics?range=${m.range}&model=${encodeURIComponent(m.model)}`);
  const el = $("#mx-body");
  if (!el) return;
  el.innerHTML = metricsBody(d);
  bindCharts(el);
}

/* ================================================================ Playground images (vision) */
function loadImageFile(file, max = 1568) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * k));
      c.height = Math.max(1, Math.round(img.height * k));
      const g = c.getContext("2d");
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.88));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name || "Pasted file"} is not an image the browser can read`)); };
    img.src = url;
  });
}

async function addImages(files) {
  const list = Array.from(files || []).filter((f) => f.type.startsWith("image/"));
  if (!list.length) return;
  if (!state.pgVision[state.pgModel]) toast(`${state.pgModel} may not accept images. Pick a model with the Vision badge if the answer ignores the image.`, "info", 7000);
  for (const f of list.slice(0, 8)) {
    try { state.pgImages.push(await loadImageFile(f)); } catch (e) { toast(e.message, "bad"); }
  }
  renderAttach();
}

function renderAttach() {
  const el = $("#pg-attach");
  if (!el) return;
  el.innerHTML = state.pgImages.map((u, i) => `<div class="thumb"><img src="${esc(u)}" alt="attached image ${i + 1}">
    <button class="thumb-x" data-action="pg-unattach" data-i="${i}" title="Remove">×</button></div>`).join("");
  el.style.display = state.pgImages.length ? "flex" : "none";
}

function visionNote(model) {
  return state.pgVision[model]
    ? `<span class="badge ok">Vision</span> <span class="small muted">This model reads images: attach, paste or drop them into the chat.</span>`
    : `<span class="small muted">Text-only model. To ask about images, serve a model with the <b>Vision</b> badge (see the Model Library's vision group).</span>`;
}

function bindPlaygroundDrops() {
  const main = $(".pg-main");
  if (!main || main.dataset.bound) return;
  main.dataset.bound = "1";
  main.addEventListener("dragover", (e) => { e.preventDefault(); main.classList.add("drop"); });
  main.addEventListener("dragleave", () => main.classList.remove("drop"));
  main.addEventListener("drop", (e) => { e.preventDefault(); main.classList.remove("drop"); addImages(e.dataTransfer.files); });
  $("#pg-text").addEventListener("paste", (e) => {
    const files = Array.from(e.clipboardData?.items || []).filter((it) => it.kind === "file").map((it) => it.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addImages(files); }
  });
  $("#pg-file").addEventListener("change", (e) => { addImages(e.target.files); e.target.value = ""; });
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
      case "pg-attach": $("#pg-file")?.click(); break;
      case "pg-unattach": state.pgImages.splice(+d.i, 1); renderAttach(); break;
      case "lg-open": await openRequest(d.id); break;
      case "lg-refresh": state.lg.paged = false; await refresh(true); break;
      case "lg-older": await logsOlder(); break;
      case "lg-clear":
        if (!confirm("Delete every logged request? Metrics charts for past requests will be empty too.")) break;
        await api("/api/requests", { method: "DELETE" });
        toast("Request log cleared", "ok");
        await refresh(true);
        break;
      case "lg-content":
        await api("/api/settings", { method: "PUT", body: { log_content: d.on } });
        toast(d.on === "1" ? "Prompt and answer text will be saved for new requests" : "Text logging turned off", "ok");
        await refresh(true);
        break;
      case "mx-range": state.mx.range = d.range; await refresh(true); break;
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
  if (e.key === "Enter" && e.target.id === "lg-q") { state.lg.q = e.target.value.trim(); state.lg.paged = false; refresh(true); }
  if (e.key === "Enter" && e.target.id === "ollama-name") doOllamaPull().catch((err) => toast(err.message, "bad", 8000));
  if (e.key === "Enter" && !e.shiftKey && e.target.id === "pg-text") { e.preventDefault(); pgSend(); }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "sv-source" && state.serve) {
    state.serve.sel = selFor(state.serve.data, e.target.value, state.serve.sel && state.serve.sel.engine);
    rerenderServeForm();
  }
  if (e.target.id === "pg-model") {
    state.pgModel = e.target.value;
    const v = $("#pg-vision");
    if (v) v.innerHTML = visionNote(state.pgModel);
  }
  if (e.target.id === "lg-model" || e.target.id === "lg-status") {
    state.lg[e.target.id === "lg-model" ? "model" : "status"] = e.target.value;
    state.lg.q = ($("#lg-q")?.value || "").trim();
    state.lg.paged = false;
    refresh(true);
  }
  if (e.target.id === "mx-model") { state.mx.model = e.target.value; refresh(true); }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "hf-q") state.searchQuery = e.target.value;
});

window.addEventListener("hashchange", () => { closeModal(); go(); });

(async function boot() {
  try { renderChrome(await api("/api/system")); } catch { /* shown by the tab */ }
  go();
})();
