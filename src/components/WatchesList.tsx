import { BellRing, Pause, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react';
import {
  countWatchSubqueries,
  getMarketplace,
  type WatchConfig,
} from '../lib/ebayEngine';

interface WatchesListProps {
  watches: WatchConfig[];
  isLoading: boolean;
  editingId: number | null;
  mergeNormalAndTypo?: boolean;
  onRefresh: () => void;
  onEdit: (watch: WatchConfig) => void;
  onToggleEnabled: (watch: WatchConfig) => void;
  onTestPush: (watch: WatchConfig) => void;
  onDelete: (watch: WatchConfig) => void;
}

export function WatchesList({
  watches,
  isLoading,
  editingId,
  mergeNormalAndTypo = true,
  onRefresh,
  onEdit,
  onToggleEnabled,
  onTestPush,
  onDelete,
}: WatchesListProps) {
  return (
    <aside
      aria-label="Saved Watches"
      className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6"
    >
      <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-base font-semibold text-white">Active Watches</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Persisted in SQLite. First poll seeds seen items silently.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          aria-label="Refresh watches"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {isLoading ? (
        <div className="py-8 space-y-3 animate-pulse">
          <div className="h-4 bg-slate-800 rounded w-2/3" />
          <div className="h-3 bg-slate-800 rounded w-1/2" />
        </div>
      ) : watches.length === 0 ? (
        <div className="py-12 text-center">
          <p className="text-sm font-medium text-slate-300">No watches configured yet</p>
          <p className="text-xs text-slate-400 mt-1">
            Use the Watch Builder on the left to save your first live eBay listing monitor.
          </p>
        </div>
      ) : (
        <div data-testid="watches-list" className="mt-2 divide-y divide-slate-800">
          {watches.map((watch) => {
            const mp = getMarketplace(watch.marketplace_id);
            const hasHiddenGem = Boolean(
              watch.enable_typo_search || watch.aliases.trim() || watch.aspect_filter.trim()
            );
            const callsPerPoll = countWatchSubqueries(watch, mergeNormalAndTypo);
            const priceRange =
              watch.min_price !== null || watch.max_price !== null
                ? `${watch.min_price !== null ? `${mp.symbol}${watch.min_price}` : 'Any'} – ${
                    watch.max_price !== null ? `${mp.symbol}${watch.max_price}` : 'Any'
                  }`
                : 'Any price';

            const isEditing = editingId === watch.id;

            return (
              <div
                key={watch.id}
                className={`py-4 first:pt-2 last:pb-1 ${
                  isEditing ? 'bg-sky-500/5 -mx-3 px-3 rounded-lg' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-white truncate">
                        {watch.name}
                      </h3>
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-slate-200 whitespace-nowrap">
                        {watch.marketplace_id}
                      </span>
                      {hasHiddenGem && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[11px] font-semibold text-amber-300 whitespace-nowrap">
                          Typo/Hidden
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                      <span className={watch.enabled ? 'text-emerald-400 font-medium' : 'text-slate-500 font-medium'}>
                        {watch.enabled ? (watch.seeded ? 'Active' : 'Seeding') : 'Paused'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        {priceRange}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-300">
                        ntfy/{watch.ntfy_topic}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {callsPerPoll} {callsPerPoll === 1 ? 'call' : 'calls'}/poll
                      </span>
                    </div>

                    {watch.query && (
                      <p className="mt-1 text-xs font-mono text-slate-300 truncate">
                        q: {watch.query}
                      </p>
                    )}
                    {watch.exclude_keywords && (
                      <p className="mt-0.5 text-xs text-slate-500 truncate">
                        Exclude: {watch.exclude_keywords}
                      </p>
                    )}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-label={`Edit ${watch.name}`}
                    onClick={() => onEdit(watch)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                    Edit
                  </button>

                  <button
                    type="button"
                    aria-label={`${watch.enabled ? 'Pause' : 'Resume'} ${watch.name}`}
                    onClick={() => onToggleEnabled(watch)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    {watch.enabled ? (
                      <>
                        <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                        Pause
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" aria-hidden="true" />
                        Resume
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    aria-label={`Test Push ${watch.name}`}
                    onClick={() => onTestPush(watch)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-sky-300 hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    <BellRing className="w-3.5 h-3.5" aria-hidden="true" />
                    Test Push
                  </button>

                  <button
                    type="button"
                    aria-label={`Delete ${watch.name}`}
                    onClick={() => onDelete(watch)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-rose-900/70 text-rose-300 hover:bg-rose-950/60 transition-colors whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
