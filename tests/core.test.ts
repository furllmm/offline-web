import { describe, expect, test } from 'bun:test';
import { ManifestStore } from '../src/core/storage/manifestStore';
import { StorageEngine } from '../src/core/storage/storageEngine';
import { ImporterDetector } from '../src/core/importer/detector';
import { GraphEngine } from '../src/core/graph/graphEngine';
import {
  isBlockedIpAddress,
  resolveAndValidatePublicHost,
  safeResolveWithin,
  sanitizeImportedHtml,
  sanitizeZipEntryPath,
  SecurityViolationError,
  validateSafeId,
  validateYouTubeUrl,
} from '../server/security';
import {
  safeExtractTarArchive,
  validateArchiveEntryPath,
} from '../server/importer/archiveSecurity';
import {
  buildArchiveItemsFromWikiPages,
  parseMediaWikiPages,
  validateMediaWikiXml,
} from '../server/importer/wikiXmlHandler';
import { parseYtDlpInfoJson, parseYtDlpProgressLine } from '../server/importer/youtubeHandler';
import { compareVersions } from '../server/services/updateWatcher';
import type { ArchiveItem } from '../src/core/types/archive';

function sampleItem(id: string, title: string, tags: string[], domain?: string): ArchiveItem {
  const now = new Date().toISOString();
  return {
    id,
    title,
    category: 'web',
    subCategory: 'wiki',
    summary: 'Sample summary',
    source: {
      sourceType: 'manual',
      domain,
      importedAt: now,
    },
    content: {
      entrypoint: 'index.html',
      rawText: `Body of ${title}`,
      sizeBytes: 128,
      sha256: 'a'.repeat(64),
    },
    metadata: {
      tags,
      isFavorite: false,
    },
    relations: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe('Core Manifest, Crypto & Detector', () => {
  test('ManifestStore serializes and deserializes valid ArchiveItem', () => {
    const item = sampleItem('item_1', 'Test Article', ['rust', 'tauri']);
    const json = ManifestStore.serialize(item);
    const parsed = ManifestStore.deserialize(json);
    expect(parsed.id).toBe('item_1');
    expect(parsed.title).toBe('Test Article');
    expect(parsed.metadata.tags).toEqual(['rust', 'tauri']);
  });

  test('ManifestStore rejects invalid manifests', () => {
    const res = ManifestStore.validateManifest({ foo: 'bar' });
    expect(res.valid).toBe(false);
  });

  test('StorageEngine.calculateSha256 computes real cryptographic digest', async () => {
    const digest = await StorageEngine.calculateSha256('offline-web');
    expect(digest).toHaveLength(64);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    const digest2 = await StorageEngine.calculateSha256('offline-web');
    expect(digest).toBe(digest2);
    const emptyDigest = await StorageEngine.calculateSha256('');
    expect(emptyDigest).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  test('ImporterDetector classifies URLs and XML accurately', () => {
    expect(ImporterDetector.detect('https://en.wikipedia.org/wiki/Rust').suggestedSubCategory).toBe(
      'wiki'
    );
    expect(ImporterDetector.detect('https://github.com/org/app/releases').suggestedCategory).toBe(
      'software'
    );
    expect(ImporterDetector.detect('https://example.com/spec.pdf').suggestedSubCategory).toBe('pdf');
    expect(
      ImporterDetector.detect('<mediawiki><page><title>T</title></page></mediawiki>').sourceType
    ).toBe('xml_dump');
  });
});

describe('Security Guards (SSRF, Zip-Slip, Path Traversal, YouTube URL)', () => {
  test('validateSafeId blocks traversal and illegal characters', () => {
    expect(validateSafeId('valid_item-01')).toBe('valid_item-01');
    expect(() => validateSafeId('../etc/passwd')).toThrow(SecurityViolationError);
    expect(() => validateSafeId('foo/bar')).toThrow(SecurityViolationError);
  });

  test('safeResolveWithin confines paths strictly inside rootDir', () => {
    const resolved = safeResolveWithin('/tmp/offlineweb', 'Library', 'Web', 'item.html');
    expect(resolved).toBe('/tmp/offlineweb/Library/Web/item.html');
    expect(() => safeResolveWithin('/tmp/offlineweb', '..', 'secret')).toThrow(
      SecurityViolationError
    );
  });

  test('sanitizeZipEntryPath blocks Zip-Slip and drive letters', () => {
    expect(sanitizeZipEntryPath('game/assets/sprite.png')).toBe('game/assets/sprite.png');
    expect(() => sanitizeZipEntryPath('../../etc/shadow')).toThrow(SecurityViolationError);
    expect(() => sanitizeZipEntryPath('C:\\Windows\\system.ini')).toThrow(SecurityViolationError);
  });

  test('isBlockedIpAddress blocks private, loopback, metadata, and IPv6 local ranges', () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('10.0.0.5')).toBe(true);
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('192.168.1.10')).toBe(true);
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('fd00::1')).toBe(true);
    expect(isBlockedIpAddress('198.51.100.1')).toBe(true);
    expect(isBlockedIpAddress('203.0.113.5')).toBe(true);
    expect(isBlockedIpAddress('2001:db8::1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:7f00:1')).toBe(true);
    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);
    expect(isBlockedIpAddress('2606:4700:4700::1111')).toBe(false);
  });

  test('resolveAndValidatePublicHost blocks file scheme, embedded credentials, and trailing-dot localhost', async () => {
    await expect(resolveAndValidatePublicHost('file:///etc/passwd')).rejects.toThrow(
      SecurityViolationError
    );
    await expect(resolveAndValidatePublicHost('https://user:pass@93.184.216.34/')).rejects.toThrow(
      SecurityViolationError
    );
    await expect(resolveAndValidatePublicHost('http://localhost./api')).rejects.toThrow(
      SecurityViolationError
    );
  });

  test('sanitizeImportedHtml strips scripts, event handlers, meta refresh, base, forms, and unsafe schemes', () => {
    const dirty = `
      <html>
        <head>
          <title>Clean Title</title>
          <base href="https://evil.example/">
          <meta http-equiv="refresh" content="0;url=https://evil.example/">
        </head>
        <body>
          <script>alert(1)</script>
          <iframe src="https://evil.example"></iframe>
          <form action="https://evil.example/steal"><input name="pw"></form>
          <a href="javascript:alert(2)" onclick="alert(3)">Click</a>
          <img src="data:text/html,<script>alert(4)</script>" onerror="alert(5)">
          <p>Safe Paragraph</p>
        </body>
      </html>
    `;
    const clean = sanitizeImportedHtml(dirty);
    expect(clean.title).toBe('Clean Title');
    expect(clean.html).not.toContain('<script');
    expect(clean.html).not.toContain('<iframe');
    expect(clean.html).not.toContain('<base');
    expect(clean.html).not.toContain('<form');
    expect(clean.html).not.toContain('http-equiv="refresh"');
    expect(clean.html).not.toContain('onclick');
    expect(clean.html).not.toContain('onerror');
    expect(clean.html).not.toContain('javascript:');
    expect(clean.html).toContain('Safe Paragraph');
  });

  test('validateArchiveEntryPath blocks reserved Windows names, trailing dots, and excessive nesting', () => {
    expect(validateArchiveEntryPath('assets/ui/panel.png')).toBe('assets/ui/panel.png');
    expect(() => validateArchiveEntryPath('dir/CON.txt')).toThrow(SecurityViolationError);
    expect(() => validateArchiveEntryPath('dir/NUL')).toThrow(SecurityViolationError);
    expect(() => validateArchiveEntryPath('dir/bad./file.txt')).toThrow(SecurityViolationError);
    expect(() =>
      validateArchiveEntryPath('a/b/c/d/e/f/g/h/i/j/k/l.txt', 10)
    ).toThrow(SecurityViolationError);
  });

  test('safeExtractTarArchive extracts regular files and rejects symlinks', () => {
    const makeTarEntry = (name: string, content: Buffer, typeFlag: string): Buffer => {
      const header = Buffer.alloc(512, 0);
      header.write(name, 0, 'utf8');
      header.write('0000644\0', 100, 'ascii');
      header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
      header[156] = typeFlag.charCodeAt(0);
      header.write('ustar\0', 257, 'ascii');
      const padLen = (512 - (content.length % 512)) % 512;
      return Buffer.concat([header, content, Buffer.alloc(padLen, 0)]);
    };

    const eof = Buffer.alloc(1024, 0);
    const validTar = Buffer.concat([
      makeTarEntry('readme.txt', Buffer.from('hello tar', 'utf8'), '0'),
      eof,
    ]);
    const extracted = safeExtractTarArchive(validTar, false);
    expect(extracted.entries).toHaveLength(1);
    expect(extracted.entries[0].path).toBe('readme.txt');
    expect(extracted.entries[0].data.toString('utf8')).toBe('hello tar');

    const symlinkTar = Buffer.concat([makeTarEntry('evil-link', Buffer.alloc(0), '2'), eof]);
    expect(() => safeExtractTarArchive(symlinkTar, false)).toThrow(SecurityViolationError);
  });

  test('validateYouTubeUrl accepts only legitimate YouTube hosts', () => {
    const watch = validateYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(watch.valid).toBe(true);
    expect(watch.videoId).toBe('dQw4w9WgXcQ');
    const shortUrl = validateYouTubeUrl('https://youtu.be/dQw4w9WgXcQ');
    expect(shortUrl.valid).toBe(true);
    expect(shortUrl.videoId).toBe('dQw4w9WgXcQ');
    expect(validateYouTubeUrl('https://evil.example.com/watch?v=1').valid).toBe(false);
  });
});

