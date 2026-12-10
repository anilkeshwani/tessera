import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const PATH = 'Table.drawio';
const EMPTY = '<mxfile host="Tessera"><diagram id="one" name="Page 1"><mxGraphModel grid="1" gridSize="10"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

test('edits a graph table and saves each undo', async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'desktop only');
  await boot(page);
  await seed(page, { [PATH]: EMPTY });
  await page.evaluate((path) => window.__tessera!.workspace.openFile(path), PATH);
  const stage = page.locator('.dg-stage');
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });

  const savedCounts = () => page.evaluate(async (path) => {
    const doc = new DOMParser().parseFromString(await window.__tessera!.vault.read(path), 'application/xml');
    const cells = [...doc.querySelectorAll('mxCell')];
    const table = cells.find((cell) => cell.getAttribute('style')?.split(';').includes('shape=table'));
    const rows = table ? cells.filter((cell) => cell.getAttribute('parent') === table.getAttribute('id')) : [];
    return rows.map((row) => cells.filter((cell) => cell.getAttribute('parent') === row.getAttribute('id')).length);
  }, PATH);

  const call = (op: 'insert' | 'insertRowAfter' | 'deleteColumn' | 'undo') => stage.evaluate(async (element, operation) => {
    const { engine } = (element as HTMLElement & { dgSession: DiagramSession }).dgSession;
    if (operation === 'insert') return engine.call('insertTableShape', { rows: 2, cols: 3 }, null);
    if (operation === 'undo') return engine.call('action', 'undo');
    const doc = new DOMParser().parseFromString(await engine.call('getXml'), 'application/xml');
    const row = [...doc.querySelectorAll('mxCell')].find((cell) => cell.getAttribute('style')?.split(';').includes('shape=tableRow'));
    const cell = [...doc.querySelectorAll('mxCell')].find((item) => item.getAttribute('parent') === row?.getAttribute('id'));
    const id = cell?.getAttribute('id');
    if (!id) throw new Error('No table cell found.');
    await engine.call('reveal', id, undefined, { select: true, flash: false });
    return engine.call('tableOp', operation);
  }, op);

  await call('insert');
  await expect.poll(savedCounts).toEqual([3, 3]);
  expect(await call('insertRowAfter')).toBe(true);
  await expect.poll(savedCounts).toEqual([3, 3, 3]);
  expect(await call('deleteColumn')).toBe(true);
  await expect.poll(savedCounts).toEqual([2, 2, 2]);
  expect(await call('undo')).toBe(true);
  await expect.poll(savedCounts).toEqual([3, 3, 3]);
  expect(await call('undo')).toBe(true);
  await expect.poll(savedCounts).toEqual([3, 3]);
  expect(await call('undo')).toBe(true);
  await expect.poll(savedCounts).toEqual([]);
});
