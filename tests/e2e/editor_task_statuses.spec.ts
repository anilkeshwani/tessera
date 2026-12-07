import { boot, expect, seed, test } from './panes_harness';

const NOTE = '# Statuses\n\n- [ ] open\n- [x] done\n- [?] question\n- [-] cancelled\n- [>] deferred\n- [!] urgent\n- [/] half\n- [ ] parent\n  - [x] finished child\n\nEnd.\n';

for (const mode of ['live', 'visual']) test(`custom task statuses render as checkboxes in ${mode} mode`, async ({ app: page }) => {
  await boot(page);
  await seed(page, { 'Statuses.md': NOTE });
  await page.evaluate((m) => window.__tessera!.workspace.openFile('Statuses.md', { state: { mode: m } }), mode);
  const boxes = page.locator('.cm-content .lp-task-checkbox');
  await expect(boxes).toHaveCount(9);
  expect(await boxes.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).dataset.task))).toEqual([' ', 'x', '?', '-', '>', '!', '/', ' ', 'x']);
  await expect(page.locator('.cm-content')).not.toContainText('[?]');
  // The indentation of a completed subtask must not carry the strike-through.
  await expect(page.locator('.cm-line.lp-task[data-task="x"] .lp-task-indent')).toHaveCSS('display', 'inline-block');
  await boxes.nth(2).click();
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue())).toContain('- [ ] question');
});
