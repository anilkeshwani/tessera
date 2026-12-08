import path from 'node:path';

/** A `tessera://` or `obsidian://` link from the operating system, read far enough to pick its vault. */
export interface AppLink {
  scheme: 'tessera' | 'obsidian';
  /** First path segment in lower case: `open`, `new`, `daily`, `search`, `vault`. Empty for `obsidian:///abs/path`. */
  action: string;
  /** The `vault` parameter or the name in the `vault/<name>/…` shorthand: a vault name or a registry id. */
  vault: string | null;
  /** An absolute file path from `obsidian:///abs/path` or an `open` link's `path` parameter. */
  absPath: string | null;
  /** True when the link asks for its text to be read from the clipboard. */
  clipboard: boolean;
  /** True for an `open` link that names no note: it only brings the vault's window forward. */
  vaultOnly: boolean;
}

export interface LinkVault {
  id: string;
  name: string;
  /** Folder of a local vault. A remote vault has none. */
  path?: string;
  remote?: unknown;
}

const flag = (v: string | null) => v !== null && /^(?:|1|true|yes)$/i.test(v);

/** Returns null for another scheme or malformed percent encoding. The renderer validates everything else. */
export function parseAppLink(raw: string): AppLink | null {
  const m = /^(tessera|obsidian):\/\/([^?#]*)(?:\?([^#]*))?/i.exec(raw.trim());
  if (!m) return null;
  let segments: string[];
  try {
    segments = m[2].split('/').map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  const q = new URLSearchParams(m[3] ?? '');
  const scheme = m[1].toLowerCase() as AppLink['scheme'];
  const action = segments[0].toLowerCase();
  if (action === '') {
    const abs = segments.join('/');
    return abs.length > 1 ? { scheme, action, vault: null, absPath: abs, clipboard: false, vaultOnly: false } : null;
  }
  if (action === 'vault') return { scheme, action, vault: segments[1] || null, absPath: null, clipboard: false, vaultOnly: segments.length < 3 || !segments.slice(2).join('') };
  const path = q.get('path');
  return {
    scheme,
    action,
    vault: q.get('vault') || null,
    absPath: action === 'open' && path?.startsWith('/') ? path : null,
    // The window rejects a link with more path segments, so its clipboard is never read.
    clipboard: segments.length === 1 && (action === 'new' || action === 'daily') && flag(q.get('clipboard')),
    vaultOnly: action === 'open' && !q.get('file') && !path,
  };
}

export type VaultChoice =
  | { vault: LinkVault; /** Vault-relative file of an absolute path link. */ file: string | null }
  | { error: string };

/**
 * Picks the vault a link is for. A named vault matches a registry id, then a vault name. An absolute
 * path matches the local vault that contains it. A link that names neither goes to `fallbackId`, the
 * vault of the focused window or the one opened last.
 */
export function chooseVault(link: AppLink, vaults: LinkVault[], fallbackId: string | null, ignoreCase = false): VaultChoice {
  const named = (name: string): LinkVault | undefined => {
    const lower = name.toLowerCase();
    return vaults.find((v) => v.id === name) ?? vaults.find((v) => v.name === name) ?? vaults.find((v) => v.name.toLowerCase() === lower);
  };
  if (link.absPath !== null) {
    // Normalized so a `..` segment cannot name a file outside the vault it seems to be in.
    const abs = path.posix.normalize(link.absPath);
    // macOS file names ignore case by default, so `ignoreCase` compares that way there.
    const fold = (p: string) => (ignoreCase ? p.toLowerCase() : p);
    const roots = vaults.flatMap((v) => (v.path && !v.remote ? [{ v, root: v.path.replace(/\/+$/, '') }] : [])).filter((r) => r.root);
    const inside = roots.filter((r) => fold(abs).startsWith(`${fold(r.root)}/`)).sort((a, b) => b.root.length - a.root.length)[0];
    if (!inside) return { error: `No vault in Tessera contains "${abs}".` };
    if (link.vault !== null && named(link.vault)?.id !== inside.v.id) return { error: `"${abs}" is not in the vault "${link.vault}".` };
    return { vault: inside.v, file: abs.slice(inside.root.length + 1) };
  }
  if (link.vault !== null) {
    const found = named(link.vault);
    return found ? { vault: found, file: null } : { error: `Tessera has no vault named "${link.vault}".` };
  }
  const fallback = vaults.find((v) => v.id === fallbackId);
  return fallback ? { vault: fallback, file: null } : { error: 'Open a vault in Tessera first, then follow the link again.' };
}
