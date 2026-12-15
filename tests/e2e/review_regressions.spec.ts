import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, pickTheme } from './skin_acceptance_support';
import { isMobile } from './qa_helpers';

const input = (page: Page) => page.locator('.suggest-input');

for (const laterInput of [false, true]) {
  test(`loading palette preserves the first Enter (${laterInput ? 'later scope' : 'double Enter'})`, async ({ app: page }) => {
    await boot(page, 'light');
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/openPalette-[^/]*\.js/, async (route) => { await ready; await route.fallback(); });
    try {
      await page.evaluate(() => {
        const app = window.__tessera!;
        app.settings.setData('regressionRuns', 0);
        app.commands.register({ id: 'test:toggle', name: 'Toggle regression switch', run: () => app.settings.setData('regressionRuns', app.settings.data('regressionRuns', 0) + 1) });
        app.commands.execute('command-palette:open');
      });
      await expect(input(page)).toBeFocused();
      await expect(page.locator('.palette-scopes')).toHaveCount(0);
      await input(page).fill('toggle regression switch');
      await input(page).press('Enter');
      if (laterInput) await input(page).fill('/A different scope');
      else await input(page).press('Enter');
    } finally {
      release();
    }
    await expect(page.locator('.modal-suggest')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__tessera!.settings.data('regressionRuns', 0))).toBe(1);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => window.__tessera!.settings.data('regressionRuns', 0))).toBe(1);
  });
}

test('typed folder paths and normalized tags reach their notes', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Projects/Plan.md', '# Plan\n\n#résumé #field-notes\n');
  });
  await expect.poll(() => page.evaluate(() => window.__tessera!.metadata.tagCounts().get('#résumé'))).toBe(1);
  await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
  await expect(page.locator('.palette-scopes')).toBeVisible();
  await input(page).pressSequentially('Projects/');
  await expect(page.locator('.suggest-item').first()).toContainText('Plan');
  await input(page).press('Enter');
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Projects/Plan.md');
  await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
  await input(page).fill('@resume');
  await expect(page.locator('.suggest-item').first()).toContainText('résumé');
  await input(page).fill('field notes');
  await expect(page.locator('.suggest-item').first()).toContainText('field-notes');
});

test('calendar Undo keeps typing during the trash move in the open editor', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(() => {
    window.__tessera!.settings.set('dailyNotes', 'folder', 'Undo fixture');
    window.__tessera!.settings.set('files', 'trash', 'permanent');
    window.__tessera!.workspace.revealPane('calendar');
  });
  const day = page.locator('.cal-day[aria-current="date"]');
  await expect(day).toBeVisible();
  await day.click();
  await expect.poll(() => page.evaluate(() => !!window.__tessera!.workspace.activeEditor())).toBe(true);
  // Opening the daily note closes the phone drawer that holds the calendar, and Undo appears only
  // after the note opens, so on phones the button is visible again only once the drawer reopens.
  if (await isMobile(page)) await page.evaluate(() => window.__tessera!.workspace.revealPane('calendar'));
  await expect(page.locator('.cal-undo-btn')).toBeVisible();
  const path = await page.evaluate(() => window.__tessera!.workspace.activeFile()!);
  await page.evaluate(() => {
    const app = window.__tessera!;
    const rename = app.fs.rename.bind(app.fs);
    const remove = app.fs.remove.bind(app.fs);
    const type = () => app.workspace.activeEditor()!.replaceRange('Typed while undo waits.\n', { line: 0, ch: 0 });
    app.fs.rename = async (from, to) => { if (from.startsWith('Undo fixture/')) type(); await rename(from, to); };
    app.fs.remove = async (path) => { if (path.startsWith('Undo fixture/')) type(); await remove(path); };
  });
  await page.locator('.cal-undo-btn').click();
  await expect(page.getByText(/has changed since it was created, so it was kept/)).toBeVisible();
  await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.read(p), path)).toContain('Typed while undo waits.');
  expect(await page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe(path);
  expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue())).toContain('Typed while undo waits.');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`theme previews clear in gaps and on window blur (${scheme})`, async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page, scheme);
    for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
      await pickTheme(page, skin);
      await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
      const card = page.locator('.cz-item[data-theme-key="builtin:flexoki"] .cz-card');
      const target = await card.count() ? card : page.locator('.cz-item[data-theme-key=""] .cz-card');
      await target.scrollIntoViewIfNeeded();
      await target.hover({ position: { x: 10, y: 10 } });
      await expect.poll(() => page.evaluate(() => window.__tessera!.settings.themePreview())).not.toBeNull();
      await page.locator('.cz-family-title').first().hover();
      await expect.poll(() => page.evaluate(() => window.__tessera!.settings.themePreview())).toBeNull();
      await target.hover({ position: { x: 12, y: 10 } });
      await expect.poll(() => page.evaluate(() => window.__tessera!.settings.themePreview())).not.toBeNull();
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await expect.poll(() => page.evaluate(() => window.__tessera!.settings.themePreview())).toBeNull();
      await target.hover({ position: { x: 14, y: 10 } });
      await expect.poll(() => page.evaluate(() => window.__tessera!.settings.themePreview())).not.toBeNull();
      await page.locator('.cz-picker').hover({ position: { x: 4, y: 4 } });
      await expect.poll(() => page.evaluate(() => window.__tessera!.settings.themePreview())).toBeNull();
      await page.keyboard.press('Escape');
    }
  });
}
