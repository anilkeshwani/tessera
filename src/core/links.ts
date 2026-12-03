import type { FileCache, HeadingRef, Pos } from './metadata/types';
import { basename, dirname, isMarkdown, relativePath, stripExt } from './path';

/** Splits "Note#Heading" into `{ path: "Note", subpath: "#Heading" }`. */
export function parseLinktext(linktext: string): { path: string; subpath: string } {
  const i = linktext.indexOf('#');
  if (i < 0) return { path: linktext.trim(), subpath: '' };
  return { path: linktext.slice(0, i).trim(), subpath: linktext.slice(i) };
}

export interface SubpathTarget {
  type: 'heading' | 'block';
  /** Range of the heading's whole section (up to the next heading of the same or higher level) or of the block. */
  pos: Pos;
}

/**
 * Heading text as it may appear inside a link: characters that end or break a link target
 * (`# | ^ : %% [ ] \`) become spaces, then runs of spaces collapse.
 */
export function stripHeadingForLink(heading: string): string {
  return heading.replace(/%%|[#|^:[\]\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Key used to compare a heading with a link subpath: lowercase, punctuation and symbols dropped,
 * whitespace collapsed. So "Setup: step 1" matches both "#Setup step 1" and "#setup: Step 1".
 */
export function headingKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function documentEnd(cache: FileCache): number {
  let end = cache.frontmatterPos?.end ?? 0;
  for (const s of cache.sections) if (s.pos.end > end) end = s.pos.end;
  for (const h of cache.headings) if (h.pos.end > end) end = h.pos.end;
  return end;
}

/** Range of a heading's section: the heading line through the last block before the next heading at the same or a higher level. */
export function headingSectionPos(cache: FileCache, index: number): Pos {
  const h = cache.headings[index];
  let limit = Infinity;
  for (let i = index + 1; i < cache.headings.length; i++) {
    if (cache.headings[i].level <= h.level) {
      limit = cache.headings[i].pos.start;
      break;
    }
  }
  let end = h.pos.end;
  if (limit === Infinity) end = Math.max(end, documentEnd(cache));
  else for (const s of cache.sections) if (s.pos.end < limit && s.pos.end > end) end = s.pos.end;
  return { start: h.pos.start, end, line: h.pos.line };
}

/** Locates "#Heading", "#H1#H2" or "#^blockid" inside a file's cache. Null when not found. */
export function resolveSubpath(cache: FileCache, subpath: string): SubpathTarget | null {
  const sub = subpath.startsWith('#') ? subpath.slice(1) : subpath;
  if (!sub) return null;
  if (sub.startsWith('^')) {
    const id = sub.slice(1).trim();
    const direct = cache.blocks[id];
    if (direct) return { type: 'block', pos: direct.pos };
    const lower = id.toLowerCase();
    for (const [key, ref] of Object.entries(cache.blocks)) if (key.toLowerCase() === lower) return { type: 'block', pos: ref.pos };
    return null;
  }
  const parts = sub.split('#').map(headingKey).filter(Boolean);
  if (!parts.length) return null;
  const hs: HeadingRef[] = cache.headings;
  let from = 0;
  let to = hs.length;
  let found = -1;
  for (const part of parts) {
    found = -1;
    for (let i = from; i < to; i++) {
      if (headingKey(hs[i].heading) === part) {
        found = i;
        break;
      }
    }
    if (found < 0) return null;
    from = found + 1;
    to = hs.length;
    for (let i = found + 1; i < hs.length; i++) {
      if (hs[i].level <= hs[found].level) {
        to = i;
        break;
      }
    }
  }
  return { type: 'heading', pos: headingSectionPos(cache, found) };
}

/** Encodes a path for a Markdown link destination. Only characters that break the destination are escaped. */
export function encodeMarkdownLinkPath(path: string): string {
  return path.replace(/%/g, '%25').replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

export interface LinkFormat {
  useWikilinks: boolean;
  newLinkFormat: 'shortest' | 'relative' | 'absolute';
}

/**
 * The target path written into a new link. `unique` says whether the target's link name
 * (stem for notes, full name otherwise) belongs to only one file in the vault.
 */
export function linkpathFor(targetPath: string, sourcePath: string, format: LinkFormat['newLinkFormat'], unique: boolean, keepMdExt: boolean): string {
  let p: string;
  if (format === 'shortest') p = unique ? basename(targetPath) : targetPath;
  else if (format === 'relative') p = relativePath(dirname(sourcePath), targetPath);
  else p = targetPath;
  return !keepMdExt && isMarkdown(targetPath) ? stripExt(p) : p;
}

/** Builds link text from settings. Markdown links keep ".md" and encode spaces; wikilinks omit ".md". */
export function formatLink(
  targetPath: string,
  sourcePath: string,
  settings: LinkFormat,
  unique: boolean,
  subpath = '',
  alias?: string,
): string {
  if (subpath && !subpath.startsWith('#')) subpath = '#' + subpath;
  if (settings.useWikilinks) {
    const lp = linkpathFor(targetPath, sourcePath, settings.newLinkFormat, unique, false);
    return `[[${lp}${subpath}${alias ? '|' + alias : ''}]]`;
  }
  const lp = linkpathFor(targetPath, sourcePath, settings.newLinkFormat, unique, true);
  const text = alias ?? (isMarkdown(targetPath) ? stripExt(basename(targetPath)) : basename(targetPath));
  return `[${text}](${encodeMarkdownLinkPath(lp)}${encodeMarkdownLinkPath(subpath)})`;
}

/**
 * Offsets of the target path (without subpath or alias) inside a link's `original` text, plus how it is
 * written, so a rename can replace only that span.
 */
export function linkPathSpan(original: string, markdown: boolean): { start: number; end: number; angle: boolean } | null {
  if (!markdown) {
    const open = original.indexOf('[[');
    if (open < 0) return null;
    const start = open + 2;
    let end = start;
    while (end < original.length && original[end] !== '#' && original[end] !== '|' && original[end] !== ']') end++;
    if ((original[end] === '|' || original[end] === '#') && original[end - 1] === '\\') end--;
    return { start, end, angle: false };
  }
  let depth = 0;
  let i = original.indexOf('[');
  for (; i < original.length; i++) {
    const c = original[i];
    if (c === '\\') i++;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) break;
  }
  if (original[i + 1] !== '(') return null;
  let start = i + 2;
  while (original[start] === ' ') start++;
  if (original[start] === '<') {
    const close = original.indexOf('>', start);
    if (close < 0) return null;
    const hash = original.indexOf('#', start);
    return { start: start + 1, end: hash > start && hash < close ? hash : close, angle: true };
  }
  let end = start;
  let paren = 0;
  for (; end < original.length; end++) {
    const c = original[end];
    if (c === '\\') {
      end++;
      continue;
    }
    if (c === '#' || c === ' ' || c === '\t') break;
    if (c === '(') paren++;
    else if (c === ')' && paren-- === 0) break;
  }
  return { start, end, angle: false };
}
