import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, test } from './panes_harness';

const key = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const TODAY = key(0);
const LATE = key(-3);
const SOON = key(4);

const FILES = {
  'Tasks/Errands.md': `# Errands\n\n- [ ] Pay rent \u{1F4C5} ${LATE}\n- [ ] Buy milk [due:: ${TODAY}]\n- [ ] Call home\n- [ ] Water plants \u{1F501} every week \u{1F4C5} ${TODAY}\n- [ ] Plan trip \u{1F4C5} ${SOON}\n  - [x] Pick a date\n  - [ ] Book train\n- [x] Old task\n\n\`\`\`\n- [ ] not a task\n\`\`\`\n`,
};

async function text(page: Page, path: string): Promise<string> {
  return page.evaluate((p) => window.__tessera!.vault.read(p), path);
}

async function openPane(page: Page): Promise<import('@playwright/test').Locator> {
  await boot(page);
  await seed(page, FILES);
  await reveal(page, 'tasks');
  const pane = page.locator('.tk-pane');
  // The demo vault has tasks of its own; the filter keeps only this note's.
  await pane.getByPlaceholder('Filter tasks').fill('Errands');
  return pane;
}

test.describe('tasks pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('views count, toggle, reschedule and repeat', async ({ app: page }) => {
    const pane = await openPane(page);
    await pane.locator('.tk-view[data-view=today]').click();
    await expect(pane.locator('.tk-row', { hasText: 'Buy milk' })).toBeVisible({ timeout: 10_000 });
    await expect(pane.locator('.tk-row', { hasText: 'Pay rent' })).toBeVisible();
    await expect(pane.locator('.tk-row', { hasText: 'not a task' })).toHaveCount(0);
    await expect(pane.locator('.tk-row', { hasText: 'Old task' })).toHaveCount(0);

    await pane.locator('.tk-view[data-view=nodate]').click();
    await expect(pane.locator('.tk-row', { hasText: 'Call home' })).toBeVisible();
    await pane.locator('.tk-row', { hasText: 'Call home' }).locator('.tk-when').click();
    await page.locator('.tk-date-pop .tk-phrase').fill('tomorrow');
    await page.locator('.tk-date-pop .tk-phrase').press('Enter');
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Call home \u{1F4C5} ${key(1)}`);

    await pane.locator('.tk-view[data-view=upcoming]').click();
    const plan = pane.locator('.tk-row', { hasText: 'Plan trip' });
    await expect(plan.locator('.tk-kids')).toHaveText('1/2');

    // A repeating task completed from the pane writes its next occurrence above and stamps the done date.
    await pane.locator('.tk-view[data-view=today]').click();
    await pane.locator('.tk-row', { hasText: 'Water plants' }).locator('.tk-check').click();
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Water plants \u{1F501} every week \u{1F4C5} ${key(7)}\n- [x] Water plants \u{1F501} every week \u{1F4C5} ${TODAY} ✅ ${TODAY}`);

    // Keys: move to Pay rent, t sets it to today.
    const list = pane.locator('.tk-list');
    await pane.locator('.tk-row', { hasText: 'Pay rent' }).locator('.tk-title').click({ modifiers: ['Shift'] });
    await list.focus();
    await page.keyboard.press('t');
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Pay rent \u{1F4C5} ${TODAY}`);
  });

  test('editor checkbox, chips and suggestions', async ({ app: page }) => {
    await openPane(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tasks/Errands.md'));
    const cm = page.locator('.cm-content').first();
    await expect(cm).toContainText('Water plants');
    // Chips replace the fields on lines the cursor is not on.
    await expect(page.locator('.cm-line', { hasText: 'Water plants' }).locator('.tk-chip[data-kind=recurrence]')).toHaveText("Weekly");
    await page.locator('.cm-line', { hasText: 'Water plants' }).locator('.lp-task-checkbox, input[type=checkbox]').first().click();
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`✅ ${TODAY}`);
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Water plants \u{1F501} every week \u{1F4C5} ${key(7)}`);
    // One undo removes both the stamp and the next occurrence.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Water plants \u{1F501} every week \u{1F4C5} ${TODAY}\n`);

    await page.locator('.cm-line', { hasText: 'Call home' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' @tomor');
    await expect(page.locator('.tk-suggest .tk-suggest-item').first()).toContainText('Tomorrow');
    await page.keyboard.press('Enter');
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Call home \u{1F4C5} ${key(1)}\n`);
  });

  test('tasks block lists matching tasks', async ({ app: page }) => {
    await boot(page);
    await seed(page, { ...FILES, 'Tasks/Board.md': '# Board\n\n```tasks\nnot done\npath includes Errands\ngroup by due\nbogus line\n```\n' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tasks/Board.md'));
    const block = page.locator('.tk-block').first();
    await expect(block.locator('.tk-row', { hasText: 'Buy milk' })).toBeVisible({ timeout: 10_000 });
    await expect(block.locator('.tk-row', { hasText: 'Old task' })).toHaveCount(0);
    await expect(block.locator('.tk-block-errors')).toContainText('bogus line');
    await block.locator('.tk-row', { hasText: 'Buy milk' }).locator('.tk-check').click();
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [x] Buy milk [due:: ${TODAY}] [completion:: ${TODAY}]`);
  });

  test('chips open the date picker and the checkbox menu opens statuses', async ({ app: page }) => {
    await openPane(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tasks/Errands.md', { state: { mode: 'live' } }));
    const chip = page.locator('.cm-line', { hasText: 'Pay rent' }).locator('.tk-chip[data-kind=due]');
    await chip.click();
    await expect(page.locator('.tk-date-pop')).toBeVisible();
    await page.locator('.tk-date-pop .tk-phrase').fill('tomorrow');
    await page.locator('.tk-date-pop .tk-phrase').press('Enter');
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Pay rent \u{1F4C5} ${key(1)}`);
    await page.locator('.cm-line', { hasText: 'Call home' }).locator('.lp-task-checkbox, input[type=checkbox]').first().click({ button: 'right' });
    await expect(page.locator('.tk-status-pop')).toBeVisible();
    await page.locator('.tk-status-pop .tk-status-item', { hasText: 'In progress' }).click();
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain('- [/] Call home');
  });

  test('a note opened in reading view completes a repeating task', async ({ app: page }) => {
    await boot(page);
    await seed(page, FILES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tasks/Errands.md', { state: { mode: 'reading' } }));
    await page.locator('.md-reading .task-list-item', { hasText: 'Water plants' }).first().locator('input').click();
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Water plants \u{1F501} every week \u{1F4C5} ${key(7)}\n- [x] Water plants \u{1F501} every week \u{1F4C5} ${TODAY} \u2705 ${TODAY}`);
  });
});
