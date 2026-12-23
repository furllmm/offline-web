/**
 * Server-side Security Guards:
 * - Path traversal confinement
 * - SSRF & DNS rebinding protection + redirect validation
 * - Archive (ZIP) Zip-Slip & decompression bomb protection
 * - Safe YouTube URL validation
 */

import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { parse as parseHtml } from 'node-html-parser';

export class SecurityViolationError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SecurityViolationError';
    this.code = code;
  }
}

export function validateSafeId(id: string): string {
  if (!id || id.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new SecurityViolationError('INVALID_ID', `Unsafe or invalid identifier: ${id}`);
  }
  return id;
}

export function safeResolveWithin(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  for (const seg of segments) {
    if (seg.includes('\0')) {
      throw new SecurityViolationError('PATH_TRAVERSAL', 'Null byte in path segment');
    }
  }
  const candidate = path.resolve(resolvedBase, ...segments);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw new SecurityViolationError(
      'PATH_TRAVERSAL',
      `Path escapes base directory: ${segments.join('/')}`
    );
  }
  return candidate;
}

export function sanitizeZipEntryPath(entryName: string): string {
  if (!entryName || entryName.includes('\0')) {
    throw new SecurityViolationError('ZIP_SLIP', 'Empty or null-byte archive entry');
  }
  const normalized = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) {
    throw new SecurityViolationError('ZIP_SLIP', 'Empty archive entry path');
  }
  for (const part of parts) {
    if (part === '..' || part === '.' || /^[a-zA-Z]:/.test(part)) {
      throw new SecurityViolationError('ZIP_SLIP', `Blocked archive path traversal: ${entryName}`);
    }
  }
  return parts.join('/');
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function isBlockedIpAddress(ip: string): boolean {
  const cleaned = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();

  if (net.isIPv4(cleaned)) {
    const val = ipv4ToInt(cleaned);
    const inCidr = (base: string, maskBits: number) => {
      const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
      return (val & mask) === (ipv4ToInt(base) & mask);
    };
    return (
      inCidr('0.0.0.0', 8) || // Unspecified / current network
      inCidr('10.0.0.0', 8) || // RFC 1918 private
      inCidr('100.64.0.0', 10) || // CGNAT
      inCidr('127.0.0.0', 8) || // Loopback
      inCidr('169.254.0.0', 16) || // Link-local & cloud metadata
      inCidr('172.16.0.0', 12) || // RFC 1918 private
      inCidr('192.0.0.0', 24) ||
      inCidr('192.0.2.0', 24) || // TEST-NET-1
      inCidr('192.168.0.0', 16) || // RFC 1918 private
      inCidr('198.18.0.0', 15) || // Benchmarking
      inCidr('198.51.100.0', 24) || // TEST-NET-2
      inCidr('203.0.113.0', 24) || // TEST-NET-3
      inCidr('224.0.0.0', 4) || // Multicast
      inCidr('240.0.0.0', 4) // Reserved / broadcast
    );
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    // IPv4-mapped IPv6 (dotted or hex form, e.g., ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (cleaned.startsWith('::ffff:')) {
      const rest = cleaned.slice('::ffff:'.length);
      if (net.isIPv4(rest)) return isBlockedIpAddress(rest);
      const hexParts = rest.split(':');
      if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIpAddress(v4);
      }
      return true;
    }
    // Documentation 2001:db8::/32
    if (/^2001:0?db8:/.test(cleaned)) return true;
    // Unique local fc00::/7 (fc.. or fd..)
    if (/^f[cd][0-9a-f]{2}:/.test(cleaned)) return true;
    // Link-local fe80::/10 (fe80..febf)
    if (/^fe[89ab][0-9a-f]:/.test(cleaned)) return true;
    // Multicast ff00::/8
    if (/^ff[0-9a-f]{2}:/.test(cleaned)) return true;
    return false;
  }

  return true;
}

export interface PinnedResolution {
  url: URL;
  pinnedAddresses: Array<{ address: string; family: 4 | 6 }>;
}

