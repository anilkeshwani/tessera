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
      // DIAGRAM_PERF_MATCH=1 narrows the window so the canvas matches stock's (928 by 800 pixels) and
      // both draw the same shapes at the same scale.
      await page.setViewportSize(process.env.DIAGRAM_PERF_MATCH ? { width: 1246, height: 910 } : { width: 1400, height: 900 });
      await boot(page);
      await seed(page, { [`Synthetic ${n}.drawio`]: synthetic(n), [`Second ${n}.drawio`]: synthetic(n) });
      const t0 = Date.now();
      await page.evaluate((p) => window.__tessera!.workspace.openFile(p), `Synthetic ${n}.drawio`);
      const frame = page.frameLocator('.dg-stage iframe');
      await expect(frame.locator('.geDiagramContainer svg')).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => page.evaluate(() => (document.querySelector('.dg-stage') as HTMLElement & { dgSession: { loaded(): boolean } }).dgSession.loaded()), { timeout: 60_000 }).toBe(true);
      const openMs = Date.now() - t0; // includes booting the first engine frame
      const handle = (await page.locator('.dg-stage iframe').elementHandle())!;
      const f = (await handle.contentFrame())!;
      const out = await measure(page, f, handle, n === 1000 ? 0.2 : 0.06);
      // Warm open: a second file in a new tab, which takes the spare frame loaded after the first.
      type Stage = HTMLElement & { dgSession?: { loaded(): boolean; first?: boolean } };
      await page.evaluate(() => { (document.querySelector('.dg-stage') as Stage).dgSession!.first = true; });
      const w0 = Date.now();
      await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { target: 'tab' }), `Second ${n}.drawio`);
      await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('.dg-stage'))
        .some((x) => { const s = (x as Stage).dgSession; return !!s && !s.first && s.loaded(); })), { timeout: 60_000, intervals: [20] }).toBe(true);
      out.openWarmMs = Date.now() - w0;
      console.log('PERF', JSON.stringify({ app: 'tessera', n, openMs, ...out }));
      expect(out.selected).toBe(200);
      expect(out.dragMoved, 'the drag moved the selection').toBeGreaterThan(0);
    });
  }
});
