import type { Locator, Page } from '@playwright/test';
import { test, expect, ORIGIN } from './harness';
import { contextMenu, isMobile, pickMenu, showExplorer } from './qa_helpers';

const NOTES = {
  'Record 01.md': '---\n# Keep this comment\ntitle: "Tide pool atlas" # Keep this too\ncategory: fieldwork\n---\n# Coastal **observations**\n\nShellfish surveys. [[Record 02]] and [[Record 02|Chosen alias]].\n\n',
  'Record 02.md': '---\ntitle: Lantern reef\n---\n# Reef **survey**\n\nShellfish habitats. [[Record 01]]\n\n',
  'Heading only.md': '## Introduction\n\n# A **bright** `reef` [survey](https://example.invalid)\n\nShellfish.\n',
};

async function start(page: Page, source = 'property') {
  await page.route(`${ORIGIN}/__seed`, (r) => r.fulfill({ body: '<!doctype html><title>seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__seed`);
  await page.evaluate(async ({ notes, source }) => {
    const root = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vaults', { create: true })).getDirectoryHandle('display-title-test', { create: true });
    const write = async (dir: FileSystemDirectoryHandle, name: string, value: string) => {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(value); await w.close();
    };
    for (const [path, text] of Object.entries(notes)) await write(root, path, text);
    const config = await root.getDirectoryHandle('.tessera', { create: true });
    await write(config, 'settings.json', JSON.stringify({ files: { displayTitleSource: source }, appearance: { theme: 'light' } }));
    localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id: 'display-title-test', name: 'Synthetic coast', lastOpened: 0 }], lastOpenedId: 'display-title-test' }));
  }, { notes: NOTES, source });
  await page.goto(ORIGIN);
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  if (source !== 'filename') await expect(page.locator('.fx-row[data-path="Record 01.md"] .fx-name')).toHaveText('Tide pool atlas');
}

/** The phone layout has no tab strip or breadcrumb; its top bar carries the title. */
async function expectNoteTitle(page: Page, text: string) {
  if (await isMobile(page)) await expect(page.locator('.mb-title-text')).toHaveText(text);
  else {
    await expect(page.locator('.ws-tab-title').filter({ hasText: text })).toBeVisible();
    await expect(page.locator('.ws-crumb-title')).toHaveText(text);
  }
}

async function openRowMenu(page: Page, row: Locator, item: string) {
  if (await isMobile(page)) await showExplorer(page);
  await contextMenu(page, row);
  await pickMenu(page, item);
}

const reveal = (page: Page, id: string) => page.evaluate((id) => window.__tessera!.workspace.revealPane(id), id);
const open = (page: Page, path: string) => page.evaluate((path) => window.__tessera!.workspace.openFile(path), path);
const source = (page: Page, value: 'filename' | 'property' | 'heading' | 'property-heading') => page.evaluate((value) => window.__tessera!.settings.set('files', 'displayTitleSource', value), value);

