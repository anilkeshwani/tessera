import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

// Visual review shots of the graph at two sizes in several themes. Runs only with GRAPH_SHOTS_DIR set.
const SHOTS = process.env.GRAPH_SHOTS_DIR;
let bundle: FixtureBundle;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

const THEMES = [
  { id: 'default-light', css: null, dark: false },
  { id: 'default-dark', css: null, dark: true },
  { id: 'flexoki-light', css: 'flexoki', dark: false },
  { id: 'github-dark', css: 'github', dark: true },
  { id: 'border-light', css: 'border', dark: false },
  { id: 'border-dark', css: 'border', dark: true },
] as const;

const graph = (page: Page, fn: string) => page.evaluate(`(document.querySelector('#main .gr-view').__graph.${fn})`);

for (const size of [2000, 25000]) {
  for (const theme of THEMES) {
    if (size === 25000 && !['default-light', 'github-dark', 'flexoki-light'].includes(theme.id)) continue;
    test(`graph at ${size} nodes in ${theme.id}`, async ({ context }, testInfo) => {
      test.skip(!SHOTS || testInfo.project.name === 'mobile', 'visual review only');
      test.setTimeout(240_000);
      await routeGraphFixture(context, bundle);
      const page = await context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${ORIGIN}/`);
      await page.waitForFunction(() => '__graphFixture' in window);
      if (theme.css) await page.addStyleTag({ content: readFileSync(`src/features/customize/themes/palettes/${theme.css}.css`, 'utf8') });
      await page.evaluate(({ n, dark }) => (window as any).__graphFixture.mount({ kind: 'clustered', n, dark, renderer: 'webgl', side: n < 5000 }), { n: size, dark: theme.dark });
      await expect(page.locator('#main .gr-status')).toContainText('nodes');
      await page.waitForFunction(() => (document.querySelector('#main .gr-view') as any).__graph.getStats().settled, null, { timeout: 200_000 });
      await graph(page, 'fit(false)');
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${SHOTS}/graph-${size}-${theme.id}-fit.png` });
      // Zoom in around the biggest hub and hover it.
      const hub = await page.evaluate(() => {
        const g = (document.querySelector('#main .gr-view') as any).__graph;
        const m = g.model;
        let best = 0;
        for (let i = 1; i < m.degree.length; i++) if (m.degree[i] > m.degree[best]) best = i;
        g.focusNode(m.ids[best]);
        return m.ids[best];
      });
      await page.waitForTimeout(800);
      const at = () =>
        page.evaluate((id) => {
          const host = document.querySelector('#main .gr-view') as any;
          const s = host.__graph.screenPosition(id);
          const r = host.getBoundingClientRect();
          return { x: r.left + s.x, y: r.top + s.y };
        }, hub);
      // Wheel next to the hub so it stays in view while the zoom grows.
      for (let i = 0; i < 4; i++) {
        const h = await at();
        await page.mouse.move(h.x + 40, h.y + 30);
        await page.mouse.wheel(0, -200);
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/graph-${size}-${theme.id}-zoomed.png` });
      const p = await at();
      await page.mouse.move(p.x, p.y);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/graph-${size}-${theme.id}-hover.png` });
    });
  }
}
