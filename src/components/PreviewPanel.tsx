import { useState } from 'react';
import { AlertCircle, ExternalLink, ImageOff } from 'lucide-react';
import {
  formatListingDate,
  safeExternalUrl,
  type MatchSource,
  type PreviewItem,
  type PreviewResponse,
} from '../lib/ebayEngine';

interface PreviewPanelProps {
  preview: PreviewResponse | null;
  isLoading: boolean;
  error: string | null;
}

function MatchSourceBadge({ source }: { source: MatchSource }) {
  const styles: Record<MatchSource, string> = {
    Normal: 'bg-sky-500/15 text-sky-300 border border-sky-500/30',
    'Typo/Alias': 'bg-amber-500/15 text-amber-300 border border-amber-500/30',
    'Hidden/Aspect': 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30',
  };

  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap ${styles[source]}`}>
      {source}
    </span>
  );
}

function ListingThumbnail({ item }: { item: PreviewItem }) {
  const [failed, setFailed] = useState(false);
  const safeSrc = safeExternalUrl(item.thumbnail);

  if (!safeSrc || failed) {
    return (
      <div
        aria-hidden="true"
        className="w-16 h-16 rounded-lg bg-[#0F172A] border border-slate-800 flex flex-col items-center justify-center gap-1 shrink-0 text-slate-500"
      >
        <ImageOff className="w-4 h-4" />
        <span className="text-[10px] font-mono">NO IMG</span>
      </div>
    );
  }

  return (
    <img
      src={safeSrc}
      alt={item.title}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-16 h-16 rounded-lg object-cover bg-[#0F172A] border border-slate-800 shrink-0"
    />
  );
}

export function PreviewPanel({ preview, isLoading, error }: PreviewPanelProps) {
  return (
    <section
      aria-label="Live Search Preview"
      className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
        <div>
          <h2 className="text-base font-semibold text-white">Live Search Preview</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Queries the live eBay Browse API (<code className="font-mono text-slate-300">sort=newlyListed&amp;limit=10</code>) without saving to SQLite or notifying.
          </p>
        </div>

        {preview && !isLoading && (
          <div
            data-testid="preview-summary"
            className="text-xs font-mono tabular-nums text-slate-400"
          >
            {preview.items.length} shown · {preview.excluded_count} excluded · {preview.api_calls_used} API {preview.api_calls_used === 1 ? 'call' : 'calls'}
          </div>
        )}
      </div>

      {isLoading ? (
        <div className="mt-4 space-y-3" aria-busy="true">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="flex items-start gap-3.5 py-3 animate-pulse"
            >
              <div className="w-16 h-16 rounded-lg bg-slate-800 shrink-0" />
              <div className="flex-1 space-y-2 pt-1">
                <div className="h-3.5 bg-slate-800 rounded w-3/4" />
                <div className="h-3 bg-slate-800 rounded w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          data-testid="preview-error"
          className="mt-4 p-4 rounded-lg bg-rose-950/40 border border-rose-800/60 flex items-start gap-3 text-xs text-rose-200"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold text-rose-100">Live eBay Preview Error</p>
            <p className="text-rose-200/90 leading-relaxed">{error}</p>
          </div>
        </div>
      ) : !preview ? (
        <div className="py-10 text-center">
          <p className="text-sm text-slate-300 font-medium">
            Ready for live eBay Browse API search
          </p>
          <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
            Enter a query or configure the Hidden Gem &amp; Typo Hunter section above, then click <strong className="text-slate-200">Preview Results</strong> to fetch live listings and inspect the generated <code className="font-mono">q</code> OR-query.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {(preview.generated_typo_query || preview.browse_filter || preview.formatted_aspect_filter || preview.inferred_category_id) && (
            <div className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-2.5 text-xs">
              {preview.generated_typo_query && (
                <div>
                  <span className="text-slate-400 block mb-0.5">
                    {preview.strategies_executed.includes('Normal') &&
                    preview.strategies_executed.includes('Typo/Alias') &&
                    preview.api_calls_used ===
                      (preview.strategies_executed.includes('Hidden/Aspect') ? 2 : 1) ? (
                      <>
                        Merged Normal + Typo/Alias <code className="font-mono text-amber-300">q</code> String (1 API Call)
                      </>
                    ) : (
                      <>
                        Generated Typo/Alias <code className="font-mono text-amber-300">q</code> String (Separate Call)
                      </>
                    )}
                  </span>
                  <code
                    data-testid="generated-typo-query"
                    className="block font-mono text-amber-200 break-all"
                  >
                    {preview.generated_typo_query}
                  </code>
                </div>
              )}

              {preview.inferred_category_id && (
                <div>
                  <span className="text-slate-400 block mb-0.5">
                    Auto-Predicted <code className="font-mono text-sky-300">category_ids</code> (matches eBay default category narrowing)
                  </span>
                  <code
                    data-testid="inferred-category-id"
                    className="block font-mono text-sky-200"
                  >
                    {preview.inferred_category_id}
                  </code>
                </div>
              )}

              {preview.browse_filter && (
                <div>
                  <span className="text-slate-400 block mb-0.5">
                    Browse API <code className="font-mono text-sky-300">filter</code> Parameter
                  </span>
                  <code className="block font-mono text-slate-200 break-all">
                    {preview.browse_filter}
                  </code>
                </div>
              )}

              {preview.formatted_aspect_filter && (
                <div>
                  <span className="text-slate-400 block mb-0.5">
                    Keyword-less <code className="font-mono text-emerald-300">aspect_filter</code>
                  </span>
                  <code className="block font-mono text-emerald-200 break-all">
                    {preview.formatted_aspect_filter}
                  </code>
                </div>
              )}
            </div>
          )}

          {preview.items.length === 0 ? (
            <p className="text-sm text-slate-400 py-8 text-center">
              No live eBay listings matched these filters (or all results matched your exclude keywords).
            </p>
          ) : (
            <div data-testid="preview-list" className="divide-y divide-slate-800">
              {preview.items.map((item) => {
                const href = safeExternalUrl(item.itemWebUrl) ?? '#';
                const listedDate = formatListingDate(item.itemCreationDate);
                return (
                  <article
                    key={item.itemId}
                    className="py-3.5 first:pt-1 last:pb-1 flex items-start gap-3.5"
                  >
                    <ListingThumbnail key={item.thumbnail || item.itemId} item={item} />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sm font-medium text-slate-100 hover:text-sky-400 transition-colors inline-flex items-start gap-1.5"
                        >
                          <span>{item.title}</span>
                          <ExternalLink className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-500" aria-hidden="true" />
                        </a>
                        <span className="font-mono tabular-nums text-sm font-semibold text-white whitespace-nowrap shrink-0">
                          {item.price !== null ? (
                            <>
                              {item.symbol}
                              {item.price.toLocaleString(undefined, {
                                minimumFractionDigits: item.price % 1 === 0 ? 0 : 2,
                                maximumFractionDigits: 2,
                              })}{' '}
                              {item.currency}
                            </>
                          ) : (
                            'Price N/A'
                          )}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
                        <MatchSourceBadge source={item.match_source} />
                        {listedDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              data-testid="preview-item-date"
                              title={item.itemCreationDate}
                              className="font-mono tabular-nums text-slate-300"
                            >
                              Listed {listedDate}
                            </span>
                          </>
                        )}
                        {item.buyingOptions.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.buyingOptions.join(' / ')}</span>
                          </>
                        )}
                        {item.bidCount !== undefined && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-300">
                              {item.bidCount} {item.bidCount === 1 ? 'bid' : 'bids'}
                            </span>
                          </>
                        )}
                        {item.condition && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.condition}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {item.itemId}
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
