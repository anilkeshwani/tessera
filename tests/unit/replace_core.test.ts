import { describe, expect, it } from 'vitest';
import { SearchCore } from '@/core/search/core';
import { findRegions, frontmatterEnd, overlaps } from '@/core/replace/regions';
import { findOccurrences, MANY_NEEDLES, NO_NEEDLE, NO_OR, NO_SCOPE, replaceQuery, scanText, type Needle } from '@/core/replace/pattern';
import { expandTemplate, matchCase, replacementFor } from '@/core/replace/substitute';
import { applyEdits, diffEdit, diffEdits, mapRange, remapDismissed, replaceInText, type FileSnapshot } from '@/core/replace/plan';

const flags = { matchCase: false, matchAccents: false };
const needleOf = (q: string, f = flags): Needle => {
  const r = replaceQuery(q, f);
  if (!r.ok) throw new Error(r.reason);
  return r.needle;
};
const hits = (text: string, q: string, f = flags) => findOccurrences(text, needleOf(q, f)).map((o) => text.slice(o.start, o.end));
const guards = { skipCode: true, skipLinks: true };
const opts = (template: string, preserveCase = false) => ({ template, preserveCase });

/** Seeded PRNG so failures reproduce. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ['otter', 'Otter', 'OTTER', 'ötter', 'river', 'résumé', 'resume', 'Straße', 'strasse', 'kelp', 'reef', 'Kelp', 'shoal'];
function randomDoc(r: () => number, crlf = false): string {
  const eol = crlf ? '\r\n' : '\n';
  const lines: string[] = [];
  if (r() < 0.4) lines.push('---', `title: ${WORDS[Math.floor(r() * WORDS.length)]}`, `otter: river`, 'tags: [kelp, reef]', '---');
  const n = 3 + Math.floor(r() * 12);
  for (let i = 0; i < n; i++) {
    const kind = r();
    const w = () => WORDS[Math.floor(r() * WORDS.length)];
    if (kind < 0.1) lines.push('```', `${w()} = ${w()}`, '```');
    else if (kind < 0.2) lines.push(`See [[${w()} notes|${w()}]] and [${w()}](${w()}.md).`);
    else if (kind < 0.3) lines.push(`Inline \`${w()}\` code and ${w()}.`);
    else if (kind < 0.35) lines.push('');
    else lines.push(Array.from({ length: 2 + Math.floor(r() * 8) }, w).join(r() < 0.5 ? ' ' : ', '));
  }
  const text = lines.join(eol);
  return r() < 0.5 ? text + eol : text;
}

describe('replace query', () => {
  it('takes one word, phrase or regex and keeps the case and accent flags', () => {
    expect(needleOf('otter')).toEqual({ kind: 'term', value: 'otter', phrase: false, cs: false, exact: false });
    expect(needleOf('"sea otter"')).toMatchObject({ kind: 'term', value: 'sea otter', phrase: true });
    expect(needleOf('/ot+er/')).toEqual({ kind: 'regex', source: 'ot+er', cs: false });
    expect(needleOf('otter', { matchCase: true, matchAccents: true })).toMatchObject({ cs: true, exact: true });
    expect(needleOf('match-case:otter')).toMatchObject({ cs: true });
    expect(needleOf('content:otter')).toMatchObject({ value: 'otter' });
  });

  it('treats path:, file:, tag:, properties and negations as note filters', () => {
    expect(needleOf('otter path:Fieldwork tag:#kelp [status:done] -river file:"Glass"')).toMatchObject({ value: 'otter' });
    expect(needleOf('(path:a OR path:b) otter')).toMatchObject({ value: 'otter' });
  });

  it('explains the queries it cannot replace', () => {
    expect(replaceQuery('', flags)).toEqual({ ok: false, reason: NO_NEEDLE });
    expect(replaceQuery('path:Fieldwork', flags)).toEqual({ ok: false, reason: NO_NEEDLE });
    expect(replaceQuery('sea otter', flags)).toEqual({ ok: false, reason: MANY_NEEDLES });
    expect(replaceQuery('sea OR otter', flags)).toEqual({ ok: false, reason: NO_OR });
    expect(replaceQuery('line:(otter)', flags)).toEqual({ ok: false, reason: NO_SCOPE });
    expect(replaceQuery('/(unclosed/', flags).ok).toBe(false);
  });
});

describe('finding hits', () => {
  it('ignores case and accents for words, as search does', () => {
    expect(hits('Otter, OTTER, ötter and otters', 'otter')).toEqual(['Otter', 'OTTER', 'ötter', 'otter']);
    expect(hits('Die Straße und die strasse', 'strasse')).toEqual(['Straße', 'strasse']);
    expect(hits('Otter otter', 'otter', { matchCase: true, matchAccents: false })).toEqual(['otter']);
    expect(hits('résumé resume', 'resume', { matchCase: false, matchAccents: true })).toEqual(['resume']);
    expect(hits('résumé resume', '"résumé"')).toEqual(['résumé']);
  });

  it('runs regexes on the original text with groups', () => {
    const o = findOccurrences('id-12 and id-345', needleOf('/id-(?<n>\\d+)/'));
    expect(o).toEqual([
      { start: 0, end: 5, groups: ['12'], named: { n: '12' } },
      { start: 10, end: 16, groups: ['345'], named: { n: '345' } },
    ]);
    expect(findOccurrences('a\nb', needleOf('/^/'))).toEqual([]);
  });

  it('finds the hits the search index highlights (random documents)', () => {
    const r = rng(7);
    const queries = ['otter', 'resume', 'strasse', '"résumé"', 'kelp', '/[Oo]tter/', '/re(e|s)/', 'ötter', 'match-case:Otter'];
    for (let round = 0; round < 60; round++) {
      const text = randomDoc(r, round % 3 === 0);
      const core = new SearchCore();
      core.set([{ path: 'n.md', mtime: 1, ctime: 1, text }]);
      for (const q of queries) {
        for (const f of [flags, { matchCase: true, matchAccents: false }, { matchCase: false, matchAccents: true }]) {
          const res = core.run(q, { ...f, maxMatchesPerFile: 1e6, sort: 'name-asc' });
          const fromCore: [number, number][] = [];
          for (const m of res[0]?.matches ?? []) {
            const lineStart = m.offset - m.start;
            for (const [s, e] of m.ranges ?? []) fromCore.push([lineStart + s, lineStart + e]);
          }
          fromCore.sort((a, b) => a[0] - b[0]);
          const mine = findOccurrences(text, needleOf(q, f)).map((o): [number, number] => [o.start, o.end]);
          expect(mine, `${q} ${JSON.stringify(f)} in ${JSON.stringify(text)}`).toEqual(fromCore);
        }
      }
    }
  });
});

describe('protected regions', () => {
  const doc = [
    '---',
    'otter: river otter',
    'aliases:',
    '  - otter',
    'link: "[[Otter notes]]"',
    '---',
    'An otter swims. `otter()` is code.',
    '```js',
    'const otter = 1;',
    '```',
    'See [[Otter notes#Otter|the otter page]] and [otter](Otter.md) or https://e.org/otter.',
    '',
  ].join('\n');

  it('finds frontmatter keys, code and link targets', () => {
    expect(frontmatterEnd(doc)).toBe(doc.indexOf('An otter'));
    const r = findRegions(doc);
    const at = (needle: string, from = 0) => doc.indexOf(needle, from);
    expect(overlaps(r.key, at('otter:'), at('otter:') + 5)).toBe(true);
    expect(overlaps(r.key, at('river otter') + 6, at('river otter') + 11)).toBe(false);
    expect(overlaps(r.code, at('otter()'), at('otter()') + 5)).toBe(true);
    expect(overlaps(r.code, at('const otter') + 6, at('const otter') + 11)).toBe(true);
    expect(overlaps(r.link, at('Otter notes#'), at('Otter notes#') + 5)).toBe(true);
    expect(overlaps(r.link, at('the otter page') + 4, at('the otter page') + 9)).toBe(false);
    expect(overlaps(r.link, at('Otter.md'), at('Otter.md') + 5)).toBe(true);
    expect(overlaps(r.link, at('e.org/otter') + 6, at('e.org/otter') + 11)).toBe(true);
  });

  it('counts what it leaves out and lists the rest', () => {
    const s = scanText(doc, needleOf('otter'), guards);
    // Listed: "river otter", "- otter", "An otter", "the otter page", "[otter]". Link targets: the
    // frontmatter link, "Otter notes" and "#Otter", "Otter.md" and the URL.
    expect(s.occ.map((o) => doc.slice(o.start, o.end))).toEqual(['otter', 'otter', 'otter', 'otter', 'otter']);
    expect(s.left).toEqual({ key: 1, code: 2, link: 5 });
    const all = scanText(doc, needleOf('otter'), { skipCode: false, skipLinks: false });
    expect(all.left).toEqual({ key: 1, code: 0, link: 0 });
    expect(all.occ.filter((o) => o.link)).toHaveLength(5);
  });

  it('treats an unclosed fence as code to the end and leaves unmatched backticks alone', () => {
    const t = 'a `otter\n\notter ``x`` otter\n~~~\notter';
    const s = scanText(t, needleOf('otter'), guards);
    expect(s.occ.length).toBe(3);
    expect(s.left.code).toBe(1);
  });

  it('protects a regex hit that straddles a property name and its value', () => {
    const t = '---\notter: river\n---\nbody\n';
    expect(scanText(t, needleOf('/otter: r/'), guards).occ).toEqual([]);
  });
});

describe('replacement text', () => {
  it('expands templates exactly like String.prototype.replace (random templates)', () => {
    const r = rng(11);
    const pieces = ['$1', '$2', '$10', '$01', '$0', '$&', '$`', "$'", '$$', '$<n>', '$<missing>', '$<', '$', 'x', '-', '$9', '$12'];
    const sources = ['(o)(t)+(er)?', '(?<n>ot)ter', 'ot(t)er', 'otter'];
    const input = 'an otter and an otter';
    for (let i = 0; i < 400; i++) {
      const tpl = Array.from({ length: 1 + Math.floor(r() * 5) }, () => pieces[Math.floor(r() * pieces.length)]).join('');
      const src = sources[Math.floor(r() * sources.length)];
      const re = new RegExp(src, 'g');
      const expected = input.replace(re, tpl);
      const n: Needle = { kind: 'regex', source: src, cs: true };
      const occ = findOccurrences(input, n);
      const mine = applyEdits(input, occ.map((o) => ({ from: o.start, to: o.end, insert: expandTemplate(tpl, input, o) })));
      expect(mine, `${src} -> ${tpl}`).toBe(expected);
    }
  });

  it('inserts words and phrases literally', () => {
    const t = 'one otter';
    const o = findOccurrences(t, needleOf('otter'))[0];
    expect(replacementFor(needleOf('otter'), t, o, opts('$1 $&'))).toBe('$1 $&');
  });

  it('keeps the case of the hit when asked', () => {
    expect(matchCase('otter', 'Beaver')).toBe('beaver');
    expect(matchCase('Otter', 'beaver')).toBe('Beaver');
    expect(matchCase('OTTER', 'beaver')).toBe('BEAVER');
    expect(matchCase('oTTER', 'Beaver')).toBe('beaver');
    expect(matchCase('O', 'beaver')).toBe('Beaver');
    expect(matchCase('Otter', '2 beavers')).toBe('2 Beavers');
    expect(matchCase('123', 'beaver')).toBe('beaver');
    expect(matchCase('Ötter', 'éclair')).toBe('Éclair');
    const t = 'Otter OTTER otter';
    const n = needleOf('otter');
    expect(applyEdits(t, findOccurrences(t, n).map((o) => ({ from: o.start, to: o.end, insert: replacementFor(n, t, o, opts('sea lion', true)) })))).toBe('Sea lion SEA LION sea lion');
  });
});

describe('edits and offsets', () => {
  it('maps ranges through edits and refuses touched ones', () => {
    expect(diffEdit('abc', 'abc')).toBeNull();
    expect(diffEdit('foo foo', 'foo xfoo')).toEqual({ from: 4, to: 4, insert: 'x' });
    const e = [{ from: 2, to: 4, insert: 'XYZ' }];
    expect(mapRange(e, 0, 2)).toBe(0);
    expect(mapRange(e, 4, 6)).toBe(5);
    expect(mapRange(e, 3, 6)).toBeNull();
    expect(mapRange([{ from: 3, to: 3, insert: 'Q' }], 3, 5)).toBe(4);
    expect(mapRange([{ from: 4, to: 4, insert: 'Q' }], 3, 5)).toBeNull();
    expect(mapRange([{ from: 5, to: 5, insert: 'Q' }], 3, 5)).toBe(3);
  });

  const n = needleOf('otter');
  const snapOf = (text: string, include?: number[]): FileSnapshot => {
    const occ = scanText(text, n, guards).occ;
    return { text, occ, include: include ?? occ.map((_, i) => i) };
  };

  it('replaces only the chosen hits, re-checked in the current text', () => {
    const t = 'otter one, otter two, otter three';
    const r = replaceInText(t, snapOf(t, [0, 2]), n, guards, opts('seal'));
    expect(r).toMatchObject({ ok: true, text: 'seal one, otter two, seal three', count: 2 });
  });

  it('follows an edit elsewhere in the note and still replaces', () => {
    const t = 'otter one\nmiddle\notter two\n';
    const now = 'Inserted line\notter one\nmiddle changed\notter two\n';
    const r = replaceInText(now, snapOf(t), n, guards, opts('seal'));
    expect(r).toMatchObject({ ok: true, text: 'Inserted line\nseal one\nmiddle changed\nseal two\n' });
  });

  it('refuses a note where a chosen hit was edited, moved into code or removed', () => {
    const t = 'otter one\notter two\n';
    expect(replaceInText('otters one\notter two\n', snapOf(t), n, guards, opts('x'))).toMatchObject({ ok: true });
    expect(replaceInText('oter one\notter two\n', snapOf(t), n, guards, opts('x'))).toEqual({ ok: false, reason: 'changed' });
    expect(replaceInText('`otter` one\notter two\n', snapOf(t), n, guards, opts('x'))).toEqual({ ok: false, reason: 'changed' });
    expect(replaceInText('one\notter two\n', snapOf(t), n, guards, opts('x'))).toEqual({ ok: false, reason: 'changed' });
  });

  it('leaves a hit typed after the preview alone', () => {
    const t = 'otter\n';
    const r = replaceInText('otter\nnew otter\n', snapOf(t), n, guards, opts('seal'));
    expect(r).toMatchObject({ ok: true, text: 'seal\nnew otter\n', count: 1 });
  });

  it('carries dismissed hits across edits and reports the ones it loses', () => {
    const t = 'otter a otter b otter c';
    const old = scanText(t, n, guards).occ;
    // Replace the first hit; the third (dismissed) moves left.
    const after = 'seal a otter b otter c';
    const fresh = scanText(after, n, guards).occ;
    expect(remapDismissed(old, new Set([2]), [{ from: 0, to: 5, insert: 'seal' }], fresh)).toEqual({ dismissed: new Set([1]), lost: false });
    const edited = 'otter a otter b ottxer c';
    expect(remapDismissed(old, new Set([2]), diffEdits(t, edited), scanText(edited, n, guards).occ).lost).toBe(true);
    // Edits on other lines keep a dismissed hit, even when the note changed in two places.
    const lines = 'top\notter 1\nmid\notter 2\nend\n';
    const changed = 'new top\notter 1\nmid edited\notter 2\nend\n';
    const o2 = scanText(lines, n, guards).occ;
    expect(remapDismissed(o2, new Set([1]), diffEdits(lines, changed), scanText(changed, n, guards).occ)).toEqual({ dismissed: new Set([1]), lost: false });
  });
});
