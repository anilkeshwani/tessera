import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, closeOverlays, command, openMainNote, pickTheme, settle, type Scheme, type SkinId } from './skin_acceptance_support';

/**
 * The ribbon is a view switcher, as in VS Code's activity bar: the same items at the same size and
 * place in every theme and skin. Actions that used to sit in it live in menus, panes and the palette.
 * Set RIBBON_SHOTS to a folder to save a screenshot of the ribbon and left sidebar per skin and scheme.
 */
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
test.skip(({ isMobile }) => !!isMobile, 'the ribbon is desktop only; the phone menu is covered below and in shell_mobile');

const SHOTS = process.env.RIBBON_SHOTS;
// The Git pane registers only in the desktop app, so the browser shows four views.
const ITEMS = ['view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'graph', 'action:home', 'manage'];

const item = (page: Page, id: string) => page.locator(`.ws-ribbon [data-ribbon-item="${id}"]`);
const leftOpen = (page: Page) => page.evaluate(() => (window.__tessera!.workspace as unknown as { sidebars: { left: { open: boolean } } }).sidebars.left.open);
const shownPane = (page: Page) => page.evaluate(() => (window.__tessera!.workspace as unknown as { shownPane(s: string): { id: string } | null }).shownPane('left')?.id ?? null);

interface Probe {
  width: number;
  left: number;
  /** Items in the top groups measure from the ribbon's top; the gear from its bottom, since a skin's status bar sets where the ribbon ends. */
  items: { id: string; x: number; y: number; w: number; h: number; icon: number }[];
}

function probe(page: Page): Promise<Probe> {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('.ws-ribbon')!;
    const b = bar.getBoundingClientRect();
    return {
      width: b.width,
      left: b.left,
      items: [...bar.querySelectorAll<HTMLElement>('.ws-ribbon-btn')].map((el) => {
        const r = el.getBoundingClientRect();
        const y = el.closest('.ws-ribbon-bottom') ? b.bottom - r.top : r.top - b.top;
        return { id: el.dataset.ribbonItem!, x: r.left, y, w: r.width, h: r.height, icon: el.querySelector('svg')!.getBoundingClientRect().width };
      }),
    };
  });
}

function expectSameGeometry(a: Probe, b: Probe, what: string): void {
  expect(b.items.map((i) => i.id), what).toEqual(a.items.map((i) => i.id));
  expect(Math.abs(b.width - a.width), `${what}: width`).toBeLessThanOrEqual(0.5);
  expect(Math.abs(b.left - a.left), `${what}: left`).toBeLessThanOrEqual(0.5);
  a.items.forEach((x, i) => {
    const y = b.items[i];
    for (const k of ['x', 'y', 'w', 'h', 'icon'] as const) expect(Math.abs(y[k] - x[k]), `${what}: ${x.id} ${k}`).toBeLessThanOrEqual(0.5);
  });
}

/** Features apply at the next launch, so this saves the setting and reloads. */
async function enableFeatures(page: Page, ids: string[]): Promise<void> {
  await page.evaluate(async (list) => {
    for (const id of list) window.__tessera!.settings.set('features', id, true);
    await (window.__tessera!.workspace as unknown as { flush(): Promise<void> }).flush();
    await window.__tessera!.settings.flush();
  }, ids);
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(900, 600);
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: 0, y: 0, width: 520, height: 900 } });
}

