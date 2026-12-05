import { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Layers,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DAILY_API_LIMIT,
  DEFAULT_POLL_PROFILES,
  SCHEDULE_TIMEZONES,
  buildMarketplaceBatchChunks,
  buildMergedKeywordQuery,
  estimateDailyApiCalls,
  resolveCurrentSchedule,
  resolveScheduleAtMinute,
  type AppSettings,
  type AppSettingsInput,
  type PollScheduleProfile,
  type WatchConfig,
} from '../lib/ebayEngine';

interface SettingsViewProps {
  settings: AppSettings | null;
  watches: WatchConfig[];
  isLoading: boolean;
  onSave: (payload: AppSettingsInput) => Promise<boolean>;
}

const PROFILE_PALETTE = [
  { bg: 'bg-sky-500/80', dot: 'bg-sky-400', text: 'text-sky-300', border: 'border-sky-500/40' },
  { bg: 'bg-emerald-500/80', dot: 'bg-emerald-400', text: 'text-emerald-300', border: 'border-emerald-500/40' },
  { bg: 'bg-amber-500/80', dot: 'bg-amber-400', text: 'text-amber-300', border: 'border-amber-500/40' },
  { bg: 'bg-violet-500/80', dot: 'bg-violet-400', text: 'text-violet-300', border: 'border-violet-500/40' },
  { bg: 'bg-rose-500/80', dot: 'bg-rose-400', text: 'text-rose-300', border: 'border-rose-500/40' },
  { bg: 'bg-cyan-500/80', dot: 'bg-cyan-400', text: 'text-cyan-300', border: 'border-cyan-500/40' },
];

const START_TIME_OPTIONS: string[] = Array.from({ length: 48 }, (_, i) => {
  const h = String(Math.floor(i / 2)).padStart(2, '0');
  const m = i % 2 === 0 ? '00' : '30';
  return `${h}:${m}`;
});

const END_TIME_OPTIONS: string[] = [...START_TIME_OPTIONS.slice(1), '24:00'];

const QUICK_INTERVALS = [15, 30, 60, 120, 300, 600];

const NEW_WINDOW_PRESETS: Array<Omit<PollScheduleProfile, 'id' | 'sort_order'>> = [
  {
    name: 'Night Quiet Hours',
    start_time: '00:00',
    end_time: '07:00',
    poll_interval_seconds: 300,
    enabled: true,
  },
  {
    name: 'Peak Evening',
    start_time: '18:00',
    end_time: '22:30',
    poll_interval_seconds: 30,
    enabled: true,
  },
  {
    name: 'Morning Commute',
    start_time: '07:00',
    end_time: '09:30',
    poll_interval_seconds: 45,
    enabled: true,
  },
  {
    name: 'Late Night',
    start_time: '23:00',
    end_time: '06:00',
    poll_interval_seconds: 240,
    enabled: true,
  },
];

