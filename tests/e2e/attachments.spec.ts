import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, pickTheme, settle } from './skin_acceptance_support';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

async function start(page: Page) {
  await boot(page, 'light');
  await page.evaluate(async (png) => {
    const app = window.__tessera!;
    await app.vault.create('Notes/Tide.md', '# Tide\n\n');
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    for (const path of ['Cleanup/free.png', 'Cleanup/keep.png', 'Cleanup/race.png', 'Cleanup/used.png']) await app.vault.create(path, bytes);
    await app.vault.create('Notes/References.md', '![[Cleanup/used.png]]\n![[Cleanup/missing.png]]\n`![[Cleanup/example-missing.png]]`');
    app.settings.set('files', 'trash', 'vault');
    await app.workspace.openFile('Notes/Tide.md', { state: { mode: 'source' } });
  }, PNG);
  await expect(page.locator('.cm-content').first()).toBeVisible();
}

async function show(page: Page) {
  await page.evaluate(() => window.__tessera!.commands.execute('attachments:find-unused'));
  await expect(page.locator('.att-view')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled({ timeout: 30_000 });
}

async function paste(page: Page, name = 'image.png', drop = false) {
  await page.evaluate(({ png, name, drop }) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], name, { type: 'image/png' }));
    const editor = window.__tessera!.workspace.activeEditor()!.cm.contentDOM;
    if (drop) {
      const rect = editor.getBoundingClientRect();
      editor.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.x + 10, clientY: rect.y + 10 }));
    } else editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, { png: PNG, name, drop });
}

const exists = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.vault.exists(p), path);

test('pastes a synthetic clipboard image into each attachment location and names dropped files on request', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.settings.set('files', 'attachmentNamePattern', '{{notename}} {{n}}'));
  for (const [location, folder, path] of [
    ['root', '', 'Tide 1.png'], ['folder', 'Media', 'Media/Tide 1.png'], ['current', '', 'Notes/Tide 1.png'],
    ['subfolder', '', 'Notes/attachments/Tide 1.png'], ['note', 'attachments/{{notename}}', 'attachments/Tide/Tide 1.png'],
  ] as const) {
    await page.evaluate(([location, folder]) => {
      const s = window.__tessera!.settings;
      s.set('files', 'attachmentLocation', location); s.set('files', 'attachmentFolder', folder);
    }, [location, folder] as const);
    await paste(page);
    await expect.poll(() => exists(page, path)).toBe(true);
  }
  await paste(page);
  await expect.poll(() => exists(page, 'attachments/Tide/Tide 2.png')).toBe(true);
  await paste(page, 'Original.png', true);
  await expect.poll(() => exists(page, 'attachments/Tide/Original.png')).toBe(true);
  await page.evaluate(() => window.__tessera!.settings.set('files', 'renameDroppedAttachments', true));
  await paste(page, 'Dropped.png', true);
  await expect.poll(() => exists(page, 'attachments/Tide/Tide 3.png')).toBe(true);
  expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue())).toContain('![[Tide 1.png]]');
});

test('exposes all attachment settings in Files and links', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
  const location = page.getByLabel('Attachment location', { exact: true });
  await expect(location).toBeVisible();
  await expect(location.locator('option')).toHaveCount(5);
  await location.selectOption('note');
  await page.getByLabel('Attachment folder', { exact: true }).fill('Media/{{notename}}');
  await page.getByLabel('Attachment folder', { exact: true }).press('Enter');
  await page.getByRole('switch', { name: 'Rename dropped files', exact: true }).click();
  await page.getByRole('switch', { name: 'Attachments follow their note', exact: true }).click();
  expect(await page.evaluate(() => window.__tessera!.settings.store.files.attachmentFolder)).toBe('Media/{{notename}}');
  const keep = page.getByRole('textbox', { name: 'Keep attachments', exact: true });
  await keep.scrollIntoViewIfNeeded();
  expect(await keep.evaluate(el => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)).toBeGreaterThan(.95);
});

