/**
 * Universal Importer — MediaWiki XML Dump Parser & Handler
 * Supports Wikipedia, Fandom, and standard MediaWiki XML dumps.
 * Does NOT confuse XML dumps with ZIM archives, and separates missing media references.
 */

import { parse as parseHtml } from 'node-html-parser';
import type { ArchiveItem, ContentRelation } from '../../src/core/types/archive';
import { DesktopFileStorageService } from '../storageService';

export interface WikiSiteInfo {
  siteName: string;
  baseUrl?: string;
  generator?: string;
  dbName?: string;
}

export interface ParsedWikiPage {
  pageId: string;
  title: string;
  namespace: number;
  revisionId?: string;
  timestamp?: string;
  contributor?: string;
  wikitext: string;
  categories: string[];
  internalLinks: string[];
  mediaReferences: string[];
}

export interface WikiDumpValidation {
  valid: boolean;
  error?: string;
  siteInfo?: WikiSiteInfo;
  pageCount: number;
}

export interface WikiImportOptions {
  mode: 'full' | 'selective' | 'category';
  selectedTitles?: string[];
  targetCategory?: string;
  duplicatePolicy: 'skip' | 'update';
}

export function validateMediaWikiXml(xmlContent: string): WikiDumpValidation {
  const trimmed = xmlContent.trim();
  if (!trimmed.includes('<mediawiki') && !trimmed.includes('<page>')) {
    return {
      valid: false,
      error: 'Not a valid MediaWiki XML dump (missing <mediawiki> or <page> root element).',
      pageCount: 0,
    };
  }

  const root = parseHtml(trimmed, { lowerCaseTagName: true });
  const siteInfoEl = root.querySelector('siteinfo');
  const siteInfo: WikiSiteInfo = {
    siteName: siteInfoEl?.querySelector('sitename')?.text.trim() || 'MediaWiki Archive',
    baseUrl: siteInfoEl?.querySelector('base')?.text.trim() || undefined,
    generator: siteInfoEl?.querySelector('generator')?.text.trim() || undefined,
    dbName: siteInfoEl?.querySelector('dbname')?.text.trim() || undefined,
  };

  const pages = root.querySelectorAll('page');
  if (pages.length === 0) {
    return {
      valid: false,
      error: 'MediaWiki XML contains zero <page> elements.',
      siteInfo,
      pageCount: 0,
    };
  }

  return {
    valid: true,
    siteInfo,
    pageCount: pages.length,
  };
}

export function parseMediaWikiPages(xmlContent: string): {
  siteInfo: WikiSiteInfo;
  pages: ParsedWikiPage[];
} {
  const root = parseHtml(xmlContent, { lowerCaseTagName: true });
  const siteInfoEl = root.querySelector('siteinfo');
  const siteInfo: WikiSiteInfo = {
    siteName: siteInfoEl?.querySelector('sitename')?.text.trim() || 'MediaWiki Archive',
    baseUrl: siteInfoEl?.querySelector('base')?.text.trim() || undefined,
    generator: siteInfoEl?.querySelector('generator')?.text.trim() || undefined,
    dbName: siteInfoEl?.querySelector('dbname')?.text.trim() || undefined,
  };

  const pageEls = root.querySelectorAll('page');
  const pages: ParsedWikiPage[] = [];

  for (const pageEl of pageEls) {
    const title = pageEl.querySelector('title')?.text.trim();
    if (!title) continue;

    const nsText = pageEl.querySelector('ns')?.text.trim() || '0';
    const namespace = Number.parseInt(nsText, 10) || 0;
    const pageId = pageEl.querySelector('id')?.text.trim() || `wiki_${title}`;

    const revEl = pageEl.querySelector('revision');
    const revisionId = revEl?.querySelector('id')?.text.trim();
    const timestamp = revEl?.querySelector('timestamp')?.text.trim();
    const contributor =
      revEl?.querySelector('contributor > username')?.text.trim() ||
      revEl?.querySelector('contributor > ip')?.text.trim();

    const wikitext = revEl?.querySelector('text')?.text ?? pageEl.querySelector('text')?.text ?? '';

    const categories: string[] = [];
    const internalLinks: string[] = [];
    const mediaReferences: string[] = [];

    const linkRegex = /\[\[([^\]]+)\]\]/g;
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(wikitext)) !== null) {
      const rawLink = match[1].split('|')[0].trim();
      if (!rawLink) continue;

      const lower = rawLink.toLowerCase();
      if (lower.startsWith('category:') || lower.startsWith('kategori:')) {
        const catName = rawLink.slice(rawLink.indexOf(':') + 1).trim();
        if (catName && !categories.includes(catName)) categories.push(catName);
      } else if (
        lower.startsWith('file:') ||
        lower.startsWith('image:') ||
        lower.startsWith('dosya:') ||
        lower.startsWith('resim:')
      ) {
        const mediaName = rawLink.slice(rawLink.indexOf(':') + 1).trim();
        if (mediaName && !mediaReferences.includes(mediaName)) mediaReferences.push(mediaName);
      } else {
        const targetTitle = rawLink.split('#')[0].trim();
        if (targetTitle && !internalLinks.includes(targetTitle)) {
          internalLinks.push(targetTitle);
        }
      }
    }

    pages.push({
      pageId,
      title,
      namespace,
      revisionId,
      timestamp,
      contributor,
      wikitext,
      categories,
      internalLinks,
      mediaReferences,
    });
  }

  return { siteInfo, pages };
}

