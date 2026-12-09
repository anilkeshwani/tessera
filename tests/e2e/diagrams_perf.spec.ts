import { synthetic, measure } from './diagram_perf_measure';
import { boot, expect, seed, test } from './panes_harness';

// Opt-in benchmark: DIAGRAM_PERF=1. The same steps run against stock draw.io from a script kept
// outside the repo (it needs the full upstream web app); docs/DIAGRAMS.md records both.
// The trace recorder snapshots the whole DOM after every input; the stock run has none.
test.use({ trace: 'off', screenshot: 'off' });

test.describe('diagram performance', () => {
  test.skip(({ isMobile }) => !!isMobile || !process.env.DIAGRAM_PERF, 'opt-in benchmark');
  test.setTimeout(180_000);

  for (const n of [1000, 10000]) {
    test(`${n} shapes: open, drag 200, pan, zoom, memory`, async ({ app: page }) => {
      await page.setViewportSize({ width: 1400, height: 900 });
      await boot(page);
      await seed(page, { [`Synthetic ${n}.drawio`]: synthetic(n) });
      const t0 = Date.now();
      await page.evaluate((p) => window.__tessera!.workspace.openFile(p), `Synthetic ${n}.drawio`);
      const frame = page.frameLocator('.dg-stage iframe');
      await expect(frame.locator('.geDiagramContainer svg')).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => page.evaluate(() => (document.querySelector('.dg-stage') as HTMLElement & { dgSession: { loaded(): boolean } }).dgSession.loaded()), { timeout: 60_000 }).toBe(true);
      const openMs = Date.now() - t0;
      const handle = (await page.locator('.dg-stage iframe').elementHandle())!;
      const f = (await handle.contentFrame())!;
      const out = await measure(page, f, handle);
      console.log('PERF', JSON.stringify({ app: 'tessera', n, openMs, ...out }));
      expect(out.selected).toBe(200);
    });
  }
});