test('shows titles on every note surface and updates a visible title', async ({ app: page }) => {
  test.setTimeout(90_000);
  await start(page);
  const row = page.locator('.fx-row[data-path="Record 01.md"]');
  await expect(row).toHaveAttribute('title', 'Record 01.md');
  await open(page, 'Record 01.md');
  await expectNoteTitle(page, 'Tide pool atlas');
  await expect(page.locator('.cm-content .lp-inline-title')).toHaveText('Tide pool atlas');
  await expect(page).toHaveTitle('Tide pool atlas - Synthetic coast - Tessera');
  await expect(page.locator('.cm-content .internal-link[data-href="Record 02"]').first()).toHaveText('Lantern reef');
  await expect(page.locator('.cm-content .internal-link[data-href="Record 02"]').last()).toHaveText('Chosen alias');

  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.patchState({ mode: 'reading' }));
  const links = page.locator('.md-reading-scroll .internal-link[data-href="Record 02"]');
  await expect(links.first()).toHaveText('Lantern reef');
  await expect(links.last()).toHaveText('Chosen alias');
  if (!(await isMobile(page))) {
    await links.first().hover();
    await expect(page.locator('.md-hover-card-title')).toHaveText('Lantern reef');
    await page.keyboard.press('Escape');
    await page.mouse.move(0, 0);
  }

  await reveal(page, 'backlinks');
  await expect(page.locator('.bl .ps-file-name').filter({ hasText: 'Lantern reef' }).first()).toBeVisible();
  await reveal(page, 'outgoing-links');
  await expect(page.locator('.og-row .ps-file-name').filter({ hasText: 'Lantern reef' }).first()).toBeVisible();
  await page.evaluate(() => window.__tessera!.commands.execute('bookmarks:bookmark-current-file'));
  await reveal(page, 'bookmarks');
  await expect(page.locator('.bk-title').filter({ hasText: 'Tide pool atlas' })).toBeVisible();
  await reveal(page, 'search');
  await page.getByRole('textbox', { name: 'Search query', exact: true }).fill('Shellfish');
  await expect(page.locator('.sr-file .ps-file-name').filter({ hasText: 'Tide pool atlas' })).toBeVisible();

  for (const command of ['switcher:open', 'command-palette:open']) {
    await page.evaluate((command) => window.__tessera!.commands.execute(command), command);
    if (command === 'command-palette:open') await page.getByRole('tab', { name: /^Notes/ }).click();
    await page.locator('.suggest-input').fill('Tide pool');
    await expect(page.locator('.suggest-item').filter({ hasText: 'Tide pool atlas' })).toContainText('Record 01.md');
    await page.locator('.suggest-input').fill('Record 01');
    await expect(page.locator('.suggest-item').filter({ hasText: 'Tide pool atlas' })).toBeVisible();
    await page.keyboard.press('Escape');
  }

  await page.evaluate(() => window.__tessera!.commands.execute('graph:open'));
  await expect(page.locator('.gr-view')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const graph = (document.querySelector('.gr-view') as unknown as { __graph?: { model?: { labels: string[] } } })?.__graph;
    return graph?.model?.labels ?? [];
  })).toContain('Tide pool atlas');
  await open(page, 'Record 01.md');
  await reveal(page, 'file-explorer');
  await page.evaluate(() => window.__tessera!.vault.modify('Record 02.md', '---\ntitle: Moonlit reef\n---\n# Reef survey\n\nShellfish habitats. [[Record 01]]\n'));
  await expect(page.locator('.fx-row[data-path="Record 02.md"] .fx-name')).toHaveText('Moonlit reef');
  await expect(page.locator('.md-reading-scroll .internal-link[data-href="Record 02"]').first()).toHaveText('Moonlit reef');
  await expect(page.locator('.md-reading-scroll .internal-link[data-href="Record 02"]').last()).toHaveText('Chosen alias');
  await page.evaluate(() => window.__tessera!.settings.set('files', 'showTitlesForLinks', false));
  await expect(page.locator('.md-reading-scroll .internal-link[data-href="Record 02"]').first()).toHaveText('Record 02');
  expect(await page.evaluate(() => window.__tessera!.vault.read('Record 01.md'))).toBe(NOTES['Record 01.md']);
  await page.evaluate(() => window.__tessera!.vault.modify('Record 01.md', '---\ntitle: Updated field guide\n---\n# Coastal observations\n\n[[Record 02]]\n'));
  await expectNoteTitle(page, 'Updated field guide');
  await expect(page).toHaveTitle('Updated field guide - Synthetic coast - Tessera');
  await page.evaluate(() => {
    window.__tessera!.settings.set('files', 'showTitlesForLinks', true);
    window.__tessera!.workspace.activeLeaf()!.patchState({ mode: 'live' });
  });
  await expect(page.locator('.cm-content .internal-link[data-href="Record 02"]')).toHaveText('Moonlit reef');
  await page.evaluate(() => window.__tessera!.vault.modify('Record 02.md', '---\ntitle: Dawn reef\n---\n# Reef survey\n'));
  await expect(page.locator('.cm-content .internal-link[data-href="Record 02"]')).toHaveText('Dawn reef');
});

test('renames the file with F2 and edits property and H1 titles separately', async ({ app: page }) => {
  await start(page);
  const phone = await isMobile(page);
  if (phone) {
    // Phones have no F2, so rename through the long-press menu.
    await showExplorer(page);
    await contextMenu(page, page.locator('.fx-row[data-path="Record 01.md"]'));
    await pickMenu(page, /^Rename/);
  } else {
    await page.locator('.fx-row[data-path="Record 01.md"]').click();
    await expect(page.locator('.cm-content')).toBeFocused();
    await page.locator('.fx-list').focus();
    await page.keyboard.press('F2');
  }
  const rename = page.locator('.fx-rename');
  await expect(rename).toHaveValue('Record 01');
  await rename.fill('Renamed record'); await rename.press('Enter');
  const row = page.locator('.fx-row[data-path="Renamed record.md"]');
  await expect(row.locator('.fx-name')).toHaveText('Tide pool atlas');
  await openRowMenu(page, row, 'Edit title');
  const edit = page.getByRole('textbox', { name: 'Edit title', exact: true });
  await expect(edit).toHaveValue('Tide pool atlas');
  await edit.fill('Tide pool field guide'); await edit.press('Enter');
  await expect(row.locator('.fx-name')).toHaveText('Tide pool field guide');
  expect(await page.evaluate(() => window.__tessera!.vault.read('Renamed record.md'))).toContain('title: "Tide pool field guide" # Keep this too');
  await source(page, 'heading');
  await expect(row.locator('.fx-name')).toHaveText('Coastal observations');
  await openRowMenu(page, row, 'Edit title');
  await edit.fill('Coastal animals'); await edit.press('Enter');
  await expect(row.locator('.fx-name')).toHaveText('Coastal animals');
  expect(await page.evaluate(() => window.__tessera!.vault.read('Renamed record.md'))).toContain('# Coastal animals\n');
  await source(page, 'filename');
  await expect(row.locator('.fx-name')).toHaveText('Renamed record');
});

