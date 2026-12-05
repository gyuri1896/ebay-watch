import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMarketplaceBatchChunks,
  buildMergedKeywordQuery,
  buildTypoAliasQuery,
  DAILY_API_LIMIT,
  deduplicateListings,
  diagnoseItemAgainstWatch,
  estimateDailyApiCalls,
  extractLegacyItemId,
  filterItemsForWatchLocallyWithReasons,
  formatAspectFilter,
  formatListingDate,
  formatPollCycleLog,
  formatWatchPollLog,
  getMarketplace,
  MARKETPLACES,
  parseTimeToMinutes,
  resolveCurrentSchedule,
  type AppSettingsInput,
  type ExcludedItemRecord,
  type InspectedListingItem,
  type ItemAuditEntry,
  type ItemAuditOutcome,
  type LogEntry,
  type LogLevel,
  type MatchSource,
  type PollScheduleProfile,
  type PreviewItem,
  type WatchConfig,
  type WatchItemDiagnosis,
} from './src/lib/ebayEngine.ts';
import { WatchDatabase, type WatchInput } from './server/db.ts';
import {
  EbayCredentialsMissingError,
  LiveEbayBrowseClient,
  type LiveSearchParams,
} from './server/ebayClient.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const POLL_INTERVAL_SECONDS = Math.max(5, Number(process.env.POLL_INTERVAL_SECONDS || 20));
const QUOTA_CHECK_INTERVAL_SECONDS = Math.max(
  60,
  Number(process.env.QUOTA_CHECK_INTERVAL_SECONDS || 3600)
);
const TOPIC_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_MARKETPLACES = new Set(MARKETPLACES.map((m) => m.id));
const ALLOWED_BUYING_OPTIONS = new Set(['FIXED_PRICE', 'AUCTION', 'BEST_OFFER']);

const db = new WatchDatabase();
const ebayClient = new LiveEbayBrowseClient();

const pollerState = {
  running: false,
  lastPollAt: null as string | null,
  lastError: null as string | null,
  lastPruneMs: 0,
  lastQuotaAttemptMs: 0,
  lastQuotaError: null as string | null,
  cycleCount: 0,
  lastIdleLoggedCycle: 0,
};

const MAX_LOG_ENTRIES = 300;
const logEntries: LogEntry[] = [];
let nextLogId = 1;

const MAX_AUDIT_ENTRIES = 500;
const itemAuditEntries: ItemAuditEntry[] = [];
let nextAuditId = 1;

function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function recordLog(level: LogLevel, source: string, message: string): void {
  logEntries.push({
    id: nextLogId++,
    timestamp: utcNowIso(),
    level,
    source,
    message: message.slice(0, 500),
  });
  if (logEntries.length > MAX_LOG_ENTRIES) {
    logEntries.splice(0, logEntries.length - MAX_LOG_ENTRIES);
  }
}

function recordItemAudit(input: {
  cycleNumber: number;
  source: 'poller' | 'preview';
  watchId: number | null;
  watchName: string;
  marketplaceId: string;
  item: PreviewItem;
  outcome: ItemAuditOutcome;
  matchSource: MatchSource | 'None';
  reason: string;
}): void {
  const itemId = String(input.item.itemId || '').trim();
  const legacyId = extractLegacyItemId(itemId);
  const now = utcNowIso();
  const reason = input.reason.slice(0, 320);

  // Deduplicate repeated identical decisions (e.g. unchanged "seen" or "excluded" across poll cycles)
  // by refreshing timestamp/cycle and moving to the tail so old alerted/excluded items aren't evicted.
  const existingIdx = itemAuditEntries.findIndex(
    (e) =>
      e.source === input.source &&
      e.watch_id === input.watchId &&
      e.item_id === itemId &&
      e.outcome === input.outcome &&
      e.reason === reason
  );
  if (existingIdx !== -1) {
    itemAuditEntries.splice(existingIdx, 1);
  }

  itemAuditEntries.push({
    id: nextAuditId++,
    timestamp: now,
    cycle_number: input.cycleNumber,
    source: input.source,
    watch_id: input.watchId,
    watch_name: input.watchName,
    marketplace_id: input.marketplaceId,
    item_id: itemId,
    legacy_item_id: legacyId,
    title: String(input.item.title || 'Untitled Listing').slice(0, 240),
    price: input.item.price,
    currency: String(input.item.currency || getMarketplace(input.marketplaceId).currency),
    buying_options: Array.isArray(input.item.buyingOptions) ? input.item.buyingOptions : [],
    condition: String(input.item.condition || ''),
    category_ids: Array.isArray(input.item.categoryIds) ? input.item.categoryIds : [],
    item_creation_date: String(input.item.itemCreationDate || ''),
    item_web_url: String(input.item.itemWebUrl || ''),
    outcome: input.outcome,
    match_source: input.matchSource,
    reason,
  });

  if (itemAuditEntries.length > MAX_AUDIT_ENTRIES) {
    itemAuditEntries.splice(0, itemAuditEntries.length - MAX_AUDIT_ENTRIES);
  }
}

function sanitizeHeader(value: string, maxLen = 240): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, maxLen);
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return sanitizeHeader(parsed.toString(), 1024);
    }
  } catch {
    return null;
  }
  return null;
}

function resolveNtfyBaseUrl(): string | null {
  const internal = (process.env.NTFY_INTERNAL_URL || '').trim();
  const base = (process.env.NTFY_BASE_URL || '').trim();
  const candidate = internal && internal !== 'http://ntfy:80' ? internal : base || internal;
  if (!candidate || candidate.includes('yourdomain.com')) return null;
  const validated = safeHttpUrl(candidate);
  return validated ? validated.replace(/\/+$/, '') : null;
}

async function sendNtfyAlert(params: {
  topic: string;
  title: string;
  body: string;
  clickUrl?: string;
  attachUrl?: string;
  priority?: number | string;
}): Promise<void> {
  if (!TOPIC_REGEX.test(params.topic)) {
    throw new Error('Invalid ntfy topic.');
  }
  const baseUrl = resolveNtfyBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'ntfy server URL is not configured. Set NTFY_BASE_URL (or NTFY_INTERNAL_URL) and NTFY_TOKEN in Settings → Secrets.'
    );
  }

  const parsedPrio = Number(params.priority ?? 4);
  const priority = Number.isFinite(parsedPrio) ? Math.min(5, Math.max(1, Math.round(parsedPrio))) : 4;

  const payload: Record<string, unknown> = {
    topic: params.topic,
    title: sanitizeHeader(params.title, 200),
    message: params.body,
    priority,
  };

  const safeClick = safeHttpUrl(params.clickUrl);
  if (safeClick) payload.click = safeClick;

  const safeAttach = safeHttpUrl(params.attachUrl);
  if (safeAttach) payload.attach = safeAttach;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const token = (process.env.NTFY_TOKEN || '').trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(`${baseUrl}/`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`ntfy returned HTTP ${resp.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
  }
}

function parsePriceField(val: unknown, label: string): number | null {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} must be a non-negative number.`);
  }
  return num;
}

