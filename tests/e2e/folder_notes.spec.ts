import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { activeFile, boot, editor, exists, mod, read, runCommand, seed } from './qa_helpers';
import { pickTheme } from './skin_acceptance_support';

const folderRow = (page: Page, path: string) => page.locator(`.fx-list .vlist-row .fx-row[data-path="${path}"]`);

async function start(page: Page) {
  await boot(page);
  await seed(page, {
    'Projects/Projects.md': '# Projects\n\nA folder overview for the observatory.\n',
    'Projects/Plan.md': '# Plan\n\nBuild a small telescope.\n',
    'Archive/Log.md': '# Log\n\nAn invented observation.\n',
    'Folder links.md': '# Folder links\n\n[[Projects/]]\n\n[[Archive/]]\n\n[[Absent/]]\n',
    'Completion.md': '\n',
  });
  await page.evaluate(() => {
    const app = window.__tessera!;
    app.workspace.revealPane('file-explorer');
    app.settings.set('files', 'reuseOpenTab', false);
  });
  await expect(folderRow(page, 'Projects')).toBeVisible();
}

async function links(page: Page) {
  await page.evaluate(() => window.__tessera!.workspace.openFile('Folder links.md', { state: { mode: 'reading' } }));
  await expect(page.locator('.md-reading:visible [data-href="Projects/"]')).toBeVisible();
}

test('opens the folder note by name and keyboard while the chevron controls expansion', async ({ app: page }) => {
  await start(page);
  const projects = folderRow(page, 'Projects');
  await expect(projects).toHaveClass(/has-folder-note/);
  await projects.getByRole('button', { name: 'Expand Projects' }).click();
  await expect(projects).toHaveAttribute('aria-expanded', 'true');
  await expect(folderRow(page, 'Projects/Projects.md')).toHaveCount(0);
  await expect(folderRow(page, 'Projects/Plan.md')).toBeVisible();
  await projects.locator('.fx-name').click();
  await expect.poll(() => activeFile(page)).toBe('Projects/Projects.md');
  await expect(projects).toHaveClass(/is-active/);
  await expect(page.locator('.fn-header:visible')).toHaveAttribute('aria-label', 'Folder note: Projects');
  await expect(projects).toHaveAttribute('aria-expanded', 'true');
  await projects.getByRole('button', { name: 'Collapse Projects' }).click();
  await expect(projects).toHaveAttribute('aria-expanded', 'false');
  const before = await page.evaluate(() => window.__tessera!.workspace.leaves().length);
  await projects.locator('.fx-name').click({ modifiers: [await mod(page) as 'Meta' | 'Control'] });
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.leaves().length)).toBe(before + 1);
  await page.locator('.fx-list').focus();
  await page.keyboard.press('ArrowRight');
  await expect(projects).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(projects).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await expect.poll(() => activeFile(page)).toBe('Projects/Projects.md');
  await expect(projects).toHaveAttribute('aria-expanded', 'false');
  await projects.getByRole('button', { name: 'Expand Projects' }).focus();
  await page.keyboard.press('Enter');
  await expect(projects).toHaveAttribute('aria-expanded', 'true');
});

test('creates, detaches and deletes a folder note from the context menu', async ({ app: page }) => {
  await start(page);
  const archive = folderRow(page, 'Archive');
  await archive.getByRole('button').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Create folder note', exact: true }).click();
  await expect.poll(() => activeFile(page)).toBe('Archive/Archive.md');
  await expect(archive).toHaveClass(/has-folder-note/);
  await archive.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Detach folder note', exact: true }).click();
  await expect.poll(() => exists(page, 'Archive/Archive note.md')).toBe(true);
  await expect.poll(() => exists(page, 'Archive/Archive.md')).toBe(false);
  await expect(archive).not.toHaveClass(/has-folder-note/);
  await expect(archive).toHaveAttribute('aria-expanded', 'true');
  await expect(folderRow(page, 'Archive/Archive note.md')).toBeVisible();
  await archive.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Create folder note', exact: true }).click();
  await expect.poll(() => exists(page, 'Archive/Archive.md')).toBe(true);
  await archive.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete folder note', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => exists(page, 'Archive/Archive.md')).toBe(false);
  expect(await exists(page, 'Archive/Log.md')).toBe(true);
});

