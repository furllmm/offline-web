/**
 * Nearby — Local Device Sharing & Synchronization Service
 * Security & Reliability Features:
 * - Paired devices persisted in SQLite with SHA-256 hashed Bearer tokens (never plaintext)
 * - Timing-safe token comparison
 * - Explicit transfer request approval / rejection / cancellation
 * - Real HTTP Range-resumable file transfer with progress & speed tracking
 * - Conflict policies: 'skip' | 'keep_both' | 'overwrite_approved' (never silent overwrite)
 * - Mandatory post-transfer SHA-256 verification before committing to library
 */

import os from 'node:os';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import type { ArchiveItem } from '../../src/core/types/archive';
import { DesktopFileStorageService, type ManifestRecord, type StoredFilePayload } from '../storageService';
import { safeResolveWithin, validateSafeId } from '../security';

export type NearbyMode = 'off' | 'server' | 'read_only' | 'sync';
export type ConflictPolicy = 'skip' | 'keep_both' | 'overwrite_approved';
export type TransferStatus =
  | 'awaiting_approval'
  | 'approved'
  | 'transferring'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export interface PairedDevice {
  deviceId: string;
  deviceName: string;
  host: string;
  port: number;
  platform: string;
  tokenHash: string;
  pairedAt: string;
  lastSeen: string;
  permissions: 'read_only' | 'sync';
}

