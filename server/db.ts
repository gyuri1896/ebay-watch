import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ApiQuotaSnapshot,
  AppSettings,
  AppSettingsInput,
  PollScheduleProfile,
  WatchConfig,
} from '../src/lib/ebayEngine.ts';

export interface WatchInput {
  name: string;
  query?: string;
  marketplace_id?: string;
  category_ids?: string;
  min_price?: number | null;
  max_price?: number | null;
  buying_options?: string;
  condition_ids?: string;
  enable_typo_search?: boolean;
  aliases?: string;
  aspect_filter?: string;
  exclude_keywords?: string;
  ntfy_topic: string;
  enabled?: boolean;
}

type RawWatchRow = {
  id: number;
  name: string;
  query: string | null;
  marketplace_id: string | null;
  category_ids: string | null;
  min_price: number | null;
  max_price: number | null;
  buying_options: string | null;
  condition_ids: string | null;
  enable_typo_search: number;
  aliases: string | null;
  aspect_filter: string | null;
  exclude_keywords: string | null;
  ntfy_topic: string;
  enabled: number;
  seeded: number;
  created_at: string;
};

function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function rowToWatch(row: RawWatchRow): WatchConfig {
  return {
    id: Number(row.id),
    name: String(row.name),
    query: row.query ?? '',
    marketplace_id: row.marketplace_id || 'EBAY_GB',
    category_ids: row.category_ids ?? '',
    min_price: row.min_price === null || row.min_price === undefined ? null : Number(row.min_price),
    max_price: row.max_price === null || row.max_price === undefined ? null : Number(row.max_price),
    buying_options: row.buying_options ?? '',
    condition_ids: row.condition_ids ?? '',
    enable_typo_search: Boolean(row.enable_typo_search),
    aliases: row.aliases ?? '',
    aspect_filter: row.aspect_filter ?? '',
    exclude_keywords: row.exclude_keywords ?? '',
    ntfy_topic: String(row.ntfy_topic),
    enabled: Boolean(row.enabled),
    seeded: Boolean(row.seeded),
    created_at: String(row.created_at),
  };
}

export class WatchDatabase {
  private db: DatabaseSync;

