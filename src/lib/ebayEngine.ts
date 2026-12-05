export interface Marketplace {
  id: string;
  label: string;
  shortLabel: string;
  currency: string;
  symbol: string;
  domain: string;
}

export const MARKETPLACES: Marketplace[] = [
  { id: 'EBAY_GB', label: 'United Kingdom (eBay.co.uk)', shortLabel: 'UK', currency: 'GBP', symbol: '£', domain: 'ebay.co.uk' },
  { id: 'EBAY_US', label: 'United States (eBay.com)', shortLabel: 'US', currency: 'USD', symbol: '$', domain: 'ebay.com' },
  { id: 'EBAY_DE', label: 'Germany (eBay.de)', shortLabel: 'DE', currency: 'EUR', symbol: '€', domain: 'ebay.de' },
  { id: 'EBAY_FR', label: 'France (eBay.fr)', shortLabel: 'FR', currency: 'EUR', symbol: '€', domain: 'ebay.fr' },
  { id: 'EBAY_IT', label: 'Italy (eBay.it)', shortLabel: 'IT', currency: 'EUR', symbol: '€', domain: 'ebay.it' },
  { id: 'EBAY_ES', label: 'Spain (eBay.es)', shortLabel: 'ES', currency: 'EUR', symbol: '€', domain: 'ebay.es' },
  { id: 'EBAY_AU', label: 'Australia (eBay.com.au)', shortLabel: 'AU', currency: 'AUD', symbol: 'A$', domain: 'ebay.com.au' },
  { id: 'EBAY_CA', label: 'Canada (eBay.ca)', shortLabel: 'CA', currency: 'CAD', symbol: 'C$', domain: 'ebay.ca' },
];

export const DAILY_API_LIMIT = 5000;

export type MatchSource = 'Normal' | 'Typo/Alias' | 'Hidden/Aspect';

export interface WatchConfig {
  id: number;
  name: string;
  query: string;
  marketplace_id: string;
  category_ids: string;
  min_price: number | null;
  max_price: number | null;
  buying_options: string;
  condition_ids: string;
  enable_typo_search: boolean;
  aliases: string;
  aspect_filter: string;
  exclude_keywords: string;
  ntfy_topic: string;
  enabled: boolean;
  seeded: boolean;
  created_at: string;
}

export interface WatchDraft {
  name: string;
  query: string;
  marketplace_id: string;
  category_ids: string;
  min_price: string;
  max_price: string;
  buying_options: string[];
  condition_ids: string;
  enable_typo_search: boolean;
  aliases: string;
  aspect_filter: string;
  exclude_keywords: string;
  ntfy_topic: string;
}

export interface PreviewItem {
  itemId: string;
  title: string;
  price: number | null;
  currency: string;
  symbol: string;
  buyingOptions: string[];
  bidCount?: number;
  condition: string;
  conditionId?: string;
  categoryIds?: string[];
  thumbnail: string;
  itemWebUrl: string;
  itemCreationDate: string;
  match_source: MatchSource;
}

export interface PreviewResponse {
  items: PreviewItem[];
  generated_typo_query: string;
  formatted_aspect_filter: string;
  browse_filter: string;
  inferred_category_id?: string;
  strategies_executed: MatchSource[];
  excluded_count: number;
  api_calls_used: number;
}

export interface ApiQuotaSnapshot {
  id?: number;
  api_name: string;
  used_count: number;
  daily_limit: number;
  remaining: number;
  reset_at: string;
  time_window_seconds: number;
  fetched_at: string;
}

export interface PollScheduleProfile {
  id?: number;
  name: string;
  start_time: string;
  end_time: string;
  poll_interval_seconds: number;
  enabled: boolean;
  sort_order?: number;
}

export interface AppSettings {
  merge_normal_and_typo: boolean;
  auto_predict_category: boolean;
  batch_same_marketplace: boolean;
  aspect_poll_every_n_cycles: number;
  schedule_timezone: string;
  updated_at: string;
  profiles: PollScheduleProfile[];
  active_profile_name?: string;
  active_poll_interval_seconds?: number;
}

export interface AppSettingsInput {
  merge_normal_and_typo: boolean;
  auto_predict_category?: boolean;
  batch_same_marketplace: boolean;
  aspect_poll_every_n_cycles: number;
  schedule_timezone: string;
  profiles: PollScheduleProfile[];
}

export const SCHEDULE_TIMEZONES: string[] = [
  'UTC',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Rome',
  'Europe/Madrid',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Australia/Sydney',
];

export const DEFAULT_POLL_PROFILES: PollScheduleProfile[] = [
  {
    name: 'All Day (Default)',
    start_time: '00:00',
    end_time: '24:00',
    poll_interval_seconds: 60,
    enabled: true,
    sort_order: 0,
  },
];

export interface ServerStatus {
  poller_running: boolean;
  poll_interval_seconds: number;
  active_profile_name?: string;
  merge_normal_and_typo?: boolean;
  auto_predict_category?: boolean;
  batch_same_marketplace?: boolean;
  aspect_poll_every_n_cycles?: number;
  quota_check_interval_seconds: number;
  active_watches: number;
  total_watches: number;
  last_poll_at: string | null;
  api_calls_24h: number;
  api_daily_limit: number;
  api_remaining: number | null;
  api_quota_reset_at: string | null;
  api_quota_fetched_at: string | null;
  api_quota_source: 'ebay_api' | 'local_fallback';
  api_quota_error: string | null;
  estimated_daily_calls: number;
  last_error: string | null;
  ebay_configured: boolean;
  ntfy_configured: boolean;
}

export type LogLevel = 'INFO' | 'WARNING' | 'ERROR';

export interface LogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  source: string;
  message: string;
}

