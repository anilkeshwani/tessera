import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { makeSyntheticPdf, truncatePdf } from '@/features/pdf/synthetic';

const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

async function open(bytes: Uint8Array, password?: string) {
  return pdfjs.getDocument({ data: bytes.slice(), password, verbosity: 0, useSystemFonts: false }).promise;
}

async function pageText(doc: pdfjs.PDFDocumentProxy, n: number) {
  const page = await doc.getPage(n);
  const tc = await page.getTextContent();
  return tc.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('');
}

const full = {
  pages: 4,
  title: 'Synthetic Title',
  outline: [
    { title: 'Intro', page: 0 },
    { title: 'Middle', page: 1, children: [{ title: 'Detail', page: 2 }] },
    { title: 'End', page: 3 },
  ],
  links: [
    { page: 0, rect: [72, 600, 200, 620] as [number, number, number, number], toPage: 2 },
    { page: 0, rect: [72, 560, 200, 580] as [number, number, number, number], uri: 'https://example.com/a(b)' },
  ],
  annotations: [
    { page: 1, type: 'highlight' as const, rect: [72, 650, 300, 664] as [number, number, number, number], color: [1, 0.9, 0] as [number, number, number], contents: 'Marked (text)', author: 'Tester' },
    { page: 1, type: 'text' as const, rect: [400, 650, 420, 670] as [number, number, number, number], color: [0, 1, 0] as [number, number, number], contents: 'Sticky' },
  ],
  figures: [1],
};

describe('makeSyntheticPdf structure', () => {
  const bytes = makeSyntheticPdf(full);
  const text = latin1(bytes);

  it('has header, trailer and EOF', () => {
    expect(text.startsWith('%PDF-1.7\n')).toBe(true);
    expect(text.endsWith('%%EOF\n')).toBe(true);
    const trailer = text.slice(text.indexOf('trailer'));
    expect(trailer).toMatch(/\/Size \d+/);
    expect(trailer).toContain('/Root 1 0 R');
    expect(trailer).toContain('/Info 5 0 R');
    const ids = trailer.match(/\/ID \[<([0-9a-f]{32})> <([0-9a-f]{32})>\]/);
    expect(ids && ids[1] === ids[2]).toBe(true);
  });

  it('xref offsets point at object headers', () => {
    const start = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const lines = text.slice(start).split('\n');
    const size = Number(lines[1].split(' ')[1]);
    expect(Number(/\/Size (\d+)/.exec(text)![1])).toBe(size);
    expect(lines[2]).toBe('0000000000 65535 f ');
    for (let n = 1; n < size; n++) {
      const entry = lines[2 + n];
      expect(entry).toHaveLength(19);
      const off = Number(entry.slice(0, 10));
      expect(text.slice(off, off + `${n} 0 obj`.length)).toBe(`${n} 0 obj`);
    }
  });

  it('is deterministic and keeps the fingerprint stable', () => {
    expect(makeSyntheticPdf(full)).toEqual(bytes);
    const other = latin1(makeSyntheticPdf({ ...full, title: 'Other' }));
    expect(/\/ID \[<([0-9a-f]+)>/.exec(other)![1]).not.toBe(/\/ID \[<([0-9a-f]+)>/.exec(text)![1]);
  });

  it('rejects out-of-range input', () => {
    expect(() => makeSyntheticPdf({ pages: 0 })).toThrow(RangeError);
    expect(() => makeSyntheticPdf({ pages: 5001 })).toThrow(RangeError);
    expect(() => makeSyntheticPdf({ pages: 2, links: [{ page: 0, rect: [0, 0, 1, 1], toPage: 2 }] })).toThrow(RangeError);
  });

  it('truncates', () => {
    expect(truncatePdf(bytes).length).toBe(Math.floor(bytes.length / 2));
    expect(truncatePdf(bytes, 0.25).length).toBeLessThan(bytes.length / 2);
    expect(truncatePdf(bytes, 2).length).toBe(bytes.length);
  });

  it('generates 1,000 pages quickly and small', () => {
    const t0 = performance.now();
    const big = makeSyntheticPdf({ pages: 1000 });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(budgetMs(1500));
    expect(big.length).toBeLessThan(3_000_000);
  });
});

describe('makeSyntheticPdf with pdf.js', () => {
  it('reads pages, text, outline and annotations', async () => {
    const doc = await open(makeSyntheticPdf(full));
    expect(doc.numPages).toBe(4);
    const t1 = await pageText(doc, 1);
    expect(t1).toContain('Tessera reads this synthetic document.');
    expect(t1).toContain('page 1 marker');
    expect(t1).toContain('Synthetic Title');
    expect(await pageText(doc, 3)).toContain('page 3 marker');
    expect(await pageText(doc, 2)).toContain('Figure 2');
    const meta = await doc.getMetadata();
    expect((meta.info as { Title?: string }).Title).toBe('Synthetic Title');

    const outline = await doc.getOutline();
    expect(outline!.map((o) => o.title)).toEqual(['Intro', 'Middle', 'End']);
    expect(outline![1].items.map((o) => o.title)).toEqual(['Detail']);

    const links = (await (await doc.getPage(1)).getAnnotations()).filter((a) => a.subtype === 'Link');
    expect(links).toHaveLength(2);
    expect(links.some((a) => a.dest)).toBe(true);
    expect(links.find((a) => a.url)!.url).toBe('https://example.com/a(b)');

    const marks = await (await doc.getPage(2)).getAnnotations();
    const hl = marks.find((a) => a.subtype === 'Highlight')!;
    expect(hl.contentsObj?.str ?? hl.contents).toBe('Marked (text)');
    expect(marks.some((a) => a.subtype === 'Text')).toBe(true);
  });

  it('requires the password of an encrypted file', async () => {
    const bytes = makeSyntheticPdf({ pages: 3, title: 'Secret', userPassword: 'hunter2', outline: [{ title: 'Only', page: 1 }], annotations: [full.annotations[0]] });
    await expect(open(bytes)).rejects.toMatchObject({ name: 'PasswordException' });
    await expect(open(bytes, 'wrong')).rejects.toMatchObject({ name: 'PasswordException' });
    const doc = await open(bytes, 'hunter2');
    expect(doc.numPages).toBe(3);
    expect(await pageText(doc, 1)).toContain('Tessera reads this synthetic document.');
    expect((await doc.getOutline())![0].title).toBe('Only');
    const meta = await doc.getMetadata();
    expect((meta.info as { Title?: string }).Title).toBe('Secret');
  });
});
