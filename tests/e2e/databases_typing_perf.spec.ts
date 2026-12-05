import { expect, test } from './harness';
import { boot, openFile } from './databases_helpers';
import { budgetMs } from '../timingBudget';

test('database typing stays responsive with 10,000 notes @perf', async ({ app: page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    for (let i = 0; i < 10_000; i += 250) await Promise.all(Array.from({ length: 250 }, (_, j) => {
      const n = i + j;
      return app.vault.create(`Typing fixture/Note ${String(n).padStart(5, '0')}.md`, `---\nobservation: Sample ${n}\n---\nInvented note.\n`);
    }));
    await app.vault.create('Typing fixture.base', 'filters: file.inFolder("Typing fixture")\nviews:\n  - type: table\n    name: Table\n    order: [file.name, observation]\n');
    await app.metadata.ready;
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
  });
  await openFile(page, 'Typing fixture.base');
  await expect(page.locator('.db-scroll')).toHaveAttribute('aria-rowcount', '10000');
  await page.locator('.db-header').getByRole('button', { name: 'Search', exact: true }).click();
  const measure = async (selector: string) => page.locator(selector).evaluate(async (el) => {
    const input = el as HTMLInputElement;
    const durations: number[] = [];
    for (let i = 0; i < 60; i++) {
      const start = performance.now();
      input.value = `Note ${i % 10}`;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(i % 10), inputType: 'insertText' }));
      await new Promise(requestAnimationFrame);
      durations.push(performance.now() - start);
    }
    durations.sort((a, b) => a - b);
    return { median: durations[30], p95: durations[57] };
  });
  const search = await measure('input[aria-label="Search this database"]');
  await page.getByRole('searchbox', { name: 'Search this database' }).press('Escape');
  await expect(page.locator('.db-scroll')).toHaveAttribute('aria-rowcount', '10000');
  await page.locator('.db-tbody .db-tr').first().locator('[data-col="observation"]').dblclick();
  const edit = await measure('.bs-editor');
  await page.locator('.bs-editor').press('Escape');
  console.log(`database 10k typing: search ${JSON.stringify(search)} ms; cell ${JSON.stringify(edit)} ms`);
  expect(search.p95).toBeLessThan(budgetMs(34));
  expect(edit.p95).toBeLessThan(budgetMs(34));
});
