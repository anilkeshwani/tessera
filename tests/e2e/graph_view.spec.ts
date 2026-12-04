import { test, expect, type Page } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

let bundle: FixtureBundle;
const SHOTS = process.env.GRAPH_SHOTS_DIR;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

async function settle(page: Page) {
  await page.waitForFunction(() => {
    const host = document.querySelector('#main .gr-view') as unknown as { __graph?: { getStats(): { settled: boolean; alpha: number } } } | null;
    const s = host?.__graph?.getStats();
    return !!s && (s.settled || s.alpha < 0.02);
  }, null, { timeout: 20_000 });
  await page.waitForTimeout(150);
}

const stats = (page: Page) =>
  page.evaluate(() => (document.querySelector('#main .gr-view') as unknown as { __graph: { getStats(): Record<string, unknown> } }).__graph.getStats());

const nodePos = (page: Page, id: string) =>
  page.evaluate((id) => {
    const host = document.querySelector('#main .gr-view') as HTMLElement & { __graph: { screenPosition(id: string): { x: number; y: number } | null } };
    const p = host.__graph.screenPosition(id)!;
    const r = host.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, id);

test('graph view renders, filters, highlights and opens notes', async ({ context }, testInfo) => {
  // The spec drives hover and wheel input with a 300 px side panel, which leaves a phone 111 px of graph.
  // graph_mobile.spec.ts covers the phone layout.
  test.skip(testInfo.project.name === 'mobile', 'desktop pointer interactions');
  const errors: string[] = [];
  await routeGraphFixture(context, bundle);
  const page = await context.newPage();
  // Two side columns (local graph and settings) leave the canvas as wide as the old single column did.
  await page.setViewportSize({ width: 1600, height: 800 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__graphFixture' in window);
  // GRAPH_RENDERER=webgl forces WebGL2 even on software GL; the default picks per machine.
  await page.evaluate((renderer) => (window as any).__graphFixture.mount({ kind: 'clustered', n: 320, side: true, settings: true, renderer }), process.env.GRAPH_RENDERER);
  await expect(page.locator('#main .gr-status')).toContainText('nodes');
  await settle(page);

  // Labels fade in near the end of the entrance animation, which can outlast a small graph's layout.
  await page.waitForFunction(() => (document.querySelector('#main .gr-view') as any).__graph.getStats().labels > 0, null, { timeout: 3000 });
  const s = await stats(page);
  console.log('graph stats', JSON.stringify(s));
  expect(['webgl2', 'canvas2d']).toContain(s.renderer);
  expect(s.layoutInWorker).toBe(true);
  expect(s.labels).toBeGreaterThan(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-light-${s.renderer}.png` });

  // Pixels were drawn on the node canvas.
  // WebGL buffers are cleared after compositing, so read back inside the same frame as the draw.
  const painted = await page.evaluate(async () => {
    const host = document.querySelector('#main .gr-view') as any;
    host.__graph.request();
    await new Promise((r) => requestAnimationFrame(r));
    const c = document.querySelector('#main .gr-canvas') as HTMLCanvasElement;
    const tmp = document.createElement('canvas');
    tmp.width = c.width;
    tmp.height = c.height;
    const ctx = tmp.getContext('2d')!;
    ctx.drawImage(c, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 0) n++;
    return n;
  });
  expect(painted).toBeGreaterThan(200);

  // Hover a hub: neighbors highlight, the rest dims.
  const hub = await nodePos(page, 'Cognition/Cognition.md');
  await page.mouse.move(hub.x, hub.y);
  await expect(page.locator('#main .gr-stage')).toHaveClass(/is-hovering-node/);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-hover-${s.renderer}.png` });

  // Click opens the note; right-click shows the context menu.
  await page.mouse.click(hub.x, hub.y);
  expect(await page.evaluate(() => (window as any).__env.opened)).toContain('Cognition/Cognition.md');
  await page.mouse.click(hub.x, hub.y, { button: 'right' });
  await expect(page.locator('.fx-mock-menu')).toContainText('Open in new tab');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-menu.png` });
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);

  // Drag a node: it follows the pointer.
  const before = await nodePos(page, 'Typography/Typography.md');
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  await page.mouse.move(before.x + 60, before.y + 40, { steps: 6 });
  const during = await nodePos(page, 'Typography/Typography.md');
  await page.mouse.up();
  expect(Math.abs(during.x - (before.x + 60))).toBeLessThan(3);

  // Wheel zoom changes scale around the cursor.
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(400);

  // Search filter narrows the graph.
  const allText = await page.locator('#main .gr-status').textContent();
  await page.locator('#settings .ps-filter-input').fill('Astronomy');
  await expect(page.locator('#main .gr-status')).not.toHaveText(allText!, { timeout: 5000 });
  const filtered = await page.locator('#main .gr-status').textContent();
  expect(Number(filtered!.replace(/[^\d].*$/, ''))).toBeLessThan(Number(allText!.replace(/[^\d].*$/, '')));
  await page.locator('#settings .ps-filter-input').fill('');

  // Toggles: tags add nodes; settings persist through app.settings.
  await page.locator('#settings .gs-row', { hasText: 'Tags' }).locator('button').click();
  await page.waitForTimeout(700);
  const saved = await page.evaluate(() => (window as any).__env.app.settings.store.data.graph);
  expect(saved.global.showTags).toBe(true);

  // Groups section: add a colored group.
  await page.locator('#settings .ps-section-toggle', { hasText: 'Groups' }).click();
  await page.locator('#settings .gs-add').click();
  await page.locator('#settings .gs-group-query').fill('Gardening');
  await page.locator('#settings .gs-group-query').press('Enter');
  await page.locator('#settings .ps-section-toggle', { hasText: 'Forces' }).click();
  await settle(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-groups.png` });

  // Local graph pane follows the active file.
  await expect(page.locator('#side .gr-status')).toContainText('nodes');
  await page.evaluate(() => (window as any).__env.setActive('Astronomy/Astronomy.md'));
  await page.waitForTimeout(800);

  // Dark theme recolors through CSS variables, without rebuilding the graph.
  const noteLum = () =>
    page.evaluate(() => {
      const t = (document.querySelector('#main .gr-view') as any).__graph.currentTheme;
      return { node: t.note[0] + t.note[1] + t.note[2], bg: t.bg[0] + t.bg[1] + t.bg[2], text: t.text[0] + t.text[1] + t.text[2] };
    });
  const light = await noteLum();
  await page.evaluate(() => document.documentElement.classList.add('theme-dark'));
  await expect.poll(async () => (await noteLum()).bg).not.toBe(light.bg);
  const dark = await noteLum();
  expect(dark.bg).toBeLessThan(light.bg);
  expect(dark.text).toBeGreaterThan(light.text);
  expect(dark.node).not.toBe(light.node);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-dark.png` });

  expect(errors).toEqual([]);
});

test('graph settings live in the pane, not over the canvas', async ({ context }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop layout');
  const errors: string[] = [];
  await routeGraphFixture(context, bundle);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__graphFixture' in window);
  await page.evaluate(() => (window as any).__graphFixture.mount({ kind: 'clustered', n: 200, side: true, settings: true }));
  await expect(page.locator('#main .gr-status')).toContainText('nodes');
  await settle(page);

  // No overlay: the canvas holds one small settings button and fit, nothing else.
  await expect(page.locator('#main .gr-panel, #main .gr-panel-fab, #main .gs-pane, #main .gr-section')).toHaveCount(0);
  await expect(page.locator('#main .gr-view > *:not(.gr-stage):not(.gr-corner):not(.gr-status):not(.gr-empty):not(.gr-mosaic-toggle)')).toHaveCount(0);
  const btn = page.locator('#main .gr-corner-btn[aria-label="Graph settings"]');
  const box = await btn.boundingBox();
  const view = await page.locator('#main .gr-view').boundingBox();
  expect(box!.width).toBeLessThanOrEqual(30);
  expect(box!.x + box!.width).toBeGreaterThan(view!.x + view!.width - 60);
  expect(box!.y).toBeLessThan(view!.y + 20);
  await btn.click();
  expect(await page.evaluate(() => (window as any).__env.revealed)).toContain('graph-settings');

  // The pane edits the surface that was activated last.
  await expect(page.locator('#settings .gs-target')).toHaveText('Graph view');
  await page.locator('#side .gr-view').click({ position: { x: 20, y: 20 } });
  await expect(page.locator('#settings .gs-target')).toContainText('Local graph');
  await expect(page.locator('#settings [data-section="local"]')).toHaveCount(1);
  await expect(page.locator('#settings .gs-row', { hasText: 'Orphans' })).toHaveCount(0);
  await page.evaluate(() => (window as any).__env.setMainActive(false));
  await page.evaluate(() => (window as any).__env.setMainActive(true));
  await expect(page.locator('#settings .gs-target')).toHaveText('Graph view');
  await expect(page.locator('#settings [data-section="local"]')).toHaveCount(0);

  // A force change moves the layout without rebuilding the graph.
  await settle(page);
  await page.locator('#settings .ps-section-toggle', { hasText: 'Forces' }).click();
  const before = await nodePos(page, 'Cognition/Cognition.md');
  await page.locator('#settings input[aria-label="Link distance"]').evaluate((el: HTMLInputElement) => {
    el.value = '420';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#settings .gs-range', { hasText: 'Link distance' })).toContainText('420');
  await expect.poll(async () => {
    const p = await nodePos(page, 'Cognition/Cognition.md');
    return Math.hypot(p.x - before.x, p.y - before.y);
  }, { timeout: 8000 }).toBeGreaterThan(5);
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => (window as any).__env.app.settings.store.data.graph.global.linkDistance)).toBe(420);

  // Text fade: -3 sits at the left end, 3 at the right end and 0 mid-track, matching the value shown.
  const fade = page.locator('#settings input[aria-label="Text fade threshold"]');
  for (const [v, pct] of [[-3, 0], [0, 50], [3, 100]] as const) {
    await fade.evaluate((el: HTMLInputElement, v) => {
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, v);
    expect(await fade.evaluate((el) => (el as HTMLInputElement).style.getPropertyValue('--fill'))).toBe(`${pct}%`);
    await expect(page.locator('#settings .gs-range', { hasText: 'Text fade threshold' }).locator('.slider-value')).toHaveText(v.toFixed(1));
  }
  expect(errors).toEqual([]);
});

test('graph colors follow the theme tokens', async ({ context }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'desktop layout');
  await routeGraphFixture(context, bundle);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__graphFixture' in window);
  await page.evaluate(() => (window as any).__graphFixture.mount({ kind: 'clustered', n: 120, renderer: 'canvas' }));
  await expect(page.locator('#main .gr-status')).toContainText('nodes');
  const read = () =>
    page.evaluate(() => {
      const g = (document.querySelector('#main .gr-view') as any).__graph;
      const cs = getComputedStyle(document.querySelector('#main .gr-view')!);
      const c = document.createElement('canvas').getContext('2d')!;
      const rgb = (v: string) => {
        c.fillStyle = '#000';
        c.fillStyle = v;
        return c.fillStyle;
      };
      const to = (a: number[]) => `rgb(${a.slice(0, 3).map((x) => Math.round(x * 255)).join(', ')})`;
      return { theme: g.currentTheme, node: rgb(cs.getPropertyValue('--text-muted')), accent: rgb(cs.getPropertyValue('--accent')), text: rgb(cs.getPropertyValue('--text-normal')), to: { node: to(g.currentTheme.note), accent: to(g.currentTheme.accent), text: to(g.currentTheme.text) } };
    });
  const norm = (s: string) => {
    const m = s.match(/\d+/g);
    return m ? `rgb(${m.slice(0, 3).join(', ')})` : s;
  };
  const light = await read();
  // Hex values from the canvas context come back as #rrggbb; compare through channel arrays.
  const hexToRgb = (h: string) => (h.startsWith('#') ? `rgb(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(', ')})` : norm(h));
  expect(light.to.node).toBe(hexToRgb(light.node));
  expect(light.to.accent).toBe(hexToRgb(light.accent));
  expect(light.to.text).toBe(hexToRgb(light.text));
  await page.evaluate(() => document.documentElement.classList.add('theme-dark'));
  await expect.poll(async () => (await read()).to.text).not.toBe(light.to.text);
  const dark = await read();
  expect(dark.to.node).toBe(hexToRgb(dark.node));
  expect(dark.to.text).toBe(hexToRgb(dark.text));
  expect(dark.to.node).not.toBe(light.to.node);
});
