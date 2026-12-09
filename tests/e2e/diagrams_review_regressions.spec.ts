import type { Page } from '@playwright/test';
import { readDiagram } from '../../src/features/diagrams/model/reader';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const TWO_PAGES = `<mxfile>
  <diagram id="overview" name="Overview"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="a" value="Alpha" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram>
  <diagram id="details" name="Details"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="local" value="Original detail" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram>
</mxfile>`;

type Stage = HTMLElement & { dgSession: DiagramSession };

async function openDiagram(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
  await expect(page.locator('.dg-rail:visible, .dg-error:visible').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.dg-error:visible')).toHaveCount(0);
}

const read = (page: Page, p: string) => page.evaluate((p) => window.__tessera!.vault.read(p), p);

test.describe('review findings', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('F1: after an outside change that cannot be parsed, an edit overwrites the file', async ({ app: page }) => {
    const path = 'Merge.drawio';
    // What `git merge` leaves in a conflicted file.
    const conflicted = `<<<<<<< HEAD\n${TWO_PAGES}\n=======\n${TWO_PAGES.replace('Alpha', 'Beta')}\n>>>>>>> topic\n`;
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    await page.evaluate(async ({ path, conflicted }) => window.__tessera!.vault.modify(path, conflicted), { path, conflicted });
    await expect(page.locator('.dg-error:visible')).toBeVisible({ timeout: 10_000 });
    const errorText = await page.locator('.dg-error:visible').innerText();
    console.log('ERROR OVERLAY:', JSON.stringify(errorText));
    // Is the rail still reachable above the overlay?
    const railHit = await page.evaluate(() => {
      const b = document.querySelector<HTMLElement>('.dg-rail-btn[data-tool="rect"]');
      if (!b) return 'no rail';
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return hit && b.contains(hit) ? 'rail clickable' : `covered by ${hit?.className}`;
    });
    console.log('RAIL:', railHit);
    // The R key of the default keymap runs this command while the diagram has focus.
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:insert-rectangle'));
    await page.waitForTimeout(3000);
    const after = await read(page, path);
    console.log('FILE AFTER EDIT starts with:', JSON.stringify(after.slice(0, 120)));
    console.log('conflict markers kept:', after.includes('<<<<<<<'));
    const copies = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.includes('conflict')));
    console.log('conflict copies:', JSON.stringify(copies));
    expect(after).toBe(conflicted);
  });

  test('F1b: undo after a failed outside reload restores and saves the old diagram over the outside file', async ({ app: page }) => {
    const path = 'Undo.drawio';
    const broken = TWO_PAGES.slice(0, 200);
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    await page.evaluate(async ({ path, broken }) => window.__tessera!.vault.modify(path, broken), { path, broken });
    await expect(page.locator('.dg-error:visible')).toBeVisible({ timeout: 10_000 });
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:undo'));
    await page.waitForTimeout(3000);
    const after = await read(page, path);
    console.log('UNDO: file equals outside version:', after === broken, 'len', after.length);
    expect(after).toBe(broken);
  });

  test('F2: a tessera:// link on a shape is not routed to the URI handler', async ({ app: page }) => {
    const path = 'Links.drawio';
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    const before = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path));
    const uriEvents = await page.evaluate(async () => {
      let n = 0;
      window.addEventListener('tessera:open-uri', () => n++);
      const stage = document.querySelector<HTMLElement & { dgSession: DiagramSession }>('.dg-stage')!;
      stage.dgSession.onLink('tessera://new?name=Planted', false);
      await new Promise((r) => setTimeout(r, 1500));
      return n;
    });
    const after = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path));
    console.log('URI events:', uriEvents, 'new files:', JSON.stringify(after.filter((p) => !before.includes(p))));
    const notices = await page.locator('.notice-text').allInnerTexts();
    console.log('notices:', JSON.stringify(notices));
    expect(uriEvents).toBe(1);
  });

  test('F3: an outside change to an open .drawio.png is overwritten by the next save without a conflict copy', async ({ app: page }) => {
    const path = 'Pic.drawio.png';
    const other = 'Other.drawio.png';
    await boot(page);
    await seed(page, { [path]: '', [other]: '' });
    // Make two real editable PNGs: one with one rectangle, the other with two.
    for (const [p, n] of [[path, 1], [other, 2]] as const) {
      await openDiagram(page, p);
      for (let i = 0; i < n; i++) await page.locator('.dg-rail-btn[data-tool="rect"]').evaluate((b: HTMLButtonElement) => b.click());
      await expect.poll(async () => (await page.evaluate((x) => window.__tessera!.vault.readBinary(x), p)).length, { timeout: 10_000 }).toBeGreaterThan(8);
      await page.waitForTimeout(1500);
      await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
    }
    await openDiagram(page, path);
    // Hold the save so the outside write lands while an edit is pending.
    const stage = page.locator('.dg-stage:visible');
    await stage.evaluate((el: Stage) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held?: (d: number) => void };
      s.held = s.armSave.bind(s);
      s.armSave = () => s.held!(600_000);
    });
    await page.locator('.dg-rail-btn[data-tool="rect"]').evaluate((b: HTMLButtonElement) => b.click());
    await page.evaluate(async ({ path, other }) => {
      const { vault } = window.__tessera!;
      await vault.modify(path, await vault.readBinary(other));
    }, { path, other });
    await page.waitForTimeout(1500);
    const copies = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.includes('conflict')));
    await stage.evaluate((el: Stage) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held: (d: number) => void };
      s.armSave = s.held;
      s.armSave(0);
    });
    await page.waitForTimeout(2500);
    const xml = await stage.evaluate((el: Stage) => el.dgSession.engine.call('getXml'));
    const doc = readDiagram(xml);
    const shapes = 'error' in doc ? -1 : doc.pages.flatMap((p) => p.cells).filter((c) => c.kind === 'vertex').length;
    console.log('PNG: conflict copies', JSON.stringify(copies), 'shapes in editor after save', shapes);
    expect(copies.length).toBe(1);
  });
});

