"""eBay Browse API OAuth 2.0 client, typo/alias generator, and search helper."""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import random
import re
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

import httpx

logger = logging.getLogger("ebay_monitor.ebay")

EBAY_OAUTH_URL = "https://api.ebay.com/identity/v1/oauth2/token"
EBAY_BROWSE_SEARCH_URL = "https://api.ebay.com/buy/browse/v1/item_summary/search"
EBAY_BROWSE_ITEM_URL = "https://api.ebay.com/buy/browse/v1/item"
EBAY_BROWSE_LEGACY_ITEM_URL = "https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id"
EBAY_RATE_LIMIT_URL = "https://api.ebay.com/developer/analytics/v1_beta/rate_limit/"
EBAY_OAUTH_SCOPE = "https://api.ebay.com/oauth/api_scope"
TOKEN_REFRESH_BUFFER_SECONDS = 300  # Refresh 5 minutes before expiry
DAILY_API_LIMIT = 5000


@dataclass(frozen=True)
class MarketplaceInfo:
    id: str
    label: str
    currency: str
    symbol: str


MARKETPLACES: dict[str, MarketplaceInfo] = {
    "EBAY_GB": MarketplaceInfo("EBAY_GB", "United Kingdom (eBay.co.uk)", "GBP", "£"),
    "EBAY_US": MarketplaceInfo("EBAY_US", "United States (eBay.com)", "USD", "$"),
    "EBAY_DE": MarketplaceInfo("EBAY_DE", "Germany (eBay.de)", "EUR", "€"),
    "EBAY_FR": MarketplaceInfo("EBAY_FR", "France (eBay.fr)", "EUR", "€"),
    "EBAY_IT": MarketplaceInfo("EBAY_IT", "Italy (eBay.it)", "EUR", "€"),
    "EBAY_ES": MarketplaceInfo("EBAY_ES", "Spain (eBay.es)", "EUR", "€"),
    "EBAY_AU": MarketplaceInfo("EBAY_AU", "Australia (eBay.com.au)", "AUD", "A$"),
    "EBAY_CA": MarketplaceInfo("EBAY_CA", "Canada (eBay.ca)", "CAD", "C$"),
}

CURRENCY_SYMBOLS: dict[str, str] = {
    m.currency: m.symbol for m in MARKETPLACES.values()
}

# Common OCR / fat-finger lookalikes on model numbers
_OCR_SWAPS: dict[str, str] = {
    "0": "O",
    "O": "0",
    "1": "I",
    "5": "S",
}


def get_marketplace(marketplace_id: str) -> MarketplaceInfo:
    return MARKETPLACES.get(marketplace_id, MARKETPLACES["EBAY_GB"])


def list_marketplaces() -> list[dict[str, str]]:
    return [
        {
            "id": m.id,
            "label": m.label,
            "currency": m.currency,
            "symbol": m.symbol,
        }
        for m in MARKETPLACES.values()
    ]


def _normalize_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip())


def generate_typo_variants(query: str, max_variants: int = 12) -> list[str]:
    """Generate spacing, concatenation, OCR, and fat-finger variants anchored to the full query."""
    cleaned = _normalize_whitespace(query)
    if not cleaned:
        return []

    original_lower = cleaned.lower()
    seen: set[str] = {original_lower}
    variants: list[str] = []

    def add(candidate: str) -> None:
        c = _normalize_whitespace(candidate)
        key = c.lower()
        if not c or len(c) < 2 or key in seen:
            return
        seen.add(key)
        variants.append(c)

    tokens = cleaned.split(" ")

    def replace_token(idx: int, next_tok: str) -> str:
        return " ".join(next_tok if i == idx else t for i, t in enumerate(tokens))

    if len(tokens) >= 2:
        # 1. Concatenation / hyphenation variants ("RTX 3090" -> "RTX3090", "RTX-3090")
        add("".join(tokens))
        add("-".join(tokens))

        # 2. Anchored OCR swaps on numeric/model tokens ("RTX 309O", "RTX309O")
        for idx, tok in enumerate(tokens):
            if len(tok) >= 3 and any(ch.isdigit() for ch in tok):
                for pos in range(len(tok) - 1, -1, -1):
                    ch = tok[pos]
                    if ch in _OCR_SWAPS:
                        swapped = tok[:pos] + _OCR_SWAPS[ch] + tok[pos + 1 :]
                        add(replace_token(idx, swapped))
                        add("".join(swapped if i == idx else t for i, t in enumerate(tokens)))
                        break

        # 3. Anchored adjacent transpositions ("TRX 3090", "RXT 3090", "RTX 3009")
        # Never emit bare single-token transpositions like "TRX" or "0390" on multi-word queries.
        for idx, tok in enumerate(tokens):
            if len(tok) >= 3:
                if tok[0].lower() != tok[1].lower():
                    add(replace_token(idx, tok[1] + tok[0] + tok[2:]))
                if tok[-2].lower() != tok[-1].lower():
                    add(replace_token(idx, tok[:-2] + tok[-1] + tok[-2]))

        # 4. Anchored missing-character variant on longer words (>= 5 alpha chars)
        for idx, tok in enumerate(tokens):
            if len(tok) >= 5 and tok.isalpha():
                mid = len(tok) // 2
                add(replace_token(idx, tok[:mid] + tok[mid + 1 :]))
    else:
        split_boundary = re.sub(r"([A-Za-z])(\d)", r"\1 \2", cleaned)
        split_boundary = re.sub(r"(\d)([A-Za-z])", r"\1 \2", split_boundary)
        if split_boundary != cleaned:
            add(split_boundary)
            add(re.sub(r"\s+", "-", split_boundary))

        if len(cleaned) >= 3 and any(ch.isdigit() for ch in cleaned):
            for pos in range(len(cleaned) - 1, -1, -1):
                ch = cleaned[pos]
                if ch in _OCR_SWAPS:
                    add(cleaned[:pos] + _OCR_SWAPS[ch] + cleaned[pos + 1 :])
                    break

        if len(cleaned) >= 4:
            if cleaned[0].lower() != cleaned[1].lower():
                add(cleaned[1] + cleaned[0] + cleaned[2:])
            if cleaned[-2].lower() != cleaned[-1].lower():
                add(cleaned[:-2] + cleaned[-1] + cleaned[-2])

        if len(cleaned) >= 5 and cleaned.isalpha():
            mid = len(cleaned) // 2
            add(cleaned[:mid] + cleaned[mid + 1 :])

    return variants[:max_variants]


def _format_ebay_or_term(term: str) -> str:
    cleaned = _normalize_whitespace(term).replace('"', "")
    if " " in cleaned:
        return f'"{cleaned}"'
    return cleaned


def build_typo_alias_query(
    query: str,
    enable_typo_search: bool,
    aliases: str | None = None,
) -> str | None:
    """Build a single eBay Browse API OR query `(term1,term2,...)`."""
    terms: list[str] = []
    seen: set[str] = set()

    def push(term: str) -> None:
        c = _normalize_whitespace(term)
        key = c.lower()
        if c and key not in seen:
            seen.add(key)
            terms.append(c)

    if enable_typo_search and query.strip():
        for variant in generate_typo_variants(query):
            push(variant)

    if aliases:
        for raw_alias in aliases.split(","):
            push(raw_alias)

    if not terms:
        return None

    formatted = [_format_ebay_or_term(t) for t in terms[:20]]
    if len(formatted) == 1:
        return formatted[0]
    return "(" + ",".join(formatted) + ")"


def collect_watch_keyword_terms(
    query: str,
    enable_typo_search: bool,
    aliases: str | None = None,
    max_terms: int = 18,
) -> list[str]:
    """Collect deduplicated primary query + typo variants + custom aliases."""
    terms: list[str] = []
    seen: set[str] = set()

    def push(term: str) -> None:
        c = _normalize_whitespace(term)
        key = c.lower()
        if c and key not in seen:
            seen.add(key)
            terms.append(c)

    cleaned_query = _normalize_whitespace(query)
    if cleaned_query:
        push(cleaned_query)

    if enable_typo_search and cleaned_query:
        for variant in generate_typo_variants(cleaned_query):
            push(variant)

    if aliases:
        for raw_alias in aliases.split(","):
            push(raw_alias)

    return terms[:max_terms]


def format_combined_or_terms(terms: list[str]) -> str:
    seen: set[str] = set()
    formatted: list[str] = []
    for raw in terms:
        clean = _normalize_whitespace(raw)
        key = clean.lower()
        if not clean or key in seen:
            continue
        seen.add(key)
        formatted.append(_format_ebay_or_term(clean))
    if not formatted:
        return ""
    if len(formatted) == 1:
        return formatted[0]
    return "(" + ",".join(formatted) + ")"


