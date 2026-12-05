"""FastAPI application and background asyncio poller for instant eBay alerts."""

from __future__ import annotations

import asyncio
import logging
import os
import re
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Any
from urllib.parse import urlparse

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator, model_validator

from app.db import Database
from app.ebay import (
    CURRENCY_SYMBOLS,
    DAILY_API_LIMIT,
    MARKETPLACES,
    EbayBrowseClient,
    build_marketplace_batch_chunks,
    build_merged_keyword_query,
    build_typo_alias_query,
    diagnose_item_against_watch,
    estimate_daily_api_calls,
    extract_legacy_item_id,
    filter_items_for_watch_locally_with_reasons,
    format_aspect_filter,
    get_marketplace,
    list_marketplaces,
    parse_time_to_minutes,
    resolve_current_schedule,
)

load_dotenv()

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s level=%(levelname)s logger=%(name)s msg=%(message)s",
)
logger = logging.getLogger("ebay_monitor.main")
poller_logger = logging.getLogger("ebay_monitor.poller")
ntfy_logger = logging.getLogger("ebay_monitor.ntfy")
quota_logger = logging.getLogger("ebay_monitor.quota")
preview_logger = logging.getLogger("ebay_monitor.preview")
watches_logger = logging.getLogger("ebay_monitor.watches")
settings_logger = logging.getLogger("ebay_monitor.settings")
db_logger = logging.getLogger("ebay_monitor.db")

MAX_LOG_ENTRIES = 300


class _RingBufferLogHandler(logging.Handler):
    """Featherweight in-memory ring buffer capturing ebay_monitor logs without disk I/O."""

    def __init__(self, maxlen: int = MAX_LOG_ENTRIES) -> None:
        super().__init__()
        self._lock = Lock()
        self._entries: deque[dict[str, Any]] = deque(maxlen=maxlen)
        self._next_id = 1

    def emit(self, record: logging.LogRecord) -> None:
        try:
            level = record.levelname.upper()
            if level not in {"INFO", "WARNING", "ERROR"}:
                level = "ERROR" if record.levelno >= logging.ERROR else (
                    "WARNING" if record.levelno >= logging.WARNING else "INFO"
                )
            source = record.name.split(".")[-1] if record.name else "app"
            entry = {
                "id": 0,
                "timestamp": datetime.fromtimestamp(
                    record.created, tz=timezone.utc
                ).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "level": level,
                "source": source,
                "message": self.format(record)[:500],
            }
            with self._lock:
                entry["id"] = self._next_id
                self._next_id += 1
                self._entries.append(entry)
        except Exception:
            pass

    def list_entries(self, limit: int = 100, level: str = "ALL") -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            all_entries = list(self._entries)
        total = len(all_entries)
        if level in {"INFO", "WARNING", "ERROR"}:
            filtered = [e for e in all_entries if e["level"] == level]
        else:
            filtered = all_entries
        return list(reversed(filtered[-limit:])), total

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_log_buffer = _RingBufferLogHandler(maxlen=MAX_LOG_ENTRIES)
_log_buffer.setFormatter(logging.Formatter("%(message)s"))
logging.getLogger("ebay_monitor").addHandler(_log_buffer)

MAX_AUDIT_ENTRIES = 500


class _ItemAuditBuffer:
    """Thread-safe in-memory ring buffer tracking the latest 500 per-item decisions."""

    def __init__(self, maxlen: int = MAX_AUDIT_ENTRIES) -> None:
        self._lock = Lock()
        self._maxlen = maxlen
        self._entries: list[dict[str, Any]] = []
        self._next_id = 1

    def record(
        self,
        *,
        cycle_number: int,
        source: str,
        watch_id: int | None,
        watch_name: str,
        marketplace_id: str,
        item: dict[str, Any],
        outcome: str,
        match_source: str,
        reason: str,
    ) -> None:
        item_id = str(item.get("itemId") or "").strip()
        if not item_id:
            return
        legacy_id = extract_legacy_item_id(item_id) or str(item.get("legacyItemId") or "")
        raw_price = item.get("price")
        parsed_price: float | None = None
        if raw_price not in (None, ""):
            try:
                parsed_price = float(raw_price)
            except (TypeError, ValueError):
                parsed_price = None

        timestamp = _utc_now_iso()
        with self._lock:
            existing_idx = -1
            for idx in range(len(self._entries) - 1, -1, -1):
                e = self._entries[idx]
                if (
                    e["source"] == source
                    and e["watch_id"] == watch_id
                    and e["item_id"] == item_id
                    and e["outcome"] == outcome
                    and e["reason"] == reason
                ):
                    existing_idx = idx
                    break

            entry = {
                "id": self._next_id,
                "timestamp": timestamp,
                "cycle_number": int(cycle_number),
                "source": source,
                "watch_id": watch_id,
                "watch_name": str(watch_name or ""),
                "marketplace_id": str(marketplace_id or "EBAY_GB"),
                "item_id": item_id,
                "legacy_item_id": legacy_id,
                "title": str(item.get("title") or "Untitled Listing")[:220],
                "price": parsed_price,
                "currency": str(item.get("currency") or ""),
                "buying_options": [str(o) for o in (item.get("buyingOptions") or [])],
                "condition": str(item.get("condition") or ""),
                "category_ids": [str(c) for c in (item.get("categoryIds") or [])],
                "item_creation_date": str(item.get("itemCreationDate") or ""),
                "item_web_url": str(item.get("itemWebUrl") or ""),
                "outcome": outcome,
                "match_source": match_source or "None",
                "reason": str(reason or "")[:320],
            }
            self._next_id += 1
            if existing_idx >= 0:
                self._entries.pop(existing_idx)
            self._entries.append(entry)
            if len(self._entries) > self._maxlen:
                del self._entries[: len(self._entries) - self._maxlen]

    def query(
        self,
        *,
        q: str = "",
        watch_id: int | None = None,
        outcome: str = "ALL",
        limit: int = 150,
    ) -> dict[str, Any]:
        with self._lock:
            snapshot = list(self._entries)
        total = len(snapshot)
        q_clean = (q or "").strip().lower()
        q_legacy = extract_legacy_item_id(q) if q_clean else ""
        outcome_clean = (outcome or "ALL").strip().lower()

        filtered: list[dict[str, Any]] = []
        for entry in reversed(snapshot):
            if watch_id is not None and entry["watch_id"] != watch_id:
                continue
            if outcome_clean != "all" and entry["outcome"] != outcome_clean:
                continue
            if q_clean:
                haystack = " ".join(
                    [
                        entry["item_id"],
                        entry["legacy_item_id"],
                        entry["title"],
                        entry["watch_name"],
                        entry["reason"],
                        entry["outcome"],
                        " ".join(entry["category_ids"]),
                    ]
                ).lower()
                if q_clean not in haystack and (not q_legacy or q_legacy not in haystack):
                    continue
            filtered.append(entry)

        return {
            "entries": filtered[: max(1, min(self._maxlen, int(limit)))],
            "total": total,
            "filtered_total": len(filtered),
            "max_entries": self._maxlen,
        }

    def find_by_item(self, raw_id: str, legacy_id: str = "", limit: int = 25) -> list[dict[str, Any]]:
        raw_low = (raw_id or "").strip().lower()
        leg = (legacy_id or "").strip()
        with self._lock:
            snapshot = list(self._entries)
        matches: list[dict[str, Any]] = []
        for entry in reversed(snapshot):
            if (
                (raw_low and entry["item_id"].lower() == raw_low)
                or (leg and (entry["legacy_item_id"] == leg or leg in entry["item_id"]))
            ):
                matches.append(entry)
                if len(matches) >= limit:
                    break
        return matches

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_item_audit = _ItemAuditBuffer(maxlen=MAX_AUDIT_ENTRIES)

