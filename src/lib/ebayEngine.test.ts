import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExcludeFilter,
  buildBrowseFilter,
  buildMarketplaceBatchChunks,
  buildMergedKeywordQuery,
  buildTypoAliasQuery,
  classifyAndFilterKeywordItems,
  classifyAndFilterKeywordItemsWithReasons,
  computeScheduledPollsPerDay,
  countWatchSubqueries,
  deduplicateListings,
  diagnoseItemAgainstWatch,
  estimateDailyApiCalls,
  extractDominantCategoryId,
  extractLegacyItemId,
  filterItemsByTitleRelevance,
  filterItemsForWatchLocally,
  filterItemsForWatchLocallyWithReasons,
  formatAspectFilter,
  formatListingDate,
  formatPollCycleLog,
  formatWatchPollLog,
  generateTypoVariants,
  parseRateLimitsResponse,
  resolveScheduleAtMinute,
  safeExternalUrl,
  validateWatchDraft,
  type InspectedListingItem,
  type PollScheduleProfile,
  type PreviewItem,
  type WatchConfig,
  type WatchDraft,
} from './ebayEngine';
import { WatchDatabase } from '../../server/db';
import { normalizeEbayItem } from '../../server/ebayClient';
import { buildDockgeComposeYaml } from './dockgeCompose';

test('generateTypoVariants anchors multi-word typos and never emits bare noise tokens like TRX or 3090', () => {
  const variants = generateTypoVariants('RTX 3090');
  assert.ok(variants.includes('RTX3090'), 'Expected concatenated variant RTX3090');
  assert.ok(variants.includes('RTX-3090'), 'Expected hyphenated variant RTX-3090');
  assert.ok(variants.includes('RTX 309O'), 'Expected anchored OCR variant RTX 309O');
  assert.ok(variants.includes('TRX 3090'), 'Expected anchored transposition TRX 3090');
  assert.ok(variants.includes('RTX 3009'), 'Expected anchored digit swap RTX 3009');
  assert.ok(!variants.includes('TRX'), 'Must NEVER emit bare TRX');
  assert.ok(!variants.includes('0390'), 'Must NEVER emit bare 0390');
  assert.ok(!variants.includes('3090'), 'Must NEVER emit bare 3090 on multi-word query');
  assert.ok(!variants.map((v) => v.toLowerCase()).includes('rtx 3090'), 'Must not duplicate original query');
});

test('filterItemsByTitleRelevance drops unrelated Dacia gearboxes, TRX50 boards, and Traxxas RC cars while keeping real gems', () => {
  const normalRaw = [
    { title: 'JH3090 gearbox DACIA SANDERO BASIS 2012 1134422' },
    { title: 'Timing Belt Kit KD465.01 SNR 074109119R' },
    { title: 'GIGABYTE GeForce RTX 3090 Gaming OC 24GB GDDR6X Graphics Card' },
  ];
  const normalRes = filterItemsByTitleRelevance(normalRaw, 'Normal', 'RTX 3090', false, '');
  assert.equal(normalRes.dropped, 2);
  assert.equal(normalRes.kept.length, 1);
  assert.ok(normalRes.kept[0].title.includes('RTX 3090'));

  const typoRaw = [
    { title: 'ASUS Pro WS TRX50-SAGE WIFI Motherboard' },
    { title: 'Traxxas TRX-4 Land Rover Defender RC Car' },
    { title: '1PCS New A20B-2101-0390 Power Board' },
    { title: 'ASUS TUF RTX3090 24GB Gaming GPU - Quick Sale' },
    { title: 'MSI TRX 3090 24GB Graphics Card' },
    { title: 'NVIDIA GA102 24GB Workstation GPU' },
  ];
  const typoRes = filterItemsByTitleRelevance(typoRaw, 'Typo/Alias', 'RTX 3090', true, 'GA102');
  assert.equal(typoRes.dropped, 3);
  assert.equal(typoRes.kept.length, 3);
});

test('buildTypoAliasQuery combines typo variants and custom aliases into 1 eBay OR query', () => {
  const q = buildTypoAliasQuery('RTX 3090', true, 'GA102, 24GB GDDR6X');
  assert.ok(q.startsWith('(') && q.endsWith(')'), 'OR query must be wrapped in parentheses');
  assert.ok(q.includes('RTX3090'), 'Should include generated typo variant');
  assert.ok(q.includes('"TRX 3090"'), 'Should quote anchored multi-word typo variant');
  assert.ok(q.includes('GA102'), 'Should include single-word alias');
  assert.ok(q.includes('"24GB GDDR6X"'), 'Should quote multi-word alias');
});

test('buildBrowseFilter injects matching priceCurrency automatically for each marketplace', () => {
  const filterDe = buildBrowseFilter({
    marketplace_id: 'EBAY_DE',
    min_price: 200,
    max_price: 650,
    buying_options: 'FIXED_PRICE,AUCTION',
    condition_ids: '1000,3000',
  });
  assert.equal(
    filterDe,
    'price:[200..650],priceCurrency:EUR,buyingOptions:{FIXED_PRICE|AUCTION},conditionIds:{1000|3000}'
  );

  const filterAu = buildBrowseFilter({
    marketplace_id: 'EBAY_AU',
    min_price: null,
    max_price: 900,
    buying_options: 'FIXED_PRICE',
    condition_ids: '',
  });
  assert.equal(filterAu, 'price:[..900],priceCurrency:AUD,buyingOptions:{FIXED_PRICE}');
});