for (const titleSource of ['property', 'heading'] as const) {
  for (const overlap of [false, true]) {
    test(`editing a closed note's ${titleSource} title ${overlap ? 'copies overlapping external edits' : 'preserves an external body edit'}`, async ({ app: page }) => {
      await start(page);
      await source(page, titleSource);
      const path = 'Record 01.md';
      const row = page.locator(`.fx-row[data-path="${path}"]`);
      const before = NOTES[path];
      const titleText = titleSource === 'property' ? 'Tide pool atlas' : 'Coastal **observations**';
      const edited = before.replace(titleText, 'Coastal field guide');
      let remote = before.replace('Shellfish surveys.', 'Newer survey from sync.');
      if (overlap) remote = remote.replace(titleText, 'Remote field guide');
      await expect(row.locator('.fx-name')).toHaveText(titleSource === 'property' ? 'Tide pool atlas' : 'Coastal observations');
      expect(await page.evaluate((path) => window.__tessera!.workspace.leavesForFile(path).length, path)).toBe(0);
      await openRowMenu(page, row, 'Edit title');
      const edit = page.getByRole('textbox', { name: 'Edit title', exact: true });
      await edit.fill('Coastal field guide');
      await page.evaluate(({ path, remote }) => {
        const app = window.__tessera!;
        const read = app.vault.read.bind(app.vault);
        app.vault.read = async (target) => {
          const snapshot = await read(target);
          if (target === path) {
            app.vault.read = read;
            await app.fs.writeText(path, remote);
          }
          return snapshot;
        };
      }, { path, remote });
      await edit.press('Enter');
      await expect(row.locator('.fx-name')).toHaveText('Coastal field guide');
      const saved = await page.evaluate(async (path) => {
        const app = window.__tessera!;
        const copies = app.vault.markdownFiles().filter((file) => file.path.startsWith('Record 01 (conflict '));
        return { text: await app.vault.read(path), copies: await Promise.all(copies.map((file) => app.vault.read(file.path))), leaves: app.workspace.leavesForFile(path).length };
      }, path);
      expect(saved.leaves).toBe(0);
      expect(saved.text).toBe(overlap ? edited : edited.replace('Shellfish surveys.', 'Newer survey from sync.'));
      expect(saved.copies).toEqual(overlap ? [remote] : []);
      if (overlap) await expect(page.locator('.notice').filter({ hasText: 'changes overlap' })).toBeVisible();
    });
  }
}

test('autocomplete uses titles and inserts an alias only when enabled', async ({ app: page }) => {
  await start(page);
  await open(page, 'Heading only.md');
  await page.waitForFunction(() => window.__tessera!.workspace.activeEditor()?.path === 'Heading only.md');
  for (const insert of [false, true]) {
    await page.evaluate((insert) => {
      const app = window.__tessera!;
      app.settings.set('files', 'insertTitleAsLinkText', insert);
      const editor = app.workspace.activeEditor()!;
      editor.setValue('\n\n'); editor.setCursor({ line: 2, ch: 0 }); editor.focus();
    }, insert);
    await page.keyboard.type('[[Lantern');
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('Lantern reef');
    await page.waitForTimeout(100);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue())).toContain(insert ? '[[Record 02|Lantern reef]]' : '[[Record 02]]');
  }
});

test('settings and title labels fit all skins in light and dark', async ({ app: page }, info) => {
  test.setTimeout(90_000);
  await start(page, 'filename');
  await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
  await page.getByRole('combobox', { name: 'Show note titles from', exact: true }).selectOption('property-heading');
  await expect(page.getByRole('textbox', { name: 'Title property name', exact: true })).toHaveValue('title');
  await page.keyboard.press('Escape');
  await expect(page.locator('.fx-row[data-path="Heading only.md"] .fx-name')).toHaveText('A bright reef survey');
  await open(page, 'Record 01.md');
  for (const themeName of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic']) {
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(({ themeName, theme }) => {
        window.__tessera!.settings.set('appearance', 'themeName', themeName);
        window.__tessera!.settings.set('appearance', 'theme', theme);
      }, { themeName, theme });
      await page.waitForTimeout(300);
      await expect(page.locator('.fx-row[data-path="Record 01.md"] .fx-name')).toHaveText('Tide pool atlas');
      await expect(page.locator((await isMobile(page)) ? '.mb-title-text' : '.ws-crumb-title')).toHaveText('Tide pool atlas');
      await page.screenshot({ path: info.outputPath(`display-titles-${themeName.replace(':', '-') || 'default'}-${theme}.png`) });
    }
  }
});
