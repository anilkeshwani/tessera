/** Vault paths are relative, use forward slashes and never start or end with a slash. The root folder is "". */

export function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/').normalize('NFC');
}

export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter(Boolean).join('/'));
}

export function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** File name with extension. */
export function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

/** Lowercase extension without the dot, or "" when there is none. */
export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
}

/** File name without its extension. */
export function stem(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? b : b.slice(0, i);
}

/** Path without its extension. */
export function stripExt(p: string): string {
  const e = extname(p);
  return e ? p.slice(0, p.length - e.length - 1) : p;
}

export function isInside(path: string, folder: string): boolean {
  return folder === '' || path === folder || path.startsWith(folder + '/');
}

/** Relative path from the folder `from` to the file `to`, as used in relative links. */
export function relativePath(from: string, to: string): string {
  const a = from ? from.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

const ILLEGAL = /[\\/:*?"<>|#^[\]]/g;
/** Replace characters that are unsafe in file names or that break wikilinks. */
export function sanitizeFileName(name: string): string {
  return name.replace(ILLEGAL, ' ').replace(/\s+/g, ' ').trim();
}

export const MARKDOWN_EXTS = new Set(['md', 'markdown']);
export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'avif']);
export const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'ogg', '3gp', 'flac', 'webm']);
export const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'mov', 'mkv']);
export const PDF_EXTS = new Set(['pdf']);

export function isMarkdown(p: string): boolean {
  return MARKDOWN_EXTS.has(extname(p));
}
