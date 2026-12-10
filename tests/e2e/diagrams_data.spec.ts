import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const DIAGRAM = `<mxfile><diagram id="data-page" name="Page 1"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" value="Ingest" style="html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="b" value="Store" style="html=1;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="80" height="80" as="geometry"/></mxCell>
  <mxCell id="e" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

type DiagramStage = HTMLElement & { dgSession: DiagramSession };

test.describe('diagram data', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test.beforeEach(async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Data.drawio': DIAGRAM });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Data.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  });

  test('saves a data wrapper and restores the original shape in one undo', async ({ app: page }) => {
    await page.evaluate(async () => {
      const { engine } = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      await engine.call('reveal', 'a', undefined, { select: true, flash: false });
      await engine.call('setCellData', {
        attributes: [{ name: 'owner', value: 'Platform' }, { name: 'stage', value: 'In production' }],
        tags: ['pipeline', 'reviewed'],
        tooltip: 'First step in the pipeline',
        placeholders: true,
      });
    });
    const shape = () => page.evaluate(async () => {
      const xml = await window.__tessera!.vault.read('Data.drawio');
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const element = doc.querySelector('[id="a"]');
      return {
        name: element?.tagName,
        attributes: Object.fromEntries(Array.from(element?.attributes ?? []).map((attr) => [attr.name, attr.value])),
        childCell: element?.firstElementChild?.tagName === 'mxCell',
      };
    });
    await expect.poll(shape, { timeout: 10_000 }).toEqual({
      name: 'object',
      attributes: {
        id: 'a', label: 'Ingest', owner: 'Platform', stage: 'In production',
        tags: 'pipeline reviewed', tooltip: 'First step in the pipeline', placeholders: '1',
      },
      childCell: true,
    });
    await page.evaluate(() => document.querySelector<DiagramStage>('.dg-stage')!.dgSession.engine.call('action', 'undo'));
    await expect.poll(shape, { timeout: 10_000 }).toMatchObject({
      name: 'mxCell',
      attributes: { id: 'a', value: 'Ingest' },
      childCell: false,
    });
  });

  test('saves waypoints in the given order', async ({ app: page }) => {
    const points = [{ x: 180, y: 90 }, { x: 240, y: 115 }];
    await page.evaluate(async (points) => {
      const { engine } = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      await engine.call('reveal', 'e', undefined, { select: true, flash: false });
      await engine.call('setGeometry', { points });
    }, points);
    await expect.poll(() => page.evaluate(async () => {
      const xml = await window.__tessera!.vault.read('Data.drawio');
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      return Array.from(doc.querySelectorAll('mxCell[id="e"] mxGeometry Array[as="points"] mxPoint'),
        (point) => ({ x: Number(point.getAttribute('x')), y: Number(point.getAttribute('y')) }));
    }), { timeout: 10_000 }).toEqual(points);
  });

  test('refuses script links and script targets in actions', async ({ app: page }) => {
    const result = await page.evaluate(async () => {
      const { engine } = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      await engine.call('reveal', 'a', undefined, { select: true, flash: false });
      const errors = [];
      for (const link of ['javascript:alert(1)', 'data:action/json,{"actions":[{"open":"javascript:alert(1)"}]}']) {
        try {
          await engine.call('setLinks', link);
          errors.push(null);
        } catch (error) {
          errors.push((error as Error).message);
        }
      }
      return { errors, link: (await engine.call('cellData'))?.link };
    });
    expect(result.errors).toEqual(['This link type is not supported.', 'This link type is not supported.']);
    expect(result.link).toBeNull();
  });

  test('a save of unchanged data on a plain label adds no undo step', async ({ app: page }) => {
    const result = await page.evaluate(async () => {
      const session = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      await session.engine.call('reveal', 'b', undefined, { select: true, flash: false });
      const data = (await session.engine.call('cellData'))!;
      await session.engine.call('setCellData', { attributes: data.attributes, tags: data.tags, tooltip: data.tooltip, placeholders: data.placeholders });
      await new Promise((r) => setTimeout(r, 300));
      return { undo: session.history().undo, dirty: session.isDirty() };
    });
    expect(result).toEqual({ undo: false, dirty: false });
  });

  test('refuses edits to shapes on a locked layer', async ({ app: page }) => {
    // Select first, then lock the layer, as the layers panel allows.
    await page.evaluate(() => document.querySelector<DiagramStage>('.dg-stage')!.dgSession.engine.call('reveal', 'a', undefined, { select: true, flash: false }));
    const frame = page.frames().find((candidate) => candidate.url().includes('frame.html'))!;
    await frame.evaluate(() => {
      const { graph } = (window as unknown as { __dg: { graph: { model: { getCell(id: string): unknown; setStyle(cell: unknown, style: string): void } } } }).__dg;
      graph.model.setStyle(graph.model.getCell('1'), 'locked=1;');
    });
    const result = await page.evaluate(async () => {
      const { engine } = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      const errors: (string | null)[] = [];
      const attempt = async (run: () => Promise<unknown>) => {
        try { await run(); errors.push(null); } catch (error) { errors.push((error as Error).message); }
      };
      await attempt(() => engine.call('setGeometry', { x: 400 }));
      await attempt(() => engine.call('setCellData', { attributes: [{ name: 'owner', value: 'x' }], tags: [], tooltip: '', placeholders: false }));
      await attempt(() => engine.call('setLinks', 'https://example.org'));
      await attempt(() => engine.call('setDiagramStyle', { rounded: true }));
      return { errors, xml: await engine.call('getXml') };
    });
    expect(result.errors.slice(0, 3)).toEqual(Array(3).fill('Unlock the shape or its layer to edit it.'));
    expect(result.xml).not.toContain('rounded=1');
    expect(result.xml).not.toContain('owner=');
    expect(result.xml).toContain('x="40"');
  });

  test('Edit data keeps properties it cannot show through a save', async ({ app: page }) => {
    // A name over 100 characters and a namespaced name are valid XML that the dialog cannot edit.
    const long = 'p' + 'x'.repeat(100);
    await seed(page, { 'Kept.drawio': `<mxfile><diagram id="kept" name="Page 1"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <object id="k" label="Kept" owner="Ops" ${long}="long" xmlns:ext="urn:example" ext:code="7"><mxCell style="html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell></object>
