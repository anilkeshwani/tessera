import { budgetMs } from '../timingBudget';
import { expect, test } from './harness';
import { boot } from './skin_acceptance_support';

// Typing in a note with 500 tasks, every one with fields that live preview turns into chips.
const BUDGET = { median: 16, p95: 33 };

test('typing in a note with 500 tasks stays within budget', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop');
  test.setTimeout(180_000);
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    const pad = (n: number) => String(n).padStart(2, '0');
    const lines = ['# Five hundred tasks', ''];
    for (let i = 0; i < 500; i++) {
      const d = `2027-${pad((i % 12) + 1)}-${pad((i % 28) + 1)}`;
      const extra = i % 5 === 0 ? ' \u{1F501} every week' : i % 7 === 0 ? ' ⏰ 09:00' : i % 3 === 0 ? ' ⏫' : '';
      lines.push(`- [${i % 4 === 0 ? 'x' : ' '}] Survey station ${i} near the ledge${extra} \u{1F4C5} ${d}`);
    }
    await app.vault.create('Five hundred tasks.md', lines.join('\n') + '\n');
    await app.workspace.openFile('Five hundred tasks.md', { state: { mode: 'live' } });
    await app.metadata.ready;
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
  });
  await expect(page.locator('.tk-chip').first()).toBeVisible({ timeout: 20_000 });

  const results: Record<string, { median: number; p95: number }> = {};
  for (const where of ['task line', 'after trigger']) {
    const timing = await page.evaluate(async (where) => {
      const view = window.__tessera!.workspace.activeEditor()!.cm;
      const line = view.state.doc.line(250);
      view.dispatch({ selection: { anchor: line.from + line.text.indexOf(' near') }, scrollIntoView: true });
      if (where === 'after trigger') view.dispatch(view.state.replaceSelection(' @'), { userEvent: 'input.type' });
      view.focus();
      await new Promise((r) => setTimeout(r, 500));
      const total: number[] = [];
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        view.dispatch(view.state.replaceSelection(where === 'after trigger' ? 'xyzt'[i % 4] : 'x'), { userEvent: 'input.type' });
        (view as unknown as { measure(): void }).measure();
        void view.dom.offsetHeight;
        total.push(performance.now() - start);
        await new Promise((r) => setTimeout(r, 50));
      }
      const sorted = [...total].sort((a, b) => a - b);
      return { median: sorted[20], p95: sorted[38] };
    }, where);
    results[where] = timing;
  }
  console.log('TASKS_TYPING ' + JSON.stringify(results));
  for (const r of Object.values(results)) {
    expect(r.median).toBeLessThan(budgetMs(BUDGET.median));
    expect(r.p95).toBeLessThan(budgetMs(BUDGET.p95));
  }
});
