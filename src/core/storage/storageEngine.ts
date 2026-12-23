/**
 * Unified Storage Engine
 * Delegates every storage operation exclusively to the single authoritative backend adapter:
 * - Tauri 2 Rust IPC in packaged desktop mode (no /api/* dev server calls)
 * - Local Express + SQLite FTS5 server in browser preview/dev mode
 */

import { ArchiveItem } from '../types/archive';
import {
  CatalogQuery,
  DuplicateGroup,
  IntegrityCheckResult,
  StorageEngineInterface,
  StorageStats,
} from '../types/storage';
import {
  backendServices,
  type ItemMetadataPatch,
  type ItemVersionRecord,
  type SearchSnippetResult,
  type StorageService,
  type TempCleanupResult,
} from '../services';

export class StorageEngine implements StorageEngineInterface {
  private static instance: StorageEngine;
  private initialized = false;
  private adapter: StorageService;

  private constructor() {
    this.adapter = backendServices.storage;
  }

  public static getInstance(): StorageEngine {
    if (!StorageEngine.instance) {
      StorageEngine.instance = new StorageEngine();
    }
    return StorageEngine.instance;
  }

  public getBackendMode(): StorageService['mode'] {
    return this.adapter.mode;
  }

  public async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.adapter.initialize();
    this.initialized = true;
  }

  public async getItem(id: string): Promise<ArchiveItem | null> {
    return this.adapter.getItem(id);
  }

  public async listItems(query: CatalogQuery = {}): Promise<ArchiveItem[]> {
    return this.adapter.listItems(query);
  }

  public async searchWithSnippets(
    q: string,
    filters: { category?: string; tag?: string; dateFrom?: string; dateTo?: string } = {}
  ): Promise<SearchSnippetResult[]> {
    return this.adapter.searchWithSnippets(q, filters);
  }

  public async saveItem(item: ArchiveItem): Promise<void> {
    return this.adapter.saveItem(item);
  }

  public async updateItemMetadata(id: string, patch: ItemMetadataPatch): Promise<ArchiveItem> {
    return this.adapter.updateItemMetadata(id, patch);
  }

  public async deleteItem(id: string): Promise<boolean> {
    return this.adapter.deleteItem(id);
  }

  public async toggleFavorite(id: string): Promise<boolean> {
    return this.adapter.toggleFavorite(id);
  }

  public async getStats(): Promise<StorageStats> {
    return this.adapter.getStats();
  }

  public async checkIntegrity(): Promise<IntegrityCheckResult> {
    return this.adapter.checkIntegrity();
  }

  public async rebuildCatalogFromManifests(): Promise<number> {
    return this.adapter.rebuildCatalogFromManifests();
  }

  public async findDuplicates(): Promise<DuplicateGroup[]> {
    return this.adapter.findDuplicates();
  }

  public async exportPortableBundle(id: string): Promise<unknown> {
    return this.adapter.exportPortableBundle(id);
  }

  public async listItemVersions(id: string): Promise<ItemVersionRecord[]> {
    return this.adapter.listItemVersions(id);
  }

  public async cleanupTempFiles(): Promise<TempCleanupResult> {
    return this.adapter.cleanupTempFiles();
  }

  /**
   * Real cryptographic SHA-256 only. Never returns a fake pseudo-hash.
   */
  public static async calculateSha256(content: string | ArrayBuffer): Promise<string> {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      throw new Error('WebCrypto SubtleCrypto SHA-256 is unavailable in this context.');
    }
    const encoder = new TextEncoder();
    const data = typeof content === 'string' ? encoder.encode(content) : new Uint8Array(content);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
}

export const storageEngine = StorageEngine.getInstance();
