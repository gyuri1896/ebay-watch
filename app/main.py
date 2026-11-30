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
from fastapi import FastAPI, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator, model_validator

from app.db import Database
from app.ebay import (
    CURRENCY_SYMBOLS,
    DAILY_API_LIMIT,
    MARKETPLACES,
    EbayBrowseClient,
    estimate_daily_api_calls,
    get_marketplace,
    list_marketplaces,
)

load_dotenv()

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s level=%(levelname)s logger=%(name)s msg=%(message)s",
)
logger = logging.getLogger("ebay_monitor.main")

MAX_LOG_ENTRIES = 150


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


class PollerState:
    def __init__(self) -> None:
        self.running: bool = False
        self.last_poll_at: str | None = None
        self.last_error: str | None = None
        self.last_prune_at: float = 0.0
        self.last_quota_attempt_epoch: float = 0.0
        self.last_quota_error: str | None = None
        self.quota_lock: asyncio.Lock = asyncio.Lock()
        self.task: asyncio.Task[None] | None = None


db = Database()
ebay_client = EbayBrowseClient()
ntfy_http = httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=5.0))
poller_state = PollerState()


async def refresh_quota_from_ebay() -> dict[str, Any]:
    """Fetch real API usage via eBay getRateLimits and persist to SQLite."""
    async with poller_state.quota_lock:
        poller_state.last_quota_attempt_epoch = datetime.now(timezone.utc).timestamp()
        try:
            snapshot = await ebay_client.get_rate_limits()
            saved = await asyncio.to_thread(db.record_quota_snapshot, snapshot)
            poller_state.last_quota_error = None
            logger.info(
                "ebay_quota_synced api=%s used=%s limit=%s remaining=%s reset=%s",
                saved["api_name"],
                saved["used_count"],
                saved["daily_limit"],
                saved["remaining"],
                saved["reset_at"],
            )
            return saved
        except Exception as exc:
            poller_state.last_quota_error = str(exc)
            logger.warning("ebay_quota_sync_failed error=%s", exc)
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


async def _poll_single_watch(watch: dict[str, Any]) -> None:
    watch_id = int(watch["id"])
    # Seed a deeper window (50) on first poll (still 1 API call) so sold items
    # don't shift older listings into the top 20 and trigger false alerts.
    poll_limit = 50 if not watch["seeded"] else 20
    result = await ebay_client.search_watch(watch, limit=poll_limit)
    items = result["items"]
    item_ids = [item["itemId"] for item in items if item.get("itemId")]

    # First-run safety: seed existing listings without sending alerts.
    if not watch["seeded"]:
        await asyncio.to_thread(db.record_seen_items, watch_id, item_ids)
        await asyncio.to_thread(db.mark_watch_seeded, watch_id)
        logger.info(
            "watch_seeded watch_id=%s name=%r seeded_items=%s",
            watch_id,
            watch["name"],
            len(item_ids),
        )
        return

    seen_ids = await asyncio.to_thread(db.get_seen_item_ids, watch_id)
    new_items = [item for item in items if item["itemId"] not in seen_ids]
    if not new_items:
        return

    mp = get_marketplace(watch["marketplace_id"])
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
            logger.info(
                "alert_sent watch_id=%s item_id=%s source=%s topic=%s price=%s",
                watch_id,
                item["itemId"],
                item["match_source"],
                watch["ntfy_topic"],
                price_display,
            )
        except Exception as exc:
            poller_state.last_error = f"ntfy delivery failed for '{watch['name']}': {exc}"
            logger.error(
                "alert_delivery_error watch_id=%s item_id=%s error=%s",
                watch_id,
                item["itemId"],
                exc,
            )


