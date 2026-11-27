import mainPy from '../../app/main.py?raw';
import ebayPy from '../../app/ebay.py?raw';
import dbPy from '../../app/db.py?raw';
import staticIndexHtml from '../../app/static/index.html?raw';
import requirementsTxt from '../../app/requirements.txt?raw';
import dockerfile from '../../Dockerfile?raw';
import dockerComposeYml from '../../docker-compose.yml?raw';
import envExample from '../../.env.example?raw';
import readmeMd from '../../README.md?raw';
import ghcrWorkflowYml from '../../.github/workflows/docker-publish.yml?raw';

export interface ProjectFileEntry {
  path: string;
  folder: string;
  filename: string;
  language: string;
  role: string;
  content: string;
}

export const PROJECT_FILES: ProjectFileEntry[] = [
  {
    path: 'app/main.py',
    folder: 'app',
    filename: 'main.py',
    language: 'Python 3.12',
    role: 'FastAPI REST API, ntfy alert dispatcher & background asyncio poller',
    content: mainPy,
  },
  {
    path: 'app/ebay.py',
    folder: 'app',
    filename: 'ebay.py',
    language: 'Python 3.12',
    role: 'eBay Browse API OAuth 2.0 client, typo/alias OR generator & aspect search',
    content: ebayPy,
  },
  {
    path: 'app/db.py',
    folder: 'app',
    filename: 'db.py',
    language: 'Python 3.12',
    role: 'SQLite WAL persistence (watches + seen_items w/ 30-day auto-pruning)',
    content: dbPy,
  },
  {
    path: 'app/static/index.html',
    folder: 'app/static',
    filename: 'index.html',
    language: 'HTML / JS',
    role: 'Standalone dark-mode Web UI (Tailwind CDN + vanilla JS, no Node build)',
    content: staticIndexHtml,
  },
  {
    path: 'app/requirements.txt',
    folder: 'app',
    filename: 'requirements.txt',
    language: 'Text',
    role: 'Pinned Python dependencies (FastAPI, uvicorn, httpx, pydantic, dotenv)',
    content: requirementsTxt,
  },
  {
    path: 'Dockerfile',
    folder: '',
    filename: 'Dockerfile',
    language: 'Docker',
    role: 'Minimal non-root python:3.12-slim image running uvicorn on port 8000',
    content: dockerfile,
  },
  {
    path: 'docker-compose.yml',
    folder: '',
    filename: 'docker-compose.yml',
    language: 'YAML',
    role: 'Multi-container stack with binwiederhier/ntfy + ebay-monitor + cloudflared hook',
    content: dockerComposeYml,
  },
  {
    path: '.github/workflows/docker-publish.yml',
    folder: '.github/workflows',
    filename: 'docker-publish.yml',
    language: 'YAML',
    role: 'GitHub Actions workflow auto-publishing multi-arch Docker image to ghcr.io',
    content: ghcrWorkflowYml,
  },
  {
    path: '.env.example',
    folder: '',
    filename: '.env.example',
    language: 'Env',
    role: 'Template for eBay OAuth credentials, ntfy token, base URL & poll interval',
    content: envExample,
  },
  {
    path: 'README.md',
    folder: '',
    filename: 'README.md',
    language: 'Markdown',
    role: 'Deployment instructions & exact post-deploy ntfy user/ACL/token CLI commands',
    content: readmeMd,
  },
];

export function buildScaffoldShellScript(): string {
  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    '# TrueNAS SCALE + Dockge offline local-build installer',
    '# Usage: bash install-dockge-stack.sh [/path/to/dockge/stacks/ebay-watch]',
    'TARGET_DIR="${1:-./ebay-watch}"',
    'mkdir -p "$TARGET_DIR/app/static" "$TARGET_DIR/.github/workflows" "$TARGET_DIR/data" "$TARGET_DIR/ntfy/cache" "$TARGET_DIR/ntfy/lib"',
    'cd "$TARGET_DIR"',
    '',
  ];

  for (const file of PROJECT_FILES) {
    const marker = `EOF_${file.path.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`;
    lines.push(`cat <<'${marker}' > "${file.path}"`);
    lines.push(file.content.replace(/\n$/, ''));
    lines.push(marker);
    lines.push('');
  }

  lines.push('# Ensure non-root container user (UID 10001) can write to SQLite /data on TrueNAS');
  lines.push('if [ "$(id -u)" -eq 0 ]; then');
  lines.push('  chown -R 10001:10001 data');
  lines.push('else');
  lines.push('  chmod -R u+rwX,go+rwX data || true');
  lines.push('fi');
  lines.push('');
  lines.push('echo ""');
  lines.push('echo "eBay Watch stack written to: $(pwd)"');
  lines.push('echo "Next in Dockge:"');
  lines.push('echo "  1. Click Scan Stacks Folder and open ebay-watch"');
  lines.push('echo "  2. Fill EBAY_CLIENT_ID, EBAY_CLIENT_SECRET & NTFY_BASE_URL (in YAML or .env pane)"');
  lines.push('echo "  3. Click Deploy (Docker builds ebay-monitor:local on TrueNAS — no registry needed)"');
  return lines.join('\n') + '\n';
}
