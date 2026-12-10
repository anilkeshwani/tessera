import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openMainNote, settle } from './skin_acceptance_support';

/** Alternating runs reduce order bias. Explicit caret placement prevents link popovers from taking focus. */

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
test.skip(({ isMobile }) => !!isMobile, 'desktop layouts');

const THEMES = [
  { label: 'default', key: '' },
  { label: 'editorial', key: 'builtin:editorial' },
  { label: 'instrument', key: 'builtin:instrument' },
  { label: 'mosaic', key: 'builtin:mosaic' },
] as const;

const BIG = 'Fieldwork/Ten thousand line survey log.md';
const MODES: ('live' | 'visual')[] = process.env.TESSERA_EDITOR_MODE === 'compare' ? ['live', 'visual'] : [process.env.TESSERA_EDITOR_MODE === 'visual' ? 'visual' : 'live'];

function bigNote(): string {
  const lines: string[] = ['---', 'tags: [tide-pool]', 'site: Lantern Shoal', '---'];
  for (let i = 0; i < 10_000; i++) {
    if (i % 40 === 0) lines.push(`## Section ${i / 40}`);
    else if (i % 4 === 0) lines.push('');
    else if (i % 7 === 0) lines.push(`- item ${i} with **bold** and [[Glass basin field journal]] and #tag${i % 5}`);
    else lines.push(`Line ${i} has some *emphasis*, \`code\` and a [link](https://example.com/${i}) to read.${i === 9_990 ? '[^end]' : ''}`);
  }
  lines.push('', '[^end]: The last survey line carries a footnote so the margin column has work to do.', '');
  return lines.join('\n');
}

async function measure(page: Page): Promise<{ median: number; p90: number }> {
  await page.evaluate((length) => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    view.dispatch({ changes: view.state.doc.length > length ? { from: length, to: view.state.doc.length } : undefined, selection: { anchor: length }, scrollIntoView: true });
    view.focus();
  }, bigNote().length);
  await page.waitForTimeout(500);
  return page.evaluate(async () => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      view.dispatch(view.state.replaceSelection(i % 10 === 9 ? ' ' : 'x'), { userEvent: 'input.type' });
      (view as unknown as { measure(): void }).measure();
      (view as unknown as { observer: { flush(): void } }).observer?.flush?.();
      void view.dom.offsetHeight;
      times.push(performance.now() - t0);
      if (i % 10 === 9) await new Promise((r) => setTimeout(r, 30));
    }
    times.sort((a, b) => a - b);
    return { median: times[30], p90: times[54] };
  });
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

test('typing latency per skin in a 10,000-line note', async ({ app: page }) => {
  test.setTimeout(300_000);
  await boot(page, 'light');
  await page.evaluate(async ([p, text]) => {
    await window.__tessera!.vault.create(p, text);
  }, [BIG, bigNote()] as const);
  await openMainNote(page, 'live', BIG);
  await expect(page.locator('.cm-content')).toBeVisible();

  const runs: Record<string, { median: number; p90: number }[]> = Object.fromEntries(MODES.flatMap((mode) => THEMES.map((t) => [`${mode}:${t.label}`, []])));
  const orders = [THEMES, [...THEMES].reverse(), THEMES];
  for (const [round, order] of orders.entries()) {
    for (const t of order) {
      await page.evaluate((k) => window.__tessera!.settings.set('appearance', 'themeName', k), t.key);
      await settle(page);
      await page.waitForTimeout(300);
      for (const mode of round % 2 ? [...MODES].reverse() : MODES) {
        await page.evaluate((mode) => window.__tessera!.workspace.activeLeaf()!.patchState({ mode }), mode);
        if (mode === 'visual') await expect(page.locator('.is-visual-mode')).toHaveAttribute('data-visual-ready', 'true');
        runs[`${mode}:${t.label}`].push(await measure(page));
      }
    }
  }

  const f = (n: number) => n.toFixed(2);
  const rows = MODES.flatMap((mode) => THEMES.map((t) => {
    const r = runs[`${mode}:${t.label}`];
    return { mode, label: t.label, med: median(r.map((x) => x.median)), best: Math.min(...r.map((x) => x.median)), p90: median(r.map((x) => x.p90)), r };
  }));
  const table = [
    'theme       median ms (3 runs)            p90 ms (3 runs)               median of medians / p90',
    ...rows.map((x) => `${x.mode}:${x.label}`.padEnd(18) + ` ${x.r.map((y) => f(y.median)).join(' ').padEnd(29)} ${x.r.map((y) => f(y.p90)).join(' ').padEnd(29)} ${f(x.med)} / ${f(x.p90)}`),
  ].join('\n');
  console.log(`LATENCY TABLE (${MODES.join(', ')})\n${table}`);
  await test.info().attach('typing-latency', { body: table, contentType: 'text/plain' });
  for (const mode of MODES) {
    // On CI, best run against best run: load from the other workers only adds time, while a skin
    // that doubles the cost of a keystroke does so in every run.
    const stat = process.env.CI ? 'best' : 'med';
    const base = rows.find((x) => x.mode === mode && x.label === 'default')![stat];
    for (const x of rows.filter((x) => x.mode === mode)) expect(x[stat], `${mode}:${x.label} ${stat} median ${f(x[stat])} ms vs default ${f(base)} ms`).toBeLessThanOrEqual(base * 2);
  }
  if (MODES.length > 1) for (const theme of THEMES) {
    const deltas = runs[`visual:${theme.label}`].map((run, i) => run.median - runs[`live:${theme.label}`][i].median);
    const delta = median(deltas);
    console.log(`PAIRED ${theme.label}: ${deltas.map(f).join(' ')} ms; median ${f(delta)} ms`);
    expect(delta, `${theme.label} median paired visual overhead ${f(delta)} ms`).toBeLessThanOrEqual(0.5);
  }
});
