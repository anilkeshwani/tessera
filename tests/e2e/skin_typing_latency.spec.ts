import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openMainNote, settle } from './skin_acceptance_support';

/*
 * Typing latency in a 10,000-line note with the default theme and with each skin applied (all of its
 * layout options on), measured the way editor_live_preview.spec.ts "typing latency in a 10,000-line
 * note" does: dispatch one typed character, force measure and layout, time it. Three runs per theme,
 * alternating order. Asserts only that a skin's median is within 2x the default's.
 */

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
test.skip(({ isMobile }) => !!isMobile, 'desktop layouts');

const THEMES = [
  { label: 'default', key: '' },
  { label: 'editorial', key: 'builtin:editorial' },
  { label: 'instrument', key: 'builtin:instrument' },
  { label: 'mosaic', key: 'builtin:mosaic' },
] as const;

const BIG = 'Fieldwork/Ten thousand line survey log.md';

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
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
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

  const runs: Record<string, { median: number; p90: number }[]> = Object.fromEntries(THEMES.map((t) => [t.label, []]));
  const orders = [THEMES, [...THEMES].reverse(), THEMES];
  for (const order of orders) {
    for (const t of order) {
      await page.evaluate((k) => window.__tessera!.settings.set('appearance', 'themeName', k), t.key);
      await settle(page);
      await page.waitForTimeout(300);
      runs[t.label].push(await measure(page));
    }
  }

  const f = (n: number) => n.toFixed(2);
  const rows = THEMES.map((t) => {
    const r = runs[t.label];
    return { label: t.label, med: median(r.map((x) => x.median)), p90: median(r.map((x) => x.p90)), r };
  });
  const table = [
    'theme       median ms (3 runs)            p90 ms (3 runs)               median of medians / p90',
    ...rows.map((x) => `${x.label.padEnd(11)} ${x.r.map((y) => f(y.median)).join(' ').padEnd(29)} ${x.r.map((y) => f(y.p90)).join(' ').padEnd(29)} ${f(x.med)} / ${f(x.p90)}`),
  ].join('\n');
  console.log(`LATENCY TABLE\n${table}`);
  await test.info().attach('typing-latency', { body: table, contentType: 'text/plain' });
  const base = rows[0].med;
  for (const x of rows.slice(1)) expect(x.med, `${x.label} median ${f(x.med)} ms vs default ${f(base)} ms`).toBeLessThanOrEqual(base * 2);
});