  constructor(dbPath: string = process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'ebay_monitor.db')) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(dbPath);
      if (dir && dir !== '.') {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS watches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        query TEXT NOT NULL DEFAULT '',
        marketplace_id TEXT NOT NULL DEFAULT 'EBAY_GB',
        category_ids TEXT DEFAULT '',
        min_price REAL,
        max_price REAL,
        buying_options TEXT DEFAULT 'FIXED_PRICE',
        condition_ids TEXT DEFAULT '',
        enable_typo_search INTEGER NOT NULL DEFAULT 0,
        aliases TEXT DEFAULT '',
        aspect_filter TEXT DEFAULT '',
        exclude_keywords TEXT DEFAULT '',
        ntfy_topic TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        seeded INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS seen_items (
        watch_id INTEGER NOT NULL,
        item_id TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        PRIMARY KEY (watch_id, item_id),
        FOREIGN KEY (watch_id) REFERENCES watches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_seen_items_seen_at
        ON seen_items (seen_at);

      CREATE TABLE IF NOT EXISTS api_quota_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        api_name TEXT NOT NULL,
        used_count INTEGER NOT NULL,
        daily_limit INTEGER NOT NULL,
        remaining INTEGER NOT NULL,
        reset_at TEXT NOT NULL DEFAULT '',
        time_window_seconds INTEGER NOT NULL DEFAULT 86400,
        fetched_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_api_quota_snapshots_fetched_at
        ON api_quota_snapshots (fetched_at);

      CREATE TABLE IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        merge_normal_and_typo INTEGER NOT NULL DEFAULT 1,
        auto_predict_category INTEGER NOT NULL DEFAULT 1,
        batch_same_marketplace INTEGER NOT NULL DEFAULT 0,
        aspect_poll_every_n_cycles INTEGER NOT NULL DEFAULT 3,
        schedule_timezone TEXT NOT NULL DEFAULT 'UTC',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS poll_schedule_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        poll_interval_seconds INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
    `);

    const settingsCols = this.db
      .prepare('PRAGMA table_info(app_settings)')
      .all() as Array<{ name: string }>;
    if (!settingsCols.some((c) => c.name === 'merge_normal_and_typo')) {
      this.db.exec(
        'ALTER TABLE app_settings ADD COLUMN merge_normal_and_typo INTEGER NOT NULL DEFAULT 1;'
      );
    }
    if (!settingsCols.some((c) => c.name === 'auto_predict_category')) {
      this.db.exec(
        'ALTER TABLE app_settings ADD COLUMN auto_predict_category INTEGER NOT NULL DEFAULT 1;'
      );
    }

    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO app_settings (
          id, merge_normal_and_typo, auto_predict_category, batch_same_marketplace, aspect_poll_every_n_cycles, schedule_timezone, updated_at
        ) VALUES (1, 1, 1, 0, 3, 'UTC', ?)`
      )
      .run(now);

    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM poll_schedule_profiles')
      .get() as { cnt: number } | undefined;
    if (!countRow || Number(countRow.cnt) === 0) {
      this.db
        .prepare(
          `INSERT INTO poll_schedule_profiles (
            name, start_time, end_time, poll_interval_seconds, enabled, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run('All Day (Default)', '00:00', '24:00', 60, 1, 0);
    }
  }

  close(): void {
    this.db.close();
  }

  listWatches(enabledOnly = false): WatchConfig[] {
    const sql = enabledOnly
      ? 'SELECT * FROM watches WHERE enabled = 1 ORDER BY id DESC'
      : 'SELECT * FROM watches ORDER BY id DESC';
    const rows = this.db.prepare(sql).all() as RawWatchRow[];
    return rows.map(rowToWatch);
  }

  getWatch(id: number): WatchConfig | null {
    const row = this.db.prepare('SELECT * FROM watches WHERE id = ?').get(id) as RawWatchRow | undefined;
    return row ? rowToWatch(row) : null;
  }

  createWatch(data: WatchInput): WatchConfig {
    const createdAt = utcNowIso();
    const stmt = this.db.prepare(`
      INSERT INTO watches (
        name, query, marketplace_id, category_ids,
        min_price, max_price, buying_options, condition_ids,
        enable_typo_search, aliases, aspect_filter, exclude_keywords,
        ntfy_topic, enabled, seeded, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `);
    const info = stmt.run(
      data.name,
      data.query ?? '',
      data.marketplace_id ?? 'EBAY_GB',
      data.category_ids ?? '',
      data.min_price ?? null,
      data.max_price ?? null,
      data.buying_options ?? 'FIXED_PRICE',
      data.condition_ids ?? '',
      data.enable_typo_search ? 1 : 0,
      data.aliases ?? '',
      data.aspect_filter ?? '',
      data.exclude_keywords ?? '',
      data.ntfy_topic,
      data.enabled === false ? 0 : 1,
      createdAt
    );
    const created = this.getWatch(Number(info.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to retrieve newly created watch.');
    }
    return created;
  }

  updateWatch(id: number, patch: Partial<WatchInput>): WatchConfig | null {
    const existing = this.getWatch(id);
    if (!existing) return null;

    const criteriaKeys: Array<keyof WatchInput> = [
      'query',
      'marketplace_id',
      'category_ids',
      'enable_typo_search',
      'aliases',
      'aspect_filter',
    ];
    const criteriaChanged = criteriaKeys.some(
      (k) => patch[k] !== undefined && patch[k] !== existing[k as keyof WatchConfig]
    );

    const merged: WatchConfig = {
      ...existing,
      ...patch,
      seeded: criteriaChanged ? false : existing.seeded,
    };

    this.db
      .prepare(`
        UPDATE watches
        SET name = ?,
            query = ?,
            marketplace_id = ?,
            category_ids = ?,
            min_price = ?,
            max_price = ?,
            buying_options = ?,
            condition_ids = ?,
            enable_typo_search = ?,
            aliases = ?,
            aspect_filter = ?,
            exclude_keywords = ?,
            ntfy_topic = ?,
            enabled = ?,
            seeded = ?
        WHERE id = ?
      `)
      .run(
        merged.name,
        merged.query,
        merged.marketplace_id,
        merged.category_ids,
        merged.min_price,
        merged.max_price,
        merged.buying_options,
        merged.condition_ids,
        merged.enable_typo_search ? 1 : 0,
        merged.aliases,
        merged.aspect_filter,
        merged.exclude_keywords,
        merged.ntfy_topic,
        merged.enabled ? 1 : 0,
        merged.seeded ? 1 : 0,
        id
      );

    return this.getWatch(id);
  }

  deleteWatch(id: number): boolean {
    const info = this.db.prepare('DELETE FROM watches WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  markWatchSeeded(id: number): void {
    this.db.prepare('UPDATE watches SET seeded = 1 WHERE id = ?').run(id);
  }

  getSeenItemIds(watchId: number): Set<string> {
    const rows = this.db
      .prepare('SELECT item_id FROM seen_items WHERE watch_id = ?')
      .all(watchId) as Array<{ item_id: string }>;
    return new Set(rows.map((r) => String(r.item_id)));
  }

  getSeenItemMap(watchId: number): Map<string, string> {
    const rows = this.db
      .prepare('SELECT item_id, seen_at FROM seen_items WHERE watch_id = ?')
      .all(watchId) as Array<{ item_id: string; seen_at: string }>;
    const map = new Map<string, string>();
    for (const r of rows) {
      map.set(String(r.item_id), String(r.seen_at));
    }
    return map;
  }

  findSeenItem(
    watchId: number,
    itemIdOrLegacy: string,
    legacyItemId?: string
  ): { item_id: string; seen_at: string } | null {
    const raw = String(itemIdOrLegacy || '').trim();
    const legacy = String(legacyItemId || '').trim();
    if (!raw && !legacy) return null;

    if (raw) {
      const exact = this.db
        .prepare('SELECT item_id, seen_at FROM seen_items WHERE watch_id = ? AND item_id = ? LIMIT 1')
        .get(watchId, raw) as { item_id: string; seen_at: string } | undefined;
      if (exact) {
        return { item_id: String(exact.item_id), seen_at: String(exact.seen_at) };
      }
    }

    if (legacy && /^\d+$/.test(legacy)) {
      const likePattern = `v%|${legacy}|%`;
      const byLegacy = this.db
        .prepare(
          'SELECT item_id, seen_at FROM seen_items WHERE watch_id = ? AND (item_id = ? OR item_id LIKE ?) ORDER BY seen_at DESC LIMIT 1'
        )
        .get(watchId, legacy, likePattern) as { item_id: string; seen_at: string } | undefined;
      if (byLegacy) {
        return { item_id: String(byLegacy.item_id), seen_at: String(byLegacy.seen_at) };
      }
    }

    return null;
  }

  recordSeenItems(watchId: number, itemIds: string[]): void {
    if (itemIds.length === 0) return;
    const now = utcNowIso();
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO seen_items (watch_id, item_id, seen_at) VALUES (?, ?, ?)'
    );
    for (const itemId of itemIds) {
      stmt.run(watchId, itemId, now);
    }
  }

  pruneOldSeenItems(days = 30): number {
    const cutoff = new Date(Date.now() - days * 86_400_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z');
    const info = this.db
      .prepare('DELETE FROM seen_items WHERE seen_at < ?')
      .run(cutoff);
    return Number(info.changes);
  }

  recordQuotaSnapshot(snapshot: Omit<ApiQuotaSnapshot, 'id'>): ApiQuotaSnapshot {
    const fetchedAt = snapshot.fetched_at || utcNowIso();
    const info = this.db
      .prepare(`
        INSERT INTO api_quota_snapshots (
          api_name, used_count, daily_limit, remaining, reset_at, time_window_seconds, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        snapshot.api_name,
        Math.max(0, Math.round(snapshot.used_count)),
        Math.max(1, Math.round(snapshot.daily_limit)),
        Math.max(0, Math.round(snapshot.remaining)),
        snapshot.reset_at || '',
        Math.max(1, Math.round(snapshot.time_window_seconds || 86400)),
        fetchedAt
      );
    return {
      ...snapshot,
      id: Number(info.lastInsertRowid),
      fetched_at: fetchedAt,
    };
  }

  getLatestQuotaSnapshot(): ApiQuotaSnapshot | null {
    const row = this.db
      .prepare(
        'SELECT id, api_name, used_count, daily_limit, remaining, reset_at, time_window_seconds, fetched_at FROM api_quota_snapshots ORDER BY id DESC LIMIT 1'
      )
      .get() as
      | {
          id: number;
          api_name: string;
          used_count: number;
          daily_limit: number;
          remaining: number;
          reset_at: string;
          time_window_seconds: number;
          fetched_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      api_name: String(row.api_name),
      used_count: Number(row.used_count),
      daily_limit: Number(row.daily_limit),
      remaining: Number(row.remaining),
      reset_at: String(row.reset_at || ''),
      time_window_seconds: Number(row.time_window_seconds || 86400),
      fetched_at: String(row.fetched_at),
    };
  }

  pruneOldQuotaSnapshots(days = 30): number {
    const cutoff = new Date(Date.now() - days * 86_400_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z');
    const info = this.db
      .prepare(`
        DELETE FROM api_quota_snapshots
        WHERE fetched_at < ?
          AND id NOT IN (SELECT id FROM api_quota_snapshots ORDER BY id DESC LIMIT 1)
      `)
      .run(cutoff);
    return Number(info.changes);
  }

  getSettings(): AppSettings {
    const row = this.db
      .prepare(
        'SELECT merge_normal_and_typo, auto_predict_category, batch_same_marketplace, aspect_poll_every_n_cycles, schedule_timezone, updated_at FROM app_settings WHERE id = 1'
      )
      .get() as
      | {
          merge_normal_and_typo: number;
          auto_predict_category: number;
          batch_same_marketplace: number;
          aspect_poll_every_n_cycles: number;
          schedule_timezone: string;
          updated_at: string;
        }
      | undefined;

    const profileRows = this.db
      .prepare(
        'SELECT id, name, start_time, end_time, poll_interval_seconds, enabled, sort_order FROM poll_schedule_profiles ORDER BY sort_order ASC, id ASC'
      )
      .all() as Array<{
      id: number;
      name: string;
      start_time: string;
      end_time: string;
      poll_interval_seconds: number;
      enabled: number;
      sort_order: number;
    }>;

    const profiles: PollScheduleProfile[] = profileRows.map((p) => ({
      id: Number(p.id),
      name: String(p.name),
      start_time: String(p.start_time),
      end_time: String(p.end_time),
      poll_interval_seconds: Math.max(5, Number(p.poll_interval_seconds)),
      enabled: Boolean(p.enabled),
      sort_order: Number(p.sort_order),
    }));

    return {
      merge_normal_and_typo:
        row?.merge_normal_and_typo === undefined ? true : Boolean(row.merge_normal_and_typo),
      auto_predict_category:
        row?.auto_predict_category === undefined ? true : Boolean(row.auto_predict_category),
      batch_same_marketplace: Boolean(row?.batch_same_marketplace),
      aspect_poll_every_n_cycles: Math.max(1, Number(row?.aspect_poll_every_n_cycles ?? 3)),
      schedule_timezone: String(row?.schedule_timezone || 'UTC'),
      updated_at: String(row?.updated_at || utcNowIso()),
      profiles:
        profiles.length > 0
          ? profiles
          : [
              {
                name: 'All Day (Default)',
                start_time: '00:00',
                end_time: '24:00',
                poll_interval_seconds: 60,
                enabled: true,
                sort_order: 0,
              },
            ],
    };
  }

  saveSettings(input: AppSettingsInput): AppSettings {
    const now = utcNowIso();
    const mergeNormalAndTypo = input.merge_normal_and_typo !== false ? 1 : 0;
    const autoPredictCategory = input.auto_predict_category !== false ? 1 : 0;
    const aspectCycles = Math.max(1, Math.min(20, Math.round(input.aspect_poll_every_n_cycles || 3)));
    const timezone = (input.schedule_timezone || 'UTC').trim() || 'UTC';

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO app_settings (
            id, merge_normal_and_typo, auto_predict_category, batch_same_marketplace, aspect_poll_every_n_cycles, schedule_timezone, updated_at
          ) VALUES (1, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            merge_normal_and_typo = excluded.merge_normal_and_typo,
            auto_predict_category = excluded.auto_predict_category,
            batch_same_marketplace = excluded.batch_same_marketplace,
            aspect_poll_every_n_cycles = excluded.aspect_poll_every_n_cycles,
            schedule_timezone = excluded.schedule_timezone,
            updated_at = excluded.updated_at`
        )
        .run(
          mergeNormalAndTypo,
          autoPredictCategory,
          input.batch_same_marketplace ? 1 : 0,
          aspectCycles,
          timezone,
          now
        );

      this.db.prepare('DELETE FROM poll_schedule_profiles').run();
      const insertProfile = this.db.prepare(
        `INSERT INTO poll_schedule_profiles (
          name, start_time, end_time, poll_interval_seconds, enabled, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?)`
      );
      input.profiles.forEach((p, idx) => {
        insertProfile.run(
          p.name.trim() || `Window ${idx + 1}`,
          p.start_time.trim(),
          p.end_time.trim(),
          Math.max(10, Math.min(3600, Math.round(p.poll_interval_seconds))),
          p.enabled ? 1 : 0,
          idx
        );
      });
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getSettings();
  }
}
