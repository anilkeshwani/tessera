import { boot, expect, reveal, seed, test } from './panes_harness';

const today = new Date();
const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TODAY = key(today);
const LATE = key(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3));

const FILES = {
  'Tasks/Errands.md': `# Errands\n\n- [ ] Pay rent \u{1F4C5} ${LATE}\n- [ ] Buy milk [due:: ${TODAY}]\n- [ ] Call home\n- [x] Old task\n\n\`\`\`\n- [ ] not a task\n\`\`\`\n`,
};

async function text(page: import('@playwright/test').Page, path: string): Promise<string> {
  return page.evaluate((p) => window.__tessera!.vault.read(p), path);
}

test.describe('tasks pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('buckets tasks, toggles one and sets a due date', async ({ app: page }) => {
    await boot(page);
    await seed(page, FILES);
    await reveal(page, 'tasks');
    const pane = page.locator('.tasks-pane');
    // The demo vault has its own tasks; the filter keeps only this file's.
    await pane.locator('input[type=text], input[type=search]').first().fill('Tasks/Errands');
    await expect(pane.locator('.ps-section-title', { hasText: 'Overdue' })).toBeVisible({ timeout: 10_000 });
    await expect(pane.locator('.ps-section-head', { hasText: 'Today' })).toContainText('1');
    await expect(pane.locator('.ps-section-head', { hasText: 'Done' })).toContainText('1');
    await pane.locator('.ps-section-head', { hasText: 'Done' }).locator('button').click();
    await expect(pane.locator('.tasks-row', { hasText: 'Old task' })).toBeVisible();
    await pane.locator('.ps-section-head', { hasText: 'Done' }).locator('button').click();
    await expect(pane.locator('.tasks-row', { hasText: 'Old task' })).toHaveCount(0);
    await expect(pane.locator('.tasks-row', { hasText: 'not a task' })).toHaveCount(0);

    await pane.locator('.tasks-row', { hasText: 'Pay rent' }).locator('.tasks-check').check();
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain('- [x] Pay rent');
    await expect(pane.locator('.ps-section-head', { hasText: 'Done' })).toContainText('2', { timeout: 10_000 });

    await pane.locator('.tasks-row', { hasText: 'Call home' }).locator('.tasks-due').click();
    await page.locator('.pp-datepicker .pp-date-input').fill(TODAY);
    await page.locator('.pp-datepicker .pp-date-input').press('Enter');
    await expect.poll(() => text(page, 'Tasks/Errands.md')).toContain(`- [ ] Call home \u{1F4C5} ${TODAY}`);
    await expect(pane.locator('.ps-section-head', { hasText: 'Today' })).toContainText('2', { timeout: 10_000 });

    await pane.locator('.tasks-text', { hasText: 'Buy milk' }).click();
    await expect(page.locator('.cm-content').first()).toContainText('Buy milk');
  });
});
