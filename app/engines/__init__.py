from .base import Engine
from .llamacpp import LlamaCpp
from .ollama import Ollama
from .tabbyapi import TabbyAPI
from .vllm import VLLM

ENGINES: dict[str, Engine] = {e.name: e for e in (VLLM(), LlamaCpp(), Ollama(), TabbyAPI())}

__all__ = ["ENGINES", "Engine"]
