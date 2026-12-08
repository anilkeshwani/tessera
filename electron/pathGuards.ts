import path from 'node:path';

/**
 * Resolves a vault-relative path against an absolute root and throws when the result escapes it.
 * Both separators count as separators, NUL bytes are rejected, and the root itself resolves for "".
 */
export function resolveInside(root: string, rel: string): string {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error('EINVAL: bad path');
  const base = path.resolve(root);
  const abs = path.resolve(base, ...rel.replace(/\\/g, '/').split('/').filter((s) => s !== ''));
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error(`EACCES: path escapes vault: ${rel}`);
  return abs;
}

/** Vault-relative POSIX path of `abs` inside `root` with the names as given (not normalized), or null when outside. */
export function diskRelativeInside(root: string, abs: string): string | null {
  const base = path.resolve(root);
  const target = path.resolve(abs);
  if (target === base) return '';
  if (!target.startsWith(base + path.sep)) return null;
  return target.slice(base.length + 1).split(path.sep).join('/');
}

/** Vault-relative POSIX path of `abs` inside `root` in NFC, or null when outside. */
export function relativeInside(root: string, abs: string): string | null {
  return diskRelativeInside(root, abs)?.normalize('NFC') ?? null;
}

export function isHiddenPath(rel: string): boolean {
  return rel.split('/').some((s) => s.startsWith('.'));
}

/** Only these schemes may leave the app through shell.openExternal. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export interface ByteRange {
  start: number;
  /** Inclusive. */
  end: number;
}

/**
 * Parses a single-range `Range: bytes=...` header for a file of `size` bytes.
 * Returns null for no header or a multi-range request (served whole), and "unsatisfiable" for a bad range.
 */
export function parseRange(header: string | null | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a, b] = m;
  if (a === '' && b === '') return 'unsatisfiable';
  let start: number;
  let end: number;
  if (a === '') {
    const suffix = Number(b);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/** Parses `tessera://open?vault=<id>&file=<path>`. Returns null for anything else. */
export function parseTesseraUrl(raw: string): { vault: string; file: string | null } | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'tessera:' || u.hostname !== 'open') return null;
    const vault = u.searchParams.get('vault');
    if (!vault) return null;
    return { vault, file: u.searchParams.get('file') };
  } catch {
    return null;
  }
}

/** Parses `vault://<id>/<path>` into an id and decoded relative path. */
export function parseVaultUrl(raw: string): { id: string; rel: string } | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'vault:' || !u.hostname) return null;
    return { id: u.hostname, rel: decodeURIComponent(u.pathname) };
  } catch {
    return null;
  }
}
