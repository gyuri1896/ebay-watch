import { useState } from 'react';
import { Check, Copy, Download, FileCode2, FolderTree } from 'lucide-react';
import { PROJECT_FILES, buildScaffoldShellScript } from '../lib/projectFiles';

export function ProjectFilesView() {
  const [selectedPath, setSelectedPath] = useState<string>(PROJECT_FILES[0].path);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const activeFile =
    PROJECT_FILES.find((f) => f.path === selectedPath) ?? PROJECT_FILES[0];
  const lines = activeFile.content.split('\n');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedPath(activeFile.path);
      setTimeout(() => setCopiedPath(null), 2000);
    } catch {
      // Fallback for restricted clipboard environments
      setCopiedPath(activeFile.path);
      setTimeout(() => setCopiedPath(null), 2000);
    }
  };

  const triggerDownload = (filename: string, content: string, mime = 'text/plain') => {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left File Tree */}
      <aside className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-xl p-5">
        <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-sky-400" aria-hidden="true" />
            <h1 className="text-base font-semibold text-white">Docker Project Tree</h1>
          </div>
          <span className="font-mono tabular-nums text-xs text-slate-400">
            {PROJECT_FILES.length} files
          </span>
        </div>

        <nav aria-label="Project source files" className="mt-3 space-y-1">
          {PROJECT_FILES.map((file) => {
            const active = file.path === activeFile.path;
            const lineCount = file.content.split('\n').length;
            return (
              <button
                key={file.path}
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-3 py-2.5 rounded-lg focus-visible:outline-2 focus-visible:outline-sky-500 ${
                  active
                    ? 'bg-sky-500/15 text-white border border-sky-500/30'
                    : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-medium truncate">
                    <FileCode2
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? 'text-sky-400' : 'text-slate-500'
                      }`}
                      aria-hidden="true"
                    />
                    {file.path}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                    {lineCount}L
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1 line-clamp-1">
                  {file.role}
                </p>
              </button>
            );
          })}
        </nav>

        <div className="mt-5 pt-4 border-t border-slate-800">
          <button
            type="button"
            onClick={() =>
              triggerDownload(
                'install-dockge-stack.sh',
                buildScaffoldShellScript(),
                'text/x-shellscript'
              )
            }
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-500 text-white transition-colors"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download TrueNAS / Dockge Installer (.sh)
          </button>
          <p className="text-[11px] text-slate-400 mt-2">
            Extracts all 9 files directly into your Dockge stacks folder with UID 10001 permissions on <code className="font-mono text-slate-300">data/</code> and local <code className="font-mono text-slate-300">pull_policy: build</code>.
          </p>
        </div>
      </aside>

      {/* Right Code Viewer */}
      <section className="lg:col-span-8 bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h2 className="font-mono text-sm font-semibold text-white truncate">
                {activeFile.path}
              </h2>
              <span className="text-xs text-slate-400">
                {activeFile.language} · {lines.length} lines
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">{activeFile.role}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              {copiedPath === activeFile.path ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy File
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => triggerDownload(activeFile.filename, activeFile.content)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download
            </button>
          </div>
        </div>

        <div className="bg-[#0B0F17] overflow-x-auto max-h-[680px] overflow-y-auto">
          <pre className="p-4 text-xs leading-relaxed font-mono text-slate-200">
            {lines.map((line, idx) => (
              <div key={idx} className="table-row hover:bg-slate-800/30">
                <span className="table-cell select-none pr-4 text-right text-slate-600 tabular-nums w-10">
                  {idx + 1}
                </span>
                <span className="table-cell whitespace-pre">{line}</span>
              </div>
            ))}
          </pre>
        </div>
      </section>
    </div>
  );
}
