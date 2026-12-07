import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Measures how far text moves when the cursor enters a construct and live preview reveals its
// Markdown syntax. Each case puts the construct before the marker word MARK on its line, with NEXT
// on the line below; the spec records both words' boxes before and after the cursor moves in.

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(({}, info) => test.skip(info.project.name === 'mobile', 'desktop layout'));

const CASES: [string, string][] = [
  ['bold', 'Some **bold** text MARK'],
  ['italic', 'Some *italic* text MARK'],
  ['inline code', 'Some `code` text MARK'],
  ['wikilink', 'Some [[Other note]] text MARK'],
  ['wikilink with alias', 'Some [[Other note|alias]] text MARK'],
  ['markdown link', 'Some [label](https://example.com) text MARK'],
  ['heading', '## Heading MARK'],
  ['level 6 heading', '###### Small MARK'],
  ['highlight', 'Some ==marked== text MARK'],
  ['strikethrough', 'Some ~~struck~~ text MARK'],
  ['tag', 'Some #tagged text MARK'],
  ['footnote reference', 'Some text[^1] more MARK'],
];

const NOTE = ['Top line.', '', ...CASES.flatMap(([, line]) => [line, 'NEXT line follows', '']), '[^1]: The note.', ''].join('\n');

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(async (n) => {
    await window.__tessera!.vault.create('Shift check.md', n);
    window.__tessera!.workspace.toggleSidebar('right', false);
    await window.__tessera!.workspace.openFile('Shift check.md', { state: { mode: 'live' } });
  }, NOTE);
  await page.waitForSelector('.md-view[data-mode="live"] .cm-content');
  await page.waitForTimeout(500);
}

type Box = { x: number; y: number };

/** Moves the cursor to doc offset `pos` and returns the boxes of MARK on line `n` and NEXT below it. */
async function measure(page: Page, n: number, pos: number): Promise<{ mark: Box; next: Box }> {
  return page.evaluate(async ({ n, pos }) => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    view.focus();
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const boxOf = (lineNo: number, word: string): Box => {
      const line = view.state.doc.line(lineNo);
      const at = line.from + line.text.indexOf(word);
      const c = view.coordsAtPos(at, 1);
      if (!c) throw new Error(`no coords for ${word} on line ${lineNo}: ${line.text}`);
      return { x: c.left, y: c.top };
    };
    return { mark: boxOf(n, 'MARK'), next: boxOf(n + 1, 'NEXT') };
  }, { n, pos });
}

test('revealing syntax under the cursor keeps text in place', async ({ app: page }) => {
  await boot(page);
  const rows: { name: string; dx: number; dy: number; nextDy: number }[] = [];
  let headingAt: [number, number] = [0, 0];
  for (let i = 0; i < CASES.length; i++) {
    const [name, text] = CASES[i];
    const { lineNo, lineFrom, parked } = await page.evaluate((t) => {
      const doc = window.__tessera!.workspace.activeEditor()!.cm.state.doc;
      const line = doc.lineAt(doc.toString().indexOf(t));
      return { lineNo: line.number, lineFrom: line.from, parked: doc.line(line.number + 2).from };
    }, text);
    // Park the cursor on the blank line below, then put it one character inside the construct.
    const before = await measure(page, lineNo, parked);
    const inside = lineFrom + text.search(/[*`[=~#]/) + 2;
    const after = await measure(page, lineNo, inside);
    if (name === 'level 6 heading') headingAt = [lineNo, inside];
    rows.push({
      name,
      dx: Math.round((after.mark.x - before.mark.x) * 10) / 10,
      dy: Math.round((after.mark.y - before.mark.y) * 10) / 10,
      nextDy: Math.round((after.next.y - before.next.y) * 10) / 10,
    });
  }
  console.log('live preview shift (px)\n' + rows.map((r) => `${r.name}: dx=${r.dx} dy=${r.dy} nextDy=${r.nextDy}`).join('\n'));
  expect.soft(Math.max(...rows.filter((r) => r.name.includes('heading')).map((r) => Math.abs(r.dx))), 'heading text moves sideways').toBeLessThanOrEqual(0.5);
  // The hanging heading marks must stay inside the scroller, left of the text column.
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'readableLineLength', false));
  await page.waitForTimeout(300);
  await measure(page, ...headingAt);
  const heading = await page.evaluate(() => {
    const hang = document.querySelector('.md-view .lp-heading-hang')!.getBoundingClientRect();
    const scroller = document.querySelector('.md-view .cm-scroller')!.getBoundingClientRect();
    return { hangLeft: hang.left, hangWidth: hang.width, scrollerLeft: scroller.left };
  });
  expect(heading.hangWidth).toBeGreaterThan(0);
  expect(heading.hangLeft).toBeGreaterThanOrEqual(heading.scrollerLeft);
  for (const r of rows) {
    expect.soft(Math.abs(r.dy), `${r.name}: marker line moves vertically`).toBeLessThanOrEqual(0.5);
    expect.soft(Math.abs(r.nextDy), `${r.name}: next line moves vertically`).toBeLessThanOrEqual(0.5);
  }
});

test('fenced code inside a list item renders as a code block', async ({ app: page }) => {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  const note = 'Intro\n\n- Item one\n\n  ```js\n  const x = 1;\n  ```\n\n- Item two\n\nEnd\n';
  await page.evaluate(async (n) => {
    await window.__tessera!.vault.create('List code.md', n);
    await window.__tessera!.workspace.openFile('List code.md', { state: { mode: 'live' } });
  }, note);
  await page.waitForSelector('.md-view[data-mode="live"] .cm-content');
  await page.waitForTimeout(500);
  const codeLine = page.locator('.md-view .cm-line', { hasText: 'const x = 1;' });
  await expect(codeLine).toHaveClass(/lp-code-line/);
  await expect(codeLine.locator('.tok-keyword')).toHaveText('const');
  await expect(page.locator('.md-view .cm-line.lp-code-first')).toHaveCount(1);
  await expect(page.locator('.md-view .cm-line.lp-code-last')).toHaveCount(1);
});
