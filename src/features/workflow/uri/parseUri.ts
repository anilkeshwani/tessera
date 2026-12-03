export type UriAction =
  | { action: 'open'; vault?: string; file?: string; path?: string }
  | { action: 'new'; vault?: string; name: string; content: string; append: boolean }
  | { action: 'search'; vault?: string; query: string }
  | { action: 'daily'; vault?: string };

export const URI_SCHEME = 'tessera:';

const truthy = (v: string | null) => v !== null && /^(?:|1|true|yes)$/i.test(v);

/** Parses a `tessera://` link. Returns null for another scheme, an unknown action or missing required parameters. */
export function parseTesseraUri(url: string): UriAction | null {
  const m = /^tessera:\/\/([^/?#]*)\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(url.trim());
  if (!m) return null;
  const action = decodeURIComponent(m[1]).toLowerCase();
  const q = new URLSearchParams(m[2] ?? '');
  const vault = q.get('vault') || undefined;
  switch (action) {
    case 'open': {
      const file = q.get('file') || undefined;
      const path = q.get('path') || undefined;
      return file || path ? { action: 'open', vault, file, path } : null;
    }
    case 'new': {
      const name = q.get('name') ?? q.get('file') ?? '';
      if (!name.trim() && !q.get('content')) return null;
      return { action: 'new', vault, name: name.trim(), content: q.get('content') ?? '', append: truthy(q.get('append')) };
    }
    case 'search':
      return { action: 'search', vault, query: q.get('query') ?? '' };
    case 'daily':
      return { action: 'daily', vault };
    default:
      return null;
  }
}

/** `tessera://open` link for a vault file. The note extension is dropped like in a wikilink. */
export function buildOpenUri(vault: string, path: string): string {
  const file = path.replace(/\.md$/i, '');
  return `tessera://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`;
}
