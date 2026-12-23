/**
 * Universal Importer — Frontend Client Coordinator
 * Routes URL, File/ZIP, Wiki XML, YouTube, and Import Queue operations through the
 * single authoritative backend service container (Rust IPC on desktop, Express in dev preview).
 */

import { ArchiveItem } from '../types/archive';
import {
  backendServices,
  type ImportFileOptions,
  type ImportQueueJob,
  type ImportUrlOptions,
  type QueueAction,
  type UrlInspectionResult,
  type WikiImportOptions,
  type WikiInspectResult,
  type YouTubeArchiveRequest,
  type YtDlpStatus,
} from '../services';

export type {
  ImportQueueJob,
  YtDlpStatus,
  YouTubeArchiveRequest,
  WikiInspectResult,
  UrlInspectionResult,
};

export class UniversalImporter {
  private static instance: UniversalImporter;

  private constructor() {}

  public static getInstance(): UniversalImporter {
    if (!UniversalImporter.instance) {
      UniversalImporter.instance = new UniversalImporter();
    }
    return UniversalImporter.instance;
  }

  public async inspectUrl(url: string): Promise<UrlInspectionResult> {
    return backendServices.importer.inspectUrl(url);
  }

  public async importUrl(
    url: string,
    opts: ImportUrlOptions = {}
  ): Promise<{ items?: ArchiveItem[]; job?: ImportQueueJob; warnings?: string[] }> {
    return backendServices.importer.importUrl(url, opts);
  }

  public async importFile(
    file: File,
    opts: ImportFileOptions = {}
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }> {
    return backendServices.importer.importFile(file, opts);
  }

  public async inspectWikiXml(xmlContent: string): Promise<WikiInspectResult> {
    return backendServices.importer.inspectWikiXml(xmlContent);
  }

  public async importWikiXml(
    xmlContent: string,
    options: WikiImportOptions
  ): Promise<{ items: ArchiveItem[]; warnings: string[] }> {
    return backendServices.importer.importWikiXml(xmlContent, options);
  }

  public async getYtDlpStatus(): Promise<YtDlpStatus> {
    return backendServices.youtube.getStatus();
  }

  public async updateYtDlp(): Promise<{ updated: boolean; output: string }> {
    return backendServices.youtube.updateYtDlp();
  }

  public async archiveYouTube(
    req: YouTubeArchiveRequest
  ): Promise<{ item: ArchiveItem; warnings: string[] }> {
    return backendServices.youtube.archive(req);
  }

  public async cancelYouTubeArchive(jobId: string): Promise<boolean> {
    return backendServices.youtube.cancelArchive(jobId);
  }

  public async listQueue(): Promise<ImportQueueJob[]> {
    return backendServices.queue.listQueue();
  }

  public async controlQueueJob(jobId: string, action: QueueAction): Promise<void> {
    return backendServices.queue.controlJob(jobId, action);
  }
}

export const universalImporter = UniversalImporter.getInstance();