test('formatAspectFilter prepends categoryId prefix when omitted and requires category ID', () => {
  assert.equal(
    formatAspectFilter('27386', 'Memory Size:{24 GB},Chipset Manufacturer:{NVIDIA}'),
    'categoryId:27386,Memory Size:{24 GB},Chipset Manufacturer:{NVIDIA}'
  );
  assert.equal(formatAspectFilter('', 'Memory Size:{24 GB}'), '');
  assert.equal(
    formatAspectFilter('27386', 'categoryId:27386,Memory Size:{24 GB}'),
    'categoryId:27386,Memory Size:{24 GB}'
  );
});

test('applyExcludeFilter drops matching titles case-insensitively', () => {
  const items = [
    { title: 'RTX 3090 Founders Edition 24GB' },
    { title: 'RTX 3090 Retail BOX ONLY empty' },
    { title: 'EKWB RTX 3090 Waterblock faulty' },
  ];
  const { kept, dropped } = applyExcludeFilter(items, 'box only, waterblock, spares');
  assert.equal(dropped, 2);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].title, 'RTX 3090 Founders Edition 24GB');
});

test('deduplicateListings preserves first match source priority', () => {
  const base: Omit<PreviewItem, 'match_source'> = {
    itemId: 'v1|123|0',
    title: 'RTX 3090',
    price: 500,
    currency: 'GBP',
    symbol: '£',
    buyingOptions: ['FIXED_PRICE'],
    condition: 'Used',
    thumbnail: 'https://i.ebayimg.com/images/g/sample/s-l225.jpg',
    itemWebUrl: 'https://www.ebay.co.uk/itm/123',
    itemCreationDate: '2026-11-27T09:00:00Z',
  };
  const deduped = deduplicateListings([
    { ...base, match_source: 'Normal' },
    { ...base, match_source: 'Typo/Alias' },
    { ...base, itemId: 'v1|456|0', match_source: 'Hidden/Aspect' },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].match_source, 'Normal');
  assert.equal(deduped[1].match_source, 'Hidden/Aspect');
});

test('estimateDailyApiCalls counts active sub-queries accurately', () => {
  const watches: WatchConfig[] = [
    {
      id: 1,
      name: 'All 3 strategies',
      query: 'RTX 3090',
      marketplace_id: 'EBAY_GB',
      category_ids: '27386',
      min_price: null,
      max_price: 650,
      buying_options: 'FIXED_PRICE',
      condition_ids: '',
      enable_typo_search: true,
      aliases: 'GA102',
      aspect_filter: 'Memory Size:{24 GB}',
      exclude_keywords: '',
      ntfy_topic: 'ebay-gpus',
      enabled: true,
      seeded: true,
      created_at: '2026-11-27T00:00:00Z',
    },
    {
      id: 2,
      name: 'Paused watch ignored',
      query: 'Sony A7',
      marketplace_id: 'EBAY_US',
      category_ids: '',
      min_price: null,
      max_price: null,
      buying_options: 'FIXED_PRICE',
      condition_ids: '',
      enable_typo_search: false,
      aliases: '',
      aspect_filter: '',
      exclude_keywords: '',
      ntfy_topic: 'ebay-cam',
      enabled: false,
      seeded: true,
      created_at: '2026-11-27T00:00:00Z',
    },
  ];

  // Option 1 merges Normal + Typo/Alias into 1 API call; Aspect adds 1 = 2 calls/cycle
  assert.equal(countWatchSubqueries(watches[0]), 2);
  assert.equal(estimateDailyApiCalls(watches, 60), 2880);
  // Option 3: aspect every 3 cycles -> 1 + 1/3 = 1.3333 * 1440 = 1920 calls/day
  assert.equal(estimateDailyApiCalls(watches, 60, { aspectPollEveryNCycles: 3 }), 1920);
});