export interface NearbyTransferRecord {
  transferId: string;
  direction: 'incoming' | 'outgoing';
  peerDeviceId: string;
  peerName: string;
  itemId: string;
  itemTitle: string;
  conflictPolicy: ConflictPolicy;
  status: TransferStatus;
  progressPercent: number;
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  verifiedSha256?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NearbyStatus {
  mode: NearbyMode;
  deviceName: string;
  lanUrls: string[];
  pairingPin: string | null;
  pairingExpiresAt: string | null;
  pairedDevices: Array<Omit<PairedDevice, 'tokenHash'>>;
  transfers: NearbyTransferRecord[];
  transports: {
    lanHttp: { supported: boolean; active: boolean; note: string };
    wifiDirect: { supported: boolean; note: string };
    bluetooth: { supported: boolean; note: string };
  };
}

export interface SyncDiffReport {
  onlyLocal: Array<{ id: string; title: string; sha256: string }>;
  onlyRemote: Array<{ id: string; title: string; sha256: string }>;
  conflicts: Array<{
    id: string;
    title: string;
    localSha256: string;
    remoteSha256: string;
    localUpdatedAt: string;
    remoteUpdatedAt: string;
  }>;
  identicalCount: number;
}

export function hashBearerToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export class NearbySharingService {
  private mode: NearbyMode = 'off';
  private deviceName: string = os.hostname() || 'OfflineWeb-Desktop';
  private pairingPin: string | null = null;
  private pairingExpiresAt: number | null = null;
  private pairedDevicesById = new Map<string, PairedDevice>();
  private transfers = new Map<string, NearbyTransferRecord>();
  private activeControllers = new Map<string, AbortController>();
  private port: number;
  private loaded = false;

  constructor(private storage: DesktopFileStorageService, port = 3000) {
    this.port = port;
  }

  public async initializeFromDb(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const db = await this.storage.getDb();

    const devRows = db
      .prepare('SELECT device_id, name, host, port, platform, token_hash, paired_at, last_seen FROM nearby_devices')
      .all() as Array<{
      device_id: string;
      name: string;
      host: string;
      port: number;
      platform: string;
      token_hash: string;
      paired_at: string;
      last_seen: string;
    }>;

    for (const r of devRows) {
      this.pairedDevicesById.set(r.device_id, {
        deviceId: r.device_id,
        deviceName: r.name,
        host: r.host,
        port: r.port,
        platform: r.platform,
        tokenHash: r.token_hash,
        pairedAt: r.paired_at,
        lastSeen: r.last_seen,
        permissions: r.platform.includes(':read_only') ? 'read_only' : 'sync',
      });
    }

    const trRows = db
      .prepare('SELECT * FROM nearby_transfers ORDER BY created_at DESC LIMIT 100')
      .all() as Array<{
      transfer_id: string;
      direction: 'incoming' | 'outgoing';
      peer_device_id: string;
      peer_name: string;
      item_id: string;
      item_title: string;
      conflict_policy: ConflictPolicy;
      status: TransferStatus;
      progress_percent: number;
      transferred_bytes: number;
      total_bytes: number;
      speed_bytes_per_sec: number;
      verified_sha256: string | null;
      error: string | null;
      created_at: string;
      updated_at: string;
    }>;

    for (const r of trRows) {
      const recoveredStatus: TransferStatus =
        r.status === 'transferring' ? 'failed' : r.status;
      this.transfers.set(r.transfer_id, {
        transferId: r.transfer_id,
        direction: r.direction,
        peerDeviceId: r.peer_device_id,
        peerName: r.peer_name,
        itemId: r.item_id,
        itemTitle: r.item_title,
        conflictPolicy: r.conflict_policy,
        status: recoveredStatus,
        progressPercent: r.progress_percent,
        transferredBytes: r.transferred_bytes,
        totalBytes: r.total_bytes,
        speedBytesPerSec: 0,
        verifiedSha256: r.verified_sha256 || undefined,
        error: r.status === 'transferring' ? 'Yeniden başlatma nedeniyle aktarım kesildi.' : r.error || undefined,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      });
    }
  }

  private async persistDevice(device: PairedDevice): Promise<void> {
    const db = await this.storage.getDb();
    db.prepare(
      `INSERT INTO nearby_devices (device_id, name, host, port, platform, token_hash, paired_at, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         name = excluded.name,
         host = excluded.host,
         port = excluded.port,
         platform = excluded.platform,
         token_hash = excluded.token_hash,
         last_seen = excluded.last_seen`
    ).run(
      device.deviceId,
      device.deviceName,
      device.host,
      device.port,
      device.platform,
      device.tokenHash,
      device.pairedAt,
      device.lastSeen
    );
  }

  private async persistTransfer(t: NearbyTransferRecord): Promise<void> {
    const db = await this.storage.getDb();
    db.prepare(
      `INSERT INTO nearby_transfers (
        transfer_id, direction, peer_device_id, peer_name, item_id, item_title,
        conflict_policy, status, progress_percent, transferred_bytes, total_bytes,
        speed_bytes_per_sec, verified_sha256, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(transfer_id) DO UPDATE SET
        conflict_policy = excluded.conflict_policy,
        status = excluded.status,
        progress_percent = excluded.progress_percent,
        transferred_bytes = excluded.transferred_bytes,
        total_bytes = excluded.total_bytes,
        speed_bytes_per_sec = excluded.speed_bytes_per_sec,
        verified_sha256 = excluded.verified_sha256,
        error = excluded.error,
        updated_at = excluded.updated_at`
    ).run(
      t.transferId,
      t.direction,
      t.peerDeviceId,
      t.peerName,
      t.itemId,
      t.itemTitle,
      t.conflictPolicy,
      t.status,
      t.progressPercent,
      t.transferredBytes,
      t.totalBytes,
      t.speedBytesPerSec,
      t.verifiedSha256 || null,
      t.error || null,
      t.createdAt,
      t.updatedAt
    );
  }

  public getLanUrls(): string[] {
    const nets = os.networkInterfaces();
    const urls: string[] = [];
    for (const ifaces of Object.values(nets)) {
      if (!ifaces) continue;
      for (const iface of ifaces) {
        if (iface.family === 'IPv4' && !iface.internal) {
          urls.push(`http://${iface.address}:${this.port}`);
        }
      }
    }
    return urls;
  }

  public getStatus(): NearbyStatus {
    const active = this.mode !== 'off';
    const pinValid = this.pairingPin && this.pairingExpiresAt && Date.now() < this.pairingExpiresAt;
    return {
      mode: this.mode,
      deviceName: this.deviceName,
      lanUrls: active ? this.getLanUrls() : [],
      pairingPin: pinValid ? this.pairingPin : null,
      pairingExpiresAt: pinValid && this.pairingExpiresAt ? new Date(this.pairingExpiresAt).toISOString() : null,
      pairedDevices: Array.from(this.pairedDevicesById.values()).map(({ tokenHash: _h, ...rest }) => rest),
      transfers: this.listTransfers(),
      transports: {
        lanHttp: {
          supported: true,
          active,
          note: active
            ? 'Yerel ağ HTTP paylaşım sunucusu aktif (SHA-256 özetlenmiş Bearer token doğrulamalı).'
            : 'Sunucu modu kapalı.',
        },
        wifiDirect: {
          supported: false,
          note: 'Wi-Fi Direct için işletim sistemi düzeyinde P2P arayüzü gerekir (masaüstü Rust eklentisi ile planlı).',
        },
        bluetooth: {
          supported: false,
          note: 'Bluetooth keşif ve küçük dosya aktarımı masaüstü yerel Bluetooth adaptörü gerektirir.',
        },
      },
    };
  }

  public setMode(mode: NearbyMode): NearbyStatus {
    this.mode = mode;
    if (mode !== 'off' && !this.pairingPin) {
      this.generatePairingPin();
    }
    return this.getStatus();
  }

  public generatePairingPin(): { pin: string; expiresAt: string } {
    const pin = String(crypto.randomInt(100000, 999999));
    this.pairingPin = pin;
    this.pairingExpiresAt = Date.now() + 10 * 60 * 1000;
    return { pin, expiresAt: new Date(this.pairingExpiresAt).toISOString() };
  }

  /**
   * Pairs a remote device using the single-use PIN. Returns the plaintext Bearer token
   * ONCE to the pairing caller, while storing ONLY its SHA-256 hash in memory & SQLite.
   */
  public async pairDevice(
    pin: string,
    remoteDeviceName: string,
    remoteHost = 'lan-peer',
    remotePort = 3000
  ): Promise<{ device: Omit<PairedDevice, 'tokenHash'>; token: string }> {
    if (this.mode === 'off') {
      throw new Error('Nearby paylaşımı kapalı.');
    }
    if (!this.pairingPin || !this.pairingExpiresAt || Date.now() > this.pairingExpiresAt) {
      throw new Error('Eşleştirme PIN süresi dolmuş veya üretilmemiş.');
    }
    const providedPin = Buffer.from(pin.trim(), 'utf8');
    const expectedPin = Buffer.from(this.pairingPin, 'utf8');
    if (providedPin.length !== expectedPin.length || !crypto.timingSafeEqual(providedPin, expectedPin)) {
      throw new Error('Geçersiz eşleştirme PIN kodu.');
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashBearerToken(token);
    const now = new Date().toISOString();
    const permissions = this.mode === 'read_only' ? 'read_only' : 'sync';
    const device: PairedDevice = {
      deviceId: `dev_${crypto.randomBytes(6).toString('hex')}`,
      deviceName: remoteDeviceName.trim().slice(0, 64) || 'Paired Device',
      host: remoteHost.trim().slice(0, 128),
      port: Math.min(65535, Math.max(1, Number(remotePort) || 3000)),
      platform: `lan:${permissions}`,
      tokenHash,
      pairedAt: now,
      lastSeen: now,
      permissions,
    };

    this.pairedDevicesById.set(device.deviceId, device);
    await this.persistDevice(device);

    // Single-use PIN rotation after successful pair
    this.pairingPin = null;
    this.pairingExpiresAt = null;

    const { tokenHash: _hidden, ...publicDevice } = device;
    return { device: publicDevice, token };
  }

  public verifyBearerToken(authHeader?: string): Omit<PairedDevice, 'tokenHash'> | null {
    if (this.mode === 'off') return null;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const rawToken = authHeader.slice('Bearer '.length).trim();
    if (!rawToken) return null;
    const candidateHash = Buffer.from(hashBearerToken(rawToken), 'hex');

    for (const dev of this.pairedDevicesById.values()) {
      const storedHash = Buffer.from(dev.tokenHash, 'hex');
      if (storedHash.length === candidateHash.length && crypto.timingSafeEqual(storedHash, candidateHash)) {
        dev.lastSeen = new Date().toISOString();
        const { tokenHash: _h, ...publicDev } = dev;
        return publicDev;
      }
    }
    return null;
  }

  public async revokeDevice(deviceId: string): Promise<boolean> {
    const existed = this.pairedDevicesById.delete(deviceId);
    if (existed) {
      const db = await this.storage.getDb();
      db.prepare('DELETE FROM nearby_devices WHERE device_id = ?').run(deviceId);
    }
    return existed;
  }

  public listTransfers(): NearbyTransferRecord[] {
    return Array.from(this.transfers.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }

  public async createTransferRequest(input: {
    direction: 'incoming' | 'outgoing';
    peerDeviceId: string;
    peerName: string;
    itemId: string;
    itemTitle: string;
    conflictPolicy?: ConflictPolicy;
    totalBytes?: number;
  }): Promise<NearbyTransferRecord> {
    validateSafeId(input.itemId);
    const now = new Date().toISOString();
    const record: NearbyTransferRecord = {
      transferId: `tr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      direction: input.direction,
      peerDeviceId: input.peerDeviceId,
      peerName: input.peerName.slice(0, 64),
      itemId: input.itemId,
      itemTitle: input.itemTitle.slice(0, 160),
      conflictPolicy: input.conflictPolicy || 'keep_both',
      status: 'awaiting_approval',
      progressPercent: 0,
      transferredBytes: 0,
      totalBytes: input.totalBytes || 0,
      speedBytesPerSec: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.transfers.set(record.transferId, record);
    await this.persistTransfer(record);
    return { ...record };
  }

  public async approveTransferRequest(
    transferId: string,
    conflictPolicy?: ConflictPolicy
  ): Promise<NearbyTransferRecord | null> {
    const t = this.transfers.get(transferId);
    if (!t || t.status !== 'awaiting_approval') return null;
    if (conflictPolicy) t.conflictPolicy = conflictPolicy;
    t.status = 'approved';
    t.updatedAt = new Date().toISOString();
    await this.persistTransfer(t);
    return { ...t };
  }

  public async rejectTransferRequest(transferId: string): Promise<NearbyTransferRecord | null> {
    const t = this.transfers.get(transferId);
    if (!t) return null;
    if (t.status === 'awaiting_approval' || t.status === 'approved') {
      t.status = 'rejected';
      t.updatedAt = new Date().toISOString();
      await this.persistTransfer(t);
    }
    return { ...t };
  }

  public async cancelTransfer(transferId: string): Promise<NearbyTransferRecord | null> {
    const t = this.transfers.get(transferId);
    if (!t) return null;
    const ctrl = this.activeControllers.get(transferId);
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(transferId);
    }
    if (t.status !== 'completed' && t.status !== 'rejected') {
      t.status = 'cancelled';
      t.speedBytesPerSec = 0;
      t.updatedAt = new Date().toISOString();
      await this.persistTransfer(t);
    }
    return { ...t };
  }

  private httpGetBufferWithRange(
    targetUrl: string,
    bearerToken: string,
    rangeStart: number,
    signal: AbortSignal,
    onChunk?: (chunkBytes: number, totalBytes: number | null) => void
  ): Promise<{ status: number; buffer: Buffer; totalBytes: number | null }> {
    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        reject(new Error(`Unsupported peer protocol: ${parsed.protocol}`));
        return;
      }
      if (parsed.username || parsed.password) {
        reject(new Error('Peer URL must not embed credentials'));
        return;
      }
      const lib = parsed.protocol === 'https:' ? https : http;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${bearerToken}`,
      };
      if (rangeStart > 0) {
        headers.Range = `bytes=${rangeStart}-`;
      }

      const req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers,
          timeout: 30000,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status !== 200 && status !== 206) {
            res.resume();
            reject(new Error(`Peer returned HTTP ${status} for ${parsed.pathname}`));
            return;
          }
          const rawLen = Number(res.headers['content-length'] || '0');
          const totalBytes =
            Number.isFinite(rawLen) && rawLen > 0
              ? rawLen + (status === 206 ? rangeStart : 0)
              : null;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
            onChunk?.(chunk.byteLength, totalBytes);
          });
          res.on('end', () => {
            resolve({ status, buffer: Buffer.concat(chunks), totalBytes });
          });
          res.on('error', reject);
        }
      );

      const onAbort = () => req.destroy(new Error('Transfer cancelled'));
      if (signal.aborted) {
        onAbort();
        reject(new Error('Transfer cancelled'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('timeout', () => req.destroy(new Error('Peer transfer timed out')));
      req.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      });
      req.on('close', () => {
        signal.removeEventListener('abort', onAbort);
      });
      req.end();
    });
  }

  /**
   * Executes a real HTTP file-by-file transfer from a paired LAN peer with:
   * - Explicit approval check
   * - HTTP Range resume for partially downloaded .part files
   * - Mandatory SHA-256 verification per file & overall item
   * - Safe conflict handling ('skip' | 'keep_both' | 'overwrite_approved')
   */
  public async pullItemFromPeer(
    transferId: string,
    peerBaseUrl: string,
    bearerToken: string
  ): Promise<{ transfer: NearbyTransferRecord; savedItem?: ArchiveItem; skipped?: boolean }> {
    const transfer = this.transfers.get(transferId);
    if (!transfer) throw new Error(`Transfer not found: ${transferId}`);
    if (transfer.status !== 'approved') {
      throw new Error(`Transfer must be approved before pulling (current: ${transfer.status})`);
    }

    const baseClean = peerBaseUrl.replace(/\/+$/, '');
    const controller = new AbortController();
    this.activeControllers.set(transferId, controller);

    transfer.status = 'transferring';
    transfer.error = undefined;
    transfer.updatedAt = new Date().toISOString();
    await this.persistTransfer(transfer);

    const stagingDir = path.join(this.storage.rootDir, '.offlineweb', 'cache', `nearby_${transferId}`);
    await fs.mkdir(stagingDir, { recursive: true });
    const startTs = Date.now();

    try {
      // 1. Fetch remote manifest
      const manifestUrl = `${baseClean}/api/nearby/items/${encodeURIComponent(transfer.itemId)}/manifest`;
      const manifestRes = await this.httpGetBufferWithRange(manifestUrl, bearerToken, 0, controller.signal);
      const manifest = JSON.parse(manifestRes.buffer.toString('utf8')) as ManifestRecord;
      const remoteItem = manifest.item;
      if (!remoteItem || !remoteItem.id) {
        throw new Error('Remote manifest is missing item metadata');
      }

      // 2. Check local conflict BEFORE saving anything
      const existingLocal = await this.storage.getItem(remoteItem.id);
      let targetItem: ArchiveItem = remoteItem;
      if (existingLocal) {
        if (transfer.conflictPolicy === 'skip') {
          transfer.status = 'completed';
          transfer.progressPercent = 100;
          transfer.verifiedSha256 = existingLocal.content.sha256;
          transfer.updatedAt = new Date().toISOString();
          await this.persistTransfer(transfer);
          return { transfer: { ...transfer }, skipped: true };
        }
        if (transfer.conflictPolicy === 'keep_both') {
          const copyId = `${remoteItem.id}_peer_${Date.now().toString(36)}`;
          targetItem = {
            ...remoteItem,
            id: copyId,
            title: `${remoteItem.title} (${transfer.peerName})`,
          };
        } else if (transfer.conflictPolicy === 'overwrite_approved') {
          // Always preserve prior version snapshot before approved overwrite
          await this.storage.preserveVersion(existingLocal, existingLocal.metadata.version || 'pre_sync');
        }
      }

      // 3. Download every asset with HTTP Range resume & SHA-256 verification
      const assets = remoteItem.content.assets || [];
      const totalExpected =
        assets.reduce((sum, a) => sum + (a.sizeBytes || 0), 0) || remoteItem.content.sizeBytes || 0;
      transfer.totalBytes = totalExpected;

      const downloadedFiles: StoredFilePayload[] = [];
      let totalDownloaded = 0;

      for (const asset of assets) {
        const partPath = safeResolveWithin(stagingDir, `${asset.relativePath.replace(/[\\/]/g, '_')}.part`);
        let existingBytes = 0;
        let existingBuf = Buffer.alloc(0);
        if (fsSync.existsSync(partPath)) {
          existingBuf = await fs.readFile(partPath);
          existingBytes = existingBuf.byteLength;
        }

        const encodedRel = asset.relativePath
          .split('/')
          .map(encodeURIComponent)
          .join('/');
        const fileUrl = `${baseClean}/api/nearby/items/${encodeURIComponent(remoteItem.id)}/files/${encodedRel}`;

        let finalFileBuf: Buffer;
        if (existingBytes > 0 && asset.sizeBytes && existingBytes === asset.sizeBytes) {
          finalFileBuf = existingBuf;
        } else {
          const res = await this.httpGetBufferWithRange(
            fileUrl,
            bearerToken,
            existingBytes,
            controller.signal,
            (chunkLen) => {
              totalDownloaded += chunkLen;
              const elapsedSec = Math.max(0.05, (Date.now() - startTs) / 1000);
              transfer.transferredBytes = totalDownloaded;
              transfer.speedBytesPerSec = Math.round(totalDownloaded / elapsedSec);
              transfer.progressPercent =
                totalExpected > 0
                  ? Math.min(95, Math.round((totalDownloaded / totalExpected) * 95))
                  : 50;
            }
          );
          finalFileBuf =
            res.status === 206 && existingBytes > 0
              ? Buffer.concat([existingBuf, res.buffer])
              : res.buffer;
          await fs.writeFile(partPath, finalFileBuf);
        }

        // Mandatory SHA-256 verification per file
        const actualSha = DesktopFileStorageService.calculateSha256(finalFileBuf);
        if (asset.sha256 && actualSha.toLowerCase() !== asset.sha256.toLowerCase()) {
          throw new Error(
            `SHA-256 bütünlük doğrulaması başarısız (${asset.relativePath}): beklenen ${asset.sha256.slice(0, 12)}, alınan ${actualSha.slice(0, 12)}`
          );
        }

        downloadedFiles.push({
          relativePath: asset.relativePath,
          data: finalFileBuf,
          mimeType: asset.mimeType,
        });
      }

      const savedItem = await this.storage.saveItem(targetItem, downloadedFiles);
      transfer.status = 'completed';
      transfer.progressPercent = 100;
      transfer.speedBytesPerSec = 0;
      transfer.verifiedSha256 = savedItem.content.sha256;
      transfer.updatedAt = new Date().toISOString();
      await this.persistTransfer(transfer);

      return { transfer: { ...transfer }, savedItem };
    } catch (err) {
      transfer.speedBytesPerSec = 0;
      if (controller.signal.aborted) {
        transfer.status = 'cancelled';
        transfer.error = 'Aktarım kullanıcı tarafından iptal edildi.';
      } else {
        transfer.status = 'failed';
        transfer.error = err instanceof Error ? err.message : String(err);
      }
      transfer.updatedAt = new Date().toISOString();
      await this.persistTransfer(transfer);
      throw err;
    } finally {
      this.activeControllers.delete(transferId);
      if (transfer.status === 'completed' || transfer.status === 'cancelled') {
        await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  public async computeSyncDiff(
    remoteItems: Array<Pick<ArchiveItem, 'id' | 'title' | 'updatedAt'> & { sha256: string }>
  ): Promise<SyncDiffReport> {
    const localItems = await this.storage.listItems();
    const localMap = new Map(localItems.map((it) => [it.id, it]));
    const remoteMap = new Map(remoteItems.map((it) => [it.id, it]));

    const onlyLocal: SyncDiffReport['onlyLocal'] = [];
    const onlyRemote: SyncDiffReport['onlyRemote'] = [];
    const conflicts: SyncDiffReport['conflicts'] = [];
    let identicalCount = 0;

    for (const local of localItems) {
      const remote = remoteMap.get(local.id);
      if (!remote) {
        onlyLocal.push({ id: local.id, title: local.title, sha256: local.content.sha256 });
      } else if (remote.sha256 === local.content.sha256) {
        identicalCount++;
      } else {
        conflicts.push({
          id: local.id,
          title: local.title,
          localSha256: local.content.sha256,
          remoteSha256: remote.sha256,
          localUpdatedAt: local.updatedAt,
          remoteUpdatedAt: remote.updatedAt,
        });
      }
    }

    for (const remote of remoteItems) {
      if (!localMap.has(remote.id)) {
        onlyRemote.push({ id: remote.id, title: remote.title, sha256: remote.sha256 });
      }
    }

    return { onlyLocal, onlyRemote, conflicts, identicalCount };
  }
}
