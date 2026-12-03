/**
 * Which vault paths sync and which remote paths are safe to write. Pure.
 */

/**
 * Written to `.git/info/exclude`, so the rules apply on this device only and are never committed.
 * Layout files change on every click and would conflict between devices; trash and caches are
 * device-local; the temp-file pattern matches the Electron shell's atomic writes.
 */
export const BUILTIN_IGNORES = [
  '.tessera/workspace*.json',
  '.obsidian/workspace*.json',
  '.tessera/cache/',
  '.obsidian/cache/',
  '.trash/',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.*.tessera-tmp-*',
  '*.tessera-rename-*',
  '.sync-tmp-*',
  '.Trashes/',
  '.Spotlight-V100/',
  '.fseventsd/',
  '.stfolder/',
  '.stversions/',
  '.*.icloud',
];

/** Limits on what a remote may ask this device to write. */
export const LIMITS = {
  /** Files written or deleted by one integration. */
  maxChangedFiles: 100_000,
  /** One blob. Larger files belong in Git LFS, which this client does not speak. */
  maxFileBytes: 100 * 1024 * 1024,
  maxPathLength: 1024,
  maxSegmentLength: 255,
};

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Why a path from the remote must not be written, or null when it is acceptable. Paths are checked
 * as given: normalizing first would silently turn `a/../../x` into something harmless-looking.
 */
export function unsafeRemotePath(path: string): string | null {
  if (!path) return 'empty path';
  if (path.length > LIMITS.maxPathLength) return 'path too long';
  if (CONTROL.test(path)) return 'control character in path';
  if (path.includes('\\')) return 'backslash in path';
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return 'absolute path';
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return 'empty, "." or ".." segment';
    if (seg.length > LIMITS.maxSegmentLength) return 'file name too long';
    // Windows and macOS treat ".git " and ".GIT" as ".git"; NTFS also maps "git~1".
    const lower = seg.toLowerCase().replace(/[. ]+$/, '');
    if (lower === '.git' || lower === 'git~1') return 'path inside a .git folder';
  }
  return null;
}

/** Text-file heuristic used to pick between a line merge and keeping both copies. */
export function isBinary(data: Uint8Array): boolean {
  const n = Math.min(data.length, 8000);
  for (let i = 0; i < n; i++) if (data[i] === 0) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return false;
  } catch {
    return true;
  }
}

const TEXT_EXTS = new Set(['md', 'markdown', 'txt', 'canvas', 'base', 'json', 'css', 'js', 'ts', 'yaml', 'yml', 'csv', 'tsv', 'html', 'svg', 'xml', 'tex', 'bib', 'org']);

/** Extensions merged line by line when both sides are valid UTF-8. Others keep both copies on conflict. */
export function isMergeableText(path: string): boolean {
  const i = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  return i > slash + 1 && TEXT_EXTS.has(path.slice(i + 1).toLowerCase());
}

/**
 * `Note (conflict from Phone 2026-12-03 1405).md` next to `Note.md`. Colons are avoided because
 * they are illegal on Windows and shown as slashes in the macOS Finder.
 */
export function conflictPath(path: string, device: string, when: Date, exists: (p: string) => boolean): string {
  const slash = path.lastIndexOf('/');
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stemPart = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}${pad(when.getMinutes())}`;
  const who = device.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || 'another device';
  const base = `${dir}${stemPart} (conflict from ${who} ${stamp})`;
  let candidate = `${base}${ext}`;
  for (let i = 2; exists(candidate); i++) candidate = `${base} ${i}${ext}`;
  return candidate;
}

/** Matches the names `conflictPath` produces. */
export function isConflictCopy(path: string): boolean {
  return / \(conflict from .+ \d{4}-\d{2}-\d{2} \d{4}\)( \d+)?(\.[^/]*)?$/.test(path);
}
