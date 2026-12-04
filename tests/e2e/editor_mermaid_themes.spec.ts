import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, ORIGIN, test } from './harness';
import { MERMAID_DIAGRAMS, mermaidNote } from './fixtures/wp2/mermaid_note';

// Element screenshots of every diagram in each theme, for visual review.
const SHOTS = join(process.env.TMPDIR ?? tmpdir(), 'wp2-shots', 'mermaid');
const N = MERMAID_DIAGRAMS.length;
const NOTE = 'Diagram gallery.md';

test.use({ viewport: { width: 1440, height: 900 } });

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.waitForSelector('#tessera-theme', { state: 'attached' });
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function setTheme(page: Page, scheme: 'light' | 'dark', name: string): Promise<void> {
  await page.evaluate(([s, n]) => {
    window.__tessera!.settings.set('appearance', 'theme', s as 'dark');
    window.__tessera!.settings.set('appearance', 'themeName', n as 'dark');
  }, [scheme, name]);
  await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
  if (name) await expect.poll(() => page.evaluate(() => document.getElementById('tessera-theme')?.textContent?.length ?? 0)).toBeGreaterThan(0);
  else await expect.poll(() => page.evaluate(() => document.getElementById('tessera-theme')?.textContent ?? '')).toBe('');
}

async function openNote(page: Page, mode: 'reading' | 'live'): Promise<void> {
  await page.evaluate(async ([path, body]) => {
    await window.__tessera!.vault.create(path, body).catch(() => undefined);
  }, [NOTE, mermaidNote()]);
  await page.evaluate(([path, m]) => window.__tessera!.workspace.openFile(path, { state: { mode: m } }), [NOTE, mode]);
}

/** Waits until every diagram rendered with one theme, different from `previous` when given. Returns that theme hash. */
async function settled(page: Page, previous?: string): Promise<string> {
  let hash = '';
  await expect.poll(async () => {
    const s = await page.evaluate(() => {
      const els = [...document.querySelectorAll<HTMLElement>('.md-reading .md-mermaid')];
      return { rendered: els.filter((e) => e.classList.contains('is-rendered')).length, errors: els.filter((e) => e.classList.contains('is-error')).length, themes: [...new Set(els.map((e) => e.dataset.mermaidTheme ?? ''))] };
    });
    hash = s.themes.length === 1 ? s.themes[0] : '';
    return s.rendered + s.errors === N && s.themes.length === 1 && hash !== '' && hash !== previous;
  }, { timeout: 60_000, intervals: [250] }).toBe(true);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return hash;
}

interface ContrastRow { type: string; text: string; ratio: number; color: string; fill: string }

/**
 * For every label in every diagram, finds the topmost filled shape under its center (by geometry,
 * so pointer-events do not matter) and computes the WCAG ratio between the drawn text color and
 * the drawn fill, compositing opacity over the page background.
 */
