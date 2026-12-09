import { boot, expect, seed, test } from './panes_harness';

const MODEL = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="A" style="rounded=0;" vertex="1" parent="1"><mxGeometry width="80" height="40" as="geometry"/></mxCell></root></mxGraphModel>';
// One cell and no layer parent chain the reader accepts: the frame refuses this entry.
const UNREADABLE = '<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>';
const LIBRARY = `<mxlibrary><![CDATA[${JSON.stringify([
  { xml: MODEL, w: 80, h: 40, title: 'Good shape' },
  { xml: UNREADABLE, w: 80, h: 40, title: 'Broken shape' },
])}]]></mxlibrary>\n`;
const DIAGRAM = '<mxfile><diagram id="p" name="Page 1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

test.describe('shape library with an unreadable entry', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('refuses an edit and leaves the file unchanged', async ({ app: page }) => {
    const lib = 'Mixed.drawiolib';
    await boot(page);
    await seed(page, { [lib]: LIBRARY, 'Board.drawio': DIAGRAM });
    await page.evaluate((p) => window.__tessera!.settings.setData('diagrams:libraries', [p]), lib);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Board.drawio'));
    await expect(page.locator('.dg-rail:visible')).toBeVisible({ timeout: 30_000 });
    await page.locator('.dg-rail-btn[data-tool="shapes"]').click();
    const panel = page.locator('.dg-library');
    // The panel shows the readable entry only.
    await expect(panel.getByRole('button', { name: 'Good shape', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByRole('button', { name: 'Broken shape' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Remove Good shape from library' }).click();
    await expect(page.getByText('read-only here')).toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate((p) => window.__tessera!.vault.read(p), lib)).toBe(LIBRARY);
  });
});
