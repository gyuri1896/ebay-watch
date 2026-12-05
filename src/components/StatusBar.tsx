import { RefreshCw } from 'lucide-react';
import { DAILY_API_LIMIT, type ServerStatus } from '../lib/ebayEngine';

interface StatusBarProps {
  status: ServerStatus | null;
  isRefreshingQuota?: boolean;
  onRefreshQuota?: () => void;
}

function formatUtcHm(iso: string | null | undefined): string {
  if (!iso) return '';
  const match = iso.match(/T(\d{2}:\d{2})/);
  return match ? `${match[1]} UTC` : iso;
}

function formatIntervalLabel(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export function StatusBar({
  status,
  isRefreshingQuota = false,
  onRefreshQuota,
}: StatusBarProps) {
  const pollerRunning = status?.poller_running ?? false;
  const pollIntervalSeconds = status?.poll_interval_seconds ?? 20;
  const quotaIntervalSeconds = status?.quota_check_interval_seconds ?? 3600;
  const activeWatches = status?.active_watches ?? 0;
  const totalWatches = status?.total_watches ?? 0;
  const lastPollUtc = status?.last_poll_at
    ? status.last_poll_at.replace('T', ' ').replace('Z', '')
    : 'Waiting...';
  const apiCalls24h = status?.api_calls_24h ?? 0;
  const apiDailyLimit = status?.api_daily_limit ?? DAILY_API_LIMIT;
  const estimatedDailyCalls = status?.estimated_daily_calls ?? 0;
  const quotaSource = status?.api_quota_source ?? 'local_fallback';
  const quotaFetchedHm = formatUtcHm(status?.api_quota_fetched_at);
  const quotaResetHm = formatUtcHm(status?.api_quota_reset_at);

  const usagePct = Math.min(100, Math.round((apiCalls24h / Math.max(1, apiDailyLimit)) * 100));
  const overQuota = estimatedDailyCalls > apiDailyLimit;

  const quotaTooltip =
    quotaSource === 'ebay_api'
      ? `Real eBay getRateLimits quota (checks every ${formatIntervalLabel(quotaIntervalSeconds)}). Synced ${status?.api_quota_fetched_at ?? ''}${status?.api_quota_reset_at ? ` · Resets ${status.api_quota_reset_at}` : ''}`
      : status?.api_quota_error
      ? `eBay getRateLimits error: ${status.api_quota_error}`
      : `Click to query eBay getRateLimits now (auto-checks every ${formatIntervalLabel(quotaIntervalSeconds)})`;

  return (
    <section
      aria-label="Poller status metrics"
      className="border-b border-slate-800 bg-[#111827]"
    >
      <div className="max-w-[87.5rem] mx-auto px-4 sm:px-6 py-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-6 gap-y-3 text-xs">
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-slate-400">Poller Health</span>
          <div className="flex items-center gap-2 font-semibold min-w-0">
            <span className={pollerRunning ? 'text-emerald-400 shrink-0' : 'text-amber-400 shrink-0'}>
              {status ? (pollerRunning ? 'Running' : 'Stopped') : 'Connecting...'}
            </span>
            <span aria-hidden="true" className="text-slate-600 shrink-0">·</span>
            <span
              data-testid="status-poll-interval"
              className="font-mono tabular-nums text-slate-300 font-normal shrink-0"
            >
              every {pollIntervalSeconds}s
            </span>
          </div>
          {status?.active_profile_name && (
            <span
              data-testid="status-active-profile"
              className="text-[0.625rem] font-mono text-slate-500 truncate"
              title={`Active schedule profile: ${status.active_profile_name}`}
            >
              {status.active_profile_name}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-0.5">
          <span className="text-slate-400">Active Watches</span>
          <span
            data-testid="status-active-watches"
            className="font-mono tabular-nums font-semibold text-slate-100"
          >
            {activeWatches} / {totalWatches}
          </span>
        </div>

        <div className="flex flex-col gap-0.5">
          <span className="text-slate-400">Last Poll (UTC)</span>
          <span className="font-mono tabular-nums font-semibold text-slate-100">
            {lastPollUtc}
          </span>
        </div>

        <div className="flex flex-col gap-1" title={quotaTooltip}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-slate-400 truncate">24h eBay API Calls</span>
              {onRefreshQuota && (
                <button
                  type="button"
                  onClick={onRefreshQuota}
                  disabled={isRefreshingQuota}
                  aria-label="Refresh eBay API quota"
                  title="Query eBay getRateLimits now"
                  className="text-slate-400 hover:text-sky-400 disabled:opacity-50 transition-colors p-0.5 rounded"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${isRefreshingQuota ? 'animate-spin text-sky-400' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>
            <span
              data-testid="status-api-calls"
              className="font-mono tabular-nums font-semibold text-slate-100 shrink-0"
            >
              {apiCalls24h.toLocaleString()} / {apiDailyLimit.toLocaleString()}
            </span>
          </div>
          <div className="h-1 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                usagePct >= 85 ? 'bg-amber-500' : 'bg-sky-500'
              }`}
              style={{ width: `${usagePct}%` }}
            />
          </div>
          <div
            data-testid="status-api-quota-meta"
            className="flex items-center justify-between gap-2 text-[0.625rem] text-slate-500 font-mono tabular-nums"
          >
            {quotaSource === 'ebay_api' ? (
              <>
                <span className="text-sky-400/90 truncate">
                  Live API{quotaFetchedHm ? ` · ${quotaFetchedHm}` : ''}
                </span>
                {quotaResetHm && (
                  <span className="shrink-0">resets {quotaResetHm}</span>
                )}
              </>
            ) : status?.api_quota_error ? (
              <span className="text-amber-400/90 truncate">Quota sync retrying</span>
            ) : (
              <span className="truncate">
                Local count · checks every {formatIntervalLabel(quotaIntervalSeconds)}
              </span>
            )}
          </div>
        </div>

        <div
          data-testid="status-est-daily-col"
          className="flex flex-col gap-0.5 lg:items-end lg:text-right"
        >
          <span className="text-slate-400">Est. Daily API Calls</span>
          <div className="flex items-center gap-2 lg:justify-end">
            <span
              data-testid="status-est-daily"
              className={`font-mono tabular-nums font-semibold ${
                overQuota ? 'text-amber-400' : 'text-slate-100'
              }`}
            >
              {estimatedDailyCalls.toLocaleString()} / day
            </span>
            {overQuota && (
              <span className="text-[0.6875rem] font-medium text-amber-400">
                Over cap
              </span>
            )}
          </div>
          {status?.batch_same_marketplace && (
            <span className="text-[0.625rem] font-mono text-sky-400/90">
              Region batching ON
            </span>
          )}
        </div>
      </div>

      {status && !status.ebay_configured && (
        <div
          role="status"
          className="border-t border-amber-500/20 bg-amber-500/10 px-4 sm:px-6 py-2 text-xs text-amber-200"
        >
          <div className="max-w-[87.5rem] mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              Live eBay API credentials not detected on server. Add{' '}
              <code className="font-mono text-amber-100">EBAY_CLIENT_ID</code> and{' '}
              <code className="font-mono text-amber-100">EBAY_CLIENT_SECRET</code> in{' '}
              <strong>Settings → Secrets</strong> (and optional{' '}
              <code className="font-mono text-amber-100">NTFY_BASE_URL</code> /{' '}
              <code className="font-mono text-amber-100">NTFY_TOKEN</code>) to query live eBay listings.
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
