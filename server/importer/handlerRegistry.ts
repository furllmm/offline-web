/**
 * Universal Importer — Server Handler Registry, Pipeline & Import Queue
 * Flow: Input -> Detector -> HandlerRegistry -> SpecializedHandler -> Normalizer -> StorageService
 * Handlers NEVER write directly to the database.
 */

import path from 'node:path';
import { unzipSync } from 'fflate';
import type { ArchiveItem, ContentCategory, SubCategory } from '../../src/core/types/archive';
import { DesktopFileStorageService, type StoredFilePayload } from '../storageService';
import {
  safeFetchUrl,
  sanitizeImportedHtml,
  SecurityViolationError,
} from '../security';
import {
  ARCHIVE_LIMITS,
  inspectZipCentralDirectory,
  safeExtractTarArchive,
  validateArchiveEntryPath,
} from './archiveSecurity';
import {
  buildArchiveItemsFromWikiPages,
  parseMediaWikiPages,
  validateMediaWikiXml,
  type WikiImportOptions,
} from './wikiXmlHandler';

export interface NormalizedImportOutput {
  items: ArchiveItem[];
  filesPerItem: Map<string, StoredFilePayload[]>;
  warnings: string[];
}

export interface ServerImportRequest {
  kind: 'url' | 'file' | 'text' | 'wiki_xml';
  url?: string;
  fileName?: string;
  mimeType?: string;
  contentBuffer?: Buffer;
  textContent?: string;
  overrideTitle?: string;
  overrideCategory?: ContentCategory;
  overrideSubCategory?: SubCategory;
  tags?: string[];
  license?: string;
  author?: string;
  wikiOptions?: WikiImportOptions;
  signal?: AbortSignal;
  onProgress?: (
    percent: number,
    stage: string,
    stats?: { downloadedBytes?: number; totalBytes?: number | null; speedBytesPerSec?: number }
  ) => void;
}

export interface ServerContentHandler {
  id: string;
  name: string;
  canHandle(req: ServerImportRequest): boolean;
  process(req: ServerImportRequest): Promise<NormalizedImportOutput>;
}

const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_SINGLE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 1. Web URL Handler: Real HTTP/HTTPS download, SSRF-safe, HTML parsing & metadata extraction.
 */
class WebUrlHandler implements ServerContentHandler {
  id = 'web_url_handler';
  name = 'Web Page & Remote Document Handler';

  canHandle(req: ServerImportRequest): boolean {
    return req.kind === 'url' && Boolean(req.url);
  }

