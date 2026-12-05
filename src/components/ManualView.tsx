import { useState } from 'react';
import { BookOpen, ArrowUpRight } from 'lucide-react';

interface ManualViewProps {
  onNavigate?: (tab: 'monitor' | 'settings' | 'troubleshoot') => void;
}

interface ManualSectionLink {
  id: string;
  label: string;
}

const SECTIONS: ManualSectionLink[] = [
  { id: 'quick-start', label: '01. Quick Start & Workflow' },
  { id: 'watch-fields', label: '02. Watch Fields & Filters' },
  { id: 'hidden-gem', label: '03. Typo & Hidden Gem Engine' },
  { id: 'quota-optimizers', label: '04. API Quota Optimizers' },
  { id: 'polling-schedules', label: '05. Polling Schedules' },
  { id: 'poller-quota-db', label: '06. Poller, Quota & SQLite' },
  { id: 'troubleshooting', label: '07. Troubleshooting & Audit' },
  { id: 'env-reference', label: '08. Environment Variables' },
];

export function ManualView({ onNavigate }: ManualViewProps) {
  const [activeSection, setActiveSection] = useState<string>(SECTIONS[0].id);

  const jumpTo = (id: string) => {
    setActiveSection(id);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div data-testid="manual-view" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Sticky Contents Rail */}
      <aside
        aria-label="Manual sections"
        className="lg:col-span-3 lg:sticky lg:top-6 bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-5"
      >
        <div className="pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
            <h1 className="text-base font-semibold text-white tracking-tight">User Manual</h1>
          </div>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            Complete reference for watches, typo &amp; category logic, quota optimizers, schedules, and Docker config.
          </p>
        </div>

        <nav aria-label="Table of contents" className="flex flex-col gap-1">
          {SECTIONS.map((sec) => {
            const isCurrent = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => jumpTo(sec.id)}
                className={`text-left px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap truncate ${
                  isCurrent
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
                }`}
              >
                {sec.label}
              </button>
            );
          })}
        </nav>

        {onNavigate && (
          <div className="pt-4 border-t border-slate-800 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => onNavigate('monitor')}
              className="w-full inline-flex items-center justify-between px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <span>Open Watch Builder</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="w-full inline-flex items-center justify-between px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <span>Open Poller Settings</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('troubleshoot')}
              className="w-full inline-flex items-center justify-between px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <span>Open Troubleshoot</span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
            </button>
          </div>
        )}
      </aside>

      {/* Right Main Documentation Column */}
      <div className="lg:col-span-9 bg-[#111827] border border-slate-800 rounded-xl divide-y divide-slate-800">
        {/* 01. Quick Start & Workflow */}
        <section id="quick-start" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              01. Quick Start &amp; Core Workflow
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              eBay Watch continuously polls eBay&apos;s official Production Browse API for newly listed items and sends instant push alerts (with listing thumbnails and direct tap-to-open links) through your self-hosted ntfy server.
            </p>
          </div>

          <ol className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5 pt-2">
            <li className="space-y-1">
              <h3 className="text-sm font-semibold text-white">1. Build &amp; Preview Safely</h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Enter your search query, region, price bounds, and optional Hidden Gem settings in the <strong className="text-white">Monitor</strong> tab, then click <strong className="text-white">Preview Results</strong>. Preview queries live eBay listings (<code className="font-mono text-slate-200">limit=10</code>) with list dates and generated queries without saving to SQLite or sending push alerts.
              </p>
            </li>
            <li className="space-y-1">
              <h3 className="text-sm font-semibold text-white">2. Save &amp; Silent First-Poll Seeding</h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                When you click <strong className="text-white">Save Watch</strong>, the watch starts in <span className="text-emerald-400 font-medium">Seeding</span> state. Its very first poll fetches up to 50 existing listings and records their IDs silently in SQLite so your phone is never flooded with old inventory.
              </p>
            </li>
            <li className="space-y-1">
              <h3 className="text-sm font-semibold text-white">3. Instant New-Listing Alerts</h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                On every subsequent poll, any matching item ID not yet in <code className="font-mono text-slate-200">seen_items</code> immediately triggers a Priority 4 UTF-8 ntfy notification containing the strategy tag (<code className="font-mono text-sky-300">[Normal]</code>, <code className="font-mono text-amber-300">[Typo/Alias]</code>, or <code className="font-mono text-emerald-300">[Hidden/Aspect]</code>), price or current auction bid + bid count, condition, thumbnail image, and listing link.
              </p>
            </li>
            <li className="space-y-1">
              <h3 className="text-sm font-semibold text-white">4. Manage &amp; Re-Seed Safely</h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Use <strong className="text-white">Test Push</strong> to verify ntfy delivery, <strong className="text-white">Pause / Resume</strong> to stop polling without losing watch settings, or <strong className="text-white">Edit</strong>. Changing core search criteria (query, region, category, typos, aliases, or aspect filter) automatically re-seeds the watch silently on the next cycle.
              </p>
            </li>
          </ol>
        </section>

        {/* 02. Watch Fields & Filters */}
        <section id="watch-fields" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              02. Watch Fields &amp; Filters Reference
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              Price, buying option, condition, and category filters are sent directly to eBay&apos;s server-side Browse API whenever possible, with local verification layered on top.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">Field</th>
                  <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">Example</th>
                  <th className="py-2.5 font-semibold">Behavior &amp; Logic</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-300">
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">eBay Region</td>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">EBAY_GB</td>
                  <td className="py-2.5 leading-relaxed">
                    Sets <code className="font-mono text-slate-200">X-EBAY-C-MARKETPLACE-ID</code> and automatically injects the matching <code className="font-mono text-slate-200">priceCurrency</code> (<code className="font-mono">GBP</code>, <code className="font-mono">USD</code>, <code className="font-mono">EUR</code>, <code className="font-mono">AUD</code>, <code className="font-mono">CAD</code>) whenever Min or Max Price is set.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">Search Query</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-200 whitespace-nowrap">RTX 5090</td>
                  <td className="py-2.5 leading-relaxed">
                    Primary keyword query. Optional if you configure Custom Aliases or a keyword-less Category + Aspect Filter search.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">Min / Max Price</td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-200 whitespace-nowrap">500 – 2500</td>
                  <td className="py-2.5 leading-relaxed">
                    Filters Buy It Now price and Auction <code className="font-mono text-slate-200">currentBidPrice</code> in the marketplace&apos;s native currency. Leave blank for open-ended bounds.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">Category IDs</td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-200 whitespace-nowrap">27386</td>
                  <td className="py-2.5 leading-relaxed">
                    Comma-separated numeric eBay category IDs (e.g., <code className="font-mono">27386</code> Graphics/Video Cards, <code className="font-mono">177</code> PC Laptops). Strongly recommended when locking a watch to one product type; overrides automatic category prediction.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">Condition IDs</td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-200 whitespace-nowrap">1000,3000</td>
                  <td className="py-2.5 leading-relaxed">
                    Common eBay IDs: <code className="font-mono">1000</code> New, <code className="font-mono">1500</code> Open Box, <code className="font-mono">2000</code>/<code className="font-mono">2500</code> Refurbished, <code className="font-mono">3000</code> Used, <code className="font-mono">7000</code> For Parts / Not Working.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">Buying Options</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-200 whitespace-nowrap">FIXED_PRICE, AUCTION</td>
                  <td className="py-2.5 leading-relaxed">
                    Tick Buy It Now, Auction, or both. For auctions, the app extracts <code className="font-mono text-slate-200">currentBidPrice</code> and <code className="font-mono text-slate-200">bidCount</code> so prices never show as £0.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">ntfy Topic</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-200 whitespace-nowrap">ebay-gpus</td>
                  <td className="py-2.5 leading-relaxed">
                    1–64 chars (letters, numbers, hyphens, underscores). Subscribe to this topic in your ntfy mobile/web client. Multiple watches can share a topic or route to separate topics.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-white whitespace-nowrap">Exclude Keywords</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-200 whitespace-nowrap">faulty, box only, waterblock</td>
                  <td className="py-2.5 leading-relaxed">
                    Comma-separated phrases dropped locally (case-insensitive) across all search strategies before deduplication and alerts.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* 03. Typo & Hidden Gem Engine */}
        <section id="hidden-gem" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              03. Hidden Gem &amp; Typo Hunter Engine
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              Designed to catch underpriced listings that standard buyers miss—misspelled titles, part-number-only titles, or listings missing the model name in the title—without flooding you with unrelated junk.
            </p>
          </div>

          <div className="space-y-4 text-xs text-slate-300 leading-relaxed">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">Anchored Auto-Typo Generator</h3>
              <p>
                When enabled on a multi-word query like <code className="font-mono text-slate-200">RTX 5090</code>, the generator creates realistic single-typo variants anchored to the full phrase—such as joined/hyphenated forms (<code className="font-mono text-amber-200">RTX5090</code>, <code className="font-mono text-amber-200">RTX-5090</code>), character transpositions (<code className="font-mono text-amber-200">&quot;TRX 5090&quot;</code>, <code className="font-mono text-amber-200">&quot;RXT 5090&quot;</code>, <code className="font-mono text-amber-200">&quot;RTX 0590&quot;</code>), and <code className="font-mono">0/O</code> swaps (<code className="font-mono text-amber-200">&quot;RTX 509O&quot;</code>). It deliberately never emits bare single tokens like <code className="font-mono">TRX</code> or <code className="font-mono">5090</code> on their own, preventing unrelated RC cars, motherboards, or car parts.
              </p>
            </div>

            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">Custom Aliases &amp; Local Title Relevance Guard</h3>
              <p>
                Add comma-separated MPNs or alternate names (e.g., <code className="font-mono text-slate-200">GV-N5090, 900-1G144, Founders Edition</code>). Every returned listing is checked locally against your primary query, generated typo variants, and custom aliases so fuzzy eBay matches that do not actually contain any of your target terms are silently filtered out.
              </p>
            </div>

            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">Auto-Predicted Dominant Category ID (Optional, 24h Cache)</h3>
              <p>
                On a plain search like <code className="font-mono text-slate-200">q=RTX 5090</code>, eBay automatically narrows results to the dominant category (<code className="font-mono text-sky-300">27386</code> Graphics Cards, excluding Laptops <code className="font-mono">177</code>). However, whenever a query uses boolean OR parentheses like <code className="font-mono text-slate-200">(&quot;RTX 5090&quot;,RTX5090,...)</code> with blank Category IDs, eBay disables automatic category prediction and searches all categories. When <strong className="text-white">Auto-Predict Dominant Category ID</strong> is enabled in <strong className="text-white">Settings</strong> (default ON), eBay Watch runs 1 lightweight <code className="font-mono text-slate-200">limit=1</code> refinement lookup per query, caches eBay&apos;s <code className="font-mono text-slate-200">dominantCategoryId</code> in memory for 24 hours, and applies it to OR-queries automatically. Uncheck it in <strong className="text-white">Settings</strong> whenever you want cross-category listings (such as gaming laptops, bundles, or miscategorized bargains) to remain visible. Setting <strong className="text-white">Category IDs</strong> manually on a watch always takes precedence and skips the lookup.
              </p>
            </div>

            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">Keyword-less Category Aspect Search</h3>
              <p>
                Requires both <strong className="text-white">Category IDs</strong> and <strong className="text-white">Aspect Filter</strong> (e.g., Category <code className="font-mono text-slate-200">27386</code> + Aspect <code className="font-mono text-emerald-300">Chipset Manufacturer:&#123;NVIDIA&#125;,Memory Size:&#123;24 GB&#125;</code>). The app automatically prepends the required <code className="font-mono text-slate-200">categoryId:&lt;id&gt;,</code> prefix if omitted and sends a keyword-less Browse API call that catches listings titled &ldquo;Gaming PC Graphics Card&rdquo; where the seller filled out eBay item specifics.
              </p>
            </div>
          </div>
        </section>

        {/* 04. API Quota Optimizers */}
        <section id="quota-optimizers" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              04. API Quota Optimizers (Settings Tab)
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              eBay&apos;s standard Production Browse API quota is <span className="font-mono tabular-nums text-white">5,000</span> calls per rolling 24 hours. All search &amp; quota settings in the <strong className="text-white">Settings</strong> tab are saved in SQLite and update the live poller immediately without restarting Docker.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">Setting</th>
                  <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">Default</th>
                  <th className="py-2.5 font-semibold">How It Works &amp; Trade-offs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-300">
                <tr>
                  <td className="py-3 pr-4 font-medium text-white whitespace-nowrap">
                    Option 1: Merge Normal + Typo/Alias Query
                  </td>
                  <td className="py-3 pr-4 font-mono text-emerald-400 whitespace-nowrap">ON (Optional)</td>
                  <td className="py-3 leading-relaxed">
                    <strong className="text-white">Checked (ON):</strong> Combines your primary query, auto-typos, and aliases into 1 single Browse API OR-query (<code className="font-mono text-slate-200">limit=100</code>) and tags each match locally as <span className="text-sky-300">Normal</span> or <span className="text-amber-300">Typo/Alias</span>—cutting API calls in half (50% savings) on typo-enabled watches.
                    <br />
                    <strong className="text-white">Unchecked (OFF):</strong> Runs 2 separate calls per watch—a plain native eBay <code className="font-mono text-slate-200">Normal</code> search (using eBay&apos;s default ranking/category behavior with zero OR-wrapper) plus a separate <code className="font-mono text-slate-200">Typo/Alias</code> OR-query.
                  </td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-medium text-white whitespace-nowrap">
                    Auto-Predict Dominant Category ID
                  </td>
                  <td className="py-3 pr-4 font-mono text-cyan-400 whitespace-nowrap">ON (Optional)</td>
                  <td className="py-3 leading-relaxed">
                    <strong className="text-white">Checked (ON):</strong> When <code className="font-mono text-slate-200">Category IDs</code> is left blank on an OR-query (typos/aliases or regional batching), resolves eBay&apos;s dominant leaf category via 1 cached (24h) <code className="font-mono text-slate-200">limit=1</code> lookup to prevent unrelated categories (e.g., gaming laptops in a GPU search).
                    <br />
                    <strong className="text-white">Unchecked (OFF):</strong> Skips automatic category narrowing so uncategorized OR-queries and batches search all categories—useful if you also want to spot laptops, bundles, or miscategorized deals. Explicit <code className="font-mono text-slate-200">Category IDs</code> on any watch always override this setting.
                  </td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-medium text-white whitespace-nowrap">
                    Option 2: Bundle Watches by eBay Region
                  </td>
                  <td className="py-3 pr-4 font-mono text-slate-400 whitespace-nowrap">OFF (Optional)</td>
                  <td className="py-3 leading-relaxed">
                    Combines multiple seeded keyword watches sharing the same marketplace (e.g., 3 <code className="font-mono">EBAY_GB</code> watches) into 1 single-page <code className="font-mono text-slate-200">limit=200</code> call (zero pagination, automatically split into chunks if &gt;20 OR-terms or &gt;320 chars).
                    <br />
                    Uses the widest safe price range, buying options, conditions, and union of category IDs (explicit, or auto-predicted when enabled) on the API call, then strictly enforces each watch&apos;s own exact price, category, condition, buying options, title relevance, and excludes locally. First-run seeding stays 1-by-1 per watch. Note: if one watch is in a very high-volume category, its volume shares the 200-item page.
                  </td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-medium text-white whitespace-nowrap">
                    Option 3: Aspect Sub-Query Frequency
                  </td>
                  <td className="py-3 pr-4 font-mono tabular-nums text-amber-300 whitespace-nowrap">Every 3 cycles (1×–10×)</td>
                  <td className="py-3 leading-relaxed">
                    Controls how often keyword-less <code className="font-mono text-slate-200">aspect_filter</code> sub-queries run. Running them every 3rd cycle keeps keyword alerts instant while saving 67% of aspect API calls (up to 90% at 10×). Unseeded watches always run their aspect query immediately during initial seeding.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* 05. Polling Schedules */}
        <section id="polling-schedules" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              05. Time-of-Day Polling Schedules
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              Configure up to 12 time windows in your chosen IANA timezone (e.g., <code className="font-mono text-slate-200">Europe/London</code>, <code className="font-mono text-slate-200">America/New_York</code>, <code className="font-mono text-slate-200">UTC</code>) so you can poll fast during peak hours and slow down overnight to stay comfortably under 5,000 calls/day.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-slate-300 leading-relaxed">
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Default Base Window &amp; Priority Rule</h3>
              <p>
                Every new database starts with <strong className="text-white">All Day (Default)</strong> covering <code className="font-mono tabular-nums text-slate-200">00:00–24:00</code> at <code className="font-mono tabular-nums text-slate-200">60s</code>. When multiple enabled windows overlap at the current minute, the <strong className="text-white">shortest-duration window automatically wins</strong>. This lets you keep a 24-hour base rate and layer shorter windows like <code className="font-mono text-slate-200">Night Quiet Hours (00:00–07:00 @ 300s)</code> or <code className="font-mono text-slate-200">Peak Evening (18:00–22:30 @ 30s)</code> cleanly on top.
              </p>
            </div>
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Overnight Windows &amp; Instant Live Updates</h3>
              <p>
                Windows where Start Time is later than End Time (such as <code className="font-mono tabular-nums text-slate-200">23:00 → 06:00</code>) automatically wrap past midnight. The 24-hour color timeline and Projected Daily Browse Calls meter recalculate live across all 288 five-minute slots of the day as you drag sliders, and clicking <strong className="text-white">Save Settings</strong> wakes the background poller immediately.
              </p>
            </div>
          </div>
        </section>

        {/* 06. Poller, Quota & SQLite */}
        <section id="poller-quota-db" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              06. Polling Engine, Real Quota Sync &amp; Data Hygiene
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              Built for 24/7 self-hosted reliability on Docker / TrueNAS with predictable disk usage and resilient API error handling.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-slate-300 leading-relaxed">
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">No-Gap <code className="font-mono text-sky-300">newlyListed</code> Detection</h3>
              <p>
                Instead of filtering by fragile listing timestamps (which can miss items due to clock drift, eBay indexing lag, or HTTP roundtrip time), every poll requests <code className="font-mono text-slate-200">sort=newlyListed</code> (fetching up to 50 items during seed, 20–100 on individual polls, or 200 on regional batches) and compares each <code className="font-mono text-slate-200">itemId</code> against SQLite <code className="font-mono text-slate-200">seen_items</code>. Even if a poll takes a few seconds longer, newly indexed items are still caught with zero gaps.
              </p>
            </div>
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Real eBay <code className="font-mono text-sky-300">getRateLimits</code> Quota</h3>
              <p>
                The top status bar&apos;s <strong className="text-white">24h eBay API Calls</strong> counter queries eBay&apos;s Developer Analytics <code className="font-mono text-slate-200">getRateLimits</code> endpoint (which does not consume Buy Browse quota) every hour by default—configurable via <code className="font-mono text-slate-200">QUOTA_CHECK_INTERVAL_SECONDS</code>—or immediately via the circular refresh button. Snapshots persist in SQLite so your real remaining quota and reset timestamp survive Docker restarts.
              </p>
            </div>
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Automatic SQLite Pruning &amp; WAL Mode</h3>
              <p>
                SQLite runs in <code className="font-mono text-slate-200">WAL</code> mode with foreign-key cascade deletes. Once every hour, the poller automatically prunes <code className="font-mono text-slate-200">seen_items</code> and <code className="font-mono text-slate-200">api_quota_snapshots</code> older than 30 days (always retaining the most recent quota snapshot), keeping the database file compact indefinitely.
              </p>
            </div>
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Live Activity Logs (Zero Disk Write)</h3>
              <p>
                Expand <strong className="text-white">Activity Logs</strong> on the Monitor page to inspect the last 300 in-memory events (filterable by ALL / INFO / WARN / ERROR with optional auto-refresh). Logs show per-watch matched/excluded/seen/new counts, strategies executed, response latency in ms, batching summaries, latest item snippet, ntfy alert confirmations, and quota sync results without writing log bloat to disk.
              </p>
            </div>
          </div>
        </section>

        {/* 07. Troubleshooting & Item Audit */}
        <section id="troubleshooting" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              07. Troubleshooting &amp; Item Evaluation Audit
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              Use the <strong className="text-white">Troubleshoot</strong> tab whenever a listing you saw on eBay did not trigger an alert, or to verify exactly why items were excluded during a poll or preview.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-slate-300 leading-relaxed">
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Live Item ID / URL Inspector</h3>
              <p>
                Paste any eBay item number (e.g., <code className="font-mono text-sky-300">820436520873</code>), RESTful ID, or listing URL and click <strong className="text-white">Inspect Item</strong>. The inspector fetches the live listing directly from eBay&apos;s Browse API (showing exact Browse API price, category IDs, condition ID, and buying options—even if eBay&apos;s server-side search filter excluded it), checks SQLite <code className="font-mono text-slate-200">seen_items</code>, and runs a pass/fail check against every rule on your watches (including eBay UK Buyer Protection fee differences and Auto-Predicted Category IDs).
              </p>
            </div>
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-white">Searchable Evaluation Audit Log</h3>
              <p>
                Tracks the latest 500 per-item decisions in memory (zero disk bloat) across every background poll cycle and Live Search Preview. Filter instantly by item number, title, watch, exclusion reason, or outcome (<span className="text-rose-300">Excluded</span>, <span className="text-emerald-300">Alerted</span>, <span className="text-sky-300">Already Seen</span>, <span className="text-indigo-300">Seeded</span>, <span className="text-cyan-300">Preview</span>, or <span className="text-rose-300">Failed</span>), and click <strong className="text-white">Inspect</strong> on any row to run a full rule breakdown.
              </p>
            </div>
          </div>
        </section>

        {/* 08. Environment Variables Reference */}
        <section id="env-reference" className="p-6 sm:p-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">
              08. Environment Variables &amp; Docker Reference
            </h2>
            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-3xl">
              Configure these variables in your Dockge stack <code className="font-mono text-slate-200">docker-compose.yml</code> or <code className="font-mono text-slate-200">.env</code> file. Polling intervals and optimizers configured in the <strong className="text-white">Settings</strong> tab are persisted in SQLite and override the fallback <code className="font-mono text-slate-200">POLL_INTERVAL_SECONDS</code>.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">Variable</th>
                  <th className="py-2.5 pr-4 font-semibold whitespace-nowrap">Default</th>
                  <th className="py-2.5 font-semibold">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-300">
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">EBAY_CLIENT_ID</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">Required</td>
                  <td className="py-2.5">eBay Production App ID (Client ID) from developer.ebay.com for OAuth2 client-credentials flow.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">EBAY_CLIENT_SECRET</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">Required</td>
                  <td className="py-2.5">eBay Production Cert ID (Client Secret). Tokens are cached and auto-refreshed 5 minutes before expiry.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">NTFY_INTERNAL_URL</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">http://ntfy:80</td>
                  <td className="py-2.5">Internal Docker network endpoint used by ebay-monitor to publish instant JSON push alerts to ntfy.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">NTFY_BASE_URL</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">https://ntfy.yourdomain.com</td>
                  <td className="py-2.5">Public HTTPS URL for your self-hosted ntfy server behind Cloudflare Tunnel (also used as fallback when running standalone).</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">NTFY_TOKEN</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">(empty)</td>
                  <td className="py-2.5">Optional Bearer token (<code className="font-mono">tk_...</code>) for authenticated publish access when ntfy uses <code className="font-mono">deny-all</code> ACLs.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">QUOTA_CHECK_INTERVAL_SECONDS</td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">3600 (1h)</td>
                  <td className="py-2.5">How often the poller calls eBay <code className="font-mono">getRateLimits</code> automatically (clamped between 60s and 86400s).</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">POLL_INTERVAL_SECONDS</td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">20 / 60</td>
                  <td className="py-2.5">Fallback poll cadence in seconds if no enabled schedule profile matches the current time of day.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">DB_PATH</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">/data/ebay_monitor.db</td>
                  <td className="py-2.5">Path inside the container to the persistent SQLite database volume storing watches, seen items, quota snapshots, and settings.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-mono text-sky-300 whitespace-nowrap">LOG_LEVEL / TZ / WEB_PORT</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-400 whitespace-nowrap">INFO / Europe/London / 8000</td>
                  <td className="py-2.5">Container log verbosity, container timezone, and host port mapped to the web dashboard.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
