import { expect, test } from './harness';
import { boot } from './skin_acceptance_support';

test('keeps open editors and disk changes in sync after moving and renaming a note', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Drafts/Survey.md', 'Original text\n\n[Target](../Target.md)\n');
    await app.vault.create('Target.md', 'Invented destination');
    await app.workspace.openFile('Drafts/Survey.md', { state: { mode: 'source' } });
  });
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue())).toContain('Original text');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    const editor = app.workspace.activeEditor()!;
    editor.cm.dispatch({ changes: { from: 0, to: 8, insert: 'Edited' } });
    await app.files.rename('Drafts/Survey.md', 'Survey.md');
  });
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.path)).toBe('Survey.md');
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue())).toBe('Edited text\n\n[Target](../Target.md)\n');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.workspace.activeEditor()!.save!();
    await app.files.rename('Survey.md', 'Renamed survey.md');
    await app.vault.modify('Renamed survey.md', 'External text\n\n[Target](Target.md)\n');
  });
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue())).toBe('External text\n\n[Target](Target.md)\n');
  await page.keyboard.type('Added ');
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue())).toContain('Added ');
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.save!());
  expect(await page.evaluate(() => window.__tessera!.vault.read('Renamed survey.md'))).toContain('Added ');
});
