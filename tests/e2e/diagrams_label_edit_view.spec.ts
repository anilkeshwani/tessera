/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Page } from '@playwright/test';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

// Starting a label edit must not move the canvas: the shape stays where the user clicked.
const diagram = (id: string) => `<mxfile host="Tessera">
  <diagram id="${id}" name="Page 1">
    <mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="Alpha" style="rounded=1;html=1;whiteSpace=wrap;" vertex="1" parent="1">
        <mxGeometry x="200" y="160" width="140" height="60" as="geometry"/>
      </mxCell>
      <mxCell id="b" value="Bravo" style="rounded=1;html=1;whiteSpace=wrap;" vertex="1" parent="1">
        <mxGeometry x="520" y="360" width="140" height="60" as="geometry"/>
      </mxCell>
      <mxCell id="c" value="Charlie" style="rounded=1;html=1;whiteSpace=wrap;" vertex="1" parent="1">
        <mxGeometry x="1400" y="1100" width="140" height="60" as="geometry"/>
      </mxCell>
    </root></mxGraphModel>
  </diagram>
</mxfile>`;

type Rect = { x: number; y: number; width: number; height: number };

const frame = (page: Page) => page.frameLocator('.dg-stage iframe');

function engineFrame(page: Page) {
  const f = page.frames().find((candidate) => candidate.url().includes('/diagrams/frame.html'));
  if (!f) throw new Error('no diagram frame');
  return f;
}

/** The shape's rectangle in page pixels, from the engine's view state and the container scroll. */
async function shapeRect(page: Page, id: string): Promise<Rect> {
  const offset = (await page.locator('.dg-stage iframe').boundingBox())!;
  const inner = await engineFrame(page).evaluate((cellId) => {
    const g = (window as any).__dg.graph;
    const s = g.view.getState(g.model.getCell(cellId));
    const r = g.container.getBoundingClientRect();
    return { x: s.x - g.container.scrollLeft + r.left, y: s.y - g.container.scrollTop + r.top, width: s.width, height: s.height };
  }, id);
  return { x: inner.x + offset.x, y: inner.y + offset.y, width: inner.width, height: inner.height };
}

/** The label editor must sit over its shape, where the user is looking. */
async function expectEditorOver(page: Page, shape: Rect): Promise<void> {
  const offset = (await page.locator('.dg-stage iframe').boundingBox())!;
  const r = await frame(page).locator('.mxCellEditor').evaluate((e) => e.getBoundingClientRect().toJSON());
  const cx = r.x + offset.x + r.width / 2;
  const cy = r.y + offset.y + r.height / 2;
  expect(cx).toBeGreaterThan(shape.x);
  expect(cx).toBeLessThan(shape.x + shape.width);
  expect(cy).toBeGreaterThan(shape.y);
  expect(cy).toBeLessThan(shape.y + shape.height);
}

function expectSame(after: Rect, before: Rect): void {
  expect(Math.abs(after.x - before.x), `moved horizontally from ${before.x} to ${after.x}`).toBeLessThan(2);
  expect(Math.abs(after.y - before.y), `moved vertically from ${before.y} to ${after.y}`).toBeLessThan(2);
}

async function open(page: Page, path: string): Promise<void> {
  await boot(page);
  await seed(page, { [path]: diagram(path) });
  await page.evaluate((file) => window.__tessera!.workspace.openFile(file), path);
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.frames().some((f) => f.url().includes('/diagrams/frame.html'))).toBe(true);
  await expect.poll(() => engineFrame(page).evaluate(() => !!(window as any).__dg?.graph.view.getState((window as any).__dg.graph.model.getCell('a')))).toBe(true);
}

async function editAndCheck(page: Page, id: string, how: 'dblclick' | 'enter' | 'type'): Promise<void> {
  const before = await shapeRect(page, id);
  const cx = before.x + before.width / 2;
  const cy = before.y + before.height / 2;
  if (how === 'dblclick') {
    await page.mouse.dblclick(cx, cy);
  } else {
    await page.mouse.click(cx, cy);
    await page.waitForTimeout(150);
    if (how === 'enter') await page.keyboard.press('Enter');
    else await page.keyboard.type('Z');
  }
  const editor = frame(page).locator('.mxCellEditor');
  await expect(editor).toHaveCount(1);
  // Let scrolling, focus and the text toolbar settle.
  await page.waitForTimeout(400);
  expectSame(await shapeRect(page, id), before);
  await expectEditorOver(page, before);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.waitForTimeout(300);
  expectSame(await shapeRect(page, id), before);
}

for (const how of ['dblclick', 'enter', 'type'] as const) {
  test(`label edit by ${how} keeps the view at 100%`, async ({ app: page, isMobile }) => {
    test.skip(!!isMobile, 'desktop only');
    await open(page, `Edit view ${how}.drawio`);
    await page.locator('.dg-stage').evaluate(async (element) => {
      const { engine } = (element as HTMLElement & { dgSession: DiagramSession }).dgSession;
      await engine.call('zoom', 'reset');
      await engine.call('reveal', 'a', undefined, { select: false, flash: false });
    });
    await page.waitForTimeout(300);
    await editAndCheck(page, 'a', how);
  });
}

test('label edit keeps a zoomed, panned view', async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'desktop only');
  await open(page, 'Edit view zoomed.drawio');
  const stage = page.locator('.dg-stage');
  await stage.evaluate(async (element) => {
    const { engine } = (element as HTMLElement & { dgSession: DiagramSession }).dgSession;
    await engine.call('zoom', 'in');
    await engine.call('zoom', 'in');
    await engine.call('reveal', 'b', undefined, { select: false, flash: false });
  });
  await page.waitForTimeout(300);
  // Pan a little with the wheel, as a user would, keeping shape b on screen.
  const box = (await stage.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(40, 30);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(300);
  const rect = await shapeRect(page, 'b');
  expect(rect.x).toBeGreaterThan(box.x);
  expect(rect.y).toBeGreaterThan(box.y);
  expect(rect.x + rect.width).toBeLessThan(box.x + box.width);
  expect(rect.y + rect.height).toBeLessThan(box.y + box.height);
  await editAndCheck(page, 'b', 'dblclick');
  await editAndCheck(page, 'b', 'enter');
});
