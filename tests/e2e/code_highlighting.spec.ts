import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test, expect } from './harness';
import { boot, settle } from './skin_acceptance_support';
import { fenceContexts, PYTHON_CODE } from '../unit/fixtures/code_fences';
import { colorDifference, contrast, DISTINCT_SYNTAX_COLORS, SYNTAX_COLORS } from '../codeSyntaxColors';
import { artifactName } from './artifact_name';
import { budgetMs } from '../timingBudget';

const PATH = 'Fieldwork/Code colors.md';
const MODES = ['live', 'reading', 'visual'] as const;
const SAMPLE = '# Code colors\n\n' + [
  `\`\`\`python\n${PYTHON_CODE}\n\`\`\``,
  `\`\`\`python3\n${PYTHON_CODE}\n\`\`\``,
  `\`\`\`\n${PYTHON_CODE}\n\`\`\``,
  '```\nThe tide rises in the morning.\nWe measure it twice.\n```',
  `\`\`\`text\n${PYTHON_CODE}\n\`\`\``,
].join('\n\n') + '\n\nInline `def greet(name): return name` stays plain.\n';

test.use({ viewport: { width: 1440, height: 1400 }, deviceScaleFactor: 1 });

async function start(page: Page, text = SAMPLE): Promise<void> {
  await boot(page, 'light');
  await page.evaluate(async ({ path, text }) => {
    const app = window.__tessera!;
    app.settings.set('appearance', 'showInlineTitle', false);
    await app.vault.create(path, text);
    await app.workspace.openFile(path, { state: { mode: 'live', cursor: 0, scroll: 0 } });
  }, { path: PATH, text });
  await expect(page.locator('.is-live-preview')).toBeVisible();
}

async function mode(page: Page, value: typeof MODES[number]): Promise<void> {
  await page.evaluate(value => window.__tessera!.workspace.activeLeaf()!.patchState({ mode: value, cursor: 0, scroll: 0 }), value);
  await expect(page.locator(value === 'reading' ? '.md-reading:visible' : value === 'visual' ? '.is-visual-mode' : '.is-live-preview')).toBeVisible();
  if (value === 'visual') await expect(page.locator('.is-visual-mode')).toHaveAttribute('data-visual-ready', 'true');
}

async function blocks(page: Page): Promise<{ keyword: boolean; colored: boolean; detected: boolean; language: string }[]> {
  return page.locator('.md-code-block:visible, .lp-code-first:visible').evaluateAll(elements => elements.map(block => {
    const parts: Element[] = [block];
    if (block.classList.contains('lp-code-first')) for (let next = block.nextElementSibling; next?.classList.contains('lp-code-line') && !next.classList.contains('lp-code-first'); next = next.nextElementSibling) parts.push(next);
    const tokens = parts.flatMap(part => [...part.querySelectorAll<HTMLElement>('.tok-keyword')]);
    const base = getComputedStyle(block.querySelector('code') ?? block).color;
    const label = block.querySelector('.md-code-lang, .lp-code-lang');
    return { keyword: tokens.length > 0, colored: tokens.some(token => getComputedStyle(token).color !== base), detected: label?.classList.contains('is-detected') ?? false, language: label?.textContent ?? '' };
  }));
}

for (const value of MODES) test(`${value} colors tagged and detected code and respects the setting`, async ({ app: page }) => {
  await start(page);
  await mode(page, value);
  await expect.poll(async () => (await blocks(page)).map(b => b.keyword)).toEqual([true, true, true, false, false]);
  const painted = await blocks(page);
  expect(painted.map(b => b.colored)).toEqual([true, true, true, false, false]);
  expect(painted.map(b => b.detected)).toEqual([false, false, true, false, false]);
  if (value === 'live') {
    const sizes = await page.locator('.lp-code-line').filter({ hasText: 'def greet(name):' }).evaluateAll(lines => lines.map(line => getComputedStyle(line.querySelector('.tok-keyword, .cmt-code') ?? line).fontSize));
    expect(sizes).toHaveLength(4);
    expect(new Set(sizes).size).toBe(1);
  }
  await expect(page.locator('.is-detected:visible')).toHaveAttribute('title', 'Detected language');
  expect(await page.evaluate(path => window.__tessera!.vault.read(path), PATH)).toBe(SAMPLE);
  await expect(page.locator('.lp-code .tok-keyword, p > code .tok-keyword')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.settings.set('editor', 'detectCodeLanguage', false));
  await expect.poll(async () => (await blocks(page)).map(b => b.keyword)).toEqual([true, true, false, false, false]);
  await expect(page.locator('.is-detected:visible')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.settings.set('editor', 'detectCodeLanguage', true));
  await expect.poll(async () => (await blocks(page)).map(b => b.keyword)).toEqual([true, true, true, false, false]);
});