test('finds unused attachments, deletes through recovery, restores and keeps files', async ({ app: page }) => {
  await start(page); await show(page);
  await expect(page.getByRole('button', { name: 'Cleanup/used.png', exact: true })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Select Cleanup/free.png', exact: true }).check();
  await page.locator('.att-actions').getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete unused attachments' });
  await expect(confirm).toContainText('1 attachment (');
  await confirm.getByRole('button', { name: 'Delete attachments', exact: true }).click();
  await expect.poll(() => exists(page, 'Cleanup/free.png')).toBe(false);
  await page.getByRole('button', { name: 'Undo delete', exact: true }).click();
  await expect.poll(() => exists(page, 'Cleanup/free.png')).toBe(true);
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await page.getByRole('checkbox', { name: 'Select Cleanup/keep.png', exact: true }).check();
  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cleanup/keep.png', exact: true })).toHaveCount(0);
  expect(await exists(page, 'Cleanup/keep.png')).toBe(true);
  expect(await page.evaluate(() => window.__tessera!.settings.store.files.attachmentIgnore)).toContain('Cleanup/keep.png');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Cleanup/keep.png', exact: true })).toHaveCount(0);
});

test('re-checks a reference added while deletion confirmation is open', async ({ app: page }) => {
  await start(page); await show(page);
  await page.getByRole('checkbox', { name: 'Select Cleanup/race.png', exact: true }).check();
  await page.locator('.att-actions').getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete unused attachments' });
  await expect(confirm).toBeVisible();
  await page.evaluate(() => window.__tessera!.vault.modify('Notes/References.md', '![[Cleanup/race.png]]'));
  await confirm.getByRole('button', { name: 'Delete attachments', exact: true }).click();
  await expect(page.locator('.att-status')).toContainText('1 skipped after re-checking');
  expect(await exists(page, 'Cleanup/race.png')).toBe(true);
});

test('protects canvas group backgrounds during cleanup and deletion rechecks', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.vault.create('Board.canvas', JSON.stringify({ nodes: [{ type: 'group', background: 'Cleanup/keep.png' }], edges: [] })));
  await show(page);
  await expect(page.getByRole('button', { name: 'Cleanup/keep.png', exact: true })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Select Cleanup/race.png', exact: true }).check();
  await page.locator('.att-actions').getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete unused attachments' });
  await expect(confirm).toBeVisible();
  await page.evaluate(() => window.__tessera!.vault.modify('Board.canvas', JSON.stringify({ nodes: [
    { type: 'group', background: 'Cleanup/keep.png' }, { type: 'group', background: 'Cleanup/race.png' },
  ], edges: [] })));
  await confirm.getByRole('button', { name: 'Delete attachments', exact: true }).click();
  await expect(page.locator('.att-status')).toContainText('1 skipped after re-checking');
  expect(await exists(page, 'Cleanup/race.png')).toBe(true);
});

test('keeps an edit saved during a note move when the move is undone', async ({ app: page }) => {
  await start(page);
  const text = '![[attachments/Tide/photo.png]]\n';
  await page.evaluate(async (text) => {
    const app = window.__tessera!;
    app.settings.set('files', 'attachmentLocation', 'note');
    app.settings.set('files', 'attachmentsFollowNote', true);
    await app.vault.create('attachments/Tide/photo.png', new Uint8Array([1]));
    app.workspace.activeEditor()!.setValue(text);
    await app.workspace.activeEditor()!.save?.();
    const rename = app.vault.rename.bind(app.vault);
    app.vault.rename = async (from, to) => {
      const result = await rename(from, to);
      if (from === 'Notes/Tide.md') await app.vault.modify(to, await app.vault.read(to) + 'USER EDIT\n');
      return result;
    };
    try { await app.files.rename('Notes/Tide.md', 'Notes/Harbor.md'); }
    finally { app.vault.rename = rename; }
  }, text);
  const done = page.getByRole('dialog', { name: 'Note and attachments moved', exact: true });
  await expect(done).toBeVisible();
  await done.getByRole('button', { name: 'Undo move', exact: true }).click();
  await expect(done).toContainText('Restored the note and its attachments');
  expect(await page.evaluate(() => window.__tessera!.vault.read('Notes/Tide.md'))).toBe(text + 'USER EDIT\n');
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue())).toBe(text + 'USER EDIT\n');
  expect(await exists(page, 'attachments/Tide/photo.png')).toBe(true);
});

test('keeps reference-style images rendered after following their note', async ({ app: page }) => {
  await start(page);
  await page.evaluate(async (png) => {
    const app = window.__tessera!;
    app.settings.set('files', 'attachmentLocation', 'note');
    app.settings.set('files', 'attachmentsFollowNote', true);
    await app.vault.create('attachments/Tide/photo.png', Uint8Array.from(atob(png), (c) => c.charCodeAt(0)));
    app.workspace.activeEditor()!.setValue('![photo][p]\n\n[p]: attachments/Tide/photo.png "Photo"\n\n```md\n[example]: attachments/Tide/photo.png\n```');
    await app.workspace.activeEditor()!.save?.();
    await app.files.rename('Notes/Tide.md', 'Notes/Harbor.md');
  }, PNG);
  await expect(page.getByRole('dialog', { name: 'Note and attachments moved', exact: true })).toBeVisible();
  const text = await page.evaluate(() => window.__tessera!.vault.read('Notes/Harbor.md'));
  expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue())).toBe(text);
  expect(text).toContain('[p]: attachments/Harbor/photo.png "Photo"');
  expect(text).toContain('[example]: attachments/Harbor/photo.png');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tessera!.workspace.openFile('Notes/Harbor.md', { state: { mode: 'reading' } }));
  const photo = page.getByRole('img', { name: 'photo', exact: true });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1);
});

