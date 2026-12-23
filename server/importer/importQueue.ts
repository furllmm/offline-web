/**
 * Persistent Import Queue Manager (SQLite-backed)
 * Supports:
 * - Persistence across server restarts
 * - Startup recovery of interrupted 'running' jobs as 'paused'
 * - True pause/resume of ACTIVE transfers via AbortController
 * - Cancel (AbortController), retry failed stages
 * - Real downloadedBytes, totalBytes, speedBytesPerSec, stageHistory
 */

import type { ArchiveItem } from '../../src/core/types/archive';
import { DesktopFileStorageService } from '../storageService';
import { ServerImportPipeline, type ServerImportRequest } from './handlerRegistry';

export interface ImportJobStageEntry {
  stage: string;
  at: string;
  percent: number;
}

export interface ImportJobStatus {
  jobId: string;
  title: string;
  kind: ServerImportRequest['kind'];
  sourceLabel: string;
  status: 'queued' | 'paused' | 'running' | 'completed' | 'failed' | 'cancelled';
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBytesPerSec: number;
  stage: string;
  failedStage?: string;
  stageHistory: ImportJobStageEntry[];
  error?: string;
  warnings: string[];
  importedItemIds: string[];
  canResume: boolean;
  createdAt: string;
  updatedAt: string;
}

interface InternalJob {
  status: ImportJobStatus;
  request: ServerImportRequest | null;
  controller: AbortController;
  pauseRequested: boolean;
}

interface QueueRow {
  job_id: string;
  title: string;
  kind: ServerImportRequest['kind'];
  source_label: string;
  status: ImportJobStatus['status'];
  progress_percent: number;
  downloaded_bytes: number;
  total_bytes: number | null;
  speed_bytes_per_sec: number;
  stage: string;
  failed_stage: string | null;
  stage_history_json: string;
  error: string | null;
  warnings_json: string;
  imported_item_ids_json: string;
  request_json: string | null;
  created_at: string;
  updated_at: string;
}

function serializeRequestSafe(req: ServerImportRequest): string | null {
  // Never store giant raw binary buffers inside SQLite catalog
  if (req.contentBuffer && req.contentBuffer.byteLength > 0) {
    return null;
  }
  const clone: Record<string, unknown> = {
    kind: req.kind,
    url: req.url,
    fileName: req.fileName,
    mimeType: req.mimeType,
    textContent: req.textContent,
    overrideTitle: req.overrideTitle,
    overrideCategory: req.overrideCategory,
    overrideSubCategory: req.overrideSubCategory,
    tags: req.tags,
    license: req.license,
    author: req.author,
    wikiOptions: req.wikiOptions,
  };
  return JSON.stringify(clone);
}

export class ImportQueueManager {
  private jobs = new Map<string, InternalJob>();
  private queueOrder: string[] = [];
  private isRunning = false;
  private isQueuePaused = false;
  private pipeline: ServerImportPipeline;
  private recovered = false;

  constructor(private storage: DesktopFileStorageService) {
    this.pipeline = new ServerImportPipeline(storage);
  }

  /**
   * Loads persisted jobs from SQLite and converts interrupted 'running' jobs into 'paused'.
   */
  public async initializeFromDb(): Promise<{ recoveredCount: number }> {
    if (this.recovered) return { recoveredCount: 0 };
    this.recovered = true;
    const db = await this.storage.getDb();
    const rows = db
      .prepare('SELECT * FROM import_queue ORDER BY created_at ASC')
      .all() as QueueRow[];

    let recoveredCount = 0;
    const now = new Date().toISOString();

    for (const row of rows) {
      let status = row.status;
      let stage = row.stage;
      let request: ServerImportRequest | null = null;
      if (row.request_json) {
        try {
          request = JSON.parse(row.request_json) as ServerImportRequest;
        } catch {
          request = null;
        }
      }

      if (status === 'running') {
        status = 'paused';
        stage = request
          ? 'Yeniden başlatma nedeniyle duraklatıldı'
          : 'Yeniden başlatma nedeniyle duraklatıldı (dosya yeniden yüklenmeli)';
        recoveredCount++;
      }

      const stageHistory: ImportJobStageEntry[] = (() => {
        try {
          return JSON.parse(row.stage_history_json) as ImportJobStageEntry[];
        } catch {
          return [];
        }
      })();
      if (row.status === 'running') {
        stageHistory.push({ stage, at: now, percent: row.progress_percent });
      }

      const jobStatus: ImportJobStatus = {
        jobId: row.job_id,
        title: row.title,
        kind: row.kind,
        sourceLabel: row.source_label,
        status,
        progressPercent: row.progress_percent,
        downloadedBytes: row.downloaded_bytes || 0,
        totalBytes: row.total_bytes,
        speedBytesPerSec: 0,
        stage,
        failedStage: row.failed_stage || undefined,
        stageHistory,
        error: row.error || undefined,
        warnings: (() => {
          try {
            return JSON.parse(row.warnings_json) as string[];
          } catch {
            return [];
          }
        })(),
        importedItemIds: (() => {
          try {
            return JSON.parse(row.imported_item_ids_json) as string[];
          } catch {
            return [];
          }
        })(),
        canResume: Boolean(request),
        createdAt: row.created_at,
        updatedAt: row.status === 'running' ? now : row.updated_at,
      };

      const internal: InternalJob = {
        status: jobStatus,
        request,
        controller: new AbortController(),
        pauseRequested: false,
      };
      this.jobs.set(row.job_id, internal);
      this.queueOrder.push(row.job_id);
      if (row.status === 'running') {
        void this.persistJob(internal);
      }
    }

    if (this.queueOrder.some((id) => this.jobs.get(id)?.status.status === 'queued')) {
      void this.processNext();
    }

    return { recoveredCount };
  }

