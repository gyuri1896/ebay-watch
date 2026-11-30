export type DockgeSourceMode = 'ghcr' | 'git-build';

export interface DockgeComposeOptions {
  githubUser: string;
  repoName: string;
  mode: DockgeSourceMode;
}

export function sanitizeRepoSegment(value: string, fallback: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9._-]/g, '');
  return cleaned || fallback;
}

export function buildDockgeComposeYaml(options: DockgeComposeOptions): string {
  const user = sanitizeRepoSegment(options.githubUser, 'your-github-username');
  const repo = sanitizeRepoSegment(options.repoName, 'ebay-watch');
  const lowerOwner = user.toLowerCase();
  const lowerRepo = repo.toLowerCase();

  const sourceBlock =
    options.mode === 'ghcr'
      ? `    image: ghcr.io/${lowerOwner}/${lowerRepo}:latest`
      : `    image: ebay-monitor:local\n    pull_policy: build\n    build:\n      context: https://github.com/${user}/${repo}.git#main\n      dockerfile: Dockerfile`;

  return `services:
  ntfy:
    image: binwiederhier/ntfy:latest
    container_name: ntfy
    command:
      - serve
    environment:
      - TZ=Europe/London
      - NTFY_BASE_URL=https://ntfy.yourdomain.com
      - NTFY_UPSTREAM_BASE_URL=https://ntfy.sh
      - NTFY_BEHIND_PROXY=true
      - NTFY_AUTH_FILE=/var/lib/ntfy/user.db
      - NTFY_AUTH_DEFAULT_ACCESS=deny-all
      - NTFY_ENABLE_LOGIN=true
      - NTFY_ENABLE_SIGNUP=false
      - NTFY_CACHE_FILE=/var/cache/ntfy/cache.db
      - NTFY_ATTACHMENT_CACHE_DIR=/var/cache/ntfy/attachments
    volumes:
      - ntfy-cache:/var/cache/ntfy
      - ntfy-lib:/var/lib/ntfy
    ports:
      # Relay target for external cloudflared tunnel: http://<truenas-ip>:4444
      - "4444:80"
    healthcheck:
      test:
        - CMD-SHELL
        - wget -q --tries=1 http://localhost:80/v1/health -O - | grep -Eo '"healthy"\\s*:\\s*true' || exit 1
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 15s
    restart: unless-stopped
    networks:
      - monitor-net

  ebay-monitor:
${sourceBlock}
    container_name: ebay-monitor
    depends_on:
      ntfy:
        condition: service_healthy
    environment:
      - EBAY_CLIENT_ID=YOUR_EBAY_PRODUCTION_APP_ID
      - EBAY_CLIENT_SECRET=YOUR_EBAY_PRODUCTION_CERT_ID
      - NTFY_TOKEN=
      - NTFY_INTERNAL_URL=http://ntfy:80
      - POLL_INTERVAL_SECONDS=20
      - QUOTA_CHECK_INTERVAL_SECONDS=3600
      - DB_PATH=/data/ebay_monitor.db
      - LOG_LEVEL=INFO
      - TZ=Europe/London
    volumes:
      - ebay-data:/data
    ports:
      - "8000:8000"
    restart: unless-stopped
    networks:
      - monitor-net

volumes:
  ebay-data:
  ntfy-cache:
  ntfy-lib:

networks:
  monitor-net:
    driver: bridge
  # Uncomment if attaching to an existing external cloudflared network:
  # cloudflared-net:
  #   external: true
  #   name: cloudflared
`;
}