test('jumps to missing embeds and supports keyboard selection and preview', async ({ app: page }) => {
  await start(page); await show(page);
  const grid = page.getByRole('grid', { name: 'Unused attachments', exact: true });
  await grid.focus();
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.att-actions')).toContainText('2 selected');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Cleanup/keep.png');
  await show(page);
  await page.getByRole('tab', { name: /^Missing attachments/ }).click();
  await expect(page.getByRole('button', { name: 'Cleanup/example-missing.png', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cleanup/missing.png', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Notes/References.md');
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getSelection())).toBe('![[Cleanup/missing.png]]');
});

test('moves per-note attachments with preview and one undo action', async ({ app: page }) => {
  await start(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    app.settings.set('files', 'attachmentLocation', 'note');
    app.settings.set('files', 'attachmentsFollowNote', true);
    const links = [];
    for (let i = 0; i < 6; i++) { await app.vault.create(`attachments/Tide/photo-${i}.png`, new Uint8Array([i])); links.push(`![[attachments/Tide/photo-${i}.png]]`); }
    await app.workspace.activeEditor()!.setValue(links.join('\n'));
    await app.workspace.activeEditor()!.save?.();
    void app.files.rename('Notes/Tide.md', 'Notes/Harbor.md');
  });
  const preview = page.getByRole('dialog', { name: 'Move note attachments', exact: true });
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: 'Move files', exact: true }).click();
  const done = page.getByRole('dialog', { name: 'Note and attachments moved', exact: true });
  await expect(done).toBeVisible();
  expect(await exists(page, 'attachments/Harbor/photo-0.png')).toBe(true);
  await done.getByRole('button', { name: 'Undo move', exact: true }).click();
  await expect(done).toContainText('Restored the note and its attachments');
  expect(await exists(page, 'Notes/Tide.md')).toBe(true);
  expect(await exists(page, 'attachments/Tide/photo-0.png')).toBe(true);
});

test('renders attachment reports in every built-in skin and scheme', async ({ app: page }, info) => {
  await start(page); await show(page);
  for (const scheme of ['light', 'dark'] as const) for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await page.evaluate((scheme) => window.__tessera!.settings.set('appearance', 'theme', scheme), scheme);
    await pickTheme(page, skin);
    await settle(page);
    await expect(page.locator('.att-view')).toBeVisible();
    const sizes = await page.locator('.att-view').evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
    const contrast = await page.locator('.att-view').evaluate((el) => {
      const context = document.createElement('canvas').getContext('2d')!;
      const luminance = (color: string) => {
        context.fillStyle = color; context.fillRect(0, 0, 1, 1);
        const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      };
      const foreground = luminance(getComputedStyle(el.querySelector('.att-help')!).color);
      const background = luminance(getComputedStyle(el).backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
    expect(contrast, `${skin || 'default'} ${scheme} muted text contrast`).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: info.outputPath(`attachments-${skin.replace(':', '-') || 'default'}-${scheme}.png`) });
  }
});

test('uses attachment naming for explorer drops and keeps the chosen destination', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => {
    const app = window.__tessera!;
    app.settings.set('files', 'attachmentLocation', 'note');
    app.settings.set('files', 'attachmentNamePattern', '{{notename}} {{n}}');
    app.settings.set('files', 'renameDroppedAttachments', true);
  });
  await page.locator('.fx-row[data-path="Cleanup"]').evaluate((row, png) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'original.png', { type: 'image/png' }));
    row.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  }, PNG);
  await expect.poll(() => exists(page, 'Cleanup/Tide 1.png')).toBe(true);
  expect(await exists(page, 'attachments/Tide/Tide 1.png')).toBe(false);
});

test('distinguishes empty reports from filters and themes selection controls', async ({ app: page }) => {
  await boot(page, 'dark');
  await show(page);
  await expect(page.locator('.att-empty h3')).toHaveText('No unused attachments');
  await expect(page.locator('.att-help')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.vault.create('Unused/sample.bin', new Uint8Array([1])));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.locator('.att-header')).toContainText('1 unused attachment,');
  for (const label of ['Select all filtered attachments', 'Select Unused/sample.bin']) {
    const checkbox = page.getByRole('checkbox', { name: label, exact: true });
    expect(await checkbox.evaluate(el => getComputedStyle(el).appearance)).toBe('none');
    await checkbox.check(); await expect(checkbox).toBeChecked();
    await checkbox.uncheck();
  }
  await page.getByLabel('Filter attachment paths').fill('hidden');
  await expect(page.locator('.att-empty h3')).toHaveText('No matching attachments');
  await expect(page.locator('.att-help')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.getByLabel('Filter attachment paths')).toBeFocused();
  await expect(page.locator('.att-row')).toHaveCount(1);
});
