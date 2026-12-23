/**
 * Shared typed backend service interfaces for Offline Web.
 * One authoritative implementation is selected once per runtime:
 * - Tauri 2 Rust IPC adapters in packaged desktop mode
 * - Local Express preview adapters in browser/development mode
 */

import type { ArchiveItem, ContentCategory } from '../types/archive';
import type {
  CatalogQuery,
  DuplicateGroup,
  IntegrityCheckResult,
  StorageStats,
} from '../types/storage';

export type BackendRuntimeMode = 'tauri_desktop' | 'local_server_dev';

export interface SearchSnippetResult {
  item: ArchiveItem;
  snippet: string;
  rank: number;
}

export interface ItemMetadataPatch {
  title?: string;
  summary?: string;
  tags?: string[];
  notes?: string;
  upstreamUrl?: string;
}

export interface ItemVersionRecord {
  versionId: string;
  itemId: string;
  reason: string;
  sha256: string;
  createdAt: string;
}

export interface TempCleanupResult {
  removedCount: number;
  removedPaths: string[];
}

export interface StorageService {
  readonly mode: BackendRuntimeMode;
  initialize(): Promise<void>;
  getItem(id: string): Promise<ArchiveItem | null>;
  listItems(query?: CatalogQuery): Promise<ArchiveItem[]>;
  searchWithSnippets(
    q: string,
    filters?: { category?: string; tag?: string; dateFrom?: string; dateTo?: string }
  ): Promise<SearchSnippetResult[]>;
  saveItem(item: ArchiveItem): Promise<void>;
  updateItemMetadata(id: string, patch: ItemMetadataPatch): Promise<ArchiveItem>;
  toggleFavorite(id: string): Promise<boolean>;
  deleteItem(id: string): Promise<boolean>;
  getStats(): Promise<StorageStats>;
  checkIntegrity(): Promise<IntegrityCheckResult>;
  rebuildCatalogFromManifests(): Promise<number>;
  findDuplicates(): Promise<DuplicateGroup[]>;
  exportPortableBundle(id: string): Promise<unknown>;
  listItemVersions(id: string): Promise<ItemVersionRecord[]>;
  cleanupTempFiles(): Promise<TempCleanupResult>;
}