function measureContrast(page: Page): Promise<ContrastRow[]> {
  return page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] | null => {
      if (!css || css === 'none' || css.startsWith('url(')) return null;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const over = (c: number[], alpha: number, base: number[]) => [0, 1, 2].map((i) => c[i] * alpha + base[i] * (1 - alpha));
    let bg = [255, 255, 255];
    for (let e: Element | null = document.querySelector('.md-reading'); e; e = e.parentElement) {
      const c = rgba(getComputedStyle(e).backgroundColor);
      if (c && c[3] > 0.5) {
        bg = c.slice(0, 3);
        break;
      }
    }
    const opacityChain = (el: Element, stop: Element) => {
      let o = 1;
      for (let e: Element | null = el; e && e !== stop.parentElement; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity || '1');
      return o;
    };
    const rows: { type: string; text: string; ratio: number; color: string; fill: string }[] = [];
    for (const host of document.querySelectorAll<HTMLElement>('.md-reading .md-mermaid.is-rendered')) {
      const svg = host.querySelector<SVGSVGElement>('.md-mermaid-scroll > svg');
      if (!svg) continue;
      const type = svg.getAttribute('aria-roledescription') ?? '?';
      const shapes = [...svg.querySelectorAll<SVGGeometryElement>('rect, path, circle, ellipse, polygon')].filter((s) => !s.closest('defs, clipPath, mask, marker, symbol, pattern'));
      const labels: { el: Element; color: string; box: DOMRect }[] = [];
      // Sequence numbers sit on marker circles, which are not shapes in the tree.
      for (const t of svg.querySelectorAll('text:not(.sequenceNumber), tspan')) {
        if (!t.textContent?.trim() || t.closest('foreignObject') || t.querySelector('tspan')) continue;
        labels.push({ el: t, color: getComputedStyle(t).fill, box: t.getBoundingClientRect() });
      }
      for (const fo of svg.querySelectorAll('foreignObject')) {
        for (const n of fo.querySelectorAll('span, p, div')) {
          if (n.children.length || !n.textContent?.trim()) continue;
          labels.push({ el: n, color: getComputedStyle(n).color, box: n.getBoundingClientRect() });
        }
      }
      for (const l of labels) {
        if (l.box.width < 1 || l.box.height < 1) continue;
        if (getComputedStyle(l.el).visibility === 'hidden' || opacityChain(l.el, svg) < 0.05) continue;
        const cx = l.box.left + l.box.width / 2;
        const cy = l.box.top + l.box.height / 2;
        let under: number[] = bg;
        let fillCss = 'page';
        for (const s of shapes) {
          if (s.contains(l.el)) continue;
          const cs = getComputedStyle(s);
          const fill = rgba(cs.fill);
          if (!fill || fill[3] === 0 || cs.display === 'none' || cs.visibility === 'hidden') continue;
          const m = s.getScreenCTM();
          if (!m || typeof s.isPointInFill !== 'function') continue;
          const p = new DOMPoint(cx, cy).matrixTransform(m.inverse());
          if (!s.isPointInFill(p)) continue;
          // Later shapes paint over earlier ones: keep compositing in document order.
          under = over(fill, fill[3] * parseFloat(cs.fillOpacity || '1') * opacityChain(s, svg), under);
          fillCss = cs.fill;
        }
        const text = rgba(l.color);
        if (!text) continue;
        const drawn = over(text, text[3] * opacityChain(l.el, svg), under);
        rows.push({ type, text: (l.el.textContent ?? '').trim().slice(0, 30), ratio: Math.round(ratio(drawn, under) * 100) / 100, color: l.color, fill: fillCss });
      }
    }
    return rows;
  });
}

/** Diagram types whose labels sit on filled shapes the theme colors: these must reach 4.5:1. */
const FILLED = ['pie', 'mindmap', 'timeline', 'kanban', 'gitGraph', 'flowchart-v2', 'sequence', 'classDiagram', 'stateDiagram', 'er', 'requirement', 'journey', 'quadrantChart', 'block', 'packet', 'c4', 'treemap', 'xychart', 'cynefin', 'eventmodeling', 'venn', 'architecture', 'usecase', 'swimlane'];

async function shoot(page: Page, tag: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(0, 0);
  const blocks = page.locator('.md-reading .md-mermaid');
  for (let i = 0; i < N; i++) {
    const el = blocks.nth(i);
    await el.scrollIntoViewIfNeeded();
    await el.screenshot({ path: join(SHOTS, `${tag}-${String(i + 1).padStart(2, '0')}-${MERMAID_DIAGRAMS[i].type}.png`), animations: 'disabled' });
  }
}

async function checkLayout(page: Page): Promise<void> {
  const clipped = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.md-reading .md-mermaid.is-rendered')].flatMap((host, i) => {
    const scroller = host.querySelector<HTMLElement>('.md-mermaid-scroll')!;
    scroller.scrollLeft = 0;
    const svg = scroller.querySelector('svg')!.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    return svg.left < box.left - 0.5 ? [`#${i + 1} ${svg.left} < ${box.left}`] : [];
  }));
  expect(clipped).toEqual([]);
}

