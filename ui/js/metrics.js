"use strict";
/* Metrics tab: tiles and SVG charts. */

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