test.describe('ribbon view switcher', () => {
  for (const scheme of ['light', 'dark'] as Scheme[]) {
    test(`same items, order and geometry in every skin (${scheme})`, async ({ app: page }) => {
      test.setTimeout(120_000);
      await boot(page, scheme);
      await page.evaluate(() => document.body.classList.add('is-electron-mac'));
      let base: Probe | null = null;
      for (const skin of ['', 'editorial', 'instrument', 'mosaic'] as ('' | SkinId)[]) {
        await pickTheme(page, skin ? `builtin:${skin}` : '');
        await openMainNote(page);
        await settle(page);
        await expect(page.locator('.ws-ribbon')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.hasAttribute('data-layout-ribbon'))).toBe(false);
        const p = await probe(page);
        expect(p.items.map((i) => i.id)).toEqual(ITEMS);
        expect(p.width).toBe(48);
        for (const i of p.items) {
          expect(i.icon, `${skin || 'default'} ${i.id} icon`).toBe(20);
          expect(i.h, `${skin || 'default'} ${i.id} height`).toBe(40);
        }
        if (base) expectSameGeometry(base, p, `${skin} ${scheme}`);
        else base = p;
        // The view shown in the open sidebar carries the indicator.
        await expect(item(page, 'view:file-explorer')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('.ws-sidebar.is-left .ws-sidebar-title')).toHaveText('Files');
        await shoot(page, `${skin || 'default'}-${scheme}`);
      }
    });
  }

  test('switches views, collapses on the shown view and hides the left tab strip', async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    const head = page.locator('.ws-sidebar.is-left .ws-sidebar-head');
    await expect(head.locator('.ws-pane-tabs')).toBeHidden();
    await expect(head.locator('.ws-sidebar-title')).toHaveText('Files');

    await item(page, 'view:search').click();
    expect(await shownPane(page)).toBe('search');
    await expect(item(page, 'view:search')).toHaveAttribute('aria-pressed', 'true');
    await expect(item(page, 'view:file-explorer')).toHaveAttribute('aria-pressed', 'false');
    await expect(head.locator('.ws-sidebar-title')).toHaveText('Search');

    // Tags is a vault-wide view, so it lives on the left.
    await item(page, 'view:tags').click();
    await expect(page.locator('.ws-sidebar.is-left .ws-sidebar-title')).toHaveText('Tags');

    await item(page, 'view:tags').click();
    expect(await leftOpen(page)).toBe(false);
    await expect(item(page, 'view:tags')).toHaveAttribute('aria-pressed', 'false');
    await item(page, 'view:bookmarks').click();
    expect(await leftOpen(page)).toBe(true);
    expect(await shownPane(page)).toBe('bookmarks');

    // The tooltip names the view and its shortcut.
    await item(page, 'view:search').hover();
    await expect(page.locator('.tooltip')).toHaveText(/^Search \(.+F\)$/);

    // With the ribbon hidden by the user, the tab strip comes back so every view stays reachable.
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', false));
    await expect(page.locator('.ws-ribbon')).toBeHidden();
    await expect(head.locator('.ws-pane-tabs')).toBeVisible();
    await expect(head.locator('.ws-sidebar-title')).toBeHidden();
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', true));
    await expect(head.locator('.ws-pane-tabs')).toBeHidden();
  });

  test('keyboard: one tab stop, arrows move, Enter switches, focus ring shows', async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    const stops = await page.locator('.ws-ribbon .ws-ribbon-btn[tabindex="0"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ribbonItem));
    expect(stops).toEqual(['view:file-explorer']);
    await item(page, 'view:file-explorer').focus();
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'view:search')).toBeFocused();
    const ring = await item(page, 'view:search').evaluate((el) => getComputedStyle(el, '::before').boxShadow);
    expect(ring).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect.poll(() => shownPane(page)).toBe('search');
    // The search pane takes focus; the ribbon's tab stop follows the shown view.
    await expect(page.locator('.ws-ribbon .ws-ribbon-btn[tabindex="0"]')).toHaveAttribute('data-ribbon-item', 'view:search');
    // Search loads lazily and focuses its input on mount; wait before moving focus back.
    await expect(page.locator('.sr-input-field').first()).toBeFocused();
    await item(page, 'view:search').focus();
    await page.keyboard.press('End');
    await expect(item(page, 'manage')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'view:file-explorer')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(item(page, 'manage')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(item(page, 'view:file-explorer')).toBeFocused();
    expect(await page.locator('.ws-ribbon .ws-ribbon-btn[tabindex="0"]').count()).toBe(1);
  });

  test('gear menu: settings, shortcuts, themes, palette, layouts, switch vault', async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    const menu = page.getByRole('menu');
    const open = async () => {
      await closeOverlays(page);
      await item(page, 'manage').click();
      await expect(menu).toBeVisible();
    };
    await open();
    expect((await menu.boundingBox())!.x - ((await item(page, 'manage').boundingBox())!.x + (await item(page, 'manage').boundingBox())!.width)).toBe(4);
    const labels = await menu.getByRole('menuitem').allInnerTexts();
    const names = labels.map((l) => l.split('\n')[0].trim());
    expect(names).toEqual(['Settings', 'Keyboard shortcuts', 'Themes', 'Command palette', 'Manage workspace layouts', 'Switch vault']);
    await expect(item(page, 'manage')).toHaveAttribute('aria-expanded', 'true');
    // A second press on the gear closes its menu without reopening it.
    await item(page, 'manage').click();
    await expect(menu).toBeHidden();
    await page.waitForTimeout(150);
    await expect(menu).toBeHidden();
    await expect(item(page, 'manage')).toHaveAttribute('aria-expanded', 'false');
    await open();

    await menu.getByRole('menuitem', { name: /^Settings/ }).click();
    await expect(page.locator('.modal-settings')).toBeVisible();
    await open();
    await menu.getByRole('menuitem', { name: /^Keyboard shortcuts/ }).click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.viewState().type)).toBe('keybindings');
    await open();
    await menu.getByRole('menuitem', { name: /^Themes/ }).click();
    await expect(page.locator('.cz-item').first()).toBeVisible();
    await open();
    await menu.getByRole('menuitem', { name: /^Command palette/ }).click();
    await expect(page.locator('.suggest-input')).toBeVisible();

    // Workspaces is off by default: the item says how to turn it on, then manages layouts once it is.
    await open();
    await menu.getByRole('menuitem', { name: /^Manage workspace layouts/ }).click();
    await expect(page.locator('.modal-settings')).toBeVisible();
    await closeOverlays(page);
    await enableFeatures(page, ['workspaces']);
    await expect.poll(() => page.evaluate(() => !!window.__tessera!.commands.get('workspaces:manage'))).toBe(true);
    await open();
    await menu.getByRole('menuitem', { name: /^Manage workspace layouts/ }).click();
    await expect(page.getByText('Save current layout')).toBeVisible();
  });

  test('every action that left the ribbon has a home', async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    const hasKey = (id: string) => page.evaluate((c) => !!window.__tessera!.commands.keyLabel(c), id);
    const ribbonTitles = await page.locator('.ws-ribbon .ws-ribbon-btn').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    for (const gone of ['Create new note', 'Open quick switcher', 'Open command palette', "Open today's daily note", 'Open random note']) expect(ribbonTitles).not.toContain(gone);

    // New note: the Files pane header, the tab bar's new tab button and Cmd+N.
    const before = await page.evaluate(() => window.__tessera!.vault.markdownFiles().length);
    await page.locator('[data-testid="fx-new-note"]').click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.markdownFiles().length)).toBe(before + 1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.ws-tab-new').first()).toBeVisible();
    expect(await hasKey('app:new-note')).toBe(true);

    // Quick switcher and command palette: shortcuts.
    expect(await hasKey('switcher:open')).toBe(true);
    expect(await hasKey('command-palette:open')).toBe(true);

    // Today's daily note: Cmd+K D, and the calendar's Today button once the calendar shows today.
    expect(await hasKey('daily-notes:open-today')).toBe(true);
    await page.evaluate(() => window.__tessera!.workspace.revealPane('calendar'));
    const today = page.locator('.cal-today');
    await expect(today).toHaveClass(/is-here/);
    await expect(today).toHaveAttribute('title', "Open today's daily note");
    await today.click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toMatch(/\d{4}-\d{2}-\d{2}\.md$/);

    // Random note: the palette.
    await command(page, 'command-palette:open');
    await page.keyboard.type('random note');
    await expect(page.locator('.suggest-item', { hasText: 'Open random note' }).first()).toBeVisible();
    await closeOverlays(page);

    // Record audio: the note's "More options" menu while the feature is on.
    await enableFeatures(page, ['audio-recorder', 'sync']);
    await openMainNote(page);
    await expect.poll(() => page.evaluate(() => !!window.__tessera!.commands.get('audio-recorder:start'))).toBe(true);
    await page.locator('.ws-group.is-active .ws-view-header').getByRole('button', { name: 'More options' }).click();
    await expect(page.getByRole('menuitem', { name: /^Record audio/ })).toBeVisible();
    await closeOverlays(page);
    await page.keyboard.press('Escape');

    // Sync now: Cmd+K S and the palette while Sync is on.
    await expect.poll(() => page.evaluate(() => window.__tessera!.commands.available().some((c) => c.id === 'sync:now'))).toBe(true);
    expect(await hasKey('sync:now')).toBe(true);

    // Home is the one built-in ribbon action; plugins join the same reorderable list.
    expect(await page.evaluate(() => (window.__tessera!.workspace as unknown as { ribbonList(): unknown[] }).ribbonList().length)).toBe(1);
    await expect(page.locator('.ws-ribbon-items [data-ribbon]')).toHaveCount(1);
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { registerRibbonAction(a: object): void }).registerRibbonAction({ id: 'demo:wave', title: 'Wave', icon: 'star', onClick: () => document.body.setAttribute('data-waved', '1') }));
    await expect(page.locator('.ws-ribbon-items [data-ribbon="demo:wave"]')).toBeVisible();
    const zone = page.locator('.ws-ribbon-items');
    await expect(zone.locator(':scope > .ws-ribbon-btn')).toHaveCount(7);
    expect(await zone.locator(':scope > *').count()).toBe(await zone.locator('.ws-ribbon-btn').count());
    await expect(zone.getByRole('separator')).toHaveCount(0);
    await page.locator('[data-ribbon="demo:wave"]').click();
    await expect(page.locator('body')).toHaveAttribute('data-waved', '1');
  });

  test('a view with a count shows a badge, capped at 99+, and names the count to screen readers', async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    await page.evaluate(() => {
      const ws = window.__tessera!.workspace;
      const body = () => document.createTextNode('Pane body') as never;
      ws.registerPane({ id: 'badge-few', title: 'Few', icon: 'list', side: 'left', order: 90, badge: () => 3, component: body });
      ws.registerPane({ id: 'badge-many', title: 'Many', icon: 'list', side: 'left', order: 91, badge: () => 250, component: body });
      ws.registerPane({ id: 'badge-none', title: 'None', icon: 'list', side: 'left', order: 92, badge: () => 0, component: body });
    });
    await expect(item(page, 'view:badge-few').locator('.ws-ribbon-badge')).toHaveText('3');
    await expect(item(page, 'view:badge-few')).toHaveAttribute('aria-label', 'Few (3)');
    await expect(item(page, 'view:badge-many').locator('.ws-ribbon-badge')).toHaveText('99+');
    await expect(item(page, 'view:badge-many')).toHaveAttribute('aria-label', 'Many (250)');
    await expect(item(page, 'view:badge-none').locator('.ws-ribbon-badge')).toHaveCount(0);
    await expect(item(page, 'view:badge-none')).toHaveAttribute('aria-label', 'None');
    // The badge stays inside its 48 px column.
    const fits = await item(page, 'view:badge-many').evaluate((el) => {
      const b = el.querySelector('.ws-ribbon-badge')!.getBoundingClientRect();
      const r = el.closest('.ws-ribbon')!.getBoundingClientRect();
      return b.left >= r.left && b.right <= r.right;
    });
    expect(fits).toBe(true);
    await shoot(page, 'badges');
  });

  test('a stale "ribbon: hidden" from older versions never hides the ribbon', async ({ app: page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('ribbon-seeded')) return;
      sessionStorage.setItem('ribbon-seeded', '1');
      localStorage.setItem('tessera:layout:last', JSON.stringify({ ribbon: 'hidden', focusTile: 'on' }));
    });
    await boot(page, 'light');
    await expect(page.locator('.ws-ribbon')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-layout-ribbon'))).toBe(false);
    // A saved per-vault override from then is ignored too.
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'layout', { ribbon: 'hidden' } as never));
    await page.waitForTimeout(300);
    await expect(page.locator('.ws-ribbon')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-layout-ribbon'))).toBe(false);
  });

  test('Editorial keeps one vault title through a resize to phone width and back', async ({ app: page }) => {
    await boot(page, 'light');
    await pickTheme(page, 'builtin:editorial');
    await openMainNote(page);
    await expect(page.locator('.skin-vault-title')).toHaveCount(1);
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(page.locator('.ws-root.is-mobile')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.ws-root.is-desktop')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.locator('.skin-vault-title')).toHaveCount(1);
    await expect(page.locator('.ws-ribbon')).toBeVisible();
  });
});

test.describe('phone menu', () => {
  test.use({ viewport: { width: 400, height: 860 } });
  test('offers the actions the ribbon used to hold', async ({ app: page }) => {
    await boot(page, 'light');
    await expect(page.locator('.ws-root.is-mobile')).toBeVisible();
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.locator('.sheet .sheet-row-label').first()).toBeVisible();
    const names = (await page.locator('.sheet .sheet-row-label').allInnerTexts()).map((l) => l.trim());
    for (const n of ['New note', 'Quick switcher', 'Command palette', "Open today's daily note", 'Open random note', 'Graph view', 'Manage workspace layouts', 'Settings', 'Switch vault']) expect(names).toContain(n);
  });
});