const THEMES: [string, 'light' | 'dark', string][] = [
  ['default', 'light', ''],
  ['default', 'dark', ''],
  ['flexoki', 'light', 'builtin:flexoki'],
  ['flexoki', 'dark', 'builtin:flexoki'],
  ['github', 'dark', 'builtin:github'],
  ['catppuccin', 'dark', 'builtin:catppuccin'],
  ['border', 'light', 'builtin:border'],
];

for (const [label, scheme, name] of THEMES) {
  test(`mermaid gallery renders legibly in ${label} ${scheme}`, async ({ app: page }) => {
    test.setTimeout(180_000);
    await boot(page);
    await setTheme(page, scheme, name);
    await openNote(page, 'reading');
    await settled(page);
    const errors = await page.locator('.md-reading .md-mermaid.is-error').evaluateAll((els) => els.map((e) => e.textContent?.slice(0, 300)));
    expect(errors).toEqual([]);
    await expect(page.locator('.md-reading .md-mermaid.is-rendered')).toHaveCount(N);
    await checkLayout(page);
    await shoot(page, `${label}-${scheme}`);
    const rows = await measureContrast(page);
    const filled = rows.filter((r) => FILLED.includes(r.type));
    const failing = filled.filter((r) => r.ratio < 4.5);
    const min = filled.reduce((m, r) => Math.min(m, r.ratio), Infinity);
    const others = rows.filter((r) => !FILLED.includes(r.type) && r.ratio < 4.5);
    test.info().annotations.push({ type: 'contrast', description: `${label} ${scheme}: min ${min} over ${filled.length} labels; other types below 4.5: ${JSON.stringify(others.slice(0, 12))}` });
    console.log(`[contrast] ${label} ${scheme}: min ${min} over ${filled.length} labels; failing ${JSON.stringify(failing.slice(0, 20))}; other types below 4.5: ${JSON.stringify(others.slice(0, 12))}`);
    expect(failing).toEqual([]);
    for (const t of ['pie', 'mindmap']) expect(filled.some((r) => r.type === t && r.fill !== 'page'), `${t} labels sit on fills`).toBe(true);
  });
}

test('switching themes in place re-renders diagrams without reload', async ({ app: page }) => {
  test.setTimeout(150_000);
  await boot(page);
  await setTheme(page, 'dark', 'builtin:flexoki');
  await openNote(page, 'reading');
  const flexoki = await settled(page);
  const pieFill = () => page.locator('.md-reading .md-mermaid.is-rendered svg path.pieCircle').first().evaluate((p) => getComputedStyle(p).fill);
  const before = await pieFill();
  // Only the theme stylesheet changes: the scheme stays dark.
  await setTheme(page, 'dark', 'builtin:github');
  const github = await settled(page, flexoki);
  expect(await pieFill()).not.toBe(before);
  const rows = (await measureContrast(page)).filter((r) => FILLED.includes(r.type));
  expect(rows.filter((r) => r.ratio < 4.5)).toEqual([]);
  await setTheme(page, 'light', '');
  await settled(page, github);
  expect(await page.locator('.md-reading .md-mermaid.is-error').count()).toBe(0);
});

