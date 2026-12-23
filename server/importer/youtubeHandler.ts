/**
 * Dedicated YouTube Handler powered by yt-dlp
 * Separate from generic webpage importer. Supports metadata, video/audio download,
 * thumbnails, subtitles, comments, and reply relationships.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { ArchiveItem } from '../../src/core/types/archive';
import { DesktopFileStorageService, type StoredFilePayload } from '../storageService';
import { validateYouTubeUrl } from '../security';

export interface YtDlpEnvironmentStatus {
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  guidance: string;
}

export interface YouTubeDownloadOptions {
  url: string;
  mode: 'video' | 'audio' | 'metadata_only' | 'comments_only';
  format?: string;
  downloadThumbnail: boolean;
  downloadSubtitles: boolean;
  includeAutoSubtitles: boolean;
  downloadComments: boolean;
  includeReplies: boolean;
  commentLimit: number;
  tags?: string[];
}

export interface NormalizedYouTubeComment {
  id: string;
  author: string;
  authorChannelId?: string;
  text: string;
  publishedAt?: string;
  likeCount: number;
  parentId: string;
  isReply: boolean;
}

export interface ParsedYtDlpPayload {
  videoId: string;
  title: string;
  description: string;
  channelName: string;
  channelId?: string;
  uploadDate?: string;
  durationSeconds?: number;
  tags: string[];
  categories: string[];
  originalUrl: string;
  thumbnailUrl?: string;
  formatsSummary: string[];
  comments: NormalizedYouTubeComment[];
}

export async function detectYtDlp(): Promise<YtDlpEnvironmentStatus> {
  return new Promise((resolve) => {
    const proc = spawn('yt-dlp', ['--version'], { shell: false });
    let stdout = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.on('error', () => {
      resolve({
        installed: false,
        version: null,
        binaryPath: null,
        guidance:
          'yt-dlp sistem PATH üzerinde bulunamadı. Linux: `pipx install yt-dlp` veya `sudo apt install yt-dlp` | Windows: `winget install yt-dlp.yt-dlp`',
      });
    });
    proc.on('close', (code) => {
      if (code === 0 && stdout.trim()) {
        resolve({
          installed: true,
          version: stdout.trim(),
          binaryPath: 'yt-dlp',
          guidance: `yt-dlp v${stdout.trim()} kullanıma hazır.`,
        });
      } else {
        resolve({
          installed: false,
          version: null,
          binaryPath: null,
          guidance: 'yt-dlp algılanamadı. Kurulum için https://github.com/yt-dlp/yt-dlp adresini inceleyin.',
        });
      }
    });
  });
}

export async function checkYtDlpUpdate(): Promise<{ updated: boolean; output: string }> {
  const status = await detectYtDlp();
  if (!status.installed) {
    return { updated: false, output: status.guidance };
  }
  return new Promise((resolve) => {
    const proc = spawn('yt-dlp', ['-U'], { shell: false });
    let out = '';
    proc.stdout.on('data', (c) => (out += c.toString()));
    proc.stderr.on('data', (c) => (out += c.toString()));
    proc.on('error', (err) => resolve({ updated: false, output: err.message }));
    proc.on('close', (code) => resolve({ updated: code === 0, output: out.trim() }));
  });
}

export function parseYtDlpInfoJson(
  rawJson: Record<string, unknown>,
  options: Pick<YouTubeDownloadOptions, 'includeReplies' | 'commentLimit'>
): ParsedYtDlpPayload {
  const videoId = String(rawJson.id || 'unknown_video');
  const title = String(rawJson.title || rawJson.fulltitle || `YouTube Video ${videoId}`);
  const description = String(rawJson.description || '');
  const channelName = String(rawJson.channel || rawJson.uploader || 'Unknown Channel');
  const channelId = rawJson.channel_id ? String(rawJson.channel_id) : undefined;
  const uploadDateRaw = rawJson.upload_date ? String(rawJson.upload_date) : undefined;
  const uploadDate =
    uploadDateRaw && /^\d{8}$/.test(uploadDateRaw)
      ? `${uploadDateRaw.slice(0, 4)}-${uploadDateRaw.slice(4, 6)}-${uploadDateRaw.slice(6, 8)}`
      : uploadDateRaw;

  const rawComments = Array.isArray(rawJson.comments)
    ? (rawJson.comments as Array<Record<string, unknown>>)
    : [];

  let normalizedComments: NormalizedYouTubeComment[] = rawComments.map((c) => {
    const parentId = String(c.parent || 'root');
    const timestamp =
      typeof c.timestamp === 'number'
        ? new Date(c.timestamp * 1000).toISOString()
        : c.time_text
          ? String(c.time_text)
          : undefined;

    return {
      id: String(c.id || `comment_${Math.random().toString(36).slice(2, 9)}`),
      author: String(c.author || 'Anonymous'),
      authorChannelId: c.author_id ? String(c.author_id) : undefined,
      text: String(c.text || ''),
      publishedAt: timestamp,
      likeCount: typeof c.like_count === 'number' ? c.like_count : 0,
      parentId,
      isReply: parentId !== 'root',
    };
  });

  if (!options.includeReplies) {
    normalizedComments = normalizedComments.filter((c) => !c.isReply);
  }
  if (options.commentLimit > 0 && normalizedComments.length > options.commentLimit) {
    normalizedComments = normalizedComments.slice(0, options.commentLimit);
  }

  const formats = Array.isArray(rawJson.formats)
    ? (rawJson.formats as Array<Record<string, unknown>>)
        .slice(0, 12)
        .map((f) => `${String(f.format_id || '')}:${String(f.ext || '')}:${String(f.resolution || f.acodec || '')}`)
    : [];

  return {
    videoId,
    title,
    description,
    channelName,
    channelId,
    uploadDate,
    durationSeconds: typeof rawJson.duration === 'number' ? rawJson.duration : undefined,
    tags: Array.isArray(rawJson.tags) ? rawJson.tags.map(String) : [],
    categories: Array.isArray(rawJson.categories) ? rawJson.categories.map(String) : [],
    originalUrl: String(rawJson.webpage_url || `https://www.youtube.com/watch?v=${videoId}`),
    thumbnailUrl: rawJson.thumbnail ? String(rawJson.thumbnail) : undefined,
    formatsSummary: formats,
    comments: normalizedComments,
  };
}

export interface YtDlpProgressInfo {
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number | null;
  speedBytesPerSec?: number;
}

function parseSizeToBytes(valueStr: string, unitStr: string): number | undefined {
  const num = Number.parseFloat(valueStr);
  if (!Number.isFinite(num) || num < 0) return undefined;
  const u = unitStr.toLowerCase();
  const mult =
    u === 'b' ? 1
      : u === 'kb' ? 1000
        : u === 'kib' ? 1024
          : u === 'mb' ? 1000 ** 2
            : u === 'mib' ? 1024 ** 2
              : u === 'gb' ? 1000 ** 3
                : u === 'gib' ? 1024 ** 3
                  : u === 'tb' ? 1000 ** 4
                    : u === 'tib' ? 1024 ** 4
                      : 1;
  return Math.round(num * mult);
}

/**
 * Parses a single `yt-dlp --newline` stdout progress line such as:
 * `[download]  42.3% of  12.50MiB at    1.20MiB/s ETA 00:06`
 */