test.describe('review findings 2', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');
  test('F4: closing the tab while a save is reading the diagram loses the edit', async ({ app: page }) => {
    const path = 'Race.drawio';
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    const stage = page.locator('.dg-stage:visible');
    await stage.evaluate((el: Stage) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held?: (d: number) => void };
      s.held = s.armSave.bind(s);
      s.armSave = () => s.held!(600_000);
    });
    await page.locator('.dg-rail-btn[data-tool="rect"]').evaluate((b: HTMLButtonElement) => b.click());
    await expect.poll(() => stage.evaluate((el: Stage) => el.dgSession.isDirty())).toBe(true);
    // The save timer fires (flush starts and awaits getXml), then the user closes the tab.
    await stage.evaluate((el: Stage) => {
      void el.dgSession.flush();
      window.__tessera!.workspace.activeLeaf()!.close();
    });
    await page.waitForTimeout(3000);
    const text = await read(page, path);
    const doc = readDiagram(text);
    const shapes = 'error' in doc ? -1 : doc.pages.flatMap((p) => p.cells).filter((c) => c.kind === 'vertex').length;
    const notices = await page.locator('.notice-text').allInnerTexts();
    console.log('RACE: shapes on disk', shapes, 'notices', JSON.stringify(notices));
    expect(shapes).toBe(3);
  });
});

import { deflateRawSync } from 'node:zlib';

test.describe('review findings 3', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');
  test('F5: a compressed-page bomb in one embed and the embeds after it', async ({ app: page }) => {
    test.setTimeout(180_000);
    const inner = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="x" value="' + 'A'.repeat(Number(process.env.BOMB_MB ?? 150) * 1e6) + '" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell></root></mxGraphModel>';
    const payload = deflateRawSync(Buffer.from(inner), { level: 9 }).toString('base64');
    console.log('BOMB payload chars', payload.length);
    const bomb = `<mxfile><diagram id="p" name="P">${payload}</diagram></mxfile>`;
    const good = TWO_PAGES;
    await boot(page);
    await seed(page, { 'Bomb.drawio': bomb, 'Good.drawio': good, 'Embeds.md': '# Embeds\n\n![[Bomb.drawio]]\n\n![[Good.drawio]]\n' });
    await page.evaluate(() => {
      const w = window as unknown as { maxGap: number };
      w.maxGap = 0;
      let last = performance.now();
      setInterval(() => { const now = performance.now(); w.maxGap = Math.max(w.maxGap, now - last); last = now; }, 50);
    });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Embeds.md'));
    const t0 = Date.now();
    let goodShown = false;
    for (let i = 0; i < 60 && !goodShown; i++) {
      await page.waitForTimeout(1000);
      goodShown = await page.evaluate(() => [...document.querySelectorAll('.dg-embed-img')].some((i) => (i as HTMLImageElement).alt.includes('Good')));
    }
    const msgs = await page.locator('.dg-embed-message').allInnerTexts();
    const gap = await page.evaluate(() => (window as unknown as { maxGap: number }).maxGap);
    console.log('BOMB: good embed shown', goodShown, 'after', Date.now() - t0, 'ms; messages', JSON.stringify(msgs.map((m) => m.slice(0, 120))), 'max main-thread gap', Math.round(gap), 'ms');
    expect(goodShown).toBe(true);
  });
});