test('validateWatchDraft and safeExternalUrl enforce input hygiene', () => {
  const emptyDraft: WatchDraft = {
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
  assert.ok(validateWatchDraft(emptyDraft, true)?.includes('Watch Name'));
  assert.equal(safeExternalUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalUrl('https://www.ebay.co.uk/itm/123'), 'https://www.ebay.co.uk/itm/123');
});

test('WatchDatabase persists watches, seen_items, seeding, and cascade deletes in SQLite', () => {
  const db = new WatchDatabase(':memory:');
  try {
    const created = db.createWatch({
      name: 'RTX 3090 Live',
      query: 'RTX 3090',
      marketplace_id: 'EBAY_DE',
      min_price: 200,
      max_price: 650,
      enable_typo_search: true,
      aliases: 'GA102',
      ntfy_topic: 'ebay-gpus',
    });
    assert.equal(created.id, 1);
    assert.equal(created.seeded, false);
    assert.equal(created.marketplace_id, 'EBAY_DE');

    db.recordSeenItems(created.id, ['v1|100|0', 'v1|101|0']);
    db.markWatchSeeded(created.id);
    assert.equal(db.getWatch(created.id)?.seeded, true);
    assert.deepEqual([...db.getSeenItemIds(created.id)].sort(), ['v1|100|0', 'v1|101|0']);

    const toggled = db.updateWatch(created.id, { enabled: false });
    assert.equal(toggled?.enabled, false);
    assert.equal(toggled?.seeded, true, 'Toggling enabled must preserve seeded flag');

    const queryChanged = db.updateWatch(created.id, { query: 'RTX 4090' });
    assert.equal(queryChanged?.seeded, false, 'Changing query resets seeded flag for safe re-seeding');

    assert.equal(db.deleteWatch(created.id), true);
    assert.equal(db.getSeenItemIds(created.id).size, 0, 'Deleting watch cascades seen_items');
  } finally {
    db.close();
  }
});

test('normalizeEbayItem reads currentBidPrice and bidCount for AUCTION listings instead of 0', () => {
  const normalized = normalizeEbayItem(
    {
      itemId: 'v1|123456789|0',
      title: 'EVGA GeForce RTX 3090 XC3 ULTRA 24GB GDDR6X',
      currentBidPrice: { value: '919.57', currency: 'GBP' },
      bidCount: 1,
      buyingOptions: ['AUCTION'],
      condition: 'Used',
      image: { imageUrl: 'http://i.ebayimg.com/images/g/test/s-l225.jpg' },
      itemWebUrl: 'https://www.ebay.co.uk/itm/123456789',
    },
    'Normal',
    'EBAY_GB'
  );
  assert.equal(normalized.price, 919.57);
  assert.equal(normalized.currency, 'GBP');
  assert.equal(normalized.symbol, '£');
  assert.equal(normalized.bidCount, 1);
  assert.equal(normalized.thumbnail, 'https://i.ebayimg.com/images/g/test/s-l225.jpg');
});

test('buildDockgeComposeYaml generates paste-only GHCR and direct GitHub URL compose files with named volumes', () => {
  const ghcrYaml = buildDockgeComposeYaml({
    githubUser: 'example-user',
    repoName: 'eBay-Watch',
    mode: 'ghcr',
  });
  assert.ok(ghcrYaml.includes('image: ghcr.io/example-user/ebay-watch:latest'));
  assert.ok(ghcrYaml.includes('ebay-data:/data'));
  assert.ok(ghcrYaml.includes('"4444:80"'));
  assert.ok(ghcrYaml.includes('EBAY_CLIENT_ID='));
  assert.ok(ghcrYaml.includes('QUOTA_CHECK_INTERVAL_SECONDS=3600'));
  assert.ok(!ghcrYaml.includes('env_file:'));
  assert.ok(
    ghcrYaml.includes(
      `- wget -q --tries=1 http://localhost:80/v1/health -O - | grep -Eo '"healthy"\\s*:\\s*true' || exit 1`
    )
  );

  const gitYaml = buildDockgeComposeYaml({
    githubUser: 'example-user',
    repoName: 'eBay-Watch',
    mode: 'git-build',
  });
  assert.ok(gitYaml.includes('context: https://github.com/example-user/eBay-Watch.git#main'));
  assert.ok(gitYaml.includes('pull_policy: build'));
});

test('parseRateLimitsResponse extracts buy.browse daily quota with count or remaining fallback', () => {
  const payload = {
    rateLimits: [
      {
        apiContext: 'sell',
        apiName: 'inventory',
        resources: [
          {
            name: 'sell.inventory',
            rates: [{ count: 10, limit: 2000000, remaining: 1999990, reset: '2026-12-01T00:00:00.000Z', timeWindow: 86400 }],
          },
        ],
      },
      {
        apiContext: 'buy',
        apiName: 'browse',
        resources: [
          {
            name: 'buy.browse',
            rates: [
              { count: 5, limit: 50, remaining: 45, reset: '2026-11-30T18:01:00.000Z', timeWindow: 60 },
              { count: 1842, limit: 5000, remaining: 3158, reset: '2026-12-01T00:00:00.000Z', timeWindow: 86400 },
            ],
          },
        ],
      },
    ],
  };

  const parsed = parseRateLimitsResponse(payload, '2026-11-30T18:00:00Z');
  assert.ok(parsed);
  assert.equal(parsed.api_name, 'buy.browse');
  assert.equal(parsed.used_count, 1842);
  assert.equal(parsed.daily_limit, 5000);
  assert.equal(parsed.remaining, 3158);
  assert.equal(parsed.time_window_seconds, 86400);
  assert.equal(parsed.reset_at, '2026-12-01T00:00:00.000Z');

  // When count is omitted, calculate used_count = limit - remaining
  const noCount = parseRateLimitsResponse({
    rateLimits: [
      {
        apiContext: 'buy',
        apiName: 'browse',
        resources: [
          {
            name: 'buy.browse',
            rates: [{ limit: 5000, remaining: 4120, reset: '2026-12-01T00:00:00.000Z', timeWindow: 86400 }],
          },
        ],
      },
    ],
  });
  assert.ok(noCount);
  assert.equal(noCount.used_count, 880);
  assert.equal(noCount.remaining, 4120);
});

test('WatchDatabase persists api_quota_snapshots and prunes stale history while keeping latest row', () => {
  const db = new WatchDatabase(':memory:');
  try {
    db.recordQuotaSnapshot({
      api_name: 'buy.browse',
      used_count: 100,
      daily_limit: 5000,
      remaining: 4900,
      reset_at: '2025-01-02T00:00:00Z',
      time_window_seconds: 86400,
      fetched_at: '2025-01-01T10:00:00Z',
    });
    db.recordQuotaSnapshot({
      api_name: 'buy.browse',
      used_count: 250,
      daily_limit: 5000,
      remaining: 4750,
      reset_at: '2025-01-02T00:00:00Z',
      time_window_seconds: 86400,
      fetched_at: '2025-01-01T11:00:00Z',
    });

    const pruned = db.pruneOldQuotaSnapshots(30);
    assert.equal(pruned, 1, 'Should prune stale older snapshots while preserving the newest snapshot');
    const latest = db.getLatestQuotaSnapshot();
    assert.ok(latest);
    assert.equal(latest.used_count, 250);
    assert.equal(latest.remaining, 4750);
  } finally {
    db.close();
  }
});

test('formatListingDate formats valid ISO listing timestamps concisely in UTC', () => {
  assert.equal(formatListingDate('2026-11-30T17:42:18.000Z'), '30 Nov 2026, 17:42 UTC');
  assert.equal(formatListingDate(''), '');
  assert.equal(formatListingDate('not-a-date'), '');
});

test('formatWatchPollLog and formatPollCycleLog include poll counts, strategies, latency, and latest item', () => {
  const seedLine = formatWatchPollLog({
    cycleNumber: 1,
    watchId: 4,
    watchName: 'RTX 3090 Deal',
    marketplaceId: 'EBAY_GB',
    isSeed: true,
    matchedCount: 24,
    excludedCount: 3,
    seenCount: 0,
    newCount: 0,
    strategies: ['Normal', 'Typo/Alias'],
    durationMs: 412,
    topItemTitle: 'NVIDIA GeForce RTX 3090 Founders Edition 24GB',
    topItemPrice: '£549.99',
  });
  assert.ok(seedLine.includes('Cycle #1 [SEED] #4 "RTX 3090 Deal" (EBAY_GB)'));
  assert.ok(seedLine.includes('24 matched (3 excluded) via Normal+Typo/Alias in 412ms'));
  assert.ok(seedLine.includes('seeded 24 items (silent)'));
  assert.ok(seedLine.includes('£549.99'));

  const pollLine = formatWatchPollLog({
    cycleNumber: 2,
    watchId: 4,
    watchName: 'RTX 3090 Deal',
    marketplaceId: 'EBAY_GB',
    isSeed: false,
    matchedCount: 19,
    excludedCount: 2,
    seenCount: 17,
    newCount: 2,
    strategies: ['Normal'],
    durationMs: 285,
    topItemTitle: 'EVGA RTX 3090 FTW3',
    topItemPrice: '£525',
  });
  assert.ok(pollLine.includes('19 matched (2 excluded, 17 seen, 2 NEW)'));
  assert.ok(pollLine.includes('285ms'));

  const cycleLine = formatPollCycleLog({
    cycleNumber: 2,
    watchesPolled: 2,
    totalMatched: 37,
    totalExcluded: 4,
    totalNew: 2,
    alertsSent: 2,
    errorsCount: 0,
    durationMs: 640,
    pollIntervalSeconds: 20,
  });
  assert.ok(cycleLine.includes('Cycle #2 done: 2 watches, 37 matched (4 excluded), 2 new, 2 alerts sent in 640ms (next in 20s)'));

  const idleLine = formatPollCycleLog({
    cycleNumber: 1,
    watchesPolled: 0,
    totalMatched: 0,
    totalExcluded: 0,
    totalNew: 0,
    alertsSent: 0,
    errorsCount: 0,
    durationMs: 5,
    pollIntervalSeconds: 20,
  });
  assert.ok(idleLine.includes('Cycle #1 idle: 0 active watches enabled (next poll in 20s)'));
});

test('Option 1: buildMergedKeywordQuery & classifyAndFilterKeywordItems merge Normal+Typo into 1 call and tag sources locally', () => {
  const merged = buildMergedKeywordQuery('RTX 3090', true, 'GA102');
  assert.ok(merged.startsWith('(') && merged.endsWith(')'));
  assert.ok(merged.includes('"RTX 3090"'), 'Primary query included');
  assert.ok(merged.includes('RTX3090'), 'Typo variant included');
  assert.ok(merged.includes('GA102'), 'Custom alias included');

  const rawItems: Array<{ title: string; match_source: 'Normal' | 'Typo/Alias' | 'Hidden/Aspect' }> = [
    { title: 'ASUS TUF RTX 3090 24GB GPU', match_source: 'Normal' },
    { title: 'MSI RTX3090 Gaming X Trio', match_source: 'Normal' },
    { title: 'NVIDIA GA102 24GB Graphics Card', match_source: 'Normal' },
    { title: 'JH3090 Dacia Gearbox', match_source: 'Normal' },
  ];

  const classified = classifyAndFilterKeywordItems(rawItems, 'RTX 3090', true, 'GA102');
  assert.equal(classified.dropped, 1, 'Drops unrelated synonym spam');
  assert.equal(classified.kept.length, 3);
  assert.equal(classified.kept[0].match_source, 'Normal');
  assert.equal(classified.kept[1].match_source, 'Typo/Alias');
  assert.equal(classified.kept[2].match_source, 'Typo/Alias');
});

test('Option 2: buildMarketplaceBatchChunks & filterItemsForWatchLocally safely combine and locally filter watches', () => {
  const w3090: WatchConfig = {
    id: 1,
    name: 'RTX 3090 UK',
    query: 'RTX 3090',
    marketplace_id: 'EBAY_GB',
    category_ids: '27386',
    min_price: 400,
    max_price: 1000,
    buying_options: 'FIXED_PRICE',
    condition_ids: '3000',
    enable_typo_search: false,
    aliases: '',
    aspect_filter: '',
    exclude_keywords: 'box only',
    ntfy_topic: 'gpus',
    enabled: true,
    seeded: true,
    created_at: '2026-12-01T00:00:00Z',
  };
  const w5090: WatchConfig = {
    ...w3090,
    id: 2,
    name: 'RTX 5090 UK',
    query: 'RTX 5090',
    min_price: 1500,
    max_price: 5000,
    condition_ids: '1000',
  };
  const wUs: WatchConfig = {
    ...w3090,
    id: 3,
    name: 'RTX 3090 US',
    marketplace_id: 'EBAY_US',
    min_price: null,
    max_price: 900,
  };

  const chunks = buildMarketplaceBatchChunks([w3090, w5090, wUs]);
  assert.equal(chunks.length, 2, 'Groups EBAY_GB into 1 chunk and EBAY_US into 1 chunk');
  const gbChunk = chunks.find((c) => c.marketplace_id === 'EBAY_GB');
  assert.ok(gbChunk);
  assert.equal(gbChunk.watches.length, 2);
  assert.ok(gbChunk.browse_filter.includes('price:[400..5000]'), 'Uses widest safe price range');
  assert.ok(gbChunk.browse_filter.includes('conditionIds:{3000|1000}'));

  const batchItems: PreviewItem[] = [
    {
      itemId: 'v1|1|0',
      title: 'EVGA RTX 3090 24GB Used',
      price: 650,
      currency: 'GBP',
      symbol: '£',
      buyingOptions: ['FIXED_PRICE'],
      condition: 'Used',
      conditionId: '3000',
      categoryIds: ['27386'],
      thumbnail: '',
      itemWebUrl: 'https://www.ebay.co.uk/itm/1',
      itemCreationDate: '2026-12-01T12:00:00Z',
      match_source: 'Normal',
    },
    {
      itemId: 'v1|2|0',
      title: 'Overpriced RTX 3090 24GB',
      price: 2400,
      currency: 'GBP',
      symbol: '£',
      buyingOptions: ['FIXED_PRICE'],
      condition: 'Used',
      conditionId: '3000',
      categoryIds: ['27386'],
      thumbnail: '',
      itemWebUrl: 'https://www.ebay.co.uk/itm/2',
      itemCreationDate: '2026-12-01T12:01:00Z',
      match_source: 'Normal',
    },
    {
      itemId: 'v1|3|0',
      title: 'RTX 3090 Retail Box Only',
      price: 450,
      currency: 'GBP',
      symbol: '£',
      buyingOptions: ['FIXED_PRICE'],
      condition: 'Used',
      conditionId: '3000',
      categoryIds: ['27386'],
      thumbnail: '',
      itemWebUrl: 'https://www.ebay.co.uk/itm/3',
      itemCreationDate: '2026-12-01T12:02:00Z',
      match_source: 'Normal',
    },
    {
      itemId: 'v1|4|0',
      title: 'NVIDIA RTX 5090 Founders Edition New',
      price: 2200,
      currency: 'GBP',
      symbol: '£',
      buyingOptions: ['FIXED_PRICE'],
      condition: 'New',
      conditionId: '1000',
      categoryIds: ['27386'],
      thumbnail: '',
      itemWebUrl: 'https://www.ebay.co.uk/itm/4',
      itemCreationDate: '2026-12-01T12:03:00Z',
      match_source: 'Normal',
    },
  ];

  const routed3090 = filterItemsForWatchLocally(batchItems, w3090);
  assert.equal(routed3090.kept.length, 1);
  assert.equal(routed3090.kept[0].itemId, 'v1|1|0', 'Enforces exact 3090 max_price and exclude_keywords locally');
  assert.equal(routed3090.excluded, 1);

  const routed5090 = filterItemsForWatchLocally(batchItems, w5090);
  assert.equal(routed5090.kept.length, 1);
  assert.equal(routed5090.kept[0].itemId, 'v1|4|0');

  // Batch estimate cuts 2 GB watches -> 1 call/cycle + 1 US watch = 2 calls/cycle (2880/day @ 60s)
  assert.equal(estimateDailyApiCalls([w3090, w5090, wUs], 60, { batchSameMarketplace: false }), 4320);
  assert.equal(estimateDailyApiCalls([w3090, w5090, wUs], 60, { batchSameMarketplace: true }), 2880);
});

test('Schedule profiles: shorter windows override 24h default, overnight wraps work, and daily polls are weighted', () => {
  const profiles: PollScheduleProfile[] = [
    { name: 'All Day (Default)', start_time: '00:00', end_time: '24:00', poll_interval_seconds: 60, enabled: true },
    { name: 'Night Quiet', start_time: '23:00', end_time: '07:00', poll_interval_seconds: 300, enabled: true },
    { name: 'Peak Evening', start_time: '19:00', end_time: '21:00', poll_interval_seconds: 30, enabled: true },
  ];

  // 02:00 (120m) -> inside overnight Night Quiet (8h < 24h)
  const at2am = resolveScheduleAtMinute(profiles, 2 * 60);
  assert.equal(at2am.profileName, 'Night Quiet');
  assert.equal(at2am.intervalSeconds, 300);

  // 23:30 (1410m) -> inside overnight Night Quiet
  const at2330 = resolveScheduleAtMinute(profiles, 23 * 60 + 30);
  assert.equal(at2330.profileName, 'Night Quiet');
  assert.equal(at2330.intervalSeconds, 300);

  // 12:00 (720m) -> All Day (Default)
  const atNoon = resolveScheduleAtMinute(profiles, 12 * 60);
  assert.equal(atNoon.profileName, 'All Day (Default)');
  assert.equal(atNoon.intervalSeconds, 60);

  // 20:00 (1200m) -> Peak Evening (2h < 24h)
  const at8pm = resolveScheduleAtMinute(profiles, 20 * 60);
  assert.equal(at8pm.profileName, 'Peak Evening');
  assert.equal(at8pm.intervalSeconds, 30);

  // Expected polls/day: 8h @ 300s (96) + 2h @ 30s (240) + 14h @ 60s (840) = 1176
  const polls = computeScheduledPollsPerDay(profiles, 60);
  assert.equal(Math.round(polls), 1176);
});

test('WatchDatabase seeds default All Day 60s schedule and persists updated settings in SQLite', () => {
  const db = new WatchDatabase(':memory:');
  try {
    const initial = db.getSettings();
    assert.equal(initial.merge_normal_and_typo, true);
    assert.equal(initial.auto_predict_category, true);
    assert.equal(initial.batch_same_marketplace, false);
    assert.equal(initial.aspect_poll_every_n_cycles, 3);
    assert.equal(initial.schedule_timezone, 'UTC');
    assert.equal(initial.profiles.length, 1);
    assert.equal(initial.profiles[0].name, 'All Day (Default)');
    assert.equal(initial.profiles[0].start_time, '00:00');
    assert.equal(initial.profiles[0].end_time, '24:00');
    assert.equal(initial.profiles[0].poll_interval_seconds, 60);

    const saved = db.saveSettings({
      merge_normal_and_typo: false,
      auto_predict_category: false,
      batch_same_marketplace: true,
      aspect_poll_every_n_cycles: 5,
      schedule_timezone: 'Europe/London',
      profiles: [
        { name: 'All Day (Default)', start_time: '00:00', end_time: '24:00', poll_interval_seconds: 60, enabled: true },
        { name: 'Night Quiet', start_time: '00:00', end_time: '07:00', poll_interval_seconds: 300, enabled: true },
      ],
    });
    assert.equal(saved.merge_normal_and_typo, false);
    assert.equal(saved.auto_predict_category, false);
    assert.equal(saved.batch_same_marketplace, true);
    assert.equal(saved.aspect_poll_every_n_cycles, 5);
    assert.equal(saved.schedule_timezone, 'Europe/London');
    assert.equal(saved.profiles.length, 2);
    assert.equal(saved.profiles[1].name, 'Night Quiet');
    assert.equal(saved.profiles[1].poll_interval_seconds, 300);

    const reloaded = db.getSettings();
    assert.equal(reloaded.merge_normal_and_typo, false);
    assert.equal(reloaded.auto_predict_category, false);
    assert.equal(reloaded.batch_same_marketplace, true);
    assert.equal(reloaded.profiles.length, 2);
  } finally {
    db.close();
  }
});

test('Optional Option 1 toggle switches between 1 merged call and 2 split calls per typo watch', () => {
  const typoWatch: WatchConfig = {
    id: 101,
    name: 'RTX 5090',
    query: 'RTX 5090',
    marketplace_id: 'EBAY_GB',
    category_ids: '27386',
    min_price: 500,
    max_price: 2500,
    buying_options: 'FIXED_PRICE',
    condition_ids: '',
    enable_typo_search: true,
    aliases: '5090 FE',
    aspect_filter: '',
    exclude_keywords: '',
    ntfy_topic: 'ebay-gpus',
    enabled: true,
    seeded: true,
    created_at: '2026-12-04T00:00:00Z',
  };

  assert.equal(countWatchSubqueries(typoWatch, true), 1);
  assert.equal(countWatchSubqueries(typoWatch, false), 2);

  // At 60s (1,440 polls/day): 1,440 merged vs 2,880 split
  assert.equal(
    estimateDailyApiCalls([typoWatch], 60, { mergeNormalAndTypo: true, batchSameMarketplace: false }),
    1440
  );
  assert.equal(
    estimateDailyApiCalls([typoWatch], 60, { mergeNormalAndTypo: false, batchSameMarketplace: false }),
    2880
  );
});

test('extractDominantCategoryId resolves eBay dominant leaf category from refinement or itemSummaries fallback', () => {
  assert.equal(
    extractDominantCategoryId({
      refinement: {
        dominantCategoryId: '27386',
        categoryDistributions: [
          { categoryId: '177', matchCount: 500 },
          { categoryId: '27386', matchCount: 2400 },
        ],
      },
    }),
    '27386'
  );

  // Fallback to highest matchCount in categoryDistributions
  assert.equal(
    extractDominantCategoryId({
      refinement: {
        categoryDistributions: [
          { categoryId: '177', matchCount: 40 },
          { categoryId: '27386', matchCount: 320 },
        ],
      },
    }),
    '27386'
  );

  // Fallback to itemSummaries[0].leafCategoryIds
  assert.equal(
    extractDominantCategoryId({
      itemSummaries: [{ leafCategoryIds: ['27386'] }],
    }),
    '27386'
  );

  assert.equal(extractDominantCategoryId({}), '');

  // Verify normalizeEbayItem captures leafCategoryIds as well as categories
  const norm = normalizeEbayItem(
    {
      itemId: 'v1|999|0',
      title: 'ZOTAC RTX 5090',
      leafCategoryIds: ['27386'],
      categories: [{ categoryId: '175673' }],
    },
    'Normal',
    'EBAY_GB'
  );
  assert.deepEqual(norm.categoryIds, ['27386', '175673']);
});

test('extractLegacyItemId parses numeric IDs, RESTful v1 IDs, and eBay listing URLs', () => {
  assert.equal(extractLegacyItemId('820436520873'), '820436520873');
  assert.equal(extractLegacyItemId('v1|820436520873|0'), '820436520873');
  assert.equal(
    extractLegacyItemId('https://www.ebay.co.uk/itm/820436520873?_skw=RTX3090&epid=12345'),
    '820436520873'
  );
  assert.equal(
    extractLegacyItemId('https://www.ebay.co.uk/itm/ASUS-TUF-RTX-3090-24GB/820436520873?hash=item1'),
    '820436520873'
  );
  assert.equal(extractLegacyItemId('not-an-item'), '');
});

test('diagnoseItemAgainstWatch explains UK Buyer Protection max-price misses, exclusions, seen state, and clean matches', () => {
  const watch: WatchConfig = {
    id: 7,
    name: 'RTX 3090 Watch',
    query: 'RTX 3090',
    marketplace_id: 'EBAY_GB',
    category_ids: '',
    min_price: 200,
    max_price: 450,
    buying_options: 'FIXED_PRICE',
    condition_ids: '3000',
    enable_typo_search: true,
    aliases: '3090 24gb',
    aspect_filter: '',
    exclude_keywords: 'faulty, box only',
    ntfy_topic: 'gpu-alerts',
    enabled: true,
    seeded: true,
    created_at: '2026-12-01T00:00:00Z',
  };

  // 1. Price exceeds max_price on EBAY_GB -> excluded with Buyer Protection fee hint
  const overMaxItem: InspectedListingItem = {
    itemId: 'v1|820436520873|0',
    legacyItemId: '820436520873',
    title: 'NVIDIA GeForce RTX 3090 24GB Graphics Card',
    price: 466.5,
    currency: 'GBP',
    symbol: '£',
    condition: 'Used',
    conditionId: '3000',
    buyingOptions: ['FIXED_PRICE'],
    itemWebUrl: 'https://www.ebay.co.uk/itm/820436520873',
    thumbnail: '',
    itemCreationDate: '2026-12-06T08:00:00Z',
    match_source: 'Normal',
    categoryIds: ['27386'],
  };
  const priceDiag = diagnoseItemAgainstWatch(overMaxItem, watch, {
    autoPredictCategory: true,
    inferredCategoryId: '27386',
  });
  assert.equal(priceDiag.verdict, 'excluded');
  const priceCheck = priceDiag.checks.find((c) => c.rule === 'Price Range');
  assert.equal(priceCheck?.status, 'fail');
  assert.match(priceCheck?.detail ?? '', /Buyer Protection/i);

  // 2. Clean match within price range -> would_alert
  const goodItem: InspectedListingItem = { ...overMaxItem, price: 440 };
  const okDiag = diagnoseItemAgainstWatch(goodItem, watch, {
    autoPredictCategory: true,
    inferredCategoryId: '27386',
  });
  assert.equal(okDiag.verdict, 'would_alert');

  // 3. Auto-Predicted category mismatch blocks when enabled, passes when disabled
  const laptopItem: InspectedListingItem = { ...goodItem, categoryIds: ['177'] };
  const catBlocked = diagnoseItemAgainstWatch(laptopItem, watch, {
    autoPredictCategory: true,
    inferredCategoryId: '27386',
  });
  assert.equal(catBlocked.verdict, 'excluded');
  const catUnblocked = diagnoseItemAgainstWatch(laptopItem, watch, {
    autoPredictCategory: false,
    inferredCategoryId: '27386',
  });
  assert.equal(catUnblocked.verdict, 'would_alert');

  // 4. Exclude keyword + buying option + condition mismatch
  const faultyAuction: InspectedListingItem = {
    ...goodItem,
    title: 'Faulty RTX 3090 24GB',
    buyingOptions: ['AUCTION'],
    conditionId: '7000',
  };
  const faultyDiag = diagnoseItemAgainstWatch(faultyAuction, watch);
  assert.equal(faultyDiag.verdict, 'excluded');
  assert.equal(faultyDiag.checks.find((c) => c.rule === 'Exclude Keywords')?.status, 'fail');
  assert.equal(faultyDiag.checks.find((c) => c.rule === 'Buying Options')?.status, 'fail');
  assert.equal(faultyDiag.checks.find((c) => c.rule === 'Condition IDs')?.status, 'fail');

  // 5. Already seen in SQLite
  const seenDiag = diagnoseItemAgainstWatch(goodItem, watch, {
    seenAt: '2026-12-06T09:00:00Z',
  });
  assert.equal(seenDiag.verdict, 'already_seen');

  // 6. Paused watch
  const pausedDiag = diagnoseItemAgainstWatch(goodItem, { ...watch, enabled: false });
  assert.equal(pausedDiag.verdict, 'paused');
});

test('reason-tracking keyword & batch filters report accurate exclusion reasons and WatchDatabase finds seen items by legacy or RESTful ID', () => {
  const watch: WatchConfig = {
    id: 1,
    name: 'RTX 3090 Watch',
    query: 'RTX 3090',
    marketplace_id: 'EBAY_GB',
    category_ids: '27386',
    min_price: 200,
    max_price: 500,
    buying_options: 'FIXED_PRICE',
    condition_ids: '3000',
    enable_typo_search: true,
    aliases: '',
    aspect_filter: '',
    exclude_keywords: 'faulty',
    ntfy_topic: 'gpu',
    enabled: true,
    seeded: true,
    created_at: '2026-12-01T00:00:00Z',
  };

  const items: PreviewItem[] = [
    {
      itemId: 'v1|100000000001|0',
      title: 'RTX 3090 24GB Founders Edition',
      price: 450,
      currency: 'GBP',
      symbol: '£',
      condition: 'Used',
      conditionId: '3000',
      buyingOptions: ['FIXED_PRICE'],
      itemWebUrl: 'https://www.ebay.co.uk/itm/100000000001',
      thumbnail: '',
      itemCreationDate: '2026-12-06T08:00:00Z',
      match_source: 'Normal',
      categoryIds: ['27386'],
    },
    {
      itemId: 'v1|100000000002|0',
      title: 'Dacia Sandero Gearbox 3090',
      price: 250,
      currency: 'GBP',
      symbol: '£',
      condition: 'Used',
      conditionId: '3000',
      buyingOptions: ['FIXED_PRICE'],
      itemWebUrl: 'https://www.ebay.co.uk/itm/100000000002',
      thumbnail: '',
      itemCreationDate: '2026-12-06T08:00:00Z',
      match_source: 'Normal',
      categoryIds: ['27386'],
    },
    {
      itemId: 'v1|100000000003|0',
      title: 'Faulty RTX 3090 24GB',
      price: 300,
      currency: 'GBP',
      symbol: '£',
      condition: 'Used',
      conditionId: '3000',
      buyingOptions: ['FIXED_PRICE'],
      itemWebUrl: 'https://www.ebay.co.uk/itm/100000000003',
      thumbnail: '',
      itemCreationDate: '2026-12-06T08:00:00Z',
      match_source: 'Normal',
      categoryIds: ['27386'],
    },
  ];

  const classified = classifyAndFilterKeywordItemsWithReasons(items, watch.query, true, '');
  assert.equal(classified.kept.length, 2);
  assert.equal(classified.excludedItems.length, 1);
  assert.equal(classified.excludedItems[0].item.itemId, 'v1|100000000002|0');
  assert.match(classified.excludedItems[0].reason, /Title did not match/i);

  const localRes = filterItemsForWatchLocallyWithReasons(items, watch);
  assert.equal(localRes.kept.length, 1);
  assert.equal(localRes.kept[0].itemId, 'v1|100000000001|0');
  // Batch mode only records exclusions for items whose title matched this watch (ignores unrelated watches in the batch)
  assert.equal(localRes.excludedItems.length, 1);
  assert.equal(localRes.excludedItems[0].item.itemId, 'v1|100000000003|0');
  assert.match(localRes.excludedItems[0].reason, /faulty/i);

  // WatchDatabase.findSeenItem & getSeenItemMap match both RESTful and legacy IDs
  const db = new WatchDatabase(':memory:');
  const created = db.createWatch({
    name: watch.name,
    query: watch.query,
    marketplace_id: watch.marketplace_id,
    category_ids: watch.category_ids,
    min_price: watch.min_price,
    max_price: watch.max_price,
    buying_options: watch.buying_options,
    condition_ids: watch.condition_ids,
    enable_typo_search: watch.enable_typo_search,
    aliases: watch.aliases,
    aspect_filter: watch.aspect_filter,
    exclude_keywords: watch.exclude_keywords,
    ntfy_topic: watch.ntfy_topic,
  });
  db.recordSeenItems(created.id, ['v1|820436520873|0']);
  const seenMap = db.getSeenItemMap(created.id);
  assert.ok(seenMap.has('v1|820436520873|0'));
  assert.ok(db.findSeenItem(created.id, 'v1|820436520873|0', '820436520873'));
  assert.ok(db.findSeenItem(created.id, '', '820436520873'));
  assert.equal(db.findSeenItem(created.id, '999999999999', '999999999999'), null);
});

