import { describe, expect, test } from 'vitest';
import { buildPageText, findAll, foldText, itemAt, locateQuote, mergeLineRects, nearbyPages, quoteAt } from '@/features/pdf/anchor';
import { formatPdfSubpath, parsePdfSubpath, pdfWikilink } from '@/features/pdf/links';
import { deleteAnnotation, emptySidecar, mergeSidecars, parseSidecar, serializeSidecar, sidecarPathFor, upsertAnnotation, type PdfAnnotation, type Sidecar } from '@/features/pdf/sidecar';

const PDF = 'Papers/Paper.pdf';

function ann(id: string, over: Partial<PdfAnnotation> = {}): PdfAnnotation {
  return {
    id,
    type: 'highlight',
    color: 'yellow',
    page: 2,
    rects: [[72, 600, 300, 612]],
    quote: { exact: `quote ${id}`, prefix: 'before ', suffix: ' after' },
    chars: [10, 20],
    note: '',
    created: '2026-12-01T10:00:00.000Z',
    modified: '2026-12-01T10:00:00.000Z',
    ...over,
  };
}

describe('PDF link subpaths', () => {
  test('reads the common page form and Tessera targets', () => {
    expect(parsePdfSubpath('#page=3')).toEqual({ page: 3 });
    expect(parsePdfSubpath('#3')).toEqual({ page: 3 });
    expect(parsePdfSubpath('#page=3&chars=118-136')).toEqual({ page: 3, chars: [118, 136] });
    expect(parsePdfSubpath('#page=2&annotation=k3x9q2')).toEqual({ page: 2, annotation: 'k3x9q2' });
    expect(parsePdfSubpath('#page=4&rect=520,480,70,300&height=300')).toEqual({ page: 4, rect: [70, 300, 520, 480], height: 300 });
  });

  test('ignores unknown keys and malformed values', () => {
    expect(parsePdfSubpath('#page=0')).toEqual({});
    expect(parsePdfSubpath('#page=x&zoom=200&chars=9-3&rect=1,2,3')).toEqual({});
    expect(parsePdfSubpath('#page=5&selection=1,2,3,4&color=yellow')).toEqual({ page: 5 });
    expect(parsePdfSubpath('#annotation=<script>')).toEqual({});
    expect(parsePdfSubpath('')).toEqual({});
    expect(parsePdfSubpath('#Heading')).toEqual({});
  });

  test('round-trips through the writer', () => {
    const t = { page: 7, chars: [1, 40] as [number, number], rect: [1.234, 2, 300.5, 400] as [number, number, number, number] };
    expect(formatPdfSubpath(t)).toBe('#page=7&chars=1-40&rect=1.23,2,300.5,400');
    expect(parsePdfSubpath(formatPdfSubpath(t))).toEqual({ ...t, rect: [1.23, 2, 300.5, 400] });
    expect(formatPdfSubpath({})).toBe('');
  });

  test('writes wikilinks with a safe alias', () => {
    expect(pdfWikilink(PDF, { page: 3 }, { alias: 'a [b] | c' })).toBe('[[Papers/Paper.pdf#page=3|a b c]]');
    expect(pdfWikilink(PDF, { page: 3, rect: [1, 2, 3, 4] }, { embed: true })).toBe('![[Papers/Paper.pdf#page=3&rect=1,2,3,4]]');
  });
});

