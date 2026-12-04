import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseFrontmatter, updateFrontmatter } from '@/core/frontmatter';
import { patchYaml } from '@/core/frontmatterEdit';

type Fm = Record<string, any>;

/** Applies `fn` and checks the result parses to what the mutator produced. */
function edit(text: string, fn: (fm: Fm) => void | Fm): string {
  let wanted: Fm | null = null;
  const out = updateFrontmatter(text, (fm) => {
    const r = fn(fm);
    wanted = JSON.parse(JSON.stringify(r ?? fm));
    return r ?? undefined;
  });
  if (wanted && Object.keys(wanted).length) expect(parseFrontmatter(out)).toEqual(wanted);
  return out;
}

/** Patches YAML directly and fails if the patcher gave up (which would re-serialize the block). */
function patch(src: string, fn: (v: Fm) => void): string {
  const v = (parse(src) ?? {}) as Fm;
  fn(v);
  const out = patchYaml(src, v);
  expect(out, 'patcher fell back').not.toBeNull();
  expect(parse(out!) ?? {}).toEqual(JSON.parse(JSON.stringify(v)));
  return out!;
}

const AWKWARD = [
  '# leading comment',
  'title:   "Spaced"   # trailing comment',
  "single: 'it''s'",
  'tags:',
  '  - garden   # note',
  '  - "work"',
  '',
  '# a comment between keys',
  'flow: [a,  b ,c]',
  '"quoted key": 1',
  "'single key': two",
  'anchor: &base',
  '  x: 1',
  '  y: 2',
  'alias: *base',
  'literal: |',
  '  line one',
  '    indented',
  'folded: >-',
  '  folded',
  '  text',
  'tabbed:\tvalue',
  'empty:',
  'author:',
  '  name: Ada   # first',
  '  meta:',
  '    review:',
  '      status: open',
  'items:',
  '  - title: One',
  '    done: false',
  '  - title: Two',
  'last: end',
].join('\n');

const NOTE = `---\n${AWKWARD}\n---\n# Body\n\nText with #tag.\n`;

/** Every line of `before` except those matching `changed` must appear in `after`, in order. */
function untouched(before: string, after: string, changed: RegExp[]): void {
  const keep = before.split('\n').filter((l) => !changed.some((r) => r.test(l)));
  let at = 0;
  const lines = after.split('\n');
  for (const l of keep) {
    const i = lines.indexOf(l, at);
    expect(i, `line kept: ${JSON.stringify(l)}`).toBeGreaterThanOrEqual(0);
    at = i + 1;
  }
}

