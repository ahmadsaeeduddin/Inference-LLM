# Vision models (image input)

Vision models **read** images and answer in text. They do not generate images.

Models that accept images have a **Vision** badge everywhere in the panel.
`GET /v1/models` also reports `"vision": true` for them.

## Which models

The catalog has a group for each family:

| Family | Good first pick | Engine |
|---|---|---|
| Qwen-VL | `Qwen/Qwen3-VL-8B-Instruct-FP8` | vLLM |
| Gemma 3 | `ggml-org/gemma-3-12b-it-GGUF` | llama.cpp |
| Mistral Small 3.1 / 3.2 | `RedHatAI/Mistral-Small-3.1-24B-Instruct-2503-FP8-dynamic` | vLLM |
| GLM-V | `zai-org/GLM-4.6V-Flash` | vLLM |

You can paste any other Hugging Face repo too. The panel detects image support from the model's config.

## By engine

### vLLM (safetensors, FP8, AWQ)
- Works as-is: if the model has a vision tower, images just work.
- **Images per request** sets how many images one request may carry.
- **0 = text only** skips the vision encoder, which leaves more memory for context.

### llama.cpp (GGUF)
GGUF vision needs a second file, the **mmproj** (vision projector):

1. In the model's detail window, download a quant (e.g. `Q4_K_M`) **and** the `mmproj … (vision add-on)` variant.
2. On **Serve**, pick llama.cpp. **Vision add-on (mmproj)** is filled in automatically (it prefers F16/BF16).

Without an mmproj the model is text-only. Sending an image then fails with *"image input is not supported … mmproj"*.

### Ollama
- Models pulled from the Ollama library (e.g. `qwen2.5vl:7b`, `gemma3:4b`) report image support themselves.
- GGUFs downloaded from Hugging Face and **imported** into Ollama are text-only. Serve those with llama.cpp to use images.

## Sending images

**Playground:** paste (Ctrl+V), drag and drop, or use the attach button. Large images are scaled down to 1568 px before sending.

**API:** use the standard OpenAI format, with an image URL or a base64 data URI:

```python
import base64
from openai import OpenAI

client = OpenAI(base_url="https://<POD_ID>-7860.proxy.runpod.net/v1", api_key="unused")
b64 = base64.b64encode(open("photo.jpg", "rb").read()).decode()

r = client.chat.completions.create(
    model="Qwen3-VL-8B-Instruct-FP8",
    messages=[{"role": "user", "content": [
        {"type": "text", "text": "What is in this photo?"},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
    ]}],
)
print(r.choices[0].message.content)
```

The request log never stores the images themselves. Logged requests show `[image]` in their place.

## Common problem: the whole answer appears under "Thinking"

This happens when a **reasoning parser** is on for an `-Instruct` model, which never thinks.

**Fix:** on **Serve**, press **Stop**, then **Remove**. Start the model again with **Reasoning parser: None**.
