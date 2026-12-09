import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, expect, seed, test } from './panes_harness';

const fixture = (name: string) => readFile(join(process.cwd(), 'tests/fixtures/diagrams', name), 'utf8');

const TWO_PAGES = `<mxfile host="drawio">
  <diagram id="p-one" name="Overview">
    <mxGraphModel grid="1" gridSize="10"><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="Ingest" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="b" value="Store" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="80" height="80" as="geometry"/></mxCell>
      <mxCell id="e" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel>
  </diagram>
  <diagram id="p-two" name="Details">
    <mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>
  </diagram>
</mxfile>
`;

test.describe('diagram editor', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('opens without writing, edits and saves', async ({ app: page }) => {
    const external: string[] = [];
    page.context().on('request', (r) => {
      if (!r.url().startsWith('http://localhost:4173/') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) external.push(r.url());
    });
    await boot(page);
    await seed(page, { 'Pipeline.drawio': TWO_PAGES });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Pipeline.drawio'));
    const frame = page.locator('.dg-stage iframe');
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.dg-page')).toHaveText(['Overview', 'Details']);
    const inner = page.frameLocator('.dg-stage iframe');
    await expect(inner.locator('svg text, svg foreignObject div').filter({ hasText: 'Ingest' }).first()).toBeVisible();

    // Opening never writes the file.
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'))).toBe(TWO_PAGES);

    await page.locator('.dg-rail-btn[data-tool="rect"]').click();
    await expect.poll(async () => (await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'))).match(/vertex="1"/g)?.length, { timeout: 10_000 }).toBe(3);
    const saved = await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'));
    expect(saved).toContain('host="Tessera"');
    expect(saved).toContain('name="Details"');
    expect(saved.match(/vertex="1"/g)?.length).toBe(3);
    // The file stays uncompressed because it was uncompressed.
    expect(saved).toContain('<mxGraphModel');

    // Undo goes back to the original shapes.
    await page.locator('.dg-top button[aria-label="Undo"]').click();
    await expect.poll(async () => (await page.evaluate(() => window.__tessera!.vault.read('Pipeline.drawio'))).match(/vertex="1"/g)?.length, { timeout: 10_000 }).toBe(2);

    // Switching pages.
    await page.locator('.dg-page', { hasText: 'Details' }).click();
    await expect(page.locator('.dg-page[aria-selected="true"]')).toHaveText('Details');
    expect(external).toEqual([]);
  });

  test('opens a large synthetic diagram', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Synthetic.drawio': await fixture('synthetic_100.drawio') });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Synthetic.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.dg-zoom-label')).toHaveText(/\d+%/);
    // Nothing the user can see or hover inside the frame names the upstream product.
    const upstream = await page.frames().find((f) => f.url().includes('frame.html'))!.evaluate(() => {
      const seen: string[] = [document.body.innerText];
      for (const el of Array.from(document.querySelectorAll('[title], a[href], [aria-label], [alt]'))) {
        if (!(el as HTMLElement).checkVisibility?.()) continue;
        seen.push(el.getAttribute('title') ?? '', el.getAttribute('href') ?? '', el.getAttribute('aria-label') ?? '', el.getAttribute('alt') ?? '');
      }
      return seen.join('\n').match(/draw\.io|drawio|jgraph|diagrams\.net/gi) ?? [];
    });
    expect(upstream).toEqual([]);
    // The engine's own page tabs, with their link to the upstream repository, are never built.
    const engineFrame = page.frameLocator('.dg-stage iframe');
    await expect(engineFrame.locator('.geTabContainer a, a[href*="github.com"]')).toHaveCount(0);
    // The minimap is a second rendering of the graph, so it exists only while shown.
    const minimap = page.frameLocator('.dg-stage iframe').locator('.dg-minimap');
    await expect(minimap).toHaveCount(0);
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:toggle-minimap'));
    await expect(minimap.locator('svg')).toBeVisible();
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:toggle-minimap'));
    await expect(minimap).toHaveCount(0);
  });

  test('keeps keyboard focus on the canvas after a tool click', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Keys.drawio': TWO_PAGES });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Keys.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const read = () => page.evaluate(() => window.__tessera!.vault.read('Keys.drawio'));
    await page.locator('.dg-rail-btn[data-tool="rect"]').click();
    await expect.poll(async () => (await read()).match(/vertex="1"/g)?.length, { timeout: 10_000 }).toBe(3);
    // Typing with a shape selected starts its label.
    await page.keyboard.type('Cache');
    await page.keyboard.press('Escape');
    await expect.poll(read, { timeout: 10_000 }).toContain('value="Cache"');
    // Arrow keys stay with the engine; Mod+D goes through the app keymap (diagrams:duplicate).
    const xOf = () => page.evaluate(async () => {
      const doc = new DOMParser().parseFromString(await window.__tessera!.vault.read('Keys.drawio'), 'application/xml');
      return doc.querySelector('mxCell[value="Cache"] > mxGeometry')?.getAttribute('x') ?? null;
    });
    const before = await xOf();
    expect(before).not.toBeNull();
    await page.keyboard.press('ArrowRight');
    await expect.poll(xOf, { timeout: 10_000 }).not.toBe(before);
    await page.keyboard.press('ControlOrMeta+d');
    await expect.poll(async () => (await read()).match(/value="Cache"/g)?.length, { timeout: 10_000 }).toBe(2);
  });

  test('the frame cannot take focus by itself', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Focus.drawio': TWO_PAGES });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Focus.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    expect(await page.locator('.dg-stage iframe').getAttribute('allow')).toContain("focus-without-user-activation 'none'");
    expect(await page.locator('.dg-stage iframe').getAttribute('sandbox')).toBe('allow-scripts');
    // The app has focus in one of its own inputs.
    await page.evaluate(() => {
      const i = document.createElement('input');
      i.id = 'focus-probe';
      document.body.append(i);
      i.focus();
    });
    await expect(page.locator('#focus-probe')).toBeFocused();
    // A script in the frame tries every way to take focus. Playwright's own evaluate runs with a user
    // gesture, so the script goes through CDP with `userGesture: false`, as a file's script would run.
    const cdp = await page.context().newCDPSession(page);
    const contexts: { id: number; frameId: string; isDefault: boolean }[] = [];
    cdp.on('Runtime.executionContextCreated', (e) => contexts.push({ id: e.context.id, frameId: String(e.context.auxData?.frameId ?? ''), isDefault: !!e.context.auxData?.isDefault }));
    await cdp.send('Runtime.enable');
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const child = frameTree.childFrames?.find((c) => c.frame.url.endsWith('/diagrams/frame.html'));
    expect(child).toBeTruthy();
    const ctx = contexts.find((c) => c.frameId === child!.frame.id && c.isDefault);
    expect(ctx).toBeTruthy();
    const res = await cdp.send('Runtime.evaluate', {
      contextId: ctx!.id,
      userGesture: false,
      expression: `window.focus(); document.querySelector('.geDiagramContainer')?.focus(); const t = document.createElement('textarea'); document.body.append(t); t.focus(); 'ran'`,
    });
    expect(res.result.value).toBe('ran');
    await page.waitForTimeout(300);
    await expect(page.locator('#focus-probe')).toBeFocused();
    await page.keyboard.type('abc');
    await expect(page.locator('#focus-probe')).toHaveValue('abc');
  });

  test('a hostile diagram runs no script and makes no request', async ({ app: page }) => {
    // A request the frame's policy blocks never reaches the network; one that reaches routing does.
    const external: string[] = [];
    await page.context().route('https://tracker.invalid/**', (route) => {
      external.push(route.request().url());
      return route.abort();
    });

    await boot(page);
    await page.evaluate(() => {
      (window as unknown as { pwned: string[] }).pwned = [];
      window.addEventListener('message', (e) => {
        if (typeof e.data === 'string' && e.data.startsWith('pwned')) (window as unknown as { pwned: string[] }).pwned.push(e.data);
      });
    });
    await seed(page, { 'Hostile.drawio': await fixture('hostile.drawio') });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Hostile.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const inner = page.frameLocator('.dg-stage iframe');
    await expect(inner.locator('text=Innocent label').first()).toBeVisible();
    // Clicking a shape whose link is javascript: opens nothing.
    await inner.locator('text=Click me').first().click();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { pwned: string[] }).pwned)).toEqual([]);
    expect(await inner.locator('.geDiagramContainer :is(script, iframe, object, embed)').count()).toBe(0);
    expect(page.url()).toMatch(/^http:\/\/localhost:4173\//);
    expect(external).toEqual([]);
  });

  test('the frame page does nothing when opened directly', async ({ app: page }) => {
    const res = await page.goto('http://localhost:4173/diagrams/frame.html', { waitUntil: 'commit' });
    expect(res?.status()).toBe(200);
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => typeof (window as unknown as { EditorUi?: unknown }).EditorUi)).toBe('undefined');
    expect(await page.evaluate(() => document.body?.childElementCount ?? 0)).toBe(0);
  });

  test('the build sends the frame policy as a header', async () => {
    const dist = process.env.TESSERA_DIST ?? join(process.cwd(), 'dist');
    const headers = await readFile(join(dist, '_headers'), 'utf8');
    expect(headers).toContain('/diagrams/frame.html\n  Content-Security-Policy: sandbox allow-scripts; frame-ancestors \'self\';');
  });
});
