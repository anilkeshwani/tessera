/** A place in a PDF, as written after `#` in a link: `page=3&chars=118-136`. */
export interface PdfTarget {
  /** One-based page number. */
  page?: number;
  /** Offsets into the page's extracted text. */
  chars?: [number, number];
  annotation?: string;
  /** `[x1, y1, x2, y2]` in PDF points, origin at the bottom left of the unrotated page. */
  rect?: [number, number, number, number];
  /** Embeds only: height in CSS pixels. */
  height?: number;
}

const num = (s: string): number | null => {
  const n = Number(s);
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
};

/** Reads `#page=3&chars=1-9`. Unknown keys and malformed values are ignored, so other tools' links still open their page. */
export function parsePdfSubpath(subpath: string): PdfTarget {
  const out: PdfTarget = {};
  const body = subpath.replace(/^#/, '');
  if (!body) return out;
  // A bare number is a page, as some tools write `file.pdf#3`.
  const bare = num(body);
  if (bare !== null) {
    if (bare >= 1) out.page = Math.floor(bare);
    return out;
  }
  for (const part of body.split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw text.
    }
    if (key === 'page') {
      const n = num(value);
      if (n !== null && n >= 1) out.page = Math.floor(n);
    } else if (key === 'chars') {
      const m = /^(\d+)\s*[-,]\s*(\d+)$/.exec(value);
      if (m && +m[2] > +m[1]) out.chars = [+m[1], +m[2]];
    } else if (key === 'annotation') {
      if (/^[\w-]{1,64}$/.test(value)) out.annotation = value;
    } else if (key === 'rect') {
      const v = value.split(',').map(num);
      if (v.length === 4 && v.every((x) => x !== null)) {
        const [a, b, c, d] = v as number[];
        out.rect = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
      }
    } else if (key === 'height') {
      const n = num(value);
      if (n !== null && n > 0) out.height = Math.round(n);
    }
  }
  return out;
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100);

/** Writes the subpath with a leading `#`, or "" for an empty target. */
export function formatPdfSubpath(t: PdfTarget): string {
  const parts: string[] = [];
  if (t.page) parts.push(`page=${t.page}`);
  if (t.chars) parts.push(`chars=${t.chars[0]}-${t.chars[1]}`);
  if (t.annotation) parts.push(`annotation=${t.annotation}`);
  if (t.rect) parts.push(`rect=${t.rect.map(fmt).join(',')}`);
  if (t.height) parts.push(`height=${t.height}`);
  return parts.length ? `#${parts.join('&')}` : '';
}

/** Characters a wikilink alias cannot hold. */
const cleanAlias = (s: string): string => s.replace(/[[\]|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();

/** A wikilink to a place in a PDF: `[[Papers/Paper.pdf#page=3|p. 3]]`. */
export function pdfWikilink(path: string, target: PdfTarget, opts: { alias?: string; embed?: boolean } = {}): string {
  const alias = opts.alias ? `|${cleanAlias(opts.alias)}` : '';
  return `${opts.embed ? '!' : ''}[[${path}${formatPdfSubpath(target)}${alias}]]`;
}

/** True when a link subpath points somewhere inside a PDF rather than at the whole file. */
export function hasPdfTarget(t: PdfTarget): boolean {
  return !!(t.page || t.chars || t.annotation || t.rect);
}
