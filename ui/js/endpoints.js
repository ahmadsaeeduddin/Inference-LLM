"use strict";
/* Endpoints tab: public URL and client snippets. */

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
