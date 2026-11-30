# eBay Watch + Self-Hosted ntfy

Instant eBay Browse API listing monitor (with typo/alias expansion, aspect filtering, and SQLite deduplication) paired with a locked-down self-hosted **ntfy** server for TrueNAS SCALE + Dockge.

---

## 1. TrueNAS SCALE / Dockge `compose.yaml`

In **Dockge** → **+ Compose**, paste the stack below. Replace `<your-github-username>/<your-repo>`, `<pool>`, your eBay Production credentials, and `NTFY_BASE_URL` (leave `NTFY_TOKEN` blank until Step 2).

```yaml
services:
  ntfy:
    image: binwiederhier/ntfy:latest
    container_name: ntfy
    command:
      - serve
    environment:
      - TZ=Europe/London
      # Use http://<truenas-ip>:4444 for local testing, or https://ntfy.yourdomain.com with Cloudflare Tunnel
      - NTFY_BASE_URL=http://<truenas-ip>:4444
      - NTFY_UPSTREAM_BASE_URL=https://ntfy.sh
      - NTFY_BEHIND_PROXY=true
      - NTFY_AUTH_FILE=/var/lib/ntfy/user.db
      - NTFY_AUTH_DEFAULT_ACCESS=deny-all
      - NTFY_ENABLE_LOGIN=true
      - NTFY_ENABLE_SIGNUP=false
      - NTFY_CACHE_FILE=/var/cache/ntfy/cache.db
      - NTFY_ATTACHMENT_CACHE_DIR=/var/cache/ntfy/attachments
    volumes:
      - /mnt/<pool>/stacks/ebay-watch/ntfy/cache:/var/cache/ntfy
      - /mnt/<pool>/stacks/ebay-watch/ntfy/lib:/var/lib/ntfy
    ports:
      # Exposed on host port 4444 for LAN testing & external cloudflared relay
      - 4444:80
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
    image: ghcr.io/<your-github-username>/<your-repo>:latest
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
      - TZ=Europe/London
    volumes:
      - /mnt/<pool>/stacks/ebay-watch/ebay-monitor/data:/data
    ports:
      - 8000:8000
    restart: unless-stopped
    networks:
      - monitor-net

networks:
  monitor-net:
    driver: bridge
```

> **TrueNAS host folder permission note:** `ebay-monitor` runs as non-root UID `10001`. If using host bind mounts above, ensure the data folder is writable once before deploying:
> ```bash
> mkdir -p /mnt/<pool>/stacks/ebay-watch/{ntfy/cache,ntfy/lib,ebay-monitor/data}
> sudo chown -R 10001:10001 /mnt/<pool>/stacks/ebay-watch/ebay-monitor/data
> ```

---

## 2. Create `ntfy` Users & Bot Token (`docker exec`)

Because `NTFY_AUTH_DEFAULT_ACCESS=deny-all` is set, create both a **personal admin user** (for the Web UI and mobile app) and a **write-only bot token** (for `ebay-monitor`). Run these directly in the TrueNAS Shell using the `ntfy` container name (no `docker compose` needed):

```bash
# 1. Create your personal admin user (for the mobile app & ntfy Web UI)
docker exec -it ntfy ntfy user add --role=admin yourname

# 2. Create a dedicated low-privilege publisher account for ebay-monitor
docker exec -it ntfy ntfy user add ebay-bot

# 3. Grant write-only access on your eBay alert topics (adjust pattern as needed)
docker exec ntfy ntfy access ebay-bot 'ebay-*' write-only

# 4. Generate a non-expiring Bearer token for ebay-bot (prints tk_...)
docker exec ntfy ntfy token add --label="ebay-monitor" ebay-bot
```

Paste the printed `tk_...` token into `NTFY_TOKEN=` in Dockge and click **Deploy**.

---

## 3. Option A — Local LAN Setup (Test First)

Use this to verify pushes on your local network before setting up Cloudflare Tunnel:

1. Keep `NTFY_BASE_URL=http://<truenas-ip>:4444` in `compose.yaml`.
2. Open the **eBay Watch UI** at `http://<truenas-ip>:8000` and create a watch with a topic matching your ACL (e.g., `ebay-gpus`).
3. Open the **ntfy Web UI** at `http://<truenas-ip>:4444` (or point the **ntfy** mobile app's server URL to `http://<truenas-ip>:4444` while on Wi-Fi):
   - Sign in with your personal admin account (`yourname` + password).
   - Click **Subscribe to topic** and enter the exact topic name (`ebay-gpus`). *(ntfy never auto-lists topics until you subscribe.)*
4. Click **Test Push** in eBay Watch—the alert appears immediately in `ntfy`.

*(Note: iOS background push via Apple APNs requires a public HTTPS URL; use Option B below for iOS & Apple Watch instant delivery away from home.)*

---

## 4. Option B — Cloudflare Tunnel Setup (Remote + iOS / Apple Watch)

Once local testing works, expose `ntfy` securely over HTTPS without putting `cloudflared` on the same Docker network:

1. In **Cloudflare Zero Trust → Networks → Tunnels → Public Hostname**, route:
   - Public hostname: `https://ntfy.yourdomain.com`
   - Service URL: `http://<truenas-ip>:4444`
2. In Dockge, update `NTFY_BASE_URL=https://ntfy.yourdomain.com` and click **Deploy**.
   - `NTFY_UPSTREAM_BASE_URL=https://ntfy.sh` relays minimal APNs wake pings so iOS & Apple Watch alert instantly without exposing message contents.
   - `ebay-monitor` still publishes privately over Docker DNS to `http://ntfy:80`.
3. In the **iOS / Android ntfy app**:
   - **Settings → Default Server:** `https://ntfy.yourdomain.com`
   - **Manage Users → Add User:** `yourname` + password
   - **Subscribe (`+`):** enter your watch topic (e.g., `ebay-gpus`) and verify with **Test Push**.

---

## Updating the Image

Push changes to `main` on GitHub—`.github/workflows/docker-publish.yml` automatically builds and publishes a new multi-arch image (`linux/amd64`, `linux/arm64`) to `ghcr.io`. In Dockge, click **Update** on the stack to pull and restart.
