import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw, Terminal, Trash2 } from 'lucide-react';
import type { LogEntry, LogLevel, LogsResponse } from '../lib/ebayEngine';

type LevelFilter = 'ALL' | LogLevel;

function levelColor(level: LogLevel): string {
  if (level === 'ERROR') return 'text-rose-400';
  if (level === 'WARNING') return 'text-amber-300';
  return 'text-sky-400';
}

function sourceColor(source: string): string {
  if (source === 'poller') return 'text-emerald-400/90';
  if (source === 'ntfy') return 'text-amber-300/90';
  if (source === 'quota') return 'text-sky-300/90';
  if (source === 'preview') return 'text-violet-300/90';
  if (source === 'watches') return 'text-cyan-300/90';
  return 'text-slate-400';
}

function shortUtcTime(iso: string): string {
  const m = iso.match(/T(\d{2}:\d{2}:\d{2})/);
  return m ? m[1] : iso;
}

export function LogsPanel() {
  const [expanded, setExpanded] = useState(false);
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('ALL');
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [maxEntries, setMaxEntries] = useState(300);
  const [loading, setLoading] = useState(false);

  const fetchLogs = useCallback(async (level: LevelFilter) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/logs?limit=200&level=${encodeURIComponent(level)}`);
      if (!res.ok) return;
      const data = (await res.json()) as LogsResponse;
      setEntries(data.entries ?? []);
      setTotal(data.total ?? 0);
      setMaxEntries(data.max_entries ?? 300);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!expanded) return;
    void fetchLogs(levelFilter);
    const timer = window.setInterval(() => {
      void fetchLogs(levelFilter);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [expanded, levelFilter, fetchLogs]);

  const handleClear = async () => {
    try {
      const res = await fetch('/api/logs', { method: 'DELETE' });
      if (res.ok) {
        setEntries([]);
        setTotal(0);
      }
    } catch {
      // Ignore
    }
  };

  return (
    <section
      aria-label="Activity Logs"
      className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6"
    >
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex items-center gap-2.5 text-left min-w-0 group"
        >
          <Terminal className="w-4 h-4 text-slate-400 group-hover:text-sky-400 transition-colors shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white group-hover:text-sky-300 transition-colors">
              Activity Logs
            </h2>
            <p className="text-xs text-slate-400 truncate">
              In-memory ring buffer (last {maxEntries} events, zero disk write)
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-label={expanded ? 'Collapse activity logs' : 'Expand activity logs'}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-300 border border-slate-700 rounded-md hover:bg-slate-800 transition-colors shrink-0"
        >
          <span>{expanded ? 'Hide' : 'Show'}</span>
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {expanded && (
        <div className="mt-4 pt-4 border-t border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1" role="group" aria-label="Filter log level">
              {(['ALL', 'INFO', 'WARNING', 'ERROR'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  aria-pressed={levelFilter === lvl}
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors ${
                    levelFilter === lvl
                      ? 'bg-sky-600/20 border-sky-500/60 text-sky-200'
                      : 'border-slate-700/80 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  {lvl === 'WARNING' ? 'Warn' : lvl === 'ALL' ? 'All' : lvl === 'INFO' ? 'Info' : 'Error'}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-mono tabular-nums text-slate-500 mr-1">
                {entries.length}/{total}
              </span>
              <button
                type="button"
                onClick={() => void fetchLogs(levelFilter)}
                disabled={loading}
                aria-label="Refresh logs"
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-300 border border-slate-700 rounded hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => void handleClear()}
                aria-label="Clear logs"
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-400 border border-slate-700 rounded hover:text-rose-300 hover:border-rose-900/70 hover:bg-rose-950/40"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                Clear
              </button>
            </div>
          </div>

          <div
            data-testid="logs-viewer"
            className="max-h-96 overflow-y-auto rounded-lg bg-[#0B0F17] border border-slate-800 divide-y divide-slate-800/70 font-mono text-[11px]"
          >
            {entries.length === 0 ? (
              <p className="text-xs font-sans text-slate-500 py-6 text-center">
                No log entries match this filter yet.
              </p>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className="px-3 py-2 flex items-start gap-2 leading-relaxed hover:bg-slate-900/50"
                >
                  <span className="text-slate-500 tabular-nums shrink-0" title={entry.timestamp}>
                    {shortUtcTime(entry.timestamp)}
                  </span>
                  <span className={`font-semibold shrink-0 w-10 ${levelColor(entry.level)}`}>
                    {entry.level === 'WARNING' ? 'WARN' : entry.level}
                  </span>
                  <span className={`shrink-0 ${sourceColor(entry.source)}`}>[{entry.source}]</span>
                  <span className="text-slate-200 break-words min-w-0">{entry.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
}
