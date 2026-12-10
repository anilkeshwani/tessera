import { boot, expect, reveal, seed, test } from './panes_harness';

test('cleanup protects broken links and malformed frontmatter without counting self links', async ({ app: page }) => {
  await boot(page);
  await seed(page, {
    'Note.md': '[broken](/photo.png)',
    'Template.md': '---\ntitle: {{title}}\nbroken: [\ncover: assets/cover.png\n---\n',
    'Gallery.base': 'formulas:\n  link: file.asLink(file.name)\n',
    'assets/photo.png': '', 'assets/cover.png': '', 'unused.png': '',
  });
  await page.evaluate(() => window.__tessera!.commands.execute('attachments:find-unused'));
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await expect(page.locator('.att-view')).toContainText('1 unused attachment,');
  await expect(page.locator('.att-status')).toContainText('Template.md: Invalid note frontmatter');
  await page.getByLabel('Select all filtered attachments').check();
  await expect(page.locator('.att-actions')).toContainText('1 selected');
  await page.getByRole('tab', { name: /Possibly referenced by a broken link/ }).click();
  await expect(page.getByRole('checkbox', { name: 'Select assets/photo.png' })).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Note.md', exact: true })).toBeVisible();
  await expect(page.getByLabel('Select all filtered attachments')).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Filter attachment paths' }).fill('absent-file');
  await expect(page.locator('.att-empty h3')).toHaveText('No matching attachments');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Filter attachment paths' })).toBeFocused();
  await page.getByRole('checkbox', { name: 'Select assets/photo.png' }).check();
  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(page.locator('.att-status').last()).toContainText('1 attachment kept.');
  await expect(page.locator('.att-empty h3')).toHaveText('No possible references');
});

test('search reads no replacement preview until requested and disarms after replace and undo', async ({ app: page }) => {
  await boot(page);
  await seed(page, { 'Words.md': 'cat scatter cat_ cat2 cat.' });
  await reveal(page, 'search');
  await page.locator('.sr-input-field').first().fill('cat');
  await page.getByTestId('replace-toggle').click();
  await page.getByTestId('replace-input').fill('dog');
  await expect(page.getByTestId('replace-summary')).toHaveCount(0);
  await expect(page.locator('.sr-list .sr-file').filter({ hasText: 'Words' })).toBeVisible();
  await expect(page.locator('.rp')).toContainText('Choose Preview');
  await expect(page.locator('.rp')).toContainText('Matches inside words are included');
  await page.getByRole('button', { name: 'Match whole word', exact: true }).click();
  await page.getByTestId('replace-input').press('Enter');
  await expect(page.getByTestId('replace-summary')).toHaveText('2 matches in 1 note');
  await page.getByTestId('replace-all').click();
  await expect(page.getByRole('dialog')).toContainText('Replace 2 matches in 1 note?');
  await page.getByRole('dialog').getByRole('button', { name: 'Replace all', exact: true }).click();
  await expect(page.getByTestId('replace-banner')).toContainText('Replaced 2 matches');
  await expect(page.getByTestId('replace-input')).toHaveValue('');
  await expect(page.getByTestId('replace-summary')).toHaveCount(0);
  await page.getByTestId('replace-undo').click();
  await expect(page.getByTestId('replace-banner')).toContainText('Restored 1 note');
  await page.locator('.sr-input-field').first().fill('scatter');
  await expect(page.locator('.rp')).toContainText('Choose Preview');
  await expect(page.getByTestId('replace-summary')).toHaveCount(0);
  expect(await page.evaluate(() => window.__tessera!.vault.read('Words.md'))).toBe('cat scatter cat_ cat2 cat.');
});

test('all properties uses the date in a database peek', async ({ app: page }) => {
  await boot(page);
  await seed(page, {
    'Tracker.base': 'filters: file.ext == "md"\nviews:\n  - type: table\n    name: Notes\n    order: [file.name]\n',
    'Schedule.md': '---\ndeadline: 2026-06-17\n---\n# Schedule',
  });
  await page.evaluate(async () => {
    const app = window.__tessera!;
    app.settings.set('editor', 'dateFormat', 'YYYY-MM-DD');
    app.settings.set('editor', 'relativeDates', false);
    await app.workspace.openFile('Tracker.base');
  });
  // The table renders only the rows in view; the demo vault has enough notes that Schedule may
  // sit below them, so scroll until its row exists.
  const row = page.locator('.db-tr[data-path="Schedule.md"]');
  await expect(async () => {
    if (!(await row.count())) await page.locator('.db-tr').last().scrollIntoViewIfNeeded();
    await expect(row).toHaveCount(1, { timeout: 500 });
  }).toPass();
  await row.locator('.bs-filename').click();
  await expect(page.locator('.db-peek')).toBeVisible();
  await reveal(page, 'all-properties');
  await expect(page.locator('.pr-all-row', { hasText: 'deadline' })).toContainText('2026-06-17');
});

test('sanitizes HTML and shows missing resources without resource requests or CSP violations', async ({ app: page }) => {
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => {
    (window as unknown as { violations: string[] }).violations ??= [];
    (window as unknown as { violations: string[] }).violations.push(e.violatedDirective);
  }));
  await boot(page);
  await page.evaluate(() => {
    const meta = document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy';
    meta.content = "script-src 'self' blob: 'wasm-unsafe-eval'; img-src 'self' blob: data:";
    document.head.append(meta);
  });
  const missing: string[] = [];
  page.on('request', (request) => { if (request.url().includes('missing-')) missing.push(request.url()); });
  await seed(page, { 'HTML.md': '# HTML\n\n<img src="missing-html.png" onerror="window.bad = true">\n\n<div onclick="window.bad = true">Safe text</div>\n\n![Photo](missing-markdown.png)\n\n![[missing-wiki.png]]\n' });
  for (const mode of ['reading', 'live']) {
    await page.evaluate((mode) => window.__tessera!.workspace.openFile('HTML.md', { state: { mode } }), mode);
    await expect(page.locator('.md-image-broken:visible, .md-embed-missing:visible').first()).toBeVisible();
    await expect(page.locator('[onerror], [onclick]')).toHaveCount(0);
  }
  expect(missing).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { violations?: string[] }).violations ?? [])).toEqual([]);
});