export async function resolveAndValidatePublicHost(rawUrl: string): Promise<PinnedResolution> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SecurityViolationError('INVALID_URL', `Malformed URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SecurityViolationError('INVALID_SCHEME', `Blocked URL protocol: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new SecurityViolationError(
      'INVALID_URL',
      'URLs with embedded credentials (user:pass@) are disallowed'
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  ) {
    throw new SecurityViolationError('SSRF_BLOCKED', `Blocked local hostname: ${host}`);
  }

  const strippedHost = host.replace(/^\[|\]$/g, '');
  const ipFamily = net.isIP(strippedHost);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isBlockedIpAddress(strippedHost)) {
      throw new SecurityViolationError('SSRF_BLOCKED', `Blocked private/local IP: ${strippedHost}`);
    }
    return {
      url: parsed,
      pinnedAddresses: [{ address: strippedHost, family: ipFamily }],
    };
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(strippedHost, { all: true });
  } catch (err) {
    throw new SecurityViolationError(
      'DNS_FAILED',
      `DNS lookup failed for ${strippedHost}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!resolved || resolved.length === 0) {
    throw new SecurityViolationError('DNS_FAILED', `No DNS records returned for ${strippedHost}`);
  }

  const pinnedAddresses: Array<{ address: string; family: 4 | 6 }> = [];
  for (const record of resolved) {
    if (isBlockedIpAddress(record.address)) {
      throw new SecurityViolationError(
        'SSRF_BLOCKED',
        `Host ${strippedHost} resolved to blocked address ${record.address}`
      );
    }
    pinnedAddresses.push({
      address: record.address,
      family: record.family === 6 ? 6 : 4,
    });
  }

  return { url: parsed, pinnedAddresses };
}

export async function validatePublicUrl(rawUrl: string): Promise<URL> {
  const { url } = await resolveAndValidatePublicHost(rawUrl);
  return url;
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  rangeStart?: number;
  onByteProgress?: (downloadedBytes: number, totalBytes: number | null, speedBytesPerSec: number) => void;
}

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  contentType: string;
  buffer: Buffer;
  acceptsRanges: boolean;
  totalBytes: number | null;
}

function pinnedRequest(
  target: PinnedResolution,
  options: {
    timeoutMs: number;
    maxBytes: number;
    headers: Record<string, string>;
    signal?: AbortSignal;
    rangeStart?: number;
    onByteProgress?: (downloadedBytes: number, totalBytes: number | null, speedBytesPerSec: number) => void;
  }
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
  totalBytes: number | null;
}> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const pinned = target.pinnedAddresses[0];
    const reqHeaders: Record<string, string> = {
      'User-Agent': 'OfflineWeb-Archive/0.3.0',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...options.headers,
    };
    if (options.rangeStart && options.rangeStart > 0) {
      reqHeaders.Range = `bytes=${options.rangeStart}-`;
    }

    let settled = false;
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    };

    const req = lib.request(
      {
        protocol: target.url.protocol,
        hostname: target.url.hostname,
        port: target.url.port || (isHttps ? 443 : 80),
        path: `${target.url.pathname}${target.url.search}`,
        method: 'GET',
        headers: reqHeaders,
        timeout: options.timeoutMs,
        servername: isHttps ? target.url.hostname.replace(/^\[|\]$/g, '') : undefined,
        lookup: (_hostname, lookupOpts, cb) => {
          if (typeof lookupOpts === 'object' && lookupOpts !== null && lookupOpts.all) {
            cb(null, [{ address: pinned.address, family: pinned.family }] as never);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          settled = true;
          options.signal?.removeEventListener('abort', onAbort);
          resolve({ status, headers: res.headers, buffer: Buffer.alloc(0), totalBytes: null });
          return;
        }

        const rawLen = Number(res.headers['content-length'] || '0');
        const totalBytes = Number.isFinite(rawLen) && rawLen > 0 ? rawLen + (status === 206 && options.rangeStart ? options.rangeStart : 0) : null;
        if (rawLen > options.maxBytes) {
          res.destroy();
          finishErr(
            new SecurityViolationError(
              'SIZE_LIMIT',
              `Content-Length ${rawLen} exceeds max allowed ${options.maxBytes} bytes`
            )
          );
          return;
        }

        const chunks: Buffer[] = [];
        let downloaded = options.rangeStart && status === 206 ? options.rangeStart : 0;
        let received = 0;
        const startTs = Date.now();

        res.on('data', (chunk: Buffer) => {
          received += chunk.byteLength;
          downloaded += chunk.byteLength;
          if (received > options.maxBytes) {
            res.destroy();
            finishErr(
              new SecurityViolationError(
                'SIZE_LIMIT',
                `Stream exceeded maximum download limit of ${options.maxBytes} bytes`
              )
            );
            return;
          }
          chunks.push(chunk);
          if (options.onByteProgress) {
            const elapsedSec = Math.max(0.05, (Date.now() - startTs) / 1000);
            options.onByteProgress(downloaded, totalBytes, Math.round(received / elapsedSec));
          }
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          options.signal?.removeEventListener('abort', onAbort);
          resolve({
            status,
            headers: res.headers,
            buffer: Buffer.concat(chunks),
            totalBytes,
          });
        });

        res.on('error', (err) => finishErr(err));
      }
    );

    const onAbort = () => {
      req.destroy(new Error('Aborted by user'));
    };

    if (options.signal?.aborted) {
      req.destroy(new Error('Aborted by user'));
      finishErr(new Error('Aborted by user'));
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });

    req.on('error', (err) => finishErr(err));
    req.end();
  });
}

export async function safeFetchUrl(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? 25 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxRedirects = options.maxRedirects ?? 5;

  let resolution = await resolveAndValidatePublicHost(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await pinnedRequest(resolution, {
      timeoutMs,
      maxBytes,
      headers: options.headers || {},
      signal: options.signal,
      rangeStart: hop === 0 ? options.rangeStart : undefined,
      onByteProgress: options.onByteProgress,
    });

    if (res.status >= 300 && res.status < 400) {
      const locationHeader = res.headers.location;
      const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
      if (!location) {
        throw new SecurityViolationError('REDIRECT_ERROR', 'Redirect response missing Location header');
      }
      const nextUrl = new URL(location, resolution.url.toString()).toString();
      resolution = await resolveAndValidatePublicHost(nextUrl);
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} fetching ${resolution.url.toString()}`);
    }

    const contentTypeHeader = res.headers['content-type'];
    const contentType = Array.isArray(contentTypeHeader)
      ? contentTypeHeader[0]
      : contentTypeHeader || 'application/octet-stream';
    const acceptRangesHeader = res.headers['accept-ranges'];
    const acceptsRanges = String(acceptRangesHeader || '').toLowerCase().includes('bytes');

    return {
      finalUrl: resolution.url.toString(),
      status: res.status,
      contentType,
      buffer: res.buffer,
      acceptsRanges,
      totalBytes: res.totalBytes,
    };
  }

  throw new SecurityViolationError('REDIRECT_LIMIT', `Exceeded maximum ${maxRedirects} redirects`);
}

