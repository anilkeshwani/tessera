import { encodeMarkdownLinkPath } from '@/core/links';

export type ConvertDirection = 'md-to-wiki' | 'wiki-to-md';

export interface ConvertOptions {
  direction: ConvertDirection;
  /** Maps a wikilink target (no subpath) to the vault path used in the Markdown link, e.g. "Folder/Note.md". Return null to keep the name as written. */
  resolve?: (linkpath: string) => string | null;
}

/** Ranges of text the converter must not touch: frontmatter, fenced code and inline code. */
function protectedRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  const fm = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (fm) out.push([0, fm[0].length]);
  const lines = text.split('\n');
  let pos = 0;
  let fence: { ch: string; len: number; start: number } | null = null;
  for (const line of lines) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = { ch: f[1][0], len: f[1].length, start: pos };
      else if (f[1][0] === fence.ch && f[1].length >= fence.len && /^ {0,3}[`~]+\s*$/.test(line.replace(/\r$/, ''))) {
        out.push([fence.start, pos + line.length]);
        fence = null;
      }
    }
    pos += line.length + 1;
  }
  if (fence) out.push([fence.start, text.length]);
  const inline = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
  for (let m = inline.exec(text); m; m = inline.exec(text)) {
    if (!out.some(([a, b]) => m!.index >= a && m!.index < b)) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|mailto:)/i;

function decodePath(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

function mdToWiki(s: string, hit: () => void): string {
  const re = /(!?)\[((?:[^\[\]\\]|\\.)*)\]\((<[^>\n]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/g;
  return s.replace(re, (all, bang: string, label: string, dest: string) => {
    let target = dest.startsWith('<') ? dest.slice(1, -1) : dest;
    if (!target || EXTERNAL.test(target)) return all;
    const hash = target.indexOf('#');
    const path = decodePath(hash < 0 ? target : target.slice(0, hash));
    const sub = hash < 0 ? '' : decodePath(target.slice(hash));
    if (!path) return all;
    const isNote = /\.md$/i.test(path);
    const lp = isNote ? path.slice(0, -3) : path;
    if (!isNote && !bang && !/\.[a-z0-9]+$/i.test(path)) return all;
    const unescapedLabel = label.replace(/\\(.)/g, '$1');
    const stemName = lp.slice(lp.lastIndexOf('/') + 1);
    const alias = unescapedLabel && unescapedLabel !== lp && unescapedLabel !== stemName && unescapedLabel !== path ? `|${unescapedLabel}` : '';
    target = lp + sub;
    hit();
    return `${bang}[[${target}${alias}]]`;
  });
}

function wikiToMd(s: string, resolve: ((lp: string) => string | null) | undefined, hit: () => void): string {
  return s.replace(/(!?)\[\[([^\[\]|#\n]*)(#[^\[\]|\n]*)?(?:\|([^\[\]\n]*))?\]\]/g, (all, bang: string, path: string, sub: string | undefined, alias: string | undefined) => {
    const raw = path.trim();
    if (!raw && !sub) return all;
    let full = raw ? (resolve?.(raw) ?? raw) : '';
    if (full && !/\.[a-z0-9]+$/i.test(full)) full += '.md';
    if (bang && alias && /^\d+(x\d+)?$/.test(alias.trim())) {
      // Image size hints have no Markdown link equivalent, so the embed keeps its wikilink form.
      return all;
    }
    const label = alias?.trim() || (raw ? raw.slice(raw.lastIndexOf('/') + 1).replace(/\.md$/i, '') : (sub ?? '').slice(1));
    hit();
    return `${bang}[${label}](${encodeMarkdownLinkPath(full)}${sub ? encodeMarkdownLinkPath(sub) : ''})`;
  });
}

/** Converts links in a note's text between Markdown and wikilink styles. Code and frontmatter are left alone. */
export function convertLinks(text: string, opts: ConvertOptions): { text: string; count: number } {
  const ranges = protectedRanges(text).sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  let count = 0;
  const hit = () => void count++;
  const convert = (chunk: string) => (opts.direction === 'md-to-wiki' ? mdToWiki(chunk, hit) : wikiToMd(chunk, opts.resolve, hit));
  for (const [a, b] of ranges) {
    if (a < at) continue;
    out += convert(text.slice(at, a)) + text.slice(a, b);
    at = b;
  }
  out += convert(text.slice(at));
  return { text: out, count };
}