describe('PDF page text and anchoring', () => {
  const items = [{ str: 'The quick ' }, { str: 'brown fox', hasEOL: true }, { type: 'beginMarkedContent' } as { str?: string }, { str: 'jumps over the' }, { str: '', hasEOL: true }, { str: 'lazy dog.' }];

  test('builds offsets that match text layer spans', () => {
    const pt = buildPageText(items);
    expect(pt.text).toBe('The quick brown fox\njumps over the\nlazy dog.');
    expect(pt.starts).toEqual([0, 10, 20, 34, 35]);
    expect(itemAt(pt.starts, 12)).toBe(1);
    expect(itemAt(pt.starts, 34)).toBe(3);
    expect(itemAt(pt.starts, 0)).toBe(0);
  });

  test('folds case, accents, spacing and line-end hyphens', () => {
    expect(foldText('Résumé  of the exam-\nple').text).toBe('resume of the example');
    const text = 'An exam-\nple and an EXAMPLE.';
    const hits = findAll(text, 'example');
    expect(hits.map(([s, e]) => text.slice(s, e))).toEqual(['exam-\nple', 'EXAMPLE']);
    expect(findAll(text, 'example', { matchCase: true })).toHaveLength(1);
    expect(findAll('cat concat cat.', 'cat', { wholeWord: true })).toEqual([[0, 3], [11, 14]]);
    expect(findAll('across\nlines here', 'across lines')).toEqual([[0, 12]]);
  });

  test('keeps an anchor whose text is unchanged', () => {
    const text = 'alpha beta gamma beta delta';
    const q = quoteAt(text, 17, 21);
    expect(q).toEqual({ exact: 'beta', prefix: 'alpha beta gamma ', suffix: ' delta' });
    expect(locateQuote(text, q, [17, 21])).toEqual({ start: 17, end: 21, score: Infinity });
  });

  test('re-anchors by context when the text moves', () => {
    const before = 'alpha beta gamma beta delta';
    const q = quoteAt(before, 17, 21);
    // A new edition inserted words before the quote and reflowed the line.
    const after = 'new words here. alpha beta\ngamma beta delta';
    const hit = locateQuote(after, q, [17, 21])!;
    expect(after.slice(hit.start, hit.end)).toBe('beta');
    expect(hit.start).toBe(33);
    expect(locateQuote('nothing like it', q)).toBeNull();
  });

  test('searches nearby pages outward', () => {
    expect(nearbyPages(1, 10)).toEqual([1, 2, 3, 4]);
    expect(nearbyPages(5, 6, 2)).toEqual([5, 4, 6, 3]);
  });

  test('merges span rectangles into one band per line', () => {
    const merged = mergeLineRects([
      [10, 100, 50, 112],
      [50.5, 100.5, 90, 112],
      [10, 80, 70, 92],
    ]);
    expect(merged).toEqual([
      [10, 100, 90, 112],
      [10, 80, 70, 92],
    ]);
  });
});

