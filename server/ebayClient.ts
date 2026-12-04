import {
  applyExcludeFilter,
  buildBrowseFilter,
  buildMergedKeywordQuery,
  buildTypoAliasQuery,
  classifyAndFilterKeywordItems,
  deduplicateListings,
  formatAspectFilter,
  getMarketplace,
  MARKETPLACES,
  parseRateLimitsResponse,
  type ApiQuotaSnapshot,
  type MatchSource,
  type PreviewItem,
  type PreviewResponse,
  type WatchBatchChunk,
} from '../src/lib/ebayEngine.ts';

const EBAY_OAUTH_URL = 'https://api.ebay.com/identity/v1/oauth2/token';
const EBAY_BROWSE_SEARCH_URL = 'https://api.ebay.com/buy/browse/v1/item_summary/search';
const EBAY_RATE_LIMIT_URL = 'https://api.ebay.com/developer/analytics/v1_beta/rate_limit/';
const EBAY_OAUTH_SCOPE = 'https://api.ebay.com/oauth/api_scope';
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export interface LiveSearchParams {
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
}

export interface EbayRawItemSummary {
  itemId?: string;
  title?: string;
  price?: { value?: string; currency?: string };
  currentBidPrice?: { value?: string; currency?: string };
  bidCount?: number;
  buyingOptions?: string[];
  condition?: string;
  conditionId?: string;
  categories?: Array<{ categoryId?: string }>;
  image?: { imageUrl?: string };
  thumbnailImages?: Array<{ imageUrl?: string }>;
  additionalImages?: Array<{ imageUrl?: string }>;
  itemWebUrl?: string;
  itemCreationDate?: string;
  itemOriginDate?: string;
}

const CURRENCY_SYMBOL_MAP = new Map<string, string>(
  MARKETPLACES.map((m) => [m.currency, m.symbol])
);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://i.ebayimg.com/')) {
    return trimmed.replace(/^http:\/\//, 'https://');
  }
  return trimmed;
}

export function normalizeEbayItem(
  raw: EbayRawItemSummary,
  matchSource: MatchSource,
  fallbackMarketplaceId: string
): PreviewItem {
  const mp = getMarketplace(fallbackMarketplaceId);
  const priceSource =
    raw.price?.value !== undefined
      ? raw.price
      : raw.currentBidPrice?.value !== undefined
      ? raw.currentBidPrice
      : undefined;
  const currency = String(priceSource?.currency || mp.currency);
  const parsedPrice = priceSource?.value !== undefined ? Number(priceSource.value) : null;
  const price = parsedPrice !== null && Number.isFinite(parsedPrice) ? parsedPrice : null;

  const rawThumb =
    raw.image?.imageUrl ||
    (Array.isArray(raw.thumbnailImages) && raw.thumbnailImages[0]?.imageUrl) ||
    (Array.isArray(raw.additionalImages) && raw.additionalImages[0]?.imageUrl) ||
    '';

  const bidCount =
    typeof raw.bidCount === 'number' && Number.isFinite(raw.bidCount)
      ? raw.bidCount
      : undefined;

  const categoryIds = Array.isArray(raw.categories)
    ? raw.categories
        .map((c) => (c?.categoryId ? String(c.categoryId).trim() : ''))
        .filter(Boolean)
    : undefined;

  return {
    itemId: String(raw.itemId || ''),
    title: String(raw.title || 'Untitled Listing'),
    price,
    currency,
    symbol: CURRENCY_SYMBOL_MAP.get(currency) ?? mp.symbol,
    buyingOptions: Array.isArray(raw.buyingOptions) ? raw.buyingOptions.map(String) : [],
    bidCount,
    condition: String(raw.condition || ''),
    conditionId: raw.conditionId ? String(raw.conditionId) : undefined,
    categoryIds: categoryIds && categoryIds.length > 0 ? categoryIds : undefined,
    thumbnail: normalizeImageUrl(String(rawThumb)),
    itemWebUrl: String(raw.itemWebUrl || ''),
    itemCreationDate: String(raw.itemCreationDate || raw.itemOriginDate || ''),
    match_source: matchSource,
  };
}

