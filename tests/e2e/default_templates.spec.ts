import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, closeOverlays, pickTheme } from './skin_acceptance_support';
import { read, seed } from './databases_helpers';
import { contextMenu, pickMenu } from './qa_helpers';

test.use({ timezoneId: 'Europe/Berlin', locale: 'en-US' });

async function start(page: Page, rules = true) {
  await boot(page, 'light');
  await seed(page, {
    'Templates/Folder.md': '---\nkind: folder\n---\n# {{title}}\n\nFolder text {{cursor}}here.\n',
    'Templates/Default.md': 'Vault default text.\n',
    'Templates/Row.md': '---\nstatus: draft # Keep comment\nowner: Ada\n---\n# {{title}}\n\nDatabase text.\n',
    'Templates/Periodic.md': 'Periodic {{date:YYYY-MM-DD}}\n',
    'Projects/Seed.md': 'Invented project\n',
    'Elsewhere/Seed.md': 'Invented note\n',
    'Links.md': '[[Projects/Linked project]]\n\n[[Elsewhere/Linked elsewhere]]\n',
  });
  await page.evaluate((enabled) => {
    const app = window.__tessera!;
    app.settings.set('templates', 'folder', 'Templates');
    app.settings.set('templates', 'rules', enabled ? [{ id: 'projects', folder: 'Projects', template: 'Templates/Folder.md', enabled: true }] : []);
    app.settings.set('templates', 'defaultTemplate', '');
  }, rules);
}

async function choose(page: Page, button: string, query: string, option: string) {
  await page.getByRole('button', { name: button, exact: true }).click();
  const input = page.locator('.modal-suggest .suggest-input');
  await expect(input).toBeFocused();
  await input.fill(query);
  await expect(page.locator('.modal-suggest [role=option]').first()).toContainText(option);
  await input.press('Enter');
  await expect(page.locator('.modal-suggest')).toHaveCount(0);
}

async function openProperties(page: Page, isMobile: boolean) {
  if (isMobile) {
    // A database pane narrower than 760 px folds Filter, Sort, Group and Properties into this menu,
    // which a phone shows as a sheet of buttons.
    await page.getByRole('button', { name: 'More database actions', exact: true }).click();
    await page.getByRole('button', { name: 'Properties', exact: true }).click();
  } else await page.locator('.db-toolbar').getByRole('button', { name: 'Properties', exact: true }).click();
}

const active = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeFile());
const exists = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.vault.exists(p), path);

test('edits, reorders, disables and deletes rules with keyboard pickers and a live example', async ({ app: page }) => {
  await start(page, false);
  await page.evaluate(() => window.__tessera!.ui.openSettings('templates'));
  await page.getByRole('button', { name: 'Add folder rule' }).click();
  await choose(page, 'Choose folder for rule 1', 'Projects', 'Projects');
  await choose(page, 'Choose template for rule 1', 'Folder', 'Templates/Folder.md');
  const preview = page.locator('.dt-example');
  await expect(preview).toContainText('Folder rule "Projects" uses Templates/Folder.md');
  await page.getByRole('button', { name: 'Add folder rule' }).click();
  await choose(page, 'Choose folder for rule 2', 'Projects', 'Projects');
  await choose(page, 'Choose template for rule 2', 'Row', 'Templates/Row.md');
  await page.getByRole('button', { name: 'Move rule 2 up' }).click();
  await expect(preview).toContainText('Templates/Row.md');
  await page.getByRole('switch', { name: 'Enable rule 1' }).press('Space');
  await expect(preview).toContainText('Templates/Folder.md');
  await page.getByRole('button', { name: 'Delete rule 1' }).click();
  await expect(page.locator('.dt-rule')).toHaveCount(1);
  await choose(page, 'Choose vault default template', 'Default', 'Templates/Default.md');
  await page.getByRole('textbox', { name: 'Example new-note path' }).fill('Elsewhere/New.md');
  await expect(preview).toContainText('Vault default uses Templates/Default.md');
  await page.getByRole('button', { name: 'Clear vault default' }).click();
  await expect(preview).toContainText('The note starts empty');
  await page.evaluate(() => window.__tessera!.settings.flush());
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.ui.openSettings('templates'));
  await expect(page.locator('.dt-rule')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Choose template for rule 1' })).toContainText('Templates/Folder.md');
});

