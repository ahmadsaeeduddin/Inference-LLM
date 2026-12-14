"""Download worker run as a subprocess (so a download can be cancelled by killing it).

python -m app.hf_worker --repo owner/name --local-dir DIR [--revision REV] [--include PAT]... [--exclude PAT]...
"""
from __future__ import annotations

import argparse
import os
import sys
import time


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--repo", required=True)
    p.add_argument("--local-dir", required=True)
    p.add_argument("--revision")
    p.add_argument("--include", action="append", default=[])
    p.add_argument("--exclude", action="append", default=[])
    a = p.parse_args()

    from huggingface_hub import snapshot_download

    print(f"Repo:     {a.repo}", flush=True)
    print(f"Revision: {a.revision or 'main'}", flush=True)
    print(f"Into:     {a.local_dir}", flush=True)
    if a.include:
        print("Files:    " + ", ".join(a.include), flush=True)
    t0 = time.time()
    try:
        path = snapshot_download(
            repo_id=a.repo,
            revision=a.revision or None,
            local_dir=a.local_dir,
            allow_patterns=a.include or None,
            ignore_patterns=a.exclude or None,
            max_workers=8,
            token=os.environ.get("HF_TOKEN") or None,
        )
    except Exception as e:  # noqa: BLE001
        print(f"Download failed: {type(e).__name__}: {e}", flush=True)
        return 1
    print(f"Finished in {time.time() - t0:.0f}s -> {path}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