function normalizeBuyingOptions(raw: unknown): string {
  if (raw === undefined || raw === null) return 'FIXED_PRICE';
  const list = Array.isArray(raw)
    ? raw.map(String)
    : String(raw)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  const cleaned: string[] = [];
  for (const item of list) {
    const up = item.toUpperCase();
    if (!ALLOWED_BUYING_OPTIONS.has(up)) {
      throw new Error(`Invalid buying option: ${item}`);
    }
    if (!cleaned.includes(up)) cleaned.push(up);
  }
  return cleaned.join(',');
}

function normalizeNumericIdList(raw: string, label: string, maxLen: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > maxLen) {
    throw new Error(`${label} must be at most ${maxLen} characters.`);
  }
  const parts = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      throw new Error(`${label} must be comma-separated numeric IDs.`);
    }
  }
  return parts.join(',');
}

function parseWatchPayload(body: Record<string, unknown>, requireSaveFields: boolean): WatchInput {
  const name = String(body.name ?? '').trim();
  const query = String(body.query ?? '').trim();
  const marketplaceId = String(body.marketplace_id ?? 'EBAY_GB').trim().toUpperCase();
  const categoryIds = normalizeNumericIdList(String(body.category_ids ?? ''), 'category_ids', 120);
  const minPrice = parsePriceField(body.min_price, 'min_price');
  const maxPrice = parsePriceField(body.max_price, 'max_price');
  const buyingOptions = normalizeBuyingOptions(body.buying_options);
  const conditionIds = normalizeNumericIdList(String(body.condition_ids ?? ''), 'condition_ids', 120);
  const enableTypoSearch = Boolean(body.enable_typo_search);
  const aliases = String(body.aliases ?? '').trim();
  const aspectFilter = String(body.aspect_filter ?? '').trim();
  const excludeKeywords = String(body.exclude_keywords ?? '').trim();
  const ntfyTopic = String(body.ntfy_topic ?? '').trim();
  const enabled = body.enabled === undefined ? true : Boolean(body.enabled);

  if (query.length > 250) {
    throw new Error('Search query must be at most 250 characters.');
  }
  if (buyingOptions.length > 80) {
    throw new Error('buying_options must be at most 80 characters.');
  }
  if (aliases.length > 500) {
    throw new Error('aliases must be at most 500 characters.');
  }
  if (aspectFilter.length > 500) {
    throw new Error('aspect_filter must be at most 500 characters.');
  }
  if (excludeKeywords.length > 500) {
    throw new Error('exclude_keywords must be at most 500 characters.');
  }
  if (!ALLOWED_MARKETPLACES.has(marketplaceId)) {
    throw new Error(`Unsupported marketplace_id: ${marketplaceId}`);
  }
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    throw new Error('min_price cannot exceed max_price.');
  }
  if (requireSaveFields) {
    if (!name || name.length > 120) {
      throw new Error('Watch Name is required (max 120 characters).');
    }
    if (!TOPIC_REGEX.test(ntfyTopic)) {
      throw new Error(
        'ntfy_topic must be 1-64 characters using only letters, numbers, hyphens, or underscores.'
      );
    }
  }
  const hasKeyword = Boolean(query || aliases);
  const hasAspect = Boolean(categoryIds && aspectFilter);
  if (!hasKeyword && !hasAspect) {
    throw new Error('Provide a search query, custom aliases, or both category_ids and aspect_filter.');
  }
  if (aspectFilter && !categoryIds) {
    throw new Error('aspect_filter requires category_ids.');
  }

  return {
    name,
    query,
    marketplace_id: marketplaceId,
    category_ids: categoryIds,
    min_price: minPrice,
    max_price: maxPrice,
    buying_options: buyingOptions,
    condition_ids: conditionIds,
    enable_typo_search: enableTypoSearch,
    aliases,
    aspect_filter: aspectFilter,
    exclude_keywords: excludeKeywords,
    ntfy_topic: ntfyTopic,
    enabled,
  };
}

function parseSettingsPayload(body: Record<string, unknown>): AppSettingsInput {
  const mergeNormalAndTypo =
    body.merge_normal_and_typo === undefined ? true : Boolean(body.merge_normal_and_typo);
  const autoPredictCategory =
    body.auto_predict_category === undefined ? true : Boolean(body.auto_predict_category);
  const batchSameMarketplace = Boolean(body.batch_same_marketplace);
  const rawAspect = Number(body.aspect_poll_every_n_cycles ?? 3);
  if (!Number.isFinite(rawAspect) || rawAspect < 1 || rawAspect > 20) {
    throw new Error('aspect_poll_every_n_cycles must be an integer between 1 and 20.');
  }
  const aspectPollEveryNCycles = Math.round(rawAspect);

  const scheduleTimezone = String(body.schedule_timezone ?? 'UTC').trim() || 'UTC';
  if (scheduleTimezone.length > 64) {
    throw new Error('Invalid schedule_timezone.');
  }

  const rawProfiles = body.profiles;
  if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) {
    throw new Error('At least one polling schedule time window is required.');
  }
  if (rawProfiles.length > 12) {
    throw new Error('You can configure at most 12 polling schedule time windows.');
  }

  const profiles: PollScheduleProfile[] = rawProfiles.map((raw, idx) => {
    const item = (raw || {}) as Record<string, unknown>;
    const name = String(item.name ?? '').trim();
    if (!name || name.length > 60) {
      throw new Error(`Time window #${idx + 1} requires a name (1-60 characters).`);
    }
    const startTime = String(item.start_time ?? '').trim();
    const endTime = String(item.end_time ?? '').trim();
    const startMin = parseTimeToMinutes(startTime);
    const endMin = parseTimeToMinutes(endTime);
    if (startMin === null || startMin >= 1440) {
      throw new Error(`Time window "${name}" has an invalid start_time (expected HH:MM, 00:00-23:59).`);
    }
    if (endMin === null) {
      throw new Error(`Time window "${name}" has an invalid end_time (expected HH:MM, 00:00-24:00).`);
    }
    const interval = Number(item.poll_interval_seconds);
    if (!Number.isFinite(interval) || interval < 10 || interval > 3600) {
      throw new Error(`Time window "${name}" poll_interval_seconds must be between 10 and 3600.`);
    }
    return {
      name,
      start_time: startTime,
      end_time: endTime,
      poll_interval_seconds: Math.round(interval),
      enabled: item.enabled === undefined ? true : Boolean(item.enabled),
      sort_order: idx,
    };
  });

  if (!profiles.some((p) => p.enabled)) {
    throw new Error('At least one polling schedule time window must be enabled.');
  }

  return {
    merge_normal_and_typo: mergeNormalAndTypo,
    auto_predict_category: autoPredictCategory,
    batch_same_marketplace: batchSameMarketplace,
    aspect_poll_every_n_cycles: aspectPollEveryNCycles,
    schedule_timezone: scheduleTimezone,
    profiles,
  };
}

