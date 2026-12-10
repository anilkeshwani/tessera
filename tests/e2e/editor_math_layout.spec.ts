import { test as base, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEditorFixture } from './fixtures/editor/build';

const ORIGIN = 'http://localhost:4173';
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.woff': 'font/woff' };
let outDir = '';
const shots = join(process.env.TESSERA_SHOTS ?? tmpdir(), 'tessera-math-shots');

const test = base.extend<{ fixturePage: Page }>({
  fixturePage: async ({ context, page }, use) => {
    await context.route(`${ORIGIN}/**`, async (route) => {
      let file = decodeURIComponent(new URL(route.request().url()).pathname);
      if (file === '/' || !extname(file)) file = '/index.html';
      try {
        await route.fulfill({ body: await readFile(join(outDir, file)), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
      } catch {
        await route.fulfill({ status: 404, body: 'not found' });
      }
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});

test.use({ viewport: { width: 1000, height: 3200 } });

test.beforeAll(async ({}, info) => {
  test.setTimeout(120_000);
  outDir = await buildEditorFixture(join(tmpdir(), 'tessera-editor-e2e', `math-fixture-${info.workerIndex}`));
});

async function open(page: Page, query: string, file = 'Math.md'): Promise<void> {
  // CodeMirror renders only the viewport, so a tall window puts every equation of the note in the DOM.
  await page.setViewportSize({ width: 1000, height: 3200 });
  await page.goto(`${ORIGIN}/?file=${file}&${query}`);
  await page.waitForFunction(() => window.fixture?.ready);
  await page.waitForSelector('.katex', { state: 'attached' });
  // Lazy KaTeX renders every equation in one pass; wait until the count stops changing.
  let last = -1;
  for (let i = 0; i < 20; i++) {
    const n = await page.locator('.katex').count();
    if (n === last) break;
    last = n;
    await page.waitForTimeout(250);
  }
}

interface Box { label: string; top: number; bottom: number; left: number; right: number; clientH: number; scrollH: number; clientW: number; scrollW: number; boxH: number; overflowX: string; contentTop: number; contentBottom: number; contentLeft: number; contentRight: number; text: string }

/** Measures each display equation: its visible (padding) box against the union of every rendered KaTeX glyph box. */
async function measureBlocks(page: Page, selector: string): Promise<Box[]> {
  return page.evaluate((sel) => {
    return [...document.querySelectorAll<HTMLElement>(sel)].map((w) => {
      const r = w.getBoundingClientRect();
      const visTop = r.top + w.clientTop;
      const visLeft = r.left + w.clientLeft;
      let t = Infinity, b = -Infinity, l = Infinity, rr = -Infinity;
      const add = (c: DOMRect): void => {
        if (c.width === 0 && c.height === 0) return;
        t = Math.min(t, c.top); b = Math.max(b, c.bottom); l = Math.min(l, c.left); rr = Math.max(rr, c.right);
      };
      // Only painted boxes count: glyph text, rules and SVG. Struts and spacers overflow by design.
      for (const el of w.querySelectorAll<HTMLElement>('.katex-html *')) {
        if (el.matches('svg, .frac-line, .rule, .overline-line, .underline-line, .hline, .clap > .inner')) add(el.getBoundingClientRect());
        for (const n of el.childNodes) {
          if (n.nodeType === 3 && n.textContent?.trim()) {
            const rg = document.createRange();
            rg.selectNodeContents(n);
            for (const c of rg.getClientRects()) add(c);
          }
        }
      }
      return {
        label: (w.dataset.tex ?? w.textContent ?? '').slice(0, 30), top: visTop, bottom: visTop + w.clientHeight, left: visLeft, right: visLeft + w.clientWidth,
        clientH: w.clientHeight, scrollH: w.scrollHeight, clientW: w.clientWidth, scrollW: w.scrollWidth, boxH: r.height, overflowX: getComputedStyle(w).overflowX,
        contentTop: t, contentBottom: b, contentLeft: l, contentRight: rr, text: w.textContent ?? '',
      };
    });
  }, selector);
}

const LIVE = '.lp-math-block';
const READ = '.md-rendered .md-math-block';

function key(b: Box & { tex: string }): string {
  return b.tex.replace(/\s+/g, ' ').trim();
}

/** TeX source of each equation, from KaTeX's own MathML annotation, so live and reading boxes can be paired. */
async function measureWithTex(page: Page, selector: string): Promise<(Box & { tex: string })[]> {
  const boxes = await measureBlocks(page, selector);
  const texes = await page.evaluate((sel) => [...document.querySelectorAll(sel)].map((w) => w.querySelector('annotation')?.textContent ?? ''), selector);
  return boxes.map((b, i) => ({ ...b, tex: texes[i] }));
}

function expectInside(boxes: Box[]): void {
  expect(boxes.length).toBeGreaterThanOrEqual(9);
  for (const b of boxes) {
    if (!Number.isFinite(b.contentTop)) continue; // error chips have no KaTeX glyphs
    const name = b.label;
    expect(b.contentTop, `${name} top`).toBeGreaterThanOrEqual(b.top - 0.5);
    expect(b.contentBottom, `${name} bottom`).toBeLessThanOrEqual(b.bottom + 0.5);
    expect(b.contentLeft, `${name} left`).toBeGreaterThanOrEqual(b.left - 0.5);
    if (b.scrollW > b.clientW + 1) expect(b.overflowX, `${name} scrolls`).toBe('auto');
    else expect(b.contentRight, `${name} right`).toBeLessThanOrEqual(b.right + 0.5);
  }
}

for (const theme of ['light', 'dark']) {
  test(`display math is never clipped in live preview and reading view (${theme})`, async ({ fixturePage: page }, info) => {
    const q = theme === 'dark' ? '&theme=dark' : '';
    await open(page, `mode=live${q}`);
    const live = await measureWithTex(page, LIVE);
    expectInside(live);
    await page.screenshot({ path: join(shots, `math-live-${theme}-${info.project.name}.png`) });

    await page.goto(`${ORIGIN}/?file=Math.md&mode=reading${q}`);
    await page.waitForSelector('.md-rendered .katex');
    await page.waitForTimeout(800);
    const read = await measureWithTex(page, READ);
    expectInside(read);
    await page.screenshot({ path: join(shots, `math-reading-${theme}-${info.project.name}.png`) });

    // Live preview and reading view give each top-level equation the same box.
    const readByTex = new Map(read.map((b) => [key(b), b]));
    let paired = 0;
    for (const b of live) {
      const r = readByTex.get(key(b));
      if (!r) continue;
      paired++;
      expect(Math.abs(b.boxH - r.boxH), `height of ${b.label}`).toBeLessThanOrEqual(3);
    }
    expect(paired).toBeGreaterThanOrEqual(8);
  });
}

test('the wide equation scrolls inside its block and the tag stays visible', async ({ fixturePage: page }) => {
  await open(page, 'mode=live');
  const wide = page.locator(`${LIVE}:has(annotation:text-matches("a_1 \\\\+ a_2"))`);
  const m = await wide.evaluate((w) => ({ sw: w.scrollWidth, cw: w.clientWidth, ox: getComputedStyle(w).overflowX, sh: w.scrollHeight, ch: w.clientHeight }));
  expect(m.sw).toBeGreaterThan(m.cw);
  expect(m.ox).toBe('auto');
  // The scrollbar belongs to the box, not to the content: nothing is scrollable vertically.
  expect(m.sh).toBeLessThanOrEqual(m.ch + 1);
  const tag = page.locator(`${LIVE} .katex-tag`).first();
  const [tb, bb] = await Promise.all([tag.boundingBox(), page.locator(`${LIVE}:has(.katex-tag)`).first().boundingBox()]);
  expect(tb!.x).toBeGreaterThanOrEqual(bb!.x);
  expect(tb!.x + tb!.width).toBeLessThanOrEqual(bb!.x + bb!.width + 1);
});

test('invalid TeX shows a muted chip in both views', async ({ fixturePage: page }) => {
  await open(page, 'mode=live');
  const chips = page.locator('.cm-content .md-math-error');
  await expect(chips).toHaveCount(2);
  await expect(page.locator('.cm-content .katex-error')).toHaveCount(0);
  const red = await chips.first().evaluate((el) => getComputedStyle(el).color);
  expect(red).not.toBe('rgb(204, 0, 0)');
  await page.goto(`${ORIGIN}/?file=Math.md&mode=reading`);
  await page.waitForSelector('.md-rendered .md-math-error');
  await expect(page.locator('.md-rendered .md-math-error')).toHaveCount(2);
  await expect(page.locator('.md-rendered .katex-error')).toHaveCount(0);
});

test('math in lists, callouts, quotes and table cells renders unclipped in both views', async ({ fixturePage: page }, info) => {
  const hosts: Record<string, string[]> = {
    'mode=live': ['.cm-line:has-text("List item with")', '.cm-line:has-text("Quote with")', '.lp-callout .callout', '.lp-table-widget td'],
    'mode=reading': ['.md-rendered li', '.md-rendered blockquote:not(.callout)', '.md-rendered .callout', '.md-rendered td'],
  };
  for (const [q, list] of Object.entries(hosts)) {
    await open(page, q);
    for (const host of list) {
      const rows = await page.locator(host).locator('.katex').evaluateAll((els) => els.map((el) => {
        const h = el.closest('td, .callout, .cm-line, li, blockquote')!.getBoundingClientRect();
        const a = el.getBoundingClientRect();
        return { top: a.top - h.top, bottom: h.bottom - a.bottom };
      }));
      expect(rows.length, `${q} ${host}`).toBeGreaterThanOrEqual(1);
      for (const r of rows) {
        expect(r.top, `${q} ${host} top`).toBeGreaterThanOrEqual(-1);
        expect(r.bottom, `${q} ${host} bottom`).toBeGreaterThanOrEqual(-1);
      }
    }
    await page.screenshot({ path: join(shots, `math-nested-${q.slice(5)}-${info.project.name}.png`) });
  }
});

test('clicks below a tall equation land on the clicked line', async ({ fixturePage: page }) => {
  await open(page, 'mode=live');
  // CodeMirror's height map must match the DOM for every line below the widgets: the offset between a line's block top and its drawn top stays constant.
  // The drawn top is the .cm-line box, because a glyph's top inside its line depends on the platform's font metrics.
  const diffs = await page.evaluate(() => {
    const view = (window as unknown as { findView(el: Element | null): any }).findView(document.querySelector('.cm-content'));
    const origin = view.scrollDOM.getBoundingClientRect().top - view.scrollDOM.scrollTop + view.documentPadding.top;
    const diffs: number[] = [];
    for (let n = 2; n <= view.state.doc.lines; n++) {
      const l = view.state.doc.line(n);
      const { node } = view.domAtPos(l.from);
      const line = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.cm-line');
      if (line) diffs.push(line.getBoundingClientRect().top - (view.lineBlockAt(l.from).top + origin));
    }
    return diffs;
  });
  expect(diffs.length).toBeGreaterThan(20);
  expect(Math.max(...diffs) - Math.min(...diffs)).toBeLessThan(2);
  const line = page.locator('.cm-line', { hasText: 'Closing paragraph' });
  await line.scrollIntoViewIfNeeded();
  const box = (await line.boundingBox())!;
  await page.mouse.click(box.x + 30, box.y + box.height / 2);
  await expect.poll(() => page.evaluate(() => document.getSelection()?.anchorNode?.textContent ?? '')).toContain('Closing paragraph');
});

test('$$ fenced inside a paragraph renders as display math', async ({ fixturePage: page }) => {
  await open(page, 'mode=live', 'MathInParagraph.md');
  await expect(page.locator('.cm-content .lp-math-block .katex-display')).toHaveCount(2);
  await expect(page.locator('.cm-content .lp-math-src, .cm-content .lp-math-src-line')).toHaveCount(0);
});

test('inline math grows its paragraph by under a third of a line and is not clipped', async ({ fixturePage: page }) => {
  const measure = async (lineSel: string, scope: string) => page.evaluate(([ls, sc]) => {
    const els = [...document.querySelectorAll<HTMLElement>(`${sc} ${ls}`)];
    const withMath = els.find((l) => l.textContent?.startsWith('Intro paragraph'))!;
    const plain = els.find((l) => l.textContent?.startsWith('Plain paragraph'))!;
    const box = withMath.getBoundingClientRect();
    const out = [...withMath.querySelectorAll<HTMLElement>('.katex')].map((k) => {
      const r = k.getBoundingClientRect();
      return Math.min(r.top - box.top, box.bottom - r.bottom);
    });
    return { grow: box.height - plain.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(plain).lineHeight), margin: Math.min(...out) };
  }, [lineSel, scope] as const);
  await open(page, 'mode=live');
  const live = await measure('.cm-line', '.cm-content');
  await open(page, 'mode=reading');
  const read = await measure('p', '.md-rendered');
  for (const m of [live, read]) {
    expect(m.grow).toBeLessThanOrEqual(m.lh / 3);
    expect(m.margin).toBeGreaterThanOrEqual(-1);
  }
});

test('no tall caret is drawn over the properties widget and inline title', async ({ fixturePage: page }) => {
  await page.goto(`${ORIGIN}/?file=Welcome.md&mode=live`);
  await page.waitForFunction(() => window.fixture?.ready);
  await page.waitForSelector('.lp-inline-title');
  await page.locator('.cm-content').focus();
  await page.keyboard.press('Control+Home');
  await page.waitForTimeout(300);
  for (const box of await page.locator('.cm-cursor').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(box).toBeLessThan(40);
});
