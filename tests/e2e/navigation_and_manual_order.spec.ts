import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { activeFile, boot, exists, mod, seed, showExplorer } from './qa_helpers';

const SHOTS = '.cache/r23-shots';
const ORDER_FILE = '.tessera/explorer-order.json';

const setSetting = (page: Page, group: string, key: string, value: unknown) =>
  page.evaluate(([g, k, v]) => (window.__tessera!.settings.set as (...a: unknown[]) => void)(g, k, v), [group, key, value] as const);
const tabCount = (page: Page) => page.locator('.ws-tab').count();
const row = (page: Page, path: string) => page.locator(`.fx-list .vlist-row .fx-row[data-path="${path}"]`);
const visibleOrder = (page: Page, folder: string) =>
  page.locator('.fx-list .vlist-row .fx-row').evaluateAll(
    (els, f) => els.map((e) => (e as HTMLElement).dataset.path!).filter((p) => p.startsWith(f ? f + '/' : '') && !p.slice(f ? f.length + 1 : 0).includes('/')),
    folder,
  );
const readOrder = (page: Page) =>
  page.evaluate(async (f) => {
    const fs = window.__tessera!.fs;
    // The first write creates the file empty before it commits the content; poll again then.
    const text = (await fs.stat(f)) ? await fs.readText(f) : '';
    return text ? JSON.parse(text) : null;
  }, ORDER_FILE);
const activeLine = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getCursor('head').line ?? -1);