POLL_INTERVAL_SECONDS = max(5, int(os.getenv("POLL_INTERVAL_SECONDS", "20")))
QUOTA_CHECK_INTERVAL_SECONDS = max(
    60, int(os.getenv("QUOTA_CHECK_INTERVAL_SECONDS", "3600"))
)
NTFY_INTERNAL_URL = os.getenv("NTFY_INTERNAL_URL", "http://ntfy:80").rstrip("/")
NTFY_TOKEN = os.getenv("NTFY_TOKEN", "").strip()
STATIC_INDEX_PATH = Path(__file__).resolve().parent / "static" / "index.html"

TOPIC_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
ALLOWED_BUYING_OPTIONS = {"FIXED_PRICE", "AUCTION", "BEST_OFFER"}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sanitize_header(value: str, max_len: int = 240) -> str:
    """Strip CR/LF and control chars to prevent HTTP header injection."""
    cleaned = re.sub(r"[\r\n\x00-\x1f\x7f]+", " ", value).strip()
    return cleaned[:max_len]


def _safe_https_url(url: str | None) -> str | None:
    if not url:
        return None
    parsed = urlparse(url.strip())
    if parsed.scheme in {"https", "http"} and parsed.netloc:
        return _sanitize_header(url.strip(), max_len=1024)
    return None


class WatchBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    query: str = Field(default="", max_length=250)
    marketplace_id: str = Field(default="EBAY_GB")
    category_ids: str = Field(default="", max_length=120)
    min_price: float | None = Field(default=None, ge=0)
    max_price: float | None = Field(default=None, ge=0)
    buying_options: str = Field(default="FIXED_PRICE", max_length=80)
    condition_ids: str = Field(default="", max_length=120)
    enable_typo_search: bool = Field(default=False)
    aliases: str = Field(default="", max_length=500)
    aspect_filter: str = Field(default="", max_length=500)
    exclude_keywords: str = Field(default="", max_length=500)
    ntfy_topic: str = Field(..., min_length=1, max_length=64)
    enabled: bool = Field(default=True)

    @field_validator("marketplace_id")
    @classmethod
    def validate_marketplace(cls, v: str) -> str:
        code = v.strip().upper()
        if code not in MARKETPLACES:
            raise ValueError(f"Unsupported marketplace_id: {v}")
        return code

    @field_validator("ntfy_topic")
    @classmethod
    def validate_topic(cls, v: str) -> str:
        topic = v.strip()
        if not TOPIC_PATTERN.match(topic):
            raise ValueError(
                "ntfy_topic must be 1-64 characters using only letters, numbers, hyphens, or underscores."
            )
        return topic

    @field_validator("buying_options")
    @classmethod
    def validate_buying_options(cls, v: str) -> str:
        if not v.strip():
            return ""
        parts = [p.strip().upper() for p in v.split(",") if p.strip()]
        invalid = [p for p in parts if p not in ALLOWED_BUYING_OPTIONS]
        if invalid:
            raise ValueError(f"Invalid buying_options: {', '.join(invalid)}")
        return ",".join(dict.fromkeys(parts))

    @model_validator(mode="after")
    def validate_search_rules(self) -> "WatchBase":
        if (
            self.min_price is not None
            and self.max_price is not None
            and self.min_price > self.max_price
        ):
            raise ValueError("min_price cannot exceed max_price.")
        has_keyword = bool(self.query.strip() or self.aliases.strip())
        has_aspect = bool(self.category_ids.strip() and self.aspect_filter.strip())
        if not has_keyword and not has_aspect:
            raise ValueError(
                "Provide a search query, custom aliases, or both category_ids and aspect_filter."
            )
        return self


class WatchCreate(WatchBase):
    pass


class WatchUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    query: str | None = Field(default=None, max_length=250)
    marketplace_id: str | None = Field(default=None)
    category_ids: str | None = Field(default=None, max_length=120)
    min_price: float | None = Field(default=None, ge=0)
    max_price: float | None = Field(default=None, ge=0)
    buying_options: str | None = Field(default=None, max_length=80)
    condition_ids: str | None = Field(default=None, max_length=120)
    enable_typo_search: bool | None = None
    aliases: str | None = Field(default=None, max_length=500)
    aspect_filter: str | None = Field(default=None, max_length=500)
    exclude_keywords: str | None = Field(default=None, max_length=500)
    ntfy_topic: str | None = Field(default=None, min_length=1, max_length=64)
    enabled: bool | None = None

    @field_validator("marketplace_id")
    @classmethod
    def validate_marketplace(cls, v: str | None) -> str | None:
        if v is None:
            return None
        code = v.strip().upper()
        if code not in MARKETPLACES:
            raise ValueError(f"Unsupported marketplace_id: {v}")
        return code

    @field_validator("ntfy_topic")
    @classmethod
    def validate_topic(cls, v: str | None) -> str | None:
        if v is None:
            return None
        topic = v.strip()
        if not TOPIC_PATTERN.match(topic):
            raise ValueError(
                "ntfy_topic must be 1-64 characters using only letters, numbers, hyphens, or underscores."
            )
        return topic

    @field_validator("buying_options")
    @classmethod
    def validate_buying_options(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if not v.strip():
            return ""
        parts = [p.strip().upper() for p in v.split(",") if p.strip()]
        invalid = [p for p in parts if p not in ALLOWED_BUYING_OPTIONS]
        if invalid:
            raise ValueError(f"Invalid buying_options: {', '.join(invalid)}")
        return ",".join(dict.fromkeys(parts))


class PreviewRequest(BaseModel):
    query: str = Field(default="", max_length=250)
    marketplace_id: str = Field(default="EBAY_GB")
    category_ids: str = Field(default="", max_length=120)
    min_price: float | None = Field(default=None, ge=0)
    max_price: float | None = Field(default=None, ge=0)
    buying_options: str = Field(default="FIXED_PRICE", max_length=80)
    condition_ids: str = Field(default="", max_length=120)
    enable_typo_search: bool = Field(default=False)
    aliases: str = Field(default="", max_length=500)
    aspect_filter: str = Field(default="", max_length=500)
    exclude_keywords: str = Field(default="", max_length=500)

    @field_validator("marketplace_id")
    @classmethod
    def validate_marketplace(cls, v: str) -> str:
        code = v.strip().upper()
        if code not in MARKETPLACES:
            raise ValueError(f"Unsupported marketplace_id: {v}")
        return code

    @model_validator(mode="after")
    def validate_preview(self) -> "PreviewRequest":
        if (
            self.min_price is not None
            and self.max_price is not None
            and self.min_price > self.max_price
        ):
            raise ValueError("min_price cannot exceed max_price.")
        has_keyword = bool(self.query.strip() or self.aliases.strip())
        has_aspect = bool(self.category_ids.strip() and self.aspect_filter.strip())
        if not has_keyword and not has_aspect:
            raise ValueError(
                "Provide a search query, custom aliases, or both category_ids and aspect_filter."
            )
        return self


class TestNotifyRequest(BaseModel):
    ntfy_topic: str = Field(..., min_length=1, max_length=64)
    watch_name: str | None = Field(default=None, max_length=120)

    @field_validator("ntfy_topic")
    @classmethod
    def validate_topic(cls, v: str) -> str:
        topic = v.strip()
        if not TOPIC_PATTERN.match(topic):
            raise ValueError(
                "ntfy_topic must be 1-64 characters using only letters, numbers, hyphens, or underscores."
            )
        return topic


class PollScheduleProfileModel(BaseModel):
    id: int | None = None
    name: str = Field(..., min_length=1, max_length=60)
    start_time: str = Field(..., min_length=5, max_length=5)
    end_time: str = Field(..., min_length=5, max_length=5)
    poll_interval_seconds: int = Field(..., ge=10, le=3600)
    enabled: bool = Field(default=True)
    sort_order: int | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Time window name cannot be empty.")
        return cleaned

    @field_validator("start_time")
    @classmethod
    def validate_start_time(cls, v: str) -> str:
        cleaned = v.strip()
        mins = parse_time_to_minutes(cleaned)
        if mins is None or mins >= 1440:
            raise ValueError("start_time must be HH:MM between 00:00 and 23:59.")
        return cleaned

    @field_validator("end_time")
    @classmethod
    def validate_end_time(cls, v: str) -> str:
        cleaned = v.strip()
        mins = parse_time_to_minutes(cleaned)
        if mins is None:
            raise ValueError("end_time must be HH:MM between 00:00 and 24:00.")
        return cleaned


class AppSettingsUpdate(BaseModel):
    merge_normal_and_typo: bool = Field(default=True)
    auto_predict_category: bool = Field(default=True)
    batch_same_marketplace: bool = Field(default=False)
    aspect_poll_every_n_cycles: int = Field(default=3, ge=1, le=20)
    schedule_timezone: str = Field(default="UTC", min_length=1, max_length=64)
    profiles: list[PollScheduleProfileModel] = Field(..., min_length=1, max_length=12)

    @model_validator(mode="after")
    def validate_profiles(self) -> "AppSettingsUpdate":
        if not any(p.enabled for p in self.profiles):
            raise ValueError("At least one polling schedule time window must be enabled.")
        return self


class InspectItemRequest(BaseModel):
    item_input: str = Field(..., min_length=1, max_length=600)
    watch_id: int | None = Field(default=None)


class PollerState:
    def __init__(self) -> None:
        self.running: bool = False
        self.last_poll_at: str | None = None
        self.last_error: str | None = None
        self.last_prune_at: float = 0.0
        self.last_quota_attempt_epoch: float = 0.0
        self.last_quota_error: str | None = None
        self.cycle_count: int = 0
        self.last_idle_logged_cycle: int = 0
        self.quota_lock: asyncio.Lock = asyncio.Lock()
        self.wake_event: asyncio.Event = asyncio.Event()
        self.task: asyncio.Task[None] | None = None


db = Database()
ebay_client = EbayBrowseClient()
ntfy_http = httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=5.0))
poller_state = PollerState()


def _truncate_text(text: str, max_len: int = 56) -> str:
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if len(cleaned) <= max_len:
        return cleaned
    return f"{cleaned[: max_len - 1]}…"


async def refresh_quota_from_ebay() -> dict[str, Any]:
    """Fetch real API usage via eBay getRateLimits and persist to SQLite."""
    async with poller_state.quota_lock:
        poller_state.last_quota_attempt_epoch = datetime.now(timezone.utc).timestamp()
        try:
            snapshot = await ebay_client.get_rate_limits()
            saved = await asyncio.to_thread(db.record_quota_snapshot, snapshot)
            poller_state.last_quota_error = None
            reset_part = f", resets {saved['reset_at']}" if saved.get("reset_at") else ""
            quota_logger.info(
                "Synced %s quota: %s / %s used (%s remaining%s)",
                saved["api_name"],
                f"{int(saved['used_count']):,}",
                f"{int(saved['daily_limit']):,}",
                f"{int(saved['remaining']):,}",
                reset_part,
            )
            return saved
        except Exception as exc:
            poller_state.last_quota_error = str(exc)
            quota_logger.warning("Quota sync failed: %s", exc)
            raise


async def maybe_sync_quota() -> None:
    """Sync eBay rate limits on startup (if stale) and every QUOTA_CHECK_INTERVAL_SECONDS."""
    if not ebay_client.client_id or not ebay_client.client_secret:
        return
    now_epoch = datetime.now(timezone.utc).timestamp()
    if (
        poller_state.last_quota_attempt_epoch > 0
        and (now_epoch - poller_state.last_quota_attempt_epoch) < QUOTA_CHECK_INTERVAL_SECONDS
    ):
        return

    latest = await asyncio.to_thread(db.get_latest_quota_snapshot)
    if latest and latest.get("fetched_at"):
        try:
            latest_dt = datetime.fromisoformat(latest["fetched_at"].replace("Z", "+00:00"))
            latest_epoch = latest_dt.timestamp()
            if (now_epoch - latest_epoch) < QUOTA_CHECK_INTERVAL_SECONDS:
                poller_state.last_quota_attempt_epoch = latest_epoch
                return
        except ValueError:
            pass

    try:
        await refresh_quota_from_ebay()
    except Exception:
        # Failure is captured in poller_state.last_quota_error without stopping watch polling.
        pass


async def send_ntfy_alert(
    topic: str,
    title: str,
    body: str,
    click_url: str | None = None,
    attach_url: str | None = None,
    priority: int | str = 4,
) -> None:
    """Publish alert via ntfy's UTF-8 JSON API (avoids ASCII header crashes on £/€)."""
    if not TOPIC_PATTERN.match(topic):
        raise ValueError(f"Invalid ntfy topic: {topic}")

    try:
        prio_num = max(1, min(5, int(priority)))
    except (TypeError, ValueError):
        prio_num = 4

    payload: dict[str, Any] = {
        "topic": topic,
        "title": _sanitize_header(title, max_len=200),
        "message": body,
        "priority": prio_num,
    }

    safe_click = _safe_https_url(click_url)
    if safe_click:
        payload["click"] = safe_click

    safe_attach = _safe_https_url(attach_url)
    if safe_attach:
        payload["attach"] = safe_attach

    headers: dict[str, str] = {"Content-Type": "application/json"}
    if NTFY_TOKEN:
        headers["Authorization"] = f"Bearer {NTFY_TOKEN}"

    url = f"{NTFY_INTERNAL_URL}/"
    resp = await ntfy_http.post(url, json=payload, headers=headers)
    if resp.status_code >= 400:
        logger.error(
            "ntfy_publish_failed topic=%s status=%s body=%s",
            topic,
            resp.status_code,
            resp.text[:200],
        )
        resp.raise_for_status()


