/**
 * Safe Game Asset URL Resolution & Validation
 * Rejects traversal, null bytes, drive letters, and absolute paths before constructing
 * either a desktop custom-scheme URL (owasset://) or a dev preview HTTP URL (/api/library-asset/).
 */

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const RESERVED_WINDOWS_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

export function validateGameItemId(itemId: string): string {
  const trimmed = itemId.trim();
  if (!SAFE_ID_RE.test(trimmed)) {
    throw new Error(`Invalid archive item ID for asset access: "${itemId}"`);
  }
  return trimmed;
}

export function validateGameAssetRelativePath(relativePath: string): string {
  if (!relativePath || relativePath.includes('\0')) {
    throw new Error('Asset relative path cannot be empty or contain null bytes.');
  }
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    relativePath.startsWith('/') ||
    relativePath.startsWith('\\') ||
    /^[A-Za-z]:/.test(normalized)
  ) {
    throw new Error(`Absolute asset path rejected: "${relativePath}"`);
  }

  const rawSegments = normalized.split('/').filter((seg) => seg.length > 0);
  if (rawSegments.length === 0) {
    throw new Error('Asset relative path resolved to an empty path.');
  }
  if (rawSegments.length > 16) {
    throw new Error(`Asset relative path exceeds maximum nesting depth: "${relativePath}"`);
  }

  for (const seg of rawSegments) {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new Error(`Malformed percent-encoding in asset path: "${relativePath}"`);
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      throw new Error(`Path traversal segment rejected in asset path: "${relativePath}"`);
    }
    if (decoded.endsWith('.') || decoded.endsWith(' ')) {
      throw new Error(`Trailing dot or space rejected in asset path: "${relativePath}"`);
    }
    const stem = decoded.split('.')[0].toUpperCase();
    if (RESERVED_WINDOWS_NAMES.has(stem)) {
      throw new Error(`Reserved Windows filename rejected in asset path: "${relativePath}"`);
    }
  }

  return rawSegments.map((s) => encodeURIComponent(decodeURIComponent(s))).join('/');
}

export function isWindowsNavigator(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /windows/i.test(navigator.userAgent || '');
}

/**
 * Constructs an isolated desktop custom-protocol URL (served by Rust `owasset` protocol handler).
 * Tauri 2 resolves custom schemes on Windows via `http://<scheme>.localhost` and on Linux/macOS via `<scheme>://localhost`.
 */
export function buildDesktopGameAssetUrl(
  itemId: string,
  relativePath: string,
  windowsPlatform: boolean = isWindowsNavigator()
): string {
  const safeId = validateGameItemId(itemId);
  const safeRel = validateGameAssetRelativePath(relativePath);
  const origin = windowsPlatform ? 'http://owasset.localhost' : 'owasset://localhost';
  return `${origin}/${encodeURIComponent(safeId)}/${safeRel}`;
}

export function buildDevServerGameAssetUrl(itemId: string, relativePath: string): string {
  const safeId = validateGameItemId(itemId);
  const safeRel = validateGameAssetRelativePath(relativePath);
  return `/api/library-asset/${encodeURIComponent(safeId)}/${safeRel}`;
}
