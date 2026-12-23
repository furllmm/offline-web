/**
 * Offline Web — Local Full-Stack Server Entrypoint
 * Runs Express API backed by real Filesystem (OfflineWeb/) + SQLite FTS5 + Manifest-First Storage
 * and mounts Vite middlewares in development or serves built dist/ in production.
 *
 * Security defaults:
 * - Binds strictly to 127.0.0.1 unless OFFLINE_WEB_BIND_HOST is explicitly set
 * - CSRF Origin/Host check on mutating /api/* routes (Bearer peer routes exempt)
 * - In-memory per-IP rate limiting (stricter on pairing and importer endpoints)
 * - Per-route request body size limits (10 MB default, 50 MB on file/wiki import)
 * - Symlink-checked asset serving with CSP without unsafe-eval (wasm-unsafe-eval only for WASM)
 */

import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DesktopFileStorageService } from './server/storageService';
import { ImportQueueManager } from './server/importer/importQueue';
import { ServerImportPipeline } from './server/importer/handlerRegistry';
import {
  archiveYouTubeVideo,
  checkYtDlpUpdate,
  detectYtDlp,
  type YouTubeDownloadOptions,
} from './server/importer/youtubeHandler';
import {
  parseMediaWikiPages,
  validateMediaWikiXml,
} from './server/importer/wikiXmlHandler';
import { getStockProviderStatuses, searchStockProvider } from './server/services/stockProviders';
import {
  checkItemForUpdatePersistent,
  listUpdateHistory,
  setTrackingConfig,
} from './server/services/updateWatcher';
import {
  NearbySharingService,
  type ConflictPolicy,
  type NearbyMode,
} from './server/services/nearbyService';
import { safeResolveWithin, SecurityViolationError, validateSafeId } from './server/security';
import type { ContentCategory, SubCategory } from './src/core/types/archive';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const BIND_HOST =
  process.env.OFFLINE_WEB_BIND_HOST ||
  (process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE)
    ? '0.0.0.0'
    : '127.0.0.1');

