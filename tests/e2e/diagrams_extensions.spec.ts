import { STOCK_ACTIONS } from '../../src/features/diagrams/commandTable';
import { boot, expect, seed, test } from './panes_harness';

/*
 * The optional draw.io extensions load only when a command needs them, run with no network and
 * each change is one undoable edit. Any request to another host fails the test.
 */
const FILE = `<mxfile><diagram id="p" name="P"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="A" style="rounded=1;html=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
<mxCell id="b" value="B" style="rounded=1;html=1;" vertex="1" parent="1"><mxGeometry x="300" y="300" width="80" height="40" as="geometry"/></mxCell>
<mxCell id="c" value="C" style="rounded=1;html=1;" vertex="1" parent="1"><mxGeometry x="150" y="150" width="80" height="40" as="geometry"/></mxCell>
<mxCell id="ab" edge="1" parent="1" source="a" target="b" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

type Engine = { call(m: string, ...a: unknown[]): Promise<unknown> };
const call = (page: import('@playwright/test').Page, m: string, ...a: unknown[]) =>
  page.evaluate(([m, a]) => ((document.querySelector('.dg-stage') as unknown as { dgSession: { engine: Engine } }).dgSession.engine.call(m as string, ...(a as unknown[]))), [m, a] as const);
const vertices = async (page: import('@playwright/test').Page) => ((await call(page, 'getXml')) as string).match(/vertex="1"/g)?.length ?? 0;

test.describe('diagram extensions', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('load on first use, convert and lay out locally, and reach no network', async ({ app: page }) => {
    test.setTimeout(120_000);
    const external: string[] = [];
    const scripts: string[] = [];
    page.context().on('request', (r) => {
      const u = r.url();
      if (!u.startsWith('http://localhost:4173/') && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
      if (/extensions\.min\.js|drawio-gliffy\.min\.js/.test(u)) scripts.push(u.replace(/^.*\//, ''));
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await boot(page);
    await seed(page, { 'Ext.drawio': FILE });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ext.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => (document.querySelector('.dg-stage') as unknown as { dgSession: { loaded(): boolean } }).dgSession.loaded())).toBe(true);
    // Opening the editor loads none of the extension code.
    await page.waitForTimeout(500);
    expect(scripts).toEqual([]);

    // Mermaid: editable shapes, with a remote click target and image stripped before parsing.
    const before = await vertices(page);
    await call(page, 'insertMermaid', 'flowchart LR\n  X[Start] --> Y[Finish]\n  click X "https://tracker.invalid/x"\n');
    expect(await vertices(page)).toBeGreaterThanOrEqual(before + 2);
    expect(scripts).toEqual(['extensions.min.js']);
    expect(await call(page, 'getXml')).not.toContain('tracker.invalid');
    await call(page, 'action', 'undo');
    expect(await vertices(page)).toBe(before);

    // A layout preview leaves the model alone; applying it moves shapes in one undoable step.
    const xml0 = (await call(page, 'getXml')) as string;
    const preview = (await call(page, 'layout', 'elk-layered', false)) as { svg?: string };
    expect(preview.svg ?? '').toContain('<svg');
    expect(await call(page, 'getXml')).toBe(xml0);
    for (const kind of ['tree-down', 'organic', 'circle', 'flow-right', 'elk-mrtree']) {
      await call(page, 'layout', kind, true);
      expect(await call(page, 'getXml'), kind).not.toBe(xml0);
      await call(page, 'action', 'undo');
      expect(await call(page, 'getXml'), `${kind} undo`).toBe(xml0);
    }

    // Routing around shapes adds waypoints to the connector that crosses C.
    await call(page, 'route', 'around-shapes');
    expect(await call(page, 'getXml')).toMatch(/<mxCell id="ab"[\s\S]*?<Array as="points">/);
    await call(page, 'route', 'tidy');

    // Lucidchart JSON converts without the network.
    const lucid = JSON.stringify({ state: JSON.stringify({ Pages: { p1: { Properties: { Title: 'One', Order: 0 }, Blocks: { b1: { id: 'b1', Class: 'ProcessBlock', Properties: { BoundingBox: { x: 0, y: 0, w: 120, h: 60 }, Text: { t: 'Lucid box' } } } }, Lines: {} } } }) });
    const out = (await call(page, 'importForeign', 'lucid', 'x.json', lucid).catch((e: Error) => ({ error: e.message }))) as { xml?: string; error?: string };
    expect(out.error ?? '').toBe('');
    expect(out.xml ?? '').toContain('Lucidchart-Import');
    await call(page, 'insertXml', out.xml);
    expect(await call(page, 'getXml')).toContain('Lucid box');

    expect(scripts).toEqual(['extensions.min.js']);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('every command that wraps a stock action names one the engine has', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Ext.drawio': FILE });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ext.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const state = (await call(page, 'actionState', Object.values(STOCK_ACTIONS))) as Record<string, { enabled: boolean } | undefined>;
    const f = page.frames().find((x) => x.url().includes('frame.html'))!;
    const missing = await f.evaluate((names) => names.filter((n) => !(window as unknown as { __dg: { ui: { actions: { get(n: string): unknown } } } }).__dg.ui.actions.get(n)), Object.values(STOCK_ACTIONS));
    expect(missing).toEqual([]);
    expect(Object.keys(state).length).toBe(Object.keys(STOCK_ACTIONS).length);
  });
});
