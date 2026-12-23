/**
 * Software & Game Update Watcher
 * - Checks GitHub Releases, RSS/Atom feeds, or official websites via DNS-pinned SSRF-safe fetch
 * - Persists tracking config (update_tracking) and check history (update_checks) in SQLite
 * - Rate-limits checks per item (default 60s cooldown unless force: true)
 * - Never auto-downloads or overwrites existing versions
 */

import crypto from 'node:crypto';
import { parse as parseHtml } from 'node-html-parser';
import type { ArchiveItem } from '../../src/core/types/archive';
import { DesktopFileStorageService } from '../storageService';
import { safeFetchUrl, validatePublicUrl } from '../security';

export interface UpdateCheckResult {
  itemId: string;
  title: string;
  currentVersion: string;
  status: 'up_to_date' | 'update_available' | 'no_source' | 'rate_limited' | 'error';
  latestVersion?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  sourceType?: 'github_releases' | 'rss_atom' | 'website';
  checkedAt: string;
  retryAfterSeconds?: number;
  error?: string;
}

export interface UpdateTrackingConfig {
  itemId: string;
  upstreamUrl: string;
  enabled: boolean;
  intervalMinutes: number;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface UpdateCheckHistoryRecord {
  checkId: string;
  itemId: string;
  upstreamUrl: string;
  status: string;
  currentVersion: string | null;
  latestVersion: string | null;
  checkedAt: string;
  message: string;
}

const DEFAULT_RATE_LIMIT_MS = 60_000;

export function compareVersions(a: string, b: string): number {
  const clean = (v: string) =>
    v
      .replace(/^v/i, '')
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function extractGitHubRepo(upstreamUrl: string): { owner: string; repo: string } | null {
  try {
    const u = new URL(upstreamUrl);
    if (u.hostname.toLowerCase() !== 'github.com') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return { owner: parts[0], repo: parts[1].replace(/\.git$/, '') };
    }
  } catch {
    return null;
  }
  return null;
}

export async function setTrackingConfig(
  storage: DesktopFileStorageService,
  itemId: string,
  config: { upstreamUrl: string; enabled?: boolean; intervalMinutes?: number }
): Promise<UpdateTrackingConfig> {
  const trimmedUrl = config.upstreamUrl.trim();
  if (trimmedUrl) {
    await validatePublicUrl(trimmedUrl);
  }
  const db = await storage.getDb();
  const now = new Date().toISOString();
  const enabled = config.enabled ?? Boolean(trimmedUrl);
  const intervalMinutes = Math.max(15, Math.min(43200, Number(config.intervalMinutes) || 1440));

  db.prepare(
    `INSERT INTO update_tracking (item_id, upstream_url, enabled, interval_minutes, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET
       upstream_url = excluded.upstream_url,
       enabled = excluded.enabled,
       interval_minutes = excluded.interval_minutes,
       updated_at = excluded.updated_at`
  ).run(itemId, trimmedUrl, enabled ? 1 : 0, intervalMinutes, now);

  // Also keep manifest upstreamUrl in sync
  await storage.updateItemMetadata(itemId, { upstreamUrl: trimmedUrl });

  const row = db
    .prepare(
      'SELECT item_id, upstream_url, enabled, interval_minutes, last_checked_at, updated_at FROM update_tracking WHERE item_id = ?'
    )
    .get(itemId) as {
    item_id: string;
    upstream_url: string;
    enabled: number;
    interval_minutes: number;
    last_checked_at: string | null;
    updated_at: string;
  };

  return {
    itemId: row.item_id,
    upstreamUrl: row.upstream_url,
    enabled: Boolean(row.enabled),
    intervalMinutes: row.interval_minutes,
    lastCheckedAt: row.last_checked_at,
    updatedAt: row.updated_at,
  };
}

export async function listUpdateHistory(
  storage: DesktopFileStorageService,
  itemId?: string,
  limit = 50
): Promise<UpdateCheckHistoryRecord[]> {
  const db = await storage.getDb();
  const sql = itemId
    ? `SELECT check_id, item_id, upstream_url, status, current_version, latest_version, checked_at, message
       FROM update_checks WHERE item_id = ? ORDER BY checked_at DESC LIMIT ?`
    : `SELECT check_id, item_id, upstream_url, status, current_version, latest_version, checked_at, message
       FROM update_checks ORDER BY checked_at DESC LIMIT ?`;
  const rows = (
    itemId
      ? db.prepare(sql).all(itemId, limit)
      : db.prepare(sql).all(limit)
  ) as Array<{
    check_id: string;
    item_id: string;
    upstream_url: string;
    status: string;
    current_version: string | null;
    latest_version: string | null;
    checked_at: string;
    message: string;
  }>;

  return rows.map((r) => ({
    checkId: r.check_id,
    itemId: r.item_id,
    upstreamUrl: r.upstream_url,
    status: r.status,
    currentVersion: r.current_version,
    latestVersion: r.latest_version,
    checkedAt: r.checked_at,
    message: r.message,
  }));
}

async function recordUpdateCheck(
  storage: DesktopFileStorageService,
  upstreamUrl: string,
  result: UpdateCheckResult
): Promise<void> {
  const db = await storage.getDb();
  const checkId = `chk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const message =
    result.error ||
    (result.status === 'update_available'
      ? `Yeni sürüm bulundu: v${result.latestVersion} (mevcut: v${result.currentVersion})`
      : result.status === 'up_to_date'
        ? `Güncel (v${result.currentVersion})`
        : result.status);

  db.prepare(
    `INSERT INTO update_checks (
      check_id, item_id, upstream_url, status, current_version, latest_version,
      remote_etag, remote_last_modified, checked_at, message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    checkId,
    result.itemId,
    upstreamUrl,
    result.status,
    result.currentVersion,
    result.latestVersion || null,
    null,
    null,
    result.checkedAt,
    message
  );

  db.prepare(
    `INSERT INTO update_tracking (item_id, upstream_url, enabled, interval_minutes, last_checked_at, updated_at)
     VALUES (?, ?, 1, 1440, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET
       last_checked_at = excluded.last_checked_at,
       updated_at = excluded.updated_at`
  ).run(result.itemId, upstreamUrl, result.checkedAt, result.checkedAt);
}

export async function checkItemForUpdate(
  item: ArchiveItem,
  options?: { overrideUrl?: string }
): Promise<UpdateCheckResult> {
  const now = new Date().toISOString();
  const currentVersion = item.metadata.version || '0.0.0';
  const upstreamUrl = (options?.overrideUrl ?? item.metadata.upstreamUrl)?.trim();

  if (!upstreamUrl) {
    return {
      itemId: item.id,
      title: item.title,
      currentVersion,
      status: 'no_source',
      checkedAt: now,
    };
  }

  try {
    const gh = extractGitHubRepo(upstreamUrl);
    if (gh) {
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases/latest`;
      const res = await safeFetchUrl(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
        },
      });
      const json = JSON.parse(res.buffer.toString('utf8')) as {
        tag_name?: string;
        html_url?: string;
        body?: string;
      };
      const latest = (json.tag_name || '').replace(/^v/i, '').trim();
      if (!latest) {
        return {
          itemId: item.id,
          title: item.title,
          currentVersion,
          status: 'error',
          sourceType: 'github_releases',
          checkedAt: now,
          error: 'GitHub release yanıtında tag_name bulunamadı.',
        };
      }
      const isNewer = compareVersions(latest, currentVersion) > 0;
      return {
        itemId: item.id,
        title: item.title,
        currentVersion,
        latestVersion: latest,
        releaseUrl: json.html_url || upstreamUrl,
        releaseNotes: json.body?.slice(0, 600),
        sourceType: 'github_releases',
        status: isNewer ? 'update_available' : 'up_to_date',
        checkedAt: now,
      };
    }

    // RSS/Atom or Official Website fetch
    const res = await safeFetchUrl(upstreamUrl);
    const body = res.buffer.toString('utf8');
    const isFeed =
      res.contentType.includes('xml') ||
      res.contentType.includes('rss') ||
      res.contentType.includes('atom') ||
      body.includes('<feed') ||
      body.includes('<rss');

    const root = parseHtml(body, { lowerCaseTagName: true });
    let candidateText = '';
    if (isFeed) {
      candidateText =
        root.querySelector('entry > title')?.text ||
        root.querySelector('item > title')?.text ||
        '';
    } else {
      candidateText = root.text;
    }

    const versionMatch = candidateText.match(/\bv?(\d+\.\d+(?:\.\d+)?)\b/);
    const detectedVersion = versionMatch ? versionMatch[1] : undefined;

    if (!detectedVersion) {
      return {
        itemId: item.id,
        title: item.title,
        currentVersion,
        status: 'error',
        sourceType: isFeed ? 'rss_atom' : 'website',
        checkedAt: now,
        error: 'Kaynak sayfada sürüm numarası tespit edilemedi.',
      };
    }

    const isNewer = compareVersions(detectedVersion, currentVersion) > 0;
    return {
      itemId: item.id,
      title: item.title,
      currentVersion,
      latestVersion: detectedVersion,
      releaseUrl: res.finalUrl,
      sourceType: isFeed ? 'rss_atom' : 'website',
      status: isNewer ? 'update_available' : 'up_to_date',
      checkedAt: now,
    };
  } catch (err) {
    return {
      itemId: item.id,
      title: item.title,
      currentVersion,
      status: 'error',
      checkedAt: now,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function checkItemForUpdatePersistent(
  storage: DesktopFileStorageService,
  item: ArchiveItem,
  options: { force?: boolean; minIntervalMs?: number } = {}
): Promise<UpdateCheckResult> {
  const db = await storage.getDb();
  const trackRow = db
    .prepare('SELECT upstream_url, last_checked_at, enabled FROM update_tracking WHERE item_id = ?')
    .get(item.id) as { upstream_url: string; last_checked_at: string | null; enabled: number } | undefined;

  const effectiveUrl = (trackRow?.upstream_url || item.metadata.upstreamUrl || '').trim();
  if (!effectiveUrl) {
    return {
      itemId: item.id,
      title: item.title,
      currentVersion: item.metadata.version || '0.0.0',
      status: 'no_source',
      checkedAt: new Date().toISOString(),
    };
  }

  const minIntervalMs = options.minIntervalMs ?? DEFAULT_RATE_LIMIT_MS;
  if (!options.force && trackRow?.last_checked_at) {
    const elapsed = Date.now() - Date.parse(trackRow.last_checked_at);
    if (Number.isFinite(elapsed) && elapsed < minIntervalMs) {
      const retryAfterSeconds = Math.ceil((minIntervalMs - elapsed) / 1000);
      return {
        itemId: item.id,
        title: item.title,
        currentVersion: item.metadata.version || '0.0.0',
        status: 'rate_limited',
        checkedAt: new Date().toISOString(),
        retryAfterSeconds,
        error: `Sık kontrol sınırı: Lütfen ${retryAfterSeconds} sn sonra tekrar deneyin.`,
      };
    }
  }

  const result = await checkItemForUpdate(item, { overrideUrl: effectiveUrl });
  await recordUpdateCheck(storage, effectiveUrl, result);
  return result;
}
