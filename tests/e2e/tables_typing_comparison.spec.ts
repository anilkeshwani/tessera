import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';

test('compares table typing on a synthetic 10,000-note vault @perf', async ({ app: page }) => {
  test.skip(test.info().project.name === 'mobile', 'Desktop typing comparison.');
  test.setTimeout(300_000);
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    for (let i = 0; i < 10_000; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => app.vault.create(`Synthetic/Entry ${i + j}.md`, `# Entry ${i + j}\n\nInvented sample ${i + j}.`)));
    const header = Array.from({ length: 20 }, (_, c) => `Column ${c}`).join(' | ');
    const rows = Array.from({ length: 500 }, (_, r) => '| ' + Array.from({ length: 20 }, (_, c) => `R${r} C${c}`).join(' | ') + ' |');
    await app.vault.create('Table timing.md', 'Near the table.\n\n| ' + header + ' |\n| ' + Array(20).fill('---').join(' | ') + ' |\n' + rows.join('\n') + '\n\nAfter the table.');
    await app.metadata.ready;
    await (app.metadata as typeof app.metadata & { idle(): Promise<void> }).idle();
    await app.workspace.openFile('Table timing.md');
  });
  await expect(page.locator('.lp-table-widget')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  const near = await page.evaluate(async () => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    view.dispatch({ selection: { anchor: 2 } });
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const t = performance.now(); view.dispatch(view.state.replaceSelection('x'), { userEvent: 'input.type' });
      (view as unknown as { measure(): void }).measure(); void view.dom.offsetHeight; times.push(performance.now() - t);
      if (i % 10 === 9) await new Promise(r => setTimeout(r, 30));
    }
    times.sort((a, b) => a - b); return { median: times[30], p90: times[54], max: times[59] };
  });
  const cell = page.locator('.lp-cell[data-row="0"][data-col="0"]');
  await cell.click();
  await expect(cell.locator('.cm-content')).toBeFocused();
  await page.waitForTimeout(200);
  const inside = await cell.evaluate(async el => {
    const main = window.__tessera!.workspace.activeEditor()!.cm;
    const nested = (main.constructor as unknown as { findFromDOM(el: HTMLElement): typeof main }).findFromDOM(el.querySelector<HTMLElement>('.cm-content')!);
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const t = performance.now();
      nested.dispatch(nested.state.replaceSelection('x'), { userEvent: 'input.type' });
      (main as unknown as { measure(): void }).measure(); void main.dom.offsetHeight; times.push(performance.now() - t);
      if (i % 10 === 9) await new Promise(r => setTimeout(r, 30));
    }
    times.sort((a, b) => a - b); return { median: times[30], p90: times[54], max: times[59] };
  });
  console.log('TABLE TIMING', JSON.stringify({ near, inside, cells: await page.locator('.lp-cell').count() }));
  expect(await page.locator('.lp-cell').count()).toBe(320);
  const text = await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue());
  expect(text).toContain('Ne' + 'x'.repeat(60) + 'ar the table.');
  expect(text).toContain('R0 C0' + 'x'.repeat(60));
});