export function slugifyWikiId(siteName: string, title: string): string {
  const base = `${siteName}_${title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  const shortHash = DesktopFileStorageService.calculateSha256(`${siteName}:${title}`).slice(0, 8);
  return `wiki_${base || 'page'}_${shortHash}`;
}

export function wikitextToSafeHtml(title: string, siteName: string, wikitext: string, mediaRefs: string[]): string {
  const escapedTitle = title.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escapedBody = wikitext
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/^===\s*(.+?)\s*===$/gm, '<h3>$1</h3>')
    .replace(/^==\s*(.+?)\s*==$/gm, '<h2>$1</h2>')
    .replace(/'''([^']+)'''/g, '<strong>$1</strong>')
    .replace(/''([^']+)''/g, '<em>$1</em>')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="wiki-link font-medium underline">$2</span>')
    .replace(/\[\[([^\]]+)\]\]/g, '<span class="wiki-link font-medium underline">$1</span>');

  const mediaNote =
    mediaRefs.length > 0
      ? `<div class="mt-4 p-3 rounded border border-amber-500/30 bg-amber-500/5 text-xs">
           <strong>Medya Referansları (XML dump ikili medya dosyalarını içermez):</strong>
           <ul class="list-disc pl-4 mt-1">${mediaRefs.map((m) => `<li>${m.replace(/</g, '&lt;')}</li>`).join('')}</ul>
         </div>`
      : '';

  return `<article class="prose max-w-none">
    <h1>${escapedTitle}</h1>
    <p class="text-xs opacity-70">Kaynak Wiki: ${siteName.replace(/</g, '&lt;')}</p>
    <div class="whitespace-pre-wrap leading-relaxed mt-4">${escapedBody}</div>
    ${mediaNote}
  </article>`;
}

export function buildArchiveItemsFromWikiPages(
  siteInfo: WikiSiteInfo,
  pages: ParsedWikiPage[],
  options: WikiImportOptions
): { items: ArchiveItem[]; warnings: string[] } {
  const warnings: string[] = [];
  let filtered = pages;

  if (options.mode === 'selective' && options.selectedTitles && options.selectedTitles.length > 0) {
    const wanted = new Set(options.selectedTitles.map((t) => t.toLowerCase()));
    filtered = pages.filter((p) => wanted.has(p.title.toLowerCase()));
  } else if (options.mode === 'category' && options.targetCategory) {
    const targetCat = options.targetCategory.toLowerCase();
    filtered = pages.filter((p) =>
      p.categories.some((c) => c.toLowerCase().includes(targetCat))
    );
  }

  const titleToId = new Map<string, string>();
  for (const p of pages) {
    titleToId.set(p.title.toLowerCase(), slugifyWikiId(siteInfo.siteName, p.title));
  }

  const now = new Date().toISOString();
  const items: ArchiveItem[] = [];

  for (const p of filtered) {
    const id = slugifyWikiId(siteInfo.siteName, p.title);
    const relations: ContentRelation[] = p.internalLinks.map((linkTitle) => ({
      targetId: titleToId.get(linkTitle.toLowerCase()) || slugifyWikiId(siteInfo.siteName, linkTitle),
      targetTitle: linkTitle,
      relationType: 'wiki_link',
      label: siteInfo.siteName,
    }));

    if (p.mediaReferences.length > 0) {
      warnings.push(
        `"${p.title}" sayfası ${p.mediaReferences.length} harici medya dosyasına referans veriyor (XML dump medya ikili dosyalarını barındırmaz).`
      );
    }

    const htmlEmbed = wikitextToSafeHtml(p.title, siteInfo.siteName, p.wikitext, p.mediaReferences);
    const sha256 = DesktopFileStorageService.calculateSha256(p.wikitext || p.title);

    items.push({
      id,
      title: p.title,
      category: 'web',
      subCategory: 'wiki',
      summary: `${siteInfo.siteName} Wiki sayfası${p.categories.length ? ` · Kategoriler: ${p.categories.slice(0, 3).join(', ')}` : ''}`,
      source: {
        sourceType: 'xml_dump',
        originalUrl: siteInfo.baseUrl,
        domain: siteInfo.baseUrl ? new URL(siteInfo.baseUrl).hostname : undefined,
        author: p.contributor || `${siteInfo.siteName} Contributors`,
        importedAt: now,
      },
      content: {
        entrypoint: 'index.html',
        rawText: p.wikitext,
        sizeBytes: Buffer.byteLength(p.wikitext, 'utf8'),
        sha256,
        htmlEmbedContent: htmlEmbed,
      },
      metadata: {
        tags: Array.from(new Set(['wiki', ...p.categories.map((c) => c.toLowerCase().replace(/\s+/g, '-'))])),
        version: p.revisionId ? `rev-${p.revisionId}` : undefined,
        isFavorite: false,
        notes: p.mediaReferences.length
          ? `Eksik/ayrı medya referansları: ${p.mediaReferences.join(', ')}`
          : undefined,
      },
      relations,
      createdAt: p.timestamp || now,
      updatedAt: now,
    });
  }

  return { items, warnings };
}
