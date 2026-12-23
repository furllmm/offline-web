/**
 * Safe Archive Inspection & Extraction Helpers (ZIP & POSIX TAR/TAR.GZ)
 * Protects against path traversal, symlinks/hardlinks, special device files,
 * decompression bombs, excessive file counts, deep nesting, and reserved Windows names.
 */

import zlib from 'node:zlib';
import { SecurityViolationError } from '../security';

export const ARCHIVE_LIMITS = {
  maxEntries: 2000,
  maxSingleFileBytes: 50 * 1024 * 1024,
  maxTotalUncompressedBytes: 200 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxNestingDepth: 10,
};

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

export function validateArchiveEntryPath(rawEntry: string, maxDepth = ARCHIVE_LIMITS.maxNestingDepth): string {
  if (!rawEntry || rawEntry.includes('\0') || /[\u0001-\u001F]/.test(rawEntry)) {
    throw new SecurityViolationError('ARCHIVE_PATH', `Control characters or empty entry: ${rawEntry}`);
  }
  const normalized = rawEntry.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new SecurityViolationError('ZIP_SLIP', `Absolute archive path rejected: ${rawEntry}`);
  }
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) {
    throw new SecurityViolationError('ZIP_SLIP', `Empty archive entry path: ${rawEntry}`);
  }
  if (parts.length > maxDepth) {
    throw new SecurityViolationError(
      'ARCHIVE_DEPTH',
      `Archive nesting depth exceeds ${maxDepth}: ${rawEntry}`
    );
  }
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new SecurityViolationError('ZIP_SLIP', `Relative traversal segment rejected: ${rawEntry}`);
    }
    if (part.endsWith('.') || part.endsWith(' ')) {
      throw new SecurityViolationError('ARCHIVE_PATH', `Trailing dot/space rejected: ${rawEntry}`);
    }
    const baseStem = part.split('.')[0].toUpperCase();
    if (WINDOWS_RESERVED_NAMES.has(baseStem)) {
      throw new SecurityViolationError('ARCHIVE_PATH', `Reserved Windows filename rejected: ${rawEntry}`);
    }
  }
  return parts.join('/');
}

/**
 * Inspects raw ZIP Central Directory headers before extraction to reject Unix symlinks,
 * FIFOs, device nodes, and excessive entry counts.
 */
export function inspectZipCentralDirectory(zipBuffer: Buffer): {
  entryCount: number;
  uncompressedTotalHint: number;
} {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail
  const minEocdOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minEocdOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    return { entryCount: 0, uncompressedTotalHint: 0 };
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);

  if (totalEntries > ARCHIVE_LIMITS.maxEntries) {
    throw new SecurityViolationError(
      'ARCHIVE_BOMB',
      `ZIP exceeds max entry count (${totalEntries} > ${ARCHIVE_LIMITS.maxEntries})`
    );
  }

  let cursor = cdOffset;
  const cdEnd = Math.min(zipBuffer.length, cdOffset + cdSize);
  let uncompressedTotalHint = 0;

  for (let i = 0; i < totalEntries && cursor + 46 <= cdEnd; i++) {
    const sig = zipBuffer.readUInt32LE(cursor);
    if (sig !== 0x02014b50) break;

    const versionMadeBy = zipBuffer.readUInt16LE(cursor + 4);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const fileNameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttrs = zipBuffer.readUInt32LE(cursor + 38);

    const nameEnd = cursor + 46 + fileNameLen;
    const entryName =
      nameEnd <= zipBuffer.length ? zipBuffer.toString('utf8', cursor + 46, nameEnd) : '<unknown>';

    // Check Unix file mode bits when created by Unix/macOS (host OS == 3 or 19)
    const hostOs = (versionMadeBy >>> 8) & 0xff;
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if ((hostOs === 3 || hostOs === 19 || unixMode !== 0) && unixMode !== 0) {
      if (unixMode === 0o120000) {
        throw new SecurityViolationError(
          'ARCHIVE_SYMLINK',
          `ZIP symlink entry rejected: ${entryName}`
        );
      }
      if (unixMode !== 0o100000 && unixMode !== 0o040000) {
        throw new SecurityViolationError(
          'ARCHIVE_SPECIAL_FILE',
          `Unsupported special file type in ZIP: ${entryName}`
        );
      }
    }

    if (uncompressedSize > ARCHIVE_LIMITS.maxSingleFileBytes) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        `ZIP entry ${entryName} reports size ${uncompressedSize} exceeding 50 MB limit`
      );
    }
    uncompressedTotalHint += uncompressedSize;
    if (uncompressedTotalHint > ARCHIVE_LIMITS.maxTotalUncompressedBytes) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        'ZIP total uncompressed size exceeds 200 MB limit'
      );
    }

    cursor += 46 + fileNameLen + extraLen + commentLen;
  }

  return { entryCount: totalEntries, uncompressedTotalHint };
}

