import { test, expect } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

let bundle: FixtureBundle;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

// Phone layout smoke test: the canvas fills the screen, nodes are drawn and labels show after zooming in.
test('graph view on a phone draws nodes and labels', async ({ context }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout');
  const errors: string[] = [];
  await routeGraphFixture(context, bundle);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__graphFixture' in window);
  await page.evaluate(() => (window as any).__graphFixture.mount({ kind: 'clustered', n: 320, mobile: true }));
  await expect(page.locator('#main .gr-status')).toContainText('nodes');
  await page.waitForFunction(() => {
    const s = (document.querySelector('#main .gr-view') as any)?.__graph?.getStats();
    return !!s && (s.settled || s.alpha < 0.02);
  }, null, { timeout: 20_000 });
  const box = await page.locator('#main .gr-canvas').first().boundingBox();
  const s = await page.evaluate(() => (document.querySelector('#main .gr-view') as any).__graph.getStats());
  console.log('mobile graph', JSON.stringify({ box, s }));
  expect(box!.width).toBeGreaterThan(200);
  expect(box!.height).toBeGreaterThan(200);
  expect(s.frames).toBeGreaterThan(0);
  // Fitting 320 nodes into 412 px gives on-screen radii under the label threshold, so labels
  // appear once the user zooms in (pinch or the zoom button), as on desktop.
  await page.evaluate(() => (document.querySelector('#main .gr-view') as any).__graph.zoomBy(3));
  await expect
    .poll(() => page.evaluate(() => {
      const g = (document.querySelector('#main .gr-view') as any).__graph;
      g.request();
      return g.getStats().labels;
    }), { timeout: 5000 })
    .toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
