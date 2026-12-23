/**
 * Authoritative Tauri 2 Desktop Service Adapters
 * Routes 100% of desktop functionality through official @tauri-apps/api/core Rust IPC.
 * Zero /api/* HTTP calls, zero Express dependencies, zero silent null fallbacks.
 */

import type { ArchiveItem } from '../types/archive';
import type {
  CatalogQuery,
  DuplicateGroup,
  IntegrityCheckResult,
  StorageStats,
} from '../types/storage';
import { tauriBridge, type TauriBridge } from '../tauri/bridge';
import { buildDesktopGameAssetUrl } from '../player/assetUrl';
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
  NearbyTokenRotationResponse,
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

export class TauriStorageService implements StorageService {
  public readonly mode = 'tauri_desktop' as const;

  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async initialize(): Promise<void> {
    const status = await this.bridge.invoke<{ status: string; error?: string }>(
      'check_system_storage'
    );
    if (status.status !== 'ready') {
      throw new Error(status.error || 'Tauri Rust desktop storage failed to initialize.');
    }
  }

  public async getItem(id: string): Promise<ArchiveItem | null> {
    return this.bridge.invoke<ArchiveItem | null>('storage_get_item', { id });
  }

  public async listItems(query: CatalogQuery = {}): Promise<ArchiveItem[]> {
    const items = await this.bridge.invoke<ArchiveItem[]>('storage_list_items', {
      searchQuery: query.searchQuery || null,
    });
    return items.filter((it) => {
      if (query.category && query.category !== 'all' && query.category !== 'recent') {
        if (query.category === 'favorites' && !it.metadata.isFavorite) return false;
        if (
          query.category === 'updates' &&
          !(it.category === 'software' && it.metadata.upstreamUrl)
        ) {
          return false;
        }
        if (
          query.category !== 'favorites' &&
          query.category !== 'updates' &&
          it.category !== query.category
        ) {
          return false;
        }
      }
      if (query.subCategory && it.subCategory !== query.subCategory) return false;
      if (
        query.tag &&
        !(it.metadata.tags || []).some((t) => t.toLowerCase() === query.tag!.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }

  public async searchWithSnippets(q: string): Promise<SearchSnippetResult[]> {
    return this.bridge.invoke<SearchSnippetResult[]>('storage_search_with_snippets', {
      query: q,
    });
  }

  public async saveItem(item: ArchiveItem): Promise<void> {
    await this.bridge.invoke<void>('storage_save_item', { item });
  }

  public async updateItemMetadata(id: string, patch: ItemMetadataPatch): Promise<ArchiveItem> {
    return this.bridge.invoke<ArchiveItem>('storage_update_metadata', { id, patch });
  }

  public async toggleFavorite(id: string): Promise<boolean> {
    return this.bridge.invoke<boolean>('storage_toggle_favorite', { id });
  }

  public async deleteItem(id: string): Promise<boolean> {
    return this.bridge.invoke<boolean>('storage_delete_item', { id });
  }

  public async getStats(): Promise<StorageStats> {
    const stats = await this.bridge.invoke<StorageStats>('storage_get_stats');
    return { ...stats, isTauriDesktop: true };
  }

  public async checkIntegrity(): Promise<IntegrityCheckResult> {
    return this.bridge.invoke<IntegrityCheckResult>('storage_check_integrity');
  }

  public async rebuildCatalogFromManifests(): Promise<number> {
    return this.bridge.invoke<number>('storage_rebuild_catalog');
  }

  public async findDuplicates(): Promise<DuplicateGroup[]> {
    const raw = await this.bridge.invoke<Record<string, string[]>>('storage_find_duplicates');
    const entries = Object.entries(raw);
    if (entries.length === 0) return [];
    const items = await this.listItems();
    const byId = new Map(items.map((it) => [it.id, it]));
    return entries.map(([sha256, ids]) => ({
      sha256,
      items: ids
        .map((id) => byId.get(id))
        .filter((x): x is ArchiveItem => Boolean(x))
        .map((it) => ({
          id: it.id,
          title: it.title,
          category: it.category,
          sizeBytes: it.content.sizeBytes,
        })),
    }));
  }

  public async exportPortableBundle(id: string): Promise<unknown> {
    return this.bridge.invoke<unknown>('storage_export_portable', { id });
  }

  public async listItemVersions(id: string): Promise<ItemVersionRecord[]> {
    return this.bridge.invoke<ItemVersionRecord[]>('storage_list_item_versions', { id });
  }

  public async cleanupTempFiles(): Promise<TempCleanupResult> {
    return this.bridge.invoke<TempCleanupResult>('storage_cleanup_incomplete_imports');
  }
}

export class TauriImporterService implements ImporterService {
  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async inspectUrl(url: string): Promise<UrlInspectionResult> {
    return this.bridge.invoke<UrlInspectionResult>('importer_inspect_url', { url });
  }

  public async importUrl(
    url: string,
    opts: ImportUrlOptions = {}
  ): Promise<{ items?: ArchiveItem[]; job?: ImportQueueJob; warnings?: string[] }> {
    return this.bridge.invoke<{ items?: ArchiveItem[]; job?: ImportQueueJob; warnings?: string[] }>(
      'importer_import_url',
      {
        request: {
          url,
          title: opts.title ?? null,
          category: opts.category ?? null,
          tags: opts.tags ?? [],
          queued: Boolean(opts.queued),
        },
      }
    );
  }

  public async importFile(
    file: File,
    opts: ImportFileOptions = {}
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }> {
    const base64Content = await fileToBase64(file);
    return this.bridge.invoke<{ items: ArchiveItem[]; warnings: string[] }>(
      'importer_import_file',
      {
        request: {
          fileName: file.name,
          mimeType: file.type || null,
          base64Content,
          title: opts.title ?? null,
          category: opts.category ?? null,
          tags: opts.tags ?? [],
          license: opts.license ?? null,
          author: opts.author ?? null,
        },
      }
    );
  }

  public async inspectWikiXml(xmlContent: string): Promise<WikiInspectResult> {
    return this.bridge.invoke<WikiInspectResult>('importer_inspect_wiki', { xmlContent });
  }

  public async importWikiXml(
    xmlContent: string,
    options: WikiImportOptions
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }> {
    return this.bridge.invoke<{ items: ArchiveItem[]; warnings: string[] }>(
      'importer_import_wiki',
      {
        request: {
          xmlContent,
          mode: options.mode,
          selectedTitles: options.selectedTitles ?? null,
          targetCategory: options.targetCategory ?? null,
          duplicatePolicy: options.duplicatePolicy,
        },
      }
    );
  }
}

export class TauriQueueService implements QueueService {
  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async listQueue(): Promise<ImportQueueJob[]> {
    return this.bridge.invoke<ImportQueueJob[]>('queue_list_jobs');
  }

  public async pauseJob(jobId: string): Promise<void> {
    await this.bridge.invoke<void>('queue_pause_job', { jobId });
  }

  public async resumeJob(jobId: string): Promise<void> {
    await this.bridge.invoke<void>('queue_resume_job', { jobId });
  }

  public async cancelJob(jobId: string): Promise<void> {
    await this.bridge.invoke<void>('queue_cancel_job', { jobId });
  }

  public async retryJob(jobId: string): Promise<void> {
    await this.bridge.invoke<void>('queue_retry_job', { jobId });
  }

  public async controlJob(jobId: string, action: QueueAction): Promise<void> {
    switch (action) {
      case 'pause':
        return this.pauseJob(jobId);
      case 'resume':
        return this.resumeJob(jobId);
      case 'cancel':
        return this.cancelJob(jobId);
      case 'retry':
        return this.retryJob(jobId);
    }
  }
}

export class TauriYouTubeService implements YouTubeService {
  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async getStatus(): Promise<YtDlpStatus> {
    return this.bridge.invoke<YtDlpStatus>('youtube_detect_ytdlp');
  }

  public async updateYtDlp(): Promise<{ updated: boolean; output: string }> {
    return this.bridge.invoke<{ updated: boolean; output: string }>('youtube_update_ytdlp');
  }

  public async archive(
    req: YouTubeArchiveRequest
  ): Promise<{ item: ArchiveItem; warnings: string[] }> {
    return this.bridge.invoke<{ item: ArchiveItem; warnings: string[] }>('youtube_archive', {
      request: req,
    });
  }

  public async cancelArchive(jobId: string): Promise<boolean> {
    return this.bridge.invoke<boolean>('youtube_cancel_archive', { jobId });
  }

  public async getComments(itemId: string): Promise<YouTubeComment[]> {
    return this.bridge.invoke<YouTubeComment[]>('youtube_get_comments', { itemId });
  }
}

export class TauriNearbyService implements NearbyService {
  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async getStatus(): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_get_status');
  }

  public async setMode(mode: NearbyMode): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_set_mode', { mode });
  }

  public async rotatePin(): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_rotate_pin');
  }

  public async requestPairing(input: NearbyPairRequest): Promise<NearbyPairResponse> {
    return this.bridge.invoke<NearbyPairResponse>('nearby_pair_device', { request: input });
  }

  public async rotateDeviceToken(deviceId: string): Promise<NearbyTokenRotationResponse> {
    return this.bridge.invoke<NearbyTokenRotationResponse>('nearby_rotate_token', { deviceId });
  }

  public async revokeDevice(deviceId: string): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_revoke_device', { deviceId });
  }