  async process(req: ServerImportRequest): Promise<NormalizedImportOutput> {
    if (!req.url) throw new Error('Missing URL');
    req.onProgress?.(10, 'URL doğrulanıyor ve indiriliyor...');
    const fetched = await safeFetchUrl(req.url, {
      signal: req.signal,
      onByteProgress: (downloaded, total, speed) => {
        const pct = total ? Math.min(58, 10 + Math.round((downloaded / total) * 48)) : 30;
        req.onProgress?.(pct, 'İndiriliyor...', {
          downloadedBytes: downloaded,
          totalBytes: total,
          speedBytesPerSec: speed,
        });
      },
    });
    req.onProgress?.(60, 'İçerik ayrıştırılıyor...');

    const ct = fetched.contentType.toLowerCase();
    const parsedUrl = new URL(fetched.finalUrl);
    const warnings: string[] = [];
    const now = new Date().toISOString();
    const id = makeId('web');

    // Handle remote MediaWiki XML / RSS / JSON / PDF / Images
    if (ct.includes('application/pdf') || parsedUrl.pathname.toLowerCase().endsWith('.pdf')) {
      const sha256 = DesktopFileStorageService.calculateSha256(fetched.buffer);
      const fileName = path.basename(parsedUrl.pathname) || 'document.pdf';
      const item: ArchiveItem = {
        id,
        title: req.overrideTitle || fileName,
        category: req.overrideCategory || 'documents',
        subCategory: req.overrideSubCategory || 'pdf',
        summary: `İndirilen PDF belgesi (${parsedUrl.hostname})`,
        source: {
          sourceType: 'url',
          originalUrl: fetched.finalUrl,
          domain: parsedUrl.hostname,
          author: req.author,
          license: req.license,
          importedAt: now,
        },
        content: {
          entrypoint: fileName,
          rawText: `PDF Document from ${fetched.finalUrl} (${fileName})`,
          sizeBytes: fetched.buffer.byteLength,
          sha256,
        },
        metadata: {
          tags: Array.from(new Set(['pdf', 'imported', ...(req.tags || [])])),
          isFavorite: false,
        },
        relations: [],
        createdAt: now,
        updatedAt: now,
      };
      return {
        items: [item],
        filesPerItem: new Map([[id, [{ relativePath: fileName, data: fetched.buffer, mimeType: 'application/pdf' }]]]),
        warnings,
      };
    }

    if (ct.startsWith('image/')) {
      const sha256 = DesktopFileStorageService.calculateSha256(fetched.buffer);
      const ext = ct.split('/')[1]?.split(';')[0] || 'png';
      const fileName = path.basename(parsedUrl.pathname) || `image.${ext}`;
      const item: ArchiveItem = {
        id,
        title: req.overrideTitle || fileName,
        category: req.overrideCategory || 'media',
        subCategory: req.overrideSubCategory || 'photo',
        summary: `Görsel arşivi (${parsedUrl.hostname})`,
        source: {
          sourceType: 'url',
          originalUrl: fetched.finalUrl,
          domain: parsedUrl.hostname,
          author: req.author,
          license: req.license,
          importedAt: now,
        },
        content: {
          entrypoint: fileName,
          rawText: `${fileName} ${req.overrideTitle || ''} ${req.author || ''}`,
          sizeBytes: fetched.buffer.byteLength,
          sha256,
        },
        metadata: {
          tags: Array.from(new Set(['media', 'image', ...(req.tags || [])])),
          isFavorite: false,
        },
        relations: [],
        createdAt: now,
        updatedAt: now,
      };
      return {
        items: [item],
        filesPerItem: new Map([[id, [{ relativePath: fileName, data: fetched.buffer, mimeType: ct }]]]),
        warnings,
      };
    }

    // HTML / Text / RSS / XML response — sanitized safely
    const rawHtml = fetched.buffer.toString('utf8');
    const sanitized = sanitizeImportedHtml(rawHtml);

    if (sanitized.externalAssetCount > 0) {
      warnings.push(
        `Sayfa ${sanitized.externalAssetCount} adet harici görsel/stil referansı içeriyor; harici varlıklar indirilmediğinden çevrimdışı görünüm yalnızca metin ve yerel düzeni içerir.`
      );
    }

    const pageTitle = req.overrideTitle || sanitized.title || parsedUrl.hostname;
    const metaDesc = sanitized.description;
    const metaAuthor = req.author || sanitized.author;
    const cleanText = sanitized.text;
    const safeSnapshotHtml = sanitized.html;

    const sha256 = DesktopFileStorageService.calculateSha256(fetched.buffer);
    const isWiki =
      parsedUrl.hostname.includes('wikipedia.org') ||
      parsedUrl.hostname.includes('fandom.com') ||
      parsedUrl.pathname.toLowerCase().includes('/wiki/');

    const item: ArchiveItem = {
      id,
      title: pageTitle,
      category: req.overrideCategory || 'web',
      subCategory: req.overrideSubCategory || (isWiki ? 'wiki' : 'article'),
      summary: metaDesc || cleanText.slice(0, 220) + (cleanText.length > 220 ? '...' : ''),
      source: {
        sourceType: 'url',
        originalUrl: fetched.finalUrl,
        domain: parsedUrl.hostname,
        author: metaAuthor,
        license: req.license,
        importedAt: now,
      },
      content: {
        entrypoint: 'index.html',
        rawText: cleanText,
        sizeBytes: fetched.buffer.byteLength,
        sha256,
        htmlEmbedContent: safeSnapshotHtml,
      },
      metadata: {
        tags: Array.from(new Set([isWiki ? 'wiki' : 'web', parsedUrl.hostname, ...(req.tags || [])])),
        isFavorite: false,
        notes: warnings.length > 0 ? warnings.join(' ') : undefined,
      },
      relations: [],
      createdAt: now,
      updatedAt: now,
    };

    return {
      items: [item],
      filesPerItem: new Map([
        [
          id,
          [
            { relativePath: 'index.html', data: safeSnapshotHtml, mimeType: 'text/html' },
            { relativePath: 'original.html', data: fetched.buffer, mimeType: 'text/html' },
          ],
        ],
      ]),
      warnings,
    };
  }
}

/**
 * 2. MediaWiki XML Dump Handler
 */