export interface ImportQueueJob {
  jobId: string;
  title: string;
  kind: string;
  sourceLabel: string;
  status: 'queued' | 'paused' | 'running' | 'completed' | 'failed' | 'cancelled';
  progressPercent: number;
  downloadedBytes?: number;
  totalBytes?: number | null;
  speedBytesPerSec?: number;
  stage: string;
  failedStage?: string;
  error?: string;
  warnings: string[];
  importedItemIds: string[];
  canResume?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WikiInspectResult {
  valid: boolean;
  error?: string;
  siteInfo?: { siteName: string; baseUrl?: string; generator?: string };
  pageCount: number;
  pages?: Array<{
    title: string;
    categories: string[];
    linksCount: number;
    mediaCount: number;
    revisionId?: string;
  }>;
  categories?: string[];
}

export interface ImportUrlOptions {
  title?: string;
  category?: ContentCategory;
  tags?: string[];
  queued?: boolean;
}

export interface ImportFileOptions {
  title?: string;
  category?: ContentCategory;
  tags?: string[];
  license?: string;
  author?: string;
}

export interface WikiImportOptions {
  mode: 'full' | 'selective' | 'category';
  selectedTitles?: string[];
  targetCategory?: string;
  duplicatePolicy: 'skip' | 'update';
}

export interface UrlInspectionResult {
  url: string;
  reachable: boolean;
  contentType?: string;
  title?: string;
  contentLength?: number;
  error?: string;
}

export interface ImporterService {
  inspectUrl(url: string): Promise<UrlInspectionResult>;
  importUrl(
    url: string,
    opts?: ImportUrlOptions
  ): Promise<{ items?: ArchiveItem[]; job?: ImportQueueJob; warnings?: string[] }>;
  importFile(
    file: File,
    opts?: ImportFileOptions
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }>;
  inspectWikiXml(xmlContent: string): Promise<WikiInspectResult>;
  importWikiXml(
    xmlContent: string,
    options: WikiImportOptions
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }>;
}

export type QueueAction = 'pause' | 'resume' | 'cancel' | 'retry';

export interface QueueService {
  listQueue(): Promise<ImportQueueJob[]>;
  pauseJob(jobId: string): Promise<void>;
  resumeJob(jobId: string): Promise<void>;
  cancelJob(jobId: string): Promise<void>;
  retryJob(jobId: string): Promise<void>;
  controlJob(jobId: string, action: QueueAction): Promise<void>;
}

export interface YtDlpStatus {
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  guidance: string;
}

export interface YouTubeArchiveRequest {
  url: string;
  mode: 'video' | 'audio' | 'metadata_only' | 'comments_only';
  format?: string;
  downloadThumbnail: boolean;
  downloadSubtitles: boolean;
  includeAutoSubtitles: boolean;
  downloadComments: boolean;
  includeReplies: boolean;
  commentLimit: number;
  tags?: string[];
}

export interface YouTubeComment {
  id: string;
  author: string;
  text: string;
  likes: number;
  parentId?: string;
  publishedAt?: string;
}

export interface YouTubeService {
  getStatus(): Promise<YtDlpStatus>;
  updateYtDlp(): Promise<{ updated: boolean; output: string }>;
  archive(req: YouTubeArchiveRequest): Promise<{ item: ArchiveItem; warnings: string[] }>;
  cancelArchive(jobId: string): Promise<boolean>;
  getComments(itemId: string): Promise<YouTubeComment[]>;
}

export type NearbyMode = 'off' | 'server' | 'read_only' | 'sync';
export type NearbyConflictPolicy = 'skip' | 'keep_both' | 'overwrite_approved';

export interface NearbyTransferRecord {
  transferId: string;
  direction: 'incoming' | 'outgoing';
  peerName: string;
  itemId: string;
  itemTitle: string;
  conflictPolicy: NearbyConflictPolicy;
  status: string;
  progressPercent: number;
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  verifiedSha256?: string;
  error?: string;
}

export interface NearbyStatus {
  mode: NearbyMode;
  deviceName: string;
  lanUrls: string[];
  tlsEnabled?: boolean;
  certFingerprintSha256?: string | null;
  pairingPin: string | null;
  pairingExpiresAt: string | null;
  pairingLockedUntil?: string | null;
  failedPinAttempts?: number;
  pairedDevices: Array<{
    deviceId: string;
    deviceName: string;
    pairedAt: string;
    permissions: 'read_only' | 'sync';
    tokenExpiresAt?: string | null;
    revokedAt?: string | null;
  }>;
  transfers?: NearbyTransferRecord[];
  transports: {
    lanHttp: { supported: boolean; active: boolean; tls?: boolean; certFingerprintSha256?: string | null; note: string };
    wifiDirect: { supported: boolean; note: string };
    bluetooth: { supported: boolean; note: string };
  };
}

export interface NearbyPairRequest {
  pin: string;
  deviceName: string;
  permissions?: 'read_only' | 'sync';
}

export interface NearbyPairResponse {
  deviceId: string;
  token: string;
  tokenExpiresAt?: string;
  certFingerprintSha256?: string | null;
  permissions: 'read_only' | 'sync';
}

export interface NearbyTokenRotationResponse {
  deviceId: string;
  token: string;
  tokenExpiresAt: string;
}

export interface NearbyTransferRequestInput {
  peerName: string;
  itemId: string;
  itemTitle: string;
  direction?: 'incoming' | 'outgoing';
  conflictPolicy?: NearbyConflictPolicy;
}

export interface NearbyService {
  getStatus(): Promise<NearbyStatus>;
  setMode(mode: NearbyMode): Promise<NearbyStatus>;
  rotatePin(): Promise<NearbyStatus>;
  requestPairing(input: NearbyPairRequest): Promise<NearbyPairResponse>;
  rotateDeviceToken?(deviceId: string): Promise<NearbyTokenRotationResponse>;
  revokeDevice(deviceId: string): Promise<NearbyStatus>;
  listTransfers(): Promise<NearbyTransferRecord[]>;
  requestTransfer(input: NearbyTransferRequestInput): Promise<NearbyTransferRecord>;
  approveTransfer(
    transferId: string,
    conflictPolicy?: NearbyConflictPolicy
  ): Promise<NearbyStatus>;
  rejectTransfer(transferId: string): Promise<NearbyStatus>;
  cancelTransfer(transferId: string): Promise<NearbyStatus>;
  pullTransfer(
    transferId: string,
    opts: { peerUrl: string; token: string; expectedCertFingerprint?: string }
  ): Promise<NearbyTransferRecord>;
}

export type StockProviderId = 'unsplash' | 'pexels' | 'pixabay';

export interface StockProviderStatus {
  provider: StockProviderId;
  configured: boolean;
  licensePolicy: string;
}

export interface StockPhotoResult {
  provider: StockProviderId;
  id: string;
  title: string;
  author: string;
  sourceUrl: string;
  downloadUrl: string;
  thumbnailUrl: string;
  license: string;
}

export interface StockSearchResponse {
  configured: boolean;
  results: StockPhotoResult[];
  message?: string;
}

export interface MediaProviderService {
  listProviders(): Promise<StockProviderStatus[]>;
  search(provider: StockProviderId, query: string): Promise<StockSearchResponse>;
  configureApiKey(provider: StockProviderId, apiKey: string): Promise<StockProviderStatus>;
  clearApiKey(provider: StockProviderId): Promise<StockProviderStatus>;
}

export interface UpdateCheckResult {
  itemId: string;
  title: string;
  currentVersion: string;
  status: 'up_to_date' | 'update_available' | 'no_source' | 'rate_limited' | 'error';
  latestVersion?: string;
  releaseUrl?: string;
  sourceType?: string;
  retryAfterSeconds?: number;
  error?: string;
}

export interface UpdateTrackingConfig {
  itemId: string;
  upstreamUrl: string;
  enabled: boolean;
  intervalMinutes: number;
  lastCheckedAt?: string;
}

export interface UpdateCheckHistoryRecord {
  id: string;
  itemId: string;
  status: string;
  latestVersion?: string;
  checkedAt: string;
  error?: string;
}

export interface UpdateWatcherService {
  checkAllUpdates(force?: boolean): Promise<UpdateCheckResult[]>;
  checkItemUpdate(itemId: string, force?: boolean): Promise<UpdateCheckResult>;
  setTrackingConfig(
    itemId: string,
    config: { upstreamUrl: string; enabled: boolean; intervalMinutes?: number }
  ): Promise<UpdateTrackingConfig>;
  removeTracking(itemId: string): Promise<boolean>;
  listTrackingStatus(): Promise<UpdateTrackingConfig[]>;
  listHistory(itemId?: string): Promise<UpdateCheckHistoryRecord[]>;
}

export interface RuffleStatus {
  available: boolean;
  expectedPath: string;
  note: string;
}

export interface GameAssetService {
  resolveAssetUrl(itemId: string, relativePath: string): string;
  checkRuffleStatus(): Promise<RuffleStatus>;
  disposeSession(sessionId: string): Promise<void>;
}

export interface BackendServices {
  readonly mode: BackendRuntimeMode;
  readonly storage: StorageService;
  readonly importer: ImporterService;
  readonly queue: QueueService;
  readonly youtube: YouTubeService;
  readonly nearby: NearbyService;
  readonly mediaProviders: MediaProviderService;
  readonly updateWatcher: UpdateWatcherService;
  readonly gameAssets: GameAssetService;
}