export class EbayCredentialsMissingError extends Error {
  constructor() {
    super(
      'Live eBay credentials are not configured. Set EBAY_CLIENT_ID and EBAY_CLIENT_SECRET in Settings → Secrets (or .env) and restart the server.'
    );
    this.name = 'EbayCredentialsMissingError';
  }
}

export class LiveEbayBrowseClient {
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private tokenPromise: Promise<string> | null = null;
  private apiCallTimestamps: number[] = [];

  private getCredentials(): { clientId: string; clientSecret: string } {
    const clientId = (process.env.EBAY_CLIENT_ID || '').trim();
    const clientSecret = (process.env.EBAY_CLIENT_SECRET || '').trim();
    return { clientId, clientSecret };
  }

  isConfigured(): boolean {
    const { clientId, clientSecret } = this.getCredentials();
    return Boolean(
      clientId &&
        clientSecret &&
        clientId !== 'YOUR_EBAY_PRODUCTION_APP_ID' &&
        clientSecret !== 'YOUR_EBAY_PRODUCTION_CERT_ID'
    );
  }

  private recordApiCall(): void {
    const now = Date.now();
    this.apiCallTimestamps.push(now);
    this.pruneApiCallLog(now);
  }

  private pruneApiCallLog(now = Date.now()): void {
    const cutoff = now - 86_400_000;
    while (this.apiCallTimestamps.length > 0 && this.apiCallTimestamps[0] < cutoff) {
      this.apiCallTimestamps.shift();
    }
  }

  getApiCalls24h(): number {
    this.pruneApiCallLog();
    return this.apiCallTimestamps.length;
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.accessToken &&
      now < this.tokenExpiresAt - TOKEN_REFRESH_BUFFER_MS
    ) {
      return this.accessToken;
    }

    if (this.tokenPromise && !forceRefresh) {
      return this.tokenPromise;
    }

    const fetchToken = async (): Promise<string> => {
      if (!this.isConfigured()) {
        throw new EbayCredentialsMissingError();
      }
      const { clientId, clientSecret } = this.getCredentials();
      const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
      const body = new URLSearchParams({
        grant_type: 'client_credentials',
        scope: EBAY_OAUTH_SCOPE,
      });

      const resp = await fetch(EBAY_OAUTH_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        console.error(
          JSON.stringify({
            event: 'ebay_oauth_failed',
            status: resp.status,
            detail: text.slice(0, 240),
          })
        );
        throw new Error(`eBay OAuth failed (HTTP ${resp.status}). Verify EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are valid Production credentials.`);
      }

      const payload = (await resp.json()) as { access_token?: string; expires_in?: number };
      if (!payload.access_token) {
        throw new Error('eBay OAuth response did not include access_token.');
      }

      const expiresInSec = Number(payload.expires_in || 7200);
      this.accessToken = payload.access_token;
      this.tokenExpiresAt = Date.now() + expiresInSec * 1000;
      console.info(
        JSON.stringify({ event: 'ebay_oauth_token_refreshed', expires_in: expiresInSec })
      );
      return this.accessToken;
    };