</root></mxGraphModel></diagram></mxfile>` });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Kept.drawio'));
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<DiagramStage>('.dg-stage')].some((s) => s.dgSession.path === 'Kept.drawio' && s.dgSession.loaded())), { timeout: 30_000 }).toBe(true);
    await page.evaluate(async () => {
      const stage = [...document.querySelectorAll<DiagramStage>('.dg-stage')].find((s) => s.dgSession.path === 'Kept.drawio')!;
      await stage.dgSession.engine.call('reveal', 'k', undefined, { select: true, flash: false });
      await window.__tessera!.commands.execute('diagrams:edit-data');
    });
    const dialog = page.locator('.dg-data-dialog');
    await expect(dialog.getByRole('textbox', { name: 'Property name', exact: true })).toHaveCount(1);
    await expect(dialog.getByRole('textbox', { name: 'Property value' })).toHaveValue('Ops');
    await dialog.getByRole('textbox', { name: 'Property value' }).fill('Platform');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    const attributes = () => page.evaluate(async () => {
      const doc = new DOMParser().parseFromString(await window.__tessera!.vault.read('Kept.drawio'), 'application/xml');
      return Object.fromEntries(Array.from(doc.querySelector('[id="k"]')?.attributes ?? []).map((attr) => [attr.name, attr.value]));
    });
    await expect.poll(attributes, { timeout: 10_000 }).toEqual({
      id: 'k', label: 'Kept', owner: 'Platform', [long]: 'long', 'xmlns:ext': 'urn:example', 'ext:code': '7',
    });
  });
});