test('live preview renders diagrams at the reading-view size', async ({ app: page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await setTheme(page, 'light', '');
  await openNote(page, 'reading');
  await settled(page);
  const widths = async (scope: string) => page.evaluate((s) => Object.fromEntries([...document.querySelectorAll<HTMLElement>(`${s} .md-mermaid.is-rendered`)].slice(0, 6).map((el) => {
    const svg = el.querySelector('.md-mermaid-scroll > svg')!;
    return [svg.getAttribute('aria-roledescription'), Math.round(svg.getBoundingClientRect().width)];
  })) as Record<string, number>, scope);
  const reading = await widths('.md-reading');
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { state: { mode: 'live' } }), NOTE);
  await expect(page.locator('.lp-rendered .md-mermaid.is-rendered').first()).toBeAttached({ timeout: 30_000 });
  await expect.poll(async () => Object.keys(await widths('.lp-rendered')).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  const live = await widths('.lp-rendered');
  for (const [type, w] of Object.entries(live)) if (type in reading) expect(Math.abs(w - reading[type]), type).toBeLessThanOrEqual(2);
  // The toolbar must not cover the live-preview "Edit source" button.
  const first = page.locator('.lp-rendered').filter({ has: page.locator('.md-mermaid.is-rendered') }).first();
  await first.hover();
  const [bar, edit] = await Promise.all([first.locator('.md-mermaid-toolbar').boundingBox(), first.locator('.lp-rendered-edit').boundingBox()]);
  expect(bar && edit && bar.x + bar.width <= edit.x).toBe(true);
  mkdirSync(SHOTS, { recursive: true });
  await first.screenshot({ path: join(SHOTS, 'live-preview-light-flowchart.png') });
});

test('diagram toolbar copies the source and opens a zoomable viewer', async ({ app: page, isMobile }) => {
  test.setTimeout(120_000);
  await boot(page);
  await setTheme(page, 'light', '');
  await openNote(page, 'reading');
  await settled(page);
  await page.evaluate(() => {
    const w = window as unknown as { __copied: string };
    w.__copied = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { w.__copied = t; } } });
  });
  const block = page.locator('.md-reading .md-mermaid.is-rendered').first();
  const bar = block.locator('.md-mermaid-toolbar');
  await page.mouse.move(0, 0);
  await block.scrollIntoViewIfNeeded();
  // Touch screens cannot hover, so the mobile toolbar stays faintly visible.
  await expect.poll(() => bar.evaluate((e) => getComputedStyle(e).opacity)).toBe(isMobile ? '0.4' : '0');
  await block.hover();
  await expect.poll(() => bar.evaluate((e) => getComputedStyle(e).opacity)).toBe('1');

  await bar.getByRole('button', { name: 'Copy source' }).click();
  expect(await page.evaluate(() => (window as unknown as { __copied: string }).__copied)).toBe(MERMAID_DIAGRAMS[0].source);
  await expect(bar.locator('.md-mermaid-copy.is-copied')).toHaveCount(1);

  const expand = bar.getByRole('button', { name: 'View larger' });
  await expand.click();
  const modal = page.locator('.md-mermaid-modal');
  await expect(modal).toBeVisible();
  await expect(page.locator('.md-mermaid-modal-backdrop')).toHaveCSS('z-index', '60');
  const canvas = modal.locator('.md-mermaid-canvas');
  await expect.poll(() => canvas.evaluate((e) => e.style.transform)).not.toBe('');
  const t0 = await canvas.evaluate((e) => e.style.transform);
  const stage = await modal.locator('.md-mermaid-stage').boundingBox();
  await page.mouse.move(stage!.x + stage!.width / 2, stage!.y + stage!.height / 2);
  await page.mouse.wheel(0, -300);
  await expect.poll(() => canvas.evaluate((e) => e.style.transform)).not.toBe(t0);
  const t1 = await canvas.evaluate((e) => e.style.transform);
  await page.mouse.down();
  await page.mouse.move(stage!.x + stage!.width / 2 + 60, stage!.y + stage!.height / 2 + 30, { steps: 4 });
  await page.mouse.up();
  expect(await canvas.evaluate((e) => e.style.transform)).not.toBe(t1);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, 'viewer-light.png') });
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(expand).toBeFocused();

  // Backdrop click closes too.
  await block.hover();
  await expand.click();
  await expect(modal).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(modal).toHaveCount(0);
});