test('opens folder links and previews notes or a child listing', async ({ app: page }) => {
  await start(page);
  await links(page);
  const projectLink = page.locator('.md-reading:visible [data-href="Projects/"]');
  await expect(projectLink).not.toHaveClass(/is-unresolved/);
  await projectLink.hover();
  await expect(page.locator('.md-hover-card')).toContainText('A folder overview for the observatory.');
  await page.keyboard.press('Escape');
  await projectLink.click();
  await expect.poll(() => activeFile(page)).toBe('Projects/Projects.md');
  await links(page);
  const archiveLink = page.locator('.md-reading:visible [data-href="Archive/"]');
  await expect(archiveLink).not.toHaveClass(/is-unresolved/);
  await archiveLink.hover();
  await expect(page.locator('.md-hover-card')).toContainText('Log');
  await page.keyboard.press('Escape');
  await archiveLink.click();
  await expect.poll(() => activeFile(page)).toBe('Folder links.md');
  await expect(folderRow(page, 'Archive')).toHaveAttribute('aria-expanded', 'true');
  await expect(folderRow(page, 'Archive/Log.md')).toBeVisible();
  await page.locator('.md-reading:visible [data-href="Absent/"]').click();
  await expect(page.locator('.notice').filter({ hasText: 'Folder not found: Absent/' })).toBeVisible();
  expect(await exists(page, 'Absent')).toBe(false);
});

test('completes a folder link after matching notes with a folder icon', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Completion.md'));
  await editor(page).click();
  await page.keyboard.type('[[Projects', { delay: 60 });
  const folder = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'Projects/' });
  await expect(folder).toBeVisible();
  await expect(folder.locator('.md-icon-folder')).toBeVisible();
  const labels = await page.locator('.cm-tooltip-autocomplete .cm-completionLabel').allTextContents();
  expect(labels.indexOf('Projects')).toBeLessThan(labels.indexOf('Projects/'));
  await folder.click();
  await expect(editor(page)).toContainText('[[Projects/]]');
});

test('renames the folder with its note and rewrites existing links', async ({ app: page }) => {
  await start(page);
  await folderRow(page, 'Projects').getByRole('button', { name: 'Expand Projects' }).click();
  await page.locator('.fx-list').focus();
  await page.keyboard.press('F2');
  await page.getByRole('textbox', { name: 'New name' }).fill('Research');
  await page.getByRole('textbox', { name: 'New name' }).press('Enter');
  await expect(folderRow(page, 'Research')).toBeVisible();
  await expect.poll(() => exists(page, 'Research/Research.md')).toBe(true);
  await expect.poll(() => read(page, 'Folder links.md')).toContain('[[Research/]]');
  await folderRow(page, 'Research').locator('.fx-name').click();
  await expect.poll(() => activeFile(page)).toBe('Research/Research.md');
});

test('changes folder note naming and visibility in Files and links', async ({ app: page }) => {
  await start(page);
  await seed(page, { 'Projects/index.md': '# Index\n' });
  await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
  await page.getByRole('combobox', { name: 'Folder note name', exact: true }).selectOption('index');
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await folderRow(page, 'Projects').locator('.fx-name').click();
  await expect.poll(() => activeFile(page)).toBe('Projects/index.md');
  await folderRow(page, 'Projects').getByRole('button', { name: 'Expand Projects' }).click();
  await expect(folderRow(page, 'Projects/Projects.md')).toBeVisible();
  await expect(folderRow(page, 'Projects/index.md')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.settings.set('files', 'hideFolderNote', false));
  await expect(folderRow(page, 'Projects/index.md')).toBeVisible();
  await page.evaluate(() => window.__tessera!.settings.set('files', 'folderNotes', false));
  await expect(folderRow(page, 'Projects')).not.toHaveClass(/has-folder-note/);
});

test('shows the folder marker and keyboard focus in every skin and scheme', async ({ app: page }, info) => {
  test.setTimeout(90_000);
  await start(page);
  for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((value) => window.__tessera!.settings.set('appearance', 'theme', value), scheme);
      await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
      const projects = folderRow(page, 'Projects');
      await projects.getByRole('button', { name: 'Expand Projects' }).focus();
      const style = await projects.locator('.fx-name').evaluate((el) => {
        const s = getComputedStyle(el);
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const rgba = (value: string) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = value;
          canvas.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
          return [r, g, b, a / 255];
        };
        const over = (fg: number[], bg: number[]) => bg.map((v, i) => fg[i] * fg[3] + v * (1 - fg[3]));
        const layers: number[][] = [];
        for (let p: Element | null = el; p; p = p.parentElement) layers.push(rgba(getComputedStyle(p).backgroundColor));
        const bg = layers.reverse().reduce((color, layer) => over(layer, color), [255, 255, 255]);
        const lum = (color: number[]) => color.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const [hi, lo] = [lum(over(rgba(s.color), bg)), lum(bg)].sort((a, b) => b - a);
        return { decoration: s.textDecorationLine, thickness: s.textDecorationThickness, contrast: (hi + 0.05) / (lo + 0.05) };
      });
      expect(style.decoration).toContain('underline');
      expect(parseFloat(style.thickness)).toBeGreaterThan(0);
      expect(style.contrast, `${skin || 'default'} ${scheme}`).toBeGreaterThanOrEqual(4.5);
      await expect(projects.getByRole('button')).toBeFocused();
      await page.screenshot({ path: info.outputPath(`folder-note-${skin.replace(':', '-') || 'default'}-${scheme}.png`) });
    }
  }
});