export interface SafeTarEntry {
  path: string;
  data: Buffer;
}

function readTarString(header: Buffer, start: number, length: number): string {
  const slice = header.subarray(start, start + length);
  const zeroIdx = slice.indexOf(0);
  return slice.subarray(0, zeroIdx === -1 ? length : zeroIdx).toString('utf8').trim();
}

function readTarOctal(header: Buffer, start: number, length: number): number {
  const str = readTarString(header, start, length).replace(/\s+/g, '');
  if (!str) return 0;
  const parsed = parseInt(str, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new SecurityViolationError('ARCHIVE_CORRUPT', `Invalid TAR octal field: ${str}`);
  }
  return parsed;
}

/**
 * Safely extracts POSIX ustar TAR or gzipped TAR (.tar.gz / .tgz) buffers in memory.
 * Strictly blocks symlinks, hardlinks, device nodes, FIFOs, traversal, and bombs.
 */
export function safeExtractTarArchive(
  rawBuffer: Buffer,
  isGzipped: boolean
): { entries: SafeTarEntry[]; totalUncompressedBytes: number } {
  const compressedSize = rawBuffer.byteLength;
  let tarBuffer = rawBuffer;
  if (isGzipped) {
    try {
      tarBuffer = zlib.gunzipSync(rawBuffer, {
        maxOutputLength: ARCHIVE_LIMITS.maxTotalUncompressedBytes,
      });
    } catch (err) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        `GZIP decompression failed or exceeded 200 MB limit: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (
      compressedSize > 0 &&
      tarBuffer.byteLength / compressedSize > ARCHIVE_LIMITS.maxCompressionRatio &&
      tarBuffer.byteLength > 10 * 1024 * 1024
    ) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        'Suspicious gzip compression ratio (>100:1) detected'
      );
    }
  }

  const entries: SafeTarEntry[] = [];
  let offset = 0;
  let totalUncompressedBytes = 0;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    // Two zero blocks mark end-of-archive
    if (header.every((b) => b === 0)) {
      break;
    }

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const size = readTarOctal(header, 124, 12);
    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);

    offset += 512;

    if (typeFlag === '1' || typeFlag === '2') {
      throw new SecurityViolationError(
        'ARCHIVE_SYMLINK',
        `TAR symlink/hardlink entry rejected: ${fullName}`
      );
    }
    if (typeFlag === '3' || typeFlag === '4' || typeFlag === '6') {
      throw new SecurityViolationError(
        'ARCHIVE_SPECIAL_FILE',
        `TAR special device/FIFO entry rejected: ${fullName}`
      );
    }
    if (typeFlag === '5') {
      // Directory entry
      if (fullName && fullName !== './' && fullName !== '.') {
        validateArchiveEntryPath(fullName);
      }
      offset += Math.ceil(size / 512) * 512;
      continue;
    }
    // Skip PAX extended metadata headers cleanly without writing files
    if (typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L') {
      offset += Math.ceil(size / 512) * 512;
      continue;
    }

    if (size > ARCHIVE_LIMITS.maxSingleFileBytes) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        `TAR entry ${fullName} exceeds 50 MB single-file limit`
      );
    }
    if (offset + size > tarBuffer.length) {
      throw new SecurityViolationError('ARCHIVE_CORRUPT', `Truncated TAR entry: ${fullName}`);
    }

    const safeRel = validateArchiveEntryPath(fullName);
    totalUncompressedBytes += size;
    if (totalUncompressedBytes > ARCHIVE_LIMITS.maxTotalUncompressedBytes) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        'TAR total uncompressed size exceeds 200 MB limit'
      );
    }
    if (entries.length >= ARCHIVE_LIMITS.maxEntries) {
      throw new SecurityViolationError(
        'ARCHIVE_BOMB',
        `TAR exceeds max entry count (${ARCHIVE_LIMITS.maxEntries})`
      );
    }

    entries.push({
      path: safeRel,
      data: Buffer.from(tarBuffer.subarray(offset, offset + size)),
    });

    offset += Math.ceil(size / 512) * 512;
  }

  return { entries, totalUncompressedBytes };
}
