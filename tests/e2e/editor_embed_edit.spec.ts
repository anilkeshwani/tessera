import type { Locator, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, ORIGIN, test } from './harness';
import { budgetMs } from '../timingBudget';

const SHOTS = join(process.cwd(), '.cache', 'r1-shots');

const SOURCE = [
  '---',
  'tags: [demo]',
  '---',
  '# Source',
  '',
  'Opening paragraph of the source note.',
  '',
  '## Section A',
  '',
  'Alpha paragraph lives here.',
  '',
  '## Section B',
  '',
  'Bravo paragraph with an id ^blk',
  '',
  'Closing line.',
  '',
].join('\n');

const HOST = [
  '# Host',
  '',
  'Line above the embeds.',
  '',
  '![[Embed src]]',
  '',
  'Between one.',
  '',
  '![[Embed src#Section A]]',
  '',
  'Between two.',
  '',
  '![[Embed src#^blk]]',
  '',
  'Line below the embeds.',
  '',
].join('\n');

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) {
      if (app.vault.exists(p)) await app.vault.modify(p, t);
      else await app.vault.create(p, t);
    }
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  }, files);
}

async function open(page: Page, path: string, opts: { mode?: 'live' | 'reading'; target?: 'split-right' } = {}): Promise<void> {
  await page.evaluate(([p, m, t]) => window.__tessera!.workspace.openFile(p as string, { state: { mode: (m ?? 'live') as 'live' }, target: (t ?? undefined) as undefined }), [path, opts.mode ?? null, opts.target ?? null] as const);
}

const disk = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.vault.fs.readText(p), path);

/** Runs the flush path that quit and window hide use. */
async function flushAll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await Promise.all(pending);
  });
}

/** The nth note embed of the host editor, rendered or editing. */
function embed(page: Page, nth: number): Locator {
  return page.locator('.cm-content .lp-embed-note').nth(nth);
}

async function startEditing(page: Page, nth: number, text: string): Promise<Locator> {
  const e = embed(page, nth);
  await expect(e.locator('.md-embed-content')).toContainText(text, { timeout: 10_000 });
  await e.locator('.md-embed-content').getByText(text).first().click();
  const editing = page.locator('.lp-embed.is-editing');
  await expect(editing.locator('.cm-content')).toBeVisible();
  await expect(editing.locator('.cm-content')).toBeFocused();
  return editing;
}

