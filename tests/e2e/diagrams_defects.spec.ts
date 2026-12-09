import { boot, expect, seed, test } from './panes_harness';

const TWO = `<mxfile host="drawio"><diagram id="p1" name="One"><mxGraphModel grid="1" gridSize="10"><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="Italic" style="rounded=1;whiteSpace=wrap;html=1;fontStyle=2;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
<mxCell id="b" value="Plain" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="120" height="60" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

const styleOf = (xml: string, id: string) => new RegExp(`id="${id}"[^>]*style="([^"]*)"`).exec(xml)?.[1] ?? '';

test.describe('diagram defects', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('Bold on a mixed selection keeps each shape’s other font flags', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Fonts.drawio': TWO });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Fonts.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => (document.querySelector('.dg-stage') as any).dgSession.engine.call('action', 'selectAll'));
    if (!(await page.locator('.dg-inspector').count())) await page.locator('.dg-top button[aria-label="Style panel"]').click();
    await page.locator('.dg-inspector button[aria-label="Text style: bold"]').click();
    await expect.poll(async () => styleOf(await page.evaluate(() => window.__tessera!.vault.read('Fonts.drawio')), 'b'), { timeout: 10_000 }).toContain('fontStyle=1');
    const saved = await page.evaluate(() => window.__tessera!.vault.read('Fonts.drawio'));
    expect(styleOf(saved, 'a')).toContain('fontStyle=3');
    expect(styleOf(saved, 'b')).toMatch(/fontStyle=1(;|$)/);
  });
});
