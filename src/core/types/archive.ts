/**
 * Offline Web — Core Archive Data Models
 * Manifest-First & Desktop Library Types
 */

export type ContentCategory = 'web' | 'media' | 'software' | 'documents' | 'other';

export type SubCategory =
  | 'article' | 'wiki' | 'forum' | 'documentation' | 'news'
  | 'photo' | 'pixel_art' | 'model_3d' | 'texture' | 'audio' | 'video' | 'font'
  | 'program' | 'game' | 'web_game' | 'mod' | 'code_repo'
  | 'pdf' | 'map' | 'collection';

export interface ContentSource {
  sourceType: 'url' | 'file_upload' | 'xml_dump' | 'archive_zip' | 'manual';
  originalUrl?: string;
  domain?: string;
  author?: string;
  license?: string;
  importedAt: string; // ISO 8601
}

export interface ContentRelation {
  targetId: string;
  targetTitle?: string;
  relationType: 'wiki_link' | 'collection_item' | 'version_of' | 'shared_source' | 'shared_tag';
  label?: string;
}

export interface ContentAsset {
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
}

export interface ArchiveItemContent {
  entrypoint?: string; // 'index.html', 'main.wasm', 'game.swf', 'app.zip'
  rawText?: string;    // Full-text indexed plain text
  sizeBytes: number;
  sha256: string;
  assets?: ContentAsset[];
  // For web games or interactive content:
  gameTechnology?: 'html5' | 'canvas' | 'webgl' | 'wasm' | 'flash' | 'other';
  htmlEmbedContent?: string; // Sandboxed offline HTML
}

export interface ContentMetadata {
  tags: string[];
  version?: string;
  upstreamUrl?: string; // GitHub release / official site for updates
  systemRequirements?: string;
  isFavorite: boolean;
  notes?: string;
  rating?: number;
}

export interface ArchiveItem {
  id: string; // UUID v4
  title: string;
  category: ContentCategory;
  subCategory: SubCategory;
  summary?: string;
  source: ContentSource;
  content: ArchiveItemContent;
  metadata: ContentMetadata;
  relations: ContentRelation[];
  createdAt: string;
  updatedAt: string;
}

export interface ManifestFile {
  schemaVersion: '1.0.0';
  item: ArchiveItem;
  generatedBy: string;
  exportedAt: string;
}
