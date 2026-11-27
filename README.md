# eBay Watch — Instant eBay Listing Monitor + Self-Hosted ntfy

A production-ready, Dockerized FastAPI service that continuously polls the **eBay Browse API** (`sort=newlyListed`) and pushes instant alerts with thumbnails and direct listing links to a self-hosted **ntfy** server (configured for instant iOS & Apple Watch push behind a Cloudflare Tunnel).

## Project File Tree

```text
.
├── app/
│   ├── main.py              # FastAPI REST API + asyncio background poller
│   ├── ebay.py              # OAuth 2.0 client, typo/alias generator & Browse API helper
│   ├── db.py                # SQLite persistence (watches + seen_items w/ 30d auto-prune)
│   ├── requirements.txt     # Pinned Python 3.12 runtime dependencies
│   └── static/
│       └── index.html       # Responsive dark-mode Web UI (Tailwind CDN + vanilla JS)
├── Dockerfile               # Minimal non-root Python 3.12-slim image running uvicorn
├── docker-compose.yml       # ebay-monitor + binwiederhier/ntfy stack
├── .env.example             # Environment variable template
└── README.md                # Deployment & post-deploy ntfy CLI guide
```

## Key Features

- **eBay Browse API + OAuth 2.0 Client Credentials**: Uses `https://api.ebay.com/buy/browse/v1/item_summary/search` with automatic in-memory token caching and refresh 5 minutes before expiry.
- **Multi-Region Marketplaces**: Per-watch selection across `EBAY_GB`, `EBAY_US`, `EBAY_DE`, `EBAY_FR`, `EBAY_IT`, `EBAY_ES`, `EBAY_AU`, and `EBAY_CA`, automatically injecting `X-EBAY-C-MARKETPLACE-ID` and `priceCurrency:<CURRENCY>`.
- **Hidden Gem & Typo Hunter**:
  1. **Normal Search**: Standard `q` query with price, buying option, and condition filters.
  2. **Typo & Alias Expansion**: Combines spacing/concatenation variants, OCR lookalikes (`3090` → `309O`), fat-finger swaps, and user-supplied MPNs/aliases into a single Browse API `OR` query `(term1,term2,...)` (1 API call).
  3. **Keyword-less Category + Aspect Search**: Runs an extra Browse API query using `category_ids` + `aspect_filter` without `q` to surface listings where sellers omitted the product name.
  4. **Local Exclude Keywords**: Drops unwanted terms (`box only`, `waterblock`, `faulty`, `spares`) case-insensitively before deduplication and notification.
- **First-Run Seeding Safety**: New watches record current listings silently on their first poll (`seeded = true`) and only notify on genuinely newly listed items thereafter.

---

## 1. Quick Start — Paste-Only in TrueNAS Dockge (No Scripts, No File Copying)

This repository includes `.github/workflows/docker-publish.yml`, which automatically builds a multi-arch (`linux/amd64` + `linux/arm64`) Docker image and publishes it for free to **GitHub Container Registry (`ghcr.io`)** whenever you push to `main`.

1. **Save this project to GitHub** (using AI Studio's **Save to GitHub** button or `git push`).
2. Wait ~60 seconds for the **Build & Publish Docker Image (GHCR)** GitHub Action to turn green, then (if needed) set the `ebay-watch` package visibility to **Public** under your GitHub profile → **Packages**.
3. Open **Dockge** → **+ Compose** → paste the Compose definition from the **Deploy Guide** tab (using `image: ghcr.io/<your-github-username>/<repo-name>:latest` and Docker named volumes so zero host permissions or scripts are needed).
4. Fill in `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, and `NTFY_BASE_URL` inline and click **Deploy**.

> **Alternative without GHCR:** On any public GitHub repo, replace `image: ghcr.io/...` with `build: { context: https://github.com/<user>/<repo>.git#main, dockerfile: Dockerfile }` and `pull_policy: build`—Dockge pulls and builds directly from GitHub with zero scripts.

### Local Build Fallback (Offline / No GitHub)

```bash
mkdir -p data ntfy/cache ntfy/lib
sudo chown -R 10001:10001 data
docker compose up -d --build
```

The Web UI is available at `http://<host-ip>:8000` (override port with `WEB_PORT`).

---

## 2. Exact Post-Deploy `ntfy` User, ACL & Token CLI Commands

Because `NTFY_AUTH_DEFAULT_ACCESS=deny-all` is enabled, create an admin user (for your iPhone/Apple Watch ntfy app) and a dedicated bot token (for `ebay-monitor`):

```bash
# 1. Create your personal admin account (you will be prompted for a password)
docker compose exec -it ntfy ntfy user add --role=admin yourname

# 2. Create a dedicated low-privilege publisher account for ebay-monitor
docker compose exec -it ntfy ntfy user add ebay-bot

# 3. Grant write-only access on your eBay alert topics (adjust pattern as needed)
docker compose exec ntfy ntfy access ebay-bot 'ebay-*' write-only

# 4. Generate a non-expiring Bearer access token for ebay-bot
docker compose exec ntfy ntfy token add --label="ebay-monitor" ebay-bot
```

Copy the printed `tk_...` token into `.env` as `NTFY_TOKEN="tk_..."` and recreate `ebay-monitor`:

```bash
docker compose up -d ebay-monitor
```

---

## 3. Cloudflare Tunnel & iOS / Apple Watch Setup

1. In Cloudflare Zero Trust → Networks → Tunnels → Public Hostname, point `https://ntfy.yourdomain.com` to `http://<truenas-ip>:4444` (mapped via `4444:80`), or uncomment `cloudflared-net` on `ntfy` and point to `http://ntfy:80`.
2. Inside the Docker network, `ebay-monitor` continues publishing to `http://ntfy:80` (ntfy's internal container port).
3. Because `NTFY_UPSTREAM_BASE_URL=https://ntfy.sh` is set, self-hosted `ntfy` forwards minimal poll wakes through Apple APNs via `ntfy.sh` so iOS & Apple Watch receive instant notifications without polling delays.
4. In the iOS **ntfy** app:
   - Settings → Default Server → `https://ntfy.yourdomain.com`
   - Manage Users → Add User (`yourname` + password)
   - Subscribe to your watch topic (e.g., `ebay-gpus`) and click **Test Push** in the eBay Watch UI.