function formatSecondsHuman(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${s}s (${mins}m)` : `${s}s (${mins}m ${rem}s)`;
}

function formatShortInterval(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s % 60 === 0 && s >= 60) return `${s / 60}m`;
  return `${s}s`;
}

function buildTimeOptions(base: string[], current: string): string[] {
  if (!current || base.includes(current)) return base;
  return [...base, current].sort();
}

export function SettingsView({
  settings,
  watches,
  isLoading,
  onSave,
}: SettingsViewProps) {
  const [mergeNormalAndTypo, setMergeNormalAndTypo] = useState<boolean>(true);
  const [autoPredictCategory, setAutoPredictCategory] = useState<boolean>(true);
  const [batchSameMarketplace, setBatchSameMarketplace] = useState<boolean>(false);
  const [aspectEvery, setAspectEvery] = useState<number>(3);
  const [timezone, setTimezone] = useState<string>('UTC');
  const [profiles, setProfiles] = useState<PollScheduleProfile[]>(DEFAULT_POLL_PROFILES);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState<boolean>(false);

  useEffect(() => {
    if (!settings) return;
    setMergeNormalAndTypo(settings.merge_normal_and_typo !== false);
    setAutoPredictCategory(settings.auto_predict_category !== false);
    setBatchSameMarketplace(Boolean(settings.batch_same_marketplace));
    setAspectEvery(Math.max(1, Math.min(20, settings.aspect_poll_every_n_cycles || 3)));
    setTimezone(settings.schedule_timezone || 'UTC');
    setProfiles(
      settings.profiles && settings.profiles.length > 0
        ? settings.profiles.map((p, idx) => ({ ...p, sort_order: idx }))
        : DEFAULT_POLL_PROFILES
    );
    setIsDirty(false);
    setValidationError(null);
  }, [settings]);

  const activeNow = useMemo(
    () => resolveCurrentSchedule(profiles, timezone, new Date(), 60),
    [profiles, timezone]
  );

  const estimatedDailyCalls = useMemo(
    () =>
      estimateDailyApiCalls(watches, activeNow.intervalSeconds, {
        mergeNormalAndTypo,
        batchSameMarketplace,
        aspectPollEveryNCycles: aspectEvery,
        scheduleProfiles: profiles,
      }),
    [watches, activeNow.intervalSeconds, mergeNormalAndTypo, batchSameMarketplace, aspectEvery, profiles]
  );

  const unmergedDailyCalls = useMemo(
    () =>
      estimateDailyApiCalls(watches, activeNow.intervalSeconds, {
        mergeNormalAndTypo: false,
        batchSameMarketplace: false,
        aspectPollEveryNCycles: aspectEvery,
        scheduleProfiles: profiles,
      }),
    [watches, activeNow.intervalSeconds, aspectEvery, profiles]
  );

  const unbatchedDailyCalls = useMemo(
    () =>
      estimateDailyApiCalls(watches, activeNow.intervalSeconds, {
        mergeNormalAndTypo,
        batchSameMarketplace: false,
        aspectPollEveryNCycles: aspectEvery,
        scheduleProfiles: profiles,
      }),
    [watches, activeNow.intervalSeconds, mergeNormalAndTypo, aspectEvery, profiles]
  );

  const enabledWatches = useMemo(() => watches.filter((w) => w.enabled), [watches]);
  const batchSummary = useMemo(() => {
    const keywordWatches = enabledWatches.filter((w) =>
      Boolean(buildMergedKeywordQuery(w.query, w.enable_typo_search, w.aliases))
    );
    const chunks = buildMarketplaceBatchChunks(keywordWatches);
    return {
      keywordWatchCount: keywordWatches.length,
      batchCallCount: chunks.length,
    };
  }, [enabledWatches]);

  const hourlyTimeline = useMemo(() => {
    return Array.from({ length: 24 }, (_, hour) => {
      const minute = hour * 60 + 15;
      const resolved = resolveScheduleAtMinute(profiles, minute, 60);
      const matchIndex = profiles.findIndex(
        (p) => p.enabled && p.name === resolved.profileName && p.poll_interval_seconds === resolved.intervalSeconds
      );
      const color = PROFILE_PALETTE[(matchIndex >= 0 ? matchIndex : 0) % PROFILE_PALETTE.length];
      return {
        hour,
        label: `${String(hour).padStart(2, '0')}:00`,
        profileName: resolved.profileName,
        intervalSeconds: resolved.intervalSeconds,
        color,
      };
    });
  }, [profiles]);

  const quotaPct = Math.min(100, Math.round((estimatedDailyCalls / DAILY_API_LIMIT) * 100));
  const overCap = estimatedDailyCalls > DAILY_API_LIMIT;

  const updateProfile = (index: number, patch: Partial<PollScheduleProfile>) => {
    setProfiles((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
    setIsDirty(true);
    setValidationError(null);
  };

  const handleAddWindow = () => {
    if (profiles.length >= 12) return;
    const existingNames = new Set(profiles.map((p) => p.name.toLowerCase()));
    const preset =
      NEW_WINDOW_PRESETS.find((candidate) => !existingNames.has(candidate.name.toLowerCase())) ?? {
        name: `Time Window ${profiles.length + 1}`,
        start_time: '09:00',
        end_time: '17:00',
        poll_interval_seconds: 60,
        enabled: true,
      };
    setProfiles((prev) => [...prev, { ...preset, sort_order: prev.length }]);
    setIsDirty(true);
    setValidationError(null);
  };

  const handleRemoveWindow = (index: number) => {
    if (profiles.length <= 1) return;
    setProfiles((prev) => prev.filter((_, i) => i !== index));
    setIsDirty(true);
    setValidationError(null);
  };

  const handleReset = () => {
    if (!settings) return;
    setMergeNormalAndTypo(settings.merge_normal_and_typo !== false);
    setAutoPredictCategory(settings.auto_predict_category !== false);
    setBatchSameMarketplace(Boolean(settings.batch_same_marketplace));
    setAspectEvery(Math.max(1, Math.min(20, settings.aspect_poll_every_n_cycles || 3)));
    setTimezone(settings.schedule_timezone || 'UTC');
    setProfiles(
      settings.profiles && settings.profiles.length > 0
        ? settings.profiles.map((p, idx) => ({ ...p, sort_order: idx }))
        : DEFAULT_POLL_PROFILES
    );
    setIsDirty(false);
    setValidationError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (profiles.length === 0) {
      setValidationError('At least one polling time window is required.');
      return;
    }
    if (!profiles.some((p) => p.enabled)) {
      setValidationError('Enable at least one polling time window.');
      return;
    }
    for (let i = 0; i < profiles.length; i++) {
      if (!profiles[i].name.trim()) {
        setValidationError(`Time window #${i + 1} needs a name.`);
        return;
      }
    }

    setValidationError(null);
    setIsSaving(true);
    try {
      const ok = await onSave({
        merge_normal_and_typo: mergeNormalAndTypo,
        auto_predict_category: autoPredictCategory,
        batch_same_marketplace: batchSameMarketplace,
        aspect_poll_every_n_cycles: aspectEvery,
        schedule_timezone: timezone,
        profiles: profiles.map((p, idx) => ({
          name: p.name.trim(),
          start_time: p.start_time,
          end_time: p.end_time,
          poll_interval_seconds: Math.max(10, Math.min(3600, Math.round(p.poll_interval_seconds))),
          enabled: p.enabled,
          sort_order: idx,
        })),
      });
      if (ok) {
        setIsDirty(false);
      }
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading && !settings) {
    return (
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
        Loading poller settings from SQLite...
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
      {/* Live Quota Projection Header */}
      <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-sky-400" aria-hidden="true" />
              <h1 className="text-lg font-semibold text-white tracking-tight">
                Poller Settings &amp; Schedule
              </h1>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Stored in SQLite. Saving updates the live background poller immediately without restarting Docker.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {isDirty && (
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 border border-slate-700 rounded-lg hover:bg-slate-800 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Reset
              </button>
            )}
            <button
              type="submit"
              data-testid="save-settings-btn"
              disabled={isSaving}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap"
            >
              <Save className="w-4 h-4" aria-hidden="true" />
              {isSaving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-800">
          <div className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800">
            <span className="text-[11px] text-slate-400 block">Active Schedule Now ({timezone})</span>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                data-testid="settings-active-interval"
                className="font-mono tabular-nums text-base font-semibold text-white"
              >
                every {formatSecondsHuman(activeNow.intervalSeconds)}
              </span>
            </div>
            <span className="text-xs text-sky-400 truncate block mt-0.5">
              {activeNow.profileName}
            </span>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">Projected Daily Browse Calls</span>
              <span className="text-[11px] font-mono text-slate-400">
                {enabledWatches.length} active {enabledWatches.length === 1 ? 'watch' : 'watches'}
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                data-testid="settings-projected-daily"
                className={`font-mono tabular-nums text-base font-semibold ${
                  overCap ? 'text-amber-400' : 'text-emerald-400'
                }`}
              >
                {estimatedDailyCalls.toLocaleString()} / {DAILY_API_LIMIT.toLocaleString()}
              </span>
              {overCap && (
                <span className="text-[11px] font-medium text-amber-400">Over daily cap</span>
              )}
            </div>
            <div className="mt-2 h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${
                  overCap ? 'bg-amber-500' : quotaPct >= 80 ? 'bg-sky-400' : 'bg-emerald-500'
                }`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800">
            <span className="text-[11px] text-slate-400 block">Active API Optimizations</span>
            <ul className="mt-1 space-y-0.5 text-xs text-slate-300">
              <li>
                <span className={mergeNormalAndTypo ? 'text-emerald-400 font-medium' : 'text-slate-400 font-medium'}>
                  Option 1:
                </span>{' '}
                {mergeNormalAndTypo
                  ? 'Normal + Typo/Alias merged (1 call)'
                  : 'Normal + Typo/Alias split (2 calls)'}
              </li>
              <li>
                <span className={autoPredictCategory ? 'text-cyan-400 font-medium' : 'text-slate-400 font-medium'}>
                  Auto-Category:
                </span>{' '}
                {autoPredictCategory
                  ? 'Dominant category ON (24h cache)'
                  : 'OFF (all categories shown)'}
              </li>
              <li>
                <span className={batchSameMarketplace ? 'text-sky-400 font-medium' : 'text-slate-400 font-medium'}>
                  Option 2:
                </span>{' '}
                {batchSameMarketplace
                  ? `Marketplace batching ON (${batchSummary.keywordWatchCount} → ${batchSummary.batchCallCount} call/cycle)`
                  : 'Marketplace batching OFF (per-watch calls)'}
              </li>
              <li>
                <span className="text-amber-300 font-medium">Option 3:</span> Aspect sub-query every{' '}
                {aspectEvery === 1 ? 'cycle' : `${aspectEvery} cycles`}
              </li>
            </ul>
          </div>
        </div>

        {validationError && (
          <p role="alert" className="mt-4 text-xs font-medium text-rose-400">
            {validationError}
          </p>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: API Call Reduction Optimizations */}
        <section className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              <h2 className="text-base font-semibold text-white">API Quota Optimizations</h2>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Reduce daily eBay Browse API calls while keeping fast detection on newly listed items.
            </p>
          </div>

          {/* Option 1 */}
          <div className="p-4 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-2.5">
            <label
              htmlFor="setting-merge-normal-typo"
              className="flex items-start justify-between gap-3 cursor-pointer"
            >
              <div>
                <span className="text-sm font-medium text-white flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  Merge Normal + Typo/Alias Query (Optional)
                </span>
                <span className="text-xs text-slate-400 block mt-1 leading-relaxed">
                  Combines your primary query, auto-typos, and aliases into 1 single eBay OR-query{' '}
                  <code className="font-mono text-slate-300">(query,typo1,alias1,...)</code> with{' '}
                  <code className="font-mono text-slate-300">limit=100</code>, then tags{' '}
                  <span className="text-sky-300">Normal</span> vs{' '}
                  <span className="text-amber-300">Typo/Alias</span> locally (50% fewer calls). Uncheck to run plain native Normal search and Typo/Alias as 2 separate calls.
                </span>
              </div>
              <input
                id="setting-merge-normal-typo"
                data-testid="setting-merge-normal-typo"
                type="checkbox"
                checked={mergeNormalAndTypo}
                onChange={(e) => {
                  setMergeNormalAndTypo(e.target.checked);
                  setIsDirty(true);
                }}
                className="mt-1 w-4 h-4 rounded border-slate-600 bg-[#0B0F17] accent-emerald-500 shrink-0"
              />
            </label>
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[0.6875rem] font-mono text-slate-400">
              <span>
                {batchSameMarketplace
                  ? 'Bundled regions always combine keyword + typo terms'
                  : mergeNormalAndTypo
                  ? '1 call/poll for typo-enabled watches'
                  : '2 calls/poll (native Normal + separate Typo OR)'}
              </span>
              {!batchSameMarketplace && mergeNormalAndTypo && unmergedDailyCalls > estimatedDailyCalls && (
                <span className="text-emerald-400 shrink-0">
                  Saves {(unmergedDailyCalls - estimatedDailyCalls).toLocaleString()} calls/day
                </span>
              )}
            </div>
          </div>

          {/* Auto-Predicted Dominant Category ID */}
          <div className="p-4 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-2.5">
            <label
              htmlFor="setting-auto-predict-category"
              className="flex items-start justify-between gap-3 cursor-pointer"
            >
              <div>
                <span className="text-sm font-medium text-white block">
                  Auto-Predict Dominant Category ID (Optional)
                </span>
                <span className="text-xs text-slate-400 block mt-0.5 leading-relaxed">
                  When a watch leaves <code className="font-mono text-slate-300">Category IDs</code> blank on an OR-query (typos/aliases or regional batching), runs 1 cached (24h) lookup to narrow to eBay&apos;s dominant category (e.g. Graphics Cards <code className="font-mono text-slate-300">27386</code>). Uncheck to include cross-category listings like laptops, bundles, or miscategorized bargains.
                </span>
              </div>
              <input
                id="setting-auto-predict-category"
                data-testid="setting-auto-predict-category"
                type="checkbox"
                checked={autoPredictCategory}
                onChange={(e) => {
                  setAutoPredictCategory(e.target.checked);
                  setIsDirty(true);
                }}
                className="mt-1 w-4 h-4 rounded border-slate-600 bg-[#0B0F17] accent-cyan-500 shrink-0"
              />
            </label>
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[0.6875rem] font-mono text-slate-400">
              <span>
                {autoPredictCategory
                  ? 'Locks OR-queries to dominant category (24h cache)'
                  : 'Searches all categories when Category IDs is blank'}
              </span>
              <span className="text-slate-500 shrink-0">Manual IDs always win</span>
            </div>
          </div>

          {/* Option 2 */}
          <div className="p-4 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-2.5">
            <label
              htmlFor="setting-batch-marketplace"
              className="flex items-start justify-between gap-3 cursor-pointer"
            >
              <div>
                <span className="text-sm font-medium text-white block">
                  Bundle Watches by eBay Region (Optional)
                </span>
                <span className="text-xs text-slate-400 block mt-0.5 leading-relaxed">
                  Combines multiple seeded keyword watches sharing the same marketplace (e.g.{' '}
                  <code className="font-mono text-slate-300">EBAY_GB</code>) into 1 single-page{' '}
                  <code className="font-mono text-slate-300">limit=200</code> call (zero pagination), then strictly enforces each watch&apos;s exact min/max price, condition, buying options, category, and excludes locally.
                </span>
              </div>
              <input
                id="setting-batch-marketplace"
                data-testid="setting-batch-marketplace"
                type="checkbox"
                checked={batchSameMarketplace}
                onChange={(e) => {
                  setBatchSameMarketplace(e.target.checked);
                  setIsDirty(true);
                }}
                className="mt-1 w-4 h-4 rounded border-slate-600 bg-[#0B0F17] accent-sky-500 shrink-0"
              />
            </label>
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>First-run seeding stays 1-by-1 per watch</span>
              {unbatchedDailyCalls > estimatedDailyCalls && batchSameMarketplace && (
                <span className="text-emerald-400">
                  Saves {(unbatchedDailyCalls - estimatedDailyCalls).toLocaleString()} calls/day
                </span>
              )}
            </div>
          </div>

          {/* Option 3 */}
          <div className="p-4 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="setting-aspect-cycles"
                className="text-sm font-medium text-white"
              >
                Aspect Sub-Query Frequency
              </label>
              <span
                data-testid="setting-aspect-cycles-value"
                className="font-mono tabular-nums text-xs font-semibold text-amber-300"
              >
                {aspectEvery === 1 ? 'Every cycle (1×)' : `Every ${aspectEvery} cycles`}
              </span>
            </div>
            <input
              id="setting-aspect-cycles"
              data-testid="setting-aspect-cycles"
              type="range"
              min={1}
              max={10}
              step={1}
              value={aspectEvery}
              onChange={(e) => {
                setAspectEvery(Number(e.target.value));
                setIsDirty(true);
              }}
              className="w-full accent-amber-400 cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>1× (every poll)</span>
              <span>3× (recommended)</span>
              <span>5×</span>
              <span>10×</span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Keyword-less <code className="font-mono text-slate-300">aspect_filter</code> searches catch hidden listings that lack title keywords. Running them every {aspectEvery} {aspectEvery === 1 ? 'cycle' : 'cycles'} keeps keyword alerts instant while saving{' '}
              {aspectEvery === 1 ? '0%' : `${Math.round((1 - 1 / aspectEvery) * 100)}%`} of aspect API calls.
            </p>
          </div>
        </section>

        {/* Right: Polling Frequency Schedule & Time Interval Profiles */}
        <section className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-800">
            <div>
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-sky-400" aria-hidden="true" />
                <h2 className="text-base font-semibold text-white">
                  Polling Frequency Schedule
                </h2>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Layer shorter quiet or peak windows over your default whole-day profile. Shorter windows automatically take priority.
              </p>
            </div>

            <div className="flex items-center gap-2.5">
              <label htmlFor="schedule-timezone" className="sr-only">
                Schedule Timezone
              </label>
              <select
                id="schedule-timezone"
                data-testid="schedule-timezone"
                value={timezone}
                onChange={(e) => {
                  setTimezone(e.target.value);
                  setIsDirty(true);
                }}
                className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-200 focus:outline-none focus:border-sky-500"
              >
                {!SCHEDULE_TIMEZONES.includes(timezone) && (
                  <option value={timezone}>{timezone}</option>
                )}
                {SCHEDULE_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>

              <button
                type="button"
                data-testid="add-time-window-btn"
                onClick={handleAddWindow}
                disabled={profiles.length >= 12}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
                Add Time Window
              </button>
            </div>
          </div>

          {/* 24-Hour Schedule Visual Timeline */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>24-Hour Active Schedule Preview ({timezone})</span>
              <span className="font-mono text-slate-500">00:00 → 24:00</span>
            </div>
            <div
              data-testid="schedule-timeline"
              className="grid grid-cols-12 sm:grid-cols-24 gap-0.5 p-1.5 rounded-lg bg-[#0B0F17] border border-slate-800"
              style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
            >
              {hourlyTimeline.map((slot) => (
                <div
                  key={slot.hour}
                  title={`${slot.label}–${String(slot.hour + 1).padStart(2, '0')}:00 · ${slot.profileName} (every ${slot.intervalSeconds}s)`}
                  className="flex flex-col items-center gap-1 group"
                >
                  <div
                    className={`w-full h-5 rounded-sm ${slot.color.bg} transition-opacity group-hover:opacity-100 opacity-90`}
                  />
                  {slot.hour % 4 === 0 ? (
                    <span className="text-[9px] font-mono tabular-nums text-slate-500">
                      {String(slot.hour).padStart(2, '0')}
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono text-transparent select-none">·</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Time Interval Profile Cards */}
          <div data-testid="schedule-profiles-list" className="space-y-3">
            {profiles.map((profile, idx) => {
              const color = PROFILE_PALETTE[idx % PROFILE_PALETTE.length];
              const startOptions = buildTimeOptions(START_TIME_OPTIONS, profile.start_time);
              const endOptions = buildTimeOptions(END_TIME_OPTIONS, profile.end_time);
              const canDelete = profiles.length > 1;
              const isOvernight =
                profile.end_time !== '24:00' &&
                profile.start_time > profile.end_time;

              return (
                <div
                  key={idx}
                  data-testid="schedule-profile-card"
                  className={`p-4 rounded-lg bg-[#0B0F17] border transition-colors space-y-3.5 ${
                    profile.enabled ? 'border-slate-800' : 'border-slate-800/50 opacity-65'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 flex-1 min-w-[180px]">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          profile.enabled ? color.dot : 'bg-slate-600'
                        }`}
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        aria-label={`Time window ${idx + 1} name`}
                        value={profile.name}
                        onChange={(e) => updateProfile(idx, { name: e.target.value })}
                        placeholder="Window name"
                        className="w-full px-2.5 py-1.5 text-sm font-medium bg-[#111827] border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-sky-500"
                      />
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={profile.enabled}
                          onChange={(e) => updateProfile(idx, { enabled: e.target.checked })}
                          className="w-3.5 h-3.5 rounded border-slate-600 bg-[#111827] accent-sky-500"
                        />
                        <span>Enabled</span>
                      </label>

                      <button
                        type="button"
                        onClick={() => handleRemoveWindow(idx)}
                        disabled={!canDelete}
                        aria-label={`Remove ${profile.name || `window ${idx + 1}`}`}
                        title={canDelete ? 'Remove time window' : 'At least one time window is required'}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-950/30 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Start / End Time Selectors */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
                    <div>
                      <label
                        htmlFor={`profile-start-${idx}`}
                        className="block text-[11px] text-slate-400 mb-1"
                      >
                        Start Time
                      </label>
                      <select
                        id={`profile-start-${idx}`}
                        value={profile.start_time}
                        onChange={(e) => updateProfile(idx, { start_time: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-sky-500"
                      >
                        {startOptions.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={`profile-end-${idx}`}
                        className="block text-[11px] text-slate-400 mb-1"
                      >
                        End Time
                      </label>
                      <select
                        id={`profile-end-${idx}`}
                        value={profile.end_time}
                        onChange={(e) => updateProfile(idx, { end_time: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-sky-500"
                      >
                        {endOptions.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="col-span-2 flex items-center justify-between sm:justify-end gap-2 text-xs">
                      {isOvernight && (
                        <span className="text-[11px] font-mono text-amber-300">
                          Overnight window
                        </span>
                      )}
                      <span
                        data-testid={`profile-interval-readout-${idx}`}
                        className={`font-mono tabular-nums font-semibold ${color.text}`}
                      >
                        Poll every {formatSecondsHuman(profile.poll_interval_seconds)}
                      </span>
                    </div>
                  </div>

                  {/* Polling Frequency Slider */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <label htmlFor={`profile-slider-${idx}`}>Polling Frequency</label>
                      <div className="flex items-center gap-1.5">
                        {QUICK_INTERVALS.map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => updateProfile(idx, { poll_interval_seconds: sec })}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                              profile.poll_interval_seconds === sec
                                ? 'bg-sky-600 text-white'
                                : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {formatShortInterval(sec)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id={`profile-slider-${idx}`}
                      data-testid={`profile-slider-${idx}`}
                      type="range"
                      min={10}
                      max={600}
                      step={5}
                      value={Math.min(600, Math.max(10, profile.poll_interval_seconds))}
                      onChange={(e) =>
                        updateProfile(idx, { poll_interval_seconds: Number(e.target.value) })
                      }
                      className="w-full accent-sky-500 cursor-pointer"
                    />
                    <div className="flex justify-between text-[10px] font-mono text-slate-500">
                      <span>10s (fastest)</span>
                      <span>60s (1m)</span>
                      <span>300s (5m)</span>
                      <span>600s (10m)</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </form>
  );
}