  private async persistJob(job: InternalJob): Promise<void> {
    try {
      const db = await this.storage.getDb();
      const s = job.status;
      db.prepare(
        `INSERT INTO import_queue (
          job_id, title, kind, source_label, status, progress_percent,
          downloaded_bytes, total_bytes, speed_bytes_per_sec, stage, failed_stage,
          stage_history_json, error, warnings_json, imported_item_ids_json,
          request_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET
          status = excluded.status,
          progress_percent = excluded.progress_percent,
          downloaded_bytes = excluded.downloaded_bytes,
          total_bytes = excluded.total_bytes,
          speed_bytes_per_sec = excluded.speed_bytes_per_sec,
          stage = excluded.stage,
          failed_stage = excluded.failed_stage,
          stage_history_json = excluded.stage_history_json,
          error = excluded.error,
          warnings_json = excluded.warnings_json,
          imported_item_ids_json = excluded.imported_item_ids_json,
          updated_at = excluded.updated_at`
      ).run(
        s.jobId,
        s.title,
        s.kind,
        s.sourceLabel,
        s.status,
        s.progressPercent,
        s.downloadedBytes,
        s.totalBytes,
        s.speedBytesPerSec,
        s.stage,
        s.failedStage || null,
        JSON.stringify(s.stageHistory.slice(-30)),
        s.error || null,
        JSON.stringify(s.warnings),
        JSON.stringify(s.importedItemIds),
        job.request ? serializeRequestSafe(job.request) : null,
        s.createdAt,
        s.updatedAt
      );
    } catch {
      // Do not break in-memory queue control if DB is closing during teardown
    }
  }

  private recordStage(job: InternalJob, stage: string, percent: number): void {
    const now = new Date().toISOString();
    job.status.stage = stage;
    job.status.progressPercent = percent;
    job.status.updatedAt = now;
    const last = job.status.stageHistory[job.status.stageHistory.length - 1];
    if (!last || last.stage !== stage) {
      job.status.stageHistory.push({ stage, at: now, percent });
      if (job.status.stageHistory.length > 30) {
        job.status.stageHistory.shift();
      }
    }
  }

  public enqueue(title: string, sourceLabel: string, request: ServerImportRequest): ImportJobStatus {
    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const initialStatus: ImportJobStatus['status'] = this.isQueuePaused ? 'paused' : 'queued';
    const initialStage = initialStatus === 'paused' ? 'Duraklatıldı' : 'Kuyrukta bekliyor';
    const status: ImportJobStatus = {
      jobId,
      title,
      kind: request.kind,
      sourceLabel,
      status: initialStatus,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: request.contentBuffer ? request.contentBuffer.byteLength : null,
      speedBytesPerSec: 0,
      stage: initialStage,
      stageHistory: [{ stage: initialStage, at: now, percent: 0 }],
      warnings: [],
      importedItemIds: [],
      canResume: true,
      createdAt: now,
      updatedAt: now,
    };

    const internal: InternalJob = {
      status,
      request,
      controller: new AbortController(),
      pauseRequested: false,
    };
    this.jobs.set(jobId, internal);
    this.queueOrder.push(jobId);
    void this.persistJob(internal);
    void this.processNext();
    return { ...status, stageHistory: [...status.stageHistory] };
  }