test.describe('review findings 4', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');
  test('F6: a body class toggle costs a full theme push per open diagram', async ({ app: page }) => {
    test.setTimeout(180_000);
    let cells = '<mxCell id="0"/><mxCell id="1" parent="0"/>';
    for (let i = 0; i < 5000; i++) cells += `<mxCell id="v${i}" value="Shape ${i}" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="${(i % 100) * 140}" y="${Math.floor(i / 100) * 90}" width="120" height="60" as="geometry"/></mxCell>`;
    const big = `<mxfile><diagram id="p" name="P"><mxGraphModel><root>${cells}</root></mxGraphModel></diagram></mxfile>`;
    await boot(page);
    await seed(page, { 'Big.drawio': big });
    await openDiagram(page, 'Big.drawio');
    await page.waitForTimeout(3000);
    const result = await page.evaluate(async () => {
      const stage = document.querySelector<HTMLElement & { dgSession: DiagramSession }>('.dg-stage')!;
      const engine = stage.dgSession.engine as unknown as { call: (m: string, ...a: unknown[]) => Promise<unknown> };
      const orig = engine.call.bind(engine);
      const calls: string[] = [];
      engine.call = (m: string, ...a: unknown[]) => { calls.push(m); return orig(m, ...a); };
      let maxGap = 0;
      let last = performance.now();
      const iv = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 16);
      for (let i = 0; i < 4; i++) {
        document.body.classList.toggle('review-probe');
        await new Promise((r) => setTimeout(r, 400));
      }
      clearInterval(iv);
      return { calls, maxGap: Math.round(maxGap) };
    });
    console.log('THEME: calls after 4 body class toggles', JSON.stringify(result.calls), 'max main-thread gap', result.maxGap, 'ms');
    expect(result.calls.filter((c) => c === 'setTheme' || c === 'setDefaultStyles')).toEqual([]);
  });
});

test.describe('review findings 5', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');
  test('F7: a shape link followed the way users do reaches the app, and a javascript: link does not', async ({ app: page }) => {
    const xml = `<mxfile><diagram id="p" name="P"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <UserObject id="ok" label="Safe link" link="https://example.invalid/x"><mxCell style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell></UserObject>
      <UserObject id="bad" label="Click me" link="javascript:parent.postMessage('pwned-link','*')"><mxCell style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="120" height="60" as="geometry"/></mxCell></UserObject>
      </root></mxGraphModel></diagram></mxfile>`;
    await boot(page);
    await seed(page, { 'L.drawio': xml });
    await openDiagram(page, 'L.drawio');
    await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement & { dgSession: DiagramSession }>('.dg-stage')!;
      const w = window as unknown as { links: string[]; pwned: string[] };
      w.links = [];
      w.pwned = [];
      stage.dgSession.onLink = (h) => w.links.push(h);
      window.addEventListener('message', (e) => typeof e.data === 'string' && e.data.startsWith('pwned') && w.pwned.push(e.data));
    });
    const inner = page.frameLocator('.dg-stage iframe');
    const follow = async (label: string) => {
      await inner.locator(`text=${label}`).first().click();
      // Selecting a linked shape shows its link under it; clicking that is how a user follows it.
      const hint = inner.locator('.geHint a').first();
      await expect(hint).toBeVisible({ timeout: 5_000 });
      await hint.click();
      await page.waitForTimeout(500);
    };
    await follow('Safe link');
    expect(await page.evaluate(() => (window as unknown as { links: string[] }).links)).toEqual(['https://example.invalid/x']);
    await inner.locator('.geDiagramContainer').click({ position: { x: 600, y: 400 } });
    await inner.locator('text=Click me').first().click();
    await page.waitForTimeout(500);
    const badHint = inner.locator('.geHint a');
    if (await badHint.count()) await badHint.first().click();
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => (window as unknown as { links: string[] }).links)).toEqual(['https://example.invalid/x']);
    expect(await page.evaluate(() => (window as unknown as { pwned: string[] }).pwned)).toEqual([]);
  });

  test('L2: a link event from the frame without a user gesture opens nothing', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'G.drawio': TWO_PAGES });
    await openDiagram(page, 'G.drawio');
    const result = await page.evaluate(async () => {
      const stage = document.querySelector<HTMLElement & { dgSession: DiagramSession }>('.dg-stage')!;
      const links: string[] = [];
      stage.dgSession.onLink = (h) => links.push(h);
      // The frame's own listeners run as if the frame sent the event on its own.
      const engine = stage.dgSession.engine as unknown as { listeners: Map<string, Set<(d: unknown) => void>> };
      for (const fn of engine.listeners.get('link') ?? []) fn({ href: 'https://example.invalid/unasked', newTab: true });
      return links;
    });
    expect(result).toEqual([]);
  });
});

