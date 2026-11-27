import { useMemo, useState } from 'react';
import { Check, Copy, Download, GitBranch, ShieldCheck, Smartphone, Terminal } from 'lucide-react';
import {
  DAILY_API_LIMIT,
  estimateDailyApiCalls,
  type WatchConfig,
} from '../lib/ebayEngine';
import { buildDockgeComposeYaml, type DockgeSourceMode } from '../lib/dockgeCompose';
import { buildScaffoldShellScript } from '../lib/projectFiles';

interface DeployGuideViewProps {
  watches: WatchConfig[];
  serverPollIntervalSeconds: number;
}

interface CommandBlock {
  id: string;
  title: string;
  description: string;
  command: string;
}

const POST_DEPLOY_COMMANDS: CommandBlock[] = [
  {
    id: 'ntfy-users',
    title: 'Post-Deploy ntfy Users, ACL & Bot Token (TrueNAS Shell)',
    description:
      'Run directly in the TrueNAS Shell against the ntfy container (no docker compose needed). Creates your personal admin user for the mobile app and a write-only bot token for ebay-monitor.',
    command: `# 1. Personal admin account (for mobile app & ntfy Web UI)
docker exec -it ntfy ntfy user add --role=admin yourname

# 2. Dedicated publisher account for ebay-monitor
docker exec -it ntfy ntfy user add ebay-bot

# 3. Grant write-only access on eBay alert topics
docker exec ntfy ntfy access ebay-bot 'ebay-*' write-only

# 4. Mint a non-expiring Bearer token (prints tk_...)
docker exec ntfy ntfy token add --label="ebay-monitor" ebay-bot`,
  },
  {
    id: 'apply-token',
    title: 'Paste NTFY_TOKEN into Dockge Compose & Click Deploy',
    description:
      'Copy the printed tk_... token into NTFY_TOKEN= in Dockge’s YAML editor and click Deploy. Then log into ntfy with your admin user and subscribe to your exact watch topic (e.g. ebay-gpus).',
    command: `      - NTFY_TOKEN=tk_your_generated_token_here`,
  },
];