def build_merged_keyword_query(
    query: str,
    enable_typo_search: bool,
    aliases: str | None = None,
) -> str | None:
    """Option 1: Merge Normal + Typo/Alias into 1 single eBay Browse API OR-query."""
    terms = collect_watch_keyword_terms(query, enable_typo_search, aliases, max_terms=18)
    if not terms:
        return None
    return format_combined_or_terms(terms)


def parse_csv_terms(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [part.strip() for part in raw.split(",") if part.strip()]


def _title_matches_phrase(title: str, phrase: str) -> bool:
    tokens = _normalize_whitespace(phrase).split(" ")
    tokens = [t for t in tokens if t]
    if not tokens:
        return False
    return all(
        re.search(rf"(^|[^a-z0-9]){re.escape(tok)}([^a-z0-9]|$)", title, re.IGNORECASE)
        for tok in tokens
    )


def filter_items_by_title_relevance(
    items: list[dict[str, Any]],
    strategy: str,
    query: str,
    enable_typo_search: bool,
    aliases: str | None,
) -> tuple[list[dict[str, Any]], int]:
    """Drop eBay synonym/MPN spam whose title does not match the query or typo/alias."""
    if strategy == "Hidden/Aspect":
        return items, 0

    candidates: list[str] = []
    if strategy == "Normal":
        cleaned = _normalize_whitespace(query)
        if cleaned:
            candidates.append(cleaned)
            joined = re.sub(r"\s+", "", cleaned)
            if joined.lower() != cleaned.lower():
                candidates.append(joined)
    else:
        if enable_typo_search and query.strip():
            candidates.extend(generate_typo_variants(query))
        candidates.extend(parse_csv_terms(aliases))

    if not candidates:
        return items, 0

    kept: list[dict[str, Any]] = []
    dropped = 0
    for item in items:
        title = item.get("title") or ""
        if any(_title_matches_phrase(title, phrase) for phrase in candidates):
            kept.append(item)
        else:
            dropped += 1
    return kept, dropped


def extract_legacy_item_id(raw: str | None) -> str:
    """Extract the numeric eBay item number from a raw ID, v1|...|0 ID, or listing URL."""
    trimmed = (raw or "").strip()
    if not trimmed:
        return ""
    if re.fullmatch(r"\d{8,16}", trimmed):
        return trimmed
    restful = re.match(r"^v\d+\|(\d{8,16})\|", trimmed, re.IGNORECASE)
    if restful:
        return restful.group(1)
    itm_match = re.search(r"/itm/(?:[^/?#]+/)?(\d{8,16})(?:[/?#]|$)", trimmed, re.IGNORECASE)
    if itm_match:
        return itm_match.group(1)
    param_match = re.search(r"[?&](?:item|itemId|legacy_item_id)=(\d{8,16})\b", trimmed, re.IGNORECASE)
    if param_match:
        return param_match.group(1)
    fallback = re.search(r"\b(\d{10,16})\b", trimmed)
    return fallback.group(1) if fallback else ""


def _format_listing_date(iso: str | None) -> str:
    if not iso or not isinstance(iso, str):
        return ""
    cleaned = iso.strip()
    if not cleaned:
        return ""
    try:
        dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00")).astimezone(timezone.utc)
        return dt.strftime("%d %b %Y, %H:%M UTC")
    except ValueError:
        return cleaned


def _parse_numeric_price(raw_price: Any) -> float | None:
    if raw_price in (None, ""):
        return None
    try:
        val = float(raw_price)
        return val if val == val else None
    except (TypeError, ValueError):
        return None


def classify_and_filter_keyword_items_with_reasons(
    items: list[dict[str, Any]],
    query: str,
    enable_typo_search: bool,
    aliases: str | None,
) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]]]:
    """Option 1 classifier returning per-item exclusion reasons for audit logs."""
    cleaned_query = _normalize_whitespace(query)
    normal_candidates: list[str] = [cleaned_query] if cleaned_query else []

    typo_candidates: list[str] = []
    if enable_typo_search and cleaned_query:
        typo_candidates.extend(generate_typo_variants(cleaned_query))
    typo_candidates.extend(parse_csv_terms(aliases))

    if cleaned_query and not typo_candidates:
        joined = re.sub(r"\s+", "", cleaned_query)
        if joined.lower() != cleaned_query.lower():
            normal_candidates.append(joined)

    if not normal_candidates and not typo_candidates:
        return items, 0, []

    kept: list[dict[str, Any]] = []
    excluded_items: list[dict[str, Any]] = []
    label = cleaned_query or ", ".join(parse_csv_terms(aliases)[:3])
    drop_reason = (
        f'Title did not match query "{label}" or its typo/alias variants'
        if typo_candidates
        else f'Title did not match query "{label}"'
    )

    for item in items:
        title = item.get("title") or ""
        if any(_title_matches_phrase(title, phrase) for phrase in normal_candidates):
            kept.append({**item, "match_source": "Normal"})
        elif any(_title_matches_phrase(title, phrase) for phrase in typo_candidates):
            kept.append({**item, "match_source": "Typo/Alias"})
        else:
            excluded_items.append({"item": item, "reason": drop_reason})
    return kept, len(excluded_items), excluded_items


def classify_and_filter_keyword_items(
    items: list[dict[str, Any]],
    query: str,
    enable_typo_search: bool,
    aliases: str | None,
) -> tuple[list[dict[str, Any]], int]:
    """Option 1 classifier: label merged query items as Normal vs Typo/Alias, drop spam."""
    kept, dropped, _ = classify_and_filter_keyword_items_with_reasons(
        items, query, enable_typo_search, aliases
    )
    return kept, dropped


def filter_items_for_watch_locally_with_reasons(
    items: list[dict[str, Any]],
    watch: dict[str, Any],
) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]]]:
    """Option 2 local filter returning exact per-item exclusion reasons."""
    mp = get_marketplace(watch.get("marketplace_id") or "EBAY_GB")
    allowed_options = [opt.upper() for opt in parse_csv_terms(watch.get("buying_options"))]
    allowed_conditions = {
        c for c in parse_csv_terms(watch.get("condition_ids")) if c.isdigit()
    }
    allowed_categories = {
        c for c in parse_csv_terms(watch.get("category_ids")) if c.isdigit()
    }
    min_price = watch.get("min_price")
    max_price = watch.get("max_price")

    title_matched, _, _ = classify_and_filter_keyword_items_with_reasons(
        items,
        watch.get("query") or "",
        bool(watch.get("enable_typo_search")),
        watch.get("aliases"),
    )

    spec_matched: list[dict[str, Any]] = []
    excluded_items: list[dict[str, Any]] = []
    for item in title_matched:
        parsed_price = _parse_numeric_price(item.get("price"))
        sym = CURRENCY_SYMBOLS.get(str(item.get("currency") or ""), mp.symbol)

        if min_price is not None and (parsed_price is None or parsed_price < float(min_price)):
            reason = (
                f"Price unavailable (watch min is {sym}{min_price:g})"
                if parsed_price is None
                else f"Price {sym}{parsed_price:g} is below watch min {sym}{float(min_price):g}"
            )
            excluded_items.append({"item": item, "reason": reason})
            continue
        if max_price is not None and (parsed_price is None or parsed_price > float(max_price)):
            reason = (
                f"Price unavailable (watch max is {sym}{max_price:g})"
                if parsed_price is None
                else f"Price {sym}{parsed_price:g} exceeds watch max {sym}{float(max_price):g}"
            )
            excluded_items.append({"item": item, "reason": reason})
            continue
        item_opts = [str(o).upper() for o in (item.get("buyingOptions") or [])]
        if allowed_options and item_opts:
            if not any(req in item_opts for req in allowed_options):
                excluded_items.append(
                    {
                        "item": item,
                        "reason": f"Buying options [{', '.join(item_opts)}] not in watch [{', '.join(allowed_options)}]",
                    }
                )
                continue
        item_cond_id = str(item.get("conditionId") or "").strip()
        if allowed_conditions and item_cond_id and item_cond_id not in allowed_conditions:
            excluded_items.append(
                {
                    "item": item,
                    "reason": f"Condition ID {item_cond_id} ({item.get('condition') or 'Unknown'}) not in [{', '.join(sorted(allowed_conditions))}]",
                }
            )
            continue
        item_cat_ids = [str(c) for c in (item.get("categoryIds") or []) if str(c).strip()]
        if allowed_categories and item_cat_ids:
            if not any(cid in allowed_categories for cid in item_cat_ids):
                excluded_items.append(
                    {
                        "item": item,
                        "reason": f"Category [{', '.join(item_cat_ids)}] not in watch [{', '.join(sorted(allowed_categories))}]",
                    }
                )
                continue
        spec_matched.append(item)

    filtered, exclude_dropped, kw_excluded = apply_exclude_filter_with_reasons(
        spec_matched, watch.get("exclude_keywords")
    )
    deduped: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in filtered:
        iid = item.get("itemId")
        if not iid or iid in seen_ids:
            continue
        seen_ids.add(iid)
        deduped.append(item)
    return deduped, exclude_dropped, excluded_items + kw_excluded


