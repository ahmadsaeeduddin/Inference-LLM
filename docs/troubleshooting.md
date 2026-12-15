# Troubleshooting

When a model fails to start, its card on **Serve** shows a plain-English reason, followed by the
last error line from the engine. Press **Log** on the card for the full engine output.

## The model fails to start

| The card says | What to do |
|---|---|
| **Out of GPU memory** | Pick a smaller variant (FP8, AWQ, Q4). For BF16 models, set **Quantize on load: FP8**. Lower **Max context length**. Stop other models on the same GPU. |
| **Not enough GPU memory left for the KV cache** | Lower **Max context length**, raise **GPU memory to use** (vLLM, up to 0.95), or set **KV cache precision: FP8**. |
| **The context length is too large** | Lower **Max context length** to what the model supports (see its model card). |
| **The port is already in use** | An old engine process is still alive. Remove the old deployment, or restart the pod. |
| **Needs custom code… Trust remote code** | Turn on **Trust remote code**, but only for repos you trust. |
| **Does not know this model's architecture** | The model is newer than your engine. Use **Reinstall** on the Installation tab to get the latest version, or try another engine. |
| **Hugging Face refused access** | Accept the model's license on huggingface.co and add a token in **Settings**. Then download again. |
| **Could not load the model files** | The download is incomplete. Press **Resume** on the Downloads tab, or delete and download again. |
| **Engine build does not match the GPU or driver** | Reinstall the engine. If it persists, pin an older version in **Settings**. |

## The panel URL does not open

- Check that **HTTP port 7860** is exposed in the pod's settings.
- Run `bash /workspace/Inference-LLM/start.sh status`. If it's not running, run `bash start.sh restart`, then `bash start.sh logs` to see why.
- After a pod restart, run `bash /workspace/Inference-LLM/setup.sh` again.

## The whole answer is inside the "Thinking" dropdown

A **reasoning parser** is on for an `-Instruct` model, which never thinks. Stop and remove the deployment, then serve it again with **Reasoning parser: None**.

## "image input is not supported … mmproj"

The GGUF model was started without its vision add-on. Download the repo's `mmproj` file and select it on the Serve form, or use a model without images. See [Vision models](vision.md).

## Ollama: "invalid model name" or the model is text-only

- GGUFs downloaded from Hugging Face are **imported** into Ollama as `illm-<name>` when you serve them. Update to the latest version of this repo if you see "invalid model name".
- Imported GGUFs are text-only in Ollama. Use llama.cpp with an mmproj for images.

## My browser app says it cannot connect to the API

- First, from your own computer: `curl https://<POD_ID>-7860.proxy.runpod.net/v1/models`. If that fails, the pod or port isn't reachable.
- If curl works but the browser fails, update this repo. CORS for `/v1` was added after the first version.
- Use the exact model name from `/v1/models`.

## RAM shows hundreds of GB

Older versions showed the RAM of the whole host machine (RunPod servers are shared). Current versions read the pod's own limit. Update and run `bash start.sh restart`.

## Scripts fail with `$'\r': command not found`

The scripts were saved with Windows line endings. On the pod, run:

```bash
cd /workspace/Inference-LLM && sed -i 's/\r$//' setup.sh start.sh scripts/*.sh scripts/install/*.sh
```

The repo's `.gitattributes` prevents this for fresh clones.

## A download is stuck or interrupted

Press **Resume** on the Downloads tab. Files that finished are kept. If a repo needs a token, add it in **Settings** first.

## Still stuck?

Open a [bug report](https://github.com/ahmadsaeeduddin/Inference-LLM/issues/new?template=bug_report.yml) with your GPU, engine, model and the last 50 lines of the engine log.
