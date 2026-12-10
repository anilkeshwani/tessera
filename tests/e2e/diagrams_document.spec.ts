import type { Page } from '@playwright/test';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const path = 'Document settings.drawio';
const source = `<mxfile><diagram id="document" name="Page 1"><mxGraphModel pageWidth="827" pageHeight="1169" background="#ffffff" grid="1" gridSize="10" guides="1"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;

function savedPaper(page: Page) {
  return page.evaluate(async (path) => {
    const xml = await window.__tessera!.vault.read(path);
    const model = new DOMParser().parseFromString(xml, 'application/xml').querySelector('mxGraphModel')!;
    return Object.fromEntries(['pageWidth', 'pageHeight', 'background', 'gridSize'].map((key) => [key, model.getAttribute(key)]));
  }, path);
}

test.describe('diagram document settings', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('saves the page setup and restores all fields in one undo', async ({ app: page }) => {
    await boot(page);
    await seed(page, { [path]: source });
    await page.evaluate((path) => window.__tessera!.workspace.openFile(path), path);
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });

    await page.evaluate(async () => {
      const stage = document.querySelector('.dg-stage') as HTMLElement & { dgSession: DiagramSession };
      await stage.dgSession.engine.call('setPageSetup', { width: 920, height: 680, background: '#abcdef', gridSize: 24 });
    });

    await expect.poll(() => savedPaper(page), { timeout: 10_000 }).toEqual({
      pageWidth: '920', pageHeight: '680', background: '#abcdef', gridSize: '24',
    });

    await page.locator('.dg-top button[aria-label="Undo"]').click();
    await expect.poll(() => savedPaper(page), { timeout: 10_000 }).toEqual({
      pageWidth: '827', pageHeight: '1169', background: '#ffffff', gridSize: '10',
    });
  });

  test('turns off guides without writing the file or adding an undo step', async ({ app: page }) => {
    await boot(page);
    await seed(page, { [path]: source });
    await page.evaluate((path) => window.__tessera!.workspace.openFile(path), path);
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });

    const result = await page.evaluate(async () => {
      const stage = document.querySelector('.dg-stage') as HTMLElement & { dgSession: DiagramSession };
      const { engine } = stage.dgSession;
      await engine.call('setViewSettings', { guides: false });
      return { view: await engine.call('viewSettings'), xml: await engine.call('getXml') };
    });

    expect(result.view.guides).toBe(false);
    expect(result.xml).toContain('guides="1"');
    await expect(page.locator('.dg-top button[aria-label="Undo"]')).toBeDisabled();
    await page.waitForTimeout(1500);
    expect(await page.evaluate((path) => window.__tessera!.vault.read(path), path)).toBe(source);
  });
});