const activeText = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue());

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.describe('editing embeds in place', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test.beforeEach(async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Embed src.md': SOURCE, 'Embed host.md': HOST });
    await open(page, 'Embed host.md');
    await expect(page.locator('.cm-content .lp-embed-note')).toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator('.cm-content .lp-embed-note .md-embed-content')).toHaveCount(3, { timeout: 10_000 });
    await settle(page);
  });

  test('a whole-note embed edits the source file, not the host', async ({ app: page }) => {
    const editing = await startEditing(page, 0, 'Opening paragraph');
    // Properties stay out of a whole-note embed.
    await expect(editing.locator('.cm-content')).not.toContainText('tags:');
    await page.keyboard.press('End');
    await page.keyboard.type(' Typed inside.');
    await expect.poll(() => activeText(page)).toContain('Typed inside.');
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toBe(SOURCE.replace('source note.', 'source note. Typed inside.'));
    expect(await disk(page, 'Embed host.md')).toBe(HOST);
    // Escape returns to the host below the embed.
    await page.keyboard.press('Escape');
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    const host = await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      return { path: ed.path, line: ed.getLine(ed.getCursor().line), focus: ed.hasFocus() };
    });
    expect(host).toEqual({ path: 'Embed host.md', line: '', focus: true });
    // The other embeds of the same note show the edit.
    await expect(embed(page, 0)).toContainText('Typed inside.');
  });

  test('a heading embed edits its section and keeps the heading line', async ({ app: page }) => {
    const editing = await startEditing(page, 1, 'Alpha paragraph');
    await expect(editing.locator('.cm-content')).toContainText('Section A');
    await expect(editing.locator('.cm-content')).not.toContainText('Bravo');
    await page.keyboard.press('End');
    await page.keyboard.type(' More alpha.');
    // The heading line is locked: typing on it does nothing.
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('End');
    await page.keyboard.type('XYZ');
    await flushAll(page);
    const text = await disk(page, 'Embed src.md');
    expect(text).toContain('Alpha paragraph lives here. More alpha.');
    expect(text).toContain('## Section A\n');
    expect(text).not.toContain('XYZ');
    // Enter at the end of the heading adds a line below it.
    await page.keyboard.press('Enter');
    await page.keyboard.type('New first line.');
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toContain('## Section A\nNew first line.\n');
  });

  test('a block embed edits the block and protects its id', async ({ app: page }) => {
    const editing = await startEditing(page, 2, 'Bravo paragraph');
    await expect(editing.locator('.cm-content')).not.toContainText('Closing');
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('Edited ');
    await flushAll(page);
    const text = await disk(page, 'Embed src.md');
    expect(text).toContain('Edited Bravo paragraph with an id ^blk\n');
  });

  test('the same note open in a split updates live both ways', async ({ app: page }) => {
    await open(page, 'Embed src.md', { target: 'split-right' });
    await page.waitForFunction(() => window.__tessera!.workspace.leavesForFile('Embed src.md').length === 1);
    const split = page.locator('.ws-leaf-content').nth(1).locator('.cm-content').first();
    await expect(split).toContainText('Closing line.');
    // Back to the host tab, edit the heading embed.
    const hostLeaf = page.locator('.ws-leaf-content').nth(0);
    await hostLeaf.locator('.lp-embed-note').nth(1).locator('.md-embed-content').getByText('Alpha paragraph').click();
    const editing = page.locator('.lp-embed.is-editing .cm-content');
    await expect(editing).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' From embed.');
    await expect(split).toContainText('Alpha paragraph lives here. From embed.');
    // Typing in the split shows inside the embed editor.
    await split.locator(':scope > .cm-line', { hasText: 'Alpha paragraph' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' From split.');
    await expect(page.locator('.lp-embed-note .md-embed-content').nth(1)).toContainText('From embed. From split.');
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toContain('Alpha paragraph lives here. From embed. From split.');
  });

  test('editing one of two embeds of a note keeps the other consistent', async ({ app: page }) => {
    await seed(page, { 'Embed twice.md': '# Twice\n\n![[Embed src#Section A]]\n\nMiddle.\n\n![[Embed src#Section A]]\n' });
    await open(page, 'Embed twice.md');
    await expect(page.locator('.cm-content .lp-embed-note')).toHaveCount(2);
    await startEditing(page, 0, 'Alpha paragraph');
    await page.keyboard.press('End');
    await page.keyboard.type(' Twice.');
    await expect(embed(page, 1).locator('.md-embed-content')).toContainText('Alpha paragraph lives here. Twice.');
    // Then the second one, which must show the first one's edit.
    await embed(page, 1).locator('.md-embed-content').getByText('Twice.').click();
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('lives here. Twice.');
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Escape');
    await expect(embed(page, 0).locator('.md-embed-content')).toContainText('Twice.!');
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toContain('Alpha paragraph lives here. Twice.!\n');
  });

  test('an external change merges into unsaved embed edits or leaves a conflict copy', async ({ app: page }) => {
    await startEditing(page, 1, 'Alpha paragraph');
    await page.keyboard.press('End');
    await page.keyboard.type(' Local.');
    // Non-overlapping: the closing line changed on disk.
    await page.evaluate(async ([p, t]) => {
      const app = window.__tessera!;
      const stat = await app.vault.fs.writeText(p, t);
      app.vault.applyExternalChanges([{ type: 'modify', path: p, stat }]);
    }, ['Embed src.md', SOURCE.replace('Closing line.', 'Closing line, remote.')] as const);
    await expect.poll(() => disk(page, 'Embed src.md'), { timeout: 5000 }).toBe(SOURCE.replace('Closing line.', 'Closing line, remote.').replace('lives here.', 'lives here. Local.'));
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('lives here. Local.');
    // Overlapping: the same paragraph changed on disk while the embed has unsaved typing.
    await page.keyboard.type(' Again.');
    const theirs = SOURCE.replace('Alpha paragraph lives here.', 'Alpha paragraph, theirs.');
    await page.evaluate(async ([p, t]) => {
      const app = window.__tessera!;
      const stat = await app.vault.fs.writeText(p, t);
      app.vault.applyExternalChanges([{ type: 'modify', path: p, stat }]);
    }, ['Embed src.md', theirs] as const);
    await expect(page.locator('.notice').filter({ hasText: 'conflict' }).first()).toBeVisible({ timeout: 5000 });
    const copies: string[] = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.startsWith('Embed src (conflict ')));
    expect(copies).toHaveLength(1);
    expect(await disk(page, copies[0])).toBe(theirs);
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toContain('Alpha paragraph lives here. Local. Again.');
  });

  test('undo in the embed editor undoes only its own typing', async ({ app: page }) => {
    // A host edit first, so the host has history of its own.
    await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      ed.setCursor({ line: 2, ch: 'Line above the embeds.'.length });
      ed.focus();
    });
    await page.keyboard.type(' Host edit.');
    await startEditing(page, 0, 'Opening paragraph');
    await page.keyboard.press('End');
    await page.keyboard.type(' Embed edit.');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.lp-embed.is-editing .cm-content')).not.toContainText('Embed edit.');
    expect(await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.viewState().file)).toBe('Embed host.md');
    // The host keeps its own edit; the source is back to its text.
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toBe(SOURCE);
    expect(await disk(page, 'Embed host.md')).toContain('Line above the embeds. Host edit.');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('Embed edit.');
    // After leaving, Cmd+Z undoes the host's typing and does not touch the source.
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+z');
    await flushAll(page);
    expect(await disk(page, 'Embed host.md')).toBe(HOST);
    expect(await disk(page, 'Embed src.md')).toContain('Embed edit.');
  });

  test('formatting commands act on the embed editor', async ({ app: page }) => {
    await startEditing(page, 0, 'Opening paragraph');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('ControlOrMeta+b');
    await flushAll(page);
    expect(await disk(page, 'Embed src.md')).toContain('**Opening paragraph of the source note.**');
    expect(await disk(page, 'Embed host.md')).toBe(HOST);
  });

  test('a click outside, arrows past the edges and Done all return to the host', async ({ app: page }) => {
    await startEditing(page, 1, 'Alpha paragraph');
    await page.locator('.cm-line', { hasText: 'Line below the embeds.' }).click();
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.path)).toBe('Embed host.md');
    // Arrow down past the last line lands on the line below the embed.
    await startEditing(page, 1, 'Alpha paragraph');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    // Arrow up from the first line lands above it.
    await startEditing(page, 1, 'Alpha paragraph');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    const line = await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      return ed.getCursor().line;
    });
    expect(line).toBe(7);
    // The header's Done button.
    const editing = await startEditing(page, 1, 'Alpha paragraph');
    await editing.locator('.md-embed-done').click();
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
  });

  test('Enter on a selected embed and the command open it; the Edit button too', async ({ app: page }) => {
    await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      const text = ed.getValue();
      const from = text.indexOf('![[Embed src#^blk]]');
      ed.cm.dispatch({ selection: { anchor: from, head: from + '![[Embed src#^blk]]'.length } });
      ed.cm.focus();
    });
    await page.keyboard.press('Enter');
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('Bravo paragraph');
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toBeFocused();
    expect(await disk(page, 'Embed host.md')).toBe(HOST);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      ed.setCursor({ line: 4, ch: 0 });
      window.__tessera!.commands.execute('editor:edit-embed');
    });
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('Opening paragraph');
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toBeFocused();
    await page.keyboard.press('Escape');
    await embed(page, 2).hover();
    await embed(page, 2).locator('.md-embed-edit').click();
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('Bravo paragraph');
  });

  test('embeds that would recurse render read-only', async ({ app: page }) => {
    await seed(page, {
      'Loop A.md': '# Loop A\n\nA text.\n\n## Part\n\nA part.\n\n![[Loop B]]\n',
      'Loop B.md': '# Loop B\n\nB text.\n\n![[Loop A#Part]]\n',
    });
    await open(page, 'Loop A.md');
    const outer = page.locator('.cm-content .lp-embed-note').first();
    await outer.locator('.md-embed-content').getByText('B text.').click();
    const editing = page.locator('.lp-embed.is-editing');
    await expect(editing.locator('.cm-content')).toBeFocused();
    // Inside B's editor, B's embed of A is read-only: no Edit button, a read-only note instead.
    const inner = editing.locator('.lp-embed-note').first();
    await expect(inner.locator('.md-embed-readonly')).toHaveCount(1, { timeout: 10_000 });
    await expect(inner.locator('.md-embed-edit')).toHaveCount(0);
    await inner.locator('.md-embed-content').getByText('A part.').click();
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(1);
  });

  test('a heading deleted elsewhere closes the editor and shows the missing state', async ({ app: page }) => {
    await startEditing(page, 1, 'Alpha paragraph');
    await open(page, 'Embed src.md', { target: 'split-right' });
    await page.waitForFunction(() => window.__tessera!.workspace.activeEditor()?.path === 'Embed src.md');
    await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      const text = ed.getValue();
      const at = text.indexOf('## Section A');
      ed.cm.dispatch({ changes: { from: at, to: at + 3, insert: '' } });
    });
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    await expect(page.locator('.lp-embed-note .md-embed-message').first()).toContainText('not found', { timeout: 5000 });
  });

  test('with the setting off a click reveals the source as before', async ({ app: page }) => {
    await page.evaluate(() => window.__tessera!.settings.set('editor', 'editEmbedsInPlace', false));
    await settle(page);
    await expect(page.locator('.lp-embed-note .md-embed-edit')).toHaveCount(0);
    await embed(page, 0).locator('.md-embed-content').getByText('Opening paragraph').click();
    await expect(page.locator('.lp-embed.is-editing')).toHaveCount(0);
    await expect(page.locator('.cm-content .lp-embed-src')).toHaveCount(1);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.path)).toBe('Embed host.md');
  });

  test('reading view has an Edit button that opens the embed in live preview', async ({ app: page }) => {
    await open(page, 'Embed host.md', { mode: 'reading' });
    const e = page.locator('.md-reading .internal-embed.mod-note').nth(1);
    await expect(e.locator('.md-embed-content')).toContainText('Alpha paragraph');
    await e.hover();
    await e.locator('.md-embed-edit').click();
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toContainText('Alpha paragraph', { timeout: 10_000 });
    await expect(page.locator('.lp-embed.is-editing .cm-content')).not.toContainText('Opening paragraph');
  });

  test('typing latency in the embed editor stays within the typing budget', async ({ app: page }) => {
    const long = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} with some **bold** text and a [[link]].\n`).join('\n');
    await seed(page, { 'Embed long.md': `# Long\n\n${long}` });
    await seed(page, { 'Embed host big.md': `# Host\n\n${Array.from({ length: 50 }, (_, i) => `Line ${i}.\n\n![[Embed src#Section A]]\n`).join('\n')}\n![[Embed long]]\n` });
    await open(page, 'Embed host big.md');
    await expect(page.locator('.cm-content .lp-embed-note').first()).toContainText('Alpha paragraph', { timeout: 10_000 });
    await page.locator('.cm-content .lp-embed-note').first().locator('.md-embed-content').getByText('Alpha paragraph').click();
    await expect(page.locator('.lp-embed.is-editing .cm-content')).toBeFocused();
    const ms = await page.evaluate(async () => {
      const view = window.__tessera!.workspace.activeEditor()!.cm;
      const host = (view.dom.parentElement!.closest('.cm-editor') as HTMLElement);
      const times: number[] = [];
      for (let i = 0; i < 60; i++) {
        const t0 = performance.now();
        view.dispatch(view.state.replaceSelection(i % 10 === 9 ? ' ' : 'x'), { userEvent: 'input.type' });
        (view as unknown as { measure(): void }).measure();
        void host.offsetHeight;
        void view.dom.offsetHeight;
        times.push(performance.now() - t0);
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      }
      times.sort((a, b) => a - b);
      return { median: times[30], p95: times[57], max: times[59] };
    });
    // Real key presses: key event to the end of the next frame.
    const keyToFrame = await page.evaluate(() => {
      const w = window as unknown as { __keys: number[] };
      w.__keys = [];
      window.addEventListener('keydown', (e) => {
        const t = e.timeStamp;
        requestAnimationFrame(() => setTimeout(() => w.__keys.push(performance.now() - t), 0));
      }, true);
    }).then(async () => {
      for (let i = 0; i < 20; i++) await page.keyboard.press('y');
      await page.waitForTimeout(100);
      return page.evaluate(() => {
        const k = (window as unknown as { __keys: number[] }).__keys.sort((a, b) => a - b);
        return { median: k[k.length >> 1], max: k[k.length - 1] };
      });
    });
    console.log('embed typing latency (ms)', JSON.stringify({ dispatchLayout: ms, keyToFrame }));
    expect(ms.median).toBeLessThan(budgetMs(8));
    expect(ms.p95).toBeLessThan(budgetMs(16));
    // The 50 embeds stayed rendered; only the one being edited holds an editor.
    expect(await page.locator('.cm-content .lp-embed-editor').count()).toBe(1);
  });

  test('a 10,000-line source opens with only its visible lines drawn and saves an edit', async ({ app: page }) => {
    const lines = Array.from({ length: 10_000 }, (_, i) => `Big line ${i} with some text.`);
    await seed(page, { 'Embed huge.md': `${lines.join('\n')}\n`, 'Embed huge host.md': '# Host\n\n![[Embed huge]]\n\nAfter.\n' });
    await open(page, 'Embed huge host.md');
    await expect(page.locator('.cm-content .lp-embed-note').first()).toContainText('Big line 0', { timeout: 10_000 });
    const openMs = await page.evaluate(async () => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      ed.setCursor({ line: 2, ch: 0 });
      const t0 = performance.now();
      window.__tessera!.commands.execute('editor:edit-embed');
      while (!document.querySelector('.lp-embed.is-editing .cm-content')) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return performance.now() - t0;
    });
    const nested = page.locator('.lp-embed.is-editing .cm-content');
    await expect(nested).toBeFocused();
    const drawn = await nested.locator('.cm-line').count();
    console.log('huge embed', JSON.stringify({ openMs: Math.round(openMs), drawnLines: drawn }));
    expect(drawn).toBeLessThan(1000);
    await page.keyboard.type('Z');
    await page.keyboard.press('Escape');
    await expect.poll(() => disk(page, 'Embed huge.md'), { timeout: 10_000 }).toBe(`Z${lines.join('\n')}\n`);
  });

  test('screenshots of the rendered and editing states', async ({ app: page }) => {
    mkdirSync(SHOTS, { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
      await page.keyboard.press('Escape');
      await page.locator('.cm-line', { hasText: 'Line above the embeds.' }).click();
      await embed(page, 1).scrollIntoViewIfNeeded();
      await settle(page);
      const before = await embed(page, 1).boundingBox();
      const offset = (el: Element) => el.getBoundingClientRect().top - el.closest('.md-view')!.querySelector('.cm-content')!.getBoundingClientRect().top;
      const beforeTop = await embed(page, 1).evaluate(offset);
      await page.screenshot({ path: join(SHOTS, `embed-rendered-${theme}.png`) });
      await embed(page, 1).hover();
      await expect(embed(page, 1).locator('.md-embed-edit')).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `embed-hover-${theme}.png`), clip: { x: 320, y: Math.max(0, before!.y - 40), width: 950, height: before!.height + 80 } });
      await startEditing(page, 1, 'Alpha paragraph');
      await settle(page);
      const after = await page.locator('.lp-embed.is-editing').boundingBox();
      const afterTop = await page.locator('.lp-embed.is-editing').evaluate(offset);
      await page.screenshot({ path: join(SHOTS, `embed-editing-${theme}.png`) });
      // Same width and nearly the same height: no layout jump between the states.
      expect(Math.abs(after!.width - before!.width)).toBeLessThan(2);
      expect(Math.abs(after!.height - before!.height)).toBeLessThan(6);
      expect(Math.abs(afterTop - beforeTop)).toBeLessThan(2);
    }
  });
});
