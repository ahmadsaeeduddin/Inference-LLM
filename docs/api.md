# Using the API

Every served model sits behind one **OpenAI-compatible** endpoint:

```
https://<POD_ID>-7860.proxy.runpod.net/v1        (RunPod)
http://<host>:7860/v1                            (anywhere else)
```

The gateway reads the `model` field and forwards the request to the engine serving that name.
Your code never needs to know whether vLLM, llama.cpp, Ollama or TabbyAPI is behind it.

> **No API key is checked yet** (see [SECURITY.md](../SECURITY.md)). OpenAI SDKs still require *some* key, so pass any string.

## Endpoints

| Method | Path | Notes |
|---|---|---|
| `GET` | `/v1/models` | Served models that are `ready`. Each has `engine`, `source` and `vision` fields. |
| `POST` | `/v1/chat/completions` | Chat, streaming, images, tools (if the model and engine support them) |
| `POST` | `/v1/completions` | Plain text completion |
| `POST` | `/v1/embeddings` | For embedding models |

Errors use the OpenAI shape, `{"error": {"message", "type", "code"}}`:
- `503 no_model_ready`: nothing is served;
- `404 model_not_found`: the name is not served, and the message lists the names that are.

## curl

```bash
BASE=https://<POD_ID>-7860.proxy.runpod.net/v1

curl $BASE/models

curl $BASE/chat/completions -H "Content-Type: application/json" -d '{
  "model": "Qwen3-VL-8B-Instruct-FP8",
  "messages": [{"role": "user", "content": "Write a haiku about GPUs"}]
}'
```

## Python

```python
from openai import OpenAI

client = OpenAI(base_url="https://<POD_ID>-7860.proxy.runpod.net/v1", api_key="unused")

stream = client.chat.completions.create(
    model="Qwen3-VL-8B-Instruct-FP8",
    messages=[{"role": "user", "content": "Explain KV cache in two sentences."}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)
```

## JavaScript (Node or browser)

```js
const r = await fetch("https://<POD_ID>-7860.proxy.runpod.net/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "Qwen3-VL-8B-Instruct-FP8",
    messages: [{ role: "user", content: "Hello!" }],
  }),
});
console.log((await r.json()).choices[0].message.content);
```

**Browser apps on other origins work.** CORS is enabled for `/v1/*`. The control API `/api/*` stays same-origin, so other websites can't drive the panel.

## Thinking models

With a reasoning parser on (Qwen3 hybrid, `-Thinking` models), the thinking arrives separately from the answer:
- in `reasoning_content` (some engines use `reasoning`);
- in `message` for normal responses, or in `delta` when streaming.

The answer itself is in `content`.

## Token usage and timing

- **Streamed requests:** the gateway adds `stream_options.include_usage`, so the last chunk carries token counts.
- **Every request** is logged with its time to first token, total time and tokens/s. See it in **Logs** and **Metrics**.