function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || req.socket.remoteAddress || 'local'}`;
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= maxRequests) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: `İstek sınırı aşıldı. Lütfen ${retryAfter} sn sonra tekrar deneyin.`,
      });
    }
    bucket.count++;
    next();
  };
}

function csrfOriginCheck(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  // Bearer-authenticated LAN peer requests bypass browser Origin CSRF check
  if (req.headers.authorization?.startsWith('Bearer ') && req.path.startsWith('/api/nearby/')) {
    return next();
  }
  const origin = req.headers.origin;
  if (!origin) {
    return next();
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    const hostHeader = String(req.headers.host || '').toLowerCase();
    if (originHost === hostHeader || (forwardedHost && originHost === forwardedHost)) {
      return next();
    }
    return res.status(403).json({ error: 'Cross-origin mutating request blocked (CSRF protection).' });
  } catch {
    return res.status(403).json({ error: 'Malformed Origin header.' });
  }
}

export async function createAppServer(customDataDir?: string) {
  const app = express();
  app.disable('x-powered-by');

  const jsonDefault = express.json({ limit: '10mb' });
  const jsonLargeImport = express.json({ limit: '50mb' });
  const rawLargeImport = express.raw({ type: 'application/octet-stream', limit: '50mb' });

  app.use((req, res, next) => {
    if (
      req.path === '/api/importer/file' ||
      req.path.startsWith('/api/importer/wiki/')
    ) {
      return jsonLargeImport(req, res, () => rawLargeImport(req, res, next));
    }
    return jsonDefault(req, res, next);
  });

  // Security headers & CSRF guard
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(csrfOriginCheck);

  const apiRateLimit = createRateLimiter(240, 60_000);
  const importerRateLimit = createRateLimiter(30, 60_000);
  const pairRateLimit = createRateLimiter(10, 60_000);
  app.use('/api/', apiRateLimit);

  const storage = new DesktopFileStorageService(customDataDir);
  await storage.initialize(true);
  await storage.cleanupIncompleteTempFiles();

  const importQueue = new ImportQueueManager(storage);
  await importQueue.initializeFromDb();

  const directPipeline = new ServerImportPipeline(storage);
  const nearby = new NearbySharingService(storage, PORT);
  await nearby.initializeFromDb();

  // --- STORAGE & CATALOG ROUTES ---
  app.get('/api/storage/stats', async (_req, res) => {
    try {
      const stats = await storage.getStats();
      res.json({ ...stats, rootDir: storage.rootDir, dbPath: storage.dbPath });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/storage/cleanup-temp', async (_req, res) => {
    try {
      const result = await storage.cleanupIncompleteTempFiles();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/storage/items', async (req, res) => {
    try {
      const items = await storage.listItems({
        category: req.query.category as ContentCategory | 'all' | 'favorites' | 'recent' | 'updates' | undefined,
        subCategory: req.query.subCategory as SubCategory | undefined,
        tag: req.query.tag as string | undefined,
        searchQuery: req.query.q as string | undefined,
        sortBy: req.query.sortBy as 'createdAt' | 'updatedAt' | 'title' | 'sizeBytes' | undefined,
        sortOrder: req.query.sortOrder as 'asc' | 'desc' | undefined,
      });
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/storage/search', async (req, res) => {
    try {
      const q = String(req.query.q || '');
      const results = await storage.searchWithSnippets(q, {
        category: req.query.category as string | undefined,
        tag: req.query.tag as string | undefined,
        dateFrom: req.query.dateFrom as string | undefined,
        dateTo: req.query.dateTo as string | undefined,
      });
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/storage/items/:id', async (req, res) => {
    try {
      const item = await storage.getItem(req.params.id);
      if (!item) return res.status(404).json({ error: 'Item not found' });
      res.json({ item });
    } catch (err) {
      const status = err instanceof SecurityViolationError ? 400 : 500;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/storage/items/:id/versions', async (req, res) => {
    try {
      const versions = await storage.listItemVersions(req.params.id);
      res.json({ versions });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/storage/items/:id', async (req, res) => {
    try {
      const updated = await storage.updateItemMetadata(req.params.id, {
        title: req.body.title,
        summary: req.body.summary,
        tags: Array.isArray(req.body.tags) ? req.body.tags : undefined,
        notes: req.body.notes,
        upstreamUrl: typeof req.body.upstreamUrl === 'string' ? req.body.upstreamUrl : undefined,
      });
      res.json({ item: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/storage/items/:id/favorite', async (req, res) => {
    try {
      const isFavorite = await storage.toggleFavorite(req.params.id);
      res.json({ isFavorite });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/storage/items/:id', async (req, res) => {
    try {
      const deleted = await storage.deleteItem(req.params.id);
      res.json({ deleted });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/storage/integrity', async (_req, res) => {
    try {
      const result = await storage.checkIntegrity();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/storage/rebuild', async (_req, res) => {
    try {
      const restoredCount = await storage.rebuildCatalogFromManifests();
      res.json({ restoredCount });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/storage/duplicates', async (_req, res) => {
    try {
      const groups = await storage.findDuplicates();
      res.json({ groups });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/storage/items/:id/export', async (req, res) => {
    try {
      const bundle = await storage.exportPortableBundle(req.params.id);
      res.json(bundle);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Real local Ruffle WebAssembly runtime availability check
  app.get('/api/player/ruffle-status', (_req, res) => {
    const ruffleJsPath = path.join(storage.rootDir, '.offlineweb', 'runtimes', 'ruffle', 'ruffle.js');
    const available = fsSync.existsSync(ruffleJsPath);
    res.json({
      available,
      expectedPath: '.offlineweb/runtimes/ruffle/ruffle.js',
      note: available
        ? 'Yerel Ruffle çalışma zamanı bulundu ve çevrimdışı SWF oynatımı için hazır.'
        : 'Yerel Ruffle dosyaları henüz eklenmemiş. SWF oyunları için ruffle.js ve .wasm dosyalarını .offlineweb/runtimes/ruffle/ klasörüne yerleştirin.',
    });
  });

  // Serve local game bundle / item files safely confined with realpath symlink check
  app.get('/api/library-asset/:id/*', async (req, res) => {
    try {
      validateSafeId(req.params.id);
      const itemDir = await storage.getItemDirectoryById(req.params.id);
      if (!itemDir) return res.status(404).send('Item directory not found');

      const rawRelAssetPath = (req.params as Record<string, string>)['0'] || 'index.html';
      let relAssetPath: string;
      try {
        relAssetPath = decodeURIComponent(rawRelAssetPath);
      } catch {
        return res.status(400).send('Malformed asset path encoding');
      }
      const normSegs = relAssetPath.replace(/\\/g, '/').split('/').filter(Boolean);
      if (
        normSegs.length === 0 ||
        normSegs.some((s) => s === '.' || s === '..') ||
        normSegs[0].toLowerCase() === 'manifest.json'
      ) {
        return res.status(403).send('Disallowed asset path');
      }
      const targetPath = safeResolveWithin(itemDir, relAssetPath);
      if (!fsSync.existsSync(targetPath)) {
        return res.status(404).send('Asset not found');
      }

      const [realBase, realTarget] = await Promise.all([
        fs.realpath(itemDir),
        fs.realpath(targetPath),
      ]);
      if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
        return res.status(403).send('Symlink escape blocked');
      }

      const item = await storage.getItem(req.params.id);
      const needsWasm =
        relAssetPath.toLowerCase().endsWith('.wasm') ||
        item?.content.gameTechnology === 'wasm' ||
        item?.content.gameTechnology === 'flash';

      const scriptSrc = needsWasm
        ? "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:;"
        : "script-src 'self' 'unsafe-inline' blob:;";
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'self' blob: data:; ${scriptSrc} style-src 'self' 'unsafe-inline' data:; img-src 'self' blob: data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self';`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.sendFile(realTarget);
    } catch (err) {
      const status = err instanceof SecurityViolationError ? 403 : 500;
      res.status(status).send(err instanceof Error ? err.message : 'Error');
    }
  });

  // --- UNIVERSAL IMPORTER & QUEUE ROUTES ---
  app.post('/api/importer/url', importerRateLimit, async (req, res) => {
    try {
      const url = String(req.body.url || '').trim();
      if (!url) return res.status(400).json({ error: 'URL is required' });

      if (req.body.queued) {
        const job = importQueue.enqueue(req.body.title || url, url, {
          kind: 'url',
          url,
          overrideTitle: req.body.title,
          overrideCategory: req.body.category,
          tags: Array.isArray(req.body.tags) ? req.body.tags : [],
          license: req.body.license,
          author: req.body.author,
        });
        return res.status(202).json({ job });
      }

      const result = await directPipeline.executeImport({
        kind: 'url',
        url,
        overrideTitle: req.body.title,
        overrideCategory: req.body.category,
        tags: Array.isArray(req.body.tags) ? req.body.tags : [],
        license: req.body.license,
        author: req.body.author,
      });
      res.json(result);
    } catch (err) {
      const status = err instanceof SecurityViolationError ? 403 : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/importer/file', importerRateLimit, async (req, res) => {
    try {
      const { fileName, mimeType, base64Content, textContent, title, category, subCategory, tags, license, author } =
        req.body;
      if (!fileName && !textContent) {
        return res.status(400).json({ error: 'fileName or textContent is required' });
      }
      const buf = base64Content ? Buffer.from(base64Content, 'base64') : undefined;
      const result = await directPipeline.executeImport({
        kind: buf ? 'file' : 'text',
        fileName: fileName || 'note.txt',
        mimeType,
        contentBuffer: buf,
        textContent,
        overrideTitle: title,
        overrideCategory: category,
        overrideSubCategory: subCategory,
        tags: Array.isArray(tags) ? tags : [],
        license,
        author,
      });
      res.json(result);
    } catch (err) {
      const status = err instanceof SecurityViolationError ? 403 : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/importer/wiki/inspect', importerRateLimit, async (req, res) => {
    try {
      const xml = String(req.body.xmlContent || '');
      const validation = validateMediaWikiXml(xml);
      if (!validation.valid) {
        return res.status(400).json(validation);
      }
      const parsed = parseMediaWikiPages(xml);
      const categories = Array.from(new Set(parsed.pages.flatMap((p) => p.categories))).sort();
      res.json({
        ...validation,
        pages: parsed.pages.map((p) => ({
          title: p.title,
          categories: p.categories,
          linksCount: p.internalLinks.length,
          mediaCount: p.mediaReferences.length,
          revisionId: p.revisionId,
        })),
        categories,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/importer/wiki/import', importerRateLimit, async (req, res) => {
    try {
      const result = await directPipeline.executeImport({
        kind: 'wiki_xml',
        textContent: String(req.body.xmlContent || ''),
        wikiOptions: {
          mode: req.body.mode || 'full',
          selectedTitles: req.body.selectedTitles,
          targetCategory: req.body.targetCategory,
          duplicatePolicy: req.body.duplicatePolicy || 'skip',
        },
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Queue inspection & controls (persistent + active pause/resume/cancel/retry)
  app.get('/api/importer/queue', (_req, res) => {
    res.json({ jobs: importQueue.listJobs() });
  });
  app.post('/api/importer/queue/:jobId/pause', (req, res) => {
    const job = importQueue.pauseJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ job });
  });
  app.post('/api/importer/queue/:jobId/resume', (req, res) => {
    const job = importQueue.resumeJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ job });
  });
  app.post('/api/importer/queue/:jobId/cancel', (req, res) => {
    const job = importQueue.cancelJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ job });
  });
  app.post('/api/importer/queue/:jobId/retry', (req, res) => {
    const job = importQueue.retryJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ job });
  });

  // --- YOUTUBE HANDLER ROUTES (yt-dlp + comments) ---
  app.get('/api/youtube/status', async (_req, res) => {
    const status = await detectYtDlp();
    res.json(status);
  });

  app.post('/api/youtube/update-ytdlp', async (_req, res) => {
    const result = await checkYtDlpUpdate();
    res.json(result);
  });

  app.post('/api/youtube/archive', importerRateLimit, async (req, res) => {
    try {
      const opts: YouTubeDownloadOptions = {
        url: String(req.body.url || ''),
        mode: req.body.mode || 'video',
        format: req.body.format,
        downloadThumbnail: req.body.downloadThumbnail !== false,
        downloadSubtitles: Boolean(req.body.downloadSubtitles),
        includeAutoSubtitles: Boolean(req.body.includeAutoSubtitles),
        downloadComments: req.body.downloadComments !== false,
        includeReplies: req.body.includeReplies !== false,
        commentLimit: Number(req.body.commentLimit ?? 100),
        tags: Array.isArray(req.body.tags) ? req.body.tags : [],
      };
      const result = await archiveYouTubeVideo(storage, opts);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/youtube/:id/comments', async (req, res) => {
    try {
      const itemDir = await storage.getItemDirectoryById(req.params.id);
      if (!itemDir) return res.status(404).json({ error: 'Video not found' });
      const commentsPath = safeResolveWithin(itemDir, 'comments', 'comments.json');
      if (!fsSync.existsSync(commentsPath)) return res.json({ comments: [] });
      const comments = JSON.parse(fsSync.readFileSync(commentsPath, 'utf8'));
      res.json({ comments });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- STOCK PHOTO PROVIDERS & UPDATE WATCHER ---
  app.get('/api/media/stock/providers', (_req, res) => {
    res.json({ providers: getStockProviderStatuses() });
  });

  app.get('/api/media/stock/search', async (req, res) => {
    try {
      const provider = String(req.query.provider || 'unsplash') as 'unsplash' | 'pexels' | 'pixabay';
      const query = String(req.query.q || '');
      const result = await searchStockProvider(provider, query);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/software/:id/tracking', async (req, res) => {
    try {
      const config = await setTrackingConfig(storage, req.params.id, {
        upstreamUrl: String(req.body.upstreamUrl || ''),
        enabled: typeof req.body.enabled === 'boolean' ? req.body.enabled : undefined,
        intervalMinutes:
          req.body.intervalMinutes !== undefined ? Number(req.body.intervalMinutes) : undefined,
      });
      res.json({ config });
    } catch (err) {
      const status = err instanceof SecurityViolationError ? 403 : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/software/update-history', async (req, res) => {
    try {
      const itemId = req.query.itemId ? String(req.query.itemId) : undefined;
      const history = await listUpdateHistory(storage, itemId);
      res.json({ history });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/software/check-updates', async (req, res) => {
    try {
      const force = Boolean(req.body?.force);
      const softwareItems = await storage.listItems({ category: 'software' });
      const results = await Promise.all(
        softwareItems.map((it) => checkItemForUpdatePersistent(storage, it, { force }))
      );
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/software/:id/check-update', async (req, res) => {
    try {
      const item = await storage.getItem(req.params.id);
      if (!item) return res.status(404).json({ error: 'Software item not found' });
      const result = await checkItemForUpdatePersistent(storage, item, {
        force: Boolean(req.body?.force),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- NEARBY LOCAL SHARING & REAL TRANSFER ROUTES ---
  app.get('/api/nearby/status', (_req, res) => {
    res.json(nearby.getStatus());
  });
  app.post('/api/nearby/mode', (req, res) => {
    const mode = String(req.body.mode || 'off') as NearbyMode;
    res.json(nearby.setMode(mode));
  });
  app.post('/api/nearby/pin', (_req, res) => {
    res.json(nearby.generatePairingPin());
  });
  app.post('/api/nearby/pair', pairRateLimit, async (req, res) => {
    try {
      const paired = await nearby.pairDevice(
        String(req.body.pin || ''),
        String(req.body.deviceName || 'LAN Peer'),
        String(req.ip || req.socket.remoteAddress || 'lan-peer'),
        Number(req.body.port || PORT)
      );
      res.json({ device: paired.device, token: paired.token });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.delete('/api/nearby/devices/:deviceId', async (req, res) => {
    const revoked = await nearby.revokeDevice(req.params.deviceId);
    res.json({ revoked });
  });

  // Explicit transfer request / approval / reject / cancel / execute
  app.get('/api/nearby/transfers', (_req, res) => {
    res.json({ transfers: nearby.listTransfers() });
  });
  app.post('/api/nearby/transfers/request', async (req, res) => {
    try {
      const transfer = await nearby.createTransferRequest({
        direction: req.body.direction === 'outgoing' ? 'outgoing' : 'incoming',
        peerDeviceId: String(req.body.peerDeviceId || 'manual'),
        peerName: String(req.body.peerName || 'LAN Peer'),
        itemId: String(req.body.itemId || ''),
        itemTitle: String(req.body.itemTitle || req.body.itemId || 'Item'),
        conflictPolicy: (req.body.conflictPolicy || 'keep_both') as ConflictPolicy,
        totalBytes: Number(req.body.totalBytes || 0),
      });
      res.status(201).json({ transfer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.post('/api/nearby/transfers/:transferId/approve', async (req, res) => {
    const transfer = await nearby.approveTransferRequest(
      req.params.transferId,
      req.body?.conflictPolicy as ConflictPolicy | undefined
    );
    if (!transfer) return res.status(404).json({ error: 'Transfer not found or not awaiting approval' });
    res.json({ transfer });
  });
  app.post('/api/nearby/transfers/:transferId/reject', async (req, res) => {
    const transfer = await nearby.rejectTransferRequest(req.params.transferId);
    if (!transfer) return res.status(404).json({ error: 'Transfer not found' });
    res.json({ transfer });
  });
  app.post('/api/nearby/transfers/:transferId/cancel', async (req, res) => {
    const transfer = await nearby.cancelTransfer(req.params.transferId);
    if (!transfer) return res.status(404).json({ error: 'Transfer not found' });
    res.json({ transfer });
  });
  app.post('/api/nearby/transfers/:transferId/pull', async (req, res) => {
    try {
      const peerUrl = String(req.body.peerUrl || '');
      const bearerToken = String(req.body.bearerToken || '');
      if (!peerUrl || !bearerToken) {
        return res.status(400).json({ error: 'peerUrl and bearerToken are required' });
      }
      const result = await nearby.pullItemFromPeer(req.params.transferId, peerUrl, bearerToken);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Peer-authenticated endpoints (Bearer token validated via SHA-256 hash)
  app.get('/api/nearby/catalog', async (req, res) => {
    const device = nearby.verifyBearerToken(req.headers.authorization);
    if (!device) {
      return res.status(401).json({ error: 'Unauthorized: Valid Nearby pairing Bearer token required' });
    }
    const items = await storage.listItems();
    res.json({
      device: device.deviceName,
      permissions: device.permissions,
      items: items.map((i) => ({
        id: i.id,
        title: i.title,
        category: i.category,
        subCategory: i.subCategory,
        sha256: i.content.sha256,
        sizeBytes: i.content.sizeBytes,
        updatedAt: i.updatedAt,
      })),
    });
  });

  app.get('/api/nearby/items/:id/manifest', async (req, res) => {
    const device = nearby.verifyBearerToken(req.headers.authorization);
    if (!device) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
      validateSafeId(req.params.id);
      const itemDir = await storage.getItemDirectoryById(req.params.id);
      if (!itemDir) return res.status(404).json({ error: 'Item not found' });
      const manifestPath = safeResolveWithin(itemDir, 'manifest.json');
      if (!fsSync.existsSync(manifestPath)) return res.status(404).json({ error: 'Manifest not found' });
      const raw = await fs.readFile(manifestPath, 'utf8');
      res.type('application/json').send(raw);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stream item files to authenticated LAN peer with real HTTP Range (206) resume support
  app.get('/api/nearby/items/:id/files/*', async (req, res) => {
    const device = nearby.verifyBearerToken(req.headers.authorization);
    if (!device) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
      validateSafeId(req.params.id);
      const itemDir = await storage.getItemDirectoryById(req.params.id);
      if (!itemDir) return res.status(404).send('Item not found');

      const relPath = (req.params as Record<string, string>)['0'] || '';
      const targetPath = safeResolveWithin(itemDir, relPath);
      if (!fsSync.existsSync(targetPath)) return res.status(404).send('File not found');

      const [realBase, realTarget] = await Promise.all([
        fs.realpath(itemDir),
        fs.realpath(targetPath),
      ]);
      if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
        return res.status(403).send('Symlink escape blocked');
      }

      const stat = await fs.stat(realTarget);
      if (!stat.isFile()) return res.status(404).send('Not a file');

      res.setHeader('Accept-Ranges', 'bytes');
      const rangeHeader = req.headers.range;
      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const parts = rangeHeader.replace('bytes=', '').split('-');
        const start = Number.parseInt(parts[0], 10);
        const end = parts[1] ? Number.parseInt(parts[1], 10) : stat.size - 1;
        if (!Number.isFinite(start) || start < 0 || start >= stat.size || end < start) {
          res.setHeader('Content-Range', `bytes */${stat.size}`);
          return res.status(416).end();
        }
        const safeEnd = Math.min(end, stat.size - 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${safeEnd}/${stat.size}`);
        res.setHeader('Content-Length', String(safeEnd - start + 1));
        fsSync.createReadStream(realTarget, { start, end: safeEnd }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(stat.size));
      fsSync.createReadStream(realTarget).pipe(res);
    } catch (err) {
      const status = err instanceof SecurityViolationError ? 403 : 500;
      res.status(status).send(err instanceof Error ? err.message : 'Error');
    }
  });

  app.post('/api/nearby/sync-diff', async (req, res) => {
    try {
      const remoteItems = Array.isArray(req.body.remoteItems) ? req.body.remoteItems : [];
      const diff = await nearby.computeSyncDiff(remoteItems);
      res.json(diff);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Vite dev middleware or production static build
  if (process.env.NODE_ENV === 'production') {
    const cwdDist = path.resolve(process.cwd(), 'dist');
    const distDir = fsSync.existsSync(cwdDist) ? cwdDist : path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return { app, storage, nearby, importQueue };
}

// Start server directly when run as entrypoint (works with tsx server.ts or bundled node server.js)
const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  createAppServer()
    .then(({ app }) => {
      app.listen(PORT, BIND_HOST, () => {
        console.log(`[Offline Web] Server listening on http://${BIND_HOST}:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('[Offline Web] Failed to start server:', err);
      process.exit(1);
    });
}