def filter_items_for_watch_locally(
    items: list[dict[str, Any]],
    watch: dict[str, Any],
) -> tuple[list[dict[str, Any]], int]:
    """Option 2 local filter: apply exact watch price/options/condition/category/exclude rules."""
    deduped, exclude_dropped, _ = filter_items_for_watch_locally_with_reasons(items, watch)
    return deduped, exclude_dropped


def diagnose_item_against_watch(
    item: dict[str, Any] | None,
    watch: dict[str, Any],
    seen_at: str | None = None,
    inferred_category_id: str = "",
    auto_predict_category: bool = True,
) -> dict[str, Any]:
    """Evaluate a live eBay listing against every filter rule of a watch."""
    checks: list[dict[str, str]] = []
    mp = get_marketplace(watch.get("marketplace_id") or "EBAY_GB")
    enabled = bool(watch.get("enabled", True))
    seeded = bool(watch.get("seeded", False))

    if not enabled:
        checks.append(
            {
                "rule": "Watch Status",
                "status": "warn",
                "detail": "Watch is currently PAUSED and skipped by the background poller.",
            }
        )
    else:
        checks.append(
            {
                "rule": "Watch Status",
                "status": "pass",
                "detail": (
                    "Watch is active and seeded."
                    if seeded
                    else "Watch is active and awaiting silent first-poll seeding."
                ),
            }
        )

    if seen_at:
        seen_fmt = _format_listing_date(seen_at) or seen_at
        checks.append(
            {
                "rule": "SQLite Deduplication (seen_items)",
                "status": "warn",
                "detail": f"Already recorded as seen on {seen_fmt}. Existing seen items never trigger repeat alerts.",
            }
        )
    else:
        checks.append(
            {
                "rule": "SQLite Deduplication (seen_items)",
                "status": "pass",
                "detail": "Not in seen_items for this watch (unseen).",
            }
        )

    if not item:
        seen_fmt = _format_listing_date(seen_at) or seen_at if seen_at else ""
        verdict = "already_seen" if seen_at else ("paused" if not enabled else "unknown")
        summary = (
            f"Already recorded in seen_items ({seen_fmt})."
            if seen_at
            else "Live eBay item details unavailable to evaluate filter rules."
        )
        return {
            "watch_id": int(watch["id"]),
            "watch_name": str(watch["name"]),
            "marketplace_id": str(watch["marketplace_id"]),
            "enabled": enabled,
            "seeded": seeded,
            "verdict": verdict,
            "summary": summary,
            "seen_at": seen_at,
            "inferred_category_id": inferred_category_id or None,
            "checks": checks,
        }

    failed_reasons: list[str] = []
    item_title = str(item.get("title") or "")

    # 1. Listing Active check
    item_end_date = str(item.get("itemEndDate") or "").strip()
    if item_end_date:
        try:
            end_dt = datetime.fromisoformat(item_end_date.replace("Z", "+00:00"))
            if end_dt < datetime.now(timezone.utc):
                detail = f"Listing ended on {_format_listing_date(item_end_date) or item_end_date}."
                checks.append({"rule": "Listing Active", "status": "fail", "detail": detail})
                failed_reasons.append(detail)
        except ValueError:
            pass

    # 2. Title Relevance
    cleaned_query = _normalize_whitespace(watch.get("query") or "")
    typo_terms = (
        generate_typo_variants(cleaned_query)
        if bool(watch.get("enable_typo_search")) and cleaned_query
        else []
    )
    alias_terms = parse_csv_terms(watch.get("aliases"))
    has_keyword_rules = bool(cleaned_query or alias_terms)
    has_aspect_rules = bool(
        format_aspect_filter(watch.get("category_ids"), watch.get("aspect_filter"))
    )

    if has_keyword_rules:
        normal_candidates = [cleaned_query] if cleaned_query else []
        if cleaned_query and not typo_terms and not alias_terms:
            joined = re.sub(r"\s+", "", cleaned_query)
            if joined.lower() != cleaned_query.lower():
                normal_candidates.append(joined)
        typo_candidates = [*typo_terms, *alias_terms]
        matched_normal = next(
            (p for p in normal_candidates if _title_matches_phrase(item_title, p)), None
        )
        matched_typo = (
            next((p for p in typo_candidates if _title_matches_phrase(item_title, p)), None)
            if not matched_normal
            else None
        )
        if matched_normal:
            checks.append(
                {
                    "rule": "Title Relevance",
                    "status": "pass",
                    "detail": f'Matched Normal query "{matched_normal}".',
                }
            )
        elif matched_typo:
            checks.append(
                {
                    "rule": "Title Relevance",
                    "status": "pass",
                    "detail": f'Matched Typo/Alias variant "{matched_typo}".',
                }
            )
        elif has_aspect_rules:
            checks.append(
                {
                    "rule": "Title Relevance",
                    "status": "warn",
                    "detail": f'Title did not match "{cleaned_query or ", ".join(alias_terms)}", but this watch also runs a keyword-less Aspect Filter.',
                }
            )
        else:
            label = cleaned_query or ", ".join(alias_terms)
            suffix = " or its typo/alias variants" if typo_candidates else ""
            detail = f'Title "{item_title}" does not match query "{label}"{suffix}.'
            checks.append({"rule": "Title Relevance", "status": "fail", "detail": detail})
            failed_reasons.append(f'Title does not match "{label}"')
    else:
        checks.append(
            {
                "rule": "Title Relevance",
                "status": "info",
                "detail": "Keyword-less Aspect watch (matches via Category ID + Aspect Filter).",
            }
        )

    # 3. Exclude Keywords
    excludes = [kw.lower() for kw in parse_csv_terms(watch.get("exclude_keywords"))]
    if excludes:
        matched_ex = next((kw for kw in excludes if kw in item_title.lower()), None)
        if matched_ex:
            detail = f'Title contains excluded keyword "{matched_ex}".'
            checks.append({"rule": "Exclude Keywords", "status": "fail", "detail": detail})
            failed_reasons.append(detail)
        else:
            checks.append(
                {
                    "rule": "Exclude Keywords",
                    "status": "pass",
                    "detail": f"None of [{', '.join(excludes)}] found in title.",
                }
            )

    # 4. Price Range
    min_price = watch.get("min_price")
    max_price = watch.get("max_price")
    item_price = _parse_numeric_price(item.get("price"))
    item_currency = str(item.get("currency") or "")
    sym = str(item.get("symbol") or CURRENCY_SYMBOLS.get(item_currency, mp.symbol))

    if min_price is not None or max_price is not None:
        if item_currency and item_currency.upper() != mp.currency.upper():
            checks.append(
                {
                    "rule": "Price & Currency",
                    "status": "warn",
                    "detail": f"Listing currency {item_currency} differs from {watch['marketplace_id']} filter currency {mp.currency}.",
                }
            )
        if item_price is None:
            lo = f"{min_price:g}" if min_price is not None else "any"
            hi = f"{max_price:g}" if max_price is not None else "any"
            detail = f"Browse API returned no numeric price (watch requires {lo}..{hi} {mp.currency})."
            checks.append({"rule": "Price Range", "status": "fail", "detail": detail})
            failed_reasons.append(detail)
        elif min_price is not None and item_price < float(min_price):
            detail = f"Browse API price {sym}{item_price:g} {item_currency} is below Min Price {mp.symbol}{float(min_price):g}."
            checks.append({"rule": "Price Range", "status": "fail", "detail": detail})
            failed_reasons.append(detail)
        elif max_price is not None and item_price > float(max_price):
            over_by = round(item_price - float(max_price), 2)
            fee_hint = (
                " (Note: eBay UK Browse API prices can include Buyer Protection fees slightly above the web price.)"
                if over_by <= 50 and watch.get("marketplace_id") == "EBAY_GB"
                else ""
            )
            detail = f"Browse API price {sym}{item_price:g} {item_currency} exceeds Max Price {mp.symbol}{float(max_price):g} by {mp.symbol}{over_by:g}.{fee_hint}"
            checks.append({"rule": "Price Range", "status": "fail", "detail": detail})
            failed_reasons.append(
                f"Price {sym}{item_price:g} exceeds Max Price {mp.symbol}{float(max_price):g}"
            )
        else:
            lo = f"{mp.symbol}{float(min_price):g}" if min_price is not None else "any"
            hi = f"{mp.symbol}{float(max_price):g}" if max_price is not None else "any"
            checks.append(
                {
                    "rule": "Price Range",
                    "status": "pass",
                    "detail": f"Browse API price {sym}{item_price:g} {item_currency} is within {lo} – {hi}.",
                }
            )
    else:
        checks.append(
            {
                "rule": "Price Range",
                "status": "pass",
                "detail": "No min/max price limits set on this watch.",
            }
        )

    # 5. Buying Options
    allowed_options = [o.upper() for o in parse_csv_terms(watch.get("buying_options"))]
    if allowed_options:
        item_opts = [str(o).upper() for o in (item.get("buyingOptions") or [])]
        if not item_opts:
            checks.append(
                {
                    "rule": "Buying Options",
                    "status": "info",
                    "detail": f"Watch allows [{', '.join(allowed_options)}]; item payload omitted buyingOptions.",
                }
            )
        elif any(req in item_opts for req in allowed_options):
            checks.append(
                {
                    "rule": "Buying Options",
                    "status": "pass",
                    "detail": f"Listing options [{', '.join(item_opts)}] match watch [{', '.join(allowed_options)}].",
                }
            )
        else:
            detail = f"Listing options [{', '.join(item_opts)}] do not match watch [{', '.join(allowed_options)}]."
            checks.append({"rule": "Buying Options", "status": "fail", "detail": detail})
            failed_reasons.append(detail)

    # 6. Condition IDs
    allowed_conditions = [
        c for c in parse_csv_terms(watch.get("condition_ids")) if c.isdigit()
    ]
    if allowed_conditions:
        cond_id = str(item.get("conditionId") or "").strip()
        cond_label = str(item.get("condition") or "")
        if not cond_id:
            checks.append(
                {
                    "rule": "Condition IDs",
                    "status": "warn",
                    "detail": f"Watch requires [{', '.join(allowed_conditions)}], but listing has no conditionId ({cond_label or 'N/A'}).",
                }
            )
        elif cond_id in allowed_conditions:
            checks.append(
                {
                    "rule": "Condition IDs",
                    "status": "pass",
                    "detail": f"Condition ID {cond_id} ({cond_label or 'Match'}) is allowed.",
                }
            )
        else:
            detail = f"Condition ID {cond_id} ({cond_label or 'Unknown'}) is not in watch Condition IDs [{', '.join(allowed_conditions)}]."
            checks.append({"rule": "Condition IDs", "status": "fail", "detail": detail})
            failed_reasons.append(detail)

    # 7. Category IDs
    manual_cats = [c for c in parse_csv_terms(watch.get("category_ids")) if c.isdigit()]
    item_cats = [str(c) for c in (item.get("categoryIds") or []) if str(c).strip()]
    cat_path = str(item.get("categoryPath") or "").strip()
    uses_or_query = bool(
        build_typo_alias_query(
            watch.get("query") or "",
            bool(watch.get("enable_typo_search")),
            watch.get("aliases"),
        )
    )
    inferred_cat = (inferred_category_id or "").strip()

    if manual_cats:
        if not item_cats:
            checks.append(
                {
                    "rule": "Category IDs (Manual)",
                    "status": "info",
                    "detail": f"Watch restricts to [{', '.join(manual_cats)}]; item payload omitted category IDs.",
                }
            )
        elif any(cid in manual_cats for cid in item_cats):
            path_part = f" ({cat_path})" if cat_path else ""
            checks.append(
                {
                    "rule": "Category IDs (Manual)",
                    "status": "pass",
                    "detail": f"Listing category [{', '.join(item_cats)}]{path_part} matches manual Category IDs [{', '.join(manual_cats)}].",
                }
            )
        else:
            path_part = f" ({cat_path})" if cat_path else ""
            detail = f"Listing category [{', '.join(item_cats)}]{path_part} is outside manual Category IDs [{', '.join(manual_cats)}]."
            checks.append({"rule": "Category IDs (Manual)", "status": "fail", "detail": detail})
            failed_reasons.append(
                f"Category [{', '.join(item_cats)}] outside manual [{', '.join(manual_cats)}]"
            )
    elif auto_predict_category and uses_or_query and inferred_cat:
        path_part = f" ({cat_path})" if cat_path else ""
        if item_cats and inferred_cat not in item_cats:
            detail = f'Listing category [{", ".join(item_cats)}]{path_part} differs from Auto-Predicted Dominant Category {inferred_cat}. Uncheck "Auto-Predict Dominant Category ID" in Settings to include cross-category listings.'
            checks.append(
                {"rule": "Category IDs (Auto-Predicted)", "status": "fail", "detail": detail}
            )
            failed_reasons.append(
                f"Category [{', '.join(item_cats)}] blocked by Auto-Predicted {inferred_cat}"
            )
        else:
            checks.append(
                {
                    "rule": "Category IDs (Auto-Predicted)",
                    "status": "pass",
                    "detail": f"Listing category [{', '.join(item_cats) or inferred_cat}]{path_part} matches Auto-Predicted Dominant Category {inferred_cat}.",
                }
            )
    else:
        path_part = f" — {cat_path}" if cat_path else ""
        checks.append(
            {
                "rule": "Category IDs",
                "status": "pass",
                "detail": (
                    f"No category restriction active (listing is in [{', '.join(item_cats)}]{path_part})."
                    if item_cats
                    else "No category restriction active."
                ),
            }
        )

    if failed_reasons:
        verdict = "excluded"
        summary = f"Excluded: {failed_reasons[0]}"
    elif seen_at:
        verdict = "already_seen"
        seen_fmt = _format_listing_date(seen_at) or seen_at
        summary = f"Matches all rules, but already recorded in seen_items ({seen_fmt})."
    elif not enabled:
        verdict = "paused"
        summary = "Matches all rules, but this watch is currently paused."
    else:
        verdict = "would_alert"
        summary = (
            "Matches all rules and is unseen — will alert if returned in eBay newlyListed results (top 20 per poll)."
            if seeded
            else "Matches all rules — will be silently seeded on this watch's first poll."
        )

    return {
        "watch_id": int(watch["id"]),
        "watch_name": str(watch["name"]),
        "marketplace_id": str(watch["marketplace_id"]),
        "enabled": enabled,
        "seeded": seeded,
        "verdict": verdict,
        "summary": summary,
        "seen_at": seen_at,
        "inferred_category_id": inferred_cat or None,
        "checks": checks,
    }


