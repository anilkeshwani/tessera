import { ChangeSet, type ChangeSpec, type Text } from '@codemirror/state';
import { headingKey, headingSectionPos, parseMarkdown, resolveSubpath } from '../deps';
import { minimalChange } from '../doc/registry';

/** What an embed shows of its source: the whole note, a heading's section or one block. */
export type EmbedTarget =
  | { kind: 'note' }
  | { kind: 'heading'; subpath: string }
  | { kind: 'block'; id: string; subpath: string };

export function embedTarget(subpath: string): EmbedTarget {
  const s = subpath.replace(/^#/, '').trim();
  if (!s) return { kind: 'note' };
  if (s.startsWith('^')) return { kind: 'block', id: s.slice(1).trim(), subpath };
  return { kind: 'heading', subpath };
}

/** A span that edits from inside the embed may not change. Offsets are in the full document. */
export interface LockedSpan {
  from: number;
  to: number;
  /** Text may be inserted right before the span (a block id after text on its line). */
  allowBefore: boolean;
}

/** The part of a source document an embed edits, in LF offsets of the whole document. */
export interface EmbedRange {
  from: number;
  to: number;
  locked: LockedSpan[];
  /** A whole-note embed of a note that holds only frontmatter: the range is the whole file. */
  frontmatterOnly: boolean;
}

const FRONTMATTER = /^---\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;

/** Where the embedded range sits in `text` (LF line breaks), or null when the heading or block is gone. */
export function resolveEmbedRange(text: string, target: EmbedTarget, near?: number): EmbedRange | null {
  if (target.kind === 'note') {
    const fm = FRONTMATTER.exec(text);
    const body = fm ? fm[0].length : 0;
    if (fm && !text.slice(body).trim()) return { from: 0, to: text.length, locked: [], frontmatterOnly: true };
    return { from: body, to: text.length, locked: [], frontmatterOnly: false };
  }
  const cache = parseMarkdown(text);
  if (target.kind === 'heading') {
    // The heading the embed was showing wins over an earlier one with the same name.
    let index = near === undefined ? -1 : cache.headings.findIndex((h) => h.pos.start === near);
    if (index >= 0) {
      const parts = target.subpath.replace(/^#/, '').split('#').map(headingKey).filter(Boolean);
      if (headingKey(cache.headings[index].heading) !== parts[parts.length - 1]) index = -1;
    }
    if (index < 0) {
      const sub = resolveSubpath(cache, target.subpath);
      if (!sub || sub.type !== 'heading') return null;
      index = cache.headings.findIndex((h) => h.pos.start === sub.pos.start);
      if (index < 0) return null;
    }
    const h = cache.headings[index];
    const pos = headingSectionPos(cache, index);
    return { from: pos.start, to: pos.end, locked: [{ from: h.pos.start, to: h.pos.end, allowBefore: false }], frontmatterOnly: false };
  }
  const sub = resolveSubpath(cache, '#^' + target.id);
  if (!sub || sub.type !== 'block') return null;
  const { start, end } = sub.pos;
  const slice = text.slice(start, end);
  // The id marker sits at the end of a line inside the block, or on its own line after it (then outside the range).
  const re = new RegExp(`(^|[ \\t]+)\\^${escapeRe(target.id)}[ \\t]*$`, 'gmi');
  let last: RegExpExecArray | null = null;
  for (let m = re.exec(slice); m; m = re.exec(slice)) last = m;
  const locked: LockedSpan[] = [];
  if (last) {
    const from = start + last.index;
    const lineEnd = text.indexOf('\n', from);
    const atLineStart = last[1] === '' || from === 0 || text[from - 1] === '\n';
    locked.push({ from, to: Math.min(end, lineEnd < 0 ? text.length : lineEnd), allowBefore: !atLineStart });
  }
  return { from: start, to: end, locked, frontmatterOnly: false };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Lines that can move a section or block boundary: headings, setext underlines, fences, math
 * fences, comments, frontmatter fences and block ids. Text without them leaves the structure alone.
 */
const STRUCTURAL = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|[=-]+[ \t]*$|\.\.\.[ \t]*$|\$\$|%%|<)|\^[A-Za-z0-9-]+[ \t]*$|%%|\$\$/m;

function lineSpan(doc: Text, from: number, to: number): string {
  return doc.sliceString(doc.lineAt(from).from, doc.lineAt(Math.min(to, doc.length)).to);
}

/** True when `changes` may have moved a heading, fence or block id, so the range must be resolved again. */
export function changesAreStructural(changes: ChangeSet, oldDoc: Text, newDoc: Text): boolean {
  let structural = false;
  changes.iterChanges((fromA, toA, fromB, toB) => {
    if (structural) return;
    if (STRUCTURAL.test(lineSpan(oldDoc, fromA, toA)) || STRUCTURAL.test(lineSpan(newDoc, fromB, toB))) structural = true;
  });
  return structural;
}

export interface RemoteMapping {
  range: EmbedRange;
  /** The same edit expressed over the embed's own text (the old range), ready to dispatch to its editor. */
  sub: ChangeSet;
}

/**
 * Follows an edit made elsewhere (another view, a merge or reload) from `oldDoc` to `newDoc`. Edits
 * before the range shift it and edits inside grow or shrink it. An edit that can move a heading or
 * block id resolves the range again so its end follows the section or block. Null when the heading
 * or block is gone.
 */
export function mapRemote(prev: EmbedRange, changes: ChangeSet, oldDoc: Text, newDoc: Text, target: EmbedTarget): RemoteMapping | null {
  const mappedFrom = changes.mapPos(prev.from, 1);
  const mappedTo = Math.max(mappedFrom, changes.mapPos(prev.to, 1));
  let range: EmbedRange;
  let resolve = target.kind === 'note' ? touchesBefore(changes, prev.from) : changesAreStructural(changes, oldDoc, newDoc);
  if (!resolve) {
    // An edit that replaces text across a boundary may have moved it.
    changes.iterChanges((fromA, toA) => {
      if ((fromA < prev.from && toA > prev.from) || (fromA < prev.to && toA > prev.to)) resolve = true;
    });
  }
  if (resolve) {
    const next = resolveEmbedRange(newDoc.toString(), target, mappedFrom);
    if (!next) return null;
    range = next;
  } else {
    range = {
      from: mappedFrom,
      to: mappedTo,
      locked: prev.locked.map((l) => ({ ...l, from: changes.mapPos(l.from, 1), to: changes.mapPos(l.to, -1) })),
      frontmatterOnly: prev.frontmatterOnly,
    };
  }
  return { range, sub: subChanges(prev, range, changes, oldDoc, newDoc) };
}

function touchesBefore(changes: ChangeSet, pos: number): boolean {
  let hit = false;
  changes.iterChanges((fromA) => {
    if (fromA <= pos) hit = true;
  });
  return hit;
}

/** The part of `changes` that falls inside the range, over the range's old text. */
export function subChanges(prev: EmbedRange, next: EmbedRange, changes: ChangeSet, oldDoc: Text, newDoc: Text): ChangeSet {
  const oldLen = prev.to - prev.from;
  const specs: ChangeSpec[] = [];
  let clean = changes.mapPos(prev.from, 1) === next.from && changes.mapPos(prev.to, 1) === next.to;
  if (clean) {
    changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      if (!clean) return;
      const before = toA < prev.from || (toA === prev.from && (fromA < toA || fromA === prev.from));
      const after = fromA > prev.to;
      if (before || after) return;
      if (fromA < prev.from || toA > prev.to) {
        clean = false;
        return;
      }
      specs.push({ from: fromA - prev.from, to: toA - prev.from, insert: inserted });
    });
  }
  if (clean) return ChangeSet.of(specs, oldLen);
  const change = minimalChange(oldDoc.sliceString(prev.from, prev.to), newDoc.sliceString(next.from, next.to));
  return ChangeSet.of(change ? [change] : [], oldLen);
}

