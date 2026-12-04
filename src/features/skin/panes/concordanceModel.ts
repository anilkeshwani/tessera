export interface ConcordanceRow {
  left: string;
  match: string;
  right: string;
  line: number;
}

type Options = { maxSide?: number };
type Boundary = (offset: number, forward: boolean) => number;
type PreparedLine = { text: string; boundary: Boundary; prefix: number };

function clamp(offset: number, length: number): number {
  return Number.isNaN(offset) ? 0 : Math.max(0, Math.min(length, Math.trunc(offset)));
}

function segmenter(): Intl.Segmenter | undefined {
  return typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;
}

function boundaries(text: string, splitter: Intl.Segmenter | undefined): Boundary {
  if (!/[^\x00-\x7f]|\r\n/.test(text)) return (offset) => offset;
  if (splitter) {
    const segments = splitter.segment(text);
    return (offset, forward) => {
      if (offset <= 0 || offset >= text.length) return offset;
      const part = segments.containing(offset)!;
      return part.index === offset || !forward ? part.index : part.index + part.segment.length;
    };
  }
  // Only adjacent ASCII characters prove a boundary without Unicode segmentation data.
  // Keeping other runs together favors intact clusters over filling the context limit.
  return (offset, forward) => {
    while (offset > 0 && offset < text.length) {
      const before = text.charCodeAt(offset - 1);
      const after = text.charCodeAt(offset);
      if (before < 128 && after < 128 && !(before === 13 && after === 10)) break;
      offset += forward ? 1 : -1;
    }
    return offset;
  };
}

function context(text: string, limit: number, left: boolean, splitter: Intl.Segmenter | undefined): string {
  text = text.replace(/\s+/gu, ' ');
  if (text.length <= limit) return text;
  if (!limit) return '';
  const boundary = boundaries(text, splitter);
  if (left) {
    let start = boundary(text.length - limit, true);
    if (start > 0 && text[start - 1] !== ' ' && text[start] !== ' ') {
      const space = text.indexOf(' ', start);
      if (space >= 0 && space < text.length - 1) start = boundary(space + 1, true);
    }
    return text.slice(start);
  }
  let end = boundary(limit, false);
  if (text[end - 1] !== ' ' && text[end] !== ' ') {
    const space = text.lastIndexOf(' ', end - 1);
    if (space > 0) end = boundary(space, false);
  }
  return text.slice(0, end);
}

function prepareLine(text: string, splitter: Intl.Segmenter | undefined): PreparedLine {
  const boundary = boundaries(text, splitter);
  const marker = /^[ \t]*(?:#{1,6}(?:[ \t]+|$)|(?:[-+*]|\d{1,9}[.)])[ \t]+)/.exec(text);
  const prefix = marker?.[0].length ?? 0;
  return { text, boundary, prefix: boundary(prefix, false) === prefix ? prefix : 0 };
}

function contextSlice(prepared: PreparedLine, from: number, to: number, limit: number, left: boolean): string {
  if (!limit) return '';
  const { text, boundary } = prepared;
  let cursor = left ? to : from;
  let units = 0;
  let previousSpace = false;
  // A bounded window keeps repeated hits on very long lines proportional to their context size.
  while ((left ? cursor > from : cursor < to) && units <= limit) {
    const space = /\s/u.test(text[left ? cursor - 1 : cursor]);
    if (!space || !previousSpace) units++;
    previousSpace = space;
    cursor += left ? -1 : 1;
  }
  return left ? text.slice(boundary(cursor, false), to) : text.slice(from, boundary(cursor, true));
}

function makeRow(
  prepared: PreparedLine, start: number, end: number, line: number,
  limit: number, splitter: Intl.Segmenter | undefined,
): ConcordanceRow {
  const { text, boundary, prefix } = prepared;
  start = clamp(start, text.length);
  end = Math.max(start, clamp(end, text.length));
  const empty = start === end;
  start = boundary(start, false);
  end = empty ? start : boundary(end, true);
  const strip = prefix <= start ? prefix : 0;
  return {
    left: context(contextSlice(prepared, strip, start, limit, true), limit, true, splitter),
    match: text.slice(start, end).replace(/\s+/gu, ' '),
    right: context(contextSlice(prepared, end, text.length, limit, false), limit, false, splitter),
    line,
  };
}

function sideLimit(opts?: Options): number {
  const value = opts?.maxSide ?? 60;
  return Number.isNaN(value) ? 60 : Math.max(0, Math.floor(value));
}

/** Offsets and context limits use UTF-16 units; nonempty matches expand to whole graphemes. */
export function concordanceRow(
  lineText: string, start: number, end: number, line: number, opts?: Options,
): ConcordanceRow {
  const splitter = segmenter();
  return makeRow(prepareLine(lineText, splitter), start, end, line, sideLimit(opts), splitter);
}

/** Line numbers are 1-based. Matches keep input order and stop before the first line ending. */
export function concordanceRows(
  text: string, matches: readonly { start: number; end: number }[], opts?: Options,
): ConcordanceRow[] {
  if (!matches.length) return [];
  const starts = [0];
  const ends: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== 10 && code !== 13) continue;
    ends.push(i);
    if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
    starts.push(i + 1);
  }
  ends.push(text.length);
  const splitter = segmenter();
  const limit = sideLimit(opts);
  const lines = new Map<number, PreparedLine>();
  return matches.map((match) => {
    const start = clamp(match.start, text.length);
    let lo = 0;
    let hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= start) lo = mid;
      else hi = mid;
    }
    let prepared = lines.get(lo);
    if (!prepared) {
      prepared = prepareLine(text.slice(starts[lo], ends[lo]), splitter);
      lines.set(lo, prepared);
    }
    return makeRow(
      prepared, start - starts[lo],
      clamp(match.end, text.length) - starts[lo], lo + 1, limit, splitter,
    );
  });
}