export interface LogsResponse {
  entries: LogEntry[];
  total: number;
  max_entries: number;
}

const OCR_SWAPS: Record<string, string> = {
  '0': 'O',
  O: '0',
  '1': 'I',
  '5': 'S',
};

const TOPIC_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export function getMarketplace(id: string): Marketplace {
  return MARKETPLACES.find((m) => m.id === id) ?? MARKETPLACES[0];
}

function normalizeWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export function parseCsvTerms(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function generateTypoVariants(query: string, maxVariants = 12): string[] {
  const cleaned = normalizeWhitespace(query);
  if (!cleaned) return [];

  const seen = new Set<string>([cleaned.toLowerCase()]);
  const variants: string[] = [];

  const add = (candidate: string) => {
    const c = normalizeWhitespace(candidate);
    const key = c.toLowerCase();
    if (!c || c.length < 2 || seen.has(key)) return;
    seen.add(key);
    variants.push(c);
  };

  const tokens = cleaned.split(' ');
  const replaceToken = (idx: number, nextTok: string): string =>
    tokens.map((t, i) => (i === idx ? nextTok : t)).join(' ');

  if (tokens.length >= 2) {
    // 1. Concatenation / hyphenation variants (e.g., "RTX 3090" -> "RTX3090", "RTX-3090")
    add(tokens.join(''));
    add(tokens.join('-'));

    // 2. Anchored OCR swaps on numeric/model tokens (e.g., "RTX 309O", "RTX309O")
    tokens.forEach((tok, idx) => {
      if (tok.length >= 3 && /\d/.test(tok)) {
        for (let i = tok.length - 1; i >= 0; i--) {
          const ch = tok[i];
          if (OCR_SWAPS[ch]) {
            const swapped = tok.slice(0, i) + OCR_SWAPS[ch] + tok.slice(i + 1);
            add(replaceToken(idx, swapped));
            add(tokens.map((t, j) => (j === idx ? swapped : t)).join(''));
            break;
          }
        }
      }
    });

    // 3. Anchored adjacent character transpositions (e.g., "TRX 3090", "RXT 3090", "RTX 3009")
    // Never emit bare single-token transpositions like "TRX" or "0390" on multi-word queries.
    tokens.forEach((tok, idx) => {
      if (tok.length >= 3) {
        if (tok[0].toLowerCase() !== tok[1].toLowerCase()) {
          const swappedStart = tok[1] + tok[0] + tok.slice(2);
          add(replaceToken(idx, swappedStart));
        }
        const n = tok.length;
        if (tok[n - 2].toLowerCase() !== tok[n - 1].toLowerCase()) {
          const swappedEnd = tok.slice(0, n - 2) + tok[n - 1] + tok[n - 2];
          add(replaceToken(idx, swappedEnd));
        }
      }
    });

    // 4. Anchored missing-character typo on longer alpha words (>= 5 chars)
    tokens.forEach((tok, idx) => {
      if (tok.length >= 5 && /^[A-Za-z]+$/.test(tok)) {
        const mid = Math.floor(tok.length / 2);
        add(replaceToken(idx, tok.slice(0, mid) + tok.slice(mid + 1)));
      }
    });
  } else {
    // Single-token query (e.g. "RTX3090")
    const splitBoundary = cleaned
      .replace(/([A-Za-z])(\d)/g, '$1 $2')
      .replace(/(\d)([A-Za-z])/g, '$1 $2');
    if (splitBoundary !== cleaned) {
      add(splitBoundary);
      add(splitBoundary.replace(/\s+/g, '-'));
    }

    if (cleaned.length >= 3 && /\d/.test(cleaned)) {
      for (let i = cleaned.length - 1; i >= 0; i--) {
        const ch = cleaned[i];
        if (OCR_SWAPS[ch]) {
          add(cleaned.slice(0, i) + OCR_SWAPS[ch] + cleaned.slice(i + 1));
          break;
        }
      }
    }

    if (cleaned.length >= 4) {
      if (cleaned[0].toLowerCase() !== cleaned[1].toLowerCase()) {
        add(cleaned[1] + cleaned[0] + cleaned.slice(2));
      }
      const n = cleaned.length;
      if (cleaned[n - 2].toLowerCase() !== cleaned[n - 1].toLowerCase()) {
        add(cleaned.slice(0, n - 2) + cleaned[n - 1] + cleaned[n - 2]);
      }
    }

    if (cleaned.length >= 5 && /^[A-Za-z]+$/.test(cleaned)) {
      const mid = Math.floor(cleaned.length / 2);
      add(cleaned.slice(0, mid) + cleaned.slice(mid + 1));
    }
  }

  return variants.slice(0, maxVariants);
}

function formatOrTerm(term: string): string {
  const cleaned = normalizeWhitespace(term).replace(/"/g, '');
  return cleaned.includes(' ') ? `"${cleaned}"` : cleaned;
}

export function buildTypoAliasQuery(
  query: string,
  enableTypoSearch: boolean,
  aliases = ''
): string {
  const terms: string[] = [];
  const seen = new Set<string>();

  const push = (term: string) => {
    const c = normalizeWhitespace(term);
    const key = c.toLowerCase();
    if (c && !seen.has(key)) {
      seen.add(key);
      terms.push(c);
    }
  };

  if (enableTypoSearch && query.trim()) {
    for (const v of generateTypoVariants(query)) {
      push(v);
    }
  }

  for (const alias of parseCsvTerms(aliases)) {
    push(alias);
  }

  if (terms.length === 0) return '';
  const formatted = terms.slice(0, 20).map(formatOrTerm);
  if (formatted.length === 1) return formatted[0];
  return `(${formatted.join(',')})`;
}

/**
 * Option 1: Build a single merged eBay OR-query combining the primary query,
 * auto-generated typo variants, and custom aliases into 1 Browse API call.
 */
export function collectWatchKeywordTerms(
  query: string,
  enableTypoSearch: boolean,
  aliases = '',
  maxTerms = 18
): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();

  const push = (term: string) => {
    const c = normalizeWhitespace(term);
    const key = c.toLowerCase();
    if (c && !seen.has(key)) {
      seen.add(key);
      terms.push(c);
    }
  };

  const cleanedQuery = normalizeWhitespace(query);
  if (cleanedQuery) {
    push(cleanedQuery);
  }

  if (enableTypoSearch && cleanedQuery) {
    for (const v of generateTypoVariants(cleanedQuery)) {
      push(v);
    }
  }

  for (const alias of parseCsvTerms(aliases)) {
    push(alias);
  }

  return terms.slice(0, maxTerms);
}

export function buildMergedKeywordQuery(
  query: string,
  enableTypoSearch: boolean,
  aliases = ''
): string {
  const terms = collectWatchKeywordTerms(query, enableTypoSearch, aliases, 18);
  if (terms.length === 0) return '';
  const formatted = terms.map(formatOrTerm);
  if (formatted.length === 1) return formatted[0];
  return `(${formatted.join(',')})`;
}

export function formatCombinedOrTerms(terms: string[]): string {
  const seen = new Set<string>();
  const formatted: string[] = [];
  for (const raw of terms) {
    const clean = normalizeWhitespace(raw);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    formatted.push(formatOrTerm(clean));
  }
  if (formatted.length === 0) return '';
  if (formatted.length === 1) return formatted[0];
  return `(${formatted.join(',')})`;
}

export function buildBrowseFilter(params: {
  marketplace_id: string;
  min_price: number | null;
  max_price: number | null;
  buying_options: string;
  condition_ids: string;
}): string {
  const parts: string[] = [];
  const mp = getMarketplace(params.marketplace_id);

  if (params.min_price !== null || params.max_price !== null) {
    const low = params.min_price === null ? '' : String(params.min_price);
    const high = params.max_price === null ? '' : String(params.max_price);
    parts.push(`price:[${low}..${high}]`);
    parts.push(`priceCurrency:${mp.currency}`);
  }

  const allowedOpts = new Set(['FIXED_PRICE', 'AUCTION', 'BEST_OFFER']);
  const opts = parseCsvTerms(params.buying_options)
    .map((o) => o.toUpperCase())
    .filter((o) => allowedOpts.has(o));
  if (opts.length > 0) {
    parts.push(`buyingOptions:{${opts.join('|')}}`);
  }

  const conds = parseCsvTerms(params.condition_ids).filter((c) => /^\d+$/.test(c));
  if (conds.length > 0) {
    parts.push(`conditionIds:{${conds.join('|')}}`);
  }

  return parts.join(',');
}

export function formatAspectFilter(categoryIds: string, aspectFilter: string): string {
  const cats = parseCsvTerms(categoryIds).filter((c) => /^\d+$/.test(c));
  const af = aspectFilter.trim();
  if (cats.length === 0 || !af) return '';
  if (af.toLowerCase().startsWith('categoryid:')) return af;
  return `categoryId:${cats[0]},${af}`;
}

/**
 * Extract eBay's auto-predicted dominant leaf category ID from a Browse API
 * search payload (`refinement.dominantCategoryId`, `categoryDistributions`, or
 * `itemSummaries[0].leafCategoryIds`). Used so merged OR-queries keep the same
 * category narrowing eBay applies to plain single-term queries.
 */
export function extractDominantCategoryId(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const data = payload as {
    refinement?: {
      dominantCategoryId?: unknown;
      categoryDistributions?: Array<{ categoryId?: unknown; matchCount?: unknown }>;
    };
    itemSummaries?: Array<{
      leafCategoryIds?: unknown[];
      categories?: Array<{ categoryId?: unknown }>;
    }>;
  };

  const dom = String(data.refinement?.dominantCategoryId ?? '').trim();
  if (/^\d+$/.test(dom)) return dom;

  const dists = Array.isArray(data.refinement?.categoryDistributions)
    ? data.refinement!.categoryDistributions
    : [];
  let bestId = '';
  let bestCount = -1;
  for (const d of dists) {
    const cid = String(d?.categoryId ?? '').trim();
    if (!/^\d+$/.test(cid)) continue;
    const count = Number(d?.matchCount ?? 0);
    if (!bestId || (Number.isFinite(count) && count > bestCount)) {
      bestId = cid;
      bestCount = Number.isFinite(count) ? count : 0;
    }
  }
  if (bestId) return bestId;

  const firstItem = Array.isArray(data.itemSummaries) ? data.itemSummaries[0] : undefined;
  if (firstItem) {
    if (Array.isArray(firstItem.leafCategoryIds)) {
      for (const rawCid of firstItem.leafCategoryIds) {
        const cid = String(rawCid ?? '').trim();
        if (/^\d+$/.test(cid)) return cid;
      }
    }
    if (Array.isArray(firstItem.categories)) {
      for (const cat of firstItem.categories) {
        const cid = String(cat?.categoryId ?? '').trim();
        if (/^\d+$/.test(cid)) return cid;
      }
    }
  }

  return '';
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasAlnumBoundaryToken(title: string, token: string): boolean {
  const rx = new RegExp(`(^|[^a-z0-9])${escapeRegex(token)}([^a-z0-9]|$)`, 'i');
  return rx.test(title);
}

/**
 * Verify all whitespace-separated tokens of a phrase appear in the title with
 * alphanumeric boundaries (blocks "JH3090" matching "3090" or "TRX50" matching "TRX").
 */
export function titleMatchesPhrase(title: string, phrase: string): boolean {
  const tokens = normalizeWhitespace(phrase).split(' ').filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every((tok) => hasAlnumBoundaryToken(title, tok));
}

export function filterItemsByTitleRelevance<T extends { title: string }>(
  items: T[],
  strategy: MatchSource,
  query: string,
  enableTypoSearch: boolean,
  aliases: string
): { kept: T[]; dropped: number } {
  if (strategy === 'Hidden/Aspect') {
    return { kept: items, dropped: 0 };
  }

  const candidates: string[] = [];
  if (strategy === 'Normal') {
    const cleaned = normalizeWhitespace(query);
    if (cleaned) {
      candidates.push(cleaned);
      const joined = cleaned.replace(/\s+/g, '');
      if (joined.toLowerCase() !== cleaned.toLowerCase()) {
        candidates.push(joined);
      }
    }
  } else {
    if (enableTypoSearch && query.trim()) {
      candidates.push(...generateTypoVariants(query));
    }
    candidates.push(...parseCsvTerms(aliases));
  }

  if (candidates.length === 0) {
    return { kept: items, dropped: 0 };
  }

  const kept: T[] = [];
  let dropped = 0;
  for (const item of items) {
    if (candidates.some((phrase) => titleMatchesPhrase(item.title, phrase))) {
      kept.push(item);
    } else {
      dropped += 1;
    }
  }
  return { kept, dropped };
}

export function applyExcludeFilter<T extends { title: string }>(
  items: T[],
  excludeKeywords: string
): { kept: T[]; dropped: number } {
  const excludes = parseCsvTerms(excludeKeywords).map((k) => k.toLowerCase());
  if (excludes.length === 0) return { kept: items, dropped: 0 };

  const kept: T[] = [];
  let dropped = 0;
  for (const item of items) {
    const lower = item.title.toLowerCase();
    if (excludes.some((kw) => lower.includes(kw))) {
      dropped += 1;
    } else {
      kept.push(item);
    }
  }
  return { kept, dropped };
}

/**
 * Option 1 classifier: classify items returned by a merged Normal + Typo/Alias
 * single Browse API call into 'Normal' vs 'Typo/Alias', dropping synonym spam.
 */
export function classifyAndFilterKeywordItems<T extends { title: string; match_source: MatchSource }>(
  items: T[],
  query: string,
  enableTypoSearch: boolean,
  aliases: string
): { kept: T[]; dropped: number } {
  const cleanedQuery = normalizeWhitespace(query);
  const normalCandidates: string[] = [];
  if (cleanedQuery) {
    normalCandidates.push(cleanedQuery);
  }

  const typoCandidates: string[] = [];
  if (enableTypoSearch && cleanedQuery) {
    typoCandidates.push(...generateTypoVariants(cleanedQuery));
  }
  typoCandidates.push(...parseCsvTerms(aliases));

  // If typo/alias is NOT enabled, allow joined form (e.g. "RTX3090" for "RTX 3090") as Normal
  if (cleanedQuery && typoCandidates.length === 0) {
    const joined = cleanedQuery.replace(/\s+/g, '');
    if (joined.toLowerCase() !== cleanedQuery.toLowerCase()) {
      normalCandidates.push(joined);
    }
  }

  if (normalCandidates.length === 0 && typoCandidates.length === 0) {
    return { kept: items, dropped: 0 };
  }

  const kept: T[] = [];
  let dropped = 0;
  for (const item of items) {
    if (normalCandidates.some((phrase) => titleMatchesPhrase(item.title, phrase))) {
      kept.push({ ...item, match_source: 'Normal' });
    } else if (typoCandidates.some((phrase) => titleMatchesPhrase(item.title, phrase))) {
      kept.push({ ...item, match_source: 'Typo/Alias' });
    } else {
      dropped += 1;
    }
  }
  return { kept, dropped };
}

/**
 * Option 2 local filter: when multiple watches on the same marketplace share a
 * single batched Browse API call, strictly enforce each individual watch's
 * price, buying options, condition, category, title relevance, and exclude rules.
 */
export function filterItemsForWatchLocally(
  items: PreviewItem[],
  watch: Pick<
    WatchConfig,
    | 'query'
    | 'min_price'
    | 'max_price'
    | 'buying_options'
    | 'condition_ids'
    | 'category_ids'
    | 'enable_typo_search'
    | 'aliases'
    | 'exclude_keywords'
  >
): { kept: PreviewItem[]; excluded: number } {
  const allowedOptions = parseCsvTerms(watch.buying_options).map((o) => o.toUpperCase());
  const allowedConditions = new Set(
    parseCsvTerms(watch.condition_ids).filter((c) => /^\d+$/.test(c))
  );
  const allowedCategories = new Set(
    parseCsvTerms(watch.category_ids).filter((c) => /^\d+$/.test(c))
  );

  // First classify by title relevance for this watch (unrelated watches' items are not counted as excluded)
  const { kept: titleMatched } = classifyAndFilterKeywordItems(
    items,
    watch.query,
    watch.enable_typo_search,
    watch.aliases
  );

  const specMatched: PreviewItem[] = [];
  for (const item of titleMatched) {
    if (watch.min_price !== null && (item.price === null || item.price < watch.min_price)) {
      continue;
    }
    if (watch.max_price !== null && (item.price === null || item.price > watch.max_price)) {
      continue;
    }
    if (allowedOptions.length > 0 && item.buyingOptions.length > 0) {
      const upperOpts = item.buyingOptions.map((o) => o.toUpperCase());
      if (!allowedOptions.some((req) => upperOpts.includes(req))) {
        continue;
      }
    }
    if (allowedConditions.size > 0 && item.conditionId) {
      if (!allowedConditions.has(String(item.conditionId))) {
        continue;
      }
    }
    if (allowedCategories.size > 0 && Array.isArray(item.categoryIds) && item.categoryIds.length > 0) {
      if (!item.categoryIds.some((cid) => allowedCategories.has(String(cid)))) {
        continue;
      }
    }
    specMatched.push(item);
  }

  const { kept: afterExclude, dropped: excludeDropped } = applyExcludeFilter(
    specMatched,
    watch.exclude_keywords
  );
  return { kept: deduplicateListings(afterExclude), excluded: excludeDropped };
}

export interface WatchBatchChunk<T> {
  marketplace_id: string;
  watches: T[];
  combined_query: string;
  browse_filter: string;
  category_ids: string;
}

/**
 * Option 2 planner: group keyword watches sharing a marketplace into 1 combined
 * Browse API call (splitting only if combined OR-query exceeds safe term/length caps).
 */
export function buildMarketplaceBatchChunks<
  T extends Pick<
    WatchConfig,
    | 'marketplace_id'
    | 'query'
    | 'enable_typo_search'
    | 'aliases'
    | 'min_price'
    | 'max_price'
    | 'buying_options'
    | 'condition_ids'
    | 'category_ids'
  >
>(watches: T[], maxTermsPerBatch = 20, maxQueryLength = 320): WatchBatchChunk<T>[] {
  const byMarketplace = new Map<string, T[]>();
  for (const w of watches) {
    const terms = collectWatchKeywordTerms(w.query, w.enable_typo_search, w.aliases, 12);
    if (terms.length === 0) continue;
    const mp = w.marketplace_id || 'EBAY_GB';
    const arr = byMarketplace.get(mp) ?? [];
    arr.push(w);
    byMarketplace.set(mp, arr);
  }

  const chunks: WatchBatchChunk<T>[] = [];
  for (const [marketplaceId, mpWatches] of byMarketplace.entries()) {
    let currentWatches: T[] = [];
    let currentTerms: string[] = [];

    const flush = () => {
      if (currentWatches.length === 0) return;
      const combinedQuery = formatCombinedOrTerms(currentTerms);

      // Widest safe price range: only apply a bound if ALL watches in chunk specify it
      const allHaveMin = currentWatches.every((w) => w.min_price !== null);
      const allHaveMax = currentWatches.every((w) => w.max_price !== null);
      const minPrice = allHaveMin
        ? Math.min(...currentWatches.map((w) => Number(w.min_price)))
        : null;
      const maxPrice = allHaveMax
        ? Math.max(...currentWatches.map((w) => Number(w.max_price)))
        : null;

      // Union buying options only if all watches specify buying options
      const allHaveOpts = currentWatches.every((w) => parseCsvTerms(w.buying_options).length > 0);
      const buyingOptions = allHaveOpts
        ? Array.from(
            new Set(
              currentWatches.flatMap((w) =>
                parseCsvTerms(w.buying_options).map((o) => o.toUpperCase())
              )
            )
          ).join(',')
        : '';

      // Union condition IDs only if all watches specify condition IDs
      const allHaveConds = currentWatches.every((w) =>
        parseCsvTerms(w.condition_ids).some((c) => /^\d+$/.test(c))
      );
      const conditionIds = allHaveConds
        ? Array.from(
            new Set(
              currentWatches.flatMap((w) =>
                parseCsvTerms(w.condition_ids).filter((c) => /^\d+$/.test(c))
              )
            )
          ).join(',')
        : '';

      // Union category IDs only if all watches specify category IDs
      const allHaveCats = currentWatches.every((w) =>
        parseCsvTerms(w.category_ids).some((c) => /^\d+$/.test(c))
      );
      const categoryIds = allHaveCats
        ? Array.from(
            new Set(
              currentWatches.flatMap((w) =>
                parseCsvTerms(w.category_ids).filter((c) => /^\d+$/.test(c))
              )
            )
          ).join(',')
        : '';

      const browseFilter = buildBrowseFilter({
        marketplace_id: marketplaceId,
        min_price: minPrice,
        max_price: maxPrice,
        buying_options: buyingOptions,
        condition_ids: conditionIds,
      });

      chunks.push({
        marketplace_id: marketplaceId,
        watches: currentWatches,
        combined_query: combinedQuery,
        browse_filter: browseFilter,
        category_ids: categoryIds,
      });
      currentWatches = [];
      currentTerms = [];
    };

    for (const w of mpWatches) {
      const watchTerms = collectWatchKeywordTerms(w.query, w.enable_typo_search, w.aliases, 10);
      const candidateTerms = [...currentTerms, ...watchTerms];
      const candidateQuery = formatCombinedOrTerms(candidateTerms);
      const uniqueCount = new Set(candidateTerms.map((t) => t.toLowerCase())).size;

      if (
        currentWatches.length > 0 &&
        (uniqueCount > maxTermsPerBatch || candidateQuery.length > maxQueryLength)
      ) {
        flush();
      }
      currentWatches.push(w);
      currentTerms.push(...watchTerms);
    }
    flush();
  }

  return chunks;
}

export function deduplicateListings(items: PreviewItem[]): PreviewItem[] {
  const seen = new Set<string>();
  const out: PreviewItem[] = [];
  for (const item of items) {
    if (!item.itemId || seen.has(item.itemId)) continue;
    seen.add(item.itemId);
    out.push(item);
  }
  return out;
}

/**
 * Count how many Browse API calls one unbatched poll cycle makes for a watch.
 * When mergeNormalAndTypo is enabled (Option 1), Normal + Typo/Alias share 1 call.
 * When disabled, Normal and Typo/Alias run as 2 separate calls.
 */
export function countWatchSubqueries(
  watch: Pick<
    WatchConfig,
    'query' | 'enable_typo_search' | 'aliases' | 'category_ids' | 'aspect_filter'
  >,
  mergeNormalAndTypo = true
): number {
  let calls = 0;
  if (mergeNormalAndTypo) {
    if (buildMergedKeywordQuery(watch.query, watch.enable_typo_search, watch.aliases)) {
      calls += 1;
    }
  } else {
    if ((watch.query || '').trim()) {
      calls += 1;
    }
    if (buildTypoAliasQuery(watch.query, watch.enable_typo_search, watch.aliases)) {
      calls += 1;
    }
  }
  if (formatAspectFilter(watch.category_ids, watch.aspect_filter)) {
    calls += 1;
  }
  return calls;
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const trimmed = (hhmm || '').trim();
  if (trimmed === '24:00') return 1440;
  const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function profileDurationMinutes(
  profile: Pick<PollScheduleProfile, 'start_time' | 'end_time'>
): number {
  const start = parseTimeToMinutes(profile.start_time);
  const end = parseTimeToMinutes(profile.end_time);
  if (start === null || end === null) return 1440;
  if (start === 0 && end === 1440) return 1440;
  if (start === end) return 1440;
  if (end > start) return end - start;
  return 1440 - start + end;
}

export function profileMatchesMinute(
  profile: Pick<PollScheduleProfile, 'start_time' | 'end_time' | 'enabled'>,
  minuteOfDay: number
): boolean {
  if (!profile.enabled) return false;
  const start = parseTimeToMinutes(profile.start_time);
  const end = parseTimeToMinutes(profile.end_time);
  if (start === null || end === null) return false;
  if (start === 0 && end === 1440) return true;
  if (start === end) return true;
  if (end > start) {
    return minuteOfDay >= start && minuteOfDay < end;
  }
  // Overnight wrap (e.g. 23:00 -> 07:00)
  return minuteOfDay >= start || minuteOfDay < end;
}

export interface ActiveScheduleResolution {
  intervalSeconds: number;
  profileName: string;
  minuteOfDay: number;
}

/**
 * Resolve which schedule profile applies at a given minute of day (0..1439).
 * Most-specific (shortest duration) enabled matching profile wins so users can
 * keep a 24h "All Day (Default)" base window and layer shorter Quiet/Peak windows on top.
 */
export function resolveScheduleAtMinute(
  profiles: PollScheduleProfile[],
  minuteOfDay: number,
  fallbackSeconds = 60
): ActiveScheduleResolution {
  const normalizedMinute = ((Math.floor(minuteOfDay) % 1440) + 1440) % 1440;
  const matching = profiles
    .map((p, index) => ({ profile: p, index }))
    .filter(({ profile }) => profileMatchesMinute(profile, normalizedMinute));

  if (matching.length === 0) {
    return {
      intervalSeconds: Math.max(5, Math.round(fallbackSeconds)),
      profileName: 'Fallback',
      minuteOfDay: normalizedMinute,
    };
  }

  matching.sort((a, b) => {
    const durDiff = profileDurationMinutes(a.profile) - profileDurationMinutes(b.profile);
    if (durDiff !== 0) return durDiff;
    return b.index - a.index;
  });

  const winner = matching[0].profile;
  return {
    intervalSeconds: Math.max(5, Math.round(winner.poll_interval_seconds)),
    profileName: winner.name || 'Schedule',
    minuteOfDay: normalizedMinute,
  };
}

export function getMinuteOfDayInTimezone(timezone: string, date: Date = new Date()): number {
  const tz = (timezone || 'UTC').trim() || 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '0';
    const minutePart = parts.find((p) => p.type === 'minute')?.value ?? '0';
    const h = Number(hourPart) % 24;
    const m = Number(minutePart) % 60;
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return h * 60 + m;
    }
  } catch {
    // Fallback to UTC if timezone string is unrecognized
  }
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

export function resolveCurrentSchedule(
  profiles: PollScheduleProfile[],
  timezone = 'UTC',
  date: Date = new Date(),
  fallbackSeconds = 60
): ActiveScheduleResolution {
  const minute = getMinuteOfDayInTimezone(timezone, date);
  return resolveScheduleAtMinute(profiles, minute, fallbackSeconds);
}

export function computeScheduledPollsPerDay(
  profiles: PollScheduleProfile[] | undefined,
  fallbackIntervalSeconds: number
): number {
  if (!profiles || profiles.length === 0) {
    return 86400 / Math.max(5, Math.floor(fallbackIntervalSeconds));
  }
  // Evaluate each 5-minute slot across the 24h day (288 slots * 300s = 86400s)
  let totalPolls = 0;
  for (let slot = 0; slot < 288; slot++) {
    const minute = slot * 5;
    const resolved = resolveScheduleAtMinute(profiles, minute, fallbackIntervalSeconds);
    totalPolls += 300 / Math.max(5, resolved.intervalSeconds);
  }
  return totalPolls;
}

export interface DailyCallEstimateOptions {
  mergeNormalAndTypo?: boolean;
  batchSameMarketplace?: boolean;
  aspectPollEveryNCycles?: number;
  scheduleProfiles?: PollScheduleProfile[];
}

export function estimateDailyApiCalls(
  watches: WatchConfig[],
  pollIntervalSeconds: number,
  options: DailyCallEstimateOptions = {}
): number {
  const enabledWatches = watches.filter((w) => w.enabled);
  if (enabledWatches.length === 0) return 0;

  const pollsPerDay = computeScheduledPollsPerDay(
    options.scheduleProfiles,
    pollIntervalSeconds
  );
  const aspectDivisor = Math.max(1, Math.round(options.aspectPollEveryNCycles ?? 1));
  const mergeNormalAndTypo = options.mergeNormalAndTypo !== false;

  let keywordCallsPerCycle = 0;
  if (options.batchSameMarketplace) {
    const keywordWatches = enabledWatches.filter((w) =>
      Boolean(buildMergedKeywordQuery(w.query, w.enable_typo_search, w.aliases))
    );
    keywordCallsPerCycle = buildMarketplaceBatchChunks(keywordWatches).length;
  } else if (mergeNormalAndTypo) {
    keywordCallsPerCycle = enabledWatches.filter((w) =>
      Boolean(buildMergedKeywordQuery(w.query, w.enable_typo_search, w.aliases))
    ).length;
  } else {
    for (const w of enabledWatches) {
      if ((w.query || '').trim()) keywordCallsPerCycle += 1;
      if (buildTypoAliasQuery(w.query, w.enable_typo_search, w.aliases)) {
        keywordCallsPerCycle += 1;
      }
    }
  }

  const aspectWatchesCount = enabledWatches.filter((w) =>
    Boolean(formatAspectFilter(w.category_ids, w.aspect_filter))
  ).length;

  const callsPerCycle = keywordCallsPerCycle + aspectWatchesCount / aspectDivisor;
  return Math.round(callsPerCycle * pollsPerDay);
}

export function validateWatchDraft(
  draft: WatchDraft,
  requireSaveFields = true
): string | null {
  if (requireSaveFields) {
    if (!draft.name.trim()) return 'Enter a Watch Name before saving.';
    if (!draft.ntfy_topic.trim()) return 'Enter an ntfy Topic before saving.';
    if (!TOPIC_REGEX.test(draft.ntfy_topic.trim())) {
      return 'ntfy Topic must be 1–64 chars using letters, numbers, hyphens, or underscores.';
    }
  }

  const minVal = draft.min_price.trim() === '' ? null : Number(draft.min_price);
  const maxVal = draft.max_price.trim() === '' ? null : Number(draft.max_price);
  if (minVal !== null && (Number.isNaN(minVal) || minVal < 0)) {
    return 'Min Price must be a valid non-negative number.';
  }
  if (maxVal !== null && (Number.isNaN(maxVal) || maxVal < 0)) {
    return 'Max Price must be a valid non-negative number.';
  }
  if (minVal !== null && maxVal !== null && minVal > maxVal) {
    return 'Min Price cannot exceed Max Price.';
  }

  const hasKeyword = Boolean(draft.query.trim() || draft.aliases.trim());
  const hasAspect = Boolean(draft.category_ids.trim() && draft.aspect_filter.trim());
  if (!hasKeyword && !hasAspect) {
    return 'Enter a Search Query, Custom Aliases, or both Category IDs and Aspect Filter.';
  }
  if (draft.aspect_filter.trim() && !draft.category_ids.trim()) {
    return 'Aspect Filter requires a Category ID (e.g. 27386) to run keyword-less search.';
  }
  return null;
}

export function safeExternalUrl(url: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const UTC_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * Format an ISO-8601 eBay `itemCreationDate` into a concise UTC display string
 * (e.g. "30 Nov 2026, 17:42 UTC"). Returns empty string for missing/invalid input.
 */
export function formatListingDate(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') return '';
  const trimmed = iso.trim();
  if (!trimmed) return '';
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return '';
  const day = String(d.getUTCDate()).padStart(2, '0');
  const mon = UTC_MONTHS[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${year}, ${hh}:${mm} UTC`;
}

interface RawRateEntry {
  count?: number;
  limit?: number;
  remaining?: number;
  reset?: string;
  timeWindow?: number;
}

interface RawRateResource {
  name?: string;
  apiName?: string;
  rates?: RawRateEntry[];
}

interface RawRateLimitBlock {
  apiContext?: string;
  apiName?: string;
  resources?: RawRateResource[];
}

interface RawRateLimitsPayload {
  rateLimits?: RawRateLimitBlock[];
  resources?: RawRateResource[];
}

/**
 * Extract the Buy Browse API daily quota from eBay's Developer Analytics
 * `getRateLimits` response (`GET /developer/analytics/v1_beta/rate_limit`).
 */
export function parseRateLimitsResponse(
  payload: unknown,
  fetchedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
): ApiQuotaSnapshot | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as RawRateLimitsPayload;

  type Candidate = {
    apiName: string;
    priority: number;
    rate: RawRateEntry;
  };
  const candidates: Candidate[] = [];

  const collectResource = (
    res: RawRateResource,
    blockContext = '',
    blockApiName = ''
  ) => {
    const resName = String(res.name || res.apiName || '').trim();
    const ctxLower = blockContext.toLowerCase();
    const apiLower = blockApiName.toLowerCase();
    const resLower = resName.toLowerCase();

    let priority = 0;
    if (resLower === 'buy.browse' || (ctxLower === 'buy' && apiLower === 'browse')) {
      priority = 3;
    } else if (resLower.includes('browse') || resLower.includes('item_summary')) {
      priority = 2;
    } else if (ctxLower === 'buy') {
      priority = 1;
    }

    const rates = Array.isArray(res.rates) ? res.rates : [];
    for (const rate of rates) {
      const limit = Number(rate.limit);
      if (!Number.isFinite(limit) || limit <= 0) continue;
      candidates.push({
        apiName: resName || (blockContext && blockApiName ? `${blockContext}.${blockApiName}` : 'buy.browse'),
        priority,
        rate,
      });
    }
  };

  if (Array.isArray(data.rateLimits)) {
    for (const block of data.rateLimits) {
      const ctx = String(block?.apiContext || '');
      const api = String(block?.apiName || '');
      const resources = Array.isArray(block?.resources) ? block.resources : [];
      for (const res of resources) {
        if (res && typeof res === 'object') {
          collectResource(res, ctx, api);
        }
      }
    }
  }

  if (Array.isArray(data.resources)) {
    for (const res of data.resources) {
      if (res && typeof res === 'object') {
        collectResource(res);
      }
    }
  }

  if (candidates.length === 0) return null;

  // Prefer buy.browse first, then daily timeWindow (86400s), then largest timeWindow/limit
  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const aDaily = Number(a.rate.timeWindow) === 86400 ? 1 : 0;
    const bDaily = Number(b.rate.timeWindow) === 86400 ? 1 : 0;
    if (bDaily !== aDaily) return bDaily - aDaily;
    const twDiff = (Number(b.rate.timeWindow) || 0) - (Number(a.rate.timeWindow) || 0);
    if (twDiff !== 0) return twDiff;
    return (Number(b.rate.limit) || 0) - (Number(a.rate.limit) || 0);
  });

  const best = candidates[0];
  const dailyLimit = Math.max(1, Math.round(Number(best.rate.limit)));
  const rawRemaining = Number(best.rate.remaining);
  const rawCount = Number(best.rate.count);

  let usedCount: number;
  let remaining: number;
  if (Number.isFinite(rawCount) && rawCount >= 0) {
    usedCount = Math.round(rawCount);
    remaining = Number.isFinite(rawRemaining)
      ? Math.max(0, Math.round(rawRemaining))
      : Math.max(0, dailyLimit - usedCount);
  } else if (Number.isFinite(rawRemaining) && rawRemaining >= 0) {
    remaining = Math.max(0, Math.round(rawRemaining));
    usedCount = Math.max(0, dailyLimit - remaining);
  } else {
    usedCount = 0;
    remaining = dailyLimit;
  }

  const timeWindowRaw = Number(best.rate.timeWindow);
  const timeWindowSeconds =
    Number.isFinite(timeWindowRaw) && timeWindowRaw > 0 ? Math.round(timeWindowRaw) : 86400;

  return {
    api_name: best.apiName,
    used_count: usedCount,
    daily_limit: dailyLimit,
    remaining,
    reset_at: typeof best.rate.reset === 'string' ? best.rate.reset : '',
    time_window_seconds: timeWindowSeconds,
    fetched_at: fetchedAt,
  };
}

export interface WatchPollLogInput {
  cycleNumber: number;
  watchId: number;
  watchName: string;
  marketplaceId: string;
  isSeed: boolean;
  matchedCount: number;
  excludedCount: number;
  seenCount: number;
  newCount: number;
  strategies: string[];
  durationMs: number;
  topItemTitle?: string;
  topItemPrice?: string;
}

function truncateText(text: string, maxLen = 56): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

/**
 * Build a concise yet verbose human-readable log line for a single watch poll.
 */
export function formatWatchPollLog(input: WatchPollLogInput): string {
  const strat = input.strategies.length > 0 ? input.strategies.join('+') : 'Normal';
  const ms = Math.max(0, Math.round(input.durationMs));
  const topSnippet =
    input.topItemTitle && input.matchedCount > 0
      ? ` — latest: "${truncateText(input.topItemTitle)}"${input.topItemPrice ? ` (${input.topItemPrice})` : ''}`
      : '';

  if (input.isSeed) {
    return `Cycle #${input.cycleNumber} [SEED] #${input.watchId} "${input.watchName}" (${input.marketplaceId}): ${input.matchedCount} matched (${input.excludedCount} excluded) via ${strat} in ${ms}ms — seeded ${input.matchedCount} items (silent)${topSnippet}`;
  }

  const newLabel = input.newCount > 0 ? `${input.newCount} NEW` : '0 new';
  return `Cycle #${input.cycleNumber} #${input.watchId} "${input.watchName}" (${input.marketplaceId}): ${input.matchedCount} matched (${input.excludedCount} excluded, ${input.seenCount} seen, ${newLabel}) via ${strat} in ${ms}ms${topSnippet}`;
}

export interface PollCycleSummaryInput {
  cycleNumber: number;
  watchesPolled: number;
  totalMatched: number;
  totalExcluded: number;
  totalNew: number;
  alertsSent: number;
  errorsCount: number;
  durationMs: number;
  pollIntervalSeconds: number;
}

/**
 * Build a concise cycle-level summary log line after polling all enabled watches.
 */
export function formatPollCycleLog(input: PollCycleSummaryInput): string {
  const ms = Math.max(0, Math.round(input.durationMs));
  if (input.watchesPolled === 0) {
    return `Cycle #${input.cycleNumber} idle: 0 active watches enabled (next poll in ${input.pollIntervalSeconds}s)`;
  }
  const errPart = input.errorsCount > 0 ? `, ${input.errorsCount} error(s)` : '';
  return `Cycle #${input.cycleNumber} done: ${input.watchesPolled} watch${input.watchesPolled === 1 ? '' : 'es'}, ${input.totalMatched} matched (${input.totalExcluded} excluded), ${input.totalNew} new, ${input.alertsSent} alert${input.alertsSent === 1 ? '' : 's'} sent${errPart} in ${ms}ms (next in ${input.pollIntervalSeconds}s)`;
}

export const EMPTY_WATCH_DRAFT: WatchDraft = {
  name: '',
  query: '',
  marketplace_id: 'EBAY_GB',
  category_ids: '',
  min_price: '',
  max_price: '',
  buying_options: ['FIXED_PRICE'],
  condition_ids: '',
  enable_typo_search: false,
  aliases: '',
  aspect_filter: '',
  exclude_keywords: '',
  ntfy_topic: '',
};
