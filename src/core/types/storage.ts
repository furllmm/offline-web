/**
 * Storage Engine — Types and Interfaces
 */

import { ArchiveItem, ContentCategory, SubCategory } from './archive';

export interface CatalogQuery {
  category?: ContentCategory | 'all' | 'favorites' | 'recent' | 'updates';
  subCategory?: SubCategory;
  tag?: string;
  searchQuery?: string;
  sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'sizeBytes';
  sortOrder?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface StorageStats {
  totalItems: number;
  totalSizeBytes: number;
  categoryCounts: Record<ContentCategory, number>;
  favoriteCount: number;
  manifestCount: number;
  catalogVersion: string;
  isTauriDesktop: boolean;
  rootDir?: string;
  dbPath?: string;
  diskFreeBytes?: number;
  diskTotalBytes?: number;
  duplicateGroupsCount?: number;
}

export interface IntegrityCheckResult {
  checkedCount: number;
  validCount: number;
  corruptedCount: number;
  missingFiles: string[];
  durationMs: number;
}

export interface DuplicateGroup {
  sha256: string;
  items: Array<{ id: string; title: string; category: string; sizeBytes: number }>;
}

export interface StorageEngineInterface {
  initialize(): Promise<void>;
  getItem(id: string): Promise<ArchiveItem | null>;
  listItems(query?: CatalogQuery): Promise<ArchiveItem[]>;
  saveItem(item: ArchiveItem): Promise<void>;
  deleteItem(id: string): Promise<boolean>;
  toggleFavorite(id: string): Promise<boolean>;
  getStats(): Promise<StorageStats>;
  checkIntegrity(): Promise<IntegrityCheckResult>;
  rebuildCatalogFromManifests(): Promise<number>;
}
