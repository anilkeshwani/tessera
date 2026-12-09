import { checkedSvgFile } from '../../src/features/diagrams/printDocument';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const DIAGRAM = `<mxfile><diagram id="p" name="Page 1"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" value="Printed" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

// A browser that never fires afterprint must not leave the print sheets behind for good.
test('a print whose afterprint never fires does not block the next print', async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'desktop only');
  await boot(page);
  await seed(page, { 'Printed.drawio': DIAGRAM });
  await page.evaluate(() => {
    const w = window as unknown as { __prints: number };
    w.__prints = 0;
    window.print = () => { w.__prints++; };
  });
  await page.evaluate(() => window.__tessera!.workspace.openFile('Printed.drawio'));
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });

  for (const round of [1, 2]) {
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:print'));
    const dialog = page.locator('.dg-print-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /^Print/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(round);
  }
  // Only the current job's sheets remain on the page.
  await expect(page.locator('.dg-print-root')).toHaveCount(1);
});

// The SVG file check runs on what the engine really writes, including shape links to notes.
test('SVG exports of the demo diagrams pass the file check', async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'desktop only');
  test.setTimeout(120_000);
  await boot(page);
  const files = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.endsWith('.drawio')));
  expect(files.length).toBeGreaterThanOrEqual(6);
  for (const file of files) {
    await page.evaluate((p) => window.__tessera!.workspace.openFile(p), file);
    const stage = page.locator('.dg-stage:visible');
    await expect(page.locator('.dg-rail:visible')).toBeVisible({ timeout: 30_000 });
    for (const theme of ['light', 'dark'] as const) {
      const svg = await stage.evaluate((el, t) => (el as HTMLElement & { dgSession: DiagramSession }).dgSession.engine.call('exportDiagram',
        { format: 'svg', embed: true, border: 12, scale: 1, theme: t }), theme);
      expect(() => checkedSvgFile(svg), `${file} (${theme})`).not.toThrow();
    }
  }
});
