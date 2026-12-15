"use strict";
/* Model Library tab: catalog, Hugging Face search, repo detail, versions, Ollama pulls. */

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

async function doOllamaPull() {
  const name = ($("#ollama-name")?.value || "").trim();
  if (!name) return toast("Enter a model name", "bad");
  const r = await api("/api/downloads/ollama", { method: "POST", body: { name } });
  toast(`Pull started: ${r.target}. Follow it on the Downloads tab.`, "ok");
}