def build_marketplace_batch_chunks(
    watches: list[dict[str, Any]],
    max_terms_per_batch: int = 20,
    max_query_length: int = 320,
) -> list[dict[str, Any]]:
    """Option 2 planner: group keyword watches per marketplace into combined 1-call chunks."""
    by_mp: dict[str, list[dict[str, Any]]] = {}
    for w in watches:
        terms = collect_watch_keyword_terms(
            w.get("query") or "",
            bool(w.get("enable_typo_search")),
            w.get("aliases"),
            max_terms=12,
        )
        if not terms:
            continue
        mp_id = w.get("marketplace_id") or "EBAY_GB"
        by_mp.setdefault(mp_id, []).append(w)

    chunks: list[dict[str, Any]] = []
    for mp_id, mp_watches in by_mp.items():
        current_watches: list[dict[str, Any]] = []
        current_terms: list[str] = []

        def flush() -> None:
            nonlocal current_watches, current_terms
            if not current_watches:
                return
            combined_query = format_combined_or_terms(current_terms)
            all_min = all(w.get("min_price") is not None for w in current_watches)
            all_max = all(w.get("max_price") is not None for w in current_watches)
            min_price = (
                min(float(w["min_price"]) for w in current_watches) if all_min else None
            )
            max_price = (
                max(float(w["max_price"]) for w in current_watches) if all_max else None
            )

            all_opts = all(bool(parse_csv_terms(w.get("buying_options"))) for w in current_watches)
            buying_options = (
                ",".join(
                    dict.fromkeys(
                        o.upper()
                        for w in current_watches
                        for o in parse_csv_terms(w.get("buying_options"))
                    )
                )
                if all_opts
                else ""
            )

            all_conds = all(
                any(c.isdigit() for c in parse_csv_terms(w.get("condition_ids")))
                for w in current_watches
            )
            condition_ids = (
                ",".join(
                    dict.fromkeys(
                        c
                        for w in current_watches
                        for c in parse_csv_terms(w.get("condition_ids"))
                        if c.isdigit()
                    )
                )
                if all_conds
                else ""
            )

            all_cats = all(
                any(c.isdigit() for c in parse_csv_terms(w.get("category_ids")))
                for w in current_watches
            )
            category_ids = (
                ",".join(
                    dict.fromkeys(
                        c
                        for w in current_watches
                        for c in parse_csv_terms(w.get("category_ids"))
                        if c.isdigit()
                    )
                )
                if all_cats
                else ""
            )

            browse_filter = build_browse_filter(
                marketplace_id=mp_id,
                min_price=min_price,
                max_price=max_price,
                buying_options=buying_options,
                condition_ids=condition_ids,
            )
            chunks.append(
                {
                    "marketplace_id": mp_id,
                    "watches": current_watches,
                    "combined_query": combined_query,
                    "browse_filter": browse_filter or "",
                    "category_ids": category_ids,
                }
            )
            current_watches = []
            current_terms = []

        for w in mp_watches:
            watch_terms = collect_watch_keyword_terms(
                w.get("query") or "",
                bool(w.get("enable_typo_search")),
                w.get("aliases"),
                max_terms=10,
            )
            candidate_terms = current_terms + watch_terms
            candidate_query = format_combined_or_terms(candidate_terms)
            unique_count = len({t.lower() for t in candidate_terms})
            if current_watches and (
                unique_count > max_terms_per_batch
                or len(candidate_query) > max_query_length
            ):
                flush()
            current_watches.append(w)
            current_terms.extend(watch_terms)
        flush()

    return chunks


