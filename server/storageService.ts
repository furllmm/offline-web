/**
 * Real Filesystem + SQLite FTS5 + Manifest-First Storage Service
 *
 * Canonical data lives in OfflineWeb/Library/<Category>/<item-id>/manifest.json and associated files.
 * SQLite (.offlineweb/catalog.db) is a rebuildable, transactional FTS5 index.
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ArchiveItem, ContentCategory } from '../src/core/types/archive';
import type {
  CatalogQuery,
  IntegrityCheckResult,
  StorageStats,
} from '../src/core/types/storage';
import { INITIAL_ARCHIVE_ITEMS } from '../src/core/data/sampleArchive';
import { openSqliteDatabase, type SqliteDatabase } from './sqliteAdapter';
import { safeResolveWithin, validateSafeId } from './security';

export interface ManifestRecord {
  schemaVersion: '1.0.0';
  item: ArchiveItem;
  generatedBy: string;
  exportedAt: string;
}

export interface DuplicateGroup {
  sha256: string;
  items: Array<{ id: string; title: string; category: string; sizeBytes: number }>;
}

export interface StoredFilePayload {
  relativePath: string;
  data: Buffer | string;
  mimeType?: string;
}

export class DesktopFileStorageService {
  public readonly rootDir: string;
  public readonly dbPath: string;
  private db: SqliteDatabase | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(
      rootDir || process.env.OFFLINE_WEB_DATA_DIR || path.join(process.cwd(), 'OfflineWeb')
    );
    this.dbPath = path.join(this.rootDir, '.offlineweb', 'catalog.db');
  }

  public async initialize(seedIfEmpty = true): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._initialize(seedIfEmpty);
    return this.initPromise;
  }

  private async _initialize(seedIfEmpty: boolean): Promise<void> {
    await this.ensureDirectoryLayout();
    this.db = await openSqliteDatabase(this.dbPath);
    this.runMigrations();

    // Check if catalog is empty while manifests exist on disk -> auto-recover!
    const countRow = this.db.prepare('SELECT COUNT(*) as cnt FROM items').get() as { cnt: number };
    if (countRow.cnt === 0) {
      const rebuilt = await this.rebuildCatalogFromManifests();
      if (rebuilt === 0 && seedIfEmpty) {
        // Seed initial sample archive as real files + manifests on disk
        for (const item of INITIAL_ARCHIVE_ITEMS) {
          await this._saveItemInternal(item);
        }
      }
    }
  }

  private async ensureDirectoryLayout(): Promise<void> {
    const dirs = [
      'Library/Web',
      'Library/Wiki',
      'Library/Media',
      'Library/Software',
      'Library/Games',
      'Library/YouTube',
      'Library/Documents',
      'Objects',
      'Collections',
      'Exports',
      '.offlineweb/thumbnails',
      '.offlineweb/cache',
      '.offlineweb/logs',
    ];
    for (const rel of dirs) {
      await fs.mkdir(path.join(this.rootDir, rel), { recursive: true });
    }
  }

  private runMigrations(): void {
    if (!this.db) throw new Error('Database not opened');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        sub_category TEXT NOT NULL,
        summary TEXT,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        is_favorite INTEGER NOT NULL DEFAULT 0,
        manifest_path TEXT NOT NULL,
        item_dir TEXT NOT NULL,
        item_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_category ON items(category, sub_category);
      CREATE INDEX IF NOT EXISTS idx_items_sha256 ON items(sha256);
      CREATE INDEX IF NOT EXISTS idx_items_created ON items(created_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
        id UNINDEXED,
        title,
        summary,
        raw_text,
        tags,
        notes,
        comments_text,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS item_versions (
        version_id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        version TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        manifest_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS import_queue (
        job_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        source_label TEXT NOT NULL,
        status TEXT NOT NULL,
        progress_percent INTEGER NOT NULL DEFAULT 0,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        total_bytes INTEGER,
        speed_bytes_per_sec INTEGER NOT NULL DEFAULT 0,
        stage TEXT NOT NULL,
        failed_stage TEXT,
        stage_history_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        imported_item_ids_json TEXT NOT NULL DEFAULT '[]',
        request_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS nearby_devices (
        device_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        platform TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        paired_at TEXT NOT NULL,
        last_seen TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS nearby_transfers (
        transfer_id TEXT PRIMARY KEY,
        direction TEXT NOT NULL,
        peer_device_id TEXT NOT NULL,
        peer_name TEXT NOT NULL,
        item_id TEXT NOT NULL,
        item_title TEXT NOT NULL,
        conflict_policy TEXT NOT NULL DEFAULT 'keep_both',
        status TEXT NOT NULL,
        progress_percent INTEGER NOT NULL DEFAULT 0,
        transferred_bytes INTEGER NOT NULL DEFAULT 0,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        speed_bytes_per_sec INTEGER NOT NULL DEFAULT 0,
        verified_sha256 TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS update_tracking (
        item_id TEXT PRIMARY KEY,
        upstream_url TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        interval_minutes INTEGER NOT NULL DEFAULT 1440,
        last_checked_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS update_checks (
        check_id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        upstream_url TEXT NOT NULL,
        status TEXT NOT NULL,
        current_version TEXT,
        latest_version TEXT,
        remote_etag TEXT,
        remote_last_modified TEXT,
        checked_at TEXT NOT NULL,
        message TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_update_checks_item ON update_checks(item_id, checked_at DESC);
    `);

    const existingV1 = this.db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get();
    if (!existingV1) {
      this.db
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)')
        .run(new Date().toISOString());
    }
    const existingV2 = this.db.prepare('SELECT version FROM schema_migrations WHERE version = 2').get();
    if (!existingV2) {
      this.db
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?)')
        .run(new Date().toISOString());
    }
  }

  public async getDb(): Promise<SqliteDatabase> {
    await this.initialize(false);
    if (!this.db) throw new Error('Database not initialized');
    return this.db;
  }

  public static calculateSha256(data: Buffer | string): string {
    return crypto.createHash('sha256').update(data).digest('hex');
  }

  public static async calculateFileSha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fsSync.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  public static getCategoryFolder(category: ContentCategory, subCategory: string): string {
    if (subCategory === 'youtube' || subCategory === 'video') {
      // Dedicated YouTube folder when tagged or sourced from youtube
      if (subCategory === 'youtube') return path.join('Library', 'YouTube');
    }
    if (subCategory === 'wiki') return path.join('Library', 'Wiki');
    if (subCategory === 'web_game' || subCategory === 'game') return path.join('Library', 'Games');
    switch (category) {
      case 'web':
        return path.join('Library', 'Web');
      case 'media':
        return path.join('Library', 'Media');
      case 'software':
        return path.join('Library', 'Software');
      case 'documents':
        return path.join('Library', 'Documents');
      default:
        return path.join('Library', 'Web');
    }
  }

  public getItemDirectory(item: Pick<ArchiveItem, 'id' | 'category' | 'subCategory' | 'source'>): string {
    validateSafeId(item.id);
    const isYoutube =
      item.source?.domain?.includes('youtube.com') ||
      item.source?.domain?.includes('youtu.be') ||
      item.source?.originalUrl?.includes('youtube.com') ||
      item.source?.originalUrl?.includes('youtu.be');
    const relFolder = isYoutube
      ? path.join('Library', 'YouTube')
      : DesktopFileStorageService.getCategoryFolder(item.category, item.subCategory);
    return safeResolveWithin(this.rootDir, relFolder, item.id);
  }

  public static async atomicWriteFile(targetPath: string, data: Buffer | string): Promise<void> {
    const dir = path.dirname(targetPath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = path.join(
      dir,
      `.tmp_${path.basename(targetPath)}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    );
    const handle = await fs.open(tmpPath, 'w');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, targetPath);
  }

  public async saveItem(
    item: ArchiveItem,
    extraFiles: StoredFilePayload[] = [],
    commentsText: string = ''
  ): Promise<ArchiveItem> {
    await this.initialize(false);
    return this._saveItemInternal(item, extraFiles, commentsText);
  }

  private async _saveItemInternal(
    item: ArchiveItem,
    extraFiles: StoredFilePayload[] = [],
    commentsText: string = ''
  ): Promise<ArchiveItem> {
    if (!this.db) throw new Error('Database unavailable');
    validateSafeId(item.id);

    const itemDir = this.getItemDirectory(item);
    await fs.mkdir(itemDir, { recursive: true });

    const savedAssets = [...(item.content.assets || [])];

    // Write any attached binary/text files atomically & compute real SHA-256
    for (const f of extraFiles) {
      const targetFile = safeResolveWithin(itemDir, f.relativePath);
      const buf = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data;
      await DesktopFileStorageService.atomicWriteFile(targetFile, buf);
      const fileHash = DesktopFileStorageService.calculateSha256(buf);

      // Deduplicated immutable content-addressed copy in Objects/[sha256]
      const objectPath = safeResolveWithin(this.rootDir, 'Objects', fileHash);
      if (!fsSync.existsSync(objectPath)) {
        await DesktopFileStorageService.atomicWriteFile(objectPath, buf);
      }

      const existingIdx = savedAssets.findIndex((a) => a.relativePath === f.relativePath);
      const assetMeta = {
        relativePath: f.relativePath,
        mimeType: f.mimeType || 'application/octet-stream',
        sizeBytes: buf.byteLength,
        sha256: fileHash,
      };
      if (existingIdx >= 0) {
        savedAssets[existingIdx] = assetMeta;
      } else {
        savedAssets.push(assetMeta);
      }
    }

    // Write HTML entrypoint if embedded content exists and not already in extraFiles
    if (
      item.content.htmlEmbedContent &&
      !extraFiles.some((f) => f.relativePath === (item.content.entrypoint || 'index.html'))
    ) {
      const entryRel = item.content.entrypoint || 'index.html';
      if (entryRel.endsWith('.html') || entryRel.endsWith('.htm')) {
        const entryPath = safeResolveWithin(itemDir, entryRel);
        await DesktopFileStorageService.atomicWriteFile(entryPath, item.content.htmlEmbedContent);
      }
    }

    // Recompute real item SHA-256 from primary payload when missing or verify existing
    let primarySha = item.content.sha256;
    if (!primarySha || primarySha.length !== 64 || !/^[0-9a-f]{64}$/i.test(primarySha)) {
      const hashSource =
        extraFiles[0]?.data ?? item.content.htmlEmbedContent ?? item.content.rawText ?? item.title;
      primarySha = DesktopFileStorageService.calculateSha256(hashSource);
    }

    const updatedItem: ArchiveItem = {
      ...item,
      content: {
        ...item.content,
        sha256: primarySha,
        assets: savedAssets,
      },
      updatedAt: new Date().toISOString(),
    };

    // Write canonical manifest.json atomically
    const manifest: ManifestRecord = {
      schemaVersion: '1.0.0',
      item: updatedItem,
      generatedBy: 'Offline Web Storage Engine v0.3.0',
      exportedAt: new Date().toISOString(),
    };
    const manifestPath = path.join(itemDir, 'manifest.json');
    await DesktopFileStorageService.atomicWriteFile(
      manifestPath,
      JSON.stringify(manifest, null, 2)
    );

    this.indexItemTransaction(updatedItem, manifestPath, itemDir, commentsText);
    return updatedItem;
  }

  private indexItemTransaction(
    item: ArchiveItem,
    manifestPath: string,
    itemDir: string,
    commentsText: string = ''
  ): void {
    if (!this.db) throw new Error('Database not initialized');
    const relManifest = path.relative(this.rootDir, manifestPath);
    const relDir = path.relative(this.rootDir, itemDir);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO items (
            id, title, category, sub_category, summary, sha256, size_bytes,
            is_favorite, manifest_path, item_dir, item_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            category = excluded.category,
            sub_category = excluded.sub_category,
            summary = excluded.summary,
            sha256 = excluded.sha256,
            size_bytes = excluded.size_bytes,
            is_favorite = excluded.is_favorite,
            manifest_path = excluded.manifest_path,
            item_dir = excluded.item_dir,
            item_json = excluded.item_json,
            updated_at = excluded.updated_at`
        )
        .run(
          item.id,
          item.title,
          item.category,
          item.subCategory,
          item.summary || null,
          item.content.sha256,
          item.content.sizeBytes,
          item.metadata.isFavorite ? 1 : 0,
          relManifest,
          relDir,
          JSON.stringify(item),
          item.createdAt,
          item.updatedAt
        );

      this.db.prepare('DELETE FROM items_fts WHERE id = ?').run(item.id);
      this.db
        .prepare(
          `INSERT INTO items_fts (id, title, summary, raw_text, tags, notes, comments_text)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          item.id,
          item.title,
          item.summary || '',
          item.content.rawText || '',
          (item.metadata.tags || []).join(' '),
          item.metadata.notes || '',
          commentsText
        );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public async getItem(id: string): Promise<ArchiveItem | null> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');
    validateSafeId(id);
    const row = this.db.prepare('SELECT item_json FROM items WHERE id = ?').get(id) as
      | { item_json: string }
      | undefined;
    if (!row) return null;
    return JSON.parse(row.item_json) as ArchiveItem;
  }

  public async getItemDirectoryById(id: string): Promise<string | null> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');
    validateSafeId(id);
    const row = this.db.prepare('SELECT item_dir FROM items WHERE id = ?').get(id) as
      | { item_dir: string }
      | undefined;
    if (!row) return null;
    return safeResolveWithin(this.rootDir, row.item_dir);
  }

  public async listItems(query: CatalogQuery = {}): Promise<ArchiveItem[]> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');

    const conditions: string[] = [];
    const params: unknown[] = [];

    const hasSearch = Boolean(query.searchQuery && query.searchQuery.trim().length > 0);

    if (query.category && query.category !== 'all') {
      if (query.category === 'favorites') {
        conditions.push('i.is_favorite = 1');
      } else if (query.category === 'updates') {
        conditions.push("i.category = 'software' AND json_extract(i.item_json, '$.metadata.upstreamUrl') IS NOT NULL");
      } else if (query.category !== 'recent') {
        conditions.push('i.category = ?');
        params.push(query.category);
      }
    }

    if (query.subCategory) {
      conditions.push('i.sub_category = ?');
      params.push(query.subCategory);
    }

    if (query.tag) {
      conditions.push("EXISTS (SELECT 1 FROM json_each(i.item_json, '$.metadata.tags') WHERE lower(value) = lower(?))");
      params.push(query.tag);
    }

    let sql: string;
    if (hasSearch) {
      const ftsTokens = query.searchQuery!
        .trim()
        .split(/\s+/)
        .map((t) => `"${t.replace(/"/g, '')}"*`)
        .join(' ');
      conditions.push('items_fts MATCH ?');
      params.push(ftsTokens);

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      sql = `
        SELECT i.item_json,
               snippet(items_fts, -1, '<mark>', '</mark>', '...', 24) as snippet
        FROM items i
        INNER JOIN items_fts ON i.id = items_fts.id
        ${whereClause}
        ORDER BY bm25(items_fts) ASC, i.created_at DESC
      `;
    } else {
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const orderColumn =
        query.sortBy === 'title'
          ? 'i.title'
          : query.sortBy === 'sizeBytes'
            ? 'i.size_bytes'
            : query.sortBy === 'updatedAt'
              ? 'i.updated_at'
              : 'i.created_at';
      const orderDir = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
      sql = `SELECT i.item_json FROM items i ${whereClause} ORDER BY ${orderColumn} ${orderDir}`;
    }

    const rows = this.db.prepare(sql).all(...params) as Array<{
      item_json: string;
      snippet?: string;
    }>;

    return rows.map((r) => JSON.parse(r.item_json) as ArchiveItem);
  }

  public async searchWithSnippets(
    searchQuery: string,
    filters: { category?: string; tag?: string; dateFrom?: string; dateTo?: string } = {}
  ): Promise<Array<{ item: ArchiveItem; snippet: string; rank: number }>> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');
    const trimmed = searchQuery.trim();
    if (!trimmed) return [];

    const conditions: string[] = ['items_fts MATCH ?'];
    const ftsTokens = trimmed
      .split(/\s+/)
      .map((t) => `"${t.replace(/"/g, '')}"*`)
      .join(' ');
    const params: unknown[] = [ftsTokens];

    if (filters.category && filters.category !== 'all') {
      conditions.push('i.category = ?');
      params.push(filters.category);
    }
    if (filters.tag) {
      conditions.push("EXISTS (SELECT 1 FROM json_each(i.item_json, '$.metadata.tags') WHERE lower(value) = lower(?))");
      params.push(filters.tag);
    }
    if (filters.dateFrom) {
      conditions.push('i.created_at >= ?');
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      conditions.push('i.created_at <= ?');
      params.push(filters.dateTo);
    }

    const rows = this.db
      .prepare(
        `SELECT i.item_json,
                snippet(items_fts, -1, '[[MATCH]]', '[[/MATCH]]', '...', 20) as snippet,
                bm25(items_fts) as rank
         FROM items i
         INNER JOIN items_fts ON i.id = items_fts.id
         WHERE ${conditions.join(' AND ')}
         ORDER BY rank ASC
         LIMIT 100`
      )
      .all(...params) as Array<{ item_json: string; snippet: string; rank: number }>;

    return rows.map((r) => ({
      item: JSON.parse(r.item_json) as ArchiveItem,
      snippet: r.snippet,
      rank: r.rank,
    }));
  }

  public async toggleFavorite(id: string): Promise<boolean> {
    const item = await this.getItem(id);
    if (!item) throw new Error(`Item not found: ${id}`);
    item.metadata.isFavorite = !item.metadata.isFavorite;
    await this.saveItem(item);
    return item.metadata.isFavorite;
  }

  public async updateItemMetadata(
    id: string,
    patch: { title?: string; summary?: string; tags?: string[]; notes?: string; upstreamUrl?: string }
  ): Promise<ArchiveItem> {
    const item = await this.getItem(id);
    if (!item) throw new Error(`Item not found: ${id}`);
    const updated: ArchiveItem = {
      ...item,
      title: patch.title ?? item.title,
      summary: patch.summary ?? item.summary,
      metadata: {
        ...item.metadata,
        tags: patch.tags ?? item.metadata.tags,
        notes: patch.notes ?? item.metadata.notes,
        upstreamUrl: patch.upstreamUrl !== undefined ? patch.upstreamUrl : item.metadata.upstreamUrl,
      },
    };
    return this.saveItem(updated);
  }

  /**
   * Snapshots an existing item manifest into versions/<ver>/manifest.json and records it in item_versions
   * before an explicitly approved overwrite/update.
   */
  public async preserveVersion(existingItem: ArchiveItem, versionLabel?: string): Promise<{
    versionId: string;
    version: string;
    manifestPath: string;
  }> {
    await this.initialize(false);
    if (!this.db) throw new Error('Database not initialized');
    const itemDir = this.getItemDirectory(existingItem);
    const label = (versionLabel || existingItem.metadata.version || `v_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const versionId = `ver_${existingItem.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const versionManifestAbs = safeResolveWithin(itemDir, 'versions', `${label}_${Date.now()}`, 'manifest.json');
    const manifestSnapshot: ManifestRecord = {
      schemaVersion: '1.0.0',
      item: existingItem,
      generatedBy: 'Offline Web Version Snapshot',
      exportedAt: new Date().toISOString(),
    };
    await DesktopFileStorageService.atomicWriteFile(
      versionManifestAbs,
      JSON.stringify(manifestSnapshot, null, 2)
    );
    const relManifest = path.relative(this.rootDir, versionManifestAbs);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO item_versions (version_id, item_id, version, sha256, size_bytes, manifest_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        versionId,
        existingItem.id,
        label,
        existingItem.content.sha256,
        existingItem.content.sizeBytes,
        relManifest,
        now
      );
    return { versionId, version: label, manifestPath: relManifest };
  }

  public async listItemVersions(itemId: string): Promise<Array<{
    versionId: string;
    itemId: string;
    version: string;
    sha256: string;
    sizeBytes: number;
    manifestPath: string;
    createdAt: string;
  }>> {
    await this.initialize(false);
    if (!this.db) throw new Error('Database not initialized');
    validateSafeId(itemId);
    const rows = this.db
      .prepare(
        `SELECT version_id, item_id, version, sha256, size_bytes, manifest_path, created_at
         FROM item_versions WHERE item_id = ? ORDER BY created_at DESC`
      )
      .all(itemId) as Array<{
      version_id: string;
      item_id: string;
      version: string;
      sha256: string;
      size_bytes: number;
      manifest_path: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      versionId: r.version_id,
      itemId: r.item_id,
      version: r.version,
      sha256: r.sha256,
      sizeBytes: r.size_bytes,
      manifestPath: r.manifest_path,
      createdAt: r.created_at,
    }));
  }

  /**
   * Removes stale atomic temp files (.tmp_*) and orphaned partial downloads (.part) left behind by crashes.
   */
  public async cleanupIncompleteTempFiles(): Promise<{ removedCount: number; removedPaths: string[] }> {
    const removedPaths: string[] = [];
    const scanDirs = [path.join(this.rootDir, 'Library'), path.join(this.rootDir, '.offlineweb', 'cache')];

    const walk = async (dir: string): Promise<void> => {
      if (!fsSync.existsSync(dir)) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && (entry.name.startsWith('.tmp_') || entry.name.endsWith('.part'))) {
          try {
            await fs.unlink(full);
            removedPaths.push(path.relative(this.rootDir, full));
          } catch {
            // ignore locked or already deleted file
          }
        }
      }
    };

    for (const dir of scanDirs) {
      await walk(dir);
    }
    return { removedCount: removedPaths.length, removedPaths };
  }

  public async deleteItem(id: string): Promise<boolean> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');
    validateSafeId(id);

    const row = this.db.prepare('SELECT item_dir FROM items WHERE id = ?').get(id) as
      | { item_dir: string }
      | undefined;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const res = this.db.prepare('DELETE FROM items WHERE id = ?').run(id) as { changes: number };
      this.db.prepare('DELETE FROM items_fts WHERE id = ?').run(id);
      this.db.exec('COMMIT');

      if (row?.item_dir) {
        const absDir = safeResolveWithin(this.rootDir, row.item_dir);
        const libraryRoot = path.join(this.rootDir, 'Library');
        if (absDir.startsWith(libraryRoot + path.sep) && fsSync.existsSync(absDir)) {
          await fs.rm(absDir, { recursive: true, force: true });
        }
      }
      return res.changes > 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public async getStats(): Promise<StorageStats & { diskFreeBytes?: number; diskTotalBytes?: number; duplicateGroupsCount: number }> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');

    const rows = this.db
      .prepare('SELECT category, COUNT(*) as cnt, COALESCE(SUM(size_bytes), 0) as bytes FROM items GROUP BY category')
      .all() as Array<{ category: ContentCategory; cnt: number; bytes: number }>;

    const categoryCounts: Record<ContentCategory, number> = {
      web: 0,
      media: 0,
      software: 0,
      documents: 0,
      other: 0,
    };

    let totalItems = 0;
    let totalSizeBytes = 0;
    for (const r of rows) {
      if (r.category in categoryCounts) {
        categoryCounts[r.category] = r.cnt;
      }
      totalItems += r.cnt;
      totalSizeBytes += r.bytes;
    }

    const favRow = this.db.prepare('SELECT COUNT(*) as cnt FROM items WHERE is_favorite = 1').get() as {
      cnt: number;
    };
    const dupGroups = await this.findDuplicates();

    let diskFreeBytes: number | undefined;
    let diskTotalBytes: number | undefined;
    try {
      const statFs = await fs.statfs(this.rootDir);
      diskFreeBytes = Number(statFs.bavail) * Number(statFs.bsize);
      diskTotalBytes = Number(statFs.blocks) * Number(statFs.bsize);
    } catch {
      // statfs unsupported on some virtual mounts
    }

    return {
      totalItems,
      totalSizeBytes,
      categoryCounts,
      favoriteCount: favRow.cnt,
      manifestCount: totalItems,
      catalogVersion: '1.0.0-sqlite-fts5',
      isTauriDesktop: false,
      diskFreeBytes,
      diskTotalBytes,
      duplicateGroupsCount: dupGroups.length,
    };
  }

  public async rebuildCatalogFromManifests(): Promise<number> {
    if (!this.db) {
      await this.ensureDirectoryLayout();
      this.db = await openSqliteDatabase(this.dbPath);
      this.runMigrations();
    }

    this.db.exec('DELETE FROM items; DELETE FROM items_fts;');
    const libDir = path.join(this.rootDir, 'Library');
    let restored = 0;

    const walk = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath);
        } else if (entry.isFile() && entry.name === 'manifest.json') {
          try {
            const raw = await fs.readFile(fullPath, 'utf8');
            const parsed = JSON.parse(raw) as ManifestRecord;
            if (parsed?.item?.id) {
              // Also index comments.json if present for YouTube items
              let commentsText = '';
              const commentsFile = path.join(path.dirname(fullPath), 'comments', 'comments.json');
              if (fsSync.existsSync(commentsFile)) {
                try {
                  const commentsJson = JSON.parse(await fs.readFile(commentsFile, 'utf8')) as Array<{
                    author?: string;
                    text?: string;
                  }>;
                  commentsText = commentsJson.map((c) => `${c.author || ''}: ${c.text || ''}`).join('\n');
                } catch {
                  // ignore malformed optional comments file
                }
              }
              this.indexItemTransaction(parsed.item, fullPath, path.dirname(fullPath), commentsText);
              restored++;
            }
          } catch (err) {
            console.warn(`[Storage] Skipped corrupted manifest at ${fullPath}:`, err);
          }
        }
      }
    };

    if (fsSync.existsSync(libDir)) {
      await walk(libDir);
    }
    return restored;
  }

  public async checkIntegrity(): Promise<IntegrityCheckResult> {
    const start = performance.now();
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');

    const rows = this.db
      .prepare('SELECT id, title, manifest_path, item_dir, item_json FROM items')
      .all() as Array<{
      id: string;
      title: string;
      manifest_path: string;
      item_dir: string;
      item_json: string;
    }>;

    let validCount = 0;
    let corruptedCount = 0;
    const missingFiles: string[] = [];

    for (const row of rows) {
      const manifestAbs = safeResolveWithin(this.rootDir, row.manifest_path);
      if (!fsSync.existsSync(manifestAbs)) {
        corruptedCount++;
        missingFiles.push(`${row.title}: Missing manifest.json (${row.manifest_path})`);
        continue;
      }

      const item = JSON.parse(row.item_json) as ArchiveItem;
      const itemDirAbs = safeResolveWithin(this.rootDir, row.item_dir);
      let itemOk = true;

      if (!item.content.sha256 || !/^[0-9a-f]{64}$/i.test(item.content.sha256)) {
        itemOk = false;
        missingFiles.push(`${row.title}: Invalid primary SHA-256 digest`);
      }

      // Verify all stored asset files & hashes on disk!
      if (item.content.assets && item.content.assets.length > 0) {
        for (const asset of item.content.assets) {
          const assetAbs = safeResolveWithin(itemDirAbs, asset.relativePath);
          if (!fsSync.existsSync(assetAbs)) {
            itemOk = false;
            missingFiles.push(`${row.title}: Missing asset ${asset.relativePath}`);
          } else if (asset.sha256) {
            const actualHash = await DesktopFileStorageService.calculateFileSha256(assetAbs);
            if (actualHash !== asset.sha256) {
              itemOk = false;
              missingFiles.push(`${row.title}: SHA-256 mismatch on ${asset.relativePath}`);
            }
          }
        }
      }

      if (itemOk) {
        validCount++;
      } else {
        corruptedCount++;
      }
    }

    return {
      checkedCount: rows.length,
      validCount,
      corruptedCount,
      missingFiles,
      durationMs: Math.round(performance.now() - start),
    };
  }

  public async findDuplicates(): Promise<DuplicateGroup[]> {
    await this.initialize();
    if (!this.db) throw new Error('Database not initialized');
    const rows = this.db
      .prepare("SELECT id, title, category, sha256, size_bytes FROM items WHERE sha256 != ''")
      .all() as Array<{ id: string; title: string; category: string; sha256: string; size_bytes: number }>;

    const map = new Map<string, DuplicateGroup['items']>();
    for (const r of rows) {
      const list = map.get(r.sha256) || [];
      list.push({ id: r.id, title: r.title, category: r.category, sizeBytes: r.size_bytes });
      map.set(r.sha256, list);
    }

    const groups: DuplicateGroup[] = [];
    for (const [sha256, items] of map.entries()) {
      if (items.length > 1) {
        groups.push({ sha256, items });
      }
    }
    return groups;
  }

  public async exportPortableBundle(id: string): Promise<{ manifest: ManifestRecord; files: Array<{ path: string; base64: string }> }> {
    const item = await this.getItem(id);
    if (!item) throw new Error(`Item not found: ${id}`);
    const itemDir = this.getItemDirectory(item);
    const files: Array<{ path: string; base64: string }> = [];

    const collect = async (dir: string) => {
      if (!fsSync.existsSync(dir)) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          await collect(full);
        } else if (e.isFile()) {
          const buf = await fs.readFile(full);
          files.push({ path: path.relative(itemDir, full), base64: buf.toString('base64') });
        }
      }
    };
    await collect(itemDir);

    return {
      manifest: {
        schemaVersion: '1.0.0',
        item,
        generatedBy: 'Offline Web Portable Exporter v0.3.0',
        exportedAt: new Date().toISOString(),
      },
      files,
    };
  }

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.initPromise = null;
    }
  }
}
