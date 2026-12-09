import { describe, expect, test, vi } from 'vitest';

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  PDFWorker: class {},
  AnnotationMode: { ENABLE: 1 },
  AnnotationType: {},
  TextLayer: class {},
  getDocument: () => ({ promise: Promise.resolve({ numPages: 1 }) }),
}));

// The feed hands text to the search index through `feedIndexedText`; record what it sends.
const fed = vi.hoisted(() => [] as { path: string; text: string }[]);
vi.mock('@/core/metadata', () => ({ feedIndexedText: (_cache: unknown, items: { path: string; text: string }[]) => fed.push(...items) }));

import { escapePdfText } from '@/features/pdf/escape';
import { capScale, MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE } from '@/features/pdf/reader';
import { generatedLines, isSidecarText, parseSidecar, serializeSidecar, upsertAnnotation, type PdfAnnotation } from '@/features/pdf/sidecar';
import { openPdfLink, PdfController } from '@/features/pdf/controller';
import { PdfSearchFeed, type FeedStore } from '@/features/pdf/searchFeed';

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

describe('canvas limits', () => {
  test('a tiny crop at a wide embed stays within the pixel and side limits', () => {
    // A 32-point box drawn 900 pixels wide at 2x would want 56 times its size.
    const s = capScale(32, 32, (900 / 32) * 2);
    expect(32 * s * 32 * s).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(32 * s).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  });

  test('a very tall, narrow page is held under the side limit', () => {
    const s = capScale(10, 20_000, 2);
    expect(20_000 * s).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  });

  test('an ordinary page keeps its requested scale', () => {
    expect(capScale(612, 792, 2)).toBe(2);
  });
});

describe('hand-edited sidecars', () => {
  const base = () => serializeSidecar(PDF, upsertAnnotation(upsertAnnotation(parseSidecar(''), ann('a1')), ann('b2', { page: 2, type: 'area', quote: undefined, chars: undefined })));

  test('a note with paragraphs, a list and a fenced block round-trips unchanged', () => {
    const note = ['First paragraph.', '', '- item one', '- item two', '', '```js', 'const a = 1;', '', 'const b = 2;', '```'].join('\n');
    const text = serializeSidecar(PDF, upsertAnnotation(parseSidecar(''), ann('a1', { note })));
    expect(parseSidecar(text).annotations[0].note).toBe(note);
    expect(serializeSidecar(PDF, parseSidecar(text))).toBe(text);
  });

  test('a note typed straight under an area embed and its link survives', () => {
    const edited = base().replace(/(\n\[\[[^\n]*annotation=b2[^\n]*\]\])/, '$1\nThe chart shows the dip.');
    expect(serializeSidecar(PDF, parseSidecar(edited))).toContain('The chart shows the dip.');
  });

  test('text typed between annotations is kept verbatim, blank lines included', () => {
    const edited = base().replace('## Page 2', 'A loose remark.\n\nSecond line of it.\n\n## Page 2');
    expect(serializeSidecar(PDF, parseSidecar(edited))).toContain('A loose remark.\n\nSecond line of it.');
  });

  test('a note that only shares the name is recognized as not a sidecar', () => {
    expect(isSidecarText('# Reading notes\n\n## Page 1\n\nMine.\n')).toBe(false);
    expect(isSidecarText(base())).toBe(true);
    expect(isSidecarText('---\ntessera-annotations: 1\n---\n')).toBe(true);
  });

  test('an id that would break a link is kept as text and not read as an annotation', () => {
    const line = `<!-- tessera-annotation ${JSON.stringify({ id: 'x]]|y', type: 'highlight', color: 'yellow', page: 1, rects: [] })} -->`;
    const s = parseSidecar(`---\ntessera-annotations: 1\n---\n\n${line}\n> q\n`);
    expect(s.annotations).toEqual([]);
    expect(serializeSidecar(PDF, s)).toContain(line);
  });
});