describe('surgical frontmatter edits', () => {
  it('keeps the spacing before comments elsewhere in the block', () => {
    const t = '---\ntags:\n  - garden   # note\neffort: 3\n---\nbody';
    expect(edit(t, (fm) => void (fm.effort = 5))).toBe('---\ntags:\n  - garden   # note\neffort: 5\n---\nbody');
  });

  it('changes one scalar and leaves every other byte of an awkward block alone', () => {
    const out = edit(NOTE, (fm) => void (fm.last = 'changed'));
    expect(out).toBe(NOTE.replace('last: end', 'last: changed'));
  });

  it('keeps a scalar quoting style and its trailing comment', () => {
    expect(edit(NOTE, (fm) => void (fm.title = 'New'))).toBe(NOTE.replace('title:   "Spaced"   # trailing comment', 'title:   "New"   # trailing comment'));
    expect(edit(NOTE, (fm) => void (fm.single = "o'k"))).toBe(NOTE.replace("single: 'it''s'", "single: 'o''k'"));
  });

  it('writes after a tab separator without touching the tab', () => {
    expect(edit(NOTE, (fm) => void (fm.tabbed = 'other'))).toBe(NOTE.replace('tabbed:\tvalue', 'tabbed:\tother'));
  });

  it('edits quoted keys and keeps their quotes', () => {
    expect(edit(NOTE, (fm) => void (fm['quoted key'] = 2))).toBe(NOTE.replace('"quoted key": 1', '"quoted key": 2'));
    const renamed = edit(NOTE, (fm) => {
      const out: Fm = {};
      for (const [k, v] of Object.entries(fm)) out[k === 'single key' ? 'single renamed' : k] = v;
      return out;
    });
    expect(renamed).toBe(NOTE.replace("'single key': two", "'single renamed': two"));
  });

  it('renames a key in place when the object is rebuilt in the same order', () => {
    const out = edit(NOTE, (fm) => {
      const entries = Object.entries(fm);
      for (const k of Object.keys(fm)) delete fm[k];
      for (const [k, v] of entries) fm[k === 'last' ? 'final' : k] = v;
    });
    expect(out).toBe(NOTE.replace('last: end', 'final: end'));
  });

  it('fills an empty value on its own line', () => {
    expect(edit(NOTE, (fm) => void (fm.empty = 'now'))).toBe(NOTE.replace('empty:\n', 'empty: now\n'));
  });

  it('rewrites a multi-line literal and keeps the next key', () => {
    const out = edit(NOTE, (fm) => void (fm.literal = 'a\nb'));
    expect(out).toContain('literal: |-\n  a\n  b\nfolded: >-');
    untouched(NOTE, out, [/^literal/, /^ {2}line one/, /^ {4}indented/]);
  });

  it('renames one item of a block list and keeps the other item comment', () => {
    const out = edit(NOTE, (fm) => void (fm.tags = ['plants', 'work']));
    expect(out).toBe(NOTE.replace('  - garden   # note', '  - plants   # note'));
  });

  it('adds and removes block list items line by line', () => {
    const added = edit(NOTE, (fm) => void fm.tags.push('new'));
    expect(added).toBe(NOTE.replace('  - "work"\n', '  - "work"\n  - new\n'));
    const removed = edit(NOTE, (fm) => void fm.tags.splice(1, 1));
    expect(removed).toBe(NOTE.replace('  - "work"\n', ''));
    const first = edit(NOTE, (fm) => void fm.tags.unshift('zero'));
    expect(first).toBe(NOTE.replace('tags:\n', 'tags:\n  - zero\n'));
  });

  it('writes an emptied list as [] on the key line', () => {
    const out = edit(NOTE, (fm) => void (fm.tags = []));
    expect(out).toContain('tags: []\n\n# a comment between keys');
    untouched(NOTE, out, [/^tags/, /^ {2}- garden/, /^ {2}- "work"/]);
  });

  it('edits flow lists in place and rewrites them only when items are added or removed', () => {
    expect(edit(NOTE, (fm) => void (fm.flow[1] = 'B'))).toBe(NOTE.replace('flow: [a,  b ,c]', 'flow: [a,  B ,c]'));
    expect(edit(NOTE, (fm) => void fm.flow.push('d'))).toBe(NOTE.replace('flow: [a,  b ,c]', 'flow: [a, b, c, d]'));
  });

  it('leaves anchors and aliases alone when editing elsewhere and expands an alias whose value would change', () => {
    expect(edit(NOTE, (fm) => void (fm.title = 'T'))).toContain('anchor: &base\n  x: 1\n  y: 2\nalias: *base\n');
    // The parsed alias shares the anchored object, so an edit through either keeps the alias.
    expect(edit(NOTE, (fm) => void (fm.anchor.y = 3))).toBe(NOTE.replace('  y: 2', '  y: 3'));
    // An alias whose value would no longer match its anchor is written out in full.
    const split = edit(NOTE, (fm) => void (fm.anchor = { x: 1, y: 5 }));
    expect(split).toContain('anchor: &base\n  x: 1\n  y: 5\nalias:\n  x: 1\n  y: 2\nliteral: |');
    const gone = edit(NOTE, (fm) => void delete fm.anchor);
    expect(gone).toContain('alias:\n  x: 1\n  y: 2\nliteral: |');
  });

  it('edits nested leaves, adds and deletes nested keys', () => {
    expect(edit(NOTE, (fm) => void (fm.author.name = 'Grace'))).toBe(NOTE.replace('  name: Ada   # first', '  name: Grace   # first'));
    expect(edit(NOTE, (fm) => void (fm.author.meta.review.status = 'closed'))).toBe(NOTE.replace('      status: open', '      status: closed'));
    expect(edit(NOTE, (fm) => void (fm.author.role = 'lead'))).toBe(NOTE.replace('      status: open\n', '      status: open\n  role: lead\n'));
    expect(edit(NOTE, (fm) => void delete fm.author.meta)).toBe(NOTE.replace('  meta:\n    review:\n      status: open\n', ''));
  });

  it('edits list-of-mapping items by index', () => {
    expect(edit(NOTE, (fm) => void (fm.items[1].title = 'Second'))).toBe(NOTE.replace('  - title: Two', '  - title: Second'));
    expect(edit(NOTE, (fm) => void (fm.items[0].done = true))).toBe(NOTE.replace('    done: false', '    done: true'));
    const pushed = edit(NOTE, (fm) => void fm.items.push({ title: 'Three', done: true }));
    expect(pushed).toBe(NOTE.replace('  - title: Two\n', '  - title: Two\n  - title: Three\n    done: true\n'));
  });

  it('converts a scalar to a group and back', () => {
    const grouped = edit(NOTE, (fm) => void (fm.last = { a: 1 }));
    expect(grouped).toBe(NOTE.replace('last: end', 'last:\n  a: 1'));
    const back = edit(grouped, (fm) => void (fm.last = 'end'));
    expect(back).toBe(NOTE);
  });

  it('reorders keys inside a group and carries comments with their entry', () => {
    const t = '---\na: 1\ngroup:\n  # about x\n  x: 1\n  y: 2   # y\n  z: 3\nb: 2\n---\n';
    const out = edit(t, (fm) => {
      const g = fm.group;
      fm.group = { z: g.z, x: g.x, y: g.y };
    });
    expect(out).toBe('---\na: 1\ngroup:\n  z: 3\n  # about x\n  x: 1\n  y: 2   # y\nb: 2\n---\n');
  });

  it('edits the winning occurrence of a duplicate key and deletes every occurrence', () => {
    const t = '---\nk: 1\nother: x\nk: 2\n---\n';
    expect(edit(t, (fm) => void (fm.k = 3))).toBe('---\nk: 1\nother: x\nk: 3\n---\n');
    expect(edit(t, (fm) => void delete fm.k)).toBe('---\nother: x\n---\n');
  });

  it('keeps CRLF line endings, including for inserted lines', () => {
    const t = '---\r\na: 1   # c\r\ntags:\r\n  - x\r\n---\r\nbody\r\n';
    expect(edit(t, (fm) => void (fm.a = 2))).toBe('---\r\na: 2   # c\r\ntags:\r\n  - x\r\n---\r\nbody\r\n');
    expect(edit(t, (fm) => void fm.tags.push('y'))).toBe('---\r\na: 1   # c\r\ntags:\r\n  - x\r\n  - y\r\n---\r\nbody\r\n');
    expect(edit(t, (fm) => void (fm.n = { k: 1 }))).toBe('---\r\na: 1   # c\r\ntags:\r\n  - x\r\nn:\r\n  k: 1\r\n---\r\nbody\r\n');
  });

  it('handles a file without a trailing newline and a frontmatter-only file', () => {
    expect(edit('---\na: 1\n---', (fm) => void (fm.a = 2))).toBe('---\na: 2\n---');
    expect(edit('---\na: 1\n---', (fm) => void (fm.b = 2))).toBe('---\na: 1\nb: 2\n---');
    expect(edit('---\na: 1\n---\n', (fm) => void delete fm.a)).toBe('');
  });

  it('fills an empty or comment-only block', () => {
    expect(edit('---\n---\nbody', (fm) => void (fm.a = 1))).toBe('---\na: 1\n---\nbody');
    expect(edit('---\n# only a comment\n---\nbody', (fm) => void (fm.a = 1))).toBe('---\n# only a comment\na: 1\n---\nbody');
  });

  it('keeps a BOM and the "..." closing fence', () => {
    const t = '﻿---\na: 1  # c\nb: 2\n...\nbody';
    expect(edit(t, (fm) => void (fm.b = 3))).toBe('﻿---\na: 1  # c\nb: 3\n...\nbody');
  });

  it('quotes values that would change meaning as plain scalars', () => {
    const t = '---\na: x\n---\n';
    expect(edit(t, (fm) => void (fm.a = 'b: c'))).toBe('---\na: "b: c"\n---\n');
    expect(edit(t, (fm) => void (fm.a = '42'))).toBe('---\na: "42"\n---\n');
    expect(edit(t, (fm) => void (fm.a = '[[Note]]'))).toBe('---\na: "[[Note]]"\n---\n');
  });

  it('accepts a mutator that returns a new object', () => {
    const out = edit(NOTE, (fm) => ({ ...fm, last: 'swapped' }));
    expect(out).toBe(NOTE.replace('last: end', 'last: swapped'));
  });

  it('returns the text unchanged when nothing changes', () => {
    expect(updateFrontmatter(NOTE, () => {})).toBe(NOTE);
  });

  it('patches without falling back for every key of the awkward block', () => {
    const base = parse(AWKWARD) as Fm;
    for (const key of Object.keys(base)) {
      patch(AWKWARD, (v) => void delete v[key]);
      patch(AWKWARD, (v) => void (v[key] = 'replaced'));
    }
    patch(AWKWARD, (v) => void (v.items[0].title = 'x'));
    patch(AWKWARD, (v) => void v.items.splice(0, 1));
    patch(AWKWARD, (v) => void (v.author.meta.review = { status: 'done', by: ['a', 'b'] }));
  });

  it('survives randomized edits with a parse that matches the wanted value', () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const vals: unknown[] = ['s', 1, true, null, ['p', 'q'], { k: 'v' }, 'two words', 'a: b'];
    for (let round = 0; round < 150; round++) {
      const v = parse(AWKWARD) as Fm;
      const keys = Object.keys(v);
      const k = keys[rnd(keys.length)];
      const choice = rnd(4);
      if (choice === 0) delete v[k];
      else if (choice === 1) v[k] = vals[rnd(vals.length)];
      else if (choice === 2) v[`new${round}`] = vals[rnd(vals.length)];
      else if (Array.isArray(v[k])) v[k].splice(rnd(v[k].length + 1), 0, vals[rnd(vals.length)]);
      else v[k] = { nested: vals[rnd(vals.length)] };
      const out = patchYaml(AWKWARD, v);
      if (out === null) continue;
      expect(parse(out) ?? {}).toEqual(JSON.parse(JSON.stringify(v)));
    }
  });
});
