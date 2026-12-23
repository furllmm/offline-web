import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'fflate';
import { DesktopFileStorageService } from '../server/storageService';
import { ServerImportPipeline } from '../server/importer/handlerRegistry';
import { ImportQueueManager } from '../server/importer/importQueue';
import { hashBearerToken, NearbySharingService } from '../server/services/nearbyService';
import { checkItemForUpdatePersistent } from '../server/services/updateWatcher';
import { SecurityViolationError } from '../server/security';
import type { ArchiveItem } from '../src/core/types/archive';

let tmpRoot: string;
let storage: DesktopFileStorageService;

beforeAll(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'offlineweb-test-'));
  storage = new DesktopFileStorageService(tmpRoot);
  await storage.initialize(false);
});

afterAll(async () => {
  storage.close();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

function createDiskItem(id: string, title: string, rawText: string): ArchiveItem {
  const now = new Date().toISOString();
  const payload = Buffer.from(rawText, 'utf8');
  return {
    id,
    title,
    category: 'web',
    subCategory: 'article',
    summary: `Summary for ${title}`,
    source: {
      sourceType: 'manual',
      domain: 'local.test',
      importedAt: now,
    },
    content: {
      entrypoint: 'notes.txt',
      rawText,
      sizeBytes: payload.byteLength,
      sha256: DesktopFileStorageService.calculateSha256(payload),
    },
    metadata: {
      tags: ['integration', 'sqlite'],
      isFavorite: false,
      notes: 'Persisted on real disk',
    },
    relations: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe('Real Disk Storage + SQLite FTS5 + Integrity + Recovery Integration', () => {
  test('saves item to disk, indexes in SQLite FTS5 (including comments), and survives DB rebuild', async () => {
    const item = createDiskItem('int_item_1', 'SQLite FTS5 Persistence', 'Local-first manifest design.');
    await storage.saveItem(
      item,
      [{ relativePath: 'notes.txt', data: 'Local-first manifest design.', mimeType: 'text/plain' }],
      'User comment mentioning cryptography and offline resilience'
    );

    const itemDir = await storage.getItemDirectoryById('int_item_1');
    expect(itemDir).not.toBeNull();
    expect(fsSync.existsSync(path.join(itemDir!, 'manifest.json'))).toBe(true);
    expect(fsSync.existsSync(path.join(itemDir!, 'notes.txt'))).toBe(true);

    // Search by FTS5 across indexed comments
    const searchHits = await storage.searchWithSnippets('cryptography');
    expect(searchHits).toHaveLength(1);
    expect(searchHits[0].item.id).toBe('int_item_1');

    // Integrity check passes when disk matches
    const okIntegrity = await storage.checkIntegrity();
    expect(okIntegrity.validCount).toBe(okIntegrity.checkedCount);
    expect(okIntegrity.corruptedCount).toBe(0);

    // Close DB, delete catalog.db, reopen new instance -> rebuildCatalogFromManifests recovers item
    storage.close();
    await fs.rm(storage.dbPath, { force: true });
    await fs.rm(`${storage.dbPath}-wal`, { force: true });
    await fs.rm(`${storage.dbPath}-shm`, { force: true });

    storage = new DesktopFileStorageService(tmpRoot);
    await storage.initialize(false);
    const recovered = await storage.getItem('int_item_1');
    expect(recovered).not.toBeNull();
    expect(recovered?.title).toBe('SQLite FTS5 Persistence');
  });

  test('integrity check detects tampered asset on disk', async () => {
    const item = createDiskItem('int_tamper_1', 'Integrity Target', 'Original clean bytes');
    await storage.saveItem(item, [
      { relativePath: 'notes.txt', data: 'Original clean bytes', mimeType: 'text/plain' },
    ]);

    const itemDir = await storage.getItemDirectoryById('int_tamper_1');
    await fs.writeFile(path.join(itemDir!, 'notes.txt'), 'Tampered corrupt bytes!', 'utf8');

    const integrity = await storage.checkIntegrity();
    expect(integrity.corruptedCount).toBeGreaterThanOrEqual(1);
    expect(
      integrity.missingFiles.some(
        (m) => m.includes('Integrity Target') && m.includes('SHA-256 mismatch')
      )
    ).toBe(true);
  });

  test('detects duplicate SHA-256 content across items', async () => {
    const sharedText = 'Exact duplicate archival payload content';
    await storage.saveItem(createDiskItem('dup_1', 'Duplicate A', sharedText), [
      { relativePath: 'notes.txt', data: sharedText, mimeType: 'text/plain' },
    ]);
    await storage.saveItem(createDiskItem('dup_2', 'Duplicate B', sharedText), [
      { relativePath: 'notes.txt', data: sharedText, mimeType: 'text/plain' },
    ]);

    const groups = await storage.findDuplicates();
    const matching = groups.find((g) => g.items.some((i) => i.id === 'dup_1'));
    expect(matching).toBeDefined();
    expect(matching!.items.length).toBeGreaterThanOrEqual(2);
  });

  test('ZIP importer extracts valid HTML5 game bundle safely and blocks Zip-Slip', async () => {
    const pipeline = new ServerImportPipeline(storage);

    const safeZip = zipSync({
      'index.html': Buffer.from('<html><body><canvas id="c"></canvas></body></html>', 'utf8'),
      'assets/style.css': Buffer.from('body { margin: 0; }', 'utf8'),
    });

    const result = await pipeline.executeImport({
      kind: 'file',
      fileName: 'retro-bundle.zip',
      contentBuffer: Buffer.from(safeZip),
      tags: ['arcade'],
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].subCategory).toBe('web_game');
    expect(result.items[0].content.entrypoint).toBe('bundle/index.html');

    const maliciousZip = zipSync({
      '../../evil.sh': Buffer.from('echo pwned', 'utf8'),
    });

    await expect(
      pipeline.executeImport({
        kind: 'file',
        fileName: 'evil.zip',
        contentBuffer: Buffer.from(maliciousZip),
      })
    ).rejects.toThrow(SecurityViolationError);
  });

  test('cleanupIncompleteTempFiles removes orphaned .tmp_ and .part files', async () => {
    const tmpLeftover = path.join(storage.rootDir, 'Library', '.tmp_interrupted_write');
    const partLeftover = path.join(storage.rootDir, '.offlineweb', 'cache', 'dl.part');
    await fs.writeFile(tmpLeftover, 'partial', 'utf8');
    await fs.writeFile(partLeftover, 'partial', 'utf8');
    const res = await storage.cleanupIncompleteTempFiles();
    expect(res.removedCount).toBeGreaterThanOrEqual(2);
    expect(fsSync.existsSync(tmpLeftover)).toBe(false);
    expect(fsSync.existsSync(partLeftover)).toBe(false);
  });

  test('preserveVersion records snapshot in item_versions without overwriting history', async () => {
    const item = createDiskItem('ver_item_1', 'Versioned App', 'v1 payload');
    const saved = await storage.saveItem(item, [
      { relativePath: 'notes.txt', data: 'v1 payload', mimeType: 'text/plain' },
    ]);
    const snap = await storage.preserveVersion(saved, '1.0.0');
    expect(snap.version).toBe('1.0.0');
    const versions = await storage.listItemVersions('ver_item_1');
    expect(versions).toHaveLength(1);
    expect(versions[0].sha256).toBe(saved.content.sha256);
  });

  test('ImportQueueManager persists state in SQLite and recovers interrupted running jobs as paused', async () => {
    const db = await storage.getDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO import_queue (
        job_id, title, kind, source_label, status, progress_percent,
        downloaded_bytes, total_bytes, speed_bytes_per_sec, stage,
        stage_history_json, warnings_json, imported_item_ids_json, request_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'job_crash_1',
      'Interrupted Job',
      'url',
      'https://example.com',
      'running',
      45,
      1024,
      2048,
      512,
      'İndiriliyor...',
      '[]',
      '[]',
      '[]',
      JSON.stringify({ kind: 'url', url: 'https://example.com' }),
      now,
      now
    );

    const queue = new ImportQueueManager(storage);
    const { recoveredCount } = await queue.initializeFromDb();
    expect(recoveredCount).toBe(1);
    const job = queue.listJobs().find((j) => j.jobId === 'job_crash_1');
    expect(job).toBeDefined();
    expect(job!.status).toBe('paused');
    expect(job!.canResume).toBe(true);
  });

  test('UpdateWatcher persists check history and rate-limits rapid repeat checks', async () => {
    const item = createDiskItem('uw_item_1', 'Tracked Software', 'body');
    item.category = 'software';
    item.metadata.version = '1.0.0';
    // Use blocked local URL so check completes deterministically offline as error, still persisted & rate-limited
    item.metadata.upstreamUrl = 'http://127.0.0.1:9/version';
    await storage.saveItem(item);

    const first = await checkItemForUpdatePersistent(storage, item, { minIntervalMs: 60_000 });
    expect(first.status).toBe('error');
    const second = await checkItemForUpdatePersistent(storage, item, { minIntervalMs: 60_000 });
    expect(second.status).toBe('rate_limited');
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
  });

  test('NearbySharingService stores SHA-256 hashed tokens only and enforces PIN pairing & approval', async () => {
    const nearby = new NearbySharingService(storage, 3000);
    await nearby.initializeFromDb();
    nearby.setMode('read_only');
    const { pin } = nearby.generatePairingPin();

    await expect(nearby.pairDevice('000000', 'Bad Peer')).rejects.toThrow();
    const { device, token } = await nearby.pairDevice(pin, 'Laptop Peer');
    expect(device.permissions).toBe('read_only');
    expect(nearby.verifyBearerToken(`Bearer ${token}`)?.deviceId).toBe(device.deviceId);
    expect(nearby.verifyBearerToken('Bearer invalid')).toBeNull();

    // Confirm SQLite stores SHA-256 hash, NEVER plaintext token
    const db = await storage.getDb();
    const row = db
      .prepare('SELECT token_hash FROM nearby_devices WHERE device_id = ?')
      .get(device.deviceId) as { token_hash: string };
    expect(row.token_hash).toBe(hashBearerToken(token));
    expect(row.token_hash).not.toBe(token);

    const diff = await nearby.computeSyncDiff([
      {
        id: 'remote_only_item',
        title: 'Remote Item',
        updatedAt: new Date().toISOString(),
        sha256: 'b'.repeat(64),
      },
    ]);
    expect(diff.onlyRemote).toHaveLength(1);
    expect(diff.onlyLocal.length).toBeGreaterThanOrEqual(1);
  });

  test('Express API handles SSRF, CSRF Origin guard, Ruffle status, and real HTTP Range Nearby file transfer', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const apiTmpA = await fs.mkdtemp(path.join(os.tmpdir(), 'offlineweb-http-a-'));
    const apiTmpB = await fs.mkdtemp(path.join(os.tmpdir(), 'offlineweb-http-b-'));
    const { createAppServer } = await import('../server');
    const srvA = await createAppServer(apiTmpA);
    const srvB = await createAppServer(apiTmpB);

    const serverA = await new Promise<import('node:http').Server>((resolve) => {
      const s = srvA.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const serverB = await new Promise<import('node:http').Server>((resolve) => {
      const s = srvB.app.listen(0, '127.0.0.1', () => resolve(s));
    });

    const portA = (serverA.address() as { port: number }).port;
    const baseUrlA = `http://127.0.0.1:${portA}`;

    try {
      // Seed real item with asset on Server A
      const sharedItem = createDiskItem('peer_item_1', 'Peer Sync Doc', 'Verified chunked LAN payload!');
      await srvA.storage.saveItem(sharedItem, [
        { relativePath: 'notes.txt', data: 'Verified chunked LAN payload!', mimeType: 'text/plain' },
      ]);

      const statsRes = await fetch(`${baseUrlA}/api/storage/stats`);
      expect(statsRes.status).toBe(200);

      // Ruffle status endpoint reports real filesystem check
      const ruffleRes = await fetch(`${baseUrlA}/api/player/ruffle-status`);
      expect(ruffleRes.status).toBe(200);
      const ruffleJson = (await ruffleRes.json()) as { available: boolean };
      expect(ruffleJson.available).toBe(false);

      // SSRF guard rejects loopback URL over HTTP API
      const ssrfRes = await fetch(`${baseUrlA}/api/importer/url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'http://127.0.0.1:3000/secret' }),
      });
      expect(ssrfRes.status).toBe(403);

      // CSRF Origin guard rejects cross-origin mutating request
      const csrfRes = await fetch(`${baseUrlA}/api/storage/cleanup-temp`, {
        method: 'POST',
        headers: { Origin: 'https://attacker.example' },
      });
      expect(csrfRes.status).toBe(403);

      // Nearby catalog endpoint rejects unauthenticated calls
      const nearbyDenied = await fetch(`${baseUrlA}/api/nearby/catalog`);
      expect(nearbyDenied.status).toBe(401);

      // Real HTTP Range transfer from Server A -> Server B with explicit approval & SHA-256 verification
      srvA.nearby.setMode('sync');
      const { pin } = srvA.nearby.generatePairingPin();
      const { device, token } = await srvA.nearby.pairDevice(pin, 'Node B');

      // Verify HTTP Range 206 Partial Content
      const rangeRes = await fetch(
        `${baseUrlA}/api/nearby/items/peer_item_1/files/notes.txt`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Range: 'bytes=0-7',
          },
        }
      );
      expect(rangeRes.status).toBe(206);
      expect(await rangeRes.text()).toBe('Verified');

      const reqTransfer = await srvB.nearby.createTransferRequest({
        direction: 'incoming',
        peerDeviceId: device.deviceId,
        peerName: 'Node A',
        itemId: 'peer_item_1',
        itemTitle: 'Peer Sync Doc',
        conflictPolicy: 'keep_both',
      });
      await srvB.nearby.approveTransferRequest(reqTransfer.transferId);
      const pulled = await srvB.nearby.pullItemFromPeer(reqTransfer.transferId, baseUrlA, token);
      expect(pulled.transfer.status).toBe('completed');
      expect(pulled.savedItem?.id).toBe('peer_item_1');
      expect(pulled.transfer.verifiedSha256).toBe(pulled.savedItem?.content.sha256);

      // Multi-file HTML5 game bundle with nested assets (css, js, svg) and traversal guard
      const gameZipBytes = zipSync({
        'index.html': new TextEncoder().encode(
          '<!doctype html><html><head><link rel="stylesheet" href="css/style.css"></head><body><img src="assets/dot.svg"><script src="js/game.js"></script></body></html>'
        ),
        'css/style.css': new TextEncoder().encode('body { background: #000; }'),
        'js/game.js': new TextEncoder().encode('window.__GAME_READY__ = true;'),
        'assets/dot.svg': new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>'),
      });
      const gameImportRes = await fetch(`${baseUrlA}/api/importer/file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: 'nested-game.zip',
          base64Content: Buffer.from(gameZipBytes).toString('base64'),
          title: 'Nested HTML5 Game',
          category: 'software',
        }),
      });
      expect(gameImportRes.status).toBe(200);
      const gameImportJson = (await gameImportRes.json()) as { items: Array<{ id: string; content: { entrypoint: string } }> };
      const gameId = gameImportJson.items[0].id;
      expect(gameImportJson.items[0].content.entrypoint).toBe('bundle/index.html');

      const htmlRes = await fetch(`${baseUrlA}/api/library-asset/${gameId}/bundle/index.html`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-security-policy') || '').toContain("connect-src 'none'");
      expect(htmlRes.headers.get('content-security-policy') || '').not.toContain("'unsafe-eval'");
      expect(await htmlRes.text()).toContain('css/style.css');

      const cssRes = await fetch(`${baseUrlA}/api/library-asset/${gameId}/bundle/css/style.css`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get('content-type') || '').toContain('text/css');

      const jsRes = await fetch(`${baseUrlA}/api/library-asset/${gameId}/bundle/js/game.js`);
      expect(jsRes.status).toBe(200);
      expect(await jsRes.text()).toContain('__GAME_READY__');

      const svgRes = await fetch(`${baseUrlA}/api/library-asset/${gameId}/bundle/assets/dot.svg`);
      expect(svgRes.status).toBe(200);

      const traversalRes = await fetch(`${baseUrlA}/api/library-asset/${gameId}/bundle/%2e%2e/manifest.json`);
      expect([400, 403, 404]).toContain(traversalRes.status);

      // Unsatisfiable Range request returns 416
      const badRangeRes = await fetch(
        `${baseUrlA}/api/nearby/items/peer_item_1/files/notes.txt`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Range: 'bytes=999999-1000000',
          },
        }
      );
      expect(badRangeRes.status).toBe(416);

      // Revoked device token is immediately rejected (401)
      await srvA.nearby.revokeDevice(device.deviceId);
      const revokedRes = await fetch(`${baseUrlA}/api/nearby/catalog`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(revokedRes.status).toBe(401);

      // Symlink escape inside library asset directory is blocked
      const gameDir = await srvA.storage.getItemDirectoryById(gameId);
      if (gameDir) {
        const outsideSecret = path.join(apiTmpA, 'outside-secret.txt');
        await fs.writeFile(outsideSecret, 'SECRET_DATA', 'utf8');
        const linkPath = path.join(gameDir, 'bundle', 'escape.txt');
        await fs.symlink(outsideSecret, linkPath);
        const symRes = await fetch(`${baseUrlA}/api/library-asset/${gameId}/bundle/escape.txt`);
        expect([400, 403, 404]).toContain(symRes.status);
      }

      // Cancelled transfer cannot be pulled
      const cancelTr = await srvB.nearby.createTransferRequest({
        direction: 'incoming',
        peerDeviceId: 'dev_x',
        peerName: 'Node A',
        itemId: 'peer_item_1',
        itemTitle: 'Peer Sync Doc',
        conflictPolicy: 'keep_both',
      });
      await srvB.nearby.cancelTransfer(cancelTr.transferId);
      await expect(
        srvB.nearby.pullItemFromPeer(cancelTr.transferId, baseUrlA, token)
      ).rejects.toThrow();
    } finally {
      serverA.closeAllConnections?.();
      serverA.close();
      serverB.closeAllConnections?.();
      serverB.close();
      srvA.storage.close();
      srvB.storage.close();
      await fs.rm(apiTmpA, { recursive: true, force: true });
      await fs.rm(apiTmpB, { recursive: true, force: true });
      process.env.NODE_ENV = prevEnv;
    }
  });
});

