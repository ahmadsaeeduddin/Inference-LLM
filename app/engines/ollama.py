from __future__ import annotations

from .. import ollama_daemon
from ..settings import OLLAMA_PORT
from .base import Engine


class Ollama(Engine):
    name = "ollama"
    title = "Ollama"
    process = False  # one shared daemon serves every Ollama model
    start_timeout = 900
    note = "Context length for all Ollama models is set in Settings (restarts the Ollama daemon)."
    options = []

    def installed(self) -> bool:
        return ollama_daemon.installed()

    def upstream(self, dep):
        return f"http://127.0.0.1:{OLLAMA_PORT}", dep.source_id
