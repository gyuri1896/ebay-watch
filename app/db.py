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

                CREATE TABLE IF NOT EXISTS api_quota_snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    api_name TEXT NOT NULL,
                    used_count INTEGER NOT NULL,
                    daily_limit INTEGER NOT NULL,
                    remaining INTEGER NOT NULL,
                    reset_at TEXT NOT NULL DEFAULT '',
                    time_window_seconds INTEGER NOT NULL DEFAULT 86400,
                    fetched_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_api_quota_snapshots_fetched_at
                    ON api_quota_snapshots (fetched_at);

                CREATE TABLE IF NOT EXISTS app_settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    merge_normal_and_typo INTEGER NOT NULL DEFAULT 1,
                    auto_predict_category INTEGER NOT NULL DEFAULT 1,
                    batch_same_marketplace INTEGER NOT NULL DEFAULT 0,
                    aspect_poll_every_n_cycles INTEGER NOT NULL DEFAULT 3,
                    schedule_timezone TEXT NOT NULL DEFAULT 'UTC',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS poll_schedule_profiles (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    start_time TEXT NOT NULL,
                    end_time TEXT NOT NULL,
                    poll_interval_seconds INTEGER NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    sort_order INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            col_names = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(app_settings)").fetchall()
            }
            if "merge_normal_and_typo" not in col_names:
                conn.execute(
                    "ALTER TABLE app_settings ADD COLUMN merge_normal_and_typo INTEGER NOT NULL DEFAULT 1"
                )
            if "auto_predict_category" not in col_names:
                conn.execute(
                    "ALTER TABLE app_settings ADD COLUMN auto_predict_category INTEGER NOT NULL DEFAULT 1"
                )
            now = _utc_now_iso()
            conn.execute(
                """
                INSERT OR IGNORE INTO app_settings (
                    id, merge_normal_and_typo, auto_predict_category, batch_same_marketplace,
                    aspect_poll_every_n_cycles, schedule_timezone, updated_at
                ) VALUES (1, 1, 1, 0, 3, 'UTC', ?)
                """,
                (now,),
            )
            cnt_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM poll_schedule_profiles"
            ).fetchone()
            if not cnt_row or int(cnt_row["cnt"]) == 0:
                conn.execute(
                    """
                    INSERT INTO poll_schedule_profiles (
                        name, start_time, end_time, poll_interval_seconds, enabled, sort_order
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    ("All Day (Default)", "00:00", "24:00", 60, 1, 0),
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

    def get_seen_item_map(self, watch_id: int) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT item_id, seen_at FROM seen_items WHERE watch_id = ?",
                (watch_id,),
            ).fetchall()
            return {str(row["item_id"]): str(row["seen_at"]) for row in rows}

    def find_seen_item(
        self,
        watch_id: int,
        item_id_or_legacy: str,
        legacy_item_id: str = "",
    ) -> dict[str, str] | None:
        raw = (item_id_or_legacy or "").strip()
        legacy = (legacy_item_id or "").strip()
        if not raw and not legacy:
            return None
        with self._connect() as conn:
            if raw:
                row = conn.execute(
                    "SELECT item_id, seen_at FROM seen_items WHERE watch_id = ? AND item_id = ? LIMIT 1",
                    (watch_id, raw),
                ).fetchone()
                if row:
                    return {"item_id": str(row["item_id"]), "seen_at": str(row["seen_at"])}
            if legacy:
                row = conn.execute(
                    """
                    SELECT item_id, seen_at
                    FROM seen_items
                    WHERE watch_id = ?
                      AND (item_id = ? OR item_id LIKE ?)
                    ORDER BY seen_at DESC
                    LIMIT 1
                    """,
                    (watch_id, legacy, f"v%|{legacy}|%"),
                ).fetchone()
                if row:
                    return {"item_id": str(row["item_id"]), "seen_at": str(row["seen_at"])}
        return None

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

    def record_quota_snapshot(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        fetched_at = snapshot.get("fetched_at") or _utc_now_iso()
        api_name = str(snapshot.get("api_name") or "buy.browse")
        used_count = max(0, int(snapshot.get("used_count") or 0))
        daily_limit = max(1, int(snapshot.get("daily_limit") or 5000))
        remaining = max(0, int(snapshot.get("remaining") or 0))
        reset_at = str(snapshot.get("reset_at") or "")
        time_window_seconds = max(1, int(snapshot.get("time_window_seconds") or 86400))

        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO api_quota_snapshots (
                    api_name, used_count, daily_limit, remaining,
                    reset_at, time_window_seconds, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    api_name,
                    used_count,
                    daily_limit,
                    remaining,
                    reset_at,
                    time_window_seconds,
                    fetched_at,
                ),
            )
            row_id = int(cur.lastrowid)
        return {
            "id": row_id,
            "api_name": api_name,
            "used_count": used_count,
            "daily_limit": daily_limit,
            "remaining": remaining,
            "reset_at": reset_at,
            "time_window_seconds": time_window_seconds,
            "fetched_at": fetched_at,
        }

    def get_latest_quota_snapshot(self) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT id, api_name, used_count, daily_limit, remaining,
                       reset_at, time_window_seconds, fetched_at
                FROM api_quota_snapshots
                ORDER BY id DESC
                LIMIT 1
                """
            ).fetchone()
            if not row:
                return None
            return {
                "id": int(row["id"]),
                "api_name": str(row["api_name"]),
                "used_count": int(row["used_count"]),
                "daily_limit": int(row["daily_limit"]),
                "remaining": int(row["remaining"]),
                "reset_at": str(row["reset_at"] or ""),
                "time_window_seconds": int(row["time_window_seconds"] or 86400),
                "fetched_at": str(row["fetched_at"]),
            }

    def prune_old_quota_snapshots(self, days: int = 30) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        with self._connect() as conn:
            cur = conn.execute(
                """
                DELETE FROM api_quota_snapshots
                WHERE fetched_at < ?
                  AND id NOT IN (SELECT id FROM api_quota_snapshots ORDER BY id DESC LIMIT 1)
                """,
                (cutoff,),
            )
            return cur.rowcount

    def get_settings(self) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT merge_normal_and_typo, auto_predict_category, batch_same_marketplace,
                       aspect_poll_every_n_cycles, schedule_timezone, updated_at
                FROM app_settings
                WHERE id = 1
                """
            ).fetchone()
            profile_rows = conn.execute(
                """
                SELECT id, name, start_time, end_time, poll_interval_seconds,
                       enabled, sort_order
                FROM poll_schedule_profiles
                ORDER BY sort_order ASC, id ASC
                """
            ).fetchall()

        profiles = [
            {
                "id": int(p["id"]),
                "name": str(p["name"]),
                "start_time": str(p["start_time"]),
                "end_time": str(p["end_time"]),
                "poll_interval_seconds": max(5, int(p["poll_interval_seconds"])),
                "enabled": bool(p["enabled"]),
                "sort_order": int(p["sort_order"]),
            }
            for p in profile_rows
        ]
        if not profiles:
            profiles = [
                {
                    "name": "All Day (Default)",
                    "start_time": "00:00",
                    "end_time": "24:00",
                    "poll_interval_seconds": 60,
                    "enabled": True,
                    "sort_order": 0,
                }
            ]

        return {
            "merge_normal_and_typo": bool(row["merge_normal_and_typo"]) if row else True,
            "auto_predict_category": bool(row["auto_predict_category"]) if row else True,
            "batch_same_marketplace": bool(row["batch_same_marketplace"]) if row else False,
            "aspect_poll_every_n_cycles": max(1, int(row["aspect_poll_every_n_cycles"])) if row else 3,
            "schedule_timezone": str(row["schedule_timezone"] or "UTC") if row else "UTC",
            "updated_at": str(row["updated_at"]) if row else _utc_now_iso(),
            "profiles": profiles,
        }

    def save_settings(self, data: dict[str, Any]) -> dict[str, Any]:
        now = _utc_now_iso()
        merge_enabled = 1 if data.get("merge_normal_and_typo", True) else 0
        auto_predict_enabled = 1 if data.get("auto_predict_category", True) else 0
        batch_enabled = 1 if data.get("batch_same_marketplace") else 0
        aspect_cycles = max(1, min(20, int(data.get("aspect_poll_every_n_cycles") or 3)))
        timezone_str = str(data.get("schedule_timezone") or "UTC").strip() or "UTC"
        profiles = list(data.get("profiles") or [])

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO app_settings (
                    id, merge_normal_and_typo, auto_predict_category, batch_same_marketplace,
                    aspect_poll_every_n_cycles, schedule_timezone, updated_at
                ) VALUES (1, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    merge_normal_and_typo = excluded.merge_normal_and_typo,
                    auto_predict_category = excluded.auto_predict_category,
                    batch_same_marketplace = excluded.batch_same_marketplace,
                    aspect_poll_every_n_cycles = excluded.aspect_poll_every_n_cycles,
                    schedule_timezone = excluded.schedule_timezone,
                    updated_at = excluded.updated_at
                """,
                (
                    merge_enabled,
                    auto_predict_enabled,
                    batch_enabled,
                    aspect_cycles,
                    timezone_str,
                    now,
                ),
            )
            conn.execute("DELETE FROM poll_schedule_profiles")
            conn.executemany(
                """
                INSERT INTO poll_schedule_profiles (
                    name, start_time, end_time, poll_interval_seconds, enabled, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        str(p.get("name") or f"Window {idx + 1}").strip() or f"Window {idx + 1}",
                        str(p.get("start_time") or "00:00").strip(),
                        str(p.get("end_time") or "24:00").strip(),
                        max(10, min(3600, int(p.get("poll_interval_seconds") or 60))),
                        1 if p.get("enabled", True) else 0,
                        idx,
                    )
                    for idx, p in enumerate(profiles)
                ],
            )
        return self.get_settings()
