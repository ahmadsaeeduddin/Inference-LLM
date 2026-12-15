"use strict";
/* Playground tab: chat, streaming, reasoning split, image attachments. */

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