test('exported HTML preserves code colors without the app stylesheet', async ({ app: page }, info) => {
  await start(page);
  const downloaded = page.waitForEvent('download');
  await page.evaluate(() => window.__tessera!.commands.execute('export:note-html'));
  const download = await downloaded;
  const path = info.outputPath('code-colors.html');
  await download.saveAs(path);
  const html = await readFile(path, 'utf8');
  await page.goto('about:blank');
  await page.setContent(html);
  expect((await blocks(page)).map(b => b.colored)).toEqual([true, true, true, false, false]);
});

test('settings search reaches the default-on keyboard switch', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
  await page.locator('.suggest-input').fill(',syntax highlighting');
  await expect(page.locator('.suggest-item').first()).toContainText('Detect language of untagged code blocks');
  await page.keyboard.press('Enter');
  const toggle = page.getByRole('switch', { name: 'Detect language of untagged code blocks' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-settings')).toHaveCount(0);
  await expect.poll(async () => (await blocks(page)).map(b => b.keyword)).toEqual([true, true, false, false, false]);
});

test('nested fences keep colors in every mode', async ({ app: page }) => {
  test.setTimeout(300_000);
  await start(page);
  let index = 0;
  for (const wrap of Object.values(fenceContexts)) for (const fence of ['```', '~~~', '`````']) for (const tag of ['python3', '']) {
    const text = '# Nested code\n\n' + wrap(`${fence}${tag}\n${PYTHON_CODE}\n${fence}`);
    await page.evaluate(async ({ text, path }) => {
      await window.__tessera!.vault.create(path, text);
      await window.__tessera!.workspace.openFile(path, { state: { mode: 'live', cursor: 0 } });
    }, { text, path: `Fieldwork/Nested code ${index++}.md` });
    for (const value of MODES) {
      await mode(page, value);
      await expect.poll(async () => (await blocks(page)).map(b => b.colored)).toEqual([true]);
      expect((await blocks(page))[0].detected).toBe(!tag);
    }
  }
});

for (const value of ['live', 'visual'] as const) test(`${value} waits for code inside a long callout to enter the viewport`, async ({ app: page }) => {
  const text = '# Hidden code\n\n> [!note] Long example\n>\n' + Array.from({ length: 100 }, (_, i) => `> Observation ${i}: the water stays clear.\n>\n`).join('') + fenceContexts.quote(`\`\`\`\n${PYTHON_CODE}\n\`\`\``);
  await start(page, text);
  await mode(page, value);
  const code = page.locator('.md-code-block');
  await expect(code).toHaveCount(1);
  await expect(code).not.toBeInViewport();
  await page.waitForTimeout(400);
  await expect(code.locator('.tok-keyword')).toHaveCount(0);
  await code.scrollIntoViewIfNeeded();
  await expect(code.locator('.tok-keyword').first()).toHaveText('def');
  await expect(code.locator('.md-code-lang')).toHaveText('python');
});

test('syntax colors meet contrast and separation in every skin', async ({ app: page }, info) => {
  test.setTimeout(240_000);
  await start(page);
  for (const skin of ['default', 'editorial', 'mosaic', 'instrument']) for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate(({ skin, scheme }) => {
      const settings = window.__tessera!.settings;
      settings.set('appearance', 'themeName', skin === 'default' ? '' : `builtin:${skin}`);
      settings.set('appearance', 'theme', scheme);
    }, { skin, scheme });
    await settle(page);
    const colors = await page.evaluate(tokens => {
      const probe = document.body.appendChild(document.createElement('span'));
      const result: Record<string, string> = {};
      for (const token of ['code-bg', ...tokens.map(name => `syntax-${name}`)]) {
        probe.style.color = `var(--${token})`;
        result[token] = getComputedStyle(probe).color;
      }
      probe.remove();
      return result;
    }, SYNTAX_COLORS);
    for (const token of SYNTAX_COLORS) expect(contrast(colors[`syntax-${token}`], colors['code-bg']), `${skin} ${scheme} ${token}`).toBeGreaterThanOrEqual(4.5);
    const distinct = skin === 'instrument' ? [...DISTINCT_SYNTAX_COLORS, 'type', 'property'] : DISTINCT_SYNTAX_COLORS;
    for (let i = 0; i < distinct.length; i++) for (let j = i + 1; j < distinct.length; j++) expect(colorDifference(colors[`syntax-${distinct[i]}`], colors[`syntax-${distinct[j]}`]), `${skin} ${scheme} ${distinct[i]}/${distinct[j]}`).toBeGreaterThanOrEqual(15);
    for (const value of MODES) {
      await mode(page, value);
      await expect.poll(async () => (await blocks(page)).map(b => b.colored)).toEqual([true, true, true, false, false]);
      await page.screenshot({ path: info.outputPath(artifactName(`code-${skin}-${scheme}-${value}.png`)) });
    }
  }
});

