import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, setTheme, test } from './panes_harness';

// Nested YAML properties: the live-preview block, the file properties pane, the all-properties
// pane and a database edit nested values in place, and every edit rewrites only its own lines.

const SHOTS = process.env.R67_SHOTS_DIR ?? '.cache/r67-test-results/shots';

const NOTE = `---
title: Engines   # hand written
author:
  name: Ada Lovelace   # full name
  born: 1815
  links:
    site: "https://example.org/ada"
review:
  status: open
  steps:
    - title: Draft
      done: true
    - title: Edit
      done: false
tags: [math, history]
---
# Engines

Body text stays.
`;

const OTHER = `---
author:
  name: Grace Hopper
  born: 1906
review:
  status: done
---
# Compilers
`;

const BASE = `filters:
  and:
    - file.inFolder("People")
    - file.ext == "md"
views:
  - type: table
    name: People
    order:
      - file.name
      - note.author.name
      - note.author.born
      - note.review.status
`;

const read = (page: Page, p: string) => page.evaluate((path) => window.__tessera!.vault.read(path), p);
const open = (page: Page, p: string) => page.evaluate((path) => window.__tessera!.workspace.openFile(path, { state: { mode: 'live' } }), p);

async function setup(page: Page) {
  test.skip(test.info().project.name === 'mobile', 'desktop layout');
  await page.setViewportSize({ width: 1300, height: 900 });
  await boot(page);
  await seed(page, { 'People/Engines.md': NOTE, 'People/Compilers.md': OTHER, 'People/People.base': BASE });
}

const block = (page: Page) => page.locator('.cm-content .pp').first();
const group = (page: Page, path: string) => block(page).locator(`.pp-group[data-path="${path}"]`).first();
const leaf = (page: Page, key: string) => block(page).locator('.pp-row', { has: page.locator(`[aria-label="Property type for ${key}"]`) }).first();

async function rowMenu(page: Page, key: string, item: string) {
  await leaf(page, key).getByRole('button', { name: `Property type for ${key}` }).click();
  await page.locator('.menu-item', { hasText: item }).first().click();
}

async function groupMenu(page: Page, path: string, item: string) {
  const g = group(page, path);
  await g.locator('> .pp-group-head').hover();
  await g.locator('> .pp-group-head .pp-group-menu[aria-label^="Options for"]').click();
  await page.locator('.menu-item', { hasText: item }).first().click();
}

