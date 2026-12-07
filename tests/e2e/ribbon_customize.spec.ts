import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, openMainNote, pickTheme, settle } from './skin_acceptance_support';

const DEFAULTS = ['view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'graph', 'action:home'];
const item = (page: Page, id: string) => page.locator(`.ws-ribbon [data-ribbon-item="${id}"]`);
const order = (page: Page) => page.locator('.ws-ribbon-items .ws-ribbon-btn').evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).dataset.ribbonItem));
const menu = (page: Page) => page.getByRole('menu');
async function context(page: Page, id = 'manage') {
  await item(page, id).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
}
async function startDrag(page: Page, from: string, to: string, after = false) {
  const a = (await item(page, from).boundingBox())!;
  const b = (await item(page, to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + (after ? b.height - 3 : 3), { steps: 8 });
  await expect(item(page, from)).toHaveClass(/is-dragging/);
  await expect(page.locator('.ws-ribbon-insert')).toBeVisible();
}
async function registerAction(page: Page, id = 'late:wave') {
  await page.evaluate((id) => window.__tessera!.workspace.registerRibbonAction({ id, title: 'Wave', icon: 'star', order: 10, onClick: () => document.body.dataset.waved = 'yes' }), id);
}

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'The phone shell uses its own menu.');
  await boot(page, 'light');
  await openMainNote(page);
});

test('mouse drag crosses kinds; a small movement still clicks; Escape and outside drops cancel', async ({ app: page }) => {
  await registerAction(page);
  await startDrag(page, 'action:late:wave', 'view:search');
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['view:file-explorer', 'action:late:wave', 'view:search', 'view:bookmarks', 'view:tags', 'graph', 'action:home']);
  await expect(page.locator('body')).not.toHaveAttribute('data-waved');
  await page.waitForTimeout(550);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  const b = (await item(page, 'view:search').boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height / 2 + 1);
  await page.mouse.up();
  await expect(item(page, 'view:search')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.sr-input-field').first()).toBeFocused();
  const before = await order(page);
  await startDrag(page, 'graph', 'view:file-explorer');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await order(page)).toEqual(before);
  await expect(page.locator('.ws-ribbon-insert')).toHaveCount(0);
  await startDrag(page, 'graph', 'view:file-explorer');
  await page.mouse.move(600, 400, { steps: 5 });
  await page.mouse.up();
  expect(await order(page)).toEqual(before);
  await expect(page.locator('.ws-ribbon .is-dragging')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.viewState().type)).toBe('markdown');
});

test('order and hidden items persist, including a plugin that registers after reload', async ({ app: page }) => {
  await registerAction(page);
  await startDrag(page, 'action:late:wave', 'view:file-explorer');
  await page.mouse.up();
  await context(page, 'view:tags');
  await menu(page).getByRole('menuitem', { name: 'Hide Tags', exact: true }).click();
  await page.evaluate(async () => { await window.__tessera!.settings.flush(); await (window.__tessera!.workspace as unknown as { flush(): Promise<void> }).flush(); });
  await page.reload();
  await page.waitForSelector('.ws-root');
  await expect(item(page, 'view:tags')).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(['view:file-explorer', 'view:search', 'view:bookmarks', 'graph', 'action:home']);
  await registerAction(page);
  await expect.poll(() => order(page)).toEqual(['action:late:wave', 'view:file-explorer', 'view:search', 'view:bookmarks', 'graph', 'action:home']);
  await registerAction(page, 'new:wave');
  await expect.poll(() => order(page)).toEqual(['action:late:wave', 'view:file-explorer', 'view:search', 'view:bookmarks', 'graph', 'action:new:wave', 'action:home']);
});

test('a drop in its own slot leaves settings untouched and later panes keep their default order', async ({ app: page }) => {
  await settle(page);
  const before = await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.settings.flush();
    document.body.dataset.settingsChanges = '0';
    app.settings.onChange(() => document.body.dataset.settingsChanges = String(Number(document.body.dataset.settingsChanges) + 1));
    return app.fs.readText('.tessera/settings.json');
  });
  await startDrag(page, 'view:file-explorer', 'view:file-explorer', true);
  await page.mouse.up();
  expect(await order(page)).toEqual(DEFAULTS);
  await expect(page.locator('body')).toHaveAttribute('data-settings-changes', '0');
  await expect(page.locator('.ws-ribbon [role="status"]')).toBeEmpty();
  expect(await page.evaluate(async () => {
    await window.__tessera!.settings.flush();
    return window.__tessera!.fs.readText('.tessera/settings.json');
  })).toBe(before);
  await page.evaluate(() => window.__tessera!.workspace.registerPane({ id: 'early', title: 'Early', icon: 'star', side: 'left', order: -1, component: () => document.createTextNode('Invented pane') as never }));
  expect((await order(page))[0]).toBe('view:early');
});

