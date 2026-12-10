import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const path = 'Label.drawio';
const diagram = `<mxfile host="Tessera">
  <diagram id="one" name="Page 1">
    <mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="label" value="Format me" style="html=1;whiteSpace=wrap;" vertex="1" parent="1">
        <mxGeometry x="40" y="40" width="120" height="60" as="geometry"/>
      </mxCell>
    </root></mxGraphModel>
  </diagram>
</mxfile>`;

test('formats an HTML label and rejects an unsafe link', async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'desktop only');
  await boot(page);
  await seed(page, { [path]: diagram });
  await page.evaluate((file) => window.__tessera!.workspace.openFile(file), path);
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });

  const stage = page.locator('.dg-stage');
  await stage.evaluate(async (element) => {
    const { engine } = (element as HTMLElement & { dgSession: DiagramSession }).dgSession;
    engine.focus();
    await engine.call('reveal', 'label', undefined, { select: true, flash: false });
    await engine.call('editLabel');
  });

  const editor = page.frameLocator('.dg-stage iframe').locator('.mxCellEditor[contenteditable="true"]');
  await expect(editor).toHaveText('Format me');
  await editor.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });

  const bold = await stage.evaluate(async (element) => {
    const { engine } = (element as HTMLElement & { dgSession: DiagramSession }).dgSession;
    (element as HTMLElement).tabIndex = -1;
    (element as HTMLElement).focus();
    engine.element.focus();
    await engine.call('textCommand', 'bold');
    return (await engine.call('textState')).bold;
  });
  expect(bold).toBe(true);
  await expect(stage.evaluate((element) => {
    const { engine } = (element as HTMLElement & { dgSession: DiagramSession }).dgSession;
    return engine.call('textCommand', 'link', 'javascript:alert(1)');
  })).rejects.toThrow(/Enter an HTTP/);

  await editor.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect.poll(() => page.evaluate(async (file) => {
    const xml = await window.__tessera!.vault.read(file);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return doc.querySelector('mxCell[id="label"]')?.getAttribute('value') ?? '';
  }, path), { timeout: 10_000 }).toMatch(/<b>|font-weight:\s*bold/i);
});