interface SingleWatchPollMetrics {
  matched: number;
  excluded: number;
  newCount: number;
  alertsSent: number;
}

async function processWatchItems(params: {
  watch: WatchConfig;
  cycleNumber: number;
  items: PreviewItem[];
  excludedCount: number;
  excludedItems?: ExcludedItemRecord[];
  strategies: string[];
  durationMs: number;
}): Promise<SingleWatchPollMetrics> {
  const { watch, cycleNumber, items, excludedCount, excludedItems = [], strategies, durationMs } = params;
  const itemIds = items.map((i) => i.itemId).filter(Boolean);
  const mp = getMarketplace(watch.marketplace_id);
  const topItem = items[0];
  const topItemPrice =
    topItem && topItem.price !== null ? `${topItem.symbol || mp.symbol}${topItem.price}` : undefined;

  for (const ex of excludedItems) {
    recordItemAudit({
      cycleNumber,
      source: 'poller',
      watchId: watch.id,
      watchName: watch.name,
      marketplaceId: watch.marketplace_id,
      item: ex.item,
      outcome: 'excluded',
      matchSource: 'None',
      reason: ex.reason,
    });
  }

  if (!watch.seeded) {
    db.recordSeenItems(watch.id, itemIds);
    db.markWatchSeeded(watch.id);
    for (const item of items) {
      recordItemAudit({
        cycleNumber,
        source: 'poller',
        watchId: watch.id,
        watchName: watch.name,
        marketplaceId: watch.marketplace_id,
        item,
        outcome: 'seeded',
        matchSource: item.match_source,
        reason: 'Seeded silently on first poll (existing listing recorded in seen_items)',
      });
    }
    recordLog(
      'INFO',
      'poller',
      formatWatchPollLog({
        cycleNumber,
        watchId: watch.id,
        watchName: watch.name,
        marketplaceId: watch.marketplace_id,
        isSeed: true,
        matchedCount: itemIds.length,
        excludedCount,
        seenCount: 0,
        newCount: 0,
        strategies,
        durationMs,
        topItemTitle: topItem?.title,
        topItemPrice,
      })
    );
    console.info(
      JSON.stringify({
        event: 'watch_seeded',
        watch_id: watch.id,
        name: watch.name,
        seeded_items: itemIds.length,
        excluded: excludedCount,
        duration_ms: durationMs,
      })
    );
    return {
      matched: itemIds.length,
      excluded: excludedCount,
      newCount: 0,
      alertsSent: 0,
    };
  }

  const seenMap = db.getSeenItemMap(watch.id);
  const newItems: PreviewItem[] = [];
  for (const item of items) {
    if (!item.itemId) continue;
    const seenAt = seenMap.get(item.itemId);
    if (seenAt) {
      recordItemAudit({
        cycleNumber,
        source: 'poller',
        watchId: watch.id,
        watchName: watch.name,
        marketplaceId: watch.marketplace_id,
        item,
        outcome: 'seen',
        matchSource: item.match_source,
        reason: `Skipped: already in seen_items (first seen ${formatListingDate(seenAt) || seenAt})`,
      });
    } else {
      newItems.push(item);
    }
  }
  const seenCount = Math.max(0, items.length - newItems.length);

  recordLog(
    'INFO',
    'poller',
    formatWatchPollLog({
      cycleNumber,
      watchId: watch.id,
      watchName: watch.name,
      marketplaceId: watch.marketplace_id,
      isSeed: false,
      matchedCount: items.length,
      excludedCount,
      seenCount,
      newCount: newItems.length,
      strategies,
      durationMs,
      topItemTitle: topItem?.title,
      topItemPrice,
    })
  );

  if (newItems.length === 0) {
    return {
      matched: items.length,
      excluded: excludedCount,
      newCount: 0,
      alertsSent: 0,
    };
  }

  let alertsSent = 0;
  for (const item of newItems) {
    const priceLabel =
      item.price !== null ? `${item.symbol || mp.symbol}${item.price}` : 'Price N/A';
    const title = `[${item.match_source}] ${watch.name} - ${priceLabel}`;
    let opts = item.buyingOptions.join(', ') || 'Listing';
    if (typeof item.bidCount === 'number') {
      opts = `${opts} (${item.bidCount === 1 ? '1 bid' : `${item.bidCount} bids`})`;
    }
    const cond = item.condition ? ` | ${item.condition}` : '';
    const body = `${item.title}\n${opts}${cond} (${watch.marketplace_id})`;
    const shortTitle = item.title.length > 68 ? `${item.title.slice(0, 67)}…` : item.title;

    try {
      await sendNtfyAlert({
        topic: watch.ntfy_topic,
        title,
        body,
        clickUrl: item.itemWebUrl,
        attachUrl: item.thumbnail || undefined,
        priority: 4,
      });
      db.recordSeenItems(watch.id, [item.itemId]);
      alertsSent += 1;
      recordItemAudit({
        cycleNumber,
        source: 'poller',
        watchId: watch.id,
        watchName: watch.name,
        marketplaceId: watch.marketplace_id,
        item,
        outcome: 'alerted',
        matchSource: item.match_source,
        reason: `Alert pushed to ntfy/${watch.ntfy_topic} (${priceLabel})`,
      });
      recordLog(
        'INFO',
        'ntfy',
        `Alert sent -> ntfy/${watch.ntfy_topic} | [${item.match_source}] "${shortTitle}" (${priceLabel}, ${opts}${cond}, id=${item.itemId})`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pollerState.lastError = `ntfy delivery failed for '${watch.name}': ${msg}`;
      recordItemAudit({
        cycleNumber,
        source: 'poller',
        watchId: watch.id,
        watchName: watch.name,
        marketplaceId: watch.marketplace_id,
        item,
        outcome: 'alert_failed',
        matchSource: item.match_source,
        reason: `ntfy delivery failed (not marked seen): ${msg}`,
      });
      recordLog(
        'ERROR',
        'ntfy',
        `Delivery failed -> ntfy/${watch.ntfy_topic} for "${watch.name}" ("${shortTitle}", ${priceLabel}): ${msg}`
      );
      console.error(
        JSON.stringify({
          event: 'ntfy_delivery_error',
          watch_id: watch.id,
          item_id: item.itemId,
          error: msg,
        })
      );
    }
  }

  return {
    matched: items.length,
    excluded: excludedCount,
    newCount: newItems.length,
    alertsSent,
  };
}

async function pollSingleWatch(
  watch: WatchConfig,
  cycleNumber: number,
  includeAspect = true,
  mergeNormalAndTypo = true,
  autoPredictCategory = true
): Promise<SingleWatchPollMetrics> {
  const startedAt = Date.now();
  const pollLimit = !watch.seeded ? 50 : 20;
  const effectiveIncludeAspect = !watch.seeded || includeAspect;
  const result = await ebayClient.searchWatch(watch, pollLimit, {
    includeKeyword: true,
    includeAspect: effectiveIncludeAspect,
    mergeNormalAndTypo,
    autoPredictCategory,
  });
  const durationMs = Date.now() - startedAt;
  return processWatchItems({
    watch,
    cycleNumber,
    items: result.items,
    excludedCount: result.excluded_count,
    excludedItems: result.excluded_items,
    strategies: result.strategies_executed,
    durationMs,
  });
}

let activeQuotaRefresh: Promise<ReturnType<typeof db.recordQuotaSnapshot>> | null = null;

async function refreshQuotaFromEbay(): Promise<ReturnType<typeof db.recordQuotaSnapshot>> {
  if (activeQuotaRefresh) return activeQuotaRefresh;
  activeQuotaRefresh = (async () => {
    pollerState.lastQuotaAttemptMs = Date.now();
    try {
      const snapshot = await ebayClient.getRateLimits();
      const saved = db.recordQuotaSnapshot(snapshot);
      pollerState.lastQuotaError = null;
      const resetPart = saved.reset_at ? `, resets ${saved.reset_at}` : '';
      recordLog(
        'INFO',
        'quota',
        `Synced ${saved.api_name} quota: ${saved.used_count.toLocaleString()} / ${saved.daily_limit.toLocaleString()} used (${saved.remaining.toLocaleString()} remaining${resetPart})`
      );
      console.info(
        JSON.stringify({
          event: 'ebay_quota_synced',
          api_name: saved.api_name,
          used_count: saved.used_count,
          daily_limit: saved.daily_limit,
          remaining: saved.remaining,
          reset_at: saved.reset_at,
        })
      );
      return saved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pollerState.lastQuotaError = msg;
      recordLog('WARNING', 'quota', `Quota sync failed: ${msg}`);
      console.warn(JSON.stringify({ event: 'ebay_quota_sync_failed', error: msg }));
      throw err;
    } finally {
      activeQuotaRefresh = null;
    }
  })();
  return activeQuotaRefresh;
}

async function maybeSyncQuota(nowMs: number): Promise<void> {
  if (!ebayClient.isConfigured()) return;
  const intervalMs = QUOTA_CHECK_INTERVAL_SECONDS * 1000;
  if (pollerState.lastQuotaAttemptMs > 0 && nowMs - pollerState.lastQuotaAttemptMs < intervalMs) {
    return;
  }
  const latest = db.getLatestQuotaSnapshot();
  if (latest?.fetched_at) {
    const latestMs = Date.parse(latest.fetched_at);
    if (Number.isFinite(latestMs) && nowMs - latestMs < intervalMs) {
      pollerState.lastQuotaAttemptMs = latestMs;
      return;
    }
  }
  try {
    await refreshQuotaFromEbay();
  } catch {
    // Error is recorded in pollerState.lastQuotaError; keep poller running.
  }
}

async function runPollCycle(): Promise<number> {
  const cycleStartMs = Date.now();
  pollerState.cycleCount += 1;
  const cycleNumber = pollerState.cycleCount;

  const settings = db.getSettings();
  const activeSchedule = resolveCurrentSchedule(
    settings.profiles,
    settings.schedule_timezone,
    new Date(),
    POLL_INTERVAL_SECONDS
  );
  const currentIntervalSec = activeSchedule.intervalSeconds;
  const aspectEvery = Math.max(1, settings.aspect_poll_every_n_cycles);
  const runAspectThisCycle = cycleNumber === 1 || (cycleNumber - 1) % aspectEvery === 0;

  if (cycleStartMs - pollerState.lastPruneMs >= 3_600_000 || pollerState.lastPruneMs === 0) {
    const prunedSeen = db.pruneOldSeenItems(30);
    const prunedQuota = db.pruneOldQuotaSnapshots(30);
    if (prunedSeen > 0 || prunedQuota > 0) {
      recordLog(
        'INFO',
        'db',
        `Pruned 30d+ history: ${prunedSeen} seen_items, ${prunedQuota} quota snapshots`
      );
    }
    pollerState.lastPruneMs = cycleStartMs;
  }

  await maybeSyncQuota(cycleStartMs);

  const enabledWatches = db.listWatches(true);
  if (enabledWatches.length === 0) {
    pollerState.lastPollAt = utcNowIso();
    pollerState.lastError = null;
    if (
      pollerState.lastIdleLoggedCycle === 0 ||
      cycleNumber - pollerState.lastIdleLoggedCycle >= 15
    ) {
      pollerState.lastIdleLoggedCycle = cycleNumber;
      recordLog(
        'INFO',
        'poller',
        formatPollCycleLog({
          cycleNumber,
          watchesPolled: 0,
          totalMatched: 0,
          totalExcluded: 0,
          totalNew: 0,
          alertsSent: 0,
          errorsCount: 0,
          durationMs: Date.now() - cycleStartMs,
          pollIntervalSeconds: currentIntervalSec,
        })
      );
    }
    return currentIntervalSec;
  }

  pollerState.lastIdleLoggedCycle = 0;

  if (!ebayClient.isConfigured()) {
    pollerState.lastError =
      'EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are not configured in server environment.';
    recordLog('WARNING', 'poller', `Cycle #${cycleNumber} skipped: ${pollerState.lastError}`);
    return currentIntervalSec;
  }

  let cycleError: string | null = null;
  let totalMatched = 0;
  let totalExcluded = 0;
  let totalNew = 0;
  let alertsSent = 0;
  let errorsCount = 0;

  const accumulateSingle = async (watch: WatchConfig, includeAspect: boolean) => {
    try {
      const prevErr = pollerState.lastError;
      const metrics = await pollSingleWatch(
        watch,
        cycleNumber,
        includeAspect,
        settings.merge_normal_and_typo,
        settings.auto_predict_category
      );
      totalMatched += metrics.matched;
      totalExcluded += metrics.excluded;
      totalNew += metrics.newCount;
      alertsSent += metrics.alertsSent;
      if (pollerState.lastError && pollerState.lastError !== prevErr) {
        cycleError = pollerState.lastError;
        errorsCount += 1;
      }
    } catch (err) {
      errorsCount += 1;
      cycleError = `Cycle #${cycleNumber} watch #${watch.id} "${watch.name}" failed: ${
        err instanceof Error ? err.message : String(err)
      }`;
      recordLog('ERROR', 'poller', cycleError);
      console.error(
        JSON.stringify({ event: 'watch_poll_error', watch_id: watch.id, error: cycleError })
      );
    }
  };

  if (settings.batch_same_marketplace) {
    // 1. Seed unseeded watches individually so one noisy watch cannot starve another's seed list
    const unseeded = enabledWatches.filter((w) => !w.seeded);
    for (const watch of unseeded) {
      await accumulateSingle(watch, true);
    }

    // 2. Partition seeded watches into keyword-eligible vs aspect-only
    const seeded = enabledWatches.filter((w) => w.seeded);
    const seededKeywordRaw = seeded.filter((w) =>
      Boolean(buildMergedKeywordQuery(w.query, w.enable_typo_search, w.aliases))
    );
    const seededKeyword = settings.auto_predict_category
      ? await Promise.all(
          seededKeywordRaw.map(async (w) => {
            if (w.category_ids.trim() || !w.query.trim()) return w;
            const inferredCat = await ebayClient.resolveDominantCategoryId(w.marketplace_id, w.query);
            return inferredCat ? { ...w, category_ids: inferredCat } : w;
          })
        )
      : seededKeywordRaw;
    const seededAspectOnly = seeded.filter(
      (w) => !buildMergedKeywordQuery(w.query, w.enable_typo_search, w.aliases)
    );

    const chunks = buildMarketplaceBatchChunks(seededKeyword);
    for (const chunk of chunks) {
      if (chunk.watches.length < 2) {
        for (const watch of chunk.watches) {
          await accumulateSingle(watch, runAspectThisCycle);
        }
        continue;
      }

      try {
        const batchResult = await ebayClient.searchMarketplaceBatch(chunk);
        recordLog(
          'INFO',
          'poller',
          `Cycle #${cycleNumber} [BATCH] ${chunk.marketplace_id} (${chunk.watches.length} watches -> 1 API call): ${batchResult.items.length} fetched in ${batchResult.durationMs}ms`
        );

        for (const watch of chunk.watches) {
          try {
            const prevErr = pollerState.lastError;
            const localFiltered = filterItemsForWatchLocallyWithReasons(batchResult.items, watch);
            let combinedItems = localFiltered.kept;
            let excludedCount = localFiltered.excluded;
            const excludedItems: ExcludedItemRecord[] = [...localFiltered.excludedItems];
            const strategies: string[] = ['Batched'];

            const hasAspect = Boolean(formatAspectFilter(watch.category_ids, watch.aspect_filter));
            if (hasAspect && runAspectThisCycle) {
              const aspectRes = await ebayClient.searchWatch(watch, 20, {
                includeKeyword: false,
                includeAspect: true,
              });
              combinedItems = deduplicateListings([...combinedItems, ...aspectRes.items]);
              excludedCount += aspectRes.excluded_count;
              excludedItems.push(...aspectRes.excluded_items);
              strategies.push('Hidden/Aspect');
            }

            const metrics = await processWatchItems({
              watch,
              cycleNumber,
              items: combinedItems,
              excludedCount,
              excludedItems,
              strategies,
              durationMs: batchResult.durationMs,
            });
            totalMatched += metrics.matched;
            totalExcluded += metrics.excluded;
            totalNew += metrics.newCount;
            alertsSent += metrics.alertsSent;
            if (pollerState.lastError && pollerState.lastError !== prevErr) {
              cycleError = pollerState.lastError;
              errorsCount += 1;
            }
          } catch (err) {
            errorsCount += 1;
            cycleError = `Cycle #${cycleNumber} watch #${watch.id} "${watch.name}" failed: ${
              err instanceof Error ? err.message : String(err)
            }`;
            recordLog('ERROR', 'poller', cycleError);
          }
        }
      } catch (err) {
        errorsCount += 1;
        cycleError = `Cycle #${cycleNumber} [BATCH] ${chunk.marketplace_id} failed: ${
          err instanceof Error ? err.message : String(err)
        }`;
        recordLog('ERROR', 'poller', cycleError);
      }
    }

    for (const watch of seededAspectOnly) {
      if (!runAspectThisCycle) continue;
      await accumulateSingle(watch, true);
    }
  } else {
    for (const watch of enabledWatches) {
      const hasKeyword = Boolean(
        buildMergedKeywordQuery(watch.query, watch.enable_typo_search, watch.aliases)
      );
      if (!hasKeyword && watch.seeded && !runAspectThisCycle) {
        continue;
      }
      await accumulateSingle(watch, runAspectThisCycle);
    }
  }

  pollerState.lastPollAt = utcNowIso();
  pollerState.lastError = cycleError;
  recordLog(
    'INFO',
    'poller',
    formatPollCycleLog({
      cycleNumber,
      watchesPolled: enabledWatches.length,
      totalMatched,
      totalExcluded,
      totalNew,
      alertsSent,
      errorsCount,
      durationMs: Date.now() - cycleStartMs,
      pollIntervalSeconds: currentIntervalSec,
    })
  );
  return currentIntervalSec;
}

let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;
let pollLoopFn: (() => Promise<void>) | null = null;

function reschedulePollLoop(delayMs = 500): void {
  if (!pollerState.running || !pollLoopFn) return;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (!pollInFlight) {
    pollTimer = setTimeout(() => {
      void pollLoopFn?.();
    }, Math.max(100, delayMs));
  }
}

function startBackgroundPoller(): void {
  pollerState.running = true;
  const loop = async () => {
    if (pollInFlight) return;
    pollInFlight = true;
    const start = Date.now();
    let intervalSeconds = POLL_INTERVAL_SECONDS;
    try {
      intervalSeconds = await runPollCycle();
    } catch (err) {
      pollerState.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      pollInFlight = false;
      const elapsed = Date.now() - start;
      const delay = Math.max(1000, intervalSeconds * 1000 - elapsed);
      pollTimer = setTimeout(() => {
        void loop();
      }, delay);
    }
  };
  pollLoopFn = loop;
  void loop();
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  app.get('/healthz', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/marketplaces', (_req: Request, res: Response) => {
    res.json(MARKETPLACES);
  });

  app.get('/api/watches', (_req: Request, res: Response) => {
    res.json(db.listWatches());
  });

  app.post('/api/watches', (req: Request, res: Response) => {
    try {
      const data = parseWatchPayload((req.body || {}) as Record<string, unknown>, true);
      const created = db.createWatch(data);
      const mp = getMarketplace(created.marketplace_id);
      const priceHint =
        created.min_price !== null || created.max_price !== null
          ? `, price=${created.min_price !== null ? `${mp.symbol}${created.min_price}` : 'any'}..${created.max_price !== null ? `${mp.symbol}${created.max_price}` : 'any'}`
          : '';
      recordLog(
        'INFO',
        'watches',
        `Created watch #${created.id} "${created.name}" (${created.marketplace_id}, q="${created.query || created.aspect_filter}", topic=ntfy/${created.ntfy_topic}${priceHint})`
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(422).json({ detail: err instanceof Error ? err.message : 'Invalid watch payload.' });
    }
  });

  app.put('/api/watches/:id', (req: Request, res: Response) => {
    const watchId = Number(req.params.id);
    if (!Number.isInteger(watchId) || watchId <= 0) {
      res.status(400).json({ detail: 'Invalid watch ID.' });
      return;
    }

    const existing = db.getWatch(watchId);
    if (!existing) {
      res.status(404).json({ detail: 'Watch not found.' });
      return;
    }

    try {
      const body = (req.body || {}) as Record<string, unknown>;
      // Allow partial toggle updates (e.g. { enabled: false }) as well as full form updates
      const keys = Object.keys(body);
      if (keys.length === 1 && keys[0] === 'enabled') {
        const nextEnabled = Boolean(body.enabled);
        const updated = db.updateWatch(watchId, { enabled: nextEnabled });
        recordLog(
          'INFO',
          'watches',
          `${nextEnabled ? 'Resumed' : 'Paused'} watch #${watchId} "${existing.name}"`
        );
        res.json(updated);
        return;
      }

      const mergedRaw: Record<string, unknown> = {
        ...existing,
        ...body,
      };
      const parsed = parseWatchPayload(mergedRaw, true);
      const updated = db.updateWatch(watchId, parsed);
      recordLog(
        'INFO',
        'watches',
        `Updated watch #${watchId} "${updated?.name ?? existing.name}" (${parsed.marketplace_id}, q="${parsed.query || parsed.aspect_filter}", topic=ntfy/${parsed.ntfy_topic})`
      );
      res.json(updated);
    } catch (err) {
      res.status(422).json({ detail: err instanceof Error ? err.message : 'Invalid update payload.' });
    }
  });

  app.delete('/api/watches/:id', (req: Request, res: Response) => {
    const watchId = Number(req.params.id);
    if (!Number.isInteger(watchId) || watchId <= 0) {
      res.status(400).json({ detail: 'Invalid watch ID.' });
      return;
    }
    const existing = db.getWatch(watchId);
    const deleted = db.deleteWatch(watchId);
    if (!deleted) {
      res.status(404).json({ detail: 'Watch not found.' });
      return;
    }
    recordLog(
      'INFO',
      'watches',
      `Deleted watch #${watchId}${existing ? ` "${existing.name}"` : ''}`
    );
    res.status(204).end();
  });

  app.post('/api/preview', async (req: Request, res: Response) => {
    let params: LiveSearchParams;
    try {
      const parsed = parseWatchPayload((req.body || {}) as Record<string, unknown>, false);
      params = {
        query: parsed.query ?? '',
        marketplace_id: parsed.marketplace_id ?? 'EBAY_GB',
        category_ids: parsed.category_ids ?? '',
        min_price: parsed.min_price ?? null,
        max_price: parsed.max_price ?? null,
        buying_options: parsed.buying_options ?? '',
        condition_ids: parsed.condition_ids ?? '',
        enable_typo_search: Boolean(parsed.enable_typo_search),
        aliases: parsed.aliases ?? '',
        aspect_filter: parsed.aspect_filter ?? '',
        exclude_keywords: parsed.exclude_keywords ?? '',
      };
    } catch (err) {
      res.status(422).json({ detail: err instanceof Error ? err.message : 'Invalid preview payload.' });
      return;
    }

    const startedAt = Date.now();
    try {
      const settings = db.getSettings();
      const result = await ebayClient.searchWatch(params, 10, {
        mergeNormalAndTypo: settings.merge_normal_and_typo,
        autoPredictCategory: settings.auto_predict_category,
      });
      const elapsedMs = Date.now() - startedAt;
      const strat = result.strategies_executed.join('+') || 'Normal';
      const previewLabel = params.query || params.aspect_filter || 'Preview';
      for (const ex of result.excluded_items) {
        recordItemAudit({
          cycleNumber: 0,
          source: 'preview',
          watchId: null,
          watchName: `Preview: ${previewLabel}`,
          marketplaceId: params.marketplace_id,
          item: ex.item,
          outcome: 'excluded',
          matchSource: 'None',
          reason: ex.reason,
        });
      }
      for (const item of result.items) {
        recordItemAudit({
          cycleNumber: 0,
          source: 'preview',
          watchId: null,
          watchName: `Preview: ${previewLabel}`,
          marketplaceId: params.marketplace_id,
          item,
          outcome: 'preview_shown',
          matchSource: item.match_source,
          reason: `Matched in Live Search Preview (${item.match_source})`,
        });
      }
      recordLog(
        'INFO',
        'preview',
        `Preview "${params.query || params.aspect_filter}" (${params.marketplace_id}): ${result.items.length} shown (${result.excluded_count} excluded) via ${strat} in ${elapsedMs}ms`
      );
      const { excluded_items: _internalExcluded, ...publicPreview } = result;
      res.json(publicPreview);
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : 'Live eBay Browse API preview failed.';
      recordLog(
        'ERROR',
        'preview',
        `Preview "${params.query || params.aspect_filter}" (${params.marketplace_id}) failed in ${elapsedMs}ms: ${msg}`
      );
      if (err instanceof EbayCredentialsMissingError) {
        res.status(503).json({ detail: err.message });
        return;
      }
      res.status(502).json({ detail: msg });
    }
  });

  app.post('/api/test-notify', async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const topic = String(body.ntfy_topic ?? '').trim();
    const watchName = String(body.watch_name ?? 'eBay Monitor').trim() || 'eBay Monitor';

    if (!TOPIC_REGEX.test(topic)) {
      res.status(422).json({
        detail: 'ntfy_topic must be 1-64 characters using only letters, numbers, hyphens, or underscores.',
      });
      return;
    }

    try {
      await sendNtfyAlert({
        topic,
        title: `[Test] ${watchName} - £0.00 Push Active`,
        body: `Live UTF-8 notifications to topic '${topic}' are active.`,
        clickUrl: 'https://www.ebay.co.uk',
        priority: 4,
      });
      recordLog('INFO', 'ntfy', `Test push sent -> ntfy/${topic} for "${watchName}"`);
      res.json({ status: 'sent', topic });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to deliver ntfy push notification.';
      recordLog('ERROR', 'ntfy', `Test push failed -> ntfy/${topic} for "${watchName}": ${msg}`);
      res.status(502).json({ detail: msg });
    }
  });

  app.post('/api/quota/refresh', async (_req: Request, res: Response) => {
    try {
      const snapshot = await refreshQuotaFromEbay();
      res.json(snapshot);
    } catch (err) {
      if (err instanceof EbayCredentialsMissingError) {
        res.status(503).json({ detail: err.message });
        return;
      }
      res.status(502).json({
        detail: err instanceof Error ? err.message : 'Failed to fetch eBay API rate limits.',
      });
    }
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    const settings = db.getSettings();
    const active = resolveCurrentSchedule(
      settings.profiles,
      settings.schedule_timezone,
      new Date(),
      POLL_INTERVAL_SECONDS
    );
    res.json({
      ...settings,
      active_profile_name: active.profileName,
      active_poll_interval_seconds: active.intervalSeconds,
    });
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    try {
      const parsed = parseSettingsPayload((req.body || {}) as Record<string, unknown>);
      const saved = db.saveSettings(parsed);
      const active = resolveCurrentSchedule(
        saved.profiles,
        saved.schedule_timezone,
        new Date(),
        POLL_INTERVAL_SECONDS
      );
      recordLog(
        'INFO',
        'settings',
        `Settings saved: merge_normal_typo=${saved.merge_normal_and_typo ? 'ON' : 'OFF'}, auto_predict_cat=${saved.auto_predict_category ? 'ON' : 'OFF'}, batching=${saved.batch_same_marketplace ? 'ON' : 'OFF'}, aspect_every=${saved.aspect_poll_every_n_cycles}x, tz=${saved.schedule_timezone}, windows=${saved.profiles.length} (active: "${active.profileName}" @ ${active.intervalSeconds}s)`
      );
      reschedulePollLoop(400);
      res.json({
        ...saved,
        active_profile_name: active.profileName,
        active_poll_interval_seconds: active.intervalSeconds,
      });
    } catch (err) {
      res.status(422).json({
        detail: err instanceof Error ? err.message : 'Invalid settings payload.',
      });
    }
  });

  app.get('/api/status', (_req: Request, res: Response) => {
    const watches = db.listWatches();
    const settings = db.getSettings();
    const active = resolveCurrentSchedule(
      settings.profiles,
      settings.schedule_timezone,
      new Date(),
      POLL_INTERVAL_SECONDS
    );
    const activeCount = watches.filter((w) => w.enabled).length;
    const latestQuota = db.getLatestQuotaSnapshot();
    const apiCalls24h = latestQuota ? latestQuota.used_count : ebayClient.getApiCalls24h();
    const apiDailyLimit = latestQuota ? latestQuota.daily_limit : DAILY_API_LIMIT;
    res.json({
      poller_running: pollerState.running,
      poll_interval_seconds: active.intervalSeconds,
      active_profile_name: active.profileName,
      merge_normal_and_typo: settings.merge_normal_and_typo,
      auto_predict_category: settings.auto_predict_category,
      batch_same_marketplace: settings.batch_same_marketplace,
      aspect_poll_every_n_cycles: settings.aspect_poll_every_n_cycles,
      quota_check_interval_seconds: QUOTA_CHECK_INTERVAL_SECONDS,
      active_watches: activeCount,
      total_watches: watches.length,
      last_poll_at: pollerState.lastPollAt,
      api_calls_24h: apiCalls24h,
      api_daily_limit: apiDailyLimit,
      api_remaining: latestQuota ? latestQuota.remaining : null,
      api_quota_reset_at: latestQuota ? latestQuota.reset_at : null,
      api_quota_fetched_at: latestQuota ? latestQuota.fetched_at : null,
      api_quota_source: latestQuota ? 'ebay_api' : 'local_fallback',
      api_quota_error: pollerState.lastQuotaError,
      estimated_daily_calls: estimateDailyApiCalls(watches, active.intervalSeconds, {
        mergeNormalAndTypo: settings.merge_normal_and_typo,
        batchSameMarketplace: settings.batch_same_marketplace,
        aspectPollEveryNCycles: settings.aspect_poll_every_n_cycles,
        scheduleProfiles: settings.profiles,
      }),
      last_error: pollerState.lastError,
      ebay_configured: ebayClient.isConfigured(),
      ntfy_configured: Boolean(resolveNtfyBaseUrl()),
    });
  });

  app.get('/api/logs', (req: Request, res: Response) => {
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(MAX_LOG_ENTRIES, Math.floor(rawLimit)))
      : 100;
    const rawLevel = String(req.query.level ?? 'ALL').toUpperCase();
    const filtered =
      rawLevel === 'INFO' || rawLevel === 'WARNING' || rawLevel === 'ERROR'
        ? logEntries.filter((entry) => entry.level === rawLevel)
        : logEntries;
    const newestFirst = filtered.slice(-limit).reverse();
    res.json({
      entries: newestFirst,
      total: logEntries.length,
      max_entries: MAX_LOG_ENTRIES,
    });
  });

  app.delete('/api/logs', (_req: Request, res: Response) => {
    logEntries.length = 0;
    res.status(204).end();
  });

  app.get('/api/troubleshoot/audit', (req: Request, res: Response) => {
    const rawQ = String(req.query.q ?? '').trim().toLowerCase();
    const extractedQ = extractLegacyItemId(rawQ);
    const rawWatchId = req.query.watch_id ? Number(req.query.watch_id) : null;
    const rawOutcome = String(req.query.outcome ?? 'all').trim().toLowerCase();
    const rawLimit = Number(req.query.limit ?? 150);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(MAX_AUDIT_ENTRIES, Math.floor(rawLimit)))
      : 150;

    let filtered = itemAuditEntries;
    if (rawWatchId !== null && Number.isInteger(rawWatchId) && rawWatchId > 0) {
      filtered = filtered.filter((e) => e.watch_id === rawWatchId);
    }
    if (
      rawOutcome === 'excluded' ||
      rawOutcome === 'alerted' ||
      rawOutcome === 'seen' ||
      rawOutcome === 'seeded' ||
      rawOutcome === 'preview_shown' ||
      rawOutcome === 'alert_failed'
    ) {
      filtered = filtered.filter((e) => e.outcome === rawOutcome);
    }
    if (rawQ) {
      filtered = filtered.filter((e) => {
        const haystack = [
          e.legacy_item_id,
          e.item_id,
          e.title,
          e.reason,
          e.watch_name,
          e.marketplace_id,
          e.category_ids.join(','),
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(rawQ) || (extractedQ ? haystack.includes(extractedQ) : false);
      });
    }

    const newestFirst = filtered.slice(-limit).reverse();
    res.json({
      entries: newestFirst,
      total: itemAuditEntries.length,
      filtered_total: filtered.length,
      max_entries: MAX_AUDIT_ENTRIES,
    });
  });

  app.delete('/api/troubleshoot/audit', (_req: Request, res: Response) => {
    itemAuditEntries.length = 0;
    res.status(204).end();
  });

  app.post('/api/troubleshoot/inspect-item', async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawInput = String(body.item_input ?? '').trim();
    const watchIdRaw = body.watch_id !== undefined && body.watch_id !== null && body.watch_id !== ''
      ? Number(body.watch_id)
      : null;

    const legacyItemId = extractLegacyItemId(rawInput);
    const isRestful = /^v\d+\|\d+\|\d+$/i.test(rawInput);
    const restfulItemId = isRestful ? rawInput : legacyItemId ? `v1|${legacyItemId}|0` : '';

    if (!legacyItemId && !isRestful) {
      res.status(422).json({
        detail: 'Enter a valid eBay item number (e.g. 820436520873), REST itemId (v1|820436520873|0), or eBay listing URL.',
      });
      return;
    }

    const allWatches = db.listWatches();
    const targetWatches =
      watchIdRaw !== null && Number.isInteger(watchIdRaw) && watchIdRaw > 0
        ? allWatches.filter((w) => w.id === watchIdRaw)
        : allWatches;

    if (watchIdRaw !== null && targetWatches.length === 0) {
      res.status(404).json({ detail: 'Selected watch not found.' });
      return;
    }

    const settings = db.getSettings();
    const primaryMarketplace = targetWatches[0]?.marketplace_id || 'EBAY_GB';

    let item: InspectedListingItem | null = null;
    let lookupStatus: 'found' | 'not_found' | 'unconfigured' | 'error' = 'unconfigured';
    let lookupError: string | null = null;

    if (!ebayClient.isConfigured()) {
      lookupStatus = 'unconfigured';
      lookupError =
        'EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are not configured on this server. Showing local SQLite seen_items and audit log matches only.';
    } else {
      try {
        item = await ebayClient.getItemById(primaryMarketplace, isRestful ? rawInput : legacyItemId);
        if (item) {
          lookupStatus = 'found';
        } else {
          lookupStatus = 'not_found';
          lookupError = `eBay Browse API returned 404 for item ${legacyItemId || rawInput} on ${primaryMarketplace} (listing may have ended, sold, or belong to another marketplace).`;
        }
      } catch (err) {
        lookupStatus = 'error';
        lookupError = err instanceof Error ? err.message : String(err);
      }
    }

    const watchDiagnoses: WatchItemDiagnosis[] = [];
    for (const w of targetWatches) {
      const seenRecord = db.findSeenItem(w.id, item?.itemId || restfulItemId || rawInput, legacyItemId);
      let inferredCat = '';
      if (
        settings.auto_predict_category &&
        !w.category_ids.trim() &&
        w.query.trim() &&
        buildTypoAliasQuery(w.query, w.enable_typo_search, w.aliases) &&
        ebayClient.isConfigured()
      ) {
        inferredCat = await ebayClient.resolveDominantCategoryId(w.marketplace_id, w.query);
      }
      watchDiagnoses.push(
        diagnoseItemAgainstWatch(item, w, {
          seenAt: seenRecord?.seen_at ?? null,
          inferredCategoryId: inferredCat,
          autoPredictCategory: settings.auto_predict_category,
        })
      );
    }

    const auditMatches = itemAuditEntries
      .filter((e) => {
        if (watchIdRaw !== null && e.watch_id !== watchIdRaw) return false;
        return (
          (legacyItemId && (e.legacy_item_id === legacyItemId || e.item_id.includes(legacyItemId))) ||
          (restfulItemId && e.item_id === restfulItemId)
        );
      })
      .slice(-50)
      .reverse();

    res.json({
      query_input: rawInput,
      legacy_item_id: item?.legacyItemId || legacyItemId,
      restful_item_id: item?.itemId || restfulItemId,
      ebay_lookup_status: lookupStatus,
      ebay_lookup_error: lookupError,
      item,
      watch_diagnoses: watchDiagnoses,
      audit_matches: auditMatches,
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  recordLog(
    'INFO',
    'server',
    `Poller started (poll=${POLL_INTERVAL_SECONDS}s, quota_check=${QUOTA_CHECK_INTERVAL_SECONDS}s)`
  );
  startBackgroundPoller();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.info(
      JSON.stringify({
        event: 'server_started',
        port: PORT,
        ebay_configured: ebayClient.isConfigured(),
        ntfy_configured: Boolean(resolveNtfyBaseUrl()),
        poll_interval_seconds: POLL_INTERVAL_SECONDS,
      })
    );
  });

  const shutdown = () => {
    if (pollTimer) clearTimeout(pollTimer);
    pollerState.running = false;
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