test('Escape reaches the app while a button is held below the drag threshold', async ({ app: page }) => {
  await page.evaluate(() => document.body.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') document.body.dataset.escapeReached = 'yes';
  }, { once: true }));
  const rect = (await item(page, 'view:file-explorer').boundingBox())!;
  await page.mouse.move(rect.x + 24, rect.y + 20);
  await page.mouse.down();
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-escape-reached', 'yes');
  await page.mouse.up();
});

test('keyboard boundaries announce first and last, including repeated messages', async ({ app: page }) => {
  const live = page.locator('.ws-ribbon [role="status"]');
  await item(page, 'view:file-explorer').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(live).toHaveText('Files is already first');
  const first = await live.textContent();
  await page.keyboard.press('Alt+ArrowUp');
  expect((await live.textContent())?.replace(/\u200b/g, '')).toBe('Files is already first');
  expect(await live.textContent()).not.toBe(first);
  await item(page, 'action:home').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(live).toHaveText('Open home is already last');
});

test('menu hides and shows views, pins the optional toggle and resets', async ({ app: page }) => {
  await context(page);
  await expect(menu(page).getByRole('menuitem', { name: 'Reset ribbon' })).toHaveAttribute('aria-disabled', 'true');
  await menu(page).getByRole('menuitemcheckbox', { name: 'Files', exact: true }).click();
  await expect(item(page, 'view:file-explorer')).toHaveCount(0);
  await expect(page.locator('.ws-sidebar.is-left')).not.toHaveClass(/is-collapsed/);
  await expect(page.locator('.ws-sidebar.is-left .ws-sidebar-title')).toHaveText('Files');
  await context(page);
  await expect(menu(page).getByRole('menuitemcheckbox', { name: 'Files', exact: true })).toHaveAttribute('aria-checked', 'false');
  await menu(page).getByRole('menuitemcheckbox', { name: 'Files', exact: true }).click();
  await context(page);
  await menu(page).getByRole('menuitemcheckbox', { name: 'Sidebar toggle', exact: true }).click();
  await expect(item(page, 'sidebar')).toBeVisible();
  expect(await item(page, 'sidebar').evaluate((el) => (el.nextElementSibling as HTMLElement).dataset.ribbonItem)).toBe('manage');
  const sidebar = (await item(page, 'sidebar').boundingBox())!;
  const gear = (await item(page, 'manage').boundingBox())!;
  expect(sidebar.y + sidebar.height).toBe(gear.y);
  await item(page, 'sidebar').click();
  await expect(page.locator('.ws-sidebar.is-left')).toHaveClass(/is-collapsed/);
  await item(page, 'sidebar').click();
  await context(page, 'sidebar');
  await expect(menu(page).getByRole('menuitem', { name: 'Move up', exact: true })).toHaveCount(0);
  await menu(page).getByRole('menuitem', { name: 'Reset ribbon' }).click();
  expect(await order(page)).toEqual(DEFAULTS);
  await expect(item(page, 'sidebar')).toHaveCount(0);
});

test('keyboard reorder keeps focus and announces; visual order controls roving focus and menu moves', async ({ app: page }) => {
  await item(page, 'view:search').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => order(page)).toEqual(['view:search', 'view:file-explorer', 'view:bookmarks', 'view:tags', 'graph', 'action:home']);
  await expect(item(page, 'view:search')).toBeFocused();
  await expect(page.locator('.ws-ribbon [role="status"]')).toHaveText('Search moved to position 1 of 6');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(item(page, 'view:search')).toBeFocused();
  await expect(page.locator('.ws-ribbon [role="status"]')).toHaveText('Search moved to position 2 of 6');
  await page.keyboard.press('Shift+F10');
  await menu(page).getByRole('menuitem', { name: 'Move up', exact: true }).click();
  await expect(item(page, 'view:search')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item(page, 'manage')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'view:search')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'view:file-explorer')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(item(page, 'view:search')).toBeFocused();
  await page.keyboard.press('ContextMenu');
  await menu(page).getByRole('menuitem', { name: 'Hide Search', exact: true }).click();
  await expect(page.locator('.ws-ribbon-btn[tabindex="0"]')).toHaveCount(1);
  await expect(item(page, 'view:file-explorer')).toBeFocused();
});