async def _process_watch_items(
    watch: dict[str, Any],
    cycle_number: int,
    items: list[dict[str, Any]],
    excluded_count: int,
    strategies: list[str],
    elapsed_ms: int,
    excluded_items: list[dict[str, Any]] | None = None,
) -> dict[str, int]:
    watch_id = int(watch["id"])
    strat_label = "+".join(strategies) if strategies else "Normal"
    item_ids = [item["itemId"] for item in items if item.get("itemId")]
    mp = get_marketplace(watch["marketplace_id"])

    for ex in (excluded_items or []):
        ex_item = ex.get("item")
        if isinstance(ex_item, dict):
            _item_audit.record(
                cycle_number=cycle_number,
                source="poller",
                watch_id=watch_id,
                watch_name=watch["name"],
                marketplace_id=watch["marketplace_id"],
                item=ex_item,
                outcome="excluded",
                match_source=str(ex_item.get("match_source") or "None"),
                reason=str(ex.get("reason") or "Excluded by local filter"),
            )

    top_snippet = ""
    if items:
        top_item = items[0]
        top_sym = CURRENCY_SYMBOLS.get(top_item.get("currency") or "", mp.symbol)
        top_price = f" ({top_sym}{top_item['price']})" if top_item.get("price") else ""
        top_snippet = f' — latest: "{_truncate_text(top_item.get("title") or "")}"{top_price}'

    # First-run safety: seed existing listings without sending alerts.
    if not watch["seeded"]:
        await asyncio.to_thread(db.record_seen_items, watch_id, item_ids)
        await asyncio.to_thread(db.mark_watch_seeded, watch_id)
        for item in items:
            _item_audit.record(
                cycle_number=cycle_number,
                source="poller",
                watch_id=watch_id,
                watch_name=watch["name"],
                marketplace_id=watch["marketplace_id"],
                item=item,
                outcome="seeded",
                match_source=str(item.get("match_source") or "Normal"),
                reason=f"Silently seeded on first poll via {strat_label} (no alert sent)",
            )
        poller_logger.info(
            'Cycle #%s [SEED] #%s "%s" (%s): %s matched (%s excluded) via %s in %sms — seeded %s items (silent)%s',
            cycle_number,
            watch_id,
            watch["name"],
            watch["marketplace_id"],
            len(item_ids),
            excluded_count,
            strat_label,
            elapsed_ms,
            len(item_ids),
            top_snippet,
        )
        return {
            "matched": len(item_ids),
            "excluded": excluded_count,
            "new": 0,
            "alerts_sent": 0,
        }

    seen_map = await asyncio.to_thread(db.get_seen_item_map, watch_id)
    new_items: list[dict[str, Any]] = []
    for item in items:
        seen_at = seen_map.get(item["itemId"])
        if seen_at is not None:
            _item_audit.record(
                cycle_number=cycle_number,
                source="poller",
                watch_id=watch_id,
                watch_name=watch["name"],
                marketplace_id=watch["marketplace_id"],
                item=item,
                outcome="seen",
                match_source=str(item.get("match_source") or "Normal"),
                reason=f"Already recorded in SQLite seen_items ({seen_at})",
            )
        else:
            new_items.append(item)

    seen_count = max(0, len(items) - len(new_items))
    new_label = f"{len(new_items)} NEW" if new_items else "0 new"

    poller_logger.info(
        'Cycle #%s #%s "%s" (%s): %s matched (%s excluded, %s seen, %s) via %s in %sms%s',
        cycle_number,
        watch_id,
        watch["name"],
        watch["marketplace_id"],
        len(items),
        excluded_count,
        seen_count,
        new_label,
        strat_label,
        elapsed_ms,
        top_snippet,
    )

    if not new_items:
        return {
            "matched": len(items),
            "excluded": excluded_count,
            "new": 0,
            "alerts_sent": 0,
        }

    alerts_sent = 0
    for item in new_items:
        currency_symbol = CURRENCY_SYMBOLS.get(item["currency"], mp.symbol)
        price_display = f"{currency_symbol}{item['price']}" if item.get("price") else "Price N/A"
        title = f"[{item['match_source']}] {watch['name']} - {price_display}"
        options_str = ", ".join(item["buyingOptions"]) if item["buyingOptions"] else "Listing"
        bid_count = item.get("bidCount")
        if bid_count is not None:
            bid_label = "1 bid" if bid_count == 1 else f"{bid_count} bids"
            options_str = f"{options_str} ({bid_label})"
        condition_str = f" | {item['condition']}" if item["condition"] else ""
        body = f"{item['title']}\n{options_str}{condition_str} ({watch['marketplace_id']})"
        short_title = _truncate_text(item["title"], 68)

        try:
            await send_ntfy_alert(
                topic=watch["ntfy_topic"],
                title=title,
                body=body,
                click_url=item.get("itemWebUrl"),
                attach_url=item.get("thumbnail") or None,
                priority=4,
            )
            await asyncio.to_thread(db.record_seen_items, watch_id, [item["itemId"]])
            alerts_sent += 1
            _item_audit.record(
                cycle_number=cycle_number,
                source="poller",
                watch_id=watch_id,
                watch_name=watch["name"],
                marketplace_id=watch["marketplace_id"],
                item=item,
                outcome="alerted",
                match_source=str(item.get("match_source") or "Normal"),
                reason=f"Alert sent to ntfy/{watch['ntfy_topic']} via {item['match_source']}",
            )
            ntfy_logger.info(
                'Alert sent -> ntfy/%s | [%s] "%s" (%s, %s%s, id=%s)',
                watch["ntfy_topic"],
                item["match_source"],
                short_title,
                price_display,
                options_str,
                condition_str,
                item["itemId"],
            )
        except Exception as exc:
            poller_state.last_error = f"ntfy delivery failed for '{watch['name']}': {exc}"
            _item_audit.record(
                cycle_number=cycle_number,
                source="poller",
                watch_id=watch_id,
                watch_name=watch["name"],
                marketplace_id=watch["marketplace_id"],
                item=item,
                outcome="alert_failed",
                match_source=str(item.get("match_source") or "Normal"),
                reason=f"ntfy delivery failed: {exc}",
            )
            ntfy_logger.error(
                'Delivery failed -> ntfy/%s for "%s" ("%s", %s): %s',
                watch["ntfy_topic"],
                watch["name"],
                short_title,
                price_display,
                exc,
            )

    return {
        "matched": len(items),
        "excluded": excluded_count,
        "new": len(new_items),
        "alerts_sent": alerts_sent,
    }


async def _poll_single_watch(
    watch: dict[str, Any],
    cycle_number: int,
    include_aspect: bool = True,
    merge_normal_and_typo: bool = True,
    auto_predict_category: bool = True,
) -> dict[str, int]:
    loop = asyncio.get_running_loop()
    started = loop.time()
    poll_limit = 50 if not watch["seeded"] else 20
    effective_aspect = (not watch["seeded"]) or include_aspect
    result = await ebay_client.search_watch(
        watch,
        limit=poll_limit,
        include_keyword=True,
        include_aspect=effective_aspect,
        merge_normal_and_typo=merge_normal_and_typo,
        auto_predict_category=auto_predict_category,
    )
    elapsed_ms = int(round((loop.time() - started) * 1000))
    return await _process_watch_items(
        watch=watch,
        cycle_number=cycle_number,
        items=result["items"],
        excluded_count=int(result.get("excluded_count") or 0),
        strategies=result.get("strategies_executed") or ["Normal"],
        elapsed_ms=elapsed_ms,
        excluded_items=result.get("excluded_items") or [],
    )


