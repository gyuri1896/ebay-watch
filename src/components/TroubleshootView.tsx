import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatListingDate,
  getMarketplace,
  safeExternalUrl,
  type DiagnosticCheck,
  type ItemAuditEntry,
  type ItemAuditOutcome,
  type ItemAuditResponse,
  type ItemInspectResponse,
  type WatchConfig,
  type WatchItemDiagnosis,
} from '../lib/ebayEngine';

interface TroubleshootViewProps {
  watches: WatchConfig[];
}

type OutcomeFilter = 'ALL' | ItemAuditOutcome;

const OUTCOME_FILTERS: Array<{ value: OutcomeFilter; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'excluded', label: 'Excluded' },
  { value: 'alerted', label: 'Alerted' },
  { value: 'seen', label: 'Already Seen' },
  { value: 'seeded', label: 'Seeded' },
  { value: 'preview_shown', label: 'Preview' },
  { value: 'alert_failed', label: 'Failed' },
];

function outcomeBadgeStyle(outcome: ItemAuditOutcome): { label: string; className: string } {
  switch (outcome) {
    case 'excluded':
      return {
        label: 'EXCLUDED',
        className: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      };
    case 'alerted':
      return {
        label: 'ALERTED',
        className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    case 'seen':
      return {
        label: 'SEEN',
        className: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
      };
    case 'seeded':
      return {
        label: 'SEEDED',
        className: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
      };
    case 'preview_shown':
      return {
        label: 'PREVIEW',
        className: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
      };
    case 'alert_failed':
      return {
        label: 'FAILED',
        className: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
      };
  }
}

function verdictBadgeStyle(verdict: WatchItemDiagnosis['verdict']): {
  label: string;
  className: string;
} {
  switch (verdict) {
    case 'would_alert':
      return {
        label: 'WOULD MATCH / ALERT',
        className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    case 'already_seen':
      return {
        label: 'ALREADY SEEN',
        className: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
      };
    case 'excluded':
      return {
        label: 'EXCLUDED',
        className: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      };
    case 'paused':
      return {
        label: 'WATCH PAUSED',
        className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      };
    case 'unknown':
    default:
      return {
        label: 'UNVERIFIED',
        className: 'bg-slate-700/50 text-slate-300 border-slate-600',
      };
  }
}

function CheckIcon({ status }: { status: DiagnosticCheck['status'] }) {
  if (status === 'pass') {
    return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />;
  }
  if (status === 'fail') {
    return <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />;
  }
  if (status === 'warn') {
    return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />;
  }
  return <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />;
}

function formatAuditTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(11, 19) + ' UTC';
}

function formatPrice(price: number | null, currency: string, marketplaceId: string): string {
  if (price === null || Number.isNaN(price)) return 'Price N/A';
  const mp = getMarketplace(marketplaceId);
  const sym =
    currency === 'GBP'
      ? '£'
      : currency === 'USD'
        ? '$'
        : currency === 'EUR'
          ? '€'
          : currency === 'AUD'
            ? 'A$'
            : currency === 'CAD'
              ? 'C$'
              : mp.symbol;
  return `${sym}${price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency || mp.currency}`;
}

export function TroubleshootView({ watches }: TroubleshootViewProps) {
  // Live Item Inspector state
  const [itemInput, setItemInput] = useState<string>('');
  const [inspectWatchId, setInspectWatchId] = useState<string>('ALL');
  const [inspectLoading, setInspectLoading] = useState<boolean>(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<ItemInspectResponse | null>(null);

  // Item Evaluation Audit Log state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [auditWatchFilter, setAuditWatchFilter] = useState<string>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('ALL');
  const [auditData, setAuditData] = useState<ItemAuditResponse | null>(null);
  const [auditLoading, setAuditLoading] = useState<boolean>(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);

  const fetchAudit = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set('limit', '150');
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (auditWatchFilter !== 'ALL') params.set('watch_id', auditWatchFilter);
      if (outcomeFilter !== 'ALL') params.set('outcome', outcomeFilter);

      const res = await fetch(`/api/troubleshoot/audit?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ItemAuditResponse;
      setAuditData(data);
      setAuditError(null);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Failed to load evaluation audit log.');
    } finally {
      setAuditLoading(false);
    }
  }, [searchQuery, auditWatchFilter, outcomeFilter]);

  useEffect(() => {
    const debounce = window.setTimeout(() => {
      void fetchAudit();
    }, 180);
    return () => window.clearTimeout(debounce);
  }, [fetchAudit]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchAudit();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchAudit]);

  const runInspect = useCallback(
    async (rawInput: string, watchIdStr: string) => {
      const cleaned = rawInput.trim();
      if (!cleaned) {
        setInspectError('Enter an eBay item number (e.g. 820436520873) or listing URL.');
        return;
      }
      setInspectLoading(true);
      setInspectError(null);
      try {
        const res = await fetch('/api/troubleshoot/inspect-item', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            item_input: cleaned,
            watch_id: watchIdStr !== 'ALL' ? Number(watchIdStr) : null,
          }),
        });
        if (!res.ok) {
          let detail = `Inspection failed (HTTP ${res.status}).`;
          try {
            const errJson = (await res.json()) as { detail?: string };
            if (errJson?.detail) detail = errJson.detail;
          } catch {
            // ignore non-JSON body
          }
          setInspectResult(null);
          setInspectError(detail);
          return;
        }
        const data = (await res.json()) as ItemInspectResponse;
        setInspectResult(data);
      } catch (err) {
        setInspectResult(null);
        setInspectError(err instanceof Error ? err.message : 'Network error calling inspect API.');
      } finally {
        setInspectLoading(false);
      }
    },
    []
  );

  const handleInspectSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runInspect(itemInput, inspectWatchId);
  };

  const handleInspectFromAudit = (entry: ItemAuditEntry) => {
    const idToUse = entry.legacy_item_id || entry.item_id;
    const watchSel = entry.watch_id !== null ? String(entry.watch_id) : 'ALL';
    setItemInput(idToUse);
    setInspectWatchId(watchSel);
    void runInspect(idToUse, watchSel);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleClearAudit = async () => {
    try {
      await fetch('/api/troubleshoot/audit', { method: 'DELETE' });
      void fetchAudit();
    } catch {
      // Ignore transient error
    }
  };

  const entries = auditData?.entries ?? [];
  const inspectedItem = inspectResult?.item ?? null;
  const inspectedItemUrl = inspectedItem ? safeExternalUrl(inspectedItem.itemWebUrl) : null;
  const inspectedThumbUrl = inspectedItem ? safeExternalUrl(inspectedItem.thumbnail) : null;

  return (
    <div data-testid="troubleshoot-view" className="space-y-6">
      {/* Section 1: Live Item ID / URL Inspector */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
              <h1 className="text-base font-semibold text-white tracking-tight">
                Live Item Inspector
              </h1>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Paste any eBay item number, RESTful ID (<code className="font-mono text-slate-300">v1|...|0</code>), or listing URL to fetch live Browse API metadata and test every watch rule (price, category, condition, buying options, title relevance, exclude keywords, and SQLite <code className="font-mono text-slate-300">seen_items</code>).
            </p>
          </div>
        </div>

        <form onSubmit={handleInspectSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-6">
            <label htmlFor="inspect-item-input" className="sr-only">
              eBay item number or listing URL
            </label>
            <input
              id="inspect-item-input"
              data-testid="inspect-item-input"
              type="text"
              value={itemInput}
              onChange={(e) => setItemInput(e.target.value)}
              placeholder="e.g. 820436520873 or https://www.ebay.co.uk/itm/820436520873"
              className="w-full rounded-lg bg-[#0B0F17] border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>
          <div className="md:col-span-4">
            <label htmlFor="inspect-watch-select" className="sr-only">
              Target watch to evaluate
            </label>
            <select
              id="inspect-watch-select"
              data-testid="inspect-watch-select"
              value={inspectWatchId}
              onChange={(e) => setInspectWatchId(e.target.value)}
              className="w-full rounded-lg bg-[#0B0F17] border border-slate-700 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
            >
              <option value="ALL">Evaluate against All Saved Watches ({watches.length})</option>
              {watches.map((w) => (
                <option key={w.id} value={String(w.id)}>
                  #{w.id} {w.name} ({w.marketplace_id})
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              data-testid="inspect-item-btn"
              disabled={inspectLoading}
              className="w-full h-full inline-flex items-center justify-center gap-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-medium px-4 py-2.5 transition-colors whitespace-nowrap"
            >
              {inspectLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Checking…</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" aria-hidden="true" />
                  <span>Inspect Item</span>
                </>
              )}
            </button>
          </div>
        </form>

        {inspectError && (
          <div
            role="alert"
            data-testid="inspect-error"
            className="rounded-lg border border-rose-800/80 bg-rose-950/50 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5"
          >
            <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{inspectError}</span>
          </div>
        )}

        {inspectResult && (
          <div data-testid="inspect-result" className="space-y-4 pt-2 border-t border-slate-800">
            {/* Parsed ID strip + lookup warning if not found / unconfigured */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-slate-400">
                  Item Number:{' '}
                  <code
                    data-testid="inspect-legacy-id"
                    className="font-mono text-sky-300 font-semibold"
                  >
                    {inspectResult.legacy_item_id || '—'}
                  </code>
                </span>
                <span className="text-slate-600">·</span>
                <span className="text-slate-400">
                  RESTful ID:{' '}
                  <code className="font-mono text-slate-300">
                    {inspectResult.restful_item_id || '—'}
                  </code>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectResult(null)}
                className="text-slate-400 hover:text-slate-200 inline-flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Close</span>
              </button>
            </div>

            {inspectResult.ebay_lookup_error && (
              <div className="rounded-lg border border-amber-700/60 bg-amber-950/35 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{inspectResult.ebay_lookup_error}</span>
              </div>
            )}

            {/* Live Browse API Listing Summary */}
            {inspectedItem && (
              <div className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 flex flex-col sm:flex-row gap-4">
                {inspectedThumbUrl && (
                  <img
                    src={inspectedThumbUrl}
                    alt={inspectedItem.title}
                    className="w-20 h-20 rounded-lg object-cover border border-slate-800 shrink-0 bg-slate-900"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      {inspectedItemUrl ? (
                        <a
                          href={inspectedItemUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sm font-semibold text-white hover:text-sky-300 inline-flex items-center gap-1.5 break-words"
                        >
                          <span>{inspectedItem.title}</span>
                          <ExternalLink className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                        </a>
                      ) : (
                        <p className="text-sm font-semibold text-white break-words">
                          {inspectedItem.title}
                        </p>
                      )}
                    </div>
                    <span className="text-sm font-mono font-semibold tabular-nums text-emerald-300 whitespace-nowrap">
                      {formatPrice(inspectedItem.price, inspectedItem.currency, 'EBAY_GB')}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5 text-xs text-slate-300">
                    <div>
                      <span className="text-slate-500">Buying Options: </span>
                      <span className="font-mono text-slate-200">
                        {inspectedItem.buyingOptions.length > 0
                          ? inspectedItem.buyingOptions.join(', ')
                          : 'N/A'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Condition: </span>
                      <span>
                        {inspectedItem.condition || 'N/A'}
                        {inspectedItem.conditionId ? (
                          <code className="ml-1 font-mono text-slate-400">
                            (ID {inspectedItem.conditionId})
                          </code>
                        ) : null}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Categories: </span>
                      <code className="font-mono text-sky-300">
                        {inspectedItem.categoryIds && inspectedItem.categoryIds.length > 0
                          ? inspectedItem.categoryIds.join(', ')
                          : 'N/A'}
                      </code>
                    </div>
                    {inspectedItem.categoryPath && (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <span className="text-slate-500">Category Path: </span>
                        <span className="text-slate-300">{inspectedItem.categoryPath}</span>
                      </div>
                    )}
                    {inspectedItem.itemCreationDate && (
                      <div>
                        <span className="text-slate-500">Listed: </span>
                        <span className="font-mono tabular-nums">
                          {formatListingDate(inspectedItem.itemCreationDate) ||
                            inspectedItem.itemCreationDate}
                        </span>
                      </div>
                    )}
                    {inspectedItem.itemEndDate && (
                      <div>
                        <span className="text-slate-500">Ends: </span>
                        <span className="font-mono tabular-nums">
                          {formatListingDate(inspectedItem.itemEndDate) ||
                            inspectedItem.itemEndDate}
                        </span>
                      </div>
                    )}
                    {inspectedItem.sellerUsername && (
                      <div>
                        <span className="text-slate-500">Seller: </span>
                        <span className="text-slate-200">{inspectedItem.sellerUsername}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Watch-by-Watch Rule Diagnosis */}
            {inspectResult.watch_diagnoses.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4 text-xs text-slate-400">
                No saved watches found yet. Create a watch on the Monitor tab to evaluate item rules against it.
              </div>
            ) : (
              <div className="space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Watch Rule Breakdown ({inspectResult.watch_diagnoses.length})
                </h2>
                <div className="grid grid-cols-1 gap-3">
                  {inspectResult.watch_diagnoses.map((diag) => {
                    const badge = verdictBadgeStyle(diag.verdict);
                    return (
                      <div
                        key={diag.watch_id}
                        data-testid={`diagnosis-watch-${diag.watch_id}`}
                        className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="text-sm font-semibold text-white">
                              #{diag.watch_id} {diag.watch_name}
                            </span>
                            <span className="text-xs font-mono text-slate-400">
                              {diag.marketplace_id}
                            </span>
                            {diag.inferred_category_id && (
                              <span className="text-xs font-mono text-cyan-300">
                                Auto-Cat {diag.inferred_category_id}
                              </span>
                            )}
                          </div>
                          <span
                            className={`text-[11px] font-mono font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>

                        <p className="text-xs text-slate-200 bg-slate-900/80 border border-slate-800/80 rounded-lg px-3 py-2">
                          {diag.summary}
                        </p>

                        <ul className="space-y-1.5">
                          {diag.checks.map((chk, idx) => (
                            <li
                              key={`${diag.watch_id}-${chk.rule}-${idx}`}
                              className="flex items-start gap-2 text-xs leading-relaxed"
                            >
                              <CheckIcon status={chk.status} />
                              <div className="min-w-0">
                                <span className="font-medium text-slate-200">{chk.rule}: </span>
                                <span className="text-slate-400">{chk.detail}</span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Matching Audit Log entries for this item */}
            {inspectResult.audit_matches.length > 0 && (
              <div className="space-y-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Recent Audit Decisions for Item {inspectResult.legacy_item_id} (
                  {inspectResult.audit_matches.length})
                </h2>
                <div className="rounded-lg border border-slate-800 bg-[#0B0F17] divide-y divide-slate-800/80">
                  {inspectResult.audit_matches.map((m) => {
                    const b = outcomeBadgeStyle(m.outcome);
                    return (
                      <div key={m.id} className="px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-mono text-slate-500 tabular-nums">
                          {formatAuditTime(m.timestamp)}
                        </span>
                        <span
                          className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${b.className}`}
                        >
                          {b.label}
                        </span>
                        <span className="font-medium text-slate-200">{m.watch_name}</span>
                        <span className="text-slate-400">{m.reason}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 2: Searchable Item Evaluation Audit Log */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white tracking-tight">
              Item Evaluation Audit Log
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              In-memory history of the latest {auditData?.max_entries ?? 500} evaluated items across background polls and Live Search Previews (zero SQLite bloat). Filter by item number, title, watch, or exclusion reason.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono tabular-nums text-slate-400 mr-1">
              {auditData ? `${auditData.filtered_total} / ${auditData.total}` : '0 / 0'}
            </span>
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer select-none px-2 py-1 rounded-md border border-slate-800 bg-[#0B0F17]">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-500"
              />
              <span>Auto-refresh</span>
            </label>
            <button
              type="button"
              data-testid="audit-refresh-btn"
              onClick={() => void fetchAudit()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700 bg-[#0B0F17] text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              data-testid="audit-clear-btn"
              onClick={() => void handleClearAudit()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700 bg-[#0B0F17] text-slate-300 hover:text-rose-300 hover:border-rose-700/60 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* Search & Filter Controls */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-7 relative">
            <Search
              className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="audit-search-input" className="sr-only">
              Filter evaluation audit log
            </label>
            <input
              id="audit-search-input"
              data-testid="audit-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search item number, URL, title, exclusion reason, or category ID..."
              className="w-full rounded-lg bg-[#0B0F17] border border-slate-700 pl-9 pr-8 py-2 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search filter"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="md:col-span-5">
            <label htmlFor="audit-watch-filter" className="sr-only">
              Filter by watch
            </label>
            <select
              id="audit-watch-filter"
              data-testid="audit-watch-filter"
              value={auditWatchFilter}
              onChange={(e) => setAuditWatchFilter(e.target.value)}
              className="w-full rounded-lg bg-[#0B0F17] border border-slate-700 px-3 py-2 text-xs sm:text-sm text-white focus:outline-none focus:border-sky-500"
            >
              <option value="ALL">All Watches &amp; Live Previews</option>
              {watches.map((w) => (
                <option key={w.id} value={String(w.id)}>
                  #{w.id} {w.name} ({w.marketplace_id})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Outcome Filter Strip */}
        <div
          role="group"
          aria-label="Filter by evaluation outcome"
          className="flex flex-wrap items-center gap-1.5"
        >
          {OUTCOME_FILTERS.map((opt) => {
            const active = outcomeFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`audit-outcome-${opt.value}`}
                onClick={() => setOutcomeFilter(opt.value)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                  active
                    ? 'bg-sky-500/20 text-sky-200 border-sky-500/50'
                    : 'bg-[#0B0F17] text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {auditError && (
          <div className="rounded-lg border border-rose-800 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200">
            {auditError}
          </div>
        )}

        {/* Audit Entries List */}
        {auditLoading ? (
          <div className="py-10 text-center text-xs text-slate-400">
            Loading evaluation audit log…
          </div>
        ) : entries.length === 0 ? (
          <div
            data-testid="audit-empty-state"
            className="rounded-lg border border-slate-800 bg-[#0B0F17] p-6 text-center space-y-1.5"
          >
            <p className="text-sm font-medium text-slate-200">
              {auditData && auditData.total > 0
                ? 'No audit entries match your current filter.'
                : 'No evaluated items recorded yet.'}
            </p>
            <p className="text-xs text-slate-400 max-w-xl mx-auto leading-relaxed">
              {auditData && auditData.total > 0
                ? 'Try clearing the search box or switching the Outcome / Watch filter back to All. If an item was filtered out server-side by eBay before reaching the app, paste its item number into the Live Item Inspector above.'
                : 'Items are logged here automatically during each background poll cycle and whenever you run Preview Results. To check a specific eBay listing right now, paste its item number or URL into the Live Item Inspector above.'}
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-800 bg-[#0B0F17] divide-y divide-slate-800/80 max-h-[34rem] overflow-y-auto">
            {entries.map((entry) => {
              const badge = outcomeBadgeStyle(entry.outcome);
              const link = safeExternalUrl(entry.item_web_url);
              return (
                <div
                  key={entry.id}
                  data-testid="audit-row"
                  className="p-3.5 hover:bg-slate-900/50 transition-colors space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span
                        className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        {formatAuditTime(entry.timestamp)}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="font-mono text-slate-400">
                        {entry.source === 'preview' ? 'Preview' : `Cycle #${entry.cycle_number}`}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="font-medium text-slate-200 truncate">
                        {entry.watch_id !== null ? `#${entry.watch_id} ` : ''}
                        {entry.watch_name}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        ({entry.marketplace_id})
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <code className="text-[11px] font-mono text-sky-300 bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded">
                        #{entry.legacy_item_id || entry.item_id}
                      </code>
                      <button
                        type="button"
                        data-testid="audit-inspect-row-btn"
                        onClick={() => handleInspectFromAudit(entry)}
                        className="text-[11px] font-medium text-sky-300 hover:text-sky-200 px-2 py-0.5 rounded border border-sky-500/30 hover:bg-sky-500/10 transition-colors"
                      >
                        Inspect
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {link ? (
                        <a
                          href={link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs sm:text-sm font-medium text-slate-100 hover:text-sky-300 inline-flex items-center gap-1 break-words"
                        >
                          <span>{entry.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 text-slate-500" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="text-xs sm:text-sm font-medium text-slate-100 break-words">
                          {entry.title}
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatPrice(entry.price, entry.currency, entry.marketplace_id)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <p
                      className={`${
                        entry.outcome === 'excluded' || entry.outcome === 'alert_failed'
                          ? 'text-rose-300'
                          : entry.outcome === 'alerted'
                            ? 'text-emerald-300'
                            : 'text-slate-400'
                      }`}
                    >
                      {entry.reason}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono">
                      {entry.match_source !== 'None' && <span>{entry.match_source}</span>}
                      {entry.category_ids.length > 0 && (
                        <span>Cat: {entry.category_ids.slice(0, 3).join(',')}</span>
                      )}
                      {entry.condition && <span>{entry.condition}</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
