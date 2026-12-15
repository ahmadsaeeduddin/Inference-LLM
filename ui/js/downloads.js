"use strict";
/* Downloads tab. */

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