async def poll_loop() -> None:
    """Background asyncio poller querying eBay Browse API for all enabled watches."""
    poller_state.running = True
    initial_settings = await asyncio.to_thread(db.get_settings)
    initial_sched = resolve_current_schedule(
        initial_settings["profiles"],
        initial_settings["schedule_timezone"],
        fallback_seconds=POLL_INTERVAL_SECONDS,
    )
    logger.info(
        'Poller started (active="%s" @ %ss, batching=%s, aspect_every=%sx, quota_check=%ss)',
        initial_sched["profile_name"],
        initial_sched["interval_seconds"],
        "ON" if initial_settings["batch_same_marketplace"] else "OFF",
        initial_settings["aspect_poll_every_n_cycles"],
        QUOTA_CHECK_INTERVAL_SECONDS,
    )

    try:
        while True:
            poller_state.wake_event.clear()
            loop = asyncio.get_running_loop()
            cycle_start = loop.time()
            poller_state.cycle_count += 1
            cycle_number = poller_state.cycle_count

            settings = await asyncio.to_thread(db.get_settings)
            active_sched = resolve_current_schedule(
                settings["profiles"],
                settings["schedule_timezone"],
                fallback_seconds=POLL_INTERVAL_SECONDS,
            )
            current_interval = int(active_sched["interval_seconds"])
            aspect_every = max(1, int(settings["aspect_poll_every_n_cycles"]))
            run_aspect_this_cycle = (cycle_number == 1) or ((cycle_number - 1) % aspect_every == 0)

            # Prune seen_items & api_quota_snapshots older than 30 days once per hour
            if cycle_start - poller_state.last_prune_at >= 3600 or poller_state.last_prune_at == 0:
                try:
                    pruned = await asyncio.to_thread(db.prune_old_seen_items, 30)
                    pruned_quota = await asyncio.to_thread(db.prune_old_quota_snapshots, 30)
                    poller_state.last_prune_at = cycle_start
                    if pruned or pruned_quota:
                        db_logger.info(
                            "Pruned 30d+ history: %s seen_items, %s quota snapshots",
                            pruned,
                            pruned_quota,
                        )
                except Exception as exc:
                    db_logger.warning("Prune failed: %s", exc)

            await maybe_sync_quota()

            try:
                enabled_watches = await asyncio.to_thread(db.list_watches, True)
                if not enabled_watches:
                    poller_state.last_poll_at = _utc_now_iso()
                    poller_state.last_error = None
                    if (
                        poller_state.last_idle_logged_cycle == 0
                        or cycle_number - poller_state.last_idle_logged_cycle >= 15
                    ):
                        poller_state.last_idle_logged_cycle = cycle_number
                        poller_logger.info(
                            "Cycle #%s idle: 0 active watches enabled (next poll in %ss)",
                            cycle_number,
                            current_interval,
                        )
                else:
                    poller_state.last_idle_logged_cycle = 0
                    cycle_had_error = False
                    total_matched = 0
                    total_excluded = 0
                    total_new = 0
                    alerts_sent = 0
                    errors_count = 0

                    async def _run_single(w: dict[str, Any], inc_aspect: bool) -> None:
                        nonlocal cycle_had_error, total_matched, total_excluded, total_new, alerts_sent, errors_count
                        try:
                            prev_err = poller_state.last_error
                            metrics = await _poll_single_watch(
                                w,
                                cycle_number,
                                include_aspect=inc_aspect,
                                merge_normal_and_typo=bool(settings.get("merge_normal_and_typo", True)),
                                auto_predict_category=bool(settings.get("auto_predict_category", True)),
                            )
                            total_matched += metrics["matched"]
                            total_excluded += metrics["excluded"]
                            total_new += metrics["new"]
                            alerts_sent += metrics["alerts_sent"]
                            if poller_state.last_error != prev_err:
                                cycle_had_error = True
                                errors_count += 1
                        except Exception as exc:
                            cycle_had_error = True
                            errors_count += 1
                            poller_state.last_error = f"Watch #{w['id']} ({w['name']}): {exc}"
                            poller_logger.error(
                                'Cycle #%s watch #%s "%s" failed: %s',
                                cycle_number,
                                w["id"],
                                w["name"],
                                exc,
                            )

                    if settings["batch_same_marketplace"]:
                        unseeded = [w for w in enabled_watches if not w["seeded"]]
                        for w in unseeded:
                            await _run_single(w, True)

                        seeded = [w for w in enabled_watches if w["seeded"]]
                        seeded_keyword_raw = [
                            w
                            for w in seeded
                            if build_merged_keyword_query(
                                w.get("query") or "",
                                bool(w.get("enable_typo_search")),
                                w.get("aliases"),
                            )
                        ]
                        seeded_keyword: list[dict[str, Any]] = []
                        auto_predict_cat = bool(settings.get("auto_predict_category", True))
                        for w in seeded_keyword_raw:
                            if (
                                auto_predict_cat
                                and not (w.get("category_ids") or "").strip()
                                and (w.get("query") or "").strip()
                            ):
                                inferred_cat = await ebay_client.resolve_dominant_category_id(
                                    w["marketplace_id"], w["query"]
                                )
                                if inferred_cat:
                                    w = {**w, "category_ids": inferred_cat}
                            seeded_keyword.append(w)
                        seeded_aspect_only = [
                            w
                            for w in seeded
                            if not build_merged_keyword_query(
                                w.get("query") or "",
                                bool(w.get("enable_typo_search")),
                                w.get("aliases"),
                            )
                        ]

                        chunks = build_marketplace_batch_chunks(seeded_keyword)
                        for chunk in chunks:
                            chunk_watches = chunk["watches"]
                            if len(chunk_watches) < 2:
                                for w in chunk_watches:
                                    await _run_single(w, run_aspect_this_cycle)
                                continue

                            try:
                                batch_start = loop.time()
                                raw_batch_items = await ebay_client.search_marketplace_batch(chunk)
                                batch_ms = int(round((loop.time() - batch_start) * 1000))
                                poller_logger.info(
                                    "Cycle #%s [BATCH] %s (%s watches -> 1 API call): %s fetched in %sms",
                                    cycle_number,
                                    chunk["marketplace_id"],
                                    len(chunk_watches),
                                    len(raw_batch_items),
                                    batch_ms,
                                )

                                for w in chunk_watches:
                                    try:
                                        prev_err = poller_state.last_error
                                        kept, excluded_c, excluded_recs = (
                                            filter_items_for_watch_locally_with_reasons(
                                                raw_batch_items, w
                                            )
                                        )
                                        strategies = ["Batched"]
                                        has_aspect = bool(
                                            format_aspect_filter(
                                                w.get("category_ids"), w.get("aspect_filter")
                                            )
                                        )
                                        if has_aspect and run_aspect_this_cycle:
                                            aspect_res = await ebay_client.search_watch(
                                                w,
                                                limit=20,
                                                include_keyword=False,
                                                include_aspect=True,
                                            )
                                            seen_local = {i["itemId"] for i in kept if i.get("itemId")}
                                            for a_item in aspect_res["items"]:
                                                aid = a_item.get("itemId")
                                                if aid and aid not in seen_local:
                                                    seen_local.add(aid)
                                                    kept.append(a_item)
                                            excluded_c += int(aspect_res.get("excluded_count") or 0)
                                            excluded_recs.extend(
                                                aspect_res.get("excluded_items") or []
                                            )
                                            strategies.append("Hidden/Aspect")

                                        metrics = await _process_watch_items(
                                            watch=w,
                                            cycle_number=cycle_number,
                                            items=kept,
                                            excluded_count=excluded_c,
                                            strategies=strategies,
                                            elapsed_ms=batch_ms,
                                            excluded_items=excluded_recs,
                                        )
                                        total_matched += metrics["matched"]
                                        total_excluded += metrics["excluded"]
                                        total_new += metrics["new"]
                                        alerts_sent += metrics["alerts_sent"]
                                        if poller_state.last_error != prev_err:
                                            cycle_had_error = True
                                            errors_count += 1
                                    except Exception as exc:
                                        cycle_had_error = True
                                        errors_count += 1
                                        poller_state.last_error = f"Watch #{w['id']} ({w['name']}): {exc}"
                                        poller_logger.error(
                                            'Cycle #%s watch #%s "%s" failed: %s',
                                            cycle_number,
                                            w["id"],
                                            w["name"],
                                            exc,
                                        )
                            except Exception as exc:
                                cycle_had_error = True
                                errors_count += 1
                                poller_state.last_error = f"Batch {chunk['marketplace_id']}: {exc}"
                                poller_logger.error(
                                    "Cycle #%s [BATCH] %s failed: %s",
                                    cycle_number,
                                    chunk["marketplace_id"],
                                    exc,
                                )

                        for w in seeded_aspect_only:
                            if not run_aspect_this_cycle:
                                continue
                            await _run_single(w, True)
                    else:
                        for watch in enabled_watches:
                            has_kw = bool(
                                build_merged_keyword_query(
                                    watch.get("query") or "",
                                    bool(watch.get("enable_typo_search")),
                                    watch.get("aliases"),
                                )
                            )
                            if not has_kw and watch["seeded"] and not run_aspect_this_cycle:
                                continue
                            await _run_single(watch, run_aspect_this_cycle)

                    poller_state.last_poll_at = _utc_now_iso()
                    if not cycle_had_error:
                        poller_state.last_error = None
                    cycle_ms = int(round((loop.time() - cycle_start) * 1000))
                    err_part = f", {errors_count} error(s)" if errors_count else ""
                    watch_word = "watch" if len(enabled_watches) == 1 else "watches"
                    alert_word = "alert" if alerts_sent == 1 else "alerts"
                    poller_logger.info(
                        "Cycle #%s done: %s %s, %s matched (%s excluded), %s new, %s %s sent%s in %sms (next in %ss)",
                        cycle_number,
                        len(enabled_watches),
                        watch_word,
                        total_matched,
                        total_excluded,
                        total_new,
                        alerts_sent,
                        alert_word,
                        err_part,
                        cycle_ms,
                        current_interval,
                    )
            except Exception as exc:
                poller_state.last_error = str(exc)
                poller_logger.error("Cycle #%s error: %s", cycle_number, exc)

            elapsed = loop.time() - cycle_start
            sleep_for = max(1.0, current_interval - elapsed)
            try:
                await asyncio.wait_for(poller_state.wake_event.wait(), timeout=sleep_for)
            except asyncio.TimeoutError:
                pass
    except asyncio.CancelledError:
        poller_logger.info("Poller stopped")
        raise
    finally:
        poller_state.running = False


