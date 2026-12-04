import { test, expect, type Page } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

// Graph layout options of the skins: square nodes and range rings in the local graph, each turned on
// with the default theme and off again, and the web/mosaic toggle, which the default theme shows and
// the layout option `graphMosaic: off` hides.
let bundle: FixtureBundle;
const SHOTS = process.env.SKIN_SHOTS_DIR;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

async function setLayout(page: Page, key: string, value: string | null) {
  await page.evaluate(
    ([key, value]) => {
      const name = 'layout' + key[0].toUpperCase() + key.slice(1);
      if (value === null) delete document.documentElement.dataset[name];
      else document.documentElement.dataset[name] = value;
      window.dispatchEvent(new CustomEvent('tessera:layout-change', { detail: [key] }));
    },
    [key, value] as const,
  );
}

const main = (page: Page, expr: string) => page.evaluate(`document.querySelector('#main .gr-view').__graph.${expr}`);
const side = (page: Page, expr: string) => page.evaluate(`document.querySelector('#side .gr-view').__graph.${expr}`);

for (const dark of [false, true]) {
  test(`graph layout options turn on and off (${dark ? 'dark' : 'light'})`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop only');
    test.setTimeout(120_000);
    await routeGraphFixture(page.context(), bundle);
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => '__graphFixture' in window);
    await page.evaluate((dark) => (window as any).__graphFixture.mount({ kind: 'clustered', n: 300, side: true, dark }), dark);
    await expect(page.locator('#main .gr-status')).toContainText(/nodes/);
    await page.waitForFunction(() => (document.querySelector('#main .gr-view') as any).__graph.getStats().settled, null, { timeout: 60_000 });
    const tag = dark ? 'dark' : 'light';

    // The default graph: round nodes, the web/mosaic toggle in the global graph only, no rings.
    await expect(page.locator('#main .gr-stage')).not.toHaveAttribute('data-nodes', /.+/);
    await expect(page.locator('#main .gr-mosaic-toggle')).toBeVisible();
    await expect(page.locator('#side .gr-mosaic-toggle')).toHaveCount(0);

    await setLayout(page, 'graphNodes', 'square');
    await expect(page.locator('#main .gr-stage')).toHaveAttribute('data-nodes', 'square');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-square-${tag}.png` });

    await setLayout(page, 'folderColor', 'on');
    const toggle = page.locator('#main .gr-mosaic-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle.getByRole('button', { name: 'Web' })).toHaveAttribute('aria-pressed', 'true');
    await toggle.getByRole('button', { name: 'Mosaic' }).click();
    await expect.poll(() => main(page, 'isMosaic')).toBe(true);
    await page.waitForTimeout(900);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-mosaic-${tag}.png` });
    // Tiles of one folder sit on a shared lattice: centers differ by whole cells.
    const onLattice = await page.evaluate(() => {
      const g = (document.querySelector('#main .gr-view') as any).__graph;
      const p: Float32Array = g.positions;
      let bad = 0;
      for (let i = 0; i < Math.min(200, p.length / 2); i++) {
        const fx = (p[i * 2] / 9) % 1;
        if (Math.abs(fx) > 0.01 && Math.abs(Math.abs(fx) - 1) > 0.01) bad++;
      }
      return bad;
    });
    expect(onLattice).toBe(0);
    await toggle.getByRole('button', { name: 'Web' }).click();
    await expect.poll(() => main(page, 'isMosaic')).toBe(false);

    await setLayout(page, 'graphMosaic', 'off');
    await expect(page.locator('.gr-mosaic-toggle')).toHaveCount(0);
    await setLayout(page, 'graphMosaic', null);
    await expect(toggle).toBeVisible();

    await setLayout(page, 'graphRings', 'on');
    await expect.poll(() => side(page, 'ringCount')).toBeGreaterThan(0);
    if (SHOTS) await page.locator('#side').screenshot({ path: `${SHOTS}/graph-rings-${tag}.png` });

    for (const k of ['graphNodes', 'graphMosaic', 'graphRings', 'folderColor']) await setLayout(page, k, null);
    await expect(page.locator('#main .gr-stage')).not.toHaveAttribute('data-nodes', /.+/);
    await expect(page.locator('#main .gr-mosaic-toggle')).toBeVisible();
    await expect.poll(() => side(page, 'ringCount')).toBe(0);
  });
}