    this.tokenPromise = fetchToken().finally(() => {
      this.tokenPromise = null;
    });
    return this.tokenPromise;
  }

  private async executeBrowseRequest(
    marketplaceId: string,
    params: Record<string, string>,
    maxRetries = 3
  ): Promise<EbayRawItemSummary[]> {
    const mp = getMarketplace(marketplaceId);
    let attempt = 0;

    while (true) {
      attempt += 1;
      const token = await this.getAccessToken(attempt > 1);
      const url = new URL(EBAY_BROWSE_SEARCH_URL);
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }

      let resp: Response;
      try {
        this.recordApiCall();
        resp = await fetch(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-EBAY-C-MARKETPLACE-ID': mp.id,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        if (attempt > maxRetries) throw err;
        const delayMs = Math.min(30_000, 2 ** attempt * 1000 + Math.random() * 600);
        console.warn(
          JSON.stringify({ event: 'ebay_network_retry', attempt, delayMs: Math.round(delayMs) })
        );
        await sleep(delayMs);
        continue;
      }

      if (resp.status === 401 && attempt <= 2) {
        this.accessToken = null;
        continue;
      }

      if (resp.status === 429 || (resp.status >= 500 && resp.status < 600)) {
        if (attempt > maxRetries) {
          throw new Error(`eBay Browse API returned HTTP ${resp.status} after ${maxRetries} retries.`);
        }
        const retryAfter = resp.headers.get('retry-after');
        const delayMs =
          retryAfter && /^\d+$/.test(retryAfter)
            ? Math.min(60_000, Number(retryAfter) * 1000)
            : Math.min(60_000, 2 ** attempt * 1000 + Math.random() * 800);
        console.warn(
          JSON.stringify({
            event: 'ebay_api_backoff',
            status: resp.status,
            attempt,
            marketplace: mp.id,
            delayMs: Math.round(delayMs),
          })
        );
        await sleep(delayMs);
        continue;
      }

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        console.error(
          JSON.stringify({
            event: 'ebay_browse_error',
            status: resp.status,
            marketplace: mp.id,
            detail: errText.slice(0, 240),
          })
        );
        throw new Error(`eBay Browse API error (HTTP ${resp.status}).`);
      }

      const json = (await resp.json()) as { itemSummaries?: EbayRawItemSummary[] };
      return Array.isArray(json.itemSummaries) ? json.itemSummaries : [];
    }
  }

  async searchWatch(
    watch: LiveSearchParams,
    limit = 20,
    options: { includeKeyword?: boolean; includeAspect?: boolean } = {}
  ): Promise<PreviewResponse> {
    const includeKeyword = options.includeKeyword !== false;
    const includeAspect = options.includeAspect !== false;
    const marketplaceId = watch.marketplace_id || 'EBAY_GB';
    const query = (watch.query || '').trim();
    const categoryIds = (watch.category_ids || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .join(',');

    const browseFilter = buildBrowseFilter({
      marketplace_id: marketplaceId,
      min_price: watch.min_price,
      max_price: watch.max_price,
      buying_options: watch.buying_options,
      condition_ids: watch.condition_ids,
    });

    const requestedLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const generatedTypoQuery = buildTypoAliasQuery(
      query,
      Boolean(watch.enable_typo_search),
      watch.aliases || ''
    );
    // Option 1: merge Normal + Typo/Alias into 1 single Browse API call
    const mergedKeywordQuery = buildMergedKeywordQuery(
      query,
      Boolean(watch.enable_typo_search),
      watch.aliases || ''
    );
    const hasMergedMultiTerm = Boolean(query && generatedTypoQuery);
    const rawFetchLimit = Math.min(
      hasMergedMultiTerm ? 100 : 60,
      Math.max(requestedLimit, requestedLimit * (hasMergedMultiTerm ? 4 : 3))
    );

    const baseParams: Record<string, string> = {
      sort: 'newlyListed',
      limit: String(rawFetchLimit),
    };
    if (categoryIds) baseParams.category_ids = categoryIds;
    if (browseFilter) baseParams.filter = browseFilter;

    const formattedAspectFilter = formatAspectFilter(categoryIds, watch.aspect_filter || '');

    const collected: PreviewItem[] = [];
    let totalExcluded = 0;
    const strategies: MatchSource[] = [];
    let apiCallsUsed = 0;

    if (includeKeyword && mergedKeywordQuery) {
      if (query) strategies.push('Normal');
      if (generatedTypoQuery) strategies.push('Typo/Alias');
      apiCallsUsed += 1;
      const rawItems = await this.executeBrowseRequest(marketplaceId, {
        ...baseParams,
        q: mergedKeywordQuery,
      });
      const defaultSource: MatchSource = query ? 'Normal' : 'Typo/Alias';
      const normalized = rawItems.map((raw) =>
        normalizeEbayItem(raw, defaultSource, marketplaceId)
      );
      const classified = classifyAndFilterKeywordItems(
        normalized,
        query,
        Boolean(watch.enable_typo_search),
        watch.aliases || ''
      );
      const { kept, dropped } = applyExcludeFilter(
        classified.kept,
        watch.exclude_keywords || ''
      );
      totalExcluded += classified.dropped + dropped;
      collected.push(...kept);
    }

    if (includeAspect && formattedAspectFilter) {
      strategies.push('Hidden/Aspect');
      apiCallsUsed += 1;
      const aspectParams: Record<string, string> = {
        ...baseParams,
        aspect_filter: formattedAspectFilter,
      };
      const rawItems = await this.executeBrowseRequest(marketplaceId, aspectParams);
      const normalized = rawItems.map((raw) =>
        normalizeEbayItem(raw, 'Hidden/Aspect', marketplaceId)
      );
      const { kept, dropped } = applyExcludeFilter(normalized, watch.exclude_keywords || '');
      totalExcluded += dropped;
      collected.push(...kept);
    }

    const deduped = deduplicateListings(collected).slice(0, requestedLimit);

    return {
      items: deduped,
      generated_typo_query: hasMergedMultiTerm ? mergedKeywordQuery : generatedTypoQuery,
      formatted_aspect_filter: formattedAspectFilter,
      browse_filter: browseFilter,
      strategies_executed: strategies,
      excluded_count: totalExcluded,
      api_calls_used: apiCallsUsed,
    };
  }

  /**
   * Option 2: Execute 1 single-page (limit=200) Browse API call for a batch of
   * keyword watches sharing the same marketplace, then route locally per watch.
   */
  async searchMarketplaceBatch<T>(
    chunk: WatchBatchChunk<T>
  ): Promise<{ items: PreviewItem[]; durationMs: number }> {
    const started = Date.now();
    const params: Record<string, string> = {
      sort: 'newlyListed',
      limit: '200',
      q: chunk.combined_query,
    };
    if (chunk.category_ids) params.category_ids = chunk.category_ids;
    if (chunk.browse_filter) params.filter = chunk.browse_filter;

    const rawItems = await this.executeBrowseRequest(chunk.marketplace_id, params);
    const normalized = rawItems.map((raw) =>
      normalizeEbayItem(raw, 'Normal', chunk.marketplace_id)
    );
    return {
      items: normalized,
      durationMs: Date.now() - started,
    };
  }

  private async fetchRateLimitPayload(filtered: boolean): Promise<unknown> {
    let attempt = 0;
    while (attempt < 2) {
      attempt += 1;
      const token = await this.getAccessToken(attempt > 1);
      const url = new URL(EBAY_RATE_LIMIT_URL);
      if (filtered) {
        url.searchParams.set('api_name', 'browse');
        url.searchParams.set('api_context', 'buy');
      }

      const resp = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      });

      if (resp.status === 401 && attempt === 1) {
        this.accessToken = null;
        continue;
      }

      if (resp.status === 204) {
        return null;
      }

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        console.error(
          JSON.stringify({
            event: 'ebay_rate_limit_error',
            status: resp.status,
            filtered,
            detail: errText.slice(0, 240),
          })
        );
        throw new Error(`eBay Developer Analytics API returned HTTP ${resp.status}.`);
      }

      return await resp.json();
    }
    return null;
  }

  /**
   * Query eBay's Developer Analytics `getRateLimits` endpoint directly for real
   * Buy Browse API call counts, limits, and reset time. Does not count against
   * the Buy Browse API quota.
   */
  async getRateLimits(): Promise<ApiQuotaSnapshot> {
    const fetchedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const filteredPayload = await this.fetchRateLimitPayload(true);
    const parsedFiltered = parseRateLimitsResponse(filteredPayload, fetchedAt);
    if (parsedFiltered) {
      return parsedFiltered;
    }

    const unfilteredPayload = await this.fetchRateLimitPayload(false);
    const parsedUnfiltered = parseRateLimitsResponse(unfilteredPayload, fetchedAt);
    if (parsedUnfiltered) {
      return parsedUnfiltered;
    }

    throw new Error('eBay getRateLimits returned no rate limit records for Buy Browse API.');
  }
}
