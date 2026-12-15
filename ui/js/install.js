"use strict";
/* Installation tab: engine cards. */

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
