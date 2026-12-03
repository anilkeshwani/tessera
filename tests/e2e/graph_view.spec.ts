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
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__graphFixture' in window);
  // GRAPH_RENDERER=webgl forces WebGL2 even on software GL; the default picks per machine.
  await page.evaluate((renderer) => (window as any).__graphFixture.mount({ kind: 'clustered', n: 320, side: true, renderer }), process.env.GRAPH_RENDERER);
  await expect(page.locator('#main .gr-status')).toContainText('nodes');
  await settle(page);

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
  await page.locator('#main .gr-search-input').fill('Astronomy');
  await expect(page.locator('#main .gr-status')).not.toHaveText(allText!, { timeout: 5000 });
  const filtered = await page.locator('#main .gr-status').textContent();
  expect(Number(filtered!.replace(/[^\d].*$/, ''))).toBeLessThan(Number(allText!.replace(/[^\d].*$/, '')));
  await page.locator('#main .gr-search-input').fill('');

  // Toggles: tags add nodes; settings persist through app.settings.
  await page.locator('#main .gr-switch-row', { hasText: 'Tags' }).locator('button').click();
  await page.waitForTimeout(700);
  const saved = await page.evaluate(() => (window as any).__env.app.settings.store.data.graph);
  expect(saved.global.showTags).toBe(true);

  // Groups section: add a colored group.
  await page.locator('#main .gr-section-head', { hasText: 'Groups' }).click();
  await page.locator('#main .gr-add-group').click();
  await page.locator('#main .gr-group-query').fill('Gardening');
  await page.locator('#main .gr-group-query').press('Enter');
  await page.locator('#main .gr-section-head', { hasText: 'Forces' }).click();
  await settle(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-groups.png` });

  // Local graph pane follows the active file.
  await expect(page.locator('#side .gr-status')).toContainText('nodes');
  await page.evaluate(() => (window as any).__env.setActive('Astronomy/Astronomy.md'));
  await page.waitForTimeout(800);

  // Dark theme recolors through CSS variables.
  await page.evaluate(() => document.documentElement.classList.add('theme-dark'));
  await page.waitForTimeout(400);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-dark.png` });

  expect(errors).toEqual([]);
});
