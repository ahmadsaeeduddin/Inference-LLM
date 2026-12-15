# Getting started: your first model in about 15 minutes

This walks through serving **Qwen3-VL-8B-Instruct-FP8** with vLLM on a RunPod GPU and calling it from
your own code. Any other model works the same way.

## 1. Create the pod

1. On RunPod, pick an NVIDIA GPU with 24 GB or more (A40, L40S, RTX 6000 Ada, 4090…) and a PyTorch/CUDA template.
2. Attach a **network volume mounted at `/workspace`** (50 GB or more). Models and engines live there, so they survive restarts.
3. Under **Expose HTTP ports**, add **7860**.

## 2. Install the panel

In the pod's terminal (Connect → Web Terminal or SSH):

```bash
cd /workspace
git clone https://github.com/ahmadsaeeduddin/Inference-LLM.git
bash Inference-LLM/setup.sh
```

It ends with:

```
  Control panel is up
    Local : http://127.0.0.1:7860
    Public: https://<POD_ID>-7860.proxy.runpod.net
```

Open the **Public** URL in your browser.

## 3. Install an engine

Go to **Workspace → Installation** and press **Install** on **vLLM**. It takes about 3–8 minutes; the log shows progress live.

> Install **llama.cpp** too if you want to run GGUF files. It is compiled with CUDA for your GPU, which takes 5–15 minutes.

## 4. Download a model

1. Open **Model Library**.
2. Find **Qwen3-VL-8B-Instruct-FP8** in the catalog, or paste any Hugging Face repo id or URL into the box.
3. The detail window lists every variant with its format, size and a **fit** label for your GPU:
   - **Fits**: loads with room for a long context.
   - **Tight**: loads, but use a shorter context.
   - **Multi-GPU**: only fits split across every GPU in the pod.
   - **Too big**: won't fit on this GPU.
4. Press **Download**. Progress, speed and ETA show on the **Downloads** tab. If a download stops, press **Resume**; finished files are kept.

## 5. Serve it

1. Open **Serve**, pick the model, and pick an engine. Only engines that can run this format are offered.
2. The options are pre-filled for your GPU and model. The ones you might change:
   - **Max context length**: lower it if the start fails with an out-of-memory or context error.
   - **Reasoning parser**: only for models that *think* (Qwen3 hybrid, `-Thinking` models). Leave it **None** for `-Instruct` models.
3. Press **Start serving**. The status goes from `starting` to `ready`. The first start of a model on vLLM takes 2–10 minutes; later starts are faster.

If it fails, the card says why in plain English. See [Troubleshooting](troubleshooting.md).

## 6. Try it

Open **Playground**, pick the model and chat. For vision models you can paste, drop or attach images (see [Vision models](vision.md)).
Each answer shows its time to first token and tokens per second.

## 7. Use it from your code

**Endpoints** shows your base URL, `https://<POD_ID>-7860.proxy.runpod.net/v1`, with ready-to-copy snippets. See [Using the API](api.md).

## After a pod restart

Run `bash /workspace/Inference-LLM/setup.sh` again. It only reinstalls the system packages the container lost; engines and
models on the volume are reused. Then press **Restart** on your deployments in **Serve**.
