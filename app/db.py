"""SQLite persistence layer for eBay listing watches and seen items."""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

DEFAULT_DB_PATH = os.getenv("DB_PATH", "/data/ebay_monitor.db")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Database:
    """Thread-safe SQLite repository with WAL mode and parameterized queries."""

    def __init__(self, db_path: str = DEFAULT_DB_PATH) -> None:
        self.db_path = db_path
        parent = Path(db_path).parent
        if str(parent) and str(parent) != ".":
            parent.mkdir(parents=True, exist_ok=True)
        self.init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA foreign_keys = ON;")
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = NORMAL;")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS watches (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    query TEXT NOT NULL DEFAULT '',
                    marketplace_id TEXT NOT NULL DEFAULT 'EBAY_GB',
                    category_ids TEXT DEFAULT '',
                    min_price REAL,
                    max_price REAL,
                    buying_options TEXT DEFAULT 'FIXED_PRICE',
                    condition_ids TEXT DEFAULT '',
                    enable_typo_search INTEGER NOT NULL DEFAULT 0,
                    aliases TEXT DEFAULT '',
                    aspect_filter TEXT DEFAULT '',
                    exclude_keywords TEXT DEFAULT '',
                    ntfy_topic TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    seeded INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS seen_items (
                    watch_id INTEGER NOT NULL,
                    item_id TEXT NOT NULL,
                    seen_at TEXT NOT NULL,
                    PRIMARY KEY (watch_id, item_id),
                    FOREIGN KEY (watch_id) REFERENCES watches(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_seen_items_seen_at
                    ON seen_items (seen_at);
                """
            )

    @staticmethod
    def _row_to_watch(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "query": row["query"] or "",
            "marketplace_id": row["marketplace_id"] or "EBAY_GB",
            "category_ids": row["category_ids"] or "",
            "min_price": row["min_price"],
            "max_price": row["max_price"],
            "buying_options": row["buying_options"] or "",
            "condition_ids": row["condition_ids"] or "",
            "enable_typo_search": bool(row["enable_typo_search"]),
            "aliases": row["aliases"] or "",
            "aspect_filter": row["aspect_filter"] or "",
            "exclude_keywords": row["exclude_keywords"] or "",
            "ntfy_topic": row["ntfy_topic"],
            "enabled": bool(row["enabled"]),
            "seeded": bool(row["seeded"]),
            "created_at": row["created_at"],
        }

    def list_watches(self, enabled_only: bool = False) -> list[dict[str, Any]]:
        sql = "SELECT * FROM watches"
        if enabled_only:
            sql += " WHERE enabled = 1"
        sql += " ORDER BY id DESC"
        with self._connect() as conn:
            rows = conn.execute(sql).fetchall()
            return [self._row_to_watch(r) for r in rows]

    def get_watch(self, watch_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM watches WHERE id = ?",
                (watch_id,),
            ).fetchone()
            return self._row_to_watch(row) if row else None

    def create_watch(self, data: dict[str, Any]) -> dict[str, Any]:
        created_at = _utc_now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO watches (
                    name, query, marketplace_id, category_ids,
                    min_price, max_price, buying_options, condition_ids,
                    enable_typo_search, aliases, aspect_filter, exclude_keywords,
                    ntfy_topic, enabled, seeded, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                """,
                (
                    data["name"],
                    data.get("query", ""),
                    data.get("marketplace_id", "EBAY_GB"),
                    data.get("category_ids", ""),
                    data.get("min_price"),
                    data.get("max_price"),
                    data.get("buying_options", "FIXED_PRICE"),
                    data.get("condition_ids", ""),
                    1 if data.get("enable_typo_search") else 0,
                    data.get("aliases", ""),
                    data.get("aspect_filter", ""),
                    data.get("exclude_keywords", ""),
                    data["ntfy_topic"],
                    1 if data.get("enabled", True) else 0,
                    created_at,
                ),
            )
            watch_id = int(cur.lastrowid)
            row = conn.execute(
                "SELECT * FROM watches WHERE id = ?",
                (watch_id,),
            ).fetchone()
            assert row is not None
            return self._row_to_watch(row)

    def update_watch(self, watch_id: int, data: dict[str, Any]) -> dict[str, Any] | None:
        existing = self.get_watch(watch_id)
        if not existing:
            return None

        # Reset seeded flag if core search criteria changed so we don't flood
        # notifications with historical listings matching the edited query.
        criteria_keys = (
            "query",
            "marketplace_id",
            "category_ids",
            "enable_typo_search",
            "aliases",
            "aspect_filter",
        )
        criteria_changed = any(
            key in data and data[key] != existing[key] for key in criteria_keys
        )
        seeded = False if criteria_changed else existing["seeded"]

        merged = {**existing, **data, "seeded": seeded}
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE watches
                SET name = ?,
                    query = ?,
                    marketplace_id = ?,
                    category_ids = ?,
                    min_price = ?,
                    max_price = ?,
                    buying_options = ?,
                    condition_ids = ?,
                    enable_typo_search = ?,
                    aliases = ?,
                    aspect_filter = ?,
                    exclude_keywords = ?,
                    ntfy_topic = ?,
                    enabled = ?,
                    seeded = ?
                WHERE id = ?
                """,
                (
                    merged["name"],
                    merged["query"],
                    merged["marketplace_id"],
                    merged["category_ids"],
                    merged["min_price"],
                    merged["max_price"],
                    merged["buying_options"],
                    merged["condition_ids"],
                    1 if merged["enable_typo_search"] else 0,
                    merged["aliases"],
                    merged["aspect_filter"],
                    merged["exclude_keywords"],
                    merged["ntfy_topic"],
                    1 if merged["enabled"] else 0,
                    1 if merged["seeded"] else 0,
                    watch_id,
                ),
            )
            row = conn.execute(
                "SELECT * FROM watches WHERE id = ?",
                (watch_id,),
            ).fetchone()
            return self._row_to_watch(row) if row else None

    def delete_watch(self, watch_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM watches WHERE id = ?", (watch_id,))
            return cur.rowcount > 0

    def mark_watch_seeded(self, watch_id: int) -> None:
        with self._connect() as conn:
            conn.execute("UPDATE watches SET seeded = 1 WHERE id = ?", (watch_id,))

    def get_seen_item_ids(self, watch_id: int) -> set[str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT item_id FROM seen_items WHERE watch_id = ?",
                (watch_id,),
            ).fetchall()
            return {row["item_id"] for row in rows}

    def record_seen_items(self, watch_id: int, item_ids: list[str]) -> None:
        if not item_ids:
            return
        now = _utc_now_iso()
        with self._connect() as conn:
            conn.executemany(
                """
                INSERT OR IGNORE INTO seen_items (watch_id, item_id, seen_at)
                VALUES (?, ?, ?)
                """,
                [(watch_id, item_id, now) for item_id in item_ids],
            )

    def prune_old_seen_items(self, days: int = 30) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        with self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM seen_items WHERE seen_at < ?",
                (cutoff,),
            )
            return cur.rowcount