export function DeployGuideView({
  watches,
  serverPollIntervalSeconds,
}: DeployGuideViewProps) {
  const [githubUser, setGithubUser] = useState<string>('');
  const [repoName, setRepoName] = useState<string>('ebay-watch');
  const [sourceMode, setSourceMode] = useState<DockgeSourceMode>('ghcr');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [calcInterval, setCalcInterval] = useState<number>(serverPollIntervalSeconds);

  const composeYaml = useMemo(
    () => buildDockgeComposeYaml({ githubUser, repoName, mode: sourceMode }),
    [githubUser, repoName, sourceMode]
  );

  const estDaily = estimateDailyApiCalls(watches, calcInterval);
  const activeCount = watches.filter((w) => w.enabled).length;
  const overQuota = estDaily > DAILY_API_LIMIT;

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard may be unavailable in restricted sandboxes
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const downloadDockgeInstaller = () => {
    const script = buildScaffoldShellScript();
    const blob = new Blob([script], { type: 'text/x-shellscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'install-dockge-stack.sh';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-8 space-y-6">
        {/* Paste-Only Dockge Compose Generator (GitHub -> GHCR or Direct Git Build) */}
        <section className="bg-[#111827] border border-sky-500/30 rounded-xl p-5 sm:p-6">
          <div className="flex items-start gap-3 pb-4 border-b border-slate-800">
            <GitBranch className="w-5 h-5 text-sky-400 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h1 className="text-lg font-semibold text-white">
                Paste-Only Dockge Compose (No Scripts, No File Copying)
              </h1>
              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                This project includes <code className="font-mono text-sky-300">.github/workflows/docker-publish.yml</code>. Export/push this repo to GitHub once and GitHub Actions automatically builds a free multi-arch image at <code className="font-mono text-slate-200">ghcr.io</code>—then simply paste the generated <code className="font-mono text-slate-200">compose.yaml</code> straight into Dockge. Named Docker volumes handle SQLite permissions automatically.
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="dockge-gh-user"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                GitHub Username
              </label>
              <input
                id="dockge-gh-user"
                type="text"
                value={githubUser}
                onChange={(e) => setGithubUser(e.target.value)}
                placeholder="your-github-username"
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
              />
            </div>

            <div>
              <label
                htmlFor="dockge-gh-repo"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                GitHub Repository Name
              </label>
              <input
                id="dockge-gh-repo"
                type="text"
                value={repoName}
                onChange={(e) => setRepoName(e.target.value)}
                placeholder="ebay-watch"
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label="Dockge image source"
              className="inline-flex rounded-lg border border-slate-700 bg-[#0B0F17] p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={sourceMode === 'ghcr'}
                onClick={() => setSourceMode('ghcr')}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                  sourceMode === 'ghcr'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Prebuilt GHCR Image (Recommended)
              </button>
              <button
                type="button"
                aria-pressed={sourceMode === 'git-build'}
                onClick={() => setSourceMode('git-build')}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                  sourceMode === 'git-build'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Direct GitHub URL Build
              </button>
            </div>

            <button
              type="button"
              onClick={() => copyText('dockge-compose', composeYaml)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-500 text-white transition-colors whitespace-nowrap"
            >
              {copiedId === 'dockge-compose' ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Copied compose.yaml
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy Dockge compose.yaml
                </>
              )}
            </button>
          </div>

          <ol className="mt-4 text-xs text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
            <li>
              Click <strong className="text-white">Save to GitHub</strong> (or push this repo to GitHub).{' '}
              {sourceMode === 'ghcr'
                ? 'Wait ~60s for the GitHub Action to publish to ghcr.io, and set the package to Public under GitHub → Packages (if private).'
                : 'Make the repo Public so Dockge can clone and build directly from GitHub with zero registry setup.'}
            </li>
            <li>
              In <strong className="text-white">Dockge</strong>, click <strong className="text-white">+ Compose</strong>, paste the YAML below, fill in <code className="font-mono text-sky-300">EBAY_CLIENT_ID</code>, <code className="font-mono text-sky-300">EBAY_CLIENT_SECRET</code>, and <code className="font-mono text-sky-300">NTFY_BASE_URL</code>, and click <strong className="text-white">Deploy</strong>.
            </li>
          </ol>

          <pre
            data-testid="dockge-compose-preview"
            className="mt-4 p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-xs font-mono text-slate-200 overflow-x-auto max-h-[380px] overflow-y-auto leading-relaxed"
          >
            {composeYaml}
          </pre>
        </section>

        {/* Post-deploy ntfy CLI */}
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-5 sm:p-6">
          <div className="flex items-center gap-2.5 pb-4 border-b border-slate-800">
            <Terminal className="w-5 h-5 text-sky-400" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-white">
                Post-Deploy ntfy User, ACL &amp; Token Setup
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Run once after first Deploy using Dockge’s built-in Bash terminal on the <code className="font-mono text-slate-300">ntfy</code> container.
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-5">
            {POST_DEPLOY_COMMANDS.map((block) => (
              <div key={block.id} className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">{block.title}</h3>
                    <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">{block.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(block.id, block.command)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedId === block.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </button>
                </div>

                <pre className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
                  {block.command}
                </pre>
              </div>
            ))}
          </div>

          <div className="mt-5 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              Prefer a completely offline local build without GitHub?
            </p>
            <button
              type="button"
              onClick={downloadDockgeInstaller}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download Offline Installer (.sh)
            </button>
          </div>
        </section>
      </div>

      <div className="lg:col-span-4 space-y-6">
        {/* Interactive API Quota Budget Planner */}
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-800">
            <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-white">Browse API Quota Planner</h2>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <div className="flex items-center justify-between text-xs mb-2">
                <label htmlFor="poll-interval-slider" className="text-slate-300 font-medium">
                  What-If POLL_INTERVAL_SECONDS
                </label>
                <span className="font-mono tabular-nums font-semibold text-sky-300">
                  {calcInterval}s
                </span>
              </div>
              <input
                id="poll-interval-slider"
                type="range"
                min={10}
                max={300}
                step={5}
                value={calcInterval}
                onChange={(e) => setCalcInterval(Number(e.target.value))}
                className="w-full accent-sky-500"
              />
              <div className="flex justify-between text-[11px] font-mono text-slate-500 mt-1">
                <span>10s</span>
                <span>60s</span>
                <span>180s</span>
                <span>300s</span>
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Active Watches</span>
                <span className="font-mono tabular-nums text-slate-100">{activeCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Estimated Daily Calls</span>
                <span
                  className={`font-mono tabular-nums font-semibold ${
                    overQuota ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                >
                  {estDaily.toLocaleString()} / {DAILY_API_LIMIT.toLocaleString()}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 pt-1 border-t border-slate-800">
                {overQuota
                  ? 'Exceeds eBay default 5,000 calls/day cap. Increase POLL_INTERVAL_SECONDS or disable extra sub-queries.'
                  : 'Safely within eBay Browse API 5,000 daily call budget.'}
              </p>
            </div>
          </div>
        </section>

        {/* iOS & Apple Watch Cloudflare Checklist */}
        <section className="bg-[#111827] border border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-800">
            <Smartphone className="w-4 h-4 text-sky-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-white">iOS &amp; Apple Watch Push Notes</h2>
          </div>

          <ul className="mt-3 space-y-2.5 text-xs text-slate-300 leading-relaxed">
            <li>
              <strong className="text-white">Cloudflare Tunnel:</strong> Route <code className="font-mono text-sky-300">https://ntfy.yourdomain.com</code> to <code className="font-mono text-slate-200">http://&lt;truenas-ip&gt;:4444</code> (via <code className="font-mono text-slate-200">4444:80</code>), or to <code className="font-mono text-slate-200">http://ntfy:80</code> if sharing <code className="font-mono text-slate-200">cloudflared-net</code>.
            </li>
            <li>
              <strong className="text-white">Instant APNs Wake:</strong> <code className="font-mono text-slate-200">NTFY_UPSTREAM_BASE_URL=https://ntfy.sh</code> relays wake signals to Apple Push without leaking alert contents.
            </li>
            <li>
              <strong className="text-white">Internal Delivery:</strong> <code className="font-mono text-slate-200">ebay-monitor</code> publishes directly over Docker DNS to <code className="font-mono text-slate-200">http://ntfy:80/&lt;topic&gt;</code> (ntfy&apos;s internal container port stays <code className="font-mono text-slate-200">80</code> while host port <code className="font-mono text-slate-200">4444</code> serves Cloudflare Tunnel).
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