export function parseYtDlpProgressLine(line: string): YtDlpProgressInfo | null {
  const pctMatch = line.match(/(\d+(?:\.\d+)?)%/);
  if (!pctMatch) return null;
  const percent = Number.parseFloat(pctMatch[1]);
  if (!Number.isFinite(percent)) return null;

  let totalBytes: number | null = null;
  const totalMatch = line.match(/\bof\s+~?(\d+(?:\.\d+)?)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)\b/i);
  if (totalMatch) {
    totalBytes = parseSizeToBytes(totalMatch[1], totalMatch[2]) ?? null;
  }

  let speedBytesPerSec: number | undefined;
  const speedMatch = line.match(/\bat\s+(\d+(?:\.\d+)?)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)\/s\b/i);
  if (speedMatch) {
    speedBytesPerSec = parseSizeToBytes(speedMatch[1], speedMatch[2]);
  }

  const downloadedBytes =
    totalBytes !== null ? Math.round((totalBytes * Math.min(100, Math.max(0, percent))) / 100) : undefined;

  return { percent, downloadedBytes, totalBytes, speedBytesPerSec };
}

export async function archiveYouTubeVideo(
  storage: DesktopFileStorageService,
  options: YouTubeDownloadOptions,
  onProgress?: (percent: number, stage: string, stats?: Omit<YtDlpProgressInfo, 'percent'>) => void,
  signal?: AbortSignal
): Promise<{ item: ArchiveItem; warnings: string[] }> {
  const urlCheck = validateYouTubeUrl(options.url);
  if (!urlCheck.valid) {
    throw new Error('Geçersiz YouTube URL adresi. Sadece youtube.com / youtu.be adresleri desteklenir.');
  }

  const ytdlp = await detectYtDlp();
  if (!ytdlp.installed) {
    throw new Error(ytdlp.guidance);
  }

  const warnings: string[] = [];
  const tempWorkDir = path.join(
    storage.rootDir,
    '.offlineweb',
    'cache',
    `yt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  );
  await fs.mkdir(tempWorkDir, { recursive: true });

  try {
    onProgress?.(10, 'yt-dlp metadata ve medya hazırlanıyor...');

    const args: string[] = [
      '--no-playlist',
      '--write-info-json',
      '--no-exec',
      '--output',
      path.join(tempWorkDir, '%(id)s.%(ext)s'),
    ];

    if (options.mode === 'metadata_only' || options.mode === 'comments_only') {
      args.push('--skip-download');
    } else if (options.mode === 'audio') {
      args.push('-x', '--audio-format', options.format || 'mp3');
    } else {
      args.push('-f', options.format || 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best');
    }

    if (options.downloadThumbnail) args.push('--write-thumbnail');
    if (options.downloadSubtitles) {
      args.push('--write-subs', '--sub-langs', 'all,-live_chat');
      if (options.includeAutoSubtitles) args.push('--write-auto-subs');
    }
    if (options.downloadComments || options.mode === 'comments_only') {
      args.push('--write-comments');
      if (options.commentLimit > 0) {
        args.push('--extractor-args', `youtube:max_comments=${options.commentLimit},all,all,all`);
      }
    }

    args.push('--newline', urlCheck.url);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn('yt-dlp', args, { shell: false });
      let stderr = '';

      const onAbort = () => {
        proc.kill('SIGTERM');
        reject(new Error('YouTube indirmesi kullanıcı tarafından iptal edildi.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      proc.stdout.on('data', (chunk) => {
        const lines = chunk.toString().split(/\r?\n/);
        for (const line of lines) {
          const parsedProgress = parseYtDlpProgressLine(line);
          if (parsedProgress) {
            onProgress?.(
              Math.min(85, Math.round(parsedProgress.percent * 0.8 + 10)),
              'yt-dlp indiriyor...',
              {
                downloadedBytes: parsedProgress.downloadedBytes,
                totalBytes: parsedProgress.totalBytes,
                speedBytesPerSec: parsedProgress.speedBytesPerSec,
              }
            );
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      proc.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      proc.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else reject(new Error(`yt-dlp hata kodu (${code}): ${stderr.slice(0, 400)}`));
      });
    });

    onProgress?.(90, 'Üstveri ve yorumlar normalleştiriliyor...');

    const entries = await fs.readdir(tempWorkDir);
    const infoFile = entries.find((e) => e.endsWith('.info.json'));
    if (!infoFile) {
      throw new Error('yt-dlp metadata.info.json dosyasını üretmedi.');
    }

    const rawInfoStr = await fs.readFile(path.join(tempWorkDir, infoFile), 'utf8');
    const rawInfo = JSON.parse(rawInfoStr) as Record<string, unknown>;
    const parsed = parseYtDlpInfoJson(rawInfo, {
      includeReplies: options.includeReplies,
      commentLimit: options.commentLimit,
    });

    if (options.downloadComments && parsed.comments.length === 0) {
      warnings.push('Bu video için yorumlar kapalı olabilir veya yt-dlp yorum döndürmedi.');
    }

    const extraFiles: StoredFilePayload[] = [
      { relativePath: 'metadata.info.json', data: rawInfoStr, mimeType: 'application/json' },
      { relativePath: 'description.txt', data: parsed.description, mimeType: 'text/plain' },
      {
        relativePath: 'comments/comments.json',
        data: JSON.stringify(parsed.comments, null, 2),
        mimeType: 'application/json',
      },
    ];

    let entrypoint = 'metadata.info.json';
    let totalSize = Buffer.byteLength(rawInfoStr, 'utf8') + Buffer.byteLength(parsed.description, 'utf8');

    for (const fileName of entries) {
      if (fileName === infoFile) continue;
      const fullPath = path.join(tempWorkDir, fileName);
      const stat = await fs.stat(fullPath);
      if (!stat.isFile()) continue;

      const buf = await fs.readFile(fullPath);
      totalSize += buf.byteLength;

      if (fileName.endsWith('.vtt') || fileName.endsWith('.srt')) {
        extraFiles.push({
          relativePath: `subtitles/${fileName}`,
          data: buf,
          mimeType: 'text/plain',
        });
      } else if (/\.(jpg|jpeg|png|webp)$/i.test(fileName)) {
        extraFiles.push({
          relativePath: `thumbnail${path.extname(fileName)}`,
          data: buf,
          mimeType: 'image/jpeg',
        });
      } else if (/\.(mp4|mkv|webm|mp3|m4a|opus)$/i.test(fileName)) {
        const targetMediaName = options.mode === 'audio' ? `audio${path.extname(fileName)}` : `video${path.extname(fileName)}`;
        entrypoint = targetMediaName;
        extraFiles.push({
          relativePath: targetMediaName,
          data: buf,
          mimeType: options.mode === 'audio' ? 'audio/mpeg' : 'video/mp4',
        });
      }
    }

    const commentsText = parsed.comments
      .map((c) => `${c.author}: ${c.text}`)
      .join('\n');

    const now = new Date().toISOString();
    const itemId = `yt_${parsed.videoId}`;
    const primarySha = DesktopFileStorageService.calculateSha256(
      extraFiles.find((f) => f.relativePath === entrypoint)?.data || rawInfoStr
    );

    const item: ArchiveItem = {
      id: itemId,
      title: parsed.title,
      category: 'media',
      subCategory: 'video',
      summary: `${parsed.channelName}${parsed.uploadDate ? ` · ${parsed.uploadDate}` : ''} · ${parsed.comments.length} yorum arşivlendi`,
      source: {
        sourceType: 'url',
        originalUrl: parsed.originalUrl,
        domain: 'youtube.com',
        author: parsed.channelName,
        importedAt: now,
      },
      content: {
        entrypoint,
        rawText: `${parsed.title}\n${parsed.channelName}\n${parsed.description}`,
        sizeBytes: totalSize,
        sha256: primarySha,
      },
      metadata: {
        tags: Array.from(new Set(['youtube', ...parsed.tags.slice(0, 8), ...(options.tags || [])])),
        isFavorite: false,
        notes: `Video ID: ${parsed.videoId}${parsed.durationSeconds ? ` · Süre: ${parsed.durationSeconds}s` : ''} · Yorumlar: ${parsed.comments.length}`,
      },
      relations: [],
      createdAt: now,
      updatedAt: now,
    };

    const saved = await storage.saveItem(item, extraFiles, commentsText);
    onProgress?.(100, 'Tamamlandı');
    return { item: saved, warnings };
  } finally {
    if (fsSync.existsSync(tempWorkDir)) {
      await fs.rm(tempWorkDir, { recursive: true, force: true });
    }
  }
}