class WikiXmlDumpHandler implements ServerContentHandler {
  id = 'mediawiki_xml_handler';
  name = 'MediaWiki XML Dump Handler';

  canHandle(req: ServerImportRequest): boolean {
    if (req.kind === 'wiki_xml') return true;
    const fileName = req.fileName?.toLowerCase() || '';
    if (req.kind === 'file' && (fileName.endsWith('.xml') || fileName.endsWith('.dump'))) {
      const text = req.contentBuffer?.toString('utf8', 0, 1024) || '';
      return text.includes('<mediawiki') || text.includes('<page>');
    }
    return false;
  }

  async process(req: ServerImportRequest): Promise<NormalizedImportOutput> {
    const xmlStr = req.textContent || req.contentBuffer?.toString('utf8') || '';
    const validation = validateMediaWikiXml(xmlStr);
    if (!validation.valid || !validation.siteInfo) {
      throw new Error(validation.error || 'Invalid MediaWiki XML dump');
    }

    const { siteInfo, pages } = parseMediaWikiPages(xmlStr);
    const { items, warnings } = buildArchiveItemsFromWikiPages(
      siteInfo,
      pages,
      req.wikiOptions || { mode: 'full', duplicatePolicy: 'skip' }
    );

    const filesPerItem = new Map<string, StoredFilePayload[]>();
    for (const item of items) {
      filesPerItem.set(item.id, [
        {
          relativePath: 'index.html',
          data: item.content.htmlEmbedContent || item.content.rawText || '',
          mimeType: 'text/html',
        },
        {
          relativePath: 'page.wikitext',
          data: item.content.rawText || '',
          mimeType: 'text/plain',
        },
      ]);
    }

    return { items, filesPerItem, warnings };
  }
}

/**
 * 3. ZIP Archive Handler (Games, Web Games, Software, Asset Packs)
 * Enforces Zip Slip path traversal checks and decompression bomb limits.
 */
class ZipArchiveHandler implements ServerContentHandler {
  id = 'zip_archive_handler';
  name = 'Safe ZIP Archive Handler';

  canHandle(req: ServerImportRequest): boolean {
    return req.kind === 'file' && Boolean(req.fileName?.toLowerCase().endsWith('.zip')) && Boolean(req.contentBuffer);
  }

