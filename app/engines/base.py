"""Engine adapter interface: option schema, defaults, and how to launch/reach a model server."""
from __future__ import annotations

import shlex
from pathlib import Path
from typing import TYPE_CHECKING

from ..errors import UserError

if TYPE_CHECKING:
    from ..serving import Deployment

FORBIDDEN_EXTRA = {"--host", "--port"}


class Engine:
    name = ""
    title = ""
    process = True            # False = served by a shared daemon (Ollama)
    start_timeout = 900       # seconds to wait for the server to become healthy
    health_paths = ["/health"]
    note = ""
    # Option schema rendered by the UI. type: int | float | bool | select | text
    options: list[dict] = []

    def installed(self) -> bool:
        raise NotImplementedError

    def suggest(self, source: dict, gpu: dict) -> dict:
        """Default option values for this source on this GPU."""
        return {o["key"]: o.get("default") for o in self.options}

    def command(self, dep: Deployment, port: int) -> tuple[list[str], dict, str | None]:
        """(argv, extra env, cwd) to start the server."""
        raise NotImplementedError

    def upstream(self, dep: Deployment) -> tuple[str, str]:
        """(base URL, model name to send upstream)."""
        return f"http://127.0.0.1:{dep.port}", dep.served_name

    # ------------------------------------------------------------------ helpers
    def validate(self, opts: dict, source: dict) -> dict:
        out = {}
        for spec in self.options:
            key, typ = spec["key"], spec["type"]
            raw = opts.get(key, spec.get("default"))
            try:
                if typ == "int":
                    val = int(raw) if raw not in (None, "") else spec.get("default")
                elif typ == "float":
                    val = float(raw) if raw not in (None, "") else spec.get("default")
                elif typ == "bool":
                    val = raw if isinstance(raw, bool) else str(raw).lower() in ("1", "true", "on", "yes")
                else:
                    val = "" if raw is None else str(raw).strip()
            except (TypeError, ValueError):
                raise UserError(f"{spec['label']}: invalid value") from None
            if typ in ("int", "float") and val is not None:
                if "min" in spec and val < spec["min"]:
                    raise UserError(f"{spec['label']} must be at least {spec['min']}")
                if "max" in spec and val > spec["max"]:
                    raise UserError(f"{spec['label']} must be at most {spec['max']}")
            if typ == "select" and "choices" in spec and val not in [c[0] for c in spec["choices"]]:
                raise UserError(f"{spec['label']}: '{val}' is not an allowed choice")
            out[key] = val
        return out

    @staticmethod
    def extra_args(text: str) -> list[str]:
        if not text:
            return []
        try:
            args = shlex.split(text)
        except ValueError as e:
            raise UserError(f"Extra arguments: {e}") from e
        for a in args:
            if a.split("=", 1)[0] in FORBIDDEN_EXTRA:
                raise UserError("Extra arguments must not set --host or --port (the panel manages those)")
        return args

    @staticmethod
    def best_fit(source: dict) -> str | None:
        statuses = [o.get("fit", {}).get("status") for o in source.get("serve_options") or []]
        for s in ("fits", "tight", "multi", "no"):
            if s in statuses:
                return s
        return None

    @staticmethod
    def exists(path: str | Path) -> bool:
        return Path(path).exists()