def apply_exclude_filter_with_reasons(
    items: list[dict[str, Any]],
    exclude_keywords: str | None,
) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]]]:
    """Drop items matching exclude keywords and return per-item exclusion reasons."""
    excludes = [kw.lower() for kw in parse_csv_terms(exclude_keywords)]
    if not excludes:
        return items, 0, []

    kept: list[dict[str, Any]] = []
    excluded_items: list[dict[str, Any]] = []
    for item in items:
        title_lower = (item.get("title") or "").lower()
        matched_kw = next((kw for kw in excludes if kw in title_lower), None)
        if matched_kw:
            excluded_items.append(
                {"item": item, "reason": f'Excluded by keyword "{matched_kw}"'}
            )
            continue
        kept.append(item)
    return kept, len(excluded_items), excluded_items


def apply_exclude_filter(
    items: list[dict[str, Any]],
    exclude_keywords: str | None,
) -> tuple[list[dict[str, Any]], int]:
    """Silently drop items whose title contains any exclude keyword (case-insensitive)."""
    kept, dropped, _ = apply_exclude_filter_with_reasons(items, exclude_keywords)
    return kept, dropped


def build_browse_filter(
    marketplace_id: str,
    min_price: float | None = None,
    max_price: float | None = None,
    buying_options: str | None = None,
    condition_ids: str | None = None,
) -> str | None:
    """Construct the eBay Browse API `filter` query parameter."""
    parts: list[str] = []
    mp = get_marketplace(marketplace_id)

    if min_price is not None or max_price is not None:
        low = "" if min_price is None else f"{min_price:g}"
        high = "" if max_price is None else f"{max_price:g}"
        parts.append(f"price:[{low}..{high}]")
        parts.append(f"priceCurrency:{mp.currency}")

    options = [
        opt.strip().upper()
        for opt in parse_csv_terms(buying_options)
        if opt.strip().upper() in {"FIXED_PRICE", "AUCTION", "BEST_OFFER"}
    ]
    if options:
        parts.append(f"buyingOptions:{{{'|'.join(options)}}}")

    conditions = [
        cid.strip()
        for cid in parse_csv_terms(condition_ids)
        if cid.strip().isdigit()
    ]
    if conditions:
        parts.append(f"conditionIds:{{{'|'.join(conditions)}}}")

    return ",".join(parts) if parts else None


def format_aspect_filter(category_ids: str | None, aspect_filter: str | None) -> str | None:
    """Format aspect_filter with the required leading categoryId:<id>, prefix."""
    if not category_ids or not aspect_filter:
        return None
    cats = [c.strip() for c in category_ids.split(",") if c.strip().isdigit()]
    af = aspect_filter.strip()
    if not cats or not af:
        return None
    if af.lower().startswith("categoryid:"):
        return af
    return f"categoryId:{cats[0]},{af}"


def extract_dominant_category_id(payload: Any) -> str:
    """Extract eBay's auto-predicted dominant leaf category ID from a Browse API response."""
    if not isinstance(payload, dict):
        return ""

    refinement = payload.get("refinement")
    if isinstance(refinement, dict):
        dom = str(refinement.get("dominantCategoryId") or "").strip()
        if dom.isdigit():
            return dom

        dists = refinement.get("categoryDistributions")
        if isinstance(dists, list):
            best_id = ""
            best_count = -1
            for dist in dists:
                if not isinstance(dist, dict):
                    continue
                cid = str(dist.get("categoryId") or "").strip()
                if not cid.isdigit():
                    continue
                try:
                    count = int(dist.get("matchCount") or 0)
                except (TypeError, ValueError):
                    count = 0
                if not best_id or count > best_count:
                    best_id = cid
                    best_count = count
            if best_id:
                return best_id

    summaries = payload.get("itemSummaries")
    if isinstance(summaries, list) and summaries and isinstance(summaries[0], dict):
        first = summaries[0]
        leaf_ids = first.get("leafCategoryIds")
        if isinstance(leaf_ids, list):
            for raw_cid in leaf_ids:
                cid = str(raw_cid or "").strip()
                if cid.isdigit():
                    return cid
        cats = first.get("categories")
        if isinstance(cats, list):
            for cat in cats:
                if isinstance(cat, dict):
                    cid = str(cat.get("categoryId") or "").strip()
                    if cid.isdigit():
                        return cid

    return ""


def count_watch_subqueries(
    watch: dict[str, Any], merge_normal_and_typo: bool = True
) -> int:
    """Return how many Browse API calls one unbatched poll cycle makes for a watch."""
    calls = 0
    if merge_normal_and_typo:
        if build_merged_keyword_query(
            watch.get("query") or "",
            bool(watch.get("enable_typo_search")),
            watch.get("aliases"),
        ):
            calls += 1
    else:
        if (watch.get("query") or "").strip():
            calls += 1
        if build_typo_alias_query(
            watch.get("query") or "",
            bool(watch.get("enable_typo_search")),
            watch.get("aliases"),
        ):
            calls += 1
    if format_aspect_filter(watch.get("category_ids"), watch.get("aspect_filter")):
        calls += 1
    return calls


def parse_time_to_minutes(hhmm: str | None) -> int | None:
    cleaned = (hhmm or "").strip()
    if cleaned == "24:00":
        return 1440
    m = re.match(r"^(\d{2}):(\d{2})$", cleaned)
    if not m:
        return None
    hour = int(m.group(1))
    minute = int(m.group(2))
    if hour < 0 or hour > 23 or minute < 0 or minute > 59:
        return None
    return hour * 60 + minute


def profile_duration_minutes(profile: dict[str, Any]) -> int:
    start = parse_time_to_minutes(profile.get("start_time"))
    end = parse_time_to_minutes(profile.get("end_time"))
    if start is None or end is None:
        return 1440
    if (start == 0 and end == 1440) or start == end:
        return 1440
    if end > start:
        return end - start
    return 1440 - start + end


def profile_matches_minute(profile: dict[str, Any], minute_of_day: int) -> bool:
    if not profile.get("enabled", True):
        return False
    start = parse_time_to_minutes(profile.get("start_time"))
    end = parse_time_to_minutes(profile.get("end_time"))
    if start is None or end is None:
        return False
    if (start == 0 and end == 1440) or start == end:
        return True
    if end > start:
        return start <= minute_of_day < end
    return minute_of_day >= start or minute_of_day < end


def resolve_schedule_at_minute(
    profiles: list[dict[str, Any]],
    minute_of_day: int,
    fallback_seconds: int = 60,
) -> dict[str, Any]:
    norm_min = int(minute_of_day) % 1440
    matching = [
        (idx, p) for idx, p in enumerate(profiles) if profile_matches_minute(p, norm_min)
    ]
    if not matching:
        return {
            "interval_seconds": max(5, int(fallback_seconds)),
            "profile_name": "Fallback",
            "minute_of_day": norm_min,
        }
    matching.sort(key=lambda pair: (profile_duration_minutes(pair[1]), -pair[0]))
    winner = matching[0][1]
    return {
        "interval_seconds": max(5, int(winner.get("poll_interval_seconds") or fallback_seconds)),
        "profile_name": str(winner.get("name") or "Schedule"),
        "minute_of_day": norm_min,
    }


def resolve_current_schedule(
    profiles: list[dict[str, Any]],
    timezone_name: str = "UTC",
    now_utc: datetime | None = None,
    fallback_seconds: int = 60,
) -> dict[str, Any]:
    ref = now_utc or datetime.now(timezone.utc)
    try:
        tz = ZoneInfo((timezone_name or "UTC").strip() or "UTC")
        local_dt = ref.astimezone(tz)
    except Exception:
        local_dt = ref.astimezone(timezone.utc)
    minute_of_day = local_dt.hour * 60 + local_dt.minute
    return resolve_schedule_at_minute(profiles, minute_of_day, fallback_seconds=fallback_seconds)


def compute_scheduled_polls_per_day(
    profiles: list[dict[str, Any]] | None,
    fallback_interval_seconds: int,
) -> float:
    if not profiles:
        return 86400.0 / max(5, int(fallback_interval_seconds))
    total_polls = 0.0
    for slot in range(288):
        resolved = resolve_schedule_at_minute(
            profiles, slot * 5, fallback_seconds=fallback_interval_seconds
        )
        total_polls += 300.0 / max(5, int(resolved["interval_seconds"]))
    return total_polls