test('hidden ribbon tabs follow the same view order and include hidden views', async ({ app: page }) => {
  await item(page, 'view:tags').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+ArrowUp');
  await context(page, 'view:tags');
  await menu(page).getByRole('menuitem', { name: 'Hide Tags', exact: true }).click();
  await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(side: string, width: number): void }).setSidebarWidth('left', 640));
  await context(page);
  await menu(page).getByRole('menuitem', { name: 'Hide ribbon', exact: true }).click();
  await expect(page.locator('.ws-ribbon')).toBeHidden();
  await expect(page.getByText('Ribbon hidden. Run "Toggle ribbon" from the command palette or the View menu to show it again.')).toBeVisible();
  await page.evaluate(() => window.__tessera!.commands.execute('app:toggle-ribbon'));
  await expect(page.locator('.ws-ribbon')).toBeVisible();
  await page.evaluate(() => window.__tessera!.commands.execute('app:toggle-ribbon'));
  await expect(page.locator('.ws-ribbon')).toBeHidden();
  const tabs = page.locator('.ws-sidebar.is-left .ws-pane-tabs [data-pane]');
  await expect.poll(() => tabs.evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).dataset.pane))).toEqual(['tags', 'file-explorer', 'search', 'bookmarks']);
  await tabs.first().click();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 400, height: 900 });
  await page.getByTestId('mobile-left').click();
  const drawerTabs = page.locator('.mb-drawer.is-left .ws-pane-tabs [data-pane]');
  await expect.poll(() => drawerTabs.evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).dataset.pane))).toEqual(['file-explorer', 'search', 'bookmarks', 'tags']);
});

test('all items can be hidden; empty space opens the menu; sidebar remains collapsible', async ({ app: page }) => {
  await expect(item(page, 'sidebar')).toHaveCount(0);
  await item(page, 'view:file-explorer').click();
  await expect(page.locator('.ws-sidebar.is-left')).toHaveClass(/is-collapsed/);
  await item(page, 'view:file-explorer').click();
  await page.locator('.ws-sidebar.is-left .ws-sidebar-collapse').click();
  await expect(page.locator('.ws-sidebar.is-left')).toHaveClass(/is-collapsed/);
  await item(page, 'manage').focus();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.locator('.ws-sidebar.is-left')).not.toHaveClass(/is-collapsed/);
  for (const id of DEFAULTS) {
    await context(page, id);
    await menu(page).getByRole('menuitem', { name: /^Hide (Files|Search|Bookmarks|Tags|Graph view|Open home)$/ }).click();
  }
  await expect(page.locator('.ws-ribbon .ws-ribbon-btn')).toHaveCount(1);
  await expect(item(page, 'manage')).toHaveAttribute('tabindex', '0');
  await page.locator('.ws-ribbon-items').click({ button: 'right', position: { x: 24, y: 250 } });
  await expect(menu(page).getByRole('menuitemcheckbox')).toHaveCount(7);
  await menu(page).getByRole('menuitem', { name: 'Reset ribbon' }).click();
  expect(await order(page)).toEqual(DEFAULTS);
});