test('creates matching and nonmatching notes through the command, switcher and unresolved links', async ({ app: page }) => {
  await start(page);
  for (const folder of ['Projects', 'Elsewhere']) {
    await page.evaluate((f) => {
      const app = window.__tessera!;
      app.settings.set('files', 'newFileLocation', 'folder');
      app.settings.set('files', 'newFileFolder', f);
      app.commands.execute('app:new-note');
    }, folder);
    await expect.poll(() => active(page)).toBe(`${folder}/Untitled.md`);
    const text = await read(page, `${folder}/Untitled.md`);
    if (folder === 'Projects') {
      expect(text).toContain('Folder text here.');
      await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.cm.state.selection.main.head)).toBe(text.indexOf('here.'));
    } else expect(text).toBe('');

    await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
    await page.locator('.suggest-input').fill(`${folder}/Quick`);
    await page.locator('.suggest-input').press('Shift+Enter');
    await expect.poll(() => active(page)).toBe(`${folder}/Quick.md`);
    if (folder === 'Projects') expect(await read(page, `${folder}/Quick.md`)).toContain('Folder text here.');
    else expect(await read(page, `${folder}/Quick.md`)).toBe('');

    await page.mouse.move(10, 10);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Links.md', { state: { mode: 'reading' } }));
    await page.keyboard.press('Escape');
    const link = `${folder}/Linked ${folder === 'Projects' ? 'project' : 'elsewhere'}`;
    await page.locator(`.md-rendered a.internal-link[data-href="${link}"]`).first().click();
    await expect.poll(() => active(page)).toBe(`${link}.md`);
    if (folder === 'Projects') expect(await read(page, `${link}.md`)).toContain('Folder text here.');
    else expect(await read(page, `${link}.md`)).toBe('');
  }
});

test('uses folder rules from the explorer context menu and new-note button', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
  await contextMenu(page, page.locator('.fx-row[data-path="Projects"]'));
  await pickMenu(page, 'New note');
  await expect.poll(() => active(page)).toBe('Projects/Untitled.md');
  expect(await read(page, 'Projects/Untitled.md')).toContain('Folder text');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
  await page.locator('.fx-row[data-path="Projects"]').click();
  await page.getByTestId('fx-new-note').click();
  await expect.poll(() => active(page)).toBe('Projects/Untitled 1.md');
  expect(await read(page, 'Projects/Untitled 1.md')).toContain('# Untitled 1');
});