/** Changes made inside the embed's editor, as changes to the whole document. */
export function toFullChanges(range: EmbedRange, sub: ChangeSet, fullLength: number): ChangeSet {
  const specs: ChangeSpec[] = [];
  sub.iterChanges((fromA, toA, _fromB, _toB, inserted) => specs.push({ from: fromA + range.from, to: toA + range.from, insert: inserted }));
  return ChangeSet.of(specs, fullLength);
}

/** The range after a local edit: it keeps its start and takes in what was typed at either end. */
export function mapLocal(range: EmbedRange, full: ChangeSet): EmbedRange {
  const to = full.mapPos(range.to, 1);
  return {
    from: range.from,
    to,
    locked: range.locked.map((l) => ({ ...l, from: full.mapPos(l.from, 1), to: full.mapPos(l.to, -1) })),
    frontmatterOnly: range.frontmatterOnly,
  };
}

/**
 * Whether an edit inside the embed (in its own offsets) would change a locked span. Text may be
 * added after a span only on a new line, and before it only where `allowBefore` says so.
 */
export function violatesLocks(locked: readonly LockedSpan[], changes: ChangeSet): boolean {
  let bad = false;
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (bad) return;
    for (const l of locked) {
      if (fromA < l.to && toA > l.from) bad = true;
      else if (fromA === toA && fromA > l.from && fromA < l.to) bad = true;
      else if (fromA === toA && fromA === l.from && !l.allowBefore && inserted.length) bad = true;
      else if (fromA === l.to && (inserted.length ? !inserted.sliceString(0, 1).startsWith('\n') : toA > fromA)) bad = true;
      if (bad) return;
    }
  });
  return bad;
}
