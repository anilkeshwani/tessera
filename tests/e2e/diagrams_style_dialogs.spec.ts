import type { Page } from '@playwright/test';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

/* eslint-disable @typescript-eslint/no-explicit-any */

const DIAGRAM = `<mxfile><diagram id="style-page" name="Page 1"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" value="Ingest" style="rounded=1;html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="b" value="Store" style="html=1;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="80" height="80" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

type DiagramStage = HTMLElement & { dgSession: DiagramSession };

const styleOf = (page: Page, id: string) => page.evaluate(async (cell) => {
  const doc = new DOMParser().parseFromString(await window.__tessera!.vault.read('Style.drawio'), 'application/xml');
  return doc.querySelector(`[id="${cell}"]`)?.getAttribute('style') ?? null;
}, id);

const select = (page: Page, id: string) => page.evaluate((cell) =>
  document.querySelector<DiagramStage>('.dg-stage')!.dgSession.engine.call('reveal', cell, undefined, { select: true, flash: false }), id);

test.describe('diagram style dialogs', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test.beforeEach(async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Style.drawio': DIAGRAM });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Style.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  });

  test('Edit style edits the selection in a Tessera dialog and saves it', async ({ app: page }) => {
    await select(page, 'a');
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:edit-style'));
    const dialog = page.locator('.dg-data-dialog');
    const box = dialog.getByRole('textbox', { name: 'Style' });
    await expect(box).toHaveValue('rounded=1;\nhtml=1;');
    await box.fill('rounded=1;\nhtml=1;\nfillColor=#ffcc00;');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => styleOf(page, 'a'), { timeout: 10_000 }).toBe('rounded=1;html=1;fillColor=#ffcc00;');
    // The stock dialog never opened inside the frame.
    const frame = page.frames().find((f) => f.url().includes('frame.html'))!;
    expect(await frame.locator('.geDialog').count()).toBe(0);
    // One undo step restores the old style.
    await page.evaluate(() => document.querySelector<DiagramStage>('.dg-stage')!.dgSession.engine.call('action', 'undo'));
    await expect.poll(() => styleOf(page, 'a'), { timeout: 10_000 }).toBe('rounded=1;html=1;');
  });

  test("the engine's Cmd+E opens Tessera's style dialog", async ({ app: page }) => {
    const engine = page.frames().find((f) => f.url().includes('/diagrams/frame.html'))!;
    await expect.poll(() => engine.evaluate(() => !!(window as any).__dg?.graph.view.getState((window as any).__dg.graph.model.getCell('b')))).toBe(true);
    const offset = (await page.locator('.dg-stage iframe').boundingBox())!;
    const inner = await engine.evaluate(() => {
      const g = (window as any).__dg.graph;
      const s = g.view.getState(g.model.getCell('b'));
      const r = g.container.getBoundingClientRect();
      return { x: s.x - g.container.scrollLeft + r.left + s.width / 2, y: s.y - g.container.scrollTop + r.top + s.height / 2 };
    });
    // A real click selects the shape, focuses the frame and gives the key user activation.
    await page.mouse.click(offset.x + inner.x, offset.y + inner.y);
    // The engine reads the user agent, which headless Chromium reports as Linux here, so its key is Ctrl+E.
    await page.keyboard.press('Control+e');
    await expect(page.locator('.dg-data-dialog').getByRole('textbox', { name: 'Style' })).toHaveValue('html=1;', { timeout: 10_000 });
    expect(await engine.locator('.geDialog').count()).toBe(0);
  });

  test('Edit connection points sets custom points, connectability and the defaults again', async ({ app: page }) => {
    await select(page, 'b');
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:edit-connection-points'));
    const dialog = page.locator('.dg-data-dialog');
    await expect(dialog.getByRole('img', { name: 'Connection points preview' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Use default points' })).toBeDisabled();
    // Start from no points, then add one on the left edge.
    for (let n = await dialog.getByRole('button', { name: /^Remove point/ }).count(); n > 0; n--) {
      await dialog.getByRole('button', { name: /^Remove point/ }).first().click();
    }
    await dialog.getByRole('button', { name: 'Add point' }).click();
    await dialog.getByRole('spinbutton', { name: 'X of point 1', exact: true }).fill('0');
    await dialog.getByRole('spinbutton', { name: 'Offset Y of point 1' }).fill('4');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => styleOf(page, 'b'), { timeout: 10_000 }).toBe('html=1;points=[[0,0.5,1,0,4]];');

    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:edit-connection-points'));
    await expect(dialog.getByRole('spinbutton', { name: 'X of point 1', exact: true })).toHaveValue('0');
    await dialog.getByRole('switch', { name: 'Connectors can attach' }).or(dialog.getByRole('checkbox', { name: 'Connectors can attach' })).click();
    await dialog.getByRole('button', { name: 'Use default points' }).click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(() => styleOf(page, 'b'), { timeout: 10_000 }).toBe('html=1;connectable=0;');
  });

  test('both dialogs refuse a locked shape and leave the file alone', async ({ app: page }) => {
    await page.evaluate(async () => {
      const { engine } = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      await engine.call('reveal', 'a', undefined, { select: true, flash: false });
      await engine.call('action', 'lockUnlock');
    });
    await expect.poll(() => styleOf(page, 'a'), { timeout: 10_000 }).toContain('locked=1');
    const before = await page.evaluate(() => window.__tessera!.vault.read('Style.drawio'));
    const errors = await page.evaluate(async () => {
      const { engine } = document.querySelector<DiagramStage>('.dg-stage')!.dgSession;
      const out: string[] = [];
      for (const run of [() => engine.call('setStyleSource', 'html=1;'), () => engine.call('setConnectionPoints', null, false)]) {
        try { await run(); } catch (error) { out.push(String(error)); }
      }
      return out.length;
    });
    expect(errors).toBe(2);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.__tessera!.vault.read('Style.drawio'))).toBe(before);
  });
});
