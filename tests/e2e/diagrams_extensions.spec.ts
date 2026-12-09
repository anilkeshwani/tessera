import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
    // One selected shape does not narrow the layout to itself.
    await call(page, 'find', 'A', {});
    await call(page, 'layout', 'tree-down', true);
    expect(await call(page, 'getXml'), 'single selection').not.toBe(xml0);
    await call(page, 'action', 'undo');
    await call(page, 'action', 'selectNone');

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

  test('Tidy up opens the engine window, applies locally in one undo step and reaches no network', async ({ app: page }) => {
    test.setTimeout(120_000);
    const external: string[] = [];
    page.context().on('request', (r) => {
      const u = r.url();
      if (!u.startsWith('http://localhost:4173/') && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
    });
    await boot(page);
    await seed(page, { 'Tidy.drawio': FILE });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tidy.drawio'));
    await expect.poll(() => page.evaluate(() => (document.querySelector('.dg-stage') as unknown as { dgSession?: { loaded(): boolean } })?.dgSession?.loaded() ?? false), { timeout: 30_000 }).toBe(true);
    const xml0 = (await call(page, 'getXml')) as string;
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:tidy-up'));
    const frame = page.frameLocator('.dg-stage iframe').first();
    const win = frame.locator('.geTidyPanel');
    await expect(win).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.dg-inspector')).toHaveCount(0);
    // Opening the window changes nothing until the user picks a result.
    expect(await call(page, 'getXml')).toBe(xml0);
    const tile = win.locator('.geTidyPanelTiles > *').first();
    await expect(tile).toBeVisible({ timeout: 30_000 });
    await tile.click();
    await win.locator('.geTidyPrimary').click();
    await expect.poll(async () => (await call(page, 'getXml')) !== xml0, { timeout: 30_000 }).toBe(true);
    await call(page, 'action', 'undo');
    await expect.poll(() => call(page, 'getXml'), { timeout: 10_000 }).toBe(xml0);
    expect(external).toEqual([]);
  });

  test('every command that wraps a stock action runs it', async ({ app: page }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await boot(page);
    await seed(page, { 'Ext.drawio': FILE.replace('<mxGeometry relative="1" as="geometry"/>', '<mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="200" y="100"/></Array></mxGeometry>') });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ext.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const f = page.frames().find((x) => x.url().includes('frame.html'))!;
    type Dg = { __dg: { graph: { setSelectionCell(c: unknown): void; model: { getCell(id: string): unknown } }; ui: { actions: { get(n: string): unknown }; hideDialog(): void } } };
    const missing = await f.evaluate((names) => names.filter((n) => !(window as unknown as Dg).__dg.ui.actions.get(n)), Object.values(STOCK_ACTIONS));
    expect(missing).toEqual([]);
    // With a shape selected each enabled action opens a stock dialog, edits the file or flips its state.
    const silent: string[] = [];
    let enabledCount = 0;
    for (const name of Object.values(STOCK_ACTIONS)) {
      await f.evaluate(() => { const d = (window as unknown as Dg).__dg; d.graph.setSelectionCell(d.graph.model.getCell('a')); });
      const before = await call(page, 'getXml');
      const s1 = ((await call(page, 'actionState', [name])) as Record<string, { enabled: boolean; selected?: boolean }>)[name];
      if (!s1.enabled) continue;
      enabledCount++;
      expect(await call(page, 'action', name)).toBe(true);
      await page.waitForTimeout(150);
      const dialog = await f.evaluate(() => document.querySelectorAll('.geDialog').length);
      await f.evaluate(() => { const d = (window as unknown as Dg).__dg; d.ui.hideDialog(); d.ui.hideDialog(); });
      const after = await call(page, 'getXml');
      const s2 = ((await call(page, 'actionState', [name])) as Record<string, { selected?: boolean }>)[name];
      if (!dialog && before === after && s1.selected === s2.selected) silent.push(name);
      if (before !== after) await call(page, 'action', 'undo');
    }
    expect(enabledCount).toBeGreaterThanOrEqual(15);
    // These act on state the fixture lacks (no anchors, rich text, tree, second shape or default
    // style), keep what they copy inside the engine, or switch a mode that leaves the file alone.
    expect(silent.sort()).toEqual([
      'balloonTree', 'clearAnchors', 'clearDefaultStyle', 'copyData', 'copySize', 'copyTextStyle', 'exploreMode', 'mindmap',
      'removeFormat', 'rotateEdge', 'runLastLayout', 'sendBackward', 'setAsDefaultStyle', 'snapToGrid',
    ]);
    expect(errors).toEqual([]);
  });

  test('replace edits labels on the page as one undoable step', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Ext.drawio': FILE.replace('value="B"', 'value="&lt;b&gt;A&lt;/b&gt; plus A"') });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ext.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    expect(await call(page, 'find', 'A', {})).toMatchObject({ total: 2 });
    expect(await call(page, 'replace', 'A', 'Z', { all: true })).toEqual({ replaced: 3, skipped: 0 });
    // Find forgets matches that the replace used up.
    expect(await call(page, 'find', 'A', {})).toMatchObject({ total: 0 });
    const xml = (await call(page, 'getXml')) as string;
    expect(xml).toContain('value="Z"');
    expect(xml).toContain('&lt;b&gt;Z&lt;/b&gt; plus Z');
    await call(page, 'action', 'undo');
    expect(await call(page, 'getXml')).not.toContain('value="Z"');
  });

  test('Visio and Gliffy files convert inside the sandboxed frame', async ({ app: page }) => {
    test.setTimeout(120_000);
    const external: string[] = [];
    page.context().on('request', (r) => {
      const u = r.url();
      if (!u.startsWith('http://localhost:4173/') && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
    });
    await boot(page);
    await seed(page, { 'Ext.drawio': FILE });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ext.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const vsdx = readFileSync(join(process.cwd(), 'tests/fixtures/diagrams/one_box.vsdx')).toString('base64');
    const visio = (await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
      const engine = (document.querySelector('.dg-stage') as unknown as { dgSession: { engine: Engine } }).dgSession.engine;
      return engine.call('importForeign', 'visio', 'one_box.vsdx', bytes).catch((e: Error) => ({ error: e.message }));
    }, vsdx)) as { xml?: string; error?: string };
    expect(visio.error ?? '').toBe('');
    await call(page, 'insertXml', visio.xml);
    expect(await call(page, 'getXml')).toContain('Visio box');
    const gliffy = JSON.stringify({ contentType: 'application/gliffy+json', version: '1.3', stage: { background: '#FFFFFF', width: 200, height: 100, objects: [{
      x: 10, y: 10, width: 100, height: 50, rotation: 0, id: 0, uid: 'com.gliffy.shape.basic.basic_v1.default.rectangle', order: 0, lockAspectRatio: false, lockShape: false,
      graphic: { type: 'Shape', Shape: { tid: 'com.gliffy.stencil.rectangle.basic_v1', strokeWidth: 2, strokeColor: '#333333', fillColor: '#FFFFFF', gradient: false, dropShadow: false, state: 0, shadowX: 0, shadowY: 0, opacity: 1 } },
      children: [{ x: 2, y: 0, width: 96, height: 14, rotation: 0, id: 1, uid: null, order: 1, lockAspectRatio: false, lockShape: false, graphic: { type: 'Text', Text: { tid: null, valign: 'middle', overflow: 'none', vposition: 'none', hposition: 'none', html: '<p style="text-align:center;">Gliffy box</p>', paddingLeft: 2, paddingRight: 2, paddingBottom: 2, paddingTop: 2 } }, children: null }],
    }] } });
    const g = (await call(page, 'importForeign', 'gliffy', 'one_box.gliffy', gliffy).catch((e: Error) => ({ error: e.message }))) as { xml?: string; error?: string };
    expect(g.error ?? '').toBe('');
    expect(g.xml ?? '').toContain('<mxGraphModel');
    await call(page, 'insertXml', g.xml);
    expect(await call(page, 'getXml')).toContain('Gliffy box');
    expect(external).toEqual([]);
  });
});
