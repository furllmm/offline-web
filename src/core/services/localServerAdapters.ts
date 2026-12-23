/**
 * Development / Browser Preview Service Adapters
 * Used strictly when running outside the Tauri 2 desktop shell.
 * Express /api/* endpoint calls are intentionally confined to this single module.
 */

import type { ArchiveItem } from '../types/archive';
import type {
  CatalogQuery,
  DuplicateGroup,
  IntegrityCheckResult,
  StorageStats,
} from '../types/storage';
import { buildDevServerGameAssetUrl } from '../player/assetUrl';
import type {
  BackendServices,
  GameAssetService,
  ImportFileOptions,
  ImportQueueJob,
  ImportUrlOptions,
  ImporterService,
  ItemMetadataPatch,
  ItemVersionRecord,
  MediaProviderService,
  NearbyConflictPolicy,
  NearbyMode,
  NearbyPairRequest,
  NearbyPairResponse,
  NearbyService,
  NearbyStatus,
  NearbyTransferRecord,
  NearbyTransferRequestInput,
  QueueAction,
  QueueService,
  RuffleStatus,
  SearchSnippetResult,
  StockProviderId,
  StockProviderStatus,
  StockSearchResponse,
  StorageService,
  TempCleanupResult,
  UpdateCheckHistoryRecord,
  UpdateCheckResult,
  UpdateTrackingConfig,
  UpdateWatcherService,
  UrlInspectionResult,
  WikiImportOptions,
  WikiInspectResult,
  YouTubeArchiveRequest,
  YouTubeComment,
  YouTubeService,
  YtDlpStatus,
} from './types';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

async function readJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return data;
}

class LocalServerStorageService implements StorageService {
  public readonly mode = 'local_server_dev' as const;

  public async initialize(): Promise<void> {
    const res = await fetch('/api/storage/stats');
    if (!res.ok) {
      throw new Error(`Storage backend unavailable (HTTP ${res.status})`);
    }
  }