test.describe('review findings 6', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');
  test('H1: a failed reload offers Reload and Open as text, and Reload recovers once the file is good', async ({ app: page }) => {
    const path = 'Recover.drawio';
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    await page.evaluate(async (path) => window.__tessera!.vault.modify(path, '<<<<<<< HEAD\nbroken'), path);
    await expect(page.locator('.dg-error:visible')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.dg-rail')).toHaveCount(0);
    await expect(page.locator('.dg-error button', { hasText: 'Open as text' })).toBeVisible();
    await page.evaluate(async ({ path, xml }) => window.__tessera!.vault.modify(path, xml), { path, xml: TWO_PAGES.replace('Alpha', 'Gamma') });
    // The outside change itself loads the good file.
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.dg-error:visible')).toHaveCount(0);
  });

  test('H2: the editor refuses a compressed page that expands past the limit and opens it only when asked', async ({ app: page }) => {
    test.setTimeout(120_000);
    const inner = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="x" value="' + 'A'.repeat(40e6) + '" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell></root></mxGraphModel>';
    const payload = deflateRawSync(Buffer.from(encodeURIComponent(inner)), { level: 9 }).toString('base64');
    await boot(page);
    await seed(page, { 'Big.drawio': `<mxfile><diagram id="p" name="P">${payload}</diagram></mxfile>` });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Big.drawio'));
    await expect(page.locator('.dg-error:visible')).toContainText('too large to open', { timeout: 30_000 });
    await expect(page.locator('.dg-error button', { hasText: 'Open anyway' })).toBeVisible();
    await expect(page.locator('.dg-rail')).toHaveCount(0);
  });
});

test.describe('review findings 7', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('M4: hiding the page starts a held save at once', async ({ app: page }) => {
    const path = 'Hide.drawio';
    await boot(page);
    await seed(page, { [path]: TWO_PAGES });
    await openDiagram(page, path);
    const stage = page.locator('.dg-stage:visible');
    await stage.evaluate((el: Stage) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held?: (d: number) => void };
      s.held = s.armSave.bind(s);
      s.armSave = () => s.held!(600_000);
    });
    await page.locator('.dg-rail-btn[data-tool="rect"]').evaluate((b: HTMLButtonElement) => b.click());
    await expect.poll(() => stage.evaluate((el: Stage) => el.dgSession.isDirty())).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => {
      const doc = readDiagram(await read(page, path));
      return 'error' in doc ? -1 : doc.pages.flatMap((p) => p.cells).filter((c) => c.kind === 'vertex').length;
    }, { timeout: 5_000 }).toBe(3);
  });

  test('L7: a compressed page without an id stays compressed after an edit', async ({ app: page }) => {
    const path = 'NoId.drawio';
    const model = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="Alpha" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel>';
    const payload = deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64');
    await boot(page);
    const original = `<mxfile><diagram name="Only">${payload}</diagram><diagram id="plain" name="Plain">${model}</diagram></mxfile>`;
    await seed(page, { [path]: original });
    await openDiagram(page, path);
    await page.locator('.dg-rail-btn[data-tool="rect"]').evaluate((b: HTMLButtonElement) => b.click());
    await expect.poll(async () => (await read(page, path)) !== original, { timeout: 10_000 }).toBe(true);
    const saved = await read(page, path);
    // The first page is compressed text again; only the plain page is inline XML.
    expect(saved.match(/<mxGraphModel/g)?.length).toBe(1);
  });
});
