import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, expect, seed, test } from './panes_harness';

const fixture = (name: string) => readFile(join(process.cwd(), 'tests/fixtures/diagrams', name), 'utf8');

const TWO_PAGES = `<mxfile host="drawio">
  <diagram id="p-one" name="Overview">
    <mxGraphModel grid="1" gridSize="10"><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="Ingest" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="b" value="Store" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="80" height="80" as="geometry"/></mxCell>
      <mxCell id="e" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel>
  </diagram>
  <diagram id="p-two" name="Details">
    <mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>
  </diagram>
</mxfile>
`;

test.describe('diagram editor', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('opens without writing, edits and saves', async ({ app: page }) => {
    const external: string[] = [];
    page.on('console', (m) => console.log('[page]', m.type(), m.text().slice(0, 300)));
    page.on('pageerror', (e) => console.log('[stack]', e.stack?.slice(0, 600)));
    page.context().on('request', (r) => {
      if (!r.url().startsWith('http://localhost:4173/') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) external.push(r.url());
    });
    await boot(page);
    await seed(page, { 'Pipeline.drawio': TWO_PAGES });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Pipeline.drawio'));
    const frame = page.locator('.dg-stage iframe');
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.dg-page')).toHaveText(['Overview', 'Details']);
    const inner = page.frameLocator('.dg-stage iframe');
    await expect(inner.locator('svg text, svg foreignObject div').filter({ hasText: 'Ingest' }).first()).toBeVisible();

    // Opening never writes the file.
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'))).toBe(TWO_PAGES);

    await page.locator('.dg-rail-btn[data-tool="rect"]').click();
    await expect.poll(async () => (await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'))).match(/vertex="1"/g)?.length, { timeout: 10_000 }).toBe(3);
    const saved = await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'));
    expect(saved).toContain('host="Tessera"');
    expect(saved).toContain('name="Details"');
    expect(saved.match(/vertex="1"/g)?.length).toBe(3);
    // The file stays uncompressed because it was uncompressed.
    expect(saved).toContain('<mxGraphModel');

    // Undo goes back to the original shapes.
    await page.locator('.dg-top button[aria-label="Undo"]').click();
    await expect.poll(async () => (await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'))).match(/vertex="1"/g)?.length, { timeout: 10_000 }).toBe(2);

    // Switching pages.
    await page.locator('.dg-page', { hasText: 'Details' }).click();
    await expect(page.locator('.dg-page[aria-selected="true"]')).toHaveText('Details');
    expect(external).toEqual([]);
  });

  test('opens a large synthetic diagram', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Synthetic.drawio': await fixture('synthetic_100.drawio') });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Synthetic.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.dg-zoom-label')).toHaveText(/\d+%/);
  });
});
