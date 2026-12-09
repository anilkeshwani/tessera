/** What a link writes. `clipboard` asks for the clipboard's text in place of `content`, which then is only the fallback. */
export interface UriWrite {
  content: string;
  append: boolean;
  prepend?: boolean;
  overwrite?: boolean;
  silent?: boolean;
  clipboard?: boolean;
}

export type UriAction =
  | { action: 'open'; vault?: string; file?: string; path?: string }
  | ({ action: 'new'; vault?: string; name: string; folder?: string } & UriWrite)
  | { action: 'search'; vault?: string; query: string }
  /** Without `content` the link only opens today's note. */
  | ({ action: 'daily'; vault?: string } & Partial<UriWrite>);

export const URI_SCHEME = 'tessera:';

const truthy = (v: string | null) => v !== null && /^(?:|1|true|yes)$/i.test(v);

/**
 * A link parameter is untrusted: it must name a vault-relative path with no `..` segment,
 * no leading slash or drive letter, no backslash, no control character and no bidi override.
 */
export function isSafeVaultPath(p: string): boolean {
  if (!p || /[\u0000-\u001f\u007f-\u009f\\]/.test(p)) return false;
  // Bidi overrides and invisible characters would make the confirmation show a different path.
  // Zero-width (non-)joiners stay allowed: emoji and Persian or Indic names use them.
  if (/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(p)) return false;
  if (p.startsWith('/') || /^[a-z]:/i.test(p)) return false;
  return !p.split('/').some((s) => s === '..' || s === '.');
}

/**
 * Returns the parameter when it is a safe vault path, otherwise null. With `fragment`, the part
 * after `#` is not checked and a bare `#heading` is allowed.
 */
function safeParam(v: string | null, fragment = false): string | null | undefined {
  if (!v) return undefined;
  const hash = fragment ? v.indexOf('#') : -1;
  return isSafeVaultPath(hash < 0 ? v : v.slice(0, hash)) || (hash === 0 && v.length > 1) ? v : null;
}

/** True for a `tessera://` or `obsidian://` link that this module may handle. */
export function isAppUri(url: string): boolean {
  return /^(?:tessera|obsidian):\/\//i.test(url.trim());
}

/**
 * Parses a `tessera://` or `obsidian://` link. Returns null for another scheme, an unknown
 * action, missing required parameters or a parameter that would leave the vault.
 */
export function parseTesseraUri(url: string): UriAction | null {
  const m = /^(?:tessera|obsidian):\/\/([^?#]*?)\/?(?:\?([^#]*))?(?:#(.*))?$/i.exec(url.trim());
  if (!m) return null;
  let segments: string[];
  try {
    segments = m[1].split('/').map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  const action = segments[0].toLowerCase();
  const q = new URLSearchParams(m[2] ?? '');
  const vault = q.get('vault') || undefined;
  if (action === 'vault') {
    // Shorthand: obsidian://vault/<vault name>/<path inside the vault>
    const [, name, ...rest] = segments;
    const path = rest.join('/');
    if (!name || !isSafeVaultPath(path)) return null;
    return { action: 'open', vault: name, path };
  }
  if (segments.length > 1) return null;
  switch (action) {
    case 'open': {
      let file = safeParam(q.get('file'), true);
      const path = safeParam(q.get('path'));
      if (file === null || path === null) return null;
      if (file && m[3] && !file.includes('#')) file = `${file}#${decodeFragment(m[3])}`;
      return file || path ? { action: 'open', vault, file, path } : null;
    }
    case 'new': {
      const raw = q.get('file') ?? q.get('name') ?? '';
      const target = raw.trim().replace(/\/+$/, '');
      // Hidden folders such as .obsidian or .git hold app and tool state, never notes.
      if (target && (!isSafeVaultPath(target) || target.split('/').some((seg) => seg.startsWith('.')))) return null;
      const write = writeParams(q);
      if (!target && !write.content && !write.clipboard) return null;
      const slash = target.lastIndexOf('/');
      const folder = q.has('file') && slash > 0 ? target.slice(0, slash) : undefined;
      const name = q.has('file') ? target.slice(slash + 1) : target;
      if (!q.has('file') && name.includes('/')) return null;
      return {
        action: 'new',
        vault,
        name,
        ...(folder ? { folder } : {}),
        ...write,
      };
    }
    case 'search':
      return { action: 'search', vault, query: q.get('query') ?? '' };
    case 'daily': {
      const write = writeParams(q);
      return { action: 'daily', vault, ...(write.content || write.clipboard ? write : {}) };
    }
    default:
      return null;
  }
}

function writeParams(q: URLSearchParams): UriWrite {
  return {
    content: q.get('content') ?? '',
    append: truthy(q.get('append')),
    overwrite: truthy(q.get('overwrite')),
    silent: truthy(q.get('silent')),
    ...(truthy(q.get('prepend')) ? { prepend: true } : {}),
    ...(truthy(q.get('clipboard')) ? { clipboard: true } : {}),
  };
}

function decodeFragment(f: string): string {
  try {
    return decodeURIComponent(f);
  } catch {
    return f;
  }
}

/** `tessera://open` link for a vault file. The note extension is dropped like in a wikilink. */
export function buildOpenUri(vault: string, path: string): string {
  const file = path.replace(/\.md$/i, '');
  return `tessera://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`;
}