async def poll_loop() -> None:
    """Background asyncio poller querying eBay Browse API for all enabled watches."""
    poller_state.running = True
    logger.info("poller_started interval_seconds=%s", POLL_INTERVAL_SECONDS)

    try:
        while True:
            cycle_start = asyncio.get_running_loop().time()

            # Prune seen_items & api_quota_snapshots older than 30 days once per hour
            if cycle_start - poller_state.last_prune_at >= 3600 or poller_state.last_prune_at == 0:
                try:
                    pruned = await asyncio.to_thread(db.prune_old_seen_items, 30)
                    pruned_quota = await asyncio.to_thread(db.prune_old_quota_snapshots, 30)
                    poller_state.last_prune_at = cycle_start
                    if pruned or pruned_quota:
                        logger.info(
                            "pruned_history seen_items=%s quota_snapshots=%s",
                            pruned,
                            pruned_quota,
                        )
                except Exception as exc:
                    logger.warning("prune_failed error=%s", exc)

            await maybe_sync_quota()

            try:
                enabled_watches = await asyncio.to_thread(db.list_watches, True)
                cycle_had_error = False
                for watch in enabled_watches:
                    try:
                        prev_err = poller_state.last_error
                        await _poll_single_watch(watch)
                        if poller_state.last_error != prev_err:
                            cycle_had_error = True
                    except Exception as exc:
                        cycle_had_error = True
                        poller_state.last_error = f"Watch #{watch['id']} ({watch['name']}): {exc}"
                        logger.error(
                            "watch_poll_error watch_id=%s error=%s",
                            watch["id"],
                            exc,
                        )
                poller_state.last_poll_at = _utc_now_iso()
                if not cycle_had_error:
                    poller_state.last_error = None
            except Exception as exc:
                poller_state.last_error = str(exc)
                logger.error("poll_cycle_error error=%s", exc)

            elapsed = asyncio.get_running_loop().time() - cycle_start
            sleep_for = max(1.0, POLL_INTERVAL_SECONDS - elapsed)
            await asyncio.sleep(sleep_for)
    except asyncio.CancelledError:
        logger.info("poller_stopped")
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
    logger.info("watch_created id=%s name=%r marketplace=%s", created["id"], created["name"], created["marketplace_id"])
    return created


@app.put("/api/watches/{watch_id}")
async def api_update_watch(watch_id: int, payload: WatchUpdate) -> dict[str, Any]:
    update_data = payload.model_dump(exclude_unset=True)
    if (
        "min_price" in update_data
        and "max_price" in update_data
        and update_data["min_price"] is not None
        and update_data["max_price"] is not None
        and update_data["min_price"] > update_data["max_price"]
    ):
        raise HTTPException(status_code=422, detail="min_price cannot exceed max_price.")

    updated = await asyncio.to_thread(db.update_watch, watch_id, update_data)
    if not updated:
        raise HTTPException(status_code=404, detail="Watch not found.")
    logger.info("watch_updated id=%s enabled=%s", watch_id, updated["enabled"])
    return updated


@app.delete("/api/watches/{watch_id}", status_code=status.HTTP_204_NO_CONTENT)
async def api_delete_watch(watch_id: int) -> None:
    deleted = await asyncio.to_thread(db.delete_watch, watch_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Watch not found.")
    logger.info("watch_deleted id=%s", watch_id)


@app.post("/api/preview")
async def api_preview_search(payload: PreviewRequest) -> dict[str, Any]:
    """Run live Browse API search preview without touching SQLite or ntfy."""
    try:
        result = await ebay_client.search_watch(payload.model_dump(), limit=10)
        return result
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"eBay API returned HTTP {exc.response.status_code}",
        ) from exc
    except Exception as exc:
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
        return {"status": "sent", "topic": payload.ntfy_topic}
    except Exception as exc:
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


@app.get("/api/status")
async def api_status() -> dict[str, Any]:
    watches = await asyncio.to_thread(db.list_watches)
    latest_quota = await asyncio.to_thread(db.get_latest_quota_snapshot)
    active_count = sum(1 for w in watches if w["enabled"])
    estimated_daily = estimate_daily_api_calls(watches, POLL_INTERVAL_SECONDS)
    api_calls_24h = (
        latest_quota["used_count"] if latest_quota else ebay_client.get_api_calls_24h()
    )
    api_daily_limit = latest_quota["daily_limit"] if latest_quota else DAILY_API_LIMIT
    return {
        "poller_running": poller_state.running,
        "poll_interval_seconds": POLL_INTERVAL_SECONDS,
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