test('exports folder preview links as encoded relative URLs', async ({ app: page }) => {
  await start(page);
  await seed(page, { 'javascript:alert(1)/1': '', 'Folder export.md': '![[javascript:alert(1)/]]\n' });
  await page.evaluate(() => window.__tessera!.workspace.openFile('Folder export.md', { state: { mode: 'reading' } }));
  const preview = page.locator('.md-reading:visible .md-folder-children a');
  await expect(preview).toHaveAttribute('href', './javascript%3Aalert(1)/1');
  const downloaded = page.waitForEvent('download');
  await runCommand(page, 'Export: Download this note as HTML');
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe('Folder export.html');
  const stream = await download.createReadStream();
  let html = '';
  for await (const chunk of stream) html += chunk.toString();
  const link = await page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const a = doc.querySelector<HTMLAnchorElement>('.md-folder-children a')!;
    const href = a.getAttribute('href')!;
    return { href, path: a.dataset.href, protocol: new URL(href, 'file:///export/Folder.html').protocol };
  }, html);
  expect(link).toEqual({ href: './javascript%3Aalert(1)/1', path: 'javascript:alert(1)/1', protocol: 'file:' });
});

test('keeps a moved relative folder link attached to its original folder', async ({ app: page }) => {
  await start(page);
  await seed(page, { 'Area/Projects/Projects.md': 'Nested overview.\n', 'Area/Sub/Source.md': '[[../Projects/]]\n' });
  await folderRow(page, 'Area').getByRole('button', { name: 'Expand Area' }).click();
  await folderRow(page, 'Area/Sub').getByRole('button', { name: 'Expand Sub' }).click();
  await folderRow(page, 'Area/Sub/Source.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to...', exact: true }).click();
  await page.locator('.suggest-input').fill('Area');
  await page.locator('.suggest-item').filter({ hasText: /^Area$/ }).click();
  await expect.poll(() => read(page, 'Area/Source.md')).toBe('[[./Projects/]]\n');
  await page.evaluate(() => window.__tessera!.workspace.openFile('Area/Source.md', { state: { mode: 'reading' } }));
  await page.locator('.md-reading:visible [data-href="./Projects/"]').click();
  await expect.poll(() => activeFile(page)).toBe('Area/Projects/Projects.md');
});

test('inserts an unambiguous relative folder link through completion', async ({ app: page }) => {
  await start(page);
  await seed(page, { 'Area/Projects/Projects.md': 'Nested overview.\n', 'Area/Source.md': '\n' });
  await page.evaluate(() => {
    window.__tessera!.settings.set('files', 'newLinkFormat', 'relative');
    return window.__tessera!.workspace.openFile('Area/Source.md');
  });
  await editor(page).click();
  await page.keyboard.type('[[Projects', { delay: 60 });
  const folder = page.locator('.cm-tooltip-autocomplete li')
    .filter({ has: page.locator('.md-icon-folder') })
    .filter({ has: page.locator('.cm-completionDetail', { hasText: /^Area$/ }) });
  await folder.click();
  await expect(editor(page)).toContainText('[[./Projects/]]');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.workspace.activeEditor()!.save!();
    await app.workspace.openFile('Area/Source.md', { state: { mode: 'reading' } });
  });
  await page.locator('.md-reading:visible [data-href="./Projects/"]').click();
  await expect.poll(() => activeFile(page)).toBe('Area/Projects/Projects.md');
});

for (const mode of ['live', 'reading'] as const) {
  test(`edits the attached folder note from an embed in ${mode} mode`, async ({ app: page }) => {
    await start(page);
    const host = '# Folder embed\n\n![[Projects/]]\n\nAfter.\n';
    await seed(page, { 'Folder embed.md': host });
    await page.evaluate((mode) => window.__tessera!.workspace.openFile('Folder embed.md', { state: { mode } }), mode);
    const embed = page.locator('.internal-embed.mod-note:visible').first();
    await expect(embed).toContainText('A folder overview for the observatory.');
    await embed.hover();
    await embed.getByRole('button', { name: 'Edit', exact: true }).click();
    const editing = page.locator('.lp-embed.is-editing .cm-content');
    await expect(editing).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.path)).toBe('Projects/Projects.md');
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Added through the folder embed.');
    await page.evaluate(async () => {
      const pending: Promise<unknown>[] = [];
      window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
      await Promise.all(pending);
    });
    expect(await read(page, 'Projects/Projects.md')).toContain('Added through the folder embed.');
    expect(await read(page, 'Folder embed.md')).toBe(host);
    await page.locator('.lp-embed.is-editing').getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    await expect(page.locator('.internal-embed.mod-note:visible').first()).toContainText('Added through the folder embed.');
  });
}
