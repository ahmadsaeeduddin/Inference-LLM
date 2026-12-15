# Security

## Current state: no authentication

Inference-LLM does **not** have authentication yet.

- Anyone who can reach the panel's URL can use the panel (install engines, download and delete models, start and stop deployments, read request logs).
- They can also use the OpenAI-compatible API at `/v1`.
- On RunPod, that is anyone who knows your pod's proxy URL.

Until API keys and a panel password land (see the [development phase](README.md#development-phase)):

- Do not post your pod URL publicly or put it in client-side code you share.
- Stop the pod when you are not using it.
- Keep **Logs → Save prompt & answer text** off if others may send requests.
- Use a Hugging Face token with **read** access only.

The panel never sends your HF token back to the browser. It is stored in `<ILLM_ROOT>/illm/settings.json` with file mode 600.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report it privately through GitHub: **Security → Report a vulnerability** on the repository page, or go to <https://github.com/ahmadsaeeduddin/Inference-LLM/security/advisories/new>. Include steps to reproduce and the affected version or commit.

You should get a reply within a few days. Fixes are released as soon as practical and credited in the [changelog](CHANGELOG.md) unless you prefer otherwise.
