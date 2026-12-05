import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, seed } from './qa_helpers';

const SHOTS = process.env.TESSERA_SHOTS ?? 'test-results/strips';

async function registerPanes(page: Page, side: 'left' | 'right', n: number): Promise<void> {
  await page.evaluate(([sd, count]) => {
    const ws = window.__tessera!.workspace;
    const icons = ['list', 'tag', 'star', 'link', 'search', 'file-text', 'settings', 'folder', 'hash', 'network'];
    for (let i = 0; i < (count as number); i++) {
      ws.registerPane({ id: `strip-test-${sd}-${i}`, title: `Strip pane ${i}`, icon: icons[i % icons.length], side: sd as 'left' | 'right', component: () => document.createTextNode(`Pane ${i}`) as never });
    }
    ws.toggleSidebar(sd as 'left' | 'right', true);
  }, [side, n] as const);
}

async function setWidth(page: Page, side: 'left' | 'right', w: number): Promise<void> {
  await page.evaluate(([sd, width]) => (window.__tessera!.workspace as unknown as { setSidebarWidth(s: string, w: number): void }).setSidebarWidth(sd as string, width as number), [side, w] as const);
  await page.waitForTimeout(150);
}

/** Every tab button and the more button lie inside the sidebar head, and the active pane is among them. */
async function expectStripFits(page: Page, side: 'left' | 'right'): Promise<{ shown: number; more: boolean }> {
  const head = page.locator(`.ws-sidebar.is-${side} .ws-sidebar-head`);
  const hb = (await head.boundingBox())!;
  const info = await head.locator('.ws-pane-tabs .icon-btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, more: e.classList.contains('ws-pane-more'), active: e.classList.contains('is-active') }; }));
  for (const b of info) {
    expect(b.l).toBeGreaterThanOrEqual(hb.x - 0.5);
    expect(b.r).toBeLessThanOrEqual(hb.x + hb.width + 0.5);
  }
  // The left head hides its collapse button behind the ribbon toggle.
  const collapse = await head.locator('.ws-sidebar-collapse').boundingBox();
  if (collapse) {
    for (const b of info) {
      if (side === 'left') expect(b.r).toBeLessThanOrEqual(collapse.x + 0.5);
      else expect(b.l).toBeGreaterThanOrEqual(collapse.x + collapse.width - 0.5);
    }
  }
  expect(info.some((b) => b.active)).toBe(true);
  return { shown: info.filter((b) => !b.more).length, more: info.some((b) => b.more) };
}

test.describe('sidebar pane strip', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop strip');

  for (const side of ['right', 'left'] as const) {
    test(`${side} strip never clips and keeps the rest in a more menu`, async ({ app: page }, info) => {
      await boot(page);
      // The ribbon switches left views while it is shown; the left strip is for when the user hides it.
      if (side === 'left') await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', false));
      await registerPanes(page, side, 10);
      let prevShown = 0;
      for (const w of [200, 300, 480]) {
        await setWidth(page, side, w);
        const r = await expectStripFits(page, side);
        expect(r.shown).toBeGreaterThanOrEqual(prevShown);
        prevShown = r.shown;
        await page.screenshot({ path: `${SHOTS}/strip-${side}-${w}-${info.project.name}.png`, clip: await sidebarClip(page, side) });
      }
      // At 200px some panes sit in the menu; choosing one makes it the active pane and keeps it visible in the strip.
      await setWidth(page, side, 200);
      const strip = await expectStripFits(page, side);
      expect(strip.more).toBe(true);
      await page.locator(`.ws-sidebar.is-${side} .ws-pane-more`).click();
      const items = page.locator('.menu-item');
      // The menu's code loads on first use, so wait for it before counting.
      await expect(items.first()).toBeVisible();
      const count = await items.count();
      const total = await page.evaluate((sd) => (window.__tessera!.workspace as unknown as { sidePanes(s: string): unknown[] }).sidePanes(sd).length, side);
      // Every pane is either an icon in the strip or a row in the menu.
      expect(count + strip.shown).toBe(total);
      await expect(items.first().locator('svg')).toBeVisible();
      const label = (await items.last().innerText()).trim();
      await page.screenshot({ path: `${SHOTS}/strip-${side}-more-menu-${info.project.name}.png`, clip: await sidebarClip(page, side) });
      await items.last().click();
      const id = await page.evaluate((sd) => (window.__tessera!.workspace as unknown as { sidebars: Record<string, { active: string }> }).sidebars[sd].active, side);
      expect(id).toContain('strip-test');
      await expect(page.locator(`.ws-sidebar.is-${side} .ws-pane-tabs [data-pane="${id}"]`)).toBeVisible();
      await expectStripFits(page, side);
      expect(label).toContain('Strip pane');
      // Widening shows at least as many icons again.
      await setWidth(page, side, 640);
      const wide = await expectStripFits(page, side);
      expect(wide.shown).toBeGreaterThan(strip.shown);
    });
  }
});

