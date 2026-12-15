"use strict";
/* Settings tab. */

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
