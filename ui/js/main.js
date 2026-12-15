"use strict";
/* Tabs, navigation, routing, global event handlers and boot. Loaded last. */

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
