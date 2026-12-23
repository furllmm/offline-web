/**
 * Universal Importer — Types and Interfaces
 */

import { ArchiveItem, ContentCategory, SubCategory } from './archive';

export type InputSourceType =
  | 'url'
  | 'file'
  | 'folder'
  | 'zip'
  | 'tar'
  | 'xml_dump'
  | 'rss'
  | 'pdf'
  | 'game_package';

export interface DetectionResult {
  sourceType: InputSourceType;
  suggestedCategory: ContentCategory;
  suggestedSubCategory: SubCategory;
  confidence: number;
  mimeType?: string;
  extension?: string;
  metadata?: Record<string, unknown>;
  handlerId: string;
}

export interface RawImportData {
  sourceType: InputSourceType;
  inputTarget: string | File;
  rawContent?: string;
  files?: Array<{ name: string; size: number; content: string | ArrayBuffer }>;
  url?: string;
  titleHint?: string;
}

export interface NormalizedResult {
  item: ArchiveItem;
  assetsToStore?: Array<{ path: string; data: Blob | string; sha256: string }>;
  warnings?: string[];
}

export interface ContentHandler {
  id: string;
  name: string;
  description: string;
  canHandle(detection: DetectionResult): boolean;
  process(raw: RawImportData, detection: DetectionResult): Promise<NormalizedResult>;
}

export interface ImportQueueItem {
  id: string;
  title: string;
  source: string;
  status: 'pending' | 'detecting' | 'processing' | 'completed' | 'failed';
  progressPercent: number;
  error?: string;
  resultItem?: ArchiveItem;
}