describe('hostile text from a PDF', () => {
  const cases = [
    '<img src="https://evil.example/a.png">',
    '<script>alert(1)</script>',
    '![[Private/diary.md]]',
    '[[Private/diary.md]]',
    '[label](https://evil.example)',
    '![x](https://evil.example/b.png)',
    'https://evil.example/c',
    'www.evil.example',
    'mail me@evil.example',
    '#secret-tag',
    '$x^2$ and $$y$$',
    '%% hidden %%',
    '`code` and ==mark== and ~~gone~~',
    '- a list',
    '1. numbered',
    '> nested quote',
    '&lt;img&gt; entity',
    'a | table | row',
    '^block-id',
  ];

  test.each(cases)('%s keeps no live Markdown or HTML', (raw) => {
    const out = escapePdfText(raw);
    expect(out).not.toMatch(/<[a-z/!]/i);
    expect(out).not.toMatch(/(^|[^\\])\[\[/);
    expect(out).not.toMatch(/(^|[^\\])!\\?\[/);
    expect(out).not.toMatch(/(^|[^\\])\]\(/);
    expect(out).not.toMatch(/(^|[^\\])#\S/);
    expect(out).not.toMatch(/(^|[^\\])[$`|^]/);
    expect(out).not.toMatch(/(^|[^\\])%%/);
    expect(out).not.toMatch(/https?:\/\//);
    expect(out).not.toMatch(/(^|[^\\])www\.[a-z]/i);
    expect(out).not.toMatch(/^([-+>]|\d+\.)/);
    expect(out).not.toMatch(/&(?!amp;|lt;|gt;)/);
  });

  test('the quote line holds one back link and nothing else live', () => {
    const line = generatedLines(PDF, ann('a1', { quote: { exact: '![[Private/diary.md]] [[x]] <b>', prefix: '', suffix: '' } }))[0];
    expect(line.match(/(^|[^\\])\[\[/g)).toHaveLength(1);
    expect(line).toMatch(/\[\[Papers\/Paper\.pdf#page=1&annotation=a1\|p\. 1\]\]$/);
  });
});

function stubApp() {
  return {
    vault: { exists: () => false, files: () => [], on: () => () => {}, cacheName: 'gaps', create: async () => {}, read: async () => '' },
    metadata: { backlinks: () => [] },
    ui: { notice: () => {} },
    workspace: {},
  } as never;
}

describe('re-anchoring', () => {
  const setup = (text: string) => {
    const ctl = new PdfController(stubApp(), {} as never, PDF);
    ctl.store.add(ann('a1'));
    ctl.store.setFingerprint('old');
    ctl.doc = { fingerprints: ['new'] } as never;
    ctl.reader = {
      numPages: 3,
      text: async () => ({ text: { text, starts: [0] }, items: [] }),
      rangeRects: async () => [[90, 500, 310, 512]],
      layers: () => null,
      viewport: () => null,
      readyPages: () => [],
    } as never;
    return ctl;
  };

  test('re-placing is not an undo step', async () => {
    const ctl = setup('0123456789the quoted passage after');
    const undoBefore = ctl.store.canUndo();
    ctl.startReanchor();
    await ctl.reanchorAll();
    expect(ctl.store.get('a1')!.rects).toEqual([[90, 500, 310, 512]]);
    expect(ctl.reanchored()).toBe(1);
    ctl.store.undo();
    // Undo takes back the user's last edit (adding a1), never only the move.
    expect(undoBefore).toBe(true);
    expect(ctl.store.get('a1')).toBeUndefined();
    await ctl.store.dispose();
  });

  test('a quote that is gone is counted and keeps its old boxes', async () => {
    const ctl = setup('nothing of the sort on this page');
    ctl.startReanchor();
    await ctl.reanchorAll();
    expect(ctl.unplaced()).toBe(1);
    expect(ctl.store.get('a1')!.rects).toEqual([[72, 600, 300, 612]]);
    await ctl.store.dispose();
  });
});

describe('search feed cache', () => {
  function memStore() {
    const m = new Map<string, unknown>();
    const store: FeedStore = {
      get: async <T,>(k: string) => m.get(k) as T | undefined,
      set: async (k, v) => void m.set(k, structuredClone(v)),
      del: async (k) => void m.delete(k),
    };
    return { m, store };
  }

  function feedApp(files: { path: string; bytes: Uint8Array; mtime: number }[]) {
    const handlers: Record<string, ((...a: unknown[]) => void)[]> = {};
    fed.length = 0;
    const emitted = fed;
    const entry = (f: (typeof files)[number]) => ({ path: f.path, isFolder: false, stat: { mtime: f.mtime, ctime: 0, size: f.bytes.length } });
    const reads: string[] = [];
    const app = {
      vault: {
        cacheName: 'feed',
        files: () => files.map(entry),
        get: (p: string) => {
          const f = files.find((x) => x.path === p);
          return f ? entry(f) : null;
        },
        readBinary: async (p: string) => {
          reads.push(p);
          return files.find((x) => x.path === p)!.bytes;
        },
        on: (ev: string, fn: (...a: unknown[]) => void) => {
          (handlers[ev] ??= []).push(fn);
          return () => {};
        },
      },
      metadata: {},
    } as never;
    const fire = (ev: string, ...a: unknown[]) => handlers[ev]?.forEach((h) => h(...a));
    return { app, emitted, reads, fire };
  }

  const bytes = (s: string) => new TextEncoder().encode(s);

  test('evicts the least recently used text, not the oldest', async () => {
    const files = [
      { path: 'a.pdf', bytes: bytes('A'), mtime: 1 },
      { path: 'b.pdf', bytes: bytes('B'), mtime: 1 },
    ];
    const { store, m } = memStore();
    const env = feedApp(files);
    let feed = new PdfSearchFeed(env.app, { store, maxCached: 2, extract: async (b) => ({ text: new TextDecoder().decode(b), pages: 1, truncated: false }) });
    await feed.idle;
    expect(env.emitted.map((e) => e.text).sort()).toEqual(['A', 'B']);
    feed.dispose();
    // A later session uses a.pdf again, then a third file arrives.
    await new Promise((r) => setTimeout(r, 5));
    files.splice(1, 1);
    feed = new PdfSearchFeed(env.app, { store, maxCached: 2, extract: async (b) => ({ text: new TextDecoder().decode(b), pages: 1, truncated: false }) });
    await feed.idle;
    await new Promise((r) => setTimeout(r, 5));
    files.push({ path: 'c.pdf', bytes: bytes('C'), mtime: 1 });
    env.fire('create', { path: 'c.pdf', isFolder: false, stat: { mtime: 1, ctime: 0, size: 1 } });
    await new Promise((r) => setTimeout(r, 20));
    await feed.idle;
    const texts = [...m.entries()].filter(([k]) => k.startsWith('hash:')).map(([, v]) => (v as { text: string }).text).sort();
    expect(texts).toEqual(['A', 'C']);
    feed.dispose();
  });

  test('a file that cannot be read is remembered and not parsed again', async () => {
    const files = [{ path: 'locked.pdf', bytes: bytes('locked'), mtime: 5 }];
    const { store } = memStore();
    const env = feedApp(files);
    const extract = vi.fn(async () => {
      throw new Error('PasswordException');
    });
    let feed = new PdfSearchFeed(env.app, { store, extract });
    await feed.idle;
    feed.dispose();
    feed = new PdfSearchFeed(env.app, { store, extract });
    await feed.idle;
    feed.dispose();
    expect(extract).toHaveBeenCalledTimes(1);
    expect(env.reads).toEqual(['locked.pdf']);
    expect(env.emitted).toEqual([]);
  });

  test('deleting and renaming a PDF moves or drops its path record', async () => {
    const files = [{ path: 'a.pdf', bytes: bytes('A'), mtime: 1 }];
    const { store, m } = memStore();
    const env = feedApp(files);
    const feed = new PdfSearchFeed(env.app, { store, extract: async () => ({ text: 'A', pages: 1, truncated: false }) });
    await feed.idle;
    env.fire('rename', { path: 'b.pdf', isFolder: false, stat: { mtime: 1, ctime: 0, size: 1 } }, 'a.pdf');
    await new Promise((r) => setTimeout(r, 5));
    expect(m.has('path:a.pdf')).toBe(false);
    expect(m.has('path:b.pdf')).toBe(true);
    env.fire('delete', { path: 'b.pdf', isFolder: false, stat: { mtime: 1, ctime: 0, size: 1 } });
    await new Promise((r) => setTimeout(r, 5));
    expect(m.has('path:b.pdf')).toBe(false);
    feed.dispose();
  });
});

describe('links from a PDF', () => {
  const win = () => {
    const opened: string[] = [];
    const events: string[] = [];
    const w = { open: (u: string) => void opened.push(u), dispatchEvent: (e: Event) => (events.push(e.type), true) } as unknown as Window;
    return { w, opened, events };
  };

  test.each(['tessera://open?vault=v&file=x', 'obsidian://new?file=x&content=y', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<b>x</b>', '//evil.example/x', 'ftp://example.com/f', 'tel:123'])(
    '%s opens nothing and reaches no app handler',
    (url) => {
      const { w, opened, events } = win();
      expect(openPdfLink(url, w)).toBe(false);
      expect(opened).toEqual([]);
      expect(events).toEqual([]);
    },
  );

  test.each(['https://example.com/a', 'http://example.com/b', 'mailto:someone@example.com'])('%s opens in the browser', (url) => {
    const { w, opened, events } = win();
    expect(openPdfLink(url, w)).toBe(true);
    expect(opened).toEqual([url]);
    expect(events).toEqual([]);
  });
});