test('short windows scroll during drag and keep pinned controls reachable', async ({ app: page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.evaluate(() => {
    for (let i = 0; i < 18; i++) window.__tessera!.workspace.registerRibbonAction({ id: `scroll:${i}`, title: `Action ${i}`, icon: 'star', order: i, onClick: () => {} });
  });
  const start = (await item(page, 'view:file-explorer').boundingBox())!;
  const zone = (await page.locator('.ws-ribbon-items').boundingBox())!;
  await page.mouse.move(start.x + 24, start.y + 20);
  await page.mouse.down();
  await page.mouse.move(start.x + 24, zone.y + zone.height - 5, { steps: 8 });
  await expect.poll(() => page.locator('.ws-ribbon-items').evaluate((el) => el.scrollTop)).toBeGreaterThan(120);
  await page.mouse.up();
  expect((await order(page)).indexOf('view:file-explorer')).toBeGreaterThan(4);
  await expect(item(page, 'manage')).toBeInViewport();
  await expect(page.locator('.ws-ribbon-insert')).toHaveCount(0);
});

for (const scheme of ['light', 'dark'] as const) test(`drag and menu appearance in default and mosaic (${scheme})`, async ({ app: page }) => {
  test.setTimeout(60_000);
  const shots = process.env.RIBBON_CUSTOMIZE_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  await page.evaluate((scheme) => window.__tessera!.settings.set('appearance', 'theme', scheme), scheme);
  for (const theme of ['', 'builtin:mosaic'] as const) {
    await pickTheme(page, theme);
    await settle(page);
    await startDrag(page, 'graph', 'view:search');
    if (shots) await page.screenshot({ path: `${shots}/${theme ? 'mosaic' : 'default'}-${scheme}-drag.png`, animations: 'disabled', clip: { x: 0, y: 0, width: 460, height: 900 } });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await context(page, 'view:search');
    await expect(menu(page).getByRole('menuitemcheckbox', { name: 'Search', exact: true })).toHaveAttribute('aria-checked', 'true');
    if (shots) await page.screenshot({ path: `${shots}/${theme ? 'mosaic' : 'default'}-${scheme}-menu.png`, animations: 'disabled', clip: { x: 0, y: 0, width: 460, height: 900 } });
    await page.keyboard.press('Escape');
  }
});

test('touch and pen reorder, and switching to the phone shell cancels a captured drag', async ({ app: page, context: browser }) => {
  const cdp = await browser.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const source = (await item(page, 'graph').boundingBox())!;
  const destination = (await item(page, 'view:search').boundingBox())!;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: source.x + 24, y: source.y + 20 }] });
  await expect(item(page, 'graph')).toHaveClass(/is-dragging/);
  await item(page, 'graph').dispatchEvent('contextmenu');
  await expect(menu(page)).toHaveCount(0);
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: source.x + 24, y: source.y + 20 + (destination.y + 3 - source.y - 20) * i / 8 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => order(page)).toEqual(['view:file-explorer', 'graph', 'view:search', 'view:bookmarks', 'view:tags', 'action:home']);
  const pen = (await item(page, 'graph').boundingBox())!;
  const files = (await item(page, 'view:file-explorer').boundingBox())!;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pen.x + 24, y: pen.y + 20, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen' });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pen.x + 24, y: pen.y + 20 + (files.y + 3 - pen.y - 20) * i / 8, button: 'left', buttons: 1, pointerType: 'pen' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: files.x + 24, y: files.y + 3, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen' });
  await expect.poll(() => order(page)).toEqual(['graph', 'view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'action:home']);
  await startDrag(page, 'graph', 'view:tags');
  await page.setViewportSize({ width: 400, height: 900 });
  await expect(page.locator('.ws-root.is-mobile')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.ws-ribbon-insert')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => order(page)).toEqual(['graph', 'view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'action:home']);
});

test('touch swipes scroll an overflowing ribbon; a long press then move reorders', async ({ app: page, context: browser }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.evaluate(() => {
    for (let i = 0; i < 18; i++) window.__tessera!.workspace.registerRibbonAction({ id: `touch:${i}`, title: `Touch action ${i}`, icon: 'star', onClick: () => {} });
  });
  const cdp = await browser.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const zone = page.locator('.ws-ribbon-items');
  const before = await order(page);
  const saved = await page.evaluate(() => JSON.stringify(window.__tessera!.settings.store.appearance.ribbonCustomization));
  expect(await item(page, 'graph').evaluate((el) => getComputedStyle(el).touchAction)).toBe('pan-y');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 24, y: 226 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 24, y: 226 - i * 20 }] });
    await page.waitForTimeout(20);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => zone.evaluate((el) => el.scrollTop)).toBeGreaterThan(80);
  expect(await order(page)).toEqual(before);
  expect(await page.evaluate(() => JSON.stringify(window.__tessera!.settings.store.appearance.ribbonCustomization))).toBe(saved);
  await expect(page.locator('.ws-ribbon-insert')).toHaveCount(0);
  await page.waitForTimeout(500);
  await zone.evaluate((el) => el.scrollTop = 0);
  const from = (await item(page, 'graph').boundingBox())!;
  const to = (await item(page, 'view:search').boundingBox())!;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 24, y: from.y + 20 }] });
  await expect(item(page, 'graph')).toHaveClass(/is-dragging/);
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 24, y: from.y + 20 + (to.y + 3 - from.y - 20) * i / 8 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => order(page)).toEqual(['view:file-explorer', 'graph', 'view:search', 'view:bookmarks', 'view:tags', 'action:home', ...before.slice(6)]);
  expect(await zone.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(menu(page)).toHaveCount(0);
});

