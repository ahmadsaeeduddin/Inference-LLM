"use strict";
/* Overview tab. */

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