  async process(req: ServerImportRequest): Promise<NormalizedImportOutput> {
    if (!req.contentBuffer) throw new Error('Missing ZIP buffer');
    const compressedSize = req.contentBuffer.byteLength;
    const warnings: string[] = [];

    inspectZipCentralDirectory(req.contentBuffer);

    const unzipped = unzipSync(new Uint8Array(req.contentBuffer));
    const entryNames = Object.keys(unzipped);
    if (entryNames.length > MAX_ZIP_ENTRIES) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        `ZIP exceeds max file count (${entryNames.length} > ${MAX_ZIP_ENTRIES})`
      );
    }

    let totalUncompressed = 0;
    const files: StoredFilePayload[] = [];
    let hasIndexHtml = false;
    let hasSwf = false;
    let hasWasm = false;
    let hasExecutable = false;
    let detectedEntrypoint = req.fileName || 'archive.zip';
    let htmlEmbed: string | undefined;

    for (const rawEntry of entryNames) {
      if (rawEntry.endsWith('/')) continue;
      const safeRel = validateArchiveEntryPath(rawEntry, ARCHIVE_LIMITS.maxNestingDepth);
      const data = unzipped[rawEntry];
      if (data.byteLength > MAX_ZIP_SINGLE_FILE_BYTES) {
        throw new SecurityViolationError('ARCHIVE_BOMB', `Entry ${safeRel} exceeds 50 MB single-file limit`);
      }
      totalUncompressed += data.byteLength;
      if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
        throw new SecurityViolationError('ARCHIVE_BOMB', 'Total uncompressed archive exceeds 200 MB limit');
      }
      if (compressedSize > 0 && totalUncompressed / compressedSize > 100 && totalUncompressed > 10 * 1024 * 1024) {
        throw new SecurityViolationError('ARCHIVE_BOMB', 'Suspicious compression ratio (>100:1) detected');
      }

      const lower = safeRel.toLowerCase();
      if (lower === 'index.html' || lower.endsWith('/index.html')) {
        hasIndexHtml = true;
        detectedEntrypoint = safeRel;
        htmlEmbed = Buffer.from(data).toString('utf8');
      } else if (lower.endsWith('.swf')) {
        hasSwf = true;
        detectedEntrypoint = safeRel;
      } else if (lower.endsWith('.wasm')) {
        hasWasm = true;
      } else if (/\.(exe|msi|appimage|deb|rpm|sh|bat)$/i.test(lower)) {
        hasExecutable = true;
      }

      files.push({
        relativePath: `bundle/${safeRel}`,
        data: Buffer.from(data),
      });
    }

    // Keep original ZIP archive stored intact too
    const origName = path.basename(req.fileName || 'archive.zip');
    files.push({
      relativePath: origName,
      data: req.contentBuffer,
      mimeType: 'application/zip',
    });

    const isWebGame = hasIndexHtml || hasSwf || hasWasm;
    const category: ContentCategory = req.overrideCategory || 'software';
    const subCategory: SubCategory =
      req.overrideSubCategory || (isWebGame ? 'web_game' : hasExecutable ? 'program' : 'game');

    if (hasExecutable) {
      warnings.push('Arşiv çalıştırılabilir program dosyaları içeriyor. Güvenlik gereği otomatik çalıştırılmaz.');
    }

    const id = makeId(isWebGame ? 'game' : 'soft');
    const now = new Date().toISOString();
    const sha256 = DesktopFileStorageService.calculateSha256(req.contentBuffer);

    const item: ArchiveItem = {
      id,
      title: req.overrideTitle || origName.replace(/\.zip$/i, ''),
      category,
      subCategory,
      summary: `ZIP Arşivi (${files.length - 1} çıkarılmış dosya, ${(totalUncompressed / 1024).toFixed(1)} KB açılmış boyut)`,
      source: {
        sourceType: 'archive_zip',
        author: req.author,
        license: req.license,
        importedAt: now,
      },
      content: {
        entrypoint: isWebGame ? `bundle/${detectedEntrypoint}` : origName,
        rawText: `${origName} ${entryNames.slice(0, 50).join(' ')}`,
        sizeBytes: req.contentBuffer.byteLength,
        sha256,
        gameTechnology: hasSwf ? 'flash' : hasWasm ? 'wasm' : hasIndexHtml ? 'html5' : undefined,
        htmlEmbedContent: htmlEmbed,
      },
      metadata: {
        tags: Array.from(new Set(['zip', subCategory, ...(req.tags || [])])),
        isFavorite: false,
      },
      relations: [],
      createdAt: now,
      updatedAt: now,
    };

    return {
      items: [item],
      filesPerItem: new Map([[id, files]]),
      warnings,
    };
  }
}

/**
 * 3b. POSIX TAR / TAR.GZ Archive Handler
 * Strictly rejects symlinks, hardlinks, device nodes, FIFOs, traversal, and bombs.
 */
class TarArchiveHandler implements ServerContentHandler {
  id = 'tar_archive_handler';
  name = 'Safe TAR / TAR.GZ Archive Handler';

  canHandle(req: ServerImportRequest): boolean {
    if (req.kind !== 'file' || !req.contentBuffer) return false;
    const lower = (req.fileName || '').toLowerCase();
    return lower.endsWith('.tar') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz');
  }