test('typing inside 300 lines of detected code keeps its language and layout', async ({ app: page }, info) => {
  const code = 'def survey():\n' + Array.from({ length: 299 }, (_, i) => `    sample_${i} = ${i}`).join('\n');
  await start(page, '# Code typing\n\n```\n' + code + '\n```');
  await expect(page.locator('.lp-code-lang.is-detected')).toHaveText('python');
  await page.evaluate(() => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    const line = view.state.doc.line(10);
    view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
    view.focus();
  });
  await page.waitForTimeout(150);
  const times = await page.evaluate(async () => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    const durations: number[] = [];
    const height = view.defaultLineHeight;
    for (let i = 0; i < 60; i++) {
      const before = performance.now();
      view.dispatch(view.state.replaceSelection('x'), { userEvent: 'input.type' });
      (view as unknown as { measure(): void }).measure();
      void view.dom.offsetHeight;
      durations.push(performance.now() - before);
      if (i % 10 === 9) await new Promise(resolve => setTimeout(resolve, 100));
    }
    durations.sort((a, b) => a - b);
    return { median: durations[30], p90: durations[54], lineHeightBefore: height, lineHeightAfter: view.defaultLineHeight };
  });
  console.log('CODE TYPING', JSON.stringify(times));
  await info.attach('code-typing-latency', { body: JSON.stringify(times), contentType: 'application/json' });
  expect(times.median).toBeLessThan(budgetMs(8));
  expect(times.lineHeightAfter).toBe(times.lineHeightBefore);
  await expect(page.locator('.cm-content .tok-keyword').first()).toHaveText('def');
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.setCursor({ line: 0, ch: 0 }));
  await expect(page.locator('.lp-code-lang.is-detected')).toHaveText('python');
});

test('prose edits leave detected code idle and preserve its colors', async ({ app: page }) => {
  await start(page, 'Ordinary words before code.\n\n```\n' + PYTHON_CODE + '\n```');
  await expect(page.locator('.lp-code-lang.is-detected')).toHaveText('python');
  await page.waitForTimeout(200);
  const scheduled = await page.evaluate(async () => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    const timeout = window.setTimeout;
    let work = 0;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 80) work++;
      return timeout(handler, delay, ...args);
    }) as typeof window.setTimeout;
    try {
      for (let i = 0; i < 20; i++) view.dispatch({ changes: { from: 8, insert: 'x' }, userEvent: 'input.type' });
      await new Promise(resolve => timeout(resolve, 120));
      return work;
    } finally { window.setTimeout = timeout; }
  });
  expect(scheduled).toBe(0);
  await expect(page.locator('.lp-code-lang.is-detected')).toHaveText('python');
  await expect(page.locator('.cm-content .tok-keyword').first()).toHaveText('def');
});

test('editing holds an ambiguous language until the evidence changes or the caret leaves', async ({ app: page }) => {
  await start(page, '# Language changes\n\n```\n' + PYTHON_CODE + '\n```');
  const label = page.locator('.lp-code-lang.is-detected');
  await expect(label).toHaveText('python');
  const replaceCode = async (code: string) => page.evaluate(code => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    const text = view.state.doc.toString();
    const from = text.indexOf('```\n') + 4, to = text.lastIndexOf('\n```');
    view.dispatch({ changes: { from, to, insert: code }, selection: { anchor: from + code.length } });
    view.focus();
  }, code);
  await replaceCode('    return name');
  await page.waitForTimeout(200);
  await expect(page.locator('.cm-content .tok-keyword')).toHaveText('return');
  await replaceCode('const answer = 42;\nconsole.log(answer);');
  await expect(page.locator('.cm-content .tok-keyword')).toHaveText('const');
  await replaceCode('return value');
  await page.waitForTimeout(200);
  await expect(page.locator('.cm-content .tok-keyword')).toHaveText('return');
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.setCursor({ line: 0, ch: 0 }));
  await expect(label).toHaveCount(0);
  await expect(page.locator('.tok-keyword')).toHaveCount(0);
});

test('blocks over 100,000 characters stay plain in every mode', async ({ app: page }) => {
  await start(page, '# Large code\n\n```\n' + PYTHON_CODE + '\n# ' + 'x'.repeat(100_000) + '\n```');
  for (const value of MODES) {
    await mode(page, value);
    await page.waitForTimeout(200);
    await expect(page.locator('.is-detected:visible, .tok-keyword:visible')).toHaveCount(0);
  }
});