  public async listTransfers(): Promise<NearbyTransferRecord[]> {
    return this.bridge.invoke<NearbyTransferRecord[]>('nearby_list_transfers');
  }

  public async requestTransfer(
    input: NearbyTransferRequestInput
  ): Promise<NearbyTransferRecord> {
    return this.bridge.invoke<NearbyTransferRecord>('nearby_request_transfer', { request: input });
  }

  public async approveTransfer(
    transferId: string,
    conflictPolicy?: NearbyConflictPolicy
  ): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_approve_transfer', {
      transferId,
      conflictPolicy: conflictPolicy ?? null,
    });
  }

  public async rejectTransfer(transferId: string): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_reject_transfer', { transferId });
  }

  public async cancelTransfer(transferId: string): Promise<NearbyStatus> {
    return this.bridge.invoke<NearbyStatus>('nearby_cancel_transfer', { transferId });
  }

  public async pullTransfer(
    transferId: string,
    opts: { peerUrl: string; token: string; expectedCertFingerprint?: string }
  ): Promise<NearbyTransferRecord> {
    return this.bridge.invoke<NearbyTransferRecord>('nearby_pull_transfer', {
      transferId,
      peerUrl: opts.peerUrl,
      token: opts.token,
      expectedCertFingerprint: opts.expectedCertFingerprint ?? null,
    });
  }
}