  public async getItem(id: string): Promise<ArchiveItem | null> {
    const res = await fetch(`/api/storage/items/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    const data = await readJsonOrThrow<{ item: ArchiveItem }>(res, 'Failed to fetch item');
    return data.item;
  }

  public async listItems(query: CatalogQuery = {}): Promise<ArchiveItem[]> {
    const params = new URLSearchParams();
    if (query.category) params.set('category', query.category);
    if (query.subCategory) params.set('subCategory', query.subCategory);
    if (query.tag) params.set('tag', query.tag);
    if (query.searchQuery) params.set('q', query.searchQuery);
    if (query.sortBy) params.set('sortBy', query.sortBy);
    if (query.sortOrder) params.set('sortOrder', query.sortOrder);

    const res = await fetch(`/api/storage/items?${params.toString()}`);
    const data = await readJsonOrThrow<{ items: ArchiveItem[] }>(res, 'Failed to list items');
    return data.items;
  }

  public async searchWithSnippets(
    q: string,
    filters: { category?: string; tag?: string; dateFrom?: string; dateTo?: string } = {}
  ): Promise<SearchSnippetResult[]> {
    const params = new URLSearchParams({ q });
    if (filters.category) params.set('category', filters.category);
    if (filters.tag) params.set('tag', filters.tag);
    if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
    if (filters.dateTo) params.set('dateTo', filters.dateTo);
    const res = await fetch(`/api/storage/search?${params.toString()}`);
    const data = await readJsonOrThrow<{ results: SearchSnippetResult[] }>(res, 'Search failed');
    return data.results;
  }

  public async saveItem(item: ArchiveItem): Promise<void> {
    const res = await fetch('/api/importer/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: item.content.entrypoint || `${item.id}.txt`,
        textContent: item.content.rawText || item.summary || item.title,
        title: item.title,
        category: item.category,
        subCategory: item.subCategory,
        tags: item.metadata.tags,
        license: item.source.license,
        author: item.source.author,
      }),
    });
    await readJsonOrThrow<unknown>(res, 'Failed to save item');
  }

  public async updateItemMetadata(id: string, patch: ItemMetadataPatch): Promise<ArchiveItem> {
    const res = await fetch(`/api/storage/items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await readJsonOrThrow<{ item: ArchiveItem }>(res, 'Failed to update metadata');
    return data.item;
  }

  public async toggleFavorite(id: string): Promise<boolean> {
    const res = await fetch(`/api/storage/items/${encodeURIComponent(id)}/favorite`, {
      method: 'POST',
    });
    const data = await readJsonOrThrow<{ isFavorite: boolean }>(res, 'Failed to toggle favorite');
    return data.isFavorite;
  }

  public async deleteItem(id: string): Promise<boolean> {
    const res = await fetch(`/api/storage/items/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const data = await readJsonOrThrow<{ deleted: boolean }>(res, 'Failed to delete item');
    return data.deleted;
  }

  public async getStats(): Promise<StorageStats> {
    const res = await fetch('/api/storage/stats');
    const stats = await readJsonOrThrow<StorageStats>(res, 'Failed to load storage stats');
    stats.isTauriDesktop = false;
    return stats;
  }

  public async checkIntegrity(): Promise<IntegrityCheckResult> {
    const res = await fetch('/api/storage/integrity', { method: 'POST' });
    return readJsonOrThrow<IntegrityCheckResult>(res, 'Integrity check failed');
  }

  public async rebuildCatalogFromManifests(): Promise<number> {
    const res = await fetch('/api/storage/rebuild', { method: 'POST' });
    const data = await readJsonOrThrow<{ restoredCount: number }>(res, 'Catalog rebuild failed');
    return data.restoredCount;
  }

  public async findDuplicates(): Promise<DuplicateGroup[]> {
    const res = await fetch('/api/storage/duplicates');
    const data = await readJsonOrThrow<{ groups: DuplicateGroup[] }>(res, 'Duplicate check failed');
    return data.groups;
  }

  public async exportPortableBundle(id: string): Promise<unknown> {
    const res = await fetch(`/api/storage/items/${encodeURIComponent(id)}/export`);
    return readJsonOrThrow<unknown>(res, 'Export failed');
  }

  public async listItemVersions(id: string): Promise<ItemVersionRecord[]> {
    const res = await fetch(`/api/storage/items/${encodeURIComponent(id)}/versions`);
    const data = await readJsonOrThrow<{ versions?: ItemVersionRecord[] }>(
      res,
      'Failed to load item versions'
    );
    return data.versions || [];
  }

  public async cleanupTempFiles(): Promise<TempCleanupResult> {
    const res = await fetch('/api/storage/cleanup-temp', { method: 'POST' });
    return readJsonOrThrow<TempCleanupResult>(res, 'Temp cleanup failed');
  }
}

class LocalServerImporterService implements ImporterService {
  public async inspectUrl(url: string): Promise<UrlInspectionResult> {
    return {
      url,
      reachable: false,
      error: 'URL inspection without import is only implemented in the Rust desktop backend.',
    };
  }

  public async importUrl(
    url: string,
    opts: ImportUrlOptions = {}
  ): Promise<{ items?: ArchiveItem[]; job?: ImportQueueJob; warnings?: string[] }> {
    const res = await fetch('/api/importer/url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        title: opts.title,
        category: opts.category,
        tags: opts.tags || [],
        queued: Boolean(opts.queued),
      }),
    });
    return readJsonOrThrow<{ items?: ArchiveItem[]; job?: ImportQueueJob; warnings?: string[] }>(
      res,
      'URL import failed'
    );
  }

  public async importFile(
    file: File,
    opts: ImportFileOptions = {}
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }> {
    const base64Content = await fileToBase64(file);
    const res = await fetch('/api/importer/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type,
        base64Content,
        title: opts.title,
        category: opts.category,
        tags: opts.tags || [],
        license: opts.license,
        author: opts.author,
      }),
    });
    const data = await readJsonOrThrow<{ items?: ArchiveItem[]; warnings?: string[] }>(
      res,
      'File import failed'
    );
    return { items: data.items || [], warnings: data.warnings || [] };
  }

  public async inspectWikiXml(xmlContent: string): Promise<WikiInspectResult> {
    const res = await fetch('/api/importer/wiki/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xmlContent }),
    });
    return readJsonOrThrow<WikiInspectResult>(res, 'Wiki XML inspection failed');
  }

  public async importWikiXml(
    xmlContent: string,
    options: WikiImportOptions
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }> {
    const res = await fetch('/api/importer/wiki/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xmlContent, ...options }),
    });
    const data = await readJsonOrThrow<{ items?: ArchiveItem[]; warnings?: string[] }>(
      res,
      'Wiki import failed'
    );
    return { items: data.items || [], warnings: data.warnings || [] };
  }
}

class LocalServerQueueService implements QueueService {
  public async listQueue(): Promise<ImportQueueJob[]> {
    const res = await fetch('/api/importer/queue');
    if (!res.ok) return [];
    const data = (await res.json()) as { jobs?: ImportQueueJob[] };
    return data.jobs || [];
  }

  public async pauseJob(jobId: string): Promise<void> {
    await this.controlJob(jobId, 'pause');
  }

  public async resumeJob(jobId: string): Promise<void> {
    await this.controlJob(jobId, 'resume');
  }

  public async cancelJob(jobId: string): Promise<void> {
    await this.controlJob(jobId, 'cancel');
  }

  public async retryJob(jobId: string): Promise<void> {
    await this.controlJob(jobId, 'retry');
  }

  public async controlJob(jobId: string, action: QueueAction): Promise<void> {
    const res = await fetch(`/api/importer/queue/${encodeURIComponent(jobId)}/${action}`, {
      method: 'POST',
    });
    if (!res.ok) {
      throw new Error(`Queue action "${action}" failed (HTTP ${res.status})`);
    }
  }
}

class LocalServerYouTubeService implements YouTubeService {
  public async getStatus(): Promise<YtDlpStatus> {
    const res = await fetch('/api/youtube/status');
    return readJsonOrThrow<YtDlpStatus>(res, 'Failed to check yt-dlp status');
  }

  public async updateYtDlp(): Promise<{ updated: boolean; output: string }> {
    const res = await fetch('/api/youtube/update-ytdlp', { method: 'POST' });
    return readJsonOrThrow<{ updated: boolean; output: string }>(res, 'Failed to update yt-dlp');
  }

  public async archive(
    req: YouTubeArchiveRequest
  ): Promise<{ item: ArchiveItem; warnings: string[] }> {
    const res = await fetch('/api/youtube/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    const data = await readJsonOrThrow<{ item?: ArchiveItem; warnings?: string[] }>(
      res,
      'YouTube archive failed'
    );
    if (!data.item) throw new Error('YouTube archive did not return an item.');
    return { item: data.item, warnings: data.warnings || [] };
  }

  public async cancelArchive(jobId: string): Promise<boolean> {
    const res = await fetch(`/api/importer/queue/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
    return res.ok;
  }

  public async getComments(itemId: string): Promise<YouTubeComment[]> {
    const res = await fetch(`/api/youtube/${encodeURIComponent(itemId)}/comments`);
    if (!res.ok) return [];
    const data = (await res.json()) as { comments?: YouTubeComment[] };
    return data.comments || [];
  }
}

class LocalServerNearbyService implements NearbyService {
  public async getStatus(): Promise<NearbyStatus> {
    const res = await fetch('/api/nearby/status');
    return readJsonOrThrow<NearbyStatus>(res, 'Failed to fetch Nearby status');
  }

  public async setMode(mode: NearbyMode): Promise<NearbyStatus> {
    const res = await fetch('/api/nearby/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    return readJsonOrThrow<NearbyStatus>(res, 'Failed to change Nearby mode');
  }

  public async rotatePin(): Promise<NearbyStatus> {
    const res = await fetch('/api/nearby/pin', { method: 'POST' });
    await readJsonOrThrow<unknown>(res, 'Failed to rotate pairing PIN');
    return this.getStatus();
  }

  public async requestPairing(input: NearbyPairRequest): Promise<NearbyPairResponse> {
    const res = await fetch('/api/nearby/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<NearbyPairResponse>(res, 'Pairing failed');
  }

  public async revokeDevice(deviceId: string): Promise<NearbyStatus> {
    const res = await fetch(`/api/nearby/devices/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
    });
    await readJsonOrThrow<unknown>(res, 'Failed to revoke device');
    return this.getStatus();
  }

  public async listTransfers(): Promise<NearbyTransferRecord[]> {
    const res = await fetch('/api/nearby/transfers');
    const data = await readJsonOrThrow<{ transfers?: NearbyTransferRecord[] }>(
      res,
      'Failed to list transfers'
    );
    return data.transfers || [];
  }

  public async requestTransfer(
    input: NearbyTransferRequestInput
  ): Promise<NearbyTransferRecord> {
    const res = await fetch('/api/nearby/transfers/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return readJsonOrThrow<NearbyTransferRecord>(res, 'Failed to request transfer');
  }

  public async approveTransfer(
    transferId: string,
    conflictPolicy?: NearbyConflictPolicy
  ): Promise<NearbyStatus> {
    const res = await fetch(`/api/nearby/transfers/${encodeURIComponent(transferId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(conflictPolicy ? { conflictPolicy } : {}),
    });
    await readJsonOrThrow<unknown>(res, 'Failed to approve transfer');
    return this.getStatus();
  }

  public async rejectTransfer(transferId: string): Promise<NearbyStatus> {
    const res = await fetch(`/api/nearby/transfers/${encodeURIComponent(transferId)}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await readJsonOrThrow<unknown>(res, 'Failed to reject transfer');
    return this.getStatus();
  }

  public async cancelTransfer(transferId: string): Promise<NearbyStatus> {
    const res = await fetch(`/api/nearby/transfers/${encodeURIComponent(transferId)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await readJsonOrThrow<unknown>(res, 'Failed to cancel transfer');
    return this.getStatus();
  }

  public async pullTransfer(
    transferId: string,
    opts: { peerUrl: string; token: string }
  ): Promise<NearbyTransferRecord> {
    const res = await fetch(`/api/nearby/transfers/${encodeURIComponent(transferId)}/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    return readJsonOrThrow<NearbyTransferRecord>(res, 'Failed to pull transfer');
  }
}

class LocalServerMediaProviderService implements MediaProviderService {
  public async listProviders(): Promise<StockProviderStatus[]> {
    const res = await fetch('/api/media/stock/providers');
    const data = await readJsonOrThrow<{ providers?: StockProviderStatus[] }>(
      res,
      'Failed to load stock providers'
    );
    return data.providers || [];
  }

  public async search(provider: StockProviderId, query: string): Promise<StockSearchResponse> {
    const res = await fetch(
      `/api/media/stock/search?provider=${encodeURIComponent(provider)}&q=${encodeURIComponent(query)}`
    );
    return readJsonOrThrow<StockSearchResponse>(res, 'Stock media search failed');
  }

  public async configureApiKey(): Promise<StockProviderStatus> {
    throw new Error(
      'In browser dev preview mode, configure stock media API keys via server environment variables (.env).'
    );
  }

  public async clearApiKey(): Promise<StockProviderStatus> {
    throw new Error(
      'In browser dev preview mode, remove stock media API keys from server environment variables (.env).'
    );
  }
}

class LocalServerUpdateWatcherService implements UpdateWatcherService {
  public async checkAllUpdates(): Promise<UpdateCheckResult[]> {
    const res = await fetch('/api/software/check-updates', { method: 'POST' });
    const data = await readJsonOrThrow<{ results?: UpdateCheckResult[] }>(
      res,
      'Update check failed'
    );
    return data.results || [];
  }

  public async checkItemUpdate(itemId: string, force: boolean = false): Promise<UpdateCheckResult> {
    const res = await fetch(`/api/software/${encodeURIComponent(itemId)}/check-update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force }),
    });
    return readJsonOrThrow<UpdateCheckResult>(res, 'Item update check failed');
  }

  public async setTrackingConfig(
    itemId: string,
    config: { upstreamUrl: string; enabled: boolean; intervalMinutes?: number }
  ): Promise<UpdateTrackingConfig> {
    const res = await fetch(`/api/software/${encodeURIComponent(itemId)}/tracking`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    return readJsonOrThrow<UpdateTrackingConfig>(res, 'Failed to save tracking URL');
  }

  public async removeTracking(itemId: string): Promise<boolean> {
    const res = await fetch(`/api/software/${encodeURIComponent(itemId)}/tracking`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ upstreamUrl: '', enabled: false }),
    });
    return res.ok;
  }

  public async listTrackingStatus(): Promise<UpdateTrackingConfig[]> {
    return [];
  }

  public async listHistory(itemId?: string): Promise<UpdateCheckHistoryRecord[]> {
    const q = itemId ? `?itemId=${encodeURIComponent(itemId)}` : '';
    const res = await fetch(`/api/software/update-history${q}`);
    const data = await readJsonOrThrow<{ history?: UpdateCheckHistoryRecord[] }>(
      res,
      'Failed to load update history'
    );
    return data.history || [];
  }
}

class LocalServerGameAssetService implements GameAssetService {
  public resolveAssetUrl(itemId: string, relativePath: string): string {
    return buildDevServerGameAssetUrl(itemId, relativePath);
  }

  public async checkRuffleStatus(): Promise<RuffleStatus> {
    try {
      const res = await fetch('/api/player/ruffle-status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as RuffleStatus;
    } catch {
      return {
        available: false,
        expectedPath: '.offlineweb/runtimes/ruffle/ruffle.js',
        note: 'Yerel Ruffle durumu masaüstü sunucusu üzerinden doğrulanamadı.',
      };
    }
  }

  public async disposeSession(): Promise<void> {
    // Browser preview sessions are managed locally in WebGamePlayerEngine.
  }
}

export function createLocalServerBackendServices(): BackendServices {
  return {
    mode: 'local_server_dev',
    storage: new LocalServerStorageService(),
    importer: new LocalServerImporterService(),
    queue: new LocalServerQueueService(),
    youtube: new LocalServerYouTubeService(),
    nearby: new LocalServerNearbyService(),
    mediaProviders: new LocalServerMediaProviderService(),
    updateWatcher: new LocalServerUpdateWatcherService(),
    gameAssets: new LocalServerGameAssetService(),
  };
}
