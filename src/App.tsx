import { useCallback, useEffect, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import {
  EMPTY_WATCH_DRAFT,
  validateWatchDraft,
  type AppSettings,
  type AppSettingsInput,
  type PreviewResponse,
  type ServerStatus,
  type WatchConfig,
  type WatchDraft,
} from './lib/ebayEngine';
import { StatusBar } from './components/StatusBar';
import { WatchForm } from './components/WatchForm';
import { PreviewPanel } from './components/PreviewPanel';
import { WatchesList } from './components/WatchesList';
import { ProjectFilesView } from './components/ProjectFilesView';
import { DeployGuideView } from './components/DeployGuideView';
import { BrandLogo } from './components/BrandLogo';
import { LogsPanel } from './components/LogsPanel';
import { SettingsView } from './components/SettingsView';
import { ManualView } from './components/ManualView';
import { TroubleshootView } from './components/TroubleshootView';

type ActiveTab = 'monitor' | 'settings' | 'manual' | 'troubleshoot' | 'files' | 'deploy';

interface NotificationToast {
  id: number;
  title: string;
  body: string;
  tone: 'info' | 'push' | 'error';
}

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string' && data.detail) return data.detail;
    if (Array.isArray(data?.detail) && data.detail[0]?.msg) return String(data.detail[0].msg);
  } catch {
    // Ignore non-JSON error body
  }
  return fallback;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('monitor');
  const [watches, setWatches] = useState<WatchConfig[]>([]);
  const [watchesLoading, setWatchesLoading] = useState<boolean>(true);
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState<boolean>(true);

  const [draft, setDraft] = useState<WatchDraft>(EMPTY_WATCH_DRAFT);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [hiddenGemOpen, setHiddenGemOpen] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState<boolean>(false);
  const [isRefreshingQuota, setIsRefreshingQuota] = useState<boolean>(false);
  const [toast, setToast] = useState<NotificationToast | null>(null);

  const pushToast = useCallback((next: Omit<NotificationToast, 'id'>) => {
    setToast({ ...next, id: Date.now() });
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      if (!res.ok) return;
      const data = (await res.json()) as ServerStatus;
      setServerStatus(data);
    } catch {
      // Keep previous status if transient network error
    }
  }, []);

  const handleRefreshQuota = useCallback(async () => {
    setIsRefreshingQuota(true);
    try {
      const res = await fetch('/api/quota/refresh', { method: 'POST' });
      if (!res.ok) {
        const msg = await parseErrorDetail(res, 'Could not refresh eBay API quota.');
        pushToast({ title: 'Quota refresh failed', body: msg, tone: 'error' });
        return;
      }
      const snap = (await res.json()) as {
        used_count: number;
        daily_limit: number;
        remaining: number;
      };
      await fetchStatus();
      pushToast({
        title: 'eBay API quota synced',
        body: `${snap.used_count.toLocaleString()} / ${snap.daily_limit.toLocaleString()} used (${snap.remaining.toLocaleString()} remaining).`,
        tone: 'info',
      });
    } catch (err) {
      pushToast({
        title: 'Quota refresh failed',
        body: err instanceof Error ? err.message : 'Network error.',
        tone: 'error',
      });
    } finally {
      setIsRefreshingQuota(false);
    }
  }, [fetchStatus, pushToast]);

  const fetchWatches = useCallback(async () => {
    try {
      const res = await fetch('/api/watches');
      if (!res.ok) throw new Error('Failed to load watches.');
      const data = (await res.json()) as WatchConfig[];
      setWatches(data);
    } catch (err) {
      pushToast({
        title: 'Could not load watches',
        body: err instanceof Error ? err.message : 'Server request failed.',
        tone: 'error',
      });
    } finally {
      setWatchesLoading(false);
    }
  }, [pushToast]);

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/settings');
      if (!res.ok) return;
      const data = (await res.json()) as AppSettings;
      setAppSettings(data);
    } catch {
      // Keep previous settings if transient error
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const handleSaveSettings = useCallback(
    async (payload: AppSettingsInput): Promise<boolean> => {
      try {
        const res = await fetch('/api/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const msg = await parseErrorDetail(res, 'Failed to save settings.');
          pushToast({ title: 'Could not save settings', body: msg, tone: 'error' });
          return false;
        }
        const saved = (await res.json()) as AppSettings;
        setAppSettings(saved);
        await fetchStatus();
        pushToast({
          title: 'Poller settings saved',
          body: `Active window: "${saved.active_profile_name ?? 'Schedule'}" @ every ${saved.active_poll_interval_seconds ?? 60}s.`,
          tone: 'info',
        });
        return true;
      } catch (err) {
        pushToast({
          title: 'Could not save settings',
          body: err instanceof Error ? err.message : 'Network error.',
          tone: 'error',
        });
        return false;
      }
    },
    [fetchStatus, pushToast]
  );

  useEffect(() => {
    void Promise.all([fetchWatches(), fetchStatus(), fetchSettings()]);
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [fetchWatches, fetchStatus, fetchSettings]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const resetBuilder = () => {
    setEditingId(null);
    setDraft(EMPTY_WATCH_DRAFT);
    setFormError(null);
    setActiveTab('monitor');
  };

  const handleDraftChange = (patch: Partial<WatchDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    if (formError) setFormError(null);
  };

  const buildRequestPayload = (d: WatchDraft) => ({
    name: d.name.trim(),
    query: d.query.trim(),
    marketplace_id: d.marketplace_id,
    category_ids: d.category_ids.trim(),
    min_price: d.min_price.trim() === '' ? null : Number(d.min_price),
    max_price: d.max_price.trim() === '' ? null : Number(d.max_price),
    buying_options: d.buying_options.join(','),
    condition_ids: d.condition_ids.trim(),
    enable_typo_search: d.enable_typo_search,
    aliases: d.aliases.trim(),
    aspect_filter: d.aspect_filter.trim(),
    exclude_keywords: d.exclude_keywords.trim(),
    ntfy_topic: d.ntfy_topic.trim(),
  });

  const handlePreview = async () => {
    const err = validateWatchDraft(draft, false);
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);
    setPreviewError(null);
    setIsPreviewLoading(true);

    try {
      const res = await fetch('/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequestPayload(draft)),
      });
      if (!res.ok) {
        const msg = await parseErrorDetail(res, `Preview failed (HTTP ${res.status}).`);
        setPreview(null);
        setPreviewError(msg);
        return;
      }
      const data = (await res.json()) as PreviewResponse;
      setPreview(data);
      void fetchStatus();
    } catch (e) {
      setPreview(null);
      setPreviewError(e instanceof Error ? e.message : 'Network error calling /api/preview.');
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleSaveWatch = async () => {
    const err = validateWatchDraft(draft, true);
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);

    const isEdit = editingId !== null;
    const url = isEdit ? `/api/watches/${editingId}` : '/api/watches';
    const method = isEdit ? 'PUT' : 'POST';

    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequestPayload(draft)),
      });
      if (!res.ok) {
        const msg = await parseErrorDetail(res, 'Failed to save watch.');
        setFormError(msg);
        return;
      }
      const saved = (await res.json()) as WatchConfig;
      pushToast({
        title: isEdit ? `Updated "${saved.name}"` : `Saved "${saved.name}"`,
        body: isEdit
          ? 'Updated watch in SQLite.'
          : 'First background poll will seed seen_items silently without flooding alerts.',
        tone: 'info',
      });
      setEditingId(null);
      setDraft(EMPTY_WATCH_DRAFT);
      await Promise.all([fetchWatches(), fetchStatus()]);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Failed to save watch.');
    }
  };

  const handleEditWatch = (watch: WatchConfig) => {
    setEditingId(watch.id);
    setDraft({
      name: watch.name,
      query: watch.query,
      marketplace_id: watch.marketplace_id,
      category_ids: watch.category_ids,
      min_price: watch.min_price !== null ? String(watch.min_price) : '',
      max_price: watch.max_price !== null ? String(watch.max_price) : '',
      buying_options: watch.buying_options
        ? watch.buying_options.split(',').map((s) => s.trim()).filter(Boolean)
        : [],
      condition_ids: watch.condition_ids,
      enable_typo_search: watch.enable_typo_search,
      aliases: watch.aliases,
      aspect_filter: watch.aspect_filter,
      exclude_keywords: watch.exclude_keywords,
      ntfy_topic: watch.ntfy_topic,
    });
    if (
      watch.enable_typo_search ||
      watch.aliases.trim() ||
      watch.aspect_filter.trim() ||
      watch.exclude_keywords.trim()
    ) {
      setHiddenGemOpen(true);
    }
    setFormError(null);
    setActiveTab('monitor');
  };

  const handleToggleEnabled = async (watch: WatchConfig) => {
    const nextEnabled = !watch.enabled;
    try {
      const res = await fetch(`/api/watches/${watch.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!res.ok) {
        const msg = await parseErrorDetail(res, 'Failed to update watch status.');
        pushToast({ title: 'Update failed', body: msg, tone: 'error' });
        return;
      }
      pushToast({
        title: nextEnabled ? `Resumed "${watch.name}"` : `Paused "${watch.name}"`,
        body: nextEnabled
          ? 'Watch is active in the live background poll loop.'
          : 'Watch paused and excluded from daily API calls.',
        tone: 'info',
      });
      await Promise.all([fetchWatches(), fetchStatus()]);
    } catch (e) {
      pushToast({
        title: 'Update failed',
        body: e instanceof Error ? e.message : 'Network error.',
        tone: 'error',
      });
    }
  };

  const handleTestPush = async (watch: WatchConfig) => {
    try {
      const res = await fetch('/api/test-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ntfy_topic: watch.ntfy_topic,
          watch_name: watch.name,
        }),
      });
      if (!res.ok) {
        const msg = await parseErrorDetail(res, 'Test push failed.');
        pushToast({
          title: `Test Push failed (ntfy/${watch.ntfy_topic})`,
          body: msg,
          tone: 'error',
        });
        return;
      }
      pushToast({
        title: `Test Push sent to ntfy/${watch.ntfy_topic}`,
        body: `Delivered Priority 4 test alert for "${watch.name}".`,
        tone: 'push',
      });
    } catch (e) {
      pushToast({
        title: 'Test Push failed',
        body: e instanceof Error ? e.message : 'Network error.',
        tone: 'error',
      });
    }
  };

  const handleDeleteWatch = async (watch: WatchConfig) => {
    try {
      const res = await fetch(`/api/watches/${watch.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const msg = await parseErrorDetail(res, 'Failed to delete watch.');
        pushToast({ title: 'Delete failed', body: msg, tone: 'error' });
        return;
      }
      if (editingId === watch.id) {
        setEditingId(null);
        setDraft(EMPTY_WATCH_DRAFT);
      }
      pushToast({
        title: `Deleted "${watch.name}"`,
        body: 'Removed watch and cascaded seen_items records from SQLite.',
        tone: 'info',
      });
      await Promise.all([fetchWatches(), fetchStatus()]);
    } catch (e) {
      pushToast({
        title: 'Delete failed',
        body: e instanceof Error ? e.message : 'Network error.',
        tone: 'error',
      });
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-slate-800 bg-[#0E131F]">
        <div className="max-w-[87.5rem] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="#monitor"
            aria-label="eBay Watch"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('monitor');
            }}
            className="inline-flex items-center whitespace-nowrap shrink-0"
          >
            <BrandLogo />
          </a>

          <nav aria-label="Primary navigation" className="flex items-center gap-4 sm:gap-6 text-xs sm:text-sm font-medium min-w-0">
            <button
              type="button"
              onClick={() => setActiveTab('monitor')}
              aria-current={activeTab === 'monitor' ? 'page' : undefined}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'monitor'
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              Monitor
            </button>
            <button
              type="button"
              data-testid="nav-settings"
              onClick={() => setActiveTab('settings')}
              aria-current={activeTab === 'settings' ? 'page' : undefined}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'settings'
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              Settings
            </button>
            <button
              type="button"
              data-testid="nav-manual"
              onClick={() => setActiveTab('manual')}
              aria-current={activeTab === 'manual' ? 'page' : undefined}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'manual'
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              Manual
            </button>
            <button
              type="button"
              data-testid="nav-troubleshoot"
              onClick={() => setActiveTab('troubleshoot')}
              aria-current={activeTab === 'troubleshoot' ? 'page' : undefined}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'troubleshoot'
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              Troubleshoot
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('files')}
              aria-current={activeTab === 'files' ? 'page' : undefined}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'files'
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              <span className="hidden sm:inline">Project Files</span>
              <span className="sm:hidden">Files</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('deploy')}
              aria-current={activeTab === 'deploy' ? 'page' : undefined}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'deploy'
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              <span className="hidden sm:inline">Deploy Guide</span>
              <span className="sm:hidden">Deploy</span>
            </button>
          </nav>
        </div>
      </header>

      {/* Live Top Status Bar */}
      <StatusBar
        status={serverStatus}
        isRefreshingQuota={isRefreshingQuota}
        onRefreshQuota={() => void handleRefreshQuota()}
      />

      {/* Main Content */}
      <main className="flex-1 max-w-[87.5rem] w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'monitor' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 flex flex-col gap-6">
              <WatchForm
                draft={draft}
                editingId={editingId}
                hiddenGemOpen={hiddenGemOpen}
                formError={formError}
                isPreviewLoading={isPreviewLoading}
                onChange={handleDraftChange}
                onToggleHiddenGem={() => setHiddenGemOpen((v) => !v)}
                onPreview={() => void handlePreview()}
                onSave={() => void handleSaveWatch()}
                onCancelEdit={resetBuilder}
              />
              <PreviewPanel
                preview={preview}
                isLoading={isPreviewLoading}
                error={previewError}
              />
            </div>

            <div className="lg:col-span-5 flex flex-col gap-6">
              <WatchesList
                watches={watches}
                isLoading={watchesLoading}
                editingId={editingId}
                mergeNormalAndTypo={appSettings?.merge_normal_and_typo ?? true}
                onRefresh={() => void Promise.all([fetchWatches(), fetchStatus()])}
                onEdit={handleEditWatch}
                onToggleEnabled={(w) => void handleToggleEnabled(w)}
                onTestPush={(w) => void handleTestPush(w)}
                onDelete={(w) => void handleDeleteWatch(w)}
              />
              <LogsPanel />
            </div>
          </div>
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={appSettings}
            watches={watches}
            isLoading={settingsLoading}
            onSave={handleSaveSettings}
          />
        )}

        {activeTab === 'manual' && (
          <ManualView onNavigate={(tab) => setActiveTab(tab)} />
        )}

        {activeTab === 'troubleshoot' && <TroubleshootView watches={watches} />}

        {activeTab === 'files' && <ProjectFilesView />}

        {activeTab === 'deploy' && (
          <DeployGuideView
            watches={watches}
            serverPollIntervalSeconds={serverStatus?.poll_interval_seconds ?? 60}
          />
        )}
      </main>

      {/* Notification Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-50 max-w-sm w-[calc(100%-2rem)] rounded-xl p-4 shadow-2xl border ${
            toast.tone === 'error'
              ? 'bg-rose-950/95 border-rose-800'
              : 'bg-[#111827] border-slate-700'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              {toast.tone === 'push' && (
                <BellRing className="w-4 h-4 text-sky-400 mt-0.5 shrink-0" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white break-words">{toast.title}</p>
                <p className="text-xs text-slate-300 mt-1">{toast.body}</p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-slate-200 p-0.5"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