test.describe('link and tab behavior', () => {
  test.beforeEach(async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop tab strip');
    await boot(page);
    const long = ['# Long', ...Array.from({ length: 80 }, (_, i) => `Line ${i}`), '## Deep heading', 'target text', ...Array.from({ length: 30 }, (_, i) => `Tail ${i}`)].join('\n\n');
    await seed(page, {
      'Nav/A.md': '# A\n\n[[Nav/B]] and [[Nav/Long#Deep heading]]',
      'Nav/B.md': '# B\n\nbeta',
      'Nav/C.md': '# C\n\ngamma',
      'Nav/Long.md': long,
    });
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Nav"]').click();
  });

  const openLink = (page: Page, link: string, source = 'Nav/A.md') =>
    page.evaluate(([l, s]) => window.__tessera!.workspace.openLink(l, s).then(() => undefined), [link, source] as const);

  test('"Open links in" current tab, new tab and background tab', async ({ app: page }) => {
    await page.locator('.fx-row[data-path="Nav/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/A.md');
    await openLink(page, 'Nav/C');
    await expect.poll(() => activeFile(page)).toBe('Nav/C.md');
    expect(await tabCount(page)).toBe(1);

    await setSetting(page, 'files', 'openLinksIn', 'tab');
    await openLink(page, 'Nav/B');
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    expect(await tabCount(page)).toBe(2);

    await setSetting(page, 'files', 'openLinksIn', 'tab-background');
    await openLink(page, 'Nav/Long');
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    expect(await activeFile(page)).toBe('Nav/B.md');
    await expect(page.locator('.ws-tab', { hasText: 'Long' })).toHaveCount(1);
  });

  test('a link click in reading view follows the setting; a middle click always opens a new tab', async ({ app: page }) => {
    await page.evaluate(() => window.__tessera!.workspace.openFile('Nav/A.md', { state: { mode: 'reading' } }).then(() => undefined));
    await setSetting(page, 'files', 'openLinksIn', 'tab');
    await page.locator('.md-rendered .internal-link', { hasText: 'Nav/B' }).first().click();
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    await expect(page.locator('.ws-tab')).toHaveCount(2);
    // Back in tab 1 with the setting off, a plain click replaces the note and a middle click adds a tab.
    await setSetting(page, 'files', 'openLinksIn', 'current');
    await setSetting(page, 'files', 'reuseOpenTab', false);
    await page.locator('.ws-tab', { hasText: 'A' }).first().click();
    await page.locator('.md-rendered .internal-link', { hasText: 'Nav/B' }).first().click({ button: 'middle' });
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    await page.locator('.ws-tab', { hasText: 'A' }).first().click();
    await page.locator('.md-rendered .internal-link', { hasText: 'Nav/B' }).first().click();
    await expect(page.locator('.ws-tab')).toHaveCount(3);
  });

  test('"Open files from the explorer in" new tab and background tab', async ({ app: page }) => {
    await page.locator('.fx-row[data-path="Nav/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/A.md');
    expect(await tabCount(page)).toBe(1);
    await setSetting(page, 'files', 'openExplorerIn', 'tab');
    await page.locator('.fx-row[data-path="Nav/B.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    expect(await tabCount(page)).toBe(2);
    await setSetting(page, 'files', 'openExplorerIn', 'tab-background');
    await page.locator('.fx-row[data-path="Nav/C.md"]').click();
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    expect(await activeFile(page)).toBe('Nav/B.md');
    // Links still follow their own setting.
    await openLink(page, 'Nav/Long');
    await expect.poll(() => activeFile(page)).toBe('Nav/Long.md');
    expect(await tabCount(page)).toBe(3);
  });

  test('opening a note that is already open focuses its tab; explicit gestures still duplicate', async ({ app: page }) => {
    const m = await mod(page);
    const modKey = m === 'Meta' ? 'Meta' : 'Control';
    await page.locator('.fx-row[data-path="Nav/A.md"]').click();
    await page.locator('.fx-row[data-path="Nav/B.md"]').click({ modifiers: [modKey] });
    await expect(page.locator('.ws-tab')).toHaveCount(2);
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    // Plain click on A focuses the A tab; nothing is opened or replaced.
    await page.locator('.fx-row[data-path="Nav/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/A.md');
    expect(await tabCount(page)).toBe(2);
    await expect(page.locator('.ws-tab.is-active')).toContainText('A');
    // A link to B from A focuses the B tab.
    await openLink(page, 'Nav/B');
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    expect(await tabCount(page)).toBe(2);
    // Cmd+click and the context menu entries make a duplicate on purpose.
    await page.locator('.fx-row[data-path="Nav/B.md"]').click({ modifiers: [modKey] });
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    await page.locator('.fx-row[data-path="Nav/B.md"]').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: /^Open in new tab/ }).click();
    await expect(page.locator('.ws-tab')).toHaveCount(4);
    await page.locator('.fx-row[data-path="Nav/B.md"]').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: /^Open to the right/ }).click();
    await expect(page.locator('.ws-group')).toHaveCount(2);
    // Middle click opens a background duplicate.
    await page.locator('.fx-row[data-path="Nav/C.md"]').click({ button: 'middle' });
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.leavesForFile('Nav/C.md').length)).toBe(1);
  });

  test('"Reuse a tab" off keeps the old behavior and the settings UI exposes the options', async ({ app: page }, info) => {
    await setSetting(page, 'files', 'reuseOpenTab', false);
    await page.locator('.fx-row[data-path="Nav/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/A.md');
    await page.locator('.fx-row[data-path="Nav/B.md"]').click({ modifiers: [(await mod(page)) === 'Meta' ? 'Meta' : 'Control'] });
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    await page.locator('.fx-row[data-path="Nav/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/A.md');
    // B's tab is active, so a plain click replaces B with A.
    await expect(page.locator('.ws-tab')).toHaveCount(2);
    expect(await page.evaluate(() => window.__tessera!.workspace.leavesForFile('Nav/A.md').length)).toBe(2);

    await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
    await page.waitForSelector('.settings-tab');
    const sel = (name: string) => page.getByLabel(name, { exact: true });
    await sel('Open links in').selectOption('tab-background');
    await sel('Open files from the explorer in').selectOption('tab');
    await page.getByLabel('Reuse a tab that already shows the note').check().catch(() => page.getByRole('switch', { name: 'Reuse a tab that already shows the note' }).click());
    await sel('New items in manual order').selectOption('top');
    const s = await page.evaluate(() => window.__tessera!.settings.store.files);
    expect(s).toMatchObject({ openLinksIn: 'tab-background', openExplorerIn: 'tab', reuseOpenTab: true, manualOrderNewItems: 'top' });
    await page.getByText('Open links in', { exact: true }).first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/settings-files.png` });
    void info;
  });

  test('focusing an existing tab scrolls to the heading, and history and pinned tabs keep working', async ({ app: page }) => {
    await page.locator('.fx-row[data-path="Nav/Long.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/Long.md');
    await page.locator('.fx-row[data-path="Nav/A.md"]').click({ modifiers: [(await mod(page)) === 'Meta' ? 'Meta' : 'Control'] });
    await expect.poll(() => activeFile(page)).toBe('Nav/A.md');
    await openLink(page, 'Nav/Long#Deep heading');
    await expect.poll(() => activeFile(page)).toBe('Nav/Long.md');
    expect(await tabCount(page)).toBe(2);
    // The heading is line 162 (80 blank-separated lines, then the heading).
    await expect.poll(() => activeLine(page)).toBeGreaterThan(100);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getLine(window.__tessera!.workspace.activeEditor()!.getCursor('head').line))).toBe('## Deep heading');

    // Per-tab history: replacing the note in the active tab pushes history; Back returns.
    await page.evaluate(() => window.__tessera!.workspace.openFile('Nav/C.md').then(() => undefined));
    await expect.poll(() => activeFile(page)).toBe('Nav/C.md');
    await page.locator('.ws-view-nav button[aria-label="Back"]').first().click();
    await expect.poll(() => activeFile(page)).toBe('Nav/Long.md');

    // A pinned tab is never replaced: a plain open from it makes a new tab.
    await page.locator('.ws-tab.is-active').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: /^Pin$/ }).click();
    await page.locator('.fx-row[data-path="Nav/B.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/B.md');
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    // Opening the pinned tab's note focuses it instead of replacing anything.
    await page.locator('.fx-row[data-path="Nav/Long.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Nav/Long.md');
    await expect(page.locator('.ws-tab')).toHaveCount(3);
  });
});

test.describe('manual order in the file explorer', () => {
  test.beforeEach(async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop explorer interactions');
    await boot(page);
    await seed(page, {
      'M/a.md': 'a', 'M/b.md': 'b', 'M/c.md': 'c', 'M/d.md': 'd', 'M/Sub/s1.md': 's1', 'Dest/x.md': 'x',
    });
    await showExplorer(page);
    await page.locator('.fx-row[data-path="M"]').click();
    await page.locator('.icon-btn[aria-label="Change sort order"]').click();
    await page.locator('.menu-item', { hasText: 'Manual order' }).click();
    await expect(row(page, 'M/a.md')).toBeVisible();
  });

  const drag = async (page: Page, from: string, to: string, frac: number, release = true) => {
    const src = (await row(page, from).boundingBox())!;
    const dst = (await row(page, to).boundingBox())!;
    await page.mouse.move(src.x + 30, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + 40, src.y + src.height / 2 + 4, { steps: 3 });
    await page.mouse.move(dst.x + 40, dst.y + dst.height * frac, { steps: 8 });
    if (release) await page.mouse.up();
  };

  test('starts in the default order, shows an insertion line while dragging and reorders on drop', async ({ app: page }) => {
    expect(await visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/a.md', 'M/b.md', 'M/c.md', 'M/d.md']);
    await drag(page, 'M/d.md', 'M/a.md', 0.2, false);
    await expect(row(page, 'M/a.md')).toHaveAttribute('data-drop', 'before');
    await page.locator('.ws-sidebar-inner').first().screenshot({ path: `${SHOTS}/drag-insertion-line.png` });
    await page.mouse.up();
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/d.md', 'M/a.md', 'M/b.md', 'M/c.md']);
    expect(await page.locator('.fx-row[data-drop]').count()).toBe(0);
    // Nothing moved on disk.
    expect(await exists(page, 'M/d.md')).toBe(true);
    // The file is written once, after the debounce.
    await expect.poll(() => readOrder(page)).toEqual({ M: ['Sub', 'd.md', 'a.md', 'b.md', 'c.md'] });
  });

  test('drops after a row, between a folder and a file, and onto a folder to move into it', async ({ app: page }) => {
    await drag(page, 'M/a.md', 'M/c.md', 0.8);
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/b.md', 'M/c.md', 'M/a.md', 'M/d.md']);
    // Middle of a folder row: move into it, order untouched.
    await drag(page, 'M/b.md', 'M/Sub', 0.5);
    await expect.poll(() => exists(page, 'M/Sub/b.md')).toBe(true);
    expect(await exists(page, 'M/b.md')).toBe(false);
  });

  test('drags across folders to an exact position', async ({ app: page }) => {
    await page.locator('.fx-row[data-path="Dest"]').click();
    await expect(row(page, 'Dest/x.md')).toBeVisible();
    await drag(page, 'M/c.md', 'Dest/x.md', 0.15);
    await expect.poll(() => exists(page, 'Dest/c.md')).toBe(true);
    await expect.poll(() => visibleOrder(page, 'Dest')).toEqual(['Dest/c.md', 'Dest/x.md']);
    await expect.poll(() => readOrder(page)).toMatchObject({ Dest: ['c.md', 'x.md'] });
  });

  test('cannot drop a folder into itself', async ({ app: page }) => {
    await row(page, 'M/Sub').click();
    await drag(page, 'M', 'M/Sub', 0.5);
    expect(await exists(page, 'M/Sub')).toBe(true);
    expect(await exists(page, 'M/Sub/M')).toBe(false);
  });

  test('persists across a reload and cleans up on rename, move and delete', async ({ app: page }) => {
    await drag(page, 'M/d.md', 'M/a.md', 0.2);
    await expect.poll(() => readOrder(page)).toEqual({ M: ['Sub', 'd.md', 'a.md', 'b.md', 'c.md'] });
    // The open folder and the sort mode reach settings.json through two debounces; a slow runner
    // can reload before they land, and the reloaded explorer then shows M collapsed.
    await expect.poll(() => page.evaluate(async () => {
      const fs = window.__tessera!.fs;
      const text = (await fs.stat('.tessera/settings.json')) ? await fs.readText('.tessera/settings.json') : '';
      const saved = text ? JSON.parse(text).data?.['file-explorer'] : undefined;
      return [saved?.sort, saved?.expanded?.includes('M')];
    })).toEqual(['manual', true]);
    await page.reload();
    await page.waitForSelector('.ws-root');
    await page.waitForFunction(() => !!window.__tessera);
    await page.evaluate(() => window.__tessera!.metadata.ready);
    await showExplorer(page);
    await expect(row(page, 'M/a.md')).toBeVisible();
    expect(await visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/d.md', 'M/a.md', 'M/b.md', 'M/c.md']);

    // Rename keeps the position; the stored name follows.
    await page.evaluate(() => window.__tessera!.files.rename('M/a.md', 'M/aa.md'));
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/d.md', 'M/aa.md', 'M/b.md', 'M/c.md']);
    await expect.poll(() => readOrder(page)).toEqual({ M: ['Sub', 'd.md', 'aa.md', 'b.md', 'c.md'] });
    // Move out: the name leaves the list.
    await page.evaluate(() => window.__tessera!.files.rename('M/b.md', 'Dest/b.md'));
    await expect.poll(() => readOrder(page)).toEqual({ M: ['Sub', 'd.md', 'aa.md', 'c.md'] });
    // Delete.
    await page.evaluate(() => window.__tessera!.vault.delete('M/c.md', 'permanent'));
    await expect.poll(() => readOrder(page)).toEqual({ M: ['Sub', 'd.md', 'aa.md'] });
    // Renaming a folder re-keys its order.
    await page.evaluate(() => window.__tessera!.files.rename('M', 'M2'));
    await expect.poll(() => readOrder(page)).toEqual({ M2: ['Sub', 'd.md', 'aa.md'] });
    // An external rename (delete plus create) leaves the new name unlisted, so it sorts after.
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.vault.delete('M2/d.md', 'permanent');
      await app.vault.create('M2/d-renamed.md', 'd');
    });
    await expect.poll(() => visibleOrder(page, 'M2')).toEqual(['M2/Sub', 'M2/aa.md', 'M2/d-renamed.md']);
  });

  test('new files go to the bottom by default and to the top by setting', async ({ app: page }) => {
    await drag(page, 'M/d.md', 'M/a.md', 0.2);
    await page.evaluate(() => window.__tessera!.vault.create('M/new1.md', 'n'));
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/d.md', 'M/a.md', 'M/b.md', 'M/c.md', 'M/new1.md']);
    await setSetting(page, 'files', 'manualOrderNewItems', 'top');
    await page.evaluate(() => window.__tessera!.vault.create('M/new2.md', 'n'));
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/new1.md', 'M/new2.md', 'M/Sub', 'M/d.md', 'M/a.md', 'M/b.md', 'M/c.md']);
  });

  test('Alt+Up and Alt+Down move the selected item among its siblings', async ({ app: page }) => {
    await row(page, 'M/c.md').click();
    // Opening a file moves focus to its editor; the key handling is for the explorer list.
    await expect.poll(() => activeFile(page)).toBe('M/c.md');
    await page.waitForTimeout(300);
    const press = async (key: string) => {
      await page.locator('.fx-list').focus();
      await page.keyboard.press(key);
    };
    await press('Alt+ArrowUp');
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/a.md', 'M/c.md', 'M/b.md', 'M/d.md']);
    await press('Alt+ArrowUp');
    await press('Alt+ArrowUp');
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/c.md', 'M/Sub', 'M/a.md', 'M/b.md', 'M/d.md']);
    await press('Alt+ArrowDown');
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/c.md', 'M/a.md', 'M/b.md', 'M/d.md']);
    // The commands exist without default hotkeys.
    const cmds = await page.evaluate(() => ['file-explorer:move-item-up', 'file-explorer:move-item-down'].map((id) => !!window.__tessera!.commands.get(id)));
    expect(cmds).toEqual([true, true]);
  });

  test('"Reset manual order" in a folder menu restores the default order', async ({ app: page }) => {
    await drag(page, 'M/d.md', 'M/a.md', 0.2);
    await expect.poll(() => readOrder(page)).not.toBeNull();
    await row(page, 'M').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: 'Reset manual order' }).click();
    await expect.poll(() => visibleOrder(page, 'M')).toEqual(['M/Sub', 'M/a.md', 'M/b.md', 'M/c.md', 'M/d.md']);
    await expect.poll(() => readOrder(page)).toEqual({});
  });

  test('manual mode survives a reload', async ({ app: page }) => {
    await expect
      .poll(() =>
        page.evaluate(async () => {
          try {
            return (await window.__tessera!.fs.readText('.tessera/settings.json')).includes('"manual"');
          } catch {
            return false;
          }
        }),
      )
      .toBe(true);
    await page.reload();
    await page.waitForSelector('.ws-root');
    await page.waitForFunction(() => !!window.__tessera);
    await page.evaluate(() => window.__tessera!.metadata.ready);
    await showExplorer(page);
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { revealPane(id: string): void }).revealPane('file-explorer'));
    await page.locator('.icon-btn[aria-label="Change sort order"]').click();
    await expect(page.locator('.menu-item', { hasText: 'Manual order' })).toBeVisible();
    await expect(page.locator('.menu-item', { hasText: 'Manual order' }).locator('.menu-item-icon svg')).toHaveCount(1);
    await expect(page.locator('.menu-item', { hasText: 'File name (A to Z)' }).locator('.menu-item-icon svg')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });
});

test.describe('manual order with sticky folders', () => {
  test('dropping on a sticky folder row moves into it', async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop explorer interactions');
    await boot(page);
    const files: Record<string, string> = {};
    for (let i = 1; i <= 40; i++) files[`Big/Deep/d${String(i).padStart(2, '0')}.md`] = `d${i}`;
    files['Other/o.md'] = 'o';
    await seed(page, files);
    await showExplorer(page);
    await page.locator('.icon-btn[aria-label="Change sort order"]').click();
    await page.locator('.menu-item', { hasText: 'Manual order' }).click();
    await row(page, 'Big').click();
    await row(page, 'Big/Deep').click();
    await page.evaluate(async () => {
      const el = document.querySelector<HTMLElement>('.fx-list')!;
      el.scrollTop = 4 + 12 * 28;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const sticky = page.locator('[data-testid=fx-sticky] .fx-row[data-path="Big"]');
    await expect(sticky).toBeVisible();
    await row(page, 'Big/Deep/d20.md').dragTo(sticky);
    await expect.poll(() => exists(page, 'Big/d20.md')).toBe(true);
  });
});
