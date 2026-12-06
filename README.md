# eBay Watch

Self-hosted eBay Browse API listing monitor paired with a locked-down [ntfy](https://ntfy.sh) push notification server. Poll multiple eBay marketplaces for newly listed items, catch misspelled or poorly categorized listings, optimize daily API quota usage, and receive instant mobile and desktop alerts with thumbnails, pricing, and direct listing links.

---

## Features

- **Multi-Marketplace Monitoring** — Track searches across `EBAY_GB`, `EBAY_US`, `EBAY_DE`, `EBAY_FR`, `EBAY_IT`, `EBAY_ES`, `EBAY_AU`, and `EBAY_CA` with automatic currency handling, min/max price bounds, condition filters, and Buy It Now / Auction selectors.
- **Hidden Gem & Typo Engine** — Automatically generates anchored typo variants and custom MPN/alias OR-queries, supports keyword-less Category + Aspect filtering, and applies local exclude keywords.
- **API Quota Optimizers & Schedules** — Merge Normal + Typo/Alias queries, optionally auto-predict dominant categories, batch same-marketplace watches into single-page `limit=200` calls, throttle aspect sub-queries, configure timezone-aware polling windows, and sync live quota from eBay's `getRateLimits` API.
- **SQLite Deduplication & Silent Seeding** — Records existing listings silently on a watch's first poll so you are only alerted on genuinely new items, with automatic 30-day pruning.
- **Built-in Troubleshooting Tools** — Includes a **Live Item Inspector** (paste any eBay item number or URL to evaluate every watch filter rule) and a searchable in-memory **Item Evaluation Audit Log** to see why any item was alerted, skipped, or excluded.
- **Private Push Notifications** — Ships alongside a `deny-all` self-hosted `ntfy` container using a dedicated write-only bot token over an isolated Docker network.

---

## Prerequisites

- Docker Engine and Docker Compose v2 (`docker compose`)
- An [eBay Developer Program](https://developer.ebay.com/) account with **Production** App ID (`EBAY_CLIENT_ID`) and Cert ID (`EBAY_CLIENT_SECRET`)

---

## Quick Start (Docker Compose)

### Option 1: Clone and Build Locally

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>
cp .env.example .env
```

Edit `.env` and fill in `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `NTFY_BASE_URL`, and `TZ` (leave `NTFY_TOKEN` blank until the next step).

Ensure the data directory is writable by the non-root container user (UID `10001`), then start the stack:

```bash
mkdir -p ./data ./ntfy/cache ./ntfy/lib
sudo chown -R 10001:10001 ./data
docker compose up -d --build
```

### Option 2: Run Pre-Built Image from GHCR

Create a `docker-compose.yml` file (replace `<your-username>/<your-repo>` and your credentials):

```yaml
services:
  ntfy:
    image: binwiederhier/ntfy:latest
    container_name: ntfy
    command:
      - serve
    environment:
      - TZ=UTC
      # Use http://<host-ip>:4444 for LAN testing, or https://ntfy.yourdomain.com behind HTTPS
      - NTFY_BASE_URL=http://<host-ip>:4444
      - NTFY_UPSTREAM_BASE_URL=https://ntfy.sh
      - NTFY_BEHIND_PROXY=true
      - NTFY_AUTH_FILE=/var/lib/ntfy/user.db
      - NTFY_AUTH_DEFAULT_ACCESS=deny-all
      - NTFY_ENABLE_LOGIN=true
      - NTFY_ENABLE_SIGNUP=false
      - NTFY_CACHE_FILE=/var/cache/ntfy/cache.db
      - NTFY_ATTACHMENT_CACHE_DIR=/var/cache/ntfy/attachments
    volumes:
      - ./ntfy/cache:/var/cache/ntfy
      - ./ntfy/lib:/var/lib/ntfy
    ports:
      - "4444:80"
    healthcheck:
      test:
        - CMD-SHELL
        - wget -q --tries=1 http://localhost:80/v1/health -O - | grep -Eo '"healthy"\s*:\s*true' || exit 1
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 15s
    restart: unless-stopped
    networks:
      - monitor-net

  ebay-monitor:
    image: ghcr.io/<your-username>/<your-repo>:latest
    container_name: ebay-monitor
    depends_on:
      ntfy:
        condition: service_healthy
    environment:
      - EBAY_CLIENT_ID=
      - EBAY_CLIENT_SECRET=
      - NTFY_TOKEN=
      - NTFY_INTERNAL_URL=http://ntfy:80
      - POLL_INTERVAL_SECONDS=20
      - QUOTA_CHECK_INTERVAL_SECONDS=3600
      - DB_PATH=/data/ebay_monitor.db
      - LOG_LEVEL=INFO
      - TZ=UTC
    volumes:
      - ./data:/data
    ports:
      - "8000:8000"
    restart: unless-stopped
    networks:
      - monitor-net

networks:
  monitor-net:
    driver: bridge
```

Prepare the data folder permissions and start the services:

```bash
mkdir -p ./data ./ntfy/cache ./ntfy/lib
sudo chown -R 10001:10001 ./data
docker compose up -d
```

---

## Configure `ntfy` Authentication

Because `ntfy` is configured with `NTFY_AUTH_DEFAULT_ACCESS=deny-all`, create a personal admin account (for the web UI and mobile apps) and a low-privilege write-only bot account for `ebay-monitor`:

```bash
# 1. Create your personal admin account
docker compose exec ntfy ntfy user add --role=admin yourname

# 2. Create a dedicated publisher account for ebay-monitor
docker compose exec ntfy ntfy user add ebay-bot

# 3. Grant write-only access to your eBay alert topics (adjust pattern as needed)
docker compose exec ntfy ntfy access ebay-bot 'ebay-*' write-only

# 4. Generate a non-expiring Bearer token for ebay-bot (prints tk_...)
docker compose exec ntfy ntfy token add --label="ebay-monitor" ebay-bot
```

Copy the generated `tk_...` token into `NTFY_TOKEN` in your `.env` or `docker-compose.yml` and recreate the monitor container:

```bash
docker compose up -d ebay-monitor
```

---

## Connecting Clients & Push Delivery

### Local Network (LAN) Testing

1. Open the **eBay Watch** dashboard at `http://<host-ip>:8000` and create a watch using a topic that matches your ACL (for example, `ebay-gpus`).
2. Open the **ntfy** web UI at `http://<host-ip>:4444` (or set the server URL in the ntfy mobile app while on the same network):
   - Sign in with your admin account.
   - Click **Subscribe to topic** and enter the exact topic name (`ebay-gpus`).
3. Click **Test Push** on your watch in eBay Watch to confirm end-to-end delivery.

### Remote Access & Mobile Push (HTTPS Reverse Proxy / Tunnel)

For reliable background notifications away from home (and Apple APNs wake pings on iOS / Apple Watch), expose `ntfy` over HTTPS using a reverse proxy or tunnel (such as Caddy, Nginx, Traefik, or Cloudflare Tunnel):

1. Route your public hostname (e.g., `https://ntfy.yourdomain.com`) to `http://<host-ip>:4444`.
2. Update `NTFY_BASE_URL=https://ntfy.yourdomain.com` and apply the change with `docker compose up -d`.
   - `NTFY_UPSTREAM_BASE_URL=https://ntfy.sh` forwards minimal APNs wake pings so iOS devices alert immediately without exposing notification contents.
   - `ebay-monitor` continues publishing privately over Docker DNS to `http://ntfy:80`.
3. In the **ntfy** iOS/Android app:
   - Set **Default Server** to `https://ntfy.yourdomain.com`.
   - Sign in under **Manage Users** with your admin credentials.
   - Subscribe to your watch topic (e.g., `ebay-gpus`) and verify with **Test Push**.

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `EBAY_CLIENT_ID` | *(required)* | eBay Production App ID for OAuth2 client-credentials flow. |
| `EBAY_CLIENT_SECRET` | *(required)* | eBay Production Cert ID for OAuth2 client-credentials flow. |
| `NTFY_INTERNAL_URL` | `http://ntfy:80` | Internal Docker network URL used by `ebay-monitor` to publish alerts. |
| `NTFY_BASE_URL` | *(required for `ntfy`)* | Public or LAN URL of your `ntfy` instance (must be HTTPS for iOS APNs). |
| `NTFY_TOKEN` | *(optional)* | Bearer token (`tk_...`) for authenticating alert publishes to `ntfy`. |
| `POLL_INTERVAL_SECONDS` | `20` | Fallback polling interval (seconds) if no enabled schedule window matches. |
| `QUOTA_CHECK_INTERVAL_SECONDS` | `3600` | Interval (seconds, `60`–`86400`) between automatic eBay `getRateLimits` checks. |
| `DB_PATH` | `/data/ebay_monitor.db` | SQLite database file path inside the container. |
| `LOG_LEVEL` | `INFO` | Application logging verbosity (`DEBUG`, `INFO`, `WARNING`, `ERROR`). |
| `TZ` | `UTC` | Container timezone (e.g., `Europe/London`, `America/New_York`). |

---

## Updating

**Using GHCR pre-built images** (published automatically for `linux/amd64` and `linux/arm64` via `.github/workflows/docker-publish.yml` on pushes to `main`):

```bash
docker compose pull
docker compose up -d
```

**Building locally from source:**

```bash
git pull
docker compose up -d --build
```