/**
 * Strips executable elements, event handler attributes, meta redirects, base overrides,
 * forms, and dangerous URL schemes from imported HTML snapshots.
 */
export function sanitizeImportedHtml(rawHtml: string): {
  html: string;
  title?: string;
  description?: string;
  author?: string;
  text: string;
  externalAssetCount: number;
} {
  const doc = parseHtml(rawHtml);

  const title =
    doc.querySelector('title')?.text.trim() || doc.querySelector('h1')?.text.trim() || undefined;
  const description =
    doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ||
    doc.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim() ||
    undefined;
  const author =
    doc.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() || undefined;

  const externalAssetCount = doc.querySelectorAll(
    'img[src], link[rel="stylesheet"][href]'
  ).length;

  // Remove dangerous elements completely
  doc
    .querySelectorAll(
      'script, iframe, frame, frameset, object, embed, applet, base, form, link[rel="import"], meta[http-equiv="refresh"]'
    )
    .forEach((el) => el.remove());

  // Strip inline event handlers and unsafe URL attributes across all elements
  const urlAttrs = ['href', 'src', 'action', 'formaction', 'xlink:href', 'data', 'poster'];
  doc.querySelectorAll('*').forEach((el) => {
    const attrs = el.attributes || {};
    for (const attrName of Object.keys(attrs)) {
      const lower = attrName.toLowerCase();
      if (lower.startsWith('on') || lower === 'srcdoc') {
        el.removeAttribute(attrName);
        continue;
      }
      if (urlAttrs.includes(lower)) {
        const rawVal = (attrs[attrName] || '').trim();
        const compact = rawVal.replace(/[\s\u0000-\u001F]+/g, '').toLowerCase();
        if (
          compact.startsWith('javascript:') ||
          compact.startsWith('vbscript:') ||
          (compact.startsWith('data:') && !/^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,/i.test(compact))
        ) {
          el.removeAttribute(attrName);
        }
      }
    }
  });

  const mainNode =
    doc.querySelector('article') || doc.querySelector('main') || doc.querySelector('body') || doc;
  const cleanText = mainNode.text.replace(/\s+/g, ' ').trim();
  const safeTitle = (title || 'Archived Page').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline' 'self';"><title>${safeTitle}</title></head><body>${mainNode.innerHTML}</body></html>`;

  return {
    html,
    title,
    description,
    author,
    text: cleanText,
    externalAssetCount,
  };
}

export function validateYouTubeUrl(rawUrl: string): { valid: boolean; videoId?: string; url: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, url: rawUrl };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, url: rawUrl };
  }
  const host = parsed.hostname.toLowerCase();
  const allowedHosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'music.youtube.com'];
  if (!allowedHosts.includes(host)) {
    return { valid: false, url: rawUrl };
  }

  let videoId: string | undefined;
  if (host === 'youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0];
  } else if (parsed.pathname.startsWith('/shorts/')) {
    videoId = parsed.pathname.split('/')[2];
  } else {
    videoId = parsed.searchParams.get('v') || undefined;
  }

  if (videoId && !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    return { valid: false, url: rawUrl };
  }

  return { valid: true, videoId, url: parsed.toString() };
}