test.describe('nested properties', () => {
  test.beforeEach(async ({ app: page }) => setup(page));

  test('the live block edits nested values and keeps every other byte', async ({ app: page }) => {
    await open(page, 'People/Engines.md');
    await expect(group(page, 'author')).toBeVisible({ timeout: 10_000 });
    await expect(group(page, 'author.links')).toBeVisible();
    await expect(group(page, 'review.steps.0')).toBeVisible();
    await expect(group(page, 'author').locator('> .pp-group-head .pp-group-count')).toHaveText('3 properties');
    await expect(group(page, 'review.steps').locator('> .pp-group-head .pp-group-count')).toHaveText('2 items');

    for (const scheme of ['light', 'dark'] as const) {
      await setTheme(page, scheme);
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/r7_nested_block_${scheme}.png` });
    }
    await setTheme(page, 'light');
    await group(page, 'author').locator('> .pp-group-head').hover();
    await page.screenshot({ path: `${SHOTS}/r7_nested_block_hover.png` });

    // Edit a leaf two levels down: only its line changes and its comment stays.
    const name = leaf(page, 'author.name').locator('.pp-value-cell input');
    await name.fill('Augusta Ada King');
    await name.press('Enter');
    let expected = NOTE.replace('name: Ada Lovelace   # full name', 'name: Augusta Ada King   # full name');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(expected);

    // Rename a nested key in place.
    const born = leaf(page, 'author.born').locator('input.pp-name');
    await born.fill('year');
    await born.press('Enter');
    expected = expected.replace('  born: 1815', '  year: 1815');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(expected);

    // Reorder list items: the second step moves up with its keys.
    await groupMenu(page, 'review.steps.1', 'Move up');
    expected = expected.replace('    - title: Draft\n      done: true\n    - title: Edit\n      done: false', '    - title: Edit\n      done: false\n    - title: Draft\n      done: true');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(expected);

    // Remove a whole group.
    await groupMenu(page, 'author.links', 'Remove');
    expected = expected.replace('  links:\n    site: "https://example.org/ada"\n', '');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(expected);

    // Add a key inside a group.
    await groupMenu(page, 'review', 'Add property');
    const draft = group(page, 'review').locator('input[placeholder="Property name"]');
    await draft.fill('owner');
    await draft.press('Enter');
    await expect.poll(() => read(page, 'People/Engines.md')).toContain('    - title: Draft\n      done: true\n  owner:');
    expect((await read(page, 'People/Engines.md')).replace(/\n  owner:[^\n]*/, '')).toBe(expected);
  });

  test('a scalar converts to a group and back, and collapsed groups stay collapsed', async ({ app: page }) => {
    await open(page, 'People/Engines.md');
    await expect(leaf(page, 'title')).toBeVisible({ timeout: 10_000 });
    await rowMenu(page, 'title', 'Convert to group');
    await expect(group(page, 'title')).toBeVisible();
    await expect.poll(() => read(page, 'People/Engines.md')).toMatch(/^title: \{\}/m);
    await groupMenu(page, 'title', 'Convert to text');
    await page.locator('.dialog-actions button', { hasText: 'Convert' }).click();
    await expect(leaf(page, 'title')).toBeVisible();
    const after = await read(page, 'People/Engines.md');
    expect(after.replace(/^title: .*$/m, 'title: Engines   # hand written')).toBe(NOTE);

    // Collapse a group, open another note and come back: it is still collapsed.
    await group(page, 'author').locator('> .pp-group-head .pp-group-toggle').click();
    await expect(group(page, 'author').locator('> .pp-group-body')).toHaveCount(0);
    await open(page, 'People/Compilers.md');
    await expect(group(page, 'author').locator('> .pp-group-body')).toBeVisible({ timeout: 10_000 });
    await open(page, 'People/Engines.md');
    await expect(group(page, 'author')).toBeVisible({ timeout: 10_000 });
    await expect(group(page, 'author').locator('> .pp-group-body')).toHaveCount(0);
    await expect(group(page, 'review').locator('> .pp-group-body')).toBeVisible();

    // The collapsed state is saved with the settings, so it survives a reload.
    await page.waitForTimeout(700);
    await page.reload();
    await page.waitForSelector('.ws-root', { timeout: 30_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await page.evaluate(() => window.__tessera!.metadata.ready);
    await open(page, 'People/Engines.md');
    await expect(group(page, 'review').locator('> .pp-group-body')).toBeVisible({ timeout: 10_000 });
    await expect(group(page, 'author').locator('> .pp-group-body')).toHaveCount(0);
  });

  test('the file pane edits nested values and the all-properties pane lists nested paths', async ({ app: page }) => {
    await open(page, 'People/Engines.md');
    await reveal(page, 'file-properties');
    const pane = page.locator('.pr-nested-row .pp-group[data-path="review"]').first();
    await expect(pane).toBeVisible({ timeout: 10_000 });
    const status = page.locator('.pr-nested-row .pp-row', { has: page.locator('[aria-label="Property type for review.status"]') }).locator('.pp-value-cell input');
    await status.fill('closed');
    await status.press('Enter');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(NOTE.replace('  status: open', '  status: closed'));

    await reveal(page, 'all-properties');
    const nested = page.locator('.pr-all-row.is-nested', { has: page.locator('.pr-all-name', { hasText: /^name$/ }) }).first();
    await expect(nested).toBeVisible({ timeout: 10_000 });
    await expect(nested).toHaveAttribute('title', 'author.name');
    await expect(nested.locator('.ps-count')).toHaveText('2');
    await page.locator('.ps-filter-input').fill('review.st');
    await expect(page.locator('.pr-all-row .pr-all-name', { hasText: 'review.status' })).toBeVisible();
  });

  test('a database shows and edits nested columns', async ({ app: page }) => {
    await open(page, 'People/People.base');
    const row = (n: string) => page.locator(`.db-tbody .db-tr[data-path="People/${n}.md"]`);
    const cell = (n: string, col: string) => row(n).locator(`.db-td[data-col$="${col}"]`);
    await expect(page.locator('.db-tbody .db-tr')).toHaveCount(2, { timeout: 20_000 });
    await expect(cell('Engines', 'author.name')).toContainText('Ada Lovelace');
    await expect(cell('Compilers', 'author.born')).toContainText('1906');
    await expect(cell('Engines', 'review.status')).toContainText('open');

    for (const scheme of ['light', 'dark'] as const) {
      await setTheme(page, scheme);
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/r7_database_nested_${scheme}.png` });
    }
    await setTheme(page, 'light');

    await cell('Engines', 'author.born').click();
    await page.keyboard.type('1816');
    await page.keyboard.press('Enter');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(NOTE.replace('  born: 1815', '  born: 1816'));

    await cell('Engines', 'author.name').dblclick();
    await page.locator('.bs-editor').fill('Ada King');
    await page.locator('.bs-editor').press('Enter');
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(NOTE.replace('  born: 1815', '  born: 1816').replace('name: Ada Lovelace   # full name', 'name: Ada King   # full name'));
  });

  test('the all-properties pane renames a nested key across the vault, with undo', async ({ app: page }) => {
    await reveal(page, 'all-properties');
    const nestedRow = (path: string) => page.locator(`.pr-all-row.is-nested[title="${path}"]`).first();
    const menuItems = () => page.locator('.menu-item').allTextContents();

    // List items cannot be renamed and groups have no type of their own.
    await nestedRow('review.steps.0').click({ button: 'right' });
    expect((await menuItems()).join('|')).not.toContain('Rename property');
    await page.keyboard.press('Escape');
    await nestedRow('author.links').click({ button: 'right' });
    expect((await menuItems()).join('|')).not.toContain('Change type');
    await page.keyboard.press('Escape');

    await nestedRow('author.born').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: 'Rename property...' }).click();
    await page.locator('.dialog-input').fill('year');
    await page.locator('.dialog-input').press('Enter');
    await expect(page.locator('[data-testid=bulk-summary]')).toHaveText(/2 notes and 2 properties will change/, { timeout: 10_000 });
    await page.locator('[data-testid=bulk-apply]').click();
    // The bulk rename and its undo write one note at a time, so each note is polled.
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(NOTE.replace('  born: 1815', '  year: 1815'));
    await expect.poll(() => read(page, 'People/Compilers.md')).toBe(OTHER.replace('  born: 1906', '  year: 1906'));
    await expect(nestedRow('author.year')).toBeVisible({ timeout: 10_000 });
    await page.locator('[data-testid=bulk-undo-toast] .bw-toast-action').click();
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(NOTE);
    await expect.poll(() => read(page, 'People/Compilers.md')).toBe(OTHER);
  });

  test('a type change on a nested key is stored per path', async ({ app: page }) => {
    await open(page, 'People/Engines.md');
    await expect(leaf(page, 'author.born').locator('input[type=number]')).toBeVisible({ timeout: 10_000 });
    await leaf(page, 'author.born').getByRole('button', { name: 'Property type for author.born' }).click();
    await page.locator('.menu-item', { hasText: 'Property type' }).hover();
    await page.locator('.menu-item', { hasText: /^Text$/ }).click();
    await expect(leaf(page, 'author.born').locator('input[type=number]')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const fs = window.__tessera!.fs;
          if (!(await fs.stat('.tessera/types.json'))) return null;
          // The file can be read between truncation and the end of the write.
          try {
            return JSON.parse(await fs.readText('.tessera/types.json')).types ?? null;
          } catch {
            return null;
          }
        }),
      )
      .toMatchObject({ 'author.born': 'text' });
    // The value converts to text, and only its line changes.
    await expect.poll(() => read(page, 'People/Engines.md')).toBe(NOTE.replace('  born: 1815', '  born: "1815"'));
  });

  test('a group with 1,000 keys renders in pages and edits one line', async ({ app: page }) => {
    const keys = Array.from({ length: 1000 }, (_, i) => `  k${String(i).padStart(4, '0')}: ${i}`);
    const big = `---\nbig:\n${keys.join('\n')}\n---\n# Big\n`;
    await seed(page, { 'People/Big.md': big });
    const t0 = Date.now();
    await open(page, 'People/Big.md');
    const rows = group(page, 'big').locator('> .pp-group-body > .pp-row');
    await expect(rows).toHaveCount(200, { timeout: 10_000 });
    const openMs = Date.now() - t0;
    const more = group(page, 'big').locator('> .pp-group-body > .pp-group-more');
    await expect(more).toHaveText('Show 200 more of 800');
    const t1 = Date.now();
    const v = leaf(page, 'big.k0005').locator('.pp-value-cell input');
    await v.fill('42');
    await v.press('Enter');
    await page.evaluate(async () => {
      const end = performance.now() + 10_000;
      while (!(await window.__tessera!.vault.read('People/Big.md')).includes('k0005: 42') && performance.now() < end) await new Promise((r) => setTimeout(r, 16));
    });
    const editMs = Date.now() - t1;
    expect(await read(page, 'People/Big.md')).toBe(big.replace('  k0005: 5\n', '  k0005: 42\n'));
    await more.click();
    await expect(rows).toHaveCount(400);
    console.log(`1,000-key group: first 200 rows in ${openMs} ms; one edit saved in ${editMs} ms`);
    expect(openMs).toBeLessThan(3000);
  });
});
