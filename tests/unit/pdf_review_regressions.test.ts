// Review findings for wt/pdf-annotation. Runner: vitest (`npx vitest run <this file>`).
// Each test asserts the correct behavior and fails on the branch as reviewed.
import { describe, expect, test, vi } from 'vitest';

const getDocument = vi.fn();
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  PDFWorker: class {},
  AnnotationMode: { ENABLE: 1 },
  AnnotationType: {},
  TextLayer: class {},
  getDocument: (p: unknown) => {
    getDocument(p);
    return { promise: Promise.resolve({ numPages: 1 }) };
  },
}));

import { openPdf } from '@/features/pdf/engine';
import { generatedLines, parseSidecar, serializeSidecar, upsertAnnotation, type PdfAnnotation } from '@/features/pdf/sidecar';
import { formatPdfSubpath, parsePdfSubpath } from '@/features/pdf/links';
import { PdfController } from '@/features/pdf/controller';
import { MemoryFS } from '@/core/fs/memory';

const PDF = 'Papers/Paper.pdf';
const ann = (id: string, over: Partial<PdfAnnotation> = {}): PdfAnnotation => ({
  id,
  type: 'highlight',
  color: 'yellow',
  page: 1,
  rects: [[72, 600, 300, 612]],
  quote: { exact: 'the quoted passage', prefix: 'before ', suffix: ' after' },
  chars: [10, 28],
  note: '',
  created: '2026-01-01T00:00:00.000Z',
  modified: '2026-01-01T00:00:00.000Z',
  ...over,
});

function stubApp() {
  return {
    vault: { exists: () => false, files: () => [], on: () => () => {}, cacheName: 'review', create: async () => {}, read: async () => '' },
    metadata: { backlinks: () => [] },
    ui: { notice: () => {} },
    workspace: {},
  } as never;
}

describe('engine', () => {
  test('openPdf hands PDF.js a copy, so a vault backend that returns its stored buffer is not detached (MemoryFS)', async () => {
    const fs = new MemoryFS('v');
    await fs.writeBinary('a.pdf', new Uint8Array([37, 80, 68, 70, 45]));
    const bytes = await fs.readBinary('a.pdf');
    await openPdf(bytes);
    const passed = (getDocument.mock.calls[0][0] as { data: Uint8Array }).data;
    // PDF.js transfers `data.buffer` to the worker; passing the vault's own array empties the file in memory.
    expect(passed.buffer).not.toBe((await fs.readBinary('a.pdf')).buffer);
  });
});

describe('sidecar data safety', () => {
  test('a note typed directly under the quote line (no blank line) survives a save', () => {
    const base = serializeSidecar(PDF, upsertAnnotation(parseSidecar(''), ann('a1')));
    const edited = base.replace(/(\n> the quoted passage[^\n]*)/, '$1\nMy thought typed by hand');
    const again = serializeSidecar(PDF, parseSidecar(edited));
    expect(again).toContain('My thought typed by hand');
  });

  test('a hand-written note named X.annotations.md keeps its headings, paragraphs and code blocks when Tessera saves into it', () => {
    const hand = ['# Reading notes', '', '## Page 1', '', 'Line a', 'Line b', '', '```', 'x = 1', '', 'y = 2', '```', ''].join('\n');
    const out = serializeSidecar(PDF, upsertAnnotation(parseSidecar(hand), ann('a1', { page: 3 })));
    expect(out).toContain('Line a\nLine b');
    expect(out).toContain('x = 1\n\ny = 2');
  });

  test('annotation ids read from a sidecar are ones the link parser accepts', () => {
    const line = `<!-- tessera-annotation ${JSON.stringify({ id: 'x]]|y', type: 'highlight', color: 'yellow', page: 1, rects: [] })} -->`;
    for (const a of parseSidecar(`${line}\n> q\n`).annotations) expect(parsePdfSubpath(formatPdfSubpath({ annotation: a.id })).annotation).toBe(a.id);
  });
});

describe('untrusted PDF text in generated Markdown', () => {
  const hostile = '![[Private/diary.md]] <img src="https://evil.example/beacon.png">';

  test('the sidecar quote line carries no raw HTML from the PDF', () => {
    expect(generatedLines(PDF, ann('a1', { quote: { exact: hostile, prefix: '', suffix: '' } })).join('\n')).not.toMatch(/<img/i);
  });

  test('Extract to note escapes embeds, wikilinks and HTML in quotes', async () => {
    const ctl = new PdfController(stubApp(), {} as never, PDF);
    ctl.store.add(ann('a1', { quote: { exact: hostile, prefix: '', suffix: '' } }));
    const md = ctl.extractMarkdown();
    await ctl.store.dispose();
    expect(md).not.toContain('![[Private/diary.md]]');
    expect(md).not.toMatch(/<img/i);
  });
});

describe('re-anchoring after the PDF changes', () => {
  test('a quote found at the same offsets in a re-laid-out PDF gets the new rectangles', async () => {
    const ctl = new PdfController(stubApp(), {} as never, PDF);
    ctl.store.add(ann('a1'));
    ctl.store.setFingerprint('old-version');
    const text = 'xxxxxxxxx the quoted passage after';
    const moved: [number, number, number, number][] = [[100, 400, 330, 412]];
    ctl.doc = { fingerprints: ['new-version'] } as never;
    ctl.reader = {
      numPages: 1,
      text: async () => ({ text: { text: 'x'.repeat(10) + 'the quoted passage' + text, starts: [0] }, items: [] }),
      rangeRects: async () => moved,
      layers: () => null,
      viewport: () => null,
      readyPages: () => [],
    } as never;
    ctl.startReanchor();
    await (ctl as unknown as { reanchorPage(i: number): Promise<void> }).reanchorPage(0);
    const rects = ctl.store.get('a1')!.rects;
    await ctl.store.dispose();
    expect(rects).toEqual(moved);
  });
});