def estimate_daily_api_calls(
    watches: list[dict[str, Any]],
    poll_interval_seconds: int,
    merge_normal_and_typo: bool = True,
    batch_same_marketplace: bool = False,
    aspect_poll_every_n_cycles: int = 1,
    schedule_profiles: list[dict[str, Any]] | None = None,
) -> int:
    """Estimate daily Browse API calls across schedule profiles, Option 1/2/3."""
    enabled_watches = [w for w in watches if w.get("enabled", True)]
    if not enabled_watches:
        return 0

    polls_per_day = compute_scheduled_polls_per_day(
        schedule_profiles, poll_interval_seconds
    )
    aspect_divisor = max(1, int(aspect_poll_every_n_cycles))

    keyword_watches = [
        w
        for w in enabled_watches
        if build_merged_keyword_query(
            w.get("query") or "",
            bool(w.get("enable_typo_search")),
            w.get("aliases"),
        )
    ]
    if batch_same_marketplace:
        keyword_calls = len(build_marketplace_batch_chunks(keyword_watches))
    elif merge_normal_and_typo:
        keyword_calls = len(keyword_watches)
    else:
        keyword_calls = 0
        for w in enabled_watches:
            if (w.get("query") or "").strip():
                keyword_calls += 1
            if build_typo_alias_query(
                w.get("query") or "",
                bool(w.get("enable_typo_search")),
                w.get("aliases"),
            ):
                keyword_calls += 1

    aspect_watches = sum(
        1
        for w in enabled_watches
        if format_aspect_filter(w.get("category_ids"), w.get("aspect_filter"))
    )
    calls_per_cycle = keyword_calls + (aspect_watches / aspect_divisor)
    return int(round(calls_per_cycle * polls_per_day))


def normalize_item(raw: dict[str, Any], match_source: str) -> dict[str, Any]:
    """Normalize an eBay Browse API itemSummary payload (Buy It Now & Auction)."""
    price_obj = raw.get("price") or raw.get("currentBidPrice") or {}
    price_val = price_obj.get("value")
    currency = price_obj.get("currency") or ""

    thumbnail = ""
    image_obj = raw.get("image") or {}
    if isinstance(image_obj, dict) and image_obj.get("imageUrl"):
        thumbnail = str(image_obj["imageUrl"])
    else:
        thumbs = raw.get("thumbnailImages") or []
        if thumbs and isinstance(thumbs[0], dict) and thumbs[0].get("imageUrl"):
            thumbnail = str(thumbs[0]["imageUrl"])
        else:
            extras = raw.get("additionalImages") or []
            if extras and isinstance(extras[0], dict) and extras[0].get("imageUrl"):
                thumbnail = str(extras[0]["imageUrl"])

    if thumbnail.startswith("http://i.ebayimg.com/"):
        thumbnail = "https://" + thumbnail[len("http://"):]

    category_ids_list: list[str] = []
    seen_cats: set[str] = set()
    for raw_leaf in (raw.get("leafCategoryIds") or []):
        cid = str(raw_leaf or "").strip()
        if cid and cid not in seen_cats:
            seen_cats.add(cid)
            category_ids_list.append(cid)
    for c in (raw.get("categories") or []):
        if isinstance(c, dict) and c.get("categoryId"):
            cid = str(c.get("categoryId")).strip()
            if cid and cid not in seen_cats:
                seen_cats.add(cid)
                category_ids_list.append(cid)
    category_ids = category_ids_list

    return {
        "itemId": str(raw.get("itemId") or ""),
        "title": str(raw.get("title") or "Untitled Listing"),
        "price": str(price_val) if price_val is not None else "",
        "currency": str(currency),
        "buyingOptions": list(raw.get("buyingOptions") or []),
        "bidCount": raw.get("bidCount"),
        "condition": str(raw.get("condition") or ""),
        "conditionId": str(raw.get("conditionId") or ""),
        "categoryIds": category_ids,
        "thumbnail": thumbnail,
        "itemWebUrl": str(raw.get("itemWebUrl") or ""),
        "itemCreationDate": str(raw.get("itemCreationDate") or raw.get("itemOriginDate") or ""),
        "match_source": match_source,
    }


def parse_rate_limits_response(
    payload: Any,
    fetched_at: str | None = None,
) -> dict[str, Any] | None:
    """Extract the Buy Browse API daily quota from eBay getRateLimits JSON."""
    if not isinstance(payload, dict):
        return None

    timestamp = fetched_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    candidates: list[tuple[int, int, int, int, str, dict[str, Any]]] = []

    def collect_resource(
        res: dict[str, Any],
        block_context: str = "",
        block_api_name: str = "",
    ) -> None:
        res_name = str(res.get("name") or res.get("apiName") or "").strip()
        ctx_lower = block_context.lower()
        api_lower = block_api_name.lower()
        res_lower = res_name.lower()

        if res_lower == "buy.browse" or (ctx_lower == "buy" and api_lower == "browse"):
            priority = 3
        elif "browse" in res_lower or "item_summary" in res_lower:
            priority = 2
        elif ctx_lower == "buy":
            priority = 1
        else:
            priority = 0

        rates = res.get("rates")
        if not isinstance(rates, list):
            return

        resolved_name = res_name or (
            f"{block_context}.{block_api_name}"
            if block_context and block_api_name
            else "buy.browse"
        )
        for rate in rates:
            if not isinstance(rate, dict):
                continue
            try:
                limit_val = int(round(float(rate.get("limit"))))
            except (TypeError, ValueError):
                continue
            if limit_val <= 0:
                continue
            try:
                tw_val = int(round(float(rate.get("timeWindow") or 0)))
            except (TypeError, ValueError):
                tw_val = 0
            is_daily = 1 if tw_val == 86400 else 0
            candidates.append((priority, is_daily, tw_val, limit_val, resolved_name, rate))

    rate_limits = payload.get("rateLimits")
    if isinstance(rate_limits, list):
        for block in rate_limits:
            if not isinstance(block, dict):
                continue
            ctx = str(block.get("apiContext") or "")
            api = str(block.get("apiName") or "")
            resources = block.get("resources")
            if isinstance(resources, list):
                for res in resources:
                    if isinstance(res, dict):
                        collect_resource(res, ctx, api)

    top_resources = payload.get("resources")
    if isinstance(top_resources, list):
        for res in top_resources:
            if isinstance(res, dict):
                collect_resource(res)

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1], item[2], item[3]), reverse=True)
    _, _, tw_val, daily_limit, api_name, best_rate = candidates[0]

    raw_count = best_rate.get("count")
    raw_remaining = best_rate.get("remaining")

    count_val: int | None = None
    remaining_val: int | None = None
    try:
        if raw_count is not None:
            count_val = max(0, int(round(float(raw_count))))
    except (TypeError, ValueError):
        count_val = None
    try:
        if raw_remaining is not None:
            remaining_val = max(0, int(round(float(raw_remaining))))
    except (TypeError, ValueError):
        remaining_val = None

    if count_val is not None:
        used_count = count_val
        remaining = remaining_val if remaining_val is not None else max(0, daily_limit - used_count)
    elif remaining_val is not None:
        remaining = remaining_val
        used_count = max(0, daily_limit - remaining)
    else:
        used_count = 0
        remaining = daily_limit

    return {
        "api_name": api_name,
        "used_count": used_count,
        "daily_limit": daily_limit,
        "remaining": remaining,
        "reset_at": str(best_rate.get("reset") or ""),
        "time_window_seconds": tw_val if tw_val > 0 else 86400,
        "fetched_at": timestamp,
    }


