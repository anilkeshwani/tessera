import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';

test('opens many small tables and a large table @perf', async ({ app: page }) => {
  test.setTimeout(180_000);
  await boot(page, 'light');
  const measurements = await page.evaluate(async () => {
    const app = window.__tessera!;
    for (let i = 0; i < 10_000; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => app.vault.create(`Opening samples/Entry ${i + j}.md`, `# Entry ${i + j}\n\nInvented opening sample.`)));
    await app.metadata.ready;
    await (app.metadata as typeof app.metadata & { idle(): Promise<void> }).idle();
    const table = (rows: number) => '| Label | Description |\n| --- | --- |\n' + Array.from({ length: rows }, (_, i) => `| Station ${i} | Invented observations describe the quiet inlet and its changing water level during the morning survey. |`).join('\n');
    await app.vault.create('Table opening blank.md', 'An invented empty page.');
    const result: Record<string, { median: number; max: number; cells: number }> = {};
    for (const [name, text] of [['fifty', Array.from({ length: 50 }, (_, i) => `## Survey ${i}\n\n${table(7)}`).join('\n\n')], ['large', table(2000)], ...[30, 60, 100, 200].map(n => [`rows-${n}`, table(n)])]) {
      const path = `Table opening ${name}.md`;
      await app.vault.create(path, text);
      const times: number[] = [];
      let cells = 0;
      for (let i = 0; i < 5; i++) {
        await app.workspace.openFile('Table opening blank.md');
        await new Promise(r => setTimeout(r, 100));
        const start = performance.now();
        await app.workspace.openFile(path);
        while (!document.querySelector('.lp-table-widget')) await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
        times.push(performance.now() - start);
        cells = document.querySelectorAll('.lp-cell').length;
      }
      times.sort((a, b) => a - b);
      result[name] = { median: times[2], max: times[4], cells };
    }
    return result;
  });
  console.log('TABLE OPENING', JSON.stringify(measurements));
  expect(measurements.large.cells).toBeLessThan(100);
});
