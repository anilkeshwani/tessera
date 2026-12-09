import type { Page } from '@playwright/test';
import { readDiagram } from '../../src/features/diagrams/model/reader';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const TWO_PAGES = `<mxfile>
  <diagram id="overview" name="Overview"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram>
  <diagram id="details" name="Details"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="local" value="Original detail" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram>
</mxfile>`;
const RECTANGLE = '.dg-rail-btn[data-tool="rect"]';

async function openDiagram(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
  await expect(page.locator('.dg-rail:visible, .dg-error:visible').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.dg-error:visible')).toHaveCount(0);
}

async function closeDiagram(page: Page): Promise<void> {
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
  await expect(page.locator('.dg-stage:visible')).toHaveCount(0);
}

function getXml(page: Page): Promise<string> {
  return page.locator('.dg-stage:visible').evaluate((stage: HTMLElement & { dgSession: DiagramSession }) =>
    stage.dgSession.engine.call('getXml'));
}

function vertexCount(xml: string): number {
  const doc = readDiagram(xml);
  if ('error' in doc) throw new Error(doc.error);
  return doc.pages.flatMap((p) => p.cells).filter((c) => c.kind === 'vertex').length;
}

function pngDiagram(bytes: Buffer): string | undefined {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length || type === 'IEND') break;
    if (type === 'tEXt') {
      const data = bytes.toString('latin1', offset + 8, end);
      if (data.startsWith('mxfile\0')) return decodeURIComponent(data.slice('mxfile\0'.length));
    }
    offset = end + 4;
  }
  return undefined;
}

test.describe('diagram file formats and external changes', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  for (const format of ['xml', 'svg', 'png'] as const) {
    test(`saves and reopens an editable .drawio.${format}`, async ({ app: page }) => {
      const path = `Shapes.drawio.${format}`;
      await boot(page);
      await seed(page, { [path]: '' });
      // An empty PNG should start a new diagram. The PNG loader currently requires embedded XML.
      await openDiagram(page, path);
      expect(vertexCount(await getXml(page))).toBe(0);
      await page.locator(RECTANGLE).click();

      if (format === 'png') {
        const read = () => page.evaluate(async (p) => Array.from(await window.__tessera!.vault.readBinary(p)), path);
        await expect.poll(async () => (await read()).length, { timeout: 10_000 }).toBeGreaterThan(8);
        const bytes = Buffer.from(await read());
        expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
        const xml = pngDiagram(bytes);
        expect(xml).toContain('<mxfile');
        expect(vertexCount(xml!)).toBe(1);
      } else {
        const read = () => page.evaluate((p) => window.__tessera!.vault.read(p), path);
        await expect.poll(read, { timeout: 10_000 }).toContain(format === 'xml' ? '<mxfile' : '<svg');
        const xml = await page.evaluate(async ({ path, format }) => {
          const text = await window.__tessera!.vault.read(path);
          if (format === 'xml') return text;
          const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
          if (svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('Expected an SVG document');
          return svg.getAttribute('content') ?? '';
        }, { path, format });
        expect(xml).toContain('<mxfile');
        expect(vertexCount(xml)).toBe(1);
      }

      await closeDiagram(page);
      await openDiagram(page, path);
      expect(vertexCount(await getXml(page))).toBe(1);

      if (format !== 'xml') {
        const copy = `Copied shapes.drawio.${format}`;
        await page.evaluate(async ({ path, copy }) => {
          const { vault } = window.__tessera!;
          await vault.create(copy, await vault.readBinary(path));
        }, { path, copy });
        await closeDiagram(page);
        await openDiagram(page, copy);
        expect(vertexCount(await getXml(page))).toBe(1);
      }
    });
  }

  test('saves a pending edit and keeps the outside version as a conflict copy', async ({ app: page }) => {
    const path = 'Conflict.drawio';
    const outside = TWO_PAGES.replace('Original detail', 'Outside revision');
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);

    // Hold the save timer so the outside write lands while the edit is pending.
    const stage = page.locator('.dg-stage:visible');
    await stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held?: (d: number) => void };
      s.held = s.armSave.bind(s);
      s.armSave = () => s.held!(600_000);
    });
    await page.locator(RECTANGLE).evaluate((button: HTMLButtonElement) => button.click());
    await expect.poll(() => stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => el.dgSession.isDirty())).toBe(true);
    expect(await page.evaluate((p) => window.__tessera!.vault.read(p), path)).toBe(TWO_PAGES);
    await page.evaluate(async ({ path, outside }) => {
      await window.__tessera!.vault.modify(path, outside);
    }, { path, outside });

    const notice = page.locator('.notice-text').filter({ hasText: 'changed on disk while you were editing' });
    await expect(notice).toBeVisible({ timeout: 10_000 });
    const copies = await page.evaluate(() => window.__tessera!.vault.files()
      .map((file) => file.path).filter((p) => /^Conflict \(conflict \d{4}-\d{2}-\d{2} \d{4}\)\.drawio$/.test(p)));
    expect(copies).toHaveLength(1);
    expect(await notice.textContent()).toContain(copies[0]);
    expect(await page.evaluate((p) => window.__tessera!.vault.read(p), copies[0])).toBe(outside);

    const local = await getXml(page);
    expect(vertexCount(local)).toBe(2);
    expect(local).toContain('Original detail');
    await stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held: (d: number) => void };
      s.armSave = s.held;
      s.armSave(0);
    });
    await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.read(p), path), { timeout: 10_000 }).toBe(local);
  });

  test('closing the tab writes an edit whose save is still held', async ({ app: page }) => {
    const path = 'Held.drawio';
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    const stage = page.locator('.dg-stage:visible');
    await stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held?: (d: number) => void };
      s.held = s.armSave.bind(s);
      s.armSave = () => s.held!(600_000);
    });
    await page.locator(RECTANGLE).evaluate((button: HTMLButtonElement) => button.click());
    await expect.poll(() => stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => el.dgSession.isDirty())).toBe(true);
    expect(await page.evaluate((p) => window.__tessera!.vault.read(p), path)).toBe(TWO_PAGES);
    await page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.close());
    await expect.poll(async () => vertexCount(await page.evaluate((p) => window.__tessera!.vault.read(p), path)), { timeout: 10_000 }).toBe(2);
    await expect(page.locator('.dg-parked iframe')).toHaveCount(0);
  });

  test('reloads a clean editor after an outside change and keeps its page', async ({ app: page }) => {
    const path = 'Reload.drawio';
    const outside = TWO_PAGES.replace('Original detail', 'Updated detail');
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    await page.locator('.dg-page', { hasText: 'Details' }).click();
    const selected = page.locator('.dg-page[aria-selected="true"]');
    await expect(selected).toHaveText('Details');
    const frame = page.frameLocator('.dg-stage:visible iframe');
    const labels = frame.locator('svg text, svg foreignObject div');
    await expect(labels.filter({ hasText: 'Original detail' }).first()).toBeVisible();

    await page.evaluate(async ({ path, outside }) => {
      await window.__tessera!.vault.modify(path, outside);
    }, { path, outside });
    await expect(labels.filter({ hasText: 'Updated detail' }).first()).toBeVisible({ timeout: 10_000 });
    await expect(labels.filter({ hasText: 'Original detail' })).toHaveCount(0);
    await expect(selected).toHaveText('Details');
    await expect(page.locator('.dg-error:visible')).toHaveCount(0);
    expect(await page.evaluate((p) => window.__tessera!.vault.read(p), path)).toBe(outside);
  });
});
