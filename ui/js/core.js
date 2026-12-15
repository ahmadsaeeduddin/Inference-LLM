"use strict";
/* Shared helpers, API client, toasts, app state, page chrome, modals and job logs. */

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