describe('MediaWiki XML, YouTube Metadata & Graph Engine', () => {
  const sampleWikiXml = `
    <mediawiki>
      <siteinfo>
        <sitename>ArchWiki Test</sitename>
        <base>https://wiki.example.org/Main_Page</base>
      </siteinfo>
      <page>
        <title>Rust Programming</title>
        <id>101</id>
        <revision>
          <id>5001</id>
          <timestamp>2026-01-10T12:00:00Z</timestamp>
          <text>Rust links to [[Cargo Tool]] and [[File:rust-logo.png]]. [[Category:Languages]]</text>
        </revision>
      </page>
      <page>
        <title>Cargo Tool</title>
        <id>102</id>
        <revision>
          <id>5002</id>
          <text>Cargo manages packages. [[Category:Tooling]]</text>
        </revision>
      </page>
    </mediawiki>
  `;

  test('MediaWiki XML parser extracts pages, categories, links, and media warnings', () => {
    const check = validateMediaWikiXml(sampleWikiXml);
    expect(check.valid).toBe(true);
    expect(check.pageCount).toBe(2);

    const parsed = parseMediaWikiPages(sampleWikiXml);
    expect(parsed.pages[0].categories).toEqual(['Languages']);
    expect(parsed.pages[0].internalLinks).toEqual(['Cargo Tool']);
    expect(parsed.pages[0].mediaReferences).toEqual(['rust-logo.png']);

    const built = buildArchiveItemsFromWikiPages(parsed.siteInfo, parsed.pages, {
      mode: 'selective',
      selectedTitles: ['Rust Programming'],
      duplicatePolicy: 'skip',
    });
    expect(built.items).toHaveLength(1);
    expect(built.items[0].relations[0].targetTitle).toBe('Cargo Tool');
    expect(built.warnings.length).toBeGreaterThan(0);
  });

  test('parseYtDlpInfoJson normalizes comments and replies accurately', () => {
    const payload = parseYtDlpInfoJson(
      {
        id: 'abc123',
        title: 'Offline Archiving Guide',
        description: 'Detailed walkthrough',
        channel: 'Archive Channel',
        upload_date: '20260512',
        duration: 320,
        comments: [
          { id: 'c1', author: 'Alice', text: 'Great video!', like_count: 10, parent: 'root' },
          { id: 'c2', author: 'Bob', text: 'Agreed!', like_count: 2, parent: 'c1' },
        ],
      },
      { includeReplies: true, commentLimit: 50 }
    );
    expect(payload.videoId).toBe('abc123');
    expect(payload.uploadDate).toBe('2026-05-12');
    expect(payload.comments).toHaveLength(2);
    expect(payload.comments[1].isReply).toBe(true);
    expect(payload.comments[1].parentId).toBe('c1');

    const noReplies = parseYtDlpInfoJson(
      {
        id: 'abc123',
        comments: [
          { id: 'c1', author: 'Alice', text: 'Top', parent: 'root' },
          { id: 'c2', author: 'Bob', text: 'Reply', parent: 'c1' },
        ],
      },
      { includeReplies: false, commentLimit: 50 }
    );
    expect(noReplies.comments).toHaveLength(1);
  });

  test('compareVersions compares semantic versions accurately', () => {
    expect(compareVersions('1.2.0', '1.1.9')).toBe(1);
    expect(compareVersions('v2.0.0', '2.0.0')).toBe(0);
    expect(compareVersions('0.9.5', '1.0.0')).toBe(-1);
  });

  test('parseYtDlpProgressLine extracts percentage, bytes, total, and speed', () => {
    const info = parseYtDlpProgressLine('[download]  50.0% of  10.00MiB at    2.00MiB/s ETA 00:02');
    expect(info).not.toBeNull();
    expect(info!.percent).toBe(50);
    expect(info!.totalBytes).toBe(10 * 1024 * 1024);
    expect(info!.downloadedBytes).toBe(5 * 1024 * 1024);
    expect(info!.speedBytesPerSec).toBe(2 * 1024 * 1024);
  });

  test('GraphEngine deduplicates edges, supports depth and edge-type filtering', () => {
    const a = sampleItem('a', 'Node A', ['alpha', 'shared'], 'example.com');
    const b = sampleItem('b', 'Node B', ['beta', 'shared'], 'example.com');
    const c = sampleItem('c', 'Node C', ['gamma'], 'other.org');
    a.relations.push({ targetId: 'b', relationType: 'wiki_link' });
    b.relations.push({ targetId: 'a', relationType: 'wiki_link' });
    b.relations.push({ targetId: 'c', relationType: 'wiki_link' });

    const graph = GraphEngine.generateGraph([a, b, c]);
    // wiki_link(a,b) deduplicated, shared_source(a,b) once, shared_tag(a,b) once, wiki_link(b,c) once = 4
    expect(graph.edges).toHaveLength(4);
    expect(graph.orphanCount).toBe(0);

    const wikiOnly = GraphEngine.filterByEdgeTypes(graph, new Set(['wiki_link']));
    expect(wikiOnly).toHaveLength(2);

    const depth1 = GraphEngine.filterByDepth(graph, 'a', 1);
    expect(depth1.nodeIds.has('a')).toBe(true);
    expect(depth1.nodeIds.has('b')).toBe(true);
    expect(depth1.nodeIds.has('c')).toBe(false);
  });
});
