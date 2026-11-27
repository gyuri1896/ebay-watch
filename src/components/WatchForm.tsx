import { ChevronDown, ChevronRight, Search, Save, X } from 'lucide-react';
import {
  MARKETPLACES,
  getMarketplace,
  type WatchDraft,
} from '../lib/ebayEngine';

interface WatchFormProps {
  draft: WatchDraft;
  editingId: number | null;
  hiddenGemOpen: boolean;
  formError: string | null;
  isPreviewLoading: boolean;
  onChange: (patch: Partial<WatchDraft>) => void;
  onToggleHiddenGem: () => void;
  onPreview: () => void;
  onSave: () => void;
  onCancelEdit: () => void;
}

export function WatchForm({
  draft,
  editingId,
  hiddenGemOpen,
  formError,
  isPreviewLoading,
  onChange,
  onToggleHiddenGem,
  onPreview,
  onSave,
  onCancelEdit,
}: WatchFormProps) {
  const mp = getMarketplace(draft.marketplace_id);

  const toggleBuyingOption = (opt: string) => {
    const exists = draft.buying_options.includes(opt);
    const next = exists
      ? draft.buying_options.filter((item) => item !== opt)
      : [...draft.buying_options, opt];
    onChange({ buying_options: next });
  };

  return (
    <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <h1 className="text-lg font-semibold text-white tracking-tight">
            {editingId !== null ? `Edit Watch #${editingId}` : 'Watch Builder'}
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure Browse API filters, preview live typo/aspect expansion, and save to SQLite.
          </p>
        </div>
        {editingId !== null && (
          <button
            type="button"
            onClick={onCancelEdit}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 border border-slate-700 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            Cancel Edit
          </button>
        )}
      </div>

      <form
        className="mt-5 space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="watch-name" className="block text-xs font-medium text-slate-300 mb-1.5">
              Watch Name
            </label>
            <input
              id="watch-name"
              type="text"
              value={draft.name}
              onChange={(e) => onChange({ name: e.target.value })}
              placeholder="e.g. RTX 3090 Deal Hunter"
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="watch-marketplace" className="block text-xs font-medium text-slate-300 mb-1.5">
              eBay Region
            </label>
            <select
              id="watch-marketplace"
              value={draft.marketplace_id}
              onChange={(e) => onChange({ marketplace_id: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-sky-500"
            >
              {MARKETPLACES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} — {m.currency} ({m.symbol})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <label htmlFor="watch-query" className="block text-xs font-medium text-slate-300 mb-1.5">
              Search Query
            </label>
            <input
              id="watch-query"
              type="text"
              value={draft.query}
              onChange={(e) => onChange({ query: e.target.value })}
              placeholder="e.g. RTX 3090"
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="watch-ntfy-topic" className="block text-xs font-medium text-slate-300 mb-1.5">
              ntfy Topic
            </label>
            <input
              id="watch-ntfy-topic"
              type="text"
              value={draft.ntfy_topic}
              onChange={(e) => onChange({ ntfy_topic: e.target.value })}
              placeholder="e.g. ebay-gpus"
              className="w-full px-3 py-2 text-sm font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <label htmlFor="watch-min-price" className="block text-xs font-medium text-slate-300 mb-1.5">
              Min Price (<span data-testid="min-price-currency">{mp.symbol} {mp.currency}</span>)
            </label>
            <input
              id="watch-min-price"
              type="number"
              min="0"
              step="1"
              value={draft.min_price}
              onChange={(e) => onChange({ min_price: e.target.value })}
              placeholder="0"
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="watch-max-price" className="block text-xs font-medium text-slate-300 mb-1.5">
              Max Price (<span data-testid="max-price-currency">{mp.symbol} {mp.currency}</span>)
            </label>
            <input
              id="watch-max-price"
              type="number"
              min="0"
              step="1"
              value={draft.max_price}
              onChange={(e) => onChange({ max_price: e.target.value })}
              placeholder="650"
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="watch-category-ids" className="block text-xs font-medium text-slate-300 mb-1.5">
              Category IDs
            </label>
            <input
              id="watch-category-ids"
              type="text"
              value={draft.category_ids}
              onChange={(e) => onChange({ category_ids: e.target.value })}
              placeholder="e.g. 27386"
              className="w-full px-3 py-2 text-sm font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="watch-condition-ids" className="block text-xs font-medium text-slate-300 mb-1.5">
              Condition IDs
            </label>
            <input
              id="watch-condition-ids"
              type="text"
              value={draft.condition_ids}
              onChange={(e) => onChange({ condition_ids: e.target.value })}
              placeholder="e.g. 1000,3000"
              className="w-full px-3 py-2 text-sm font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        <fieldset>
          <legend className="block text-xs font-medium text-slate-300 mb-2">
            Buying Options
          </legend>
          <div className="flex flex-wrap items-center gap-6 text-sm text-slate-200">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buying_options.includes('FIXED_PRICE')}
                onChange={() => toggleBuyingOption('FIXED_PRICE')}
                className="w-4 h-4 rounded border-slate-600 bg-[#0B0F17] accent-sky-500"
              />
              <span>Buy It Now (FIXED_PRICE)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buying_options.includes('AUCTION')}
                onChange={() => toggleBuyingOption('AUCTION')}
                className="w-4 h-4 rounded border-slate-600 bg-[#0B0F17] accent-sky-500"
              />
              <span>Auction (AUCTION)</span>
            </label>
          </div>
        </fieldset>

        {/* Collapsible Hidden Gem & Typo Hunter Section */}
        <div className="border border-slate-800 rounded-lg bg-[#0E1422]">
          <button
            type="button"
            aria-expanded={hiddenGemOpen}
            aria-controls="hidden-gem-section"
            onClick={onToggleHiddenGem}
            className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors rounded-lg"
          >
            <div>
              <span className="text-sm font-semibold text-amber-300">
                Hidden Gem &amp; Typo Hunter
              </span>
              <span className="block text-xs text-slate-400 mt-0.5">
                Auto-typos, MPN aliases, keyword-less category aspect search, and local excludes
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
              {hiddenGemOpen ? (
                <>
                  Collapse <ChevronDown className="w-4 h-4" aria-hidden="true" />
                </>
              ) : (
                <>
                  Expand <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </>
              )}
            </span>
          </button>

          {hiddenGemOpen && (
            <div
              id="hidden-gem-section"
              className="px-4 pb-4 pt-3 border-t border-slate-800 space-y-4"
            >
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  id="enable-typo-search"
                  type="checkbox"
                  checked={draft.enable_typo_search}
                  onChange={(e) => onChange({ enable_typo_search: e.target.checked })}
                  className="mt-0.5 w-4 h-4 rounded border-slate-600 bg-[#0B0F17] accent-amber-500"
                />
                <span className="text-sm text-slate-200">
                  Auto-generate Typos &amp; Spacing Variants
                  <span className="block text-xs text-slate-400 mt-0.5">
                    Expands into a single eBay Browse API OR query <code className="font-mono text-slate-300">(term1,term2,...)</code> consuming only 1 API call.
                  </span>
                </span>
              </label>

              <div>
                <label htmlFor="watch-aliases" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Custom Aliases / MPNs
                </label>
                <input
                  id="watch-aliases"
                  type="text"
                  value={draft.aliases}
                  onChange={(e) => onChange({ aliases: e.target.value })}
                  placeholder="e.g. GA102, 24GB GDDR6X, GV-N3090"
                  className="w-full px-3 py-2 text-sm font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label htmlFor="watch-aspect-filter" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Aspect Filter (Keyword-less Category Search)
                </label>
                <input
                  id="watch-aspect-filter"
                  type="text"
                  value={draft.aspect_filter}
                  onChange={(e) => onChange({ aspect_filter: e.target.value })}
                  placeholder="e.g. Memory Size:{24 GB},Chipset Manufacturer:{NVIDIA}"
                  className="w-full px-3 py-2 text-sm font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
                <p className="text-xs text-slate-400 mt-1">
                  Category ID is required for keyword-less aspect search. Runs an extra query without <code className="font-mono text-slate-300">q</code> to catch unnamed listings.
                </p>
              </div>

              <div>
                <label htmlFor="watch-exclude-keywords" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Exclude Keywords
                </label>
                <input
                  id="watch-exclude-keywords"
                  type="text"
                  value={draft.exclude_keywords}
                  onChange={(e) => onChange({ exclude_keywords: e.target.value })}
                  placeholder="e.g. box only, waterblock, faulty, spares"
                  className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>
          )}
        </div>

        {formError && (
          <p role="alert" className="text-xs font-medium text-rose-400">
            {formError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
          <button
            type="button"
            disabled={isPreviewLoading}
            onClick={onPreview}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-100 hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            <Search className="w-4 h-4 text-slate-300" aria-hidden="true" />
            {isPreviewLoading ? 'Searching...' : 'Preview Results'}
          </button>

          <button
            type="submit"
            className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold rounded-lg bg-sky-600 hover:bg-sky-500 text-white transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            {editingId !== null ? 'Update Watch' : 'Save Watch'}
          </button>
        </div>
      </form>
    </section>
  );
}