test('saves a view template in the base and keeps template and filter properties on new rows', async ({ app: page, isMobile }) => {
  await start(page);
  await seed(page, { 'Projects/Tracker.base': '# Invented tracker\nfilters:\n  and:\n    - file.inFolder("Projects")\n    - status == "ready"\nviews:\n  - type: table\n    name: Tasks\n    order: [file.name, status, owner]\n' });
  await page.evaluate(() => window.__tessera!.workspace.openFile('Projects/Tracker.base'));
  await openProperties(page, !!isMobile);
  await choose(page, 'Choose view template', 'Row', 'Templates/Row.md');
  await expect.poll(() => read(page, 'Projects/Tracker.base')).toContain('template: Templates/Row.md');
  expect(await read(page, 'Projects/Tracker.base')).toContain('tessera:');
  await page.keyboard.press('Escape');
  await page.getByRole('toolbar', { name: 'Database tools' }).getByRole('button', { name: 'New page', exact: true }).click();
  await expect.poll(() => exists(page, 'Projects/Untitled.md')).toBe(true);
  const text = await read(page, 'Projects/Untitled.md');
  expect(text).toContain('status: ready # Keep comment');
  expect(text).toContain('owner: Ada');
  expect(text).toContain('Database text.');
  expect(text).not.toContain('Folder text');
  await page.getByRole('button', { name: 'Close side peek' }).click();
  await openProperties(page, !!isMobile);
  await page.getByRole('button', { name: 'Use default rules', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('toolbar', { name: 'Database tools' }).getByRole('button', { name: 'New page', exact: true }).click();
  await expect.poll(() => exists(page, 'Projects/Untitled 1.md')).toBe(true);
  expect(await read(page, 'Projects/Untitled 1.md')).toContain('Folder text');
  expect(await read(page, 'Projects/Untitled 1.md')).toContain('status: ready');
});

test('keeps periodic templates and empty periodic notes separate from defaults', async ({ app: page }) => {
  await page.clock.install({ time: new Date('2026-12-04T10:00:00+01:00') });
  await start(page);
  await page.evaluate(() => {
    const app = window.__tessera!;
    app.settings.set('templates', 'defaultTemplate', 'Templates/Default.md');
    app.settings.set('dailyNotes', 'folder', 'Projects/Daily');
    app.settings.set('dailyNotes', 'template', 'Templates/Periodic.md');
    app.commands.execute('daily-notes:open-today');
  });
  await expect.poll(() => active(page)).toBe('Projects/Daily/2026-12-04.md');
  expect(await read(page, 'Projects/Daily/2026-12-04.md')).toBe('Periodic 2026-12-04\n');
  await page.evaluate(() => {
    const app = window.__tessera!;
    app.settings.set('dailyNotes', 'folder', 'Projects/EmptyDaily');
    app.settings.set('dailyNotes', 'template', '');
    app.commands.execute('daily-notes:open-today');
  });
  await expect.poll(() => active(page)).toBe('Projects/EmptyDaily/2026-12-04.md');
  expect(await read(page, 'Projects/EmptyDaily/2026-12-04.md')).toBe('');
});

test('tracks renames before opening settings and leaves moved notes unchanged', async ({ app: page }) => {
  await start(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.rename('Templates', 'Snippets');
    await app.vault.rename('Projects', 'Work');
    await app.vault.rename('Elsewhere/Seed.md', 'Work/Moved.md');
    const entry = await app.files.createNote({ folder: 'Work', name: 'After rename' });
    await app.workspace.openFile(entry.path);
  });
  expect(await read(page, 'Work/After rename.md')).toContain('Folder text');
  expect(await read(page, 'Work/Moved.md')).toBe('Invented note\n');
  await page.evaluate(() => window.__tessera!.ui.openSettings('templates'));
  await expect(page.getByRole('button', { name: 'Choose folder for rule 1' })).toContainText('Work');
  await expect(page.getByRole('button', { name: 'Choose template for rule 1' })).toContainText('Snippets/Folder.md');
});

test('keeps a unique note own template and uses defaults when it has none', async ({ app: page }) => {
  await start(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    app.settings.set('features', 'unique-note', true);
    app.settings.set('uniqueNote', { folder: 'Projects', template: 'Templates/Row.md', format: '[Unique own]' });
    await app.settings.flush();
  });
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera?.commands.get('unique-note:create'));
  await page.evaluate(() => window.__tessera!.commands.execute('unique-note:create'));
  await expect.poll(() => active(page)).toBe('Projects/Unique own.md');
  expect(await read(page, 'Projects/Unique own.md')).toContain('Database text.');
  expect(await read(page, 'Projects/Unique own.md')).not.toContain('Folder text');
  await page.evaluate(() => {
    const app = window.__tessera!;
    app.settings.set('uniqueNote', { folder: 'Projects', template: '', format: '[Unique default]' });
    app.commands.execute('unique-note:create');
  });
  await expect.poll(() => active(page)).toBe('Projects/Unique default.md');
  expect(await read(page, 'Projects/Unique default.md')).toContain('Folder text');
});

test('keeps the rule editor readable and keyboard reachable in every skin and scheme', async ({ app: page }, info) => {
  test.setTimeout(90_000);
  await start(page);
  for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await page.evaluate(() => window.__tessera!.ui.openSettings('templates'));
      const section = page.getByRole('region', { name: 'Default templates' });
      await expect(section).toBeVisible();
      await page.getByRole('button', { name: 'Choose folder for rule 1' }).focus();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Choose template for rule 1' })).toBeFocused();
      const check = await section.evaluate((root) => {
        const rgb = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        const lum = (color: number[]) => color.map((n) => n / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
        const ratios = [...root.querySelectorAll('.dt-state, .dt-field > span, .dt-picker, .dt-description, .dt-example')].filter((el) => el.textContent?.trim()).map((el) => {
          const style = getComputedStyle(el);
          let bg = el;
          while (bg.parentElement && getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement;
          const values = [lum(rgb(style.color)), lum(rgb(getComputedStyle(bg).backgroundColor))].sort((a, b) => b - a);
          return (values[0] + 0.05) / (values[1] + 0.05);
        });
        return { contrast: Math.min(...ratios), fits: root.scrollWidth <= root.clientWidth, outline: getComputedStyle(document.activeElement!).outlineStyle };
      });
      expect(check.contrast, `${skin || 'default'} ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(check.fits).toBe(true);
      expect(check.outline).toBe('solid');
      await page.screenshot({ path: info.outputPath(`templates-${skin.replace(':', '-') || 'default'}-${scheme}.png`) });
      await closeOverlays(page);
    }
  }
});
