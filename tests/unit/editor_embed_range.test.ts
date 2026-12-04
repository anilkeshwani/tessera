import { describe, expect, it } from 'vitest';
import { ChangeSet, Text } from '@codemirror/state';
import { embedTarget, mapLocal, mapRemote, resolveEmbedRange, toFullChanges, violatesLocks, type EmbedRange, type EmbedTarget } from '@/editor/embed/range';

const NOTE = [
  '---',
  'tags: [a]',
  '---',
  '# Title',
  '',
  'Intro text.',
  '',
  '## Alpha',
  '',
  'Alpha body.',
  '',
  '### Alpha child',
  '',
  'Child body.',
  '',
  '## Beta',
  '',
  'Beta body with id ^b1',
  '',
  '- item one',
  '- item two',
  '',
  '^list1',
  '',
  '## Gamma',
  '',
  'Gamma body.',
  '',
].join('\n');

const doc = (s: string) => Text.of(s.split('\n'));

/** Simulates the embed's editor and another view of the same file, and checks the editor shows exactly the range. */
class Harness {
  full: Text;
  range: EmbedRange;
  sub: Text;
  constructor(text: string, readonly target: EmbedTarget) {
    this.full = doc(text);
    this.range = resolveEmbedRange(text, target)!;
    expect(this.range).not.toBeNull();
    this.sub = doc(text.slice(this.range.from, this.range.to));
  }
  /** Edit from another view, in full-document offsets. Returns false when the embed's target is gone. */
  remote(spec: { from: number; to?: number; insert?: string } | { from: number; to?: number; insert?: string }[]): boolean {
    const changes = ChangeSet.of(spec, this.full.length);
    const next = changes.apply(this.full);
    const res = mapRemote(this.range, changes, this.full, next, this.target);
    this.full = next;
    if (!res) return false;
    this.sub = res.sub.apply(this.sub);
    this.range = res.range;
    this.check();
    return true;
  }
  /** Edit inside the embed, in its own offsets. */
  local(spec: { from: number; to?: number; insert?: string }): void {
    const sub = ChangeSet.of(spec, this.sub.length);
    const full = toFullChanges(this.range, sub, this.full.length);
    this.sub = sub.apply(this.sub);
    this.full = full.apply(this.full);
    this.range = mapLocal(this.range, full);
    this.check();
  }
  check(): void {
    expect(this.sub.toString()).toBe(this.full.sliceString(this.range.from, this.range.to));
  }
  text(): string {
    return this.sub.toString();
  }
}

describe('embed range resolution', () => {
  it('a whole-note embed covers the body after the frontmatter', () => {
    const r = resolveEmbedRange(NOTE, embedTarget(''))!;
    expect(NOTE.slice(r.from, r.from + 7)).toBe('# Title');
    expect(r.to).toBe(NOTE.length);
    expect(r.frontmatterOnly).toBe(false);
  });

  it('a note with only frontmatter is edited whole', () => {
    const text = '---\na: 1\n---\n';
    const r = resolveEmbedRange(text, embedTarget(''))!;
    expect(r).toMatchObject({ from: 0, to: text.length, frontmatterOnly: true });
  });

  it('a heading section runs to the next heading of the same or higher level and locks the heading line', () => {
    const r = resolveEmbedRange(NOTE, embedTarget('#Alpha'))!;
    const text = NOTE.slice(r.from, r.to);
    expect(text.startsWith('## Alpha')).toBe(true);
    expect(text).toContain('Child body.');
    expect(text).not.toContain('Beta');
    expect(NOTE.slice(r.locked[0].from, r.locked[0].to)).toBe('## Alpha');
  });

  it('a block covers its paragraph and locks the id marker', () => {
    const r = resolveEmbedRange(NOTE, embedTarget('#^b1'))!;
    expect(NOTE.slice(r.from, r.to)).toBe('Beta body with id ^b1');
    expect(NOTE.slice(r.locked[0].from, r.locked[0].to)).toBe(' ^b1');
    expect(r.locked[0].allowBefore).toBe(true);
  });

  it('a block id on its own line after a blank line leaves the marker outside the range', () => {
    const r = resolveEmbedRange(NOTE, embedTarget('#^list1'))!;
    expect(NOTE.slice(r.from, r.to)).toBe('- item one\n- item two');
    expect(r.locked).toEqual([]);
  });

  it('returns null for a missing heading or block', () => {
    expect(resolveEmbedRange(NOTE, embedTarget('#Nope'))).toBeNull();
    expect(resolveEmbedRange(NOTE, embedTarget('#^nope'))).toBeNull();
  });
});

