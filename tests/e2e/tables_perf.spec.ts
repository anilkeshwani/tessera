import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';

test('table typing on a synthetic 10,000-note vault @perf', async ({ app: page, isMobile }) => {
  test.skip(test.info().project.name === 'mobile', 'Desktop typing and mouse-wheel budget; mobile behavior is covered by table_ui_regressions.spec.ts.');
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
  const inside = await cell.evaluate(async el => {
    const main = window.__tessera!.workspace.activeEditor()!.cm;
    const nested = (main.constructor as unknown as { findFromDOM(el: HTMLElement): typeof main }).findFromDOM((el.querySelector('.cm-content') ?? el) as HTMLElement);
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const t = performance.now();
      if (el.querySelector('.cm-content')) nested.dispatch(nested.state.replaceSelection('x'), { userEvent: 'input.type' });
      else { el.textContent += 'x'; el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' })); }
      (main as unknown as { measure(): void }).measure(); void main.dom.offsetHeight; times.push(performance.now() - t);
      if (i % 10 === 9) await new Promise(r => setTimeout(r, 30));
    }
    times.sort((a, b) => a - b); return { median: times[30], p90: times[54], max: times[59] };
  });
  console.log('TABLE TIMING', JSON.stringify({ near, inside, cells: await page.locator('.lp-cell').count() }));
  expect(near.median).toBeLessThan(16.7);
  const scroller = page.locator('.lp-table-scroll');
  await scroller.hover();
  await scroller.evaluate(el => {
    el.scrollLeft = 0;
    const samples: number[] = []; let start: number | null = null;
    const wheel = (event: Event) => { start = event.timeStamp; };
    const scroll = () => {
      if (start === null) return;
      const from = start; start = null;
      requestAnimationFrame(() => samples.push(performance.now() - from));
    };
    el.addEventListener('wheel', wheel, { passive: true }); el.addEventListener('scroll', scroll, { passive: true });
    Object.assign(window, { __tableWheel: { samples, stop: () => { el.removeEventListener('wheel', wheel); el.removeEventListener('scroll', scroll); } } });
  });
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(20, 0);
    await page.waitForFunction(n => (window as unknown as { __tableWheel: { samples: number[] } }).__tableWheel.samples.length > n, i);
  }
  const wheel = await page.evaluate(() => {
    const measurement = (window as unknown as { __tableWheel: { samples: number[]; stop(): void } }).__tableWheel;
    measurement.stop(); const times = measurement.samples.sort((a, b) => a - b);
    return { median: times[15], p90: times[27], max: times[29] };
  });
  console.log('TABLE WHEEL TO FRAME', JSON.stringify(wheel));
  if (await cell.locator('.cm-content').count()) {
    // The phone profile renders at 2.6x device pixels, and cell typing p90 ranges 15.9 to 21 ms across runs there, so it gets a two-frame budget.
    expect(inside.p90).toBeLessThan(isMobile ? 33.4 : 16.7);
    expect(await page.locator('.lp-cell').count()).toBeLessThan(700);
    await page.locator('.lp-table-scroll').evaluate(el => el.scrollTop = el.scrollHeight);
    const last = page.locator('.lp-cell[data-row="499"][data-col="0"]');
    await expect(last).toBeVisible(); await last.click(); await page.keyboard.press('End'); await page.keyboard.insertText(' final');
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue())).toContain('R499 C0 final');
    await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
    const reading = page.locator('.md-reading .lp-table-scroll'); await expect(reading).toBeVisible();
    expect(await reading.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await reading.evaluate(el => el.scrollLeft = 300);
    const header = page.locator('.md-reading .lp-cell[data-row="-1"][data-col="0"]'), body = page.locator('.md-reading .lp-cell[data-row="0"][data-col="0"]');
    expect(Math.abs((await header.boundingBox())!.x - (await body.boundingBox())!.x)).toBeLessThan(2);
    await reading.hover();
    await page.locator('.md-reading').getByRole('button', { name: 'Table actions', exact: true }).click();
    // Menus are bottom sheets on phones, with no menuitem role.
    await (isMobile ? page.locator('.sheet-row').filter({ hasText: /^Keep first column visible$/ }) : page.getByRole('menuitemcheckbox', { name: 'Keep first column visible', exact: true })).click();
    expect((await body.boundingBox())!.x).toBeGreaterThanOrEqual((await reading.boundingBox())!.x);
  }
  if (isMobile) {
    test.info().annotations.push({ type: 'partial', description: 'two-pane typing check skipped: the phone shows one leaf' });
    return;
  }
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Timing pear.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'));
    await app.vault.create('Table image timing.md', '| Image | Value |\n| --- | --- |\n' + Array.from({ length: 10 }, (_, row) => `| ![Pear](Timing%20pear.svg) | value ${row} |`).join('\n'));
    await app.workspace.openFile('Table image timing.md', { state: { mode: 'live' } });
    await app.workspace.openFile('Table image timing.md', { target: 'split-right', state: { mode: 'live' } });
  });
  await expect(page.locator('.lp-table-widget')).toHaveCount(2);
  await expect(page.locator('.lp-table-widget img')).toHaveCount(20);
  const remote = page.locator('.lp-table-widget').nth(1).locator('.lp-cell[data-row="0"][data-col="1"]');
  await remote.click(); await page.waitForTimeout(1200);
  const split = await remote.evaluate(async el => {
    const app = window.__tessera!, main = app.workspace.activeEditor()!.cm;
    const nested = (main.constructor as unknown as { findFromDOM(el: HTMLElement): typeof main }).findFromDOM(el.querySelector<HTMLElement>('.cm-content')!);
    const original = app.vault.resourceUrl, times: number[] = [];
    let requests = 0; app.vault.resourceUrl = function(path) { requests++; return original.call(this, path); };
    try {
      for (let i = 0; i < 60; i++) {
        const t = performance.now(); nested.dispatch(nested.state.replaceSelection('x'), { userEvent: 'input.type' });
        for (const leaf of app.workspace.leavesForFile('Table image timing.md')) {
          const view = leaf.editor!.cm; (view as unknown as { measure(): void }).measure(); void view.dom.offsetHeight;
        }
        times.push(performance.now() - t);
        if (i % 10 === 9) await new Promise(resolve => setTimeout(resolve, 30));
      }
      times.sort((a, b) => a - b); return { median: times[30], p90: times[54], max: times[59], resourceRequests: requests };
    } finally { app.vault.resourceUrl = original; }
  });
  console.log('TABLE SPLIT TIMING', JSON.stringify(split));
  expect(split.p90).toBeLessThan(16.7); expect(split.resourceRequests).toBe(0);
});
