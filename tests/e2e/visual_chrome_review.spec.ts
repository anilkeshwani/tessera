import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Screenshots of the desktop chrome in six themes for visual review: the main window with both
// sidebars, several tabs and a split, the palette, the switcher, a menu, a modal, notices, the
// canvas, the empty states and a 900 px window. Written to CHROME_SHOTS_DIR.
const DIR = process.env.CHROME_SHOTS_DIR ?? 'test-results/chrome';

const THEMES: { name: string; scheme: 'light' | 'dark'; theme: string }[] = [
  { name: 'default-light', scheme: 'light', theme: '' },
  { name: 'default-dark', scheme: 'dark', theme: '' },
  { name: 'flexoki-light', scheme: 'light', theme: 'builtin:flexoki' },
  { name: 'github-dark', scheme: 'dark', theme: 'builtin:github' },
  { name: 'catppuccin-dark', scheme: 'dark', theme: 'builtin:catppuccin' },
  { name: 'border-light', scheme: 'light', theme: 'builtin:border' },
];

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.waitForSelector('#tessera-theme', { state: 'attached' });
}

async function setTheme(page: Page, scheme: string, theme: string): Promise<void> {
  await page.evaluate(([s, t]) => {
    const app = window.__tessera!;
    app.settings.set('appearance', 'theme', s as 'dark');
    app.settings.set('appearance', 'themeName', t);
  }, [scheme, theme]);
  await page.waitForTimeout(400);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.mouse.move(1, 450);
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${DIR}/${name}.png` });
}

async function closeOverlays(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
}

/** Three tabs on the left, a split on the right, both sidebars open. */
async function arrange(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const ws = window.__tessera!.workspace;
    await ws.openFile('Welcome/Quick tour.md', { target: 'tab' });
    await ws.openFile('Guides/Linking notes.md', { target: 'tab' });
    await ws.openFile('Start here.md', { target: 'tab' });
    await ws.openFile('Guides/Callouts gallery.md', { target: 'split-right' });
    ws.toggleSidebar('left', true);
    ws.toggleSidebar('right', true);
  });
  await page.waitForTimeout(600);
}

test.use({ viewport: { width: 1440, height: 900 } });

test.describe('chrome visual review', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  for (const t of THEMES) {
    test(`chrome in ${t.name}`, async ({ app: page }) => {
      test.setTimeout(120_000);
      await boot(page);
      await setTheme(page, t.scheme, t.theme);
      await arrange(page);
      await shot(page, `${t.name}-01-main`);

      await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
      await page.waitForSelector('.modal-suggest .suggest-item');
      await page.keyboard.type('toggle');
      await shot(page, `${t.name}-02-palette`);
      await closeOverlays(page);

      await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
      await page.waitForSelector('.modal-suggest .suggest-item');
      await shot(page, `${t.name}-03-switcher`);
      await closeOverlays(page);

      await page.locator('.ws-tab').first().click({ button: 'right' });
      await page.waitForSelector('.menu');
      await shot(page, `${t.name}-04-menu`);
      await closeOverlays(page);

      await page.evaluate(() => void window.__tessera!.ui.confirm({ title: 'Delete "Quick tour"?', message: 'The note moves to the system trash. Links to it stay in place.', confirmLabel: 'Delete', danger: true }));
      await page.waitForSelector('.modal-dialog');
      await shot(page, `${t.name}-05-modal`);
      await closeOverlays(page);

      await page.evaluate(() => {
        const ui = window.__tessera!.ui;
        ui.notice('Copied link to clipboard', { timeout: 0 });
        ui.notice('Moved 3 notes to Archive', { timeout: 0 });
        ui.notice('Could not rename: a file with that name already exists', { kind: 'error', timeout: 0 });
      });
      await shot(page, `${t.name}-06-notices`);
      await page.locator('.notice').evaluateAll((els) => els.forEach((e) => (e as HTMLElement).click()));
      await page.waitForTimeout(300);

      await page.evaluate(async () => {
        const ws = window.__tessera!.workspace;
        await ws.openFile('Canvases/Tessera map.canvas');
      });
      await page.waitForSelector('.cv-root');
      await page.waitForTimeout(500);
      await shot(page, `${t.name}-07-canvas`);

      await page.evaluate(() => window.__tessera!.commands.execute('workspace:new-tab'));
      await page.waitForTimeout(200);
      await shot(page, `${t.name}-08-empty-tab`);

      // States: a pinned tab, keyboard focus on a tab and a ribbon tooltip, and a sidebar with no panes.
      await page.evaluate(() => {
        const ws = window.__tessera!.workspace;
        ws.leaves()[0]?.setPinned(true);
      });
      await page.locator('.ws-tabs').first().evaluate((el) => (el.scrollLeft = 0));
      await page.keyboard.press('Escape');
      await page.locator('.ws-tab').nth(1).focus();
      await page.locator('.ws-ribbon [data-ribbon-item^="view:"]').nth(1).hover();
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${DIR}/${t.name}-11-states.png` });
      await page.mouse.move(700, 500);
      await page.evaluate(() => {
        // The sidebar shows this markup when a side has no panes; drawn here to check its styling.
        const body = document.querySelector('.ws-sidebar.is-right .ws-sidebar-body');
        if (body) body.innerHTML = '<div class="ws-sidebar-empty"><svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg><div class="ws-sidebar-empty-title">No panes here</div><div class="ws-sidebar-empty-text">Panes that features add to this side appear here.</div></div>';
        // Fake macOS traffic lights at their Electron position, to check the insets.
        document.body.classList.add('is-electron-mac');
        const dots = document.createElement('div');
        dots.id = 'fake-traffic-lights';
        dots.style.cssText = 'position:fixed;left:14px;top:14px;display:flex;gap:8px;z-index:9999';
        for (const c of ['#ff5f57', '#febc2e', '#28c840']) {
          const d = document.createElement('span');
          d.style.cssText = `width:12px;height:12px;border-radius:50%;background:${c}`;
          dots.append(d);
        }
        document.body.append(dots);
      });
      await shot(page, `${t.name}-12-mac-empty-sidebar`);
      await page.evaluate(() => {
        document.body.classList.remove('is-electron-mac');
        document.getElementById('fake-traffic-lights')?.remove();
      });

      // Narrow window: the right sidebar folds away and the note keeps a usable width; widening restores it.
      await page.setViewportSize({ width: 900, height: 700 });
      await page.waitForTimeout(400);
      await shot(page, `${t.name}-09-narrow-900`);
      expect(await page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'))).toBe(false);
      const widths = await page.locator('.ws-main .ws-group').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
      expect(widths.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(480);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'))).toBe(true);
      await shot(page, `${t.name}-10-restored`);
    });
  }

  test('auto-collapsed sidebars survive a reload and respect a manual reopen', async ({ app: page }) => {
    test.setTimeout(60_000);
    await boot(page);
    await arrange(page);
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'))).toBe(false);
    await page.reload();
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'))).toBe(false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'))).toBe(true);

    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', true));
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'))).toBe(true);
  });

  test('main window in every built-in theme', async ({ app: page }) => {
    test.setTimeout(180_000);
    await boot(page);
    await arrange(page);
    const ids = ['paper', 'contrast', 'dusk', 'flexoki', 'github', 'github-dark-dimmed', 'bearded-arc', 'bearded-arc-blueberry', 'bearded-arc-eggplant', 'bearded-arc-eolstorm', 'bearded-arc-reversed', 'catppuccin', 'catppuccin-frappe', 'catppuccin-macchiato', 'border'];
    expect(ids).toHaveLength(15);
    for (const id of ids) {
      for (const scheme of ['light', 'dark']) {
        await setTheme(page, scheme, `builtin:${id}`);
        await page.screenshot({ path: `${DIR}/themes/${id}-${scheme}.png` });
      }
    }
  });
});
