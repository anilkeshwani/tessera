import { boot, expect, reveal, seed, test } from './panes_harness';

const cell = (id: string, label: string, link: string, parent: string, x: number, extra = '') =>
  `<object id="${id}" label="${label}" link="${link}"><mxCell style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="${parent}"${extra}><mxGeometry x="${x}" y="40" width="120" height="60" as="geometry"/></mxCell></object>`;

const DIAGRAM = `<mxfile host="Tessera">
  <diagram id="p1" name="Overview">
    <mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="drafts" value="Drafts" parent="0" visible="0"/>
      ${cell('a', 'Pool map', '[[Tide pools]]', '1', 40)}
      <mxCell id="grp" value="Payments" style="swimlane;html=1;" vertex="1" parent="1" collapsed="1"><mxGeometry x="300" y="40" width="200" height="140" as="geometry"><mxRectangle x="300" y="40" width="120" height="30" as="alternateBounds"/></mxGeometry></mxCell>
      ${cell('b', 'Inner', '[[Tide pools#Species|species]]', 'grp', 20)}
      ${cell('c', 'Sketch', '[[Tide pools]]', 'drafts', 600)}
      ${cell('gone', 'Removed later', '[[Tide pools]]', '1', 800)}
    </root></mxGraphModel>
  </diagram>
  <diagram id="p2" name="Details">
    <mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      ${cell('d', 'Pool map', 'Tide pools.md', '1', 40)}
    </root></mxGraphModel>
  </diagram>
</mxfile>`;

type Dg = HTMLElement & { dgSession: { selection(): { ids: string[] }; pages(): { current: number }; history(): { undo: boolean }; dirty(): boolean; engine: { call(m: string, ...a: unknown[]): Promise<unknown> } } };
const session = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const s = (document.querySelector('.dg-stage') as Dg).dgSession;
  return { ids: s.selection().ids, page: s.pages().current, undo: s.history().undo, dirty: s.dirty() };
});

test.describe('diagram backlinks', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('lists citing shapes and reveals each one without changing the file', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Tide pools.md': '# Tide pools\n\n## Species\n', 'Shore.drawio': DIAGRAM });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tide pools.md'));
    await reveal(page, 'backlinks');
    const file = page.locator('.bl-file', { hasText: 'Shore' });
    await expect(file).toBeVisible({ timeout: 10_000 });
    const rows = page.locator('.bl-ref');
    await expect(rows).toHaveText(['Overview: Pool map', 'Overview: Inner', 'Overview: Sketch', 'Overview: Removed later', 'Details: Pool map']);

    // A shape on the second page: the diagram opens there with the shape selected.
    await rows.filter({ hasText: 'Details: Pool map' }).click();
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => session(page)).toMatchObject({ ids: ['d'], page: 1, undo: false, dirty: false });

    // The pane follows the active file, so each click starts from the note again.
    const back = async () => {
      await page.evaluate(() => window.__tessera!.workspace.openFile('Tide pools.md'));
      await expect(rows).toHaveCount(5);
    };

    // Inside a collapsed group: the group is revealed and the notice says why.
    await back();
    await rows.filter({ hasText: 'Overview: Inner' }).click();
    await expect(page.getByText('Inside the collapsed group Payments')).toBeVisible();
    await expect.poll(() => session(page)).toMatchObject({ ids: ['grp'], page: 0 });

    // On a hidden layer: the page opens and the notice names the layer.
    await back();
    await rows.filter({ hasText: 'Overview: Sketch' }).click();
    await expect(page.getByText('On the hidden layer Drafts')).toBeVisible();

    // Revealing changed nothing: same file text, not modified, nothing to undo.
    await expect(page.locator('.dg-rail')).toBeVisible();
    expect(await page.evaluate(() => window.__tessera!.vault.read('Shore.drawio'))).toBe(DIAGRAM);
    await expect.poll(() => session(page)).toMatchObject({ undo: false, dirty: false });

    // A row whose shape is gone (the index lags a deletion): the diagram opens with a notice.
    await page.evaluate(() => window.__tessera!.workspace.openFile('Shore.drawio', { state: { reveal: { cellId: 'deleted-shape', pageId: 'p1', pageIndex: 0, at: Date.now() } } }));
    await expect(page.getByText('The linked shape is no longer in this diagram')).toBeVisible();
  });

  test('renaming the note rewrites only the link values', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Tide pools.md': '# Tide pools', 'Shore.drawio': DIAGRAM });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tide pools.md'));
    await reveal(page, 'backlinks');
    await expect(page.locator('.bl-file', { hasText: 'Shore' })).toBeVisible({ timeout: 10_000 });
    await page.evaluate(() => window.__tessera!.files.rename('Tide pools.md', 'Coast/Rock pools.md'));
    const expected = DIAGRAM
      .replaceAll('link="[[Tide pools]]"', 'link="[[Rock pools]]"')
      .replace('link="[[Tide pools#Species|species]]"', 'link="[[Rock pools#Species|species]]"')
      .replace('link="Tide pools.md"', 'link="Rock pools.md"');
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.read('Shore.drawio')), { timeout: 10_000 }).toBe(expected);
  });

  test('the diagram counts as a source of resolved links', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Tide pools.md': '# Tide pools', 'Shore.drawio': DIAGRAM });
    await expect.poll(() => page.evaluate(() => Object.fromEntries(window.__tessera!.metadata.resolvedLinks.get('Shore.drawio') ?? [])), { timeout: 10_000 }).toEqual({ 'Tide pools.md': 5 });
  });
});