describe('embed range under concurrent edits', () => {
  it('shifts when text is inserted or deleted before the range', () => {
    const h = new Harness(NOTE, embedTarget('#Beta'));
    const before = h.text();
    h.remote({ from: NOTE.indexOf('Intro'), insert: 'More intro. ' });
    expect(h.text()).toBe(before);
    h.remote({ from: 0, to: 4, insert: '' });
    expect(h.text()).toBe(before);
  });

  it('grows and shrinks with edits inside the range', () => {
    const h = new Harness(NOTE, embedTarget('#Alpha'));
    const at = h.full.toString().indexOf('Alpha body.');
    h.remote({ from: at, insert: 'New line.\n\n' });
    expect(h.text()).toContain('New line.\n\nAlpha body.');
    const at2 = h.full.toString().indexOf('Child body.');
    h.remote({ from: at2, to: at2 + 'Child body.'.length, insert: 'C.' });
    expect(h.text()).toContain('C.');
    expect(h.text()).not.toContain('Child body.');
  });

  it('ignores edits after the range', () => {
    const h = new Harness(NOTE, embedTarget('#Alpha'));
    const before = h.text();
    h.remote({ from: h.full.toString().indexOf('Gamma body'), insert: 'x' });
    expect(h.text()).toBe(before);
  });

  it('follows the section end when the next heading is removed or added elsewhere', () => {
    const h = new Harness(NOTE, embedTarget('#Alpha'));
    const beta = h.full.toString().indexOf('## Beta');
    h.remote({ from: beta, to: beta + 3, insert: '' });
    expect(h.text()).toContain('Beta body with id ^b1');
    const at = h.full.toString().indexOf('Alpha body.') + 'Alpha body.'.length;
    h.remote({ from: at, insert: '\n\n## Split' });
    expect(h.text()).not.toContain('Child body.');
    expect(h.text().endsWith('Alpha body.')).toBe(true);
  });

  it('follows the block extent when a line is added to the block', () => {
    const h = new Harness(NOTE, embedTarget('#^list1'));
    const at = h.full.toString().indexOf('- item two') + '- item two'.length;
    h.remote({ from: at, insert: '\n- item three' });
    expect(h.text()).toBe('- item one\n- item two\n- item three');
  });

  it('reports the target gone when the heading or block id is deleted elsewhere', () => {
    const h = new Harness(NOTE, embedTarget('#Gamma'));
    const g = h.full.toString().indexOf('## Gamma');
    expect(h.remote({ from: g, to: g + '## Gamma'.length, insert: 'Gamma' })).toBe(false);
    const b = new Harness(NOTE, embedTarget('#^b1'));
    const id = b.full.toString().indexOf(' ^b1');
    expect(b.remote({ from: id, to: id + 4 })).toBe(false);
  });

  it('keeps its heading when an earlier heading with the same name appears', () => {
    const h = new Harness(NOTE, embedTarget('#Gamma'));
    const before = h.text();
    h.remote({ from: h.full.toString().indexOf('## Alpha'), insert: '## Gamma\n\nDecoy.\n\n' });
    expect(h.text()).toBe(before);
  });

  it('maps edits that cross a range boundary without losing text', () => {
    const h = new Harness(NOTE, embedTarget('#^b1'));
    const full = h.full.toString();
    const from = full.indexOf('## Beta');
    const to = full.indexOf('with id');
    h.remote({ from, to, insert: '## Beta\n\nRewritten ' });
    expect(h.text()).toBe('Rewritten with id ^b1');
  });

  it('applies several remote changes at once', () => {
    const h = new Harness(NOTE, embedTarget('#Alpha'));
    const full = h.full.toString();
    h.remote([
      { from: full.indexOf('Intro'), insert: 'A ' },
      { from: full.indexOf('Alpha body'), insert: 'B ' },
      { from: full.indexOf('Gamma body'), insert: 'C ' },
    ]);
    expect(h.text()).toContain('B Alpha body.');
    expect(h.full.toString()).toContain('A Intro');
    expect(h.full.toString()).toContain('C Gamma body');
  });

  it('local edits go to the right place in the whole file and extend the range at its end', () => {
    const h = new Harness(NOTE, embedTarget('#Alpha'));
    h.local({ from: h.sub.length, insert: '\n\nTyped at the end.' });
    expect(h.full.toString()).toContain('Child body.\n\nTyped at the end.\n\n## Beta');
    expect(h.text().endsWith('Typed at the end.')).toBe(true);
    // Then another view edits before the range.
    h.remote({ from: 0, insert: 'X' });
    expect(h.text().endsWith('Typed at the end.')).toBe(true);
  });

  it('works on a document that had CRLF line breaks once loaded as LF', () => {
    const crlf = NOTE.replace(/\n/g, '\r\n');
    const lf = crlf.split(/\r?\n/).join('\n');
    const h = new Harness(lf, embedTarget('#Beta'));
    expect(h.text().startsWith('## Beta')).toBe(true);
    h.local({ from: h.sub.toString().indexOf('Beta body'), insert: 'Edited ' });
    expect(h.full.toString()).toContain('Edited Beta body');
  });
});

describe('locked spans', () => {
  const sub = (len: number, spec: { from: number; to?: number; insert?: string }) => ChangeSet.of(spec, len);

  it('blocks edits to a heading line but allows a new line after it', () => {
    const locked = [{ from: 0, to: 8, allowBefore: false }];
    expect(violatesLocks(locked, sub(20, { from: 3, insert: 'x' }))).toBe(true);
    expect(violatesLocks(locked, sub(20, { from: 0, insert: 'x' }))).toBe(true);
    expect(violatesLocks(locked, sub(20, { from: 8, insert: 'x' }))).toBe(true);
    expect(violatesLocks(locked, sub(20, { from: 8, to: 9 }))).toBe(true);
    expect(violatesLocks(locked, sub(20, { from: 8, insert: '\nnew' }))).toBe(false);
    expect(violatesLocks(locked, sub(20, { from: 10, insert: 'x' }))).toBe(false);
  });

  it('blocks edits to a block id but allows typing before it', () => {
    const locked = [{ from: 10, to: 14, allowBefore: true }];
    expect(violatesLocks(locked, sub(14, { from: 10, insert: 'more' }))).toBe(false);
    expect(violatesLocks(locked, sub(14, { from: 12, to: 14 }))).toBe(true);
    expect(violatesLocks(locked, sub(14, { from: 14, insert: 'x' }))).toBe(true);
    expect(violatesLocks(locked, sub(14, { from: 0, to: 14 }))).toBe(true);
  });
});
