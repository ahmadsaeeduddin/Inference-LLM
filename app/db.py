"""Tiny SQLite layer (single process, so one shared connection behind a lock)."""
from __future__ import annotations

import sqlite3
import threading

from .settings import DB_PATH

SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    target TEXT,
    title TEXT,
    status TEXT NOT NULL,
    created REAL,
    started REAL,
    ended REAL,
    exit_code INTEGER,
    error TEXT,
    log_path TEXT,
    meta TEXT
);
CREATE INDEX IF NOT EXISTS jobs_kind_target ON jobs (kind, target, created);
CREATE TABLE IF NOT EXISTS deployments (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created REAL
);
"""

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None


def _get() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30)
        _conn.row_factory = sqlite3.Row
        _conn.executescript(SCHEMA)
    return _conn


def execute(sql: str, params: tuple = ()) -> None:
    with _lock:
        c = _get()
        c.execute(sql, params)
        c.commit()


def query(sql: str, params: tuple = ()) -> list[dict]:
    with _lock:
        return [dict(r) for r in _get().execute(sql, params).fetchall()]