  async process(req: ServerImportRequest): Promise<NormalizedImportOutput> {
    if (!req.contentBuffer) throw new Error('Missing TAR buffer');
    const origName = path.basename(req.fileName || 'archive.tar');
    const lower = origName.toLowerCase();
    const isGzipped = lower.endsWith('.tar.gz') || lower.endsWith('.tgz');
    const warnings: string[] = [];

    const { entries, totalUncompressedBytes } = safeExtractTarArchive(req.contentBuffer, isGzipped);
    const files: StoredFilePayload[] = [];
    let hasExecutable = false;
    let hasIndexHtml = false;
    let detectedEntrypoint = origName;
    let htmlEmbed: string | undefined;

    for (const entry of entries) {
      const elower = entry.path.toLowerCase();
      if (elower === 'index.html' || elower.endsWith('/index.html')) {
        hasIndexHtml = true;
        detectedEntrypoint = `bundle/${entry.path}`;
        htmlEmbed = sanitizeImportedHtml(entry.data.toString('utf8')).html;
      } else if (/\.(exe|msi|appimage|deb|rpm|sh|bat)$/i.test(elower)) {
        hasExecutable = true;
      }
      files.push({
        relativePath: `bundle/${entry.path}`,
        data: entry.data,
      });
    }

    files.push({
      relativePath: origName,
      data: req.contentBuffer,
      mimeType: isGzipped ? 'application/gzip' : 'application/x-tar',
    });

    if (hasExecutable) {
      warnings.push('Arşiv çalıştırılabilir program dosyaları içeriyor. Güvenlik gereği otomatik çalıştırılmaz.');
    }

    const id = makeId(hasIndexHtml ? 'game' : 'soft');
    const now = new Date().toISOString();
    const sha256 = DesktopFileStorageService.calculateSha256(req.contentBuffer);

    const item: ArchiveItem = {
      id,
      title: req.overrideTitle || origName.replace(/\.(tar\.gz|tgz|tar)$/i, ''),
      category: req.overrideCategory || 'software',
      subCategory: req.overrideSubCategory || (hasIndexHtml ? 'web_game' : 'program'),
      summary: `TAR Arşivi (${entries.length} çıkarılmış dosya, ${(totalUncompressedBytes / 1024).toFixed(1)} KB açılmış boyut)`,
      source: {
        sourceType: 'file_upload',
        author: req.author,
        license: req.license,
        importedAt: now,
      },
      content: {
        entrypoint: hasIndexHtml ? detectedEntrypoint : origName,
        rawText: `${origName} ${entries.slice(0, 50).map((e) => e.path).join(' ')}`,
        sizeBytes: req.contentBuffer.byteLength,
        sha256,
        gameTechnology: hasIndexHtml ? 'html5' : undefined,
        htmlEmbedContent: htmlEmbed,
      },
      metadata: {
        tags: Array.from(new Set(['tar', isGzipped ? 'gzip' : 'archive', ...(req.tags || [])])),
        isFavorite: false,
      },
      relations: [],
      createdAt: now,
      updatedAt: now,
    };

    return {
      items: [item],
      filesPerItem: new Map([[id, files]]),
      warnings,
    };
  }
}

/**
 * 4. Local File & Document Handler (HTML, MD, TXT, JSON, CSV, XML, PDF, Media, Software Binaries)
 */
class LocalFileHandler implements ServerContentHandler {
  id = 'local_file_handler';
  name = 'Local File & Document Handler';

  canHandle(req: ServerImportRequest): boolean {
    return req.kind === 'file' || req.kind === 'text';
  }