describe('PDF annotation sidecar', () => {
  test('names the sidecar after the PDF', () => {
    expect(sidecarPathFor('Papers/Paper.pdf')).toBe('Papers/Paper.annotations.md');
    expect(sidecarPathFor('A.PDF')).toBe('A.annotations.md');
  });

  test('round-trips annotations, notes and the user text around them', () => {
    let s: Sidecar = { ...emptySidecar(), fingerprint: 'abc123', preamble: 'My reading notes.', frontmatterExtra: ['tags:', '  - reading'] };
    s = upsertAnnotation(s, ann('b1', { page: 3, note: 'Second note\n\nwith two paragraphs.' }));
    s = upsertAnnotation(s, ann('a1', { color: 'green' }));
    s = upsertAnnotation(s, ann('c1', { type: 'area', page: 3, quote: undefined, chars: undefined, rects: [[70, 300, 520, 480]], extra: { futureField: { x: 1 } } }));
    s = deleteAnnotation(s, 'zz', '2026-12-02T00:00:00.000Z');
    const text = serializeSidecar(PDF, s);
    expect(text).toContain('annotation-target: "[[Papers/Paper.pdf]]"');
    expect(text).toContain('## Page 2');
    expect(text).toContain('> quote a1 [[Papers/Paper.pdf#page=2&annotation=a1|p. 2]]');
    expect(text).toContain('![[Papers/Paper.pdf#page=3&rect=70,300,520,480]]');
    // On one page, the annotation that sits higher (b1 tops out at 612, c1 at 480) comes first.
    expect(text.indexOf('"id":"b1"')).toBeLessThan(text.indexOf('"id":"c1"'));
    const back = parseSidecar(text);
    expect(back.fingerprint).toBe('abc123');
    expect(back.preamble).toBe('My reading notes.');
    expect(back.frontmatterExtra).toEqual(['tags:', '  - reading']);
    expect(back.annotations.map((a) => a.id)).toEqual(['a1', 'b1', 'c1']);
    expect(back.annotations.find((a) => a.id === 'b1')!.note).toBe('Second note\n\nwith two paragraphs.');
    expect(back.annotations.find((a) => a.id === 'c1')!.extra).toEqual({ futureField: { x: 1 } });
    expect(back.deleted).toEqual([{ id: 'zz', deleted: '2026-12-02T00:00:00.000Z' }]);
    expect(serializeSidecar(PDF, back)).toBe(text);
  });

  test('picks up notes edited by hand and keeps broken blocks', () => {
    const text = serializeSidecar(PDF, upsertAnnotation(emptySidecar(), ann('a1', { note: 'old' })));
    const edited = text.replace('old', 'new text\n\n- a list') + '\n<!-- tessera-annotation {not json} -->\n> a quote\n\nmy words\n';
    const s = parseSidecar(edited);
    expect(s.annotations[0].note).toBe('new text\n\n- a list');
    expect(s.unparsed).toEqual(['<!-- tessera-annotation {not json} -->\n> a quote\n\nmy words']);
    expect(serializeSidecar(PDF, s)).toContain('my words');
  });

  test('a quote cannot close the comment or break the Markdown', () => {
    const a = ann('a1', { quote: { exact: '# a --> b [[x]]', prefix: '', suffix: '' } });
    const text = serializeSidecar(PDF, upsertAnnotation(emptySidecar(), a));
    expect(text.split('\n').filter((l) => l.startsWith('<!--')).every((l) => l.endsWith(' -->') && !l.slice(0, -4).includes('-->'))).toBe(true);
    expect(text).toContain('> \\# a --&gt; b \\[\\[x\\]\\]');
    expect(parseSidecar(text).annotations[0].quote!.exact).toBe('# a --> b [[x]]');
  });

  test('merges two edited copies by id', () => {
    const base = upsertAnnotation(upsertAnnotation(emptySidecar(), ann('a1')), ann('b1'));
    // Copy one recolors a1 and adds c1; copy two edits b1's note, deletes a1 earlier and adds d1.
    let one = upsertAnnotation(base, ann('a1', { color: 'blue', modified: '2026-12-03T00:00:00.000Z' }));
    one = upsertAnnotation(one, ann('c1', { page: 5 }));
    let two = upsertAnnotation(base, ann('b1', { note: 'from two', modified: '2026-12-02T00:00:00.000Z' }));
    two = deleteAnnotation(two, 'a1', '2026-12-02T12:00:00.000Z');
    two = upsertAnnotation(two, ann('d1', { page: 1 }));
    const m = mergeSidecars(one, two, base);
    expect(m.annotations.map((a) => a.id)).toEqual(['d1', 'a1', 'b1', 'c1']);
    // The recolor happened after the delete, so a1 survives with its new color.
    expect(m.annotations.find((a) => a.id === 'a1')!.color).toBe('blue');
    expect(m.annotations.find((a) => a.id === 'b1')!.note).toBe('from two');
    // A delete that postdates the last edit wins.
    const three = deleteAnnotation(base, 'b1', '2026-12-05T00:00:00.000Z');
    expect(mergeSidecars(two, three).annotations.map((a) => a.id)).not.toContain('b1');
    // Merging is symmetric for the result's annotations.
    expect(mergeSidecars(two, one, base).annotations).toEqual(m.annotations);
  });

  test('with a base, a removal without a tombstone sticks', () => {
    const base = upsertAnnotation(emptySidecar(), ann('a1'));
    const removed = { ...base, annotations: [] };
    expect(mergeSidecars(removed, base, base).annotations).toEqual([]);
    expect(mergeSidecars(removed, base).annotations.map((a) => a.id)).toEqual(['a1']);
  });

  test('reads a file that a sync left with conflict markers', () => {
    const base = upsertAnnotation(emptySidecar(), ann('a1'));
    const one = serializeSidecar(PDF, upsertAnnotation(base, ann('b1', { page: 4 })));
    const two = serializeSidecar(PDF, upsertAnnotation(base, ann('c1', { page: 4, rects: [[72, 100, 200, 112]] })));
    // Build what a line merge leaves: the common head, then each side's tail.
    const head = one.slice(0, one.indexOf('## Page 4'));
    const conflicted = `${head}<<<<<<< ours\n${one.slice(head.length)}=======\n${two.slice(head.length)}>>>>>>> theirs\n`;
    const s = parseSidecar(conflicted);
    expect(s.hadConflict).toBe(true);
    expect(s.annotations.map((a) => a.id)).toEqual(['a1', 'b1', 'c1']);
    expect(serializeSidecar(PDF, s)).not.toMatch(/^(<{7}|={7}|>{7})/m);
  });

  test('never throws on arbitrary text', () => {
    for (const t of ['', 'plain note', '---\nbroken', '<!-- tessera-annotation {"id":"x","page":-1} -->', '<<<<<<< a\nx\n=======\ny']) {
      expect(() => parseSidecar(t)).not.toThrow();
    }
    expect(parseSidecar('---\nannotation-target: "[[x.pdf]]"\n---\nHello').preamble).toBe('Hello');
  });
});