@asynccontextmanager
async def lifespan(_app: FastAPI):
    poller_state.task = asyncio.create_task(poll_loop(), name="ebay-browse-poller")
    try:
        yield
    finally:
        if poller_state.task:
            poller_state.task.cancel()
            try:
                await poller_state.task
            except asyncio.CancelledError:
                pass
        await ebay_client.close()
        await ntfy_http.aclose()


app = FastAPI(
    title="eBay Instant Listing Monitor",
    version="1.0.0",
    lifespan=lifespan,
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


@app.get("/", include_in_schema=False)
async def serve_dashboard() -> FileResponse:
    return FileResponse(STATIC_INDEX_PATH)


@app.get("/healthz", include_in_schema=False)
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/marketplaces")
async def api_get_marketplaces() -> list[dict[str, str]]:
    return list_marketplaces()


@app.get("/api/watches")
async def api_list_watches() -> list[dict[str, Any]]:
    return await asyncio.to_thread(db.list_watches)


@app.post("/api/watches", status_code=status.HTTP_201_CREATED)
async def api_create_watch(payload: WatchCreate) -> dict[str, Any]:
    created = await asyncio.to_thread(db.create_watch, payload.model_dump())
    mp = get_marketplace(created["marketplace_id"])
    price_hint = ""
    if created.get("min_price") is not None or created.get("max_price") is not None:
        lo = f"{mp.symbol}{created['min_price']}" if created.get("min_price") is not None else "any"
        hi = f"{mp.symbol}{created['max_price']}" if created.get("max_price") is not None else "any"
        price_hint = f", price={lo}..{hi}"
    watches_logger.info(
        'Created watch #%s "%s" (%s, q="%s", topic=ntfy/%s%s)',
        created["id"],
        created["name"],
        created["marketplace_id"],
        created.get("query") or created.get("aspect_filter") or "",
        created["ntfy_topic"],
        price_hint,
    )
    return created


@app.put("/api/watches/{watch_id}")
async def api_update_watch(watch_id: int, payload: WatchUpdate) -> dict[str, Any]:
    existing = await asyncio.to_thread(db.get_watch, watch_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Watch not found.")

    update_data = payload.model_dump(exclude_unset=True)
    merged = {**existing, **update_data}
    if (
        merged.get("min_price") is not None
        and merged.get("max_price") is not None
        and merged["min_price"] > merged["max_price"]
    ):
        raise HTTPException(status_code=422, detail="min_price cannot exceed max_price.")

    merged_query = str(merged.get("query") or "").strip()
    merged_aliases = str(merged.get("aliases") or "").strip()
    merged_category_ids = str(merged.get("category_ids") or "").strip()
    merged_aspect_filter = str(merged.get("aspect_filter") or "").strip()
    if merged_aspect_filter and not merged_category_ids:
        raise HTTPException(status_code=422, detail="aspect_filter requires category_ids.")
    if not (merged_query or merged_aliases) and not (merged_category_ids and merged_aspect_filter):
        raise HTTPException(
            status_code=422,
            detail="Provide a search query, custom aliases, or both category_ids and aspect_filter.",
        )

    updated = await asyncio.to_thread(db.update_watch, watch_id, update_data)
    if not updated:
        raise HTTPException(status_code=404, detail="Watch not found.")
    if set(update_data.keys()) == {"enabled"}:
        action = "Resumed" if updated["enabled"] else "Paused"
        watches_logger.info('%s watch #%s "%s"', action, watch_id, updated["name"])
    else:
        watches_logger.info(
            'Updated watch #%s "%s" (%s, q="%s", topic=ntfy/%s)',
            watch_id,
            updated["name"],
            updated["marketplace_id"],
            updated.get("query") or updated.get("aspect_filter") or "",
            updated["ntfy_topic"],
        )
    return updated


@app.delete("/api/watches/{watch_id}", status_code=status.HTTP_204_NO_CONTENT)
async def api_delete_watch(watch_id: int) -> None:
    existing = await asyncio.to_thread(db.get_watch, watch_id)
    deleted = await asyncio.to_thread(db.delete_watch, watch_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Watch not found.")
    name_part = f' "{existing["name"]}"' if existing else ""
    watches_logger.info("Deleted watch #%s%s", watch_id, name_part)


@app.post("/api/preview")
async def api_preview_search(payload: PreviewRequest) -> dict[str, Any]:
    """Run live Browse API search preview without touching SQLite or ntfy."""
    loop = asyncio.get_running_loop()
    started = loop.time()
    query_label = payload.query or payload.aspect_filter or ""
    try:
        settings = await asyncio.to_thread(db.get_settings)
        result = await ebay_client.search_watch(
            payload.model_dump(),
            limit=10,
            merge_normal_and_typo=bool(settings.get("merge_normal_and_typo", True)),
            auto_predict_category=bool(settings.get("auto_predict_category", True)),
        )
        elapsed_ms = int(round((loop.time() - started) * 1000))
        strat = "+".join(result.get("strategies_executed") or ["Normal"])
        preview_name = f'Preview: {query_label or "Search"}'
        for ex in (result.get("excluded_items") or []):
            ex_item = ex.get("item")
            if isinstance(ex_item, dict):
                _item_audit.record(
                    cycle_number=poller_state.cycle_count,
                    source="preview",
                    watch_id=None,
                    watch_name=preview_name,
                    marketplace_id=payload.marketplace_id,
                    item=ex_item,
                    outcome="excluded",
                    match_source=str(ex_item.get("match_source") or "None"),
                    reason=str(ex.get("reason") or "Excluded by local filter"),
                )
        for shown_item in (result.get("items") or []):
            _item_audit.record(
                cycle_number=poller_state.cycle_count,
                source="preview",
                watch_id=None,
                watch_name=preview_name,
                marketplace_id=payload.marketplace_id,
                item=shown_item,
                outcome="preview_shown",
                match_source=str(shown_item.get("match_source") or "Normal"),
                reason=f"Shown in Live Search Preview via {shown_item.get('match_source') or 'Normal'}",
            )
        preview_logger.info(
            'Preview "%s" (%s): %s shown (%s excluded) via %s in %sms',
            query_label,
            payload.marketplace_id,
            len(result.get("items") or []),
            int(result.get("excluded_count") or 0),
            strat,
            elapsed_ms,
        )
        public_result = {k: v for k, v in result.items() if k != "excluded_items"}
        return public_result
    except RuntimeError as exc:
        elapsed_ms = int(round((loop.time() - started) * 1000))
        preview_logger.error(
            'Preview "%s" (%s) failed in %sms: %s',
            query_label,
            payload.marketplace_id,
            elapsed_ms,
            exc,
        )
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except httpx.HTTPStatusError as exc:
        elapsed_ms = int(round((loop.time() - started) * 1000))
        detail = f"eBay API returned HTTP {exc.response.status_code}"
        preview_logger.error(
            'Preview "%s" (%s) failed in %sms: %s',
            query_label,
            payload.marketplace_id,
            elapsed_ms,
            detail,
        )
        raise HTTPException(status_code=502, detail=detail) from exc
    except Exception as exc:
        elapsed_ms = int(round((loop.time() - started) * 1000))
        preview_logger.error(
            'Preview "%s" (%s) failed in %sms: %s',
            query_label,
            payload.marketplace_id,
            elapsed_ms,
            exc,
        )
        raise HTTPException(status_code=502, detail=f"Preview failed: {exc}") from exc


@app.post("/api/test-notify")
async def api_test_notify(payload: TestNotifyRequest) -> dict[str, str]:
    label = payload.watch_name or "eBay Monitor"
    try:
        await send_ntfy_alert(
            topic=payload.ntfy_topic,
            title=f"[Test] {label} - £0.00 Push Active",
            body=f"Instant UTF-8 notifications to topic '{payload.ntfy_topic}' are working.",
            click_url="https://www.ebay.co.uk",
            priority=4,
        )
        ntfy_logger.info('Test push sent -> ntfy/%s for "%s"', payload.ntfy_topic, label)
        return {"status": "sent", "topic": payload.ntfy_topic}
    except Exception as exc:
        ntfy_logger.error(
            'Test push failed -> ntfy/%s for "%s": %s',
            payload.ntfy_topic,
            label,
            exc,
        )
        raise HTTPException(status_code=502, detail=f"Failed to send ntfy push: {exc}") from exc


@app.post("/api/quota/refresh")
async def api_refresh_quota() -> dict[str, Any]:
    """Query eBay Developer Analytics getRateLimits on demand and persist in SQLite."""
    try:
        return await refresh_quota_from_ebay()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"eBay Developer Analytics API returned HTTP {exc.response.status_code}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to fetch eBay API rate limits: {exc}",
        ) from exc


@app.get("/api/settings")
async def api_get_settings() -> dict[str, Any]:
    settings = await asyncio.to_thread(db.get_settings)
    active = resolve_current_schedule(
        settings["profiles"],
        settings["schedule_timezone"],
        fallback_seconds=POLL_INTERVAL_SECONDS,
    )
    return {
        **settings,
        "active_profile_name": active["profile_name"],
        "active_poll_interval_seconds": active["interval_seconds"],
    }


@app.put("/api/settings")
async def api_save_settings(payload: AppSettingsUpdate) -> dict[str, Any]:
    saved = await asyncio.to_thread(db.save_settings, payload.model_dump())
    active = resolve_current_schedule(
        saved["profiles"],
        saved["schedule_timezone"],
        fallback_seconds=POLL_INTERVAL_SECONDS,
    )
    settings_logger.info(
        'Settings saved: merge_normal_typo=%s, auto_predict_cat=%s, batching=%s, aspect_every=%sx, tz=%s, windows=%s (active: "%s" @ %ss)',
        "ON" if saved.get("merge_normal_and_typo", True) else "OFF",
        "ON" if saved.get("auto_predict_category", True) else "OFF",
        "ON" if saved["batch_same_marketplace"] else "OFF",
        saved["aspect_poll_every_n_cycles"],
        saved["schedule_timezone"],
        len(saved["profiles"]),
        active["profile_name"],
        active["interval_seconds"],
    )
    poller_state.wake_event.set()
    return {
        **saved,
        "active_profile_name": active["profile_name"],
        "active_poll_interval_seconds": active["interval_seconds"],
    }


@app.get("/api/status")
async def api_status() -> dict[str, Any]:
    watches = await asyncio.to_thread(db.list_watches)
    settings = await asyncio.to_thread(db.get_settings)
    active = resolve_current_schedule(
        settings["profiles"],
        settings["schedule_timezone"],
        fallback_seconds=POLL_INTERVAL_SECONDS,
    )
    latest_quota = await asyncio.to_thread(db.get_latest_quota_snapshot)
    active_count = sum(1 for w in watches if w["enabled"])
    estimated_daily = estimate_daily_api_calls(
        watches,
        int(active["interval_seconds"]),
        merge_normal_and_typo=bool(settings.get("merge_normal_and_typo", True)),
        batch_same_marketplace=bool(settings["batch_same_marketplace"]),
        aspect_poll_every_n_cycles=int(settings["aspect_poll_every_n_cycles"]),
        schedule_profiles=settings["profiles"],
    )
    api_calls_24h = (
        latest_quota["used_count"] if latest_quota else ebay_client.get_api_calls_24h()
    )
    api_daily_limit = latest_quota["daily_limit"] if latest_quota else DAILY_API_LIMIT
    return {
        "poller_running": poller_state.running,
        "poll_interval_seconds": int(active["interval_seconds"]),
        "active_profile_name": active["profile_name"],
        "merge_normal_and_typo": bool(settings.get("merge_normal_and_typo", True)),
        "auto_predict_category": bool(settings.get("auto_predict_category", True)),
        "batch_same_marketplace": bool(settings["batch_same_marketplace"]),
        "aspect_poll_every_n_cycles": int(settings["aspect_poll_every_n_cycles"]),
        "quota_check_interval_seconds": QUOTA_CHECK_INTERVAL_SECONDS,
        "active_watches": active_count,
        "total_watches": len(watches),
        "last_poll_at": poller_state.last_poll_at,
        "api_calls_24h": api_calls_24h,
        "api_daily_limit": api_daily_limit,
        "api_remaining": latest_quota["remaining"] if latest_quota else None,
        "api_quota_reset_at": latest_quota["reset_at"] if latest_quota else None,
        "api_quota_fetched_at": latest_quota["fetched_at"] if latest_quota else None,
        "api_quota_source": "ebay_api" if latest_quota else "local_fallback",
        "api_quota_error": poller_state.last_quota_error,
        "estimated_daily_calls": estimated_daily,
        "last_error": poller_state.last_error,
    }


@app.get("/api/logs")
async def api_get_logs(limit: int = 100, level: str = "ALL") -> dict[str, Any]:
    clamped = max(1, min(MAX_LOG_ENTRIES, int(limit)))
    normalized_level = (level or "ALL").strip().upper()
    entries, total = _log_buffer.list_entries(limit=clamped, level=normalized_level)
    return {
        "entries": entries,
        "total": total,
        "max_entries": MAX_LOG_ENTRIES,
    }


@app.delete("/api/logs", status_code=status.HTTP_204_NO_CONTENT)
async def api_clear_logs() -> None:
    _log_buffer.clear()


@app.get("/api/troubleshoot/audit")
async def api_get_troubleshoot_audit(
    q: str = "",
    watch_id: int | None = None,
    outcome: str = "ALL",
    limit: int = 150,
) -> dict[str, Any]:
    return _item_audit.query(q=q, watch_id=watch_id, outcome=outcome, limit=limit)


@app.delete("/api/troubleshoot/audit", status_code=status.HTTP_204_NO_CONTENT)
async def api_clear_troubleshoot_audit() -> None:
    _item_audit.clear()


@app.post("/api/troubleshoot/inspect-item")
async def api_inspect_item(payload: InspectItemRequest) -> dict[str, Any]:
    raw_input = payload.item_input.strip()
    is_restful = bool(re.match(r"^v\d+\|\d+\|", raw_input, re.IGNORECASE))
    legacy_id = extract_legacy_item_id(raw_input)
    if not is_restful and not legacy_id:
        raise HTTPException(
            status_code=422,
            detail="Could not extract an eBay item number. Paste a numeric item ID (e.g. 820436520873), v1|...|0 ID, or full eBay listing URL.",
        )

    all_watches = await asyncio.to_thread(db.list_watches)
    target_watches = all_watches
    if payload.watch_id is not None:
        target_watches = [w for w in all_watches if int(w["id"]) == int(payload.watch_id)]
        if not target_watches:
            raise HTTPException(status_code=404, detail="Selected watch not found.")

    settings = await asyncio.to_thread(db.get_settings)
    auto_predict = bool(settings.get("auto_predict_category", True))
    lookup_marketplace = (
        target_watches[0]["marketplace_id"] if target_watches else "EBAY_GB"
    )

    ebay_lookup_status = "unconfigured"
    ebay_lookup_error: str | None = None
    inspected_item: dict[str, Any] | None = None

    if ebay_client.client_id and ebay_client.client_secret:
        try:
            inspected_item = await ebay_client.get_item_by_id(lookup_marketplace, raw_input)
            if inspected_item:
                ebay_lookup_status = "found"
            else:
                ebay_lookup_status = "not_found"
                ebay_lookup_error = (
                    f"eBay Browse API returned 404 for item {legacy_id or raw_input} on {lookup_marketplace} (listing may have ended, sold, or belong to another region)."
                )
        except httpx.HTTPStatusError as exc:
            ebay_lookup_status = "error"
            ebay_lookup_error = f"eBay Browse API returned HTTP {exc.response.status_code}."
        except Exception as exc:
            ebay_lookup_status = "error"
            ebay_lookup_error = str(exc)
    else:
        ebay_lookup_error = (
            "EBAY_CLIENT_ID / EBAY_CLIENT_SECRET are not configured on this server; showing SQLite seen_items and recent audit matches only."
        )

    restful_id = (
        inspected_item["itemId"]
        if inspected_item
        else (raw_input if is_restful else (f"v1|{legacy_id}|0" if legacy_id else ""))
    )

    watch_diagnoses: list[dict[str, Any]] = []
    for watch in target_watches:
        seen_row = await asyncio.to_thread(
            db.find_seen_item, int(watch["id"]), restful_id, legacy_id
        )
        inferred_cat = ""
        uses_or = bool(
            build_typo_alias_query(
                watch.get("query") or "",
                bool(watch.get("enable_typo_search")),
                watch.get("aliases"),
            )
        )
        if (
            auto_predict
            and ebay_client.client_id
            and ebay_client.client_secret
            and not (watch.get("category_ids") or "").strip()
            and uses_or
            and (watch.get("query") or "").strip()
        ):
            inferred_cat = await ebay_client.resolve_dominant_category_id(
                watch["marketplace_id"], watch["query"]
            )

        watch_diagnoses.append(
            diagnose_item_against_watch(
                inspected_item,
                watch,
                seen_at=seen_row["seen_at"] if seen_row else None,
                inferred_category_id=inferred_cat,
                auto_predict_category=auto_predict,
            )
        )

    audit_matches = _item_audit.find_by_item(restful_id, legacy_id, limit=25)
    return {
        "query_input": raw_input,
        "legacy_item_id": (
            (inspected_item.get("legacyItemId") if inspected_item else None) or legacy_id
        ),
        "restful_item_id": restful_id,
        "ebay_lookup_status": ebay_lookup_status,
        "ebay_lookup_error": ebay_lookup_error,
        "item": inspected_item,
        "watch_diagnoses": watch_diagnoses,
        "audit_matches": audit_matches,
    }