async function sidebarClip(page: Page, side: 'left' | 'right') {
  const b = (await page.locator(`.ws-sidebar.is-${side}`).boundingBox())!;
  return { x: b.x, y: b.y, width: Math.min(b.width, 700), height: 320 };
}

test.describe('tab strip with many tabs', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop tab strip');

  test('scrolls, keeps the active tab in view, fades edges, closes on middle-click', async ({ app: page }, info) => {
    await boot(page);
    const notes: Record<string, string> = {};
    for (let i = 0; i < 30; i++) notes[`Many/Note number ${i} with a long title.md`] = `# Note ${i}`;
    await seed(page, notes);
    await page.evaluate(async () => {
      const ws = window.__tessera!.workspace;
      for (let i = 0; i < 30; i++) await ws.openFile(`Many/Note number ${i} with a long title.md`, { target: 'tab' });
    });
    expect(await page.locator('.ws-tab').count()).toBeGreaterThanOrEqual(30);
    const tabs = page.locator('.ws-tabs').first();
    const dims = await tabs.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sl: el.scrollLeft }));
    expect(dims.sw).toBeGreaterThan(dims.cw);
    // The newest tab is active and fully inside the strip.
    const inView = async (): Promise<void> => {
      const t = (await page.locator('.ws-tab.is-active').boundingBox())!;
      const s = (await tabs.boundingBox())!;
      expect(t.x).toBeGreaterThanOrEqual(s.x - 1);
      expect(t.x + t.width).toBeLessThanOrEqual(s.x + s.width + 1);
    };
    await inView();
    const fade = () => tabs.evaluate((el) => { const cs = getComputedStyle(el); return [cs.getPropertyValue('--tabs-fade-l').trim(), cs.getPropertyValue('--tabs-fade-r').trim()]; });
    await tabs.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await page.waitForTimeout(100);
    const [l1, r1] = await fade();
    expect(parseFloat(l1)).toBeGreaterThan(0);
    expect(parseFloat(r1)).toBe(0);
    await page.screenshot({ path: `${SHOTS}/tabs-30-end-${info.project.name}.png`, clip: { x: 0, y: 0, width: 1280, height: 60 } });
    await tabs.evaluate((el) => (el.scrollLeft = 0));
    await page.waitForTimeout(100);
    const [l2, r2] = await fade();
    expect(parseFloat(l2)).toBe(0);
    expect(parseFloat(r2)).toBeGreaterThan(0);
    await page.screenshot({ path: `${SHOTS}/tabs-30-start-${info.project.name}.png`, clip: { x: 0, y: 0, width: 1280, height: 60 } });
    // Titles ellipsize at minimum width, and the close button of a hovered tab stays inside it.
    const tab = page.locator('.ws-tab').nth(5);
    await tab.scrollIntoViewIfNeeded();
    await tab.hover();
    const m = await tab.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const c = el.querySelector('.ws-tab-close')!.getBoundingClientRect();
      const t = el.querySelector<HTMLElement>('.ws-tab-title')!;
      return { w: r.width, closeInside: c.left >= r.left && c.right <= r.right && c.width > 0, ellipsis: getComputedStyle(t).textOverflow === 'ellipsis' && t.scrollWidth > t.clientWidth };
    });
    expect(m.w).toBeGreaterThanOrEqual(96);
    expect(m.closeInside).toBe(true);
    expect(m.ellipsis).toBe(true);
    await expect(tab.locator('.ws-tab-close')).toHaveCSS('opacity', '1');
    // Activating a tab far from the viewport scrolls it into view.
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { openFile(p: string, o: object): Promise<void> }).openFile('Many/Note number 29 with a long title.md', { target: 'tab' }));
    await inView();
    // Middle-click closes.
    const beforeClose = await page.locator('.ws-tab').count();
    await page.locator('.ws-tab').nth(3).click({ button: 'middle' });
    await expect(page.locator('.ws-tab')).toHaveCount(beforeClose - 1);
  });
});