  public listJobs(): ImportJobStatus[] {
    return Array.from(this.jobs.values())
      .map((j) => ({ ...j.status, stageHistory: [...j.status.stageHistory] }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Truly pauses both queued AND actively running jobs by aborting the live transfer
   * while marking pauseRequested=true so it stays 'paused' instead of 'cancelled'.
   */
  public pauseJob(jobId: string): ImportJobStatus | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status.status === 'queued') {
      job.status.status = 'paused';
      job.status.speedBytesPerSec = 0;
      this.recordStage(job, 'Duraklatıldı', job.status.progressPercent);
      void this.persistJob(job);
    } else if (job.status.status === 'running') {
      job.pauseRequested = true;
      job.status.status = 'paused';
      job.status.speedBytesPerSec = 0;
      this.recordStage(job, 'Aktif aktarım duraklatıldı', job.status.progressPercent);
      job.controller.abort();
      void this.persistJob(job);
    }
    return { ...job.status, stageHistory: [...job.status.stageHistory] };
  }

  public resumeJob(jobId: string): ImportJobStatus | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status.status === 'paused' && job.request) {
      job.pauseRequested = false;
      job.controller = new AbortController();
      job.status.status = 'queued';
      job.status.error = undefined;
      this.recordStage(job, 'Sırada (devam ettirildi)', job.status.progressPercent);
      void this.persistJob(job);
      void this.processNext();
    }
    return { ...job.status, stageHistory: [...job.status.stageHistory] };
  }

  public cancelJob(jobId: string): ImportJobStatus | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status.status === 'running' || job.status.status === 'queued' || job.status.status === 'paused') {
      job.pauseRequested = false;
      job.controller.abort();
      job.status.status = 'cancelled';
      job.status.speedBytesPerSec = 0;
      this.recordStage(job, 'İptal edildi', job.status.progressPercent);
      void this.persistJob(job);
    }
    return { ...job.status, stageHistory: [...job.status.stageHistory] };
  }

  public retryJob(jobId: string): ImportJobStatus | null {
    const job = this.jobs.get(jobId);
    if (!job || !job.request) return null;
    if (job.status.status === 'failed' || job.status.status === 'cancelled' || job.status.status === 'paused') {
      job.pauseRequested = false;
      job.controller = new AbortController();
      job.status.status = 'queued';
      job.status.progressPercent = 0;
      job.status.downloadedBytes = 0;
      job.status.speedBytesPerSec = 0;
      job.status.error = undefined;
      job.status.failedStage = undefined;
      this.recordStage(job, 'Yeniden deneniyor', 0);
      void this.persistJob(job);
      void this.processNext();
    }
    return { ...job.status, stageHistory: [...job.status.stageHistory] };
  }

  private async processNext(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    try {
      while (true) {
        const nextId = this.queueOrder.find((id) => {
          const j = this.jobs.get(id);
          return j && j.status.status === 'queued' && j.request !== null;
        });
        if (!nextId) break;

        const job = this.jobs.get(nextId)!;
        if (!job.request) continue;
        job.pauseRequested = false;
        job.status.status = 'running';
        this.recordStage(job, 'İşleniyor...', Math.max(5, job.status.progressPercent));
        await this.persistJob(job);

        let lastPersistTs = Date.now();
        try {
          const result = await this.pipeline.executeImport({
            ...job.request,
            signal: job.controller.signal,
            onProgress: (percent, stage, stats) => {
              if (job.pauseRequested || job.status.status === 'cancelled') return;
              if (stats?.downloadedBytes !== undefined) {
                job.status.downloadedBytes = stats.downloadedBytes;
              }
              if (stats?.totalBytes !== undefined) {
                job.status.totalBytes = stats.totalBytes;
              }
              if (stats?.speedBytesPerSec !== undefined) {
                job.status.speedBytesPerSec = stats.speedBytesPerSec;
              }
              this.recordStage(job, stage, percent);
              if (Date.now() - lastPersistTs > 500) {
                lastPersistTs = Date.now();
                void this.persistJob(job);
              }
            },
          });

          if (!job.pauseRequested && (job.status.status as string) !== 'cancelled') {
            job.status.status = 'completed';
            job.status.speedBytesPerSec = 0;
            job.status.warnings = result.warnings;
            job.status.importedItemIds = result.items.map((i: ArchiveItem) => i.id);
            this.recordStage(job, `${result.items.length} öğe kaydedildi`, 100);
            await this.persistJob(job);
          }
        } catch (err) {
          job.status.speedBytesPerSec = 0;
          if (job.pauseRequested) {
            job.status.status = 'paused';
            this.recordStage(job, 'Aktif aktarım duraklatıldı', job.status.progressPercent);
          } else if (job.controller.signal.aborted) {
            job.status.status = 'cancelled';
            this.recordStage(job, 'İptal edildi', job.status.progressPercent);
          } else {
            job.status.failedStage = job.status.stage;
            job.status.status = 'failed';
            job.status.error = err instanceof Error ? err.message : String(err);
            this.recordStage(job, 'Hata', job.status.progressPercent);
          }
          await this.persistJob(job);
        }
      }
    } finally {
      this.isRunning = false;
    }
  }
}