export class TauriMediaProviderService implements MediaProviderService {
  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async listProviders(): Promise<StockProviderStatus[]> {
    return this.bridge.invoke<StockProviderStatus[]>('media_list_providers');
  }

  public async search(provider: StockProviderId, query: string): Promise<StockSearchResponse> {
    return this.bridge.invoke<StockSearchResponse>('media_search_stock', { provider, query });
  }

  public async configureApiKey(
    provider: StockProviderId,
    apiKey: string
  ): Promise<StockProviderStatus> {
    return this.bridge.invoke<StockProviderStatus>('media_set_provider_key', {
      provider,
      apiKey,
    });
  }

  public async clearApiKey(provider: StockProviderId): Promise<StockProviderStatus> {
    return this.bridge.invoke<StockProviderStatus>('media_clear_provider_key', { provider });
  }
}

export class TauriUpdateWatcherService implements UpdateWatcherService {
  constructor(private readonly bridge: TauriBridge = tauriBridge) {}

  public async checkAllUpdates(force: boolean = false): Promise<UpdateCheckResult[]> {
    return this.bridge.invoke<UpdateCheckResult[]>('updates_check_all', { force });
  }

  public async checkItemUpdate(itemId: string, force: boolean = false): Promise<UpdateCheckResult> {
    return this.bridge.invoke<UpdateCheckResult>('updates_check_item', { itemId, force });
  }

  public async setTrackingConfig(
    itemId: string,
    config: { upstreamUrl: string; enabled: boolean; intervalMinutes?: number }
  ): Promise<UpdateTrackingConfig> {
    return this.bridge.invoke<UpdateTrackingConfig>('updates_set_tracking', {
      itemId,
      upstreamUrl: config.upstreamUrl,
      enabled: config.enabled,
      intervalMinutes: config.intervalMinutes ?? 60,
    });
  }

  public async removeTracking(itemId: string): Promise<boolean> {
    return this.bridge.invoke<boolean>('updates_remove_tracking', { itemId });
  }

  public async listTrackingStatus(): Promise<UpdateTrackingConfig[]> {
    return this.bridge.invoke<UpdateTrackingConfig[]>('updates_list_tracking');
  }

  public async listHistory(itemId?: string): Promise<UpdateCheckHistoryRecord[]> {
    return this.bridge.invoke<UpdateCheckHistoryRecord[]>('updates_list_history', {
      itemId: itemId ?? null,
    });
  }
}

export class TauriGameAssetService implements GameAssetService {
  constructor(
    private readonly bridge: TauriBridge = tauriBridge,
    private readonly windowsPlatform?: boolean
  ) {}

  public resolveAssetUrl(itemId: string, relativePath: string): string {
    return buildDesktopGameAssetUrl(itemId, relativePath, this.windowsPlatform);
  }

  public async checkRuffleStatus(): Promise<RuffleStatus> {
    return this.bridge.invoke<RuffleStatus>('player_ruffle_status');
  }

  public async disposeSession(sessionId: string): Promise<void> {
    await this.bridge.invoke<void>('player_dispose_session', { sessionId });
  }
}

export function createTauriBackendServices(bridge: TauriBridge = tauriBridge): BackendServices {
  return {
    mode: 'tauri_desktop',
    storage: new TauriStorageService(bridge),
    importer: new TauriImporterService(bridge),
    queue: new TauriQueueService(bridge),
    youtube: new TauriYouTubeService(bridge),
    nearby: new TauriNearbyService(bridge),
    mediaProviders: new TauriMediaProviderService(bridge),
    updateWatcher: new TauriUpdateWatcherService(bridge),
    gameAssets: new TauriGameAssetService(bridge),
  };
}