test('the first gesture survives a delayed customization module', async ({ app: page }) => {
  let hits = 0;
  await page.route('**/ribbonCustomize-*.js', async (route) => {
    hits++;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.fallback();
  });
  await page.mouse.move(800, 500);
  await page.reload();
  await page.waitForSelector('.ws-ribbon-items');
  const from = (await item(page, 'graph').boundingBox())!;
  const to = (await item(page, 'view:file-explorer').boundingBox())!;
  await page.mouse.move(from.x + 24, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 24, to.y + 3, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['graph', 'view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'action:home']);
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.viewState().type)).not.toBe('graph');
  await expect(page.locator('.ws-ribbon-insert')).toHaveCount(0);
  expect(hits).toBe(1);
});

test('removing an item during module loading cleans up its pending touch listener', async ({ app: page, context: browser }) => {
  let hits = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => release = resolve);
  await page.route('**/ribbonCustomize-*.js', async (route) => {
    hits++;
    await gate;
    await route.fallback();
  });
  await page.mouse.move(800, 500);
  await page.reload();
  await page.waitForSelector('.ws-ribbon-items');
  const cdp = await browser.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.querySelector(".ws-ribbon-items")' });
  const listeners = async () => (await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId! })).listeners.filter((l) => l.type === 'scroll').length;
  const before = await listeners();
  try {
    const rect = (await item(page, 'graph').boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x + 24, y: rect.y + 20 }] });
    await expect.poll(() => hits).toBe(1);
    expect(await listeners()).toBe(before + 1);
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'ribbonCustomization', 'hidden', ['graph']));
    await expect(item(page, 'graph')).toHaveCount(0);
    release();
    await expect.poll(listeners).toBe(before);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.ws-ribbon-insert')).toHaveCount(0);
  } finally {
    release();
    await cdp.detach();
  }
});

test('menu text meets AA in every skin and scheme and reduced motion removes ribbon transitions', async ({ app: page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate((scheme) => window.__tessera!.settings.set('appearance', 'theme', scheme), scheme);
    for (const theme of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
      await pickTheme(page, theme);
      await settle(page);
      await context(page, 'view:search');
      const ratio = await menu(page).evaluate((el) => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        const lum = (rgb: number[]) => rgb.slice(0, 3).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        return Math.min(...[...el.querySelectorAll<HTMLElement>('.menu-item:not(.is-disabled) .menu-item-label')].map((label) => {
          const ancestors: HTMLElement[] = [];
          for (let node: HTMLElement | null = label; node; node = node.parentElement) ancestors.unshift(node);
          ctx.clearRect(0, 0, 1, 1);
          for (const node of ancestors) { ctx.fillStyle = getComputedStyle(node).backgroundColor; ctx.fillRect(0, 0, 1, 1); }
          const bg = lum([...ctx.getImageData(0, 0, 1, 1).data]);
          ctx.fillStyle = getComputedStyle(label).color;
          ctx.fillRect(0, 0, 1, 1);
          const fg = lum([...ctx.getImageData(0, 0, 1, 1).data]);
          return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
        }));
      });
      expect(ratio, `${theme || 'default'} ${scheme} menu text contrast`).toBeGreaterThanOrEqual(4.5);
      expect(await item(page, 'view:search').evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
      console.log(`Ribbon menu contrast ${theme || 'default'} ${scheme}: ${ratio.toFixed(2)}:1`);
      await page.keyboard.press('Escape');
    }
  }
});