  async process(req: ServerImportRequest): Promise<NormalizedImportOutput> {
    const now = new Date().toISOString();
    const warnings: string[] = [];
    const safeFileName = path.basename(req.fileName || 'note.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
    const lower = safeFileName.toLowerCase();
    const buf =
      req.contentBuffer || Buffer.from(req.textContent || '', 'utf8');
    const sha256 = DesktopFileStorageService.calculateSha256(buf);
    const id = makeId('item');

    let category: ContentCategory = req.overrideCategory || 'documents';
    let subCategory: SubCategory = req.overrideSubCategory || 'article';
    let rawText = '';
    let htmlEmbed: string | undefined;
    let gameTech: ArchiveItem['content']['gameTechnology'];

    if (/\.(png|jpg|jpeg|webp|gif|svg|bmp)$/i.test(lower)) {
      category = req.overrideCategory || 'media';
      subCategory = req.overrideSubCategory || (lower.endsWith('.gif') ? 'photo' : 'photo');
      rawText = `Image asset: ${safeFileName}`;
    } else if (/\.(mp3|wav|ogg|flac|m4a)$/i.test(lower)) {
      category = req.overrideCategory || 'media';
      subCategory = req.overrideSubCategory || 'audio';
      rawText = `Audio asset: ${safeFileName}`;
    } else if (/\.(mp4|webm|mkv|mov)$/i.test(lower)) {
      category = req.overrideCategory || 'media';
      subCategory = req.overrideSubCategory || 'video';
      rawText = `Video asset: ${safeFileName}`;
    } else if (/\.(ttf|otf|woff|woff2)$/i.test(lower)) {
      category = req.overrideCategory || 'media';
      subCategory = req.overrideSubCategory || 'font';
      rawText = `Font asset: ${safeFileName}`;
    } else if (/\.(obj|glb|gltf|fbx|stl)$/i.test(lower)) {
      category = req.overrideCategory || 'media';
      subCategory = req.overrideSubCategory || 'model_3d';
      rawText = `3D model asset: ${safeFileName}`;
    } else if (/\.(exe|msi|appimage|deb|rpm|7z|tar|gz)$/i.test(lower)) {
      category = req.overrideCategory || 'software';
      subCategory = req.overrideSubCategory || 'program';
      rawText = `Software package: ${safeFileName}`;
      warnings.push('Yazılım paketi güvenli olarak arşivlendi. Otomatik çalıştırma devre dışıdır.');
    } else if (lower.endsWith('.swf')) {
      category = req.overrideCategory || 'software';
      subCategory = req.overrideSubCategory || 'web_game';
      gameTech = 'flash';
      rawText = `Flash SWF game: ${safeFileName}`;
    } else if (lower.endsWith('.pdf') || lower.endsWith('.epub')) {
      category = req.overrideCategory || 'documents';
      subCategory = req.overrideSubCategory || 'pdf';
      rawText = `Document: ${safeFileName}`;
    } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      category = req.overrideCategory || 'web';
      subCategory = req.overrideSubCategory || 'article';
      const sanitized = sanitizeImportedHtml(buf.toString('utf8'));
      rawText = sanitized.text;
      htmlEmbed = sanitized.html;
    } else {
      // TXT, MD, JSON, JSONL, CSV, XML
      rawText = buf.toString('utf8');
      category = req.overrideCategory || 'documents';
      subCategory = req.overrideSubCategory || 'article';
    }

    const item: ArchiveItem = {
      id,
      title: req.overrideTitle || safeFileName,
      category,
      subCategory,
      summary: rawText ? rawText.slice(0, 180) : `Arşivlenen dosya: ${safeFileName}`,
      source: {
        sourceType: req.kind === 'text' ? 'manual' : 'file_upload',
        author: req.author,
        license: req.license,
        importedAt: now,
      },
      content: {
        entrypoint: safeFileName,
        rawText,
        sizeBytes: buf.byteLength,
        sha256,
        gameTechnology: gameTech,
        htmlEmbedContent: htmlEmbed,
      },
      metadata: {
        tags: Array.from(new Set([category, subCategory, ...(req.tags || [])])),
        isFavorite: false,
      },
      relations: [],
      createdAt: now,
      updatedAt: now,
    };

    return {
      items: [item],
      filesPerItem: new Map([[id, [{ relativePath: safeFileName, data: buf, mimeType: req.mimeType }]]]),
      warnings,
    };
  }
}

export class ServerHandlerRegistry {
  private handlers: ServerContentHandler[] = [
    new WikiXmlDumpHandler(),
    new ZipArchiveHandler(),
    new TarArchiveHandler(),
    new WebUrlHandler(),
    new LocalFileHandler(),
  ];

  public resolve(req: ServerImportRequest): ServerContentHandler {
    for (const h of this.handlers) {
      if (h.canHandle(req)) return h;
    }
    throw new Error('No handler registered for input');
  }

  public listHandlers(): Array<{ id: string; name: string }> {
    return this.handlers.map((h) => ({ id: h.id, name: h.name }));
  }
}

export class ServerImportPipeline {
  private registry = new ServerHandlerRegistry();

  constructor(private storage: DesktopFileStorageService) {}

  public async executeImport(req: ServerImportRequest): Promise<{
    items: ArchiveItem[];
    warnings: string[];
    duplicatesDetected: Array<{ id: string; title: string; sha256: string }>;
  }> {
    const handler = this.registry.resolve(req);
    const result = await handler.process(req);
    const savedItems: ArchiveItem[] = [];
    const duplicatesDetected: Array<{ id: string; title: string; sha256: string }> = [];

    const existingItems = await this.storage.listItems();
    const existingByHash = new Map<string, ArchiveItem>();
    for (const ex of existingItems) {
      existingByHash.set(ex.content.sha256, ex);
    }

    for (const item of result.items) {
      const dup = existingByHash.get(item.content.sha256);
      if (dup) {
        duplicatesDetected.push({ id: dup.id, title: dup.title, sha256: dup.content.sha256 });
        if (req.wikiOptions?.duplicatePolicy === 'skip') {
          result.warnings.push(`Yinelenen içerik atlandı: "${item.title}" (Mevcut: "${dup.title}")`);
          continue;
        }
      }

      const files = result.filesPerItem.get(item.id) || [];
      const saved = await this.storage.saveItem(item, files);
      savedItems.push(saved);
    }

    req.onProgress?.(100, 'Tamamlandı');
    return { items: savedItems, warnings: result.warnings, duplicatesDetected };
  }
}