class EbayBrowseClient:
    """Async eBay Browse API client with OAuth 2.0 token caching & retry backoff."""

    def __init__(
        self,
        client_id: str | None = None,
        client_secret: str | None = None,
    ) -> None:
        self.client_id = client_id if client_id is not None else os.getenv("EBAY_CLIENT_ID", "")
        self.client_secret = (
            client_secret if client_secret is not None else os.getenv("EBAY_CLIENT_SECRET", "")
        )
        self._access_token: str | None = None
        self._token_expires_at: float = 0.0
        self._token_lock = asyncio.Lock()
        self._http = httpx.AsyncClient(
            timeout=httpx.Timeout(15.0, connect=5.0),
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
        self._api_call_timestamps: deque[float] = deque()
        self._dominant_category_cache: dict[tuple[str, str], tuple[str, float]] = {}

    async def close(self) -> None:
        await self._http.aclose()

    def _record_api_call(self) -> None:
        now = time.time()
        self._api_call_timestamps.append(now)
        self._prune_api_call_log(now)

    def _prune_api_call_log(self, now: float | None = None) -> None:
        cutoff = (now or time.time()) - 86400.0
        while self._api_call_timestamps and self._api_call_timestamps[0] < cutoff:
            self._api_call_timestamps.popleft()

    def get_api_calls_24h(self) -> int:
        self._prune_api_call_log()
        return len(self._api_call_timestamps)

    async def get_access_token(self, force_refresh: bool = False) -> str:
        """Return a valid OAuth 2.0 application token, refreshing 5m before expiry."""
        now = time.time()
        if (
            not force_refresh
            and self._access_token
            and now < (self._token_expires_at - TOKEN_REFRESH_BUFFER_SECONDS)
        ):
            return self._access_token

        async with self._token_lock:
            now = time.time()
            if (
                not force_refresh
                and self._access_token
                and now < (self._token_expires_at - TOKEN_REFRESH_BUFFER_SECONDS)
            ):
                return self._access_token

            if not self.client_id or not self.client_secret:
                raise RuntimeError(
                    "EBAY_CLIENT_ID and EBAY_CLIENT_SECRET must be set in environment."
                )

            basic_raw = f"{self.client_id}:{self.client_secret}".encode("utf-8")
            basic_b64 = base64.b64encode(basic_raw).decode("ascii")

            headers = {
                "Authorization": f"Basic {basic_b64}",
                "Content-Type": "application/x-www-form-urlencoded",
            }
            data = {
                "grant_type": "client_credentials",
                "scope": EBAY_OAUTH_SCOPE,
            }

            resp = await self._http.post(EBAY_OAUTH_URL, headers=headers, data=data)
            if resp.status_code != 200:
                logger.error(
                    "ebay_oauth_failed status=%s body=%s",
                    resp.status_code,
                    resp.text[:300],
                )
                resp.raise_for_status()

            payload = resp.json()
            self._access_token = payload["access_token"]
            expires_in = int(payload.get("expires_in", 7200))
            self._token_expires_at = time.time() + expires_in
            logger.info("ebay_oauth_token_refreshed expires_in=%ss", expires_in)
            return self._access_token

    async def _browse_search_payload(
        self,
        marketplace_id: str,
        params: dict[str, Any],
        max_retries: int = 3,
    ) -> dict[str, Any]:
        """Execute a single Browse API request and return the full JSON payload."""
        mp = get_marketplace(marketplace_id)
        attempt = 0

        while True:
            attempt += 1
            token = await self.get_access_token(force_refresh=(attempt > 1))
            headers = {
                "Authorization": f"Bearer {token}",
                "X-EBAY-C-MARKETPLACE-ID": mp.id,
                "Accept": "application/json",
            }

            try:
                self._record_api_call()
                resp = await self._http.get(
                    EBAY_BROWSE_SEARCH_URL,
                    headers=headers,
                    params=params,
                )
            except httpx.RequestError as exc:
                if attempt > max_retries:
                    raise
                delay = min(30.0, (2 ** attempt) + random.uniform(0.1, 0.7))
                logger.warning(
                    "ebay_network_error attempt=%s retry_in=%.2fs error=%s",
                    attempt,
                    delay,
                    exc,
                )
                await asyncio.sleep(delay)
                continue

            if resp.status_code == 401 and attempt <= 2:
                logger.warning("ebay_token_rejected_401 refreshing_token=true")
                self._access_token = None
                continue

            if resp.status_code == 429 or 500 <= resp.status_code < 600:
                if attempt > max_retries:
                    logger.error(
                        "ebay_api_exhausted status=%s marketplace=%s",
                        resp.status_code,
                        mp.id,
                    )
                    resp.raise_for_status()
                retry_after = resp.headers.get("Retry-After")
                if retry_after and retry_after.isdigit():
                    delay = min(60.0, float(retry_after))
                else:
                    delay = min(60.0, (2 ** attempt) + random.uniform(0.2, 1.0))
                logger.warning(
                    "ebay_api_backoff status=%s attempt=%s retry_in=%.2fs marketplace=%s",
                    resp.status_code,
                    attempt,
                    delay,
                    mp.id,
                )
                await asyncio.sleep(delay)
                continue

            if resp.status_code >= 400:
                logger.error(
                    "ebay_api_error status=%s marketplace=%s body=%s",
                    resp.status_code,
                    mp.id,
                    resp.text[:300],
                )
                resp.raise_for_status()

            data = resp.json()
            return data if isinstance(data, dict) else {}

    async def _browse_search_request(
        self,
        marketplace_id: str,
        params: dict[str, Any],
        max_retries: int = 3,
    ) -> list[dict[str, Any]]:
        """Execute a single Browse API request and return itemSummaries."""
        data = await self._browse_search_payload(marketplace_id, params, max_retries=max_retries)
        return list(data.get("itemSummaries") or [])

    async def resolve_dominant_category_id(self, marketplace_id: str, query: str) -> str:
        """Resolve and cache (24h) the dominant leaf category eBay selects for a plain query."""
        cleaned = _normalize_whitespace(query)
        if not cleaned:
            return ""
        mp_id = get_marketplace(marketplace_id).id
        cache_key = (mp_id, cleaned.lower())
        now = time.time()
        cached = self._dominant_category_cache.get(cache_key)
        if cached and cached[1] > now:
            return cached[0]

        try:
            payload = await self._browse_search_payload(
                mp_id,
                {
                    "q": cleaned,
                    "limit": 1,
                    "fieldgroups": "CATEGORY_REFINEMENTS,ASPECT_REFINEMENTS",
                },
                max_retries=1,
            )
            category_id = extract_dominant_category_id(payload)
            ttl = 86400.0 if category_id else 3600.0
            self._dominant_category_cache[cache_key] = (category_id, now + ttl)
            return category_id
        except Exception:
            return ""

    async def search_watch(
        self,
        watch: dict[str, Any],
        limit: int = 20,
        include_keyword: bool = True,
        include_aspect: bool = True,
        merge_normal_and_typo: bool = True,
        auto_predict_category: bool = True,
    ) -> dict[str, Any]:
        """Run Normal, Typo/Alias (merged or split per Option 1), and optional Aspect search."""
        marketplace_id = watch.get("marketplace_id") or "EBAY_GB"
        query = (watch.get("query") or "").strip()
        category_ids = (watch.get("category_ids") or "").strip()
        enable_typo = bool(watch.get("enable_typo_search"))
        aliases = watch.get("aliases") or ""
        aspect_filter_raw = watch.get("aspect_filter") or ""
        exclude_keywords = watch.get("exclude_keywords") or ""

        browse_filter = build_browse_filter(
            marketplace_id=marketplace_id,
            min_price=watch.get("min_price"),
            max_price=watch.get("max_price"),
            buying_options=watch.get("buying_options"),
            condition_ids=watch.get("condition_ids"),
        )

        requested_limit = max(1, min(200, int(limit)))
        generated_typo_query = build_typo_alias_query(query, enable_typo, aliases)
        merged_keyword_query = build_merged_keyword_query(query, enable_typo, aliases)
        has_both_normal_and_typo = bool(query and generated_typo_query)
        use_merged_call = bool(merge_normal_and_typo and has_both_normal_and_typo)
        raw_fetch_limit = min(
            100 if use_merged_call else 60,
            max(requested_limit, requested_limit * (4 if use_merged_call else 3)),
        )

        cleaned_cats = ",".join(
            c.strip() for c in category_ids.split(",") if c.strip().isdigit()
        )
        inferred_cat = ""
        if auto_predict_category and not cleaned_cats and include_keyword and generated_typo_query and query:
            inferred_cat = await self.resolve_dominant_category_id(marketplace_id, query)
        effective_cats_for_or = cleaned_cats or inferred_cat

        base_plain_params: dict[str, Any] = {
            "sort": "newlyListed",
            "limit": raw_fetch_limit,
        }
        if cleaned_cats:
            base_plain_params["category_ids"] = cleaned_cats
        if browse_filter:
            base_plain_params["filter"] = browse_filter

        base_or_params: dict[str, Any] = {
            "sort": "newlyListed",
            "limit": raw_fetch_limit,
        }
        if effective_cats_for_or:
            base_or_params["category_ids"] = effective_cats_for_or
        if browse_filter:
            base_or_params["filter"] = browse_filter

        formatted_aspect = format_aspect_filter(category_ids, aspect_filter_raw)

        combined_raw: list[dict[str, Any]] = []
        excluded_items: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        total_excluded = 0
        executed_strategies: list[str] = []
        api_calls_used = 0

        def _append_unique(items_to_add: list[dict[str, Any]]) -> None:
            for item in items_to_add:
                item_id = item["itemId"]
                if not item_id or item_id in seen_ids:
                    continue
                seen_ids.add(item_id)
                combined_raw.append(item)

        if include_keyword:
            if use_merged_call and merged_keyword_query:
                executed_strategies.extend(["Normal", "Typo/Alias"])
                api_calls_used += 1
                raw_items = await self._browse_search_request(
                    marketplace_id, {**base_or_params, "q": merged_keyword_query}
                )
                normalized = [normalize_item(item, "Normal") for item in raw_items]
                relevant, irrelevant_dropped, irr_records = (
                    classify_and_filter_keyword_items_with_reasons(
                        normalized, query, enable_typo, aliases
                    )
                )
                filtered, exclude_dropped, ex_records = apply_exclude_filter_with_reasons(
                    relevant, exclude_keywords
                )
                total_excluded += irrelevant_dropped + exclude_dropped
                excluded_items.extend(irr_records)
                excluded_items.extend(ex_records)
                _append_unique(filtered)
            else:
                if query:
                    executed_strategies.append("Normal")
                    api_calls_used += 1
                    raw_items = await self._browse_search_request(
                        marketplace_id, {**base_plain_params, "q": query}
                    )
                    normalized = [normalize_item(item, "Normal") for item in raw_items]
                    relevant, irrelevant_dropped, irr_records = (
                        classify_and_filter_keyword_items_with_reasons(
                            normalized, query, False, ""
                        )
                    )
                    filtered, exclude_dropped, ex_records = apply_exclude_filter_with_reasons(
                        relevant, exclude_keywords
                    )
                    total_excluded += irrelevant_dropped + exclude_dropped
                    excluded_items.extend(irr_records)
                    excluded_items.extend(ex_records)
                    _append_unique(filtered)

                if generated_typo_query:
                    executed_strategies.append("Typo/Alias")
                    api_calls_used += 1
                    raw_items = await self._browse_search_request(
                        marketplace_id, {**base_or_params, "q": generated_typo_query}
                    )
                    normalized = [normalize_item(item, "Typo/Alias") for item in raw_items]
                    relevant, irrelevant_dropped, irr_records = (
                        classify_and_filter_keyword_items_with_reasons(
                            normalized, query, enable_typo, aliases
                        )
                    )
                    filtered, exclude_dropped, ex_records = apply_exclude_filter_with_reasons(
                        relevant, exclude_keywords
                    )
                    total_excluded += irrelevant_dropped + exclude_dropped
                    excluded_items.extend(irr_records)
                    excluded_items.extend(ex_records)
                    _append_unique(filtered)

        if include_aspect and formatted_aspect:
            executed_strategies.append("Hidden/Aspect")
            api_calls_used += 1
            aspect_params = {**base_plain_params, "aspect_filter": formatted_aspect}
            aspect_params.pop("q", None)
            raw_items = await self._browse_search_request(marketplace_id, aspect_params)
            normalized = [normalize_item(item, "Hidden/Aspect") for item in raw_items]
            filtered, exclude_dropped, ex_records = apply_exclude_filter_with_reasons(
                normalized, exclude_keywords
            )
            total_excluded += exclude_dropped
            excluded_items.extend(ex_records)
            _append_unique(filtered)

        return {
            "items": combined_raw[:requested_limit],
            "generated_typo_query": (
                (merged_keyword_query or "")
                if use_merged_call
                else (generated_typo_query or "")
            ),
            "formatted_aspect_filter": formatted_aspect or "",
            "browse_filter": browse_filter or "",
            "inferred_category_id": inferred_cat,
            "strategies_executed": executed_strategies,
            "excluded_count": total_excluded,
            "excluded_items": excluded_items,
            "api_calls_used": api_calls_used,
        }

    async def get_item_by_id(
        self, marketplace_id: str, raw_input: str
    ) -> dict[str, Any] | None:
        """Fetch a single live eBay listing by legacy numeric ID or RESTful itemId."""
        mp = get_marketplace(marketplace_id)
        trimmed = (raw_input or "").strip()
        is_restful = bool(re.match(r"^v\d+\|\d+\|", trimmed, re.IGNORECASE))
        legacy_id = extract_legacy_item_id(trimmed)
        if not is_restful and not legacy_id:
            return None

        url = (
            f"{EBAY_BROWSE_ITEM_URL}/{quote(trimmed, safe='')}"
            if is_restful
            else EBAY_BROWSE_LEGACY_ITEM_URL
        )
        params = None if is_restful else {"legacy_item_id": legacy_id}

        for attempt in (1, 2):
            token = await self.get_access_token(force_refresh=(attempt > 1))
            headers = {
                "Authorization": f"Bearer {token}",
                "X-EBAY-C-MARKETPLACE-ID": mp.id,
                "Accept": "application/json",
            }
            self._record_api_call()
            resp = await self._http.get(url, headers=headers, params=params)
            if resp.status_code == 401 and attempt == 1:
                self._access_token = None
                continue
            if resp.status_code == 404:
                return None
            if resp.status_code >= 400:
                logger.error(
                    "ebay_get_item_error status=%s marketplace=%s body=%s",
                    resp.status_code,
                    mp.id,
                    resp.text[:300],
                )
                resp.raise_for_status()

            raw = resp.json()
            if not isinstance(raw, dict):
                return None
            base = normalize_item(raw, "Normal")
            price_num = _parse_numeric_price(base.get("price"))
            currency = base.get("currency") or mp.currency
            symbol = CURRENCY_SYMBOLS.get(currency, mp.symbol)

            cat_ids = list(base.get("categoryIds") or [])
            raw_cat_id = str(raw.get("categoryId") or "").strip()
            if raw_cat_id and raw_cat_id not in cat_ids:
                cat_ids.insert(0, raw_cat_id)
            cat_id_path = str(raw.get("categoryIdPath") or "").strip()
            if cat_id_path:
                for part in cat_id_path.split("|"):
                    p = part.strip()
                    if p.isdigit() and p not in cat_ids:
                        cat_ids.append(p)

            seller_obj = raw.get("seller")
            seller_username = (
                str(seller_obj.get("username") or "").strip()
                if isinstance(seller_obj, dict)
                else ""
            )

            return {
                "itemId": base["itemId"] or (trimmed if is_restful else f"v1|{legacy_id}|0"),
                "legacyItemId": str(raw.get("legacyItemId") or legacy_id or extract_legacy_item_id(base["itemId"])),
                "title": base["title"],
                "price": price_num,
                "currency": currency,
                "symbol": symbol,
                "buyingOptions": base["buyingOptions"],
                "bidCount": base.get("bidCount"),
                "condition": base["condition"],
                "conditionId": base["conditionId"],
                "categoryIds": cat_ids,
                "categoryPath": str(raw.get("categoryPath") or ""),
                "thumbnail": base["thumbnail"],
                "itemWebUrl": base["itemWebUrl"],
                "itemCreationDate": base["itemCreationDate"],
                "itemEndDate": str(raw.get("itemEndDate") or ""),
                "sellerUsername": seller_username,
                "match_source": "Normal",
            }
        return None

    async def search_marketplace_batch(self, chunk: dict[str, Any]) -> list[dict[str, Any]]:
        """Option 2: Execute 1 single-page (limit=200) Browse API call for a batched chunk."""
        params: dict[str, Any] = {
            "sort": "newlyListed",
            "limit": 200,
            "q": chunk["combined_query"],
        }
        if chunk.get("category_ids"):
            params["category_ids"] = chunk["category_ids"]
        if chunk.get("browse_filter"):
            params["filter"] = chunk["browse_filter"]
        raw_items = await self._browse_search_request(chunk["marketplace_id"], params)
        return [normalize_item(item, "Normal") for item in raw_items]

    async def _fetch_rate_limit_payload(self, filtered: bool) -> Any:
        for attempt in (1, 2):
            token = await self.get_access_token(force_refresh=(attempt > 1))
            headers = {
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            }
            params = {"api_name": "browse", "api_context": "buy"} if filtered else None
            resp = await self._http.get(EBAY_RATE_LIMIT_URL, headers=headers, params=params)

            if resp.status_code == 401 and attempt == 1:
                self._access_token = None
                continue
            if resp.status_code == 204:
                return None
            if resp.status_code >= 400:
                logger.error(
                    "ebay_rate_limit_error status=%s filtered=%s body=%s",
                    resp.status_code,
                    filtered,
                    resp.text[:300],
                )
                resp.raise_for_status()
            return resp.json()
        return None

    async def get_rate_limits(self) -> dict[str, Any]:
        """Query eBay Developer Analytics getRateLimits directly for Buy Browse quota."""
        fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        filtered_payload = await self._fetch_rate_limit_payload(filtered=True)
        parsed = parse_rate_limits_response(filtered_payload, fetched_at=fetched_at)
        if parsed:
            return parsed

        unfiltered_payload = await self._fetch_rate_limit_payload(filtered=False)
        parsed = parse_rate_limits_response(unfiltered_payload, fetched_at=fetched_at)
        if parsed:
            return parsed

        raise RuntimeError("eBay getRateLimits returned no rate limit records for Buy Browse API.")
