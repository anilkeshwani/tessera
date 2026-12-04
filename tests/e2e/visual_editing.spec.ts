import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, settle } from './skin_acceptance_support';

test.use({ viewport: { width: 1440, height: 900 } });
const PATH = 'Fieldwork/Visual notebook.md';

async function start(page: Page, text = '', files: Record<string, string> = {}) {
  await boot(page, 'light');
  await page.evaluate(async ({ path, text, files }) => {
    const app = window.__tessera!;
    app.settings.set('appearance', 'showInlineTitle', false);
    for (const [name, content] of Object.entries(files)) await app.vault.create(name, content);
    if (Object.keys(files).length) await (app.metadata as unknown as { idle(): Promise<void> }).idle();
    await app.vault.create(path, text);
    await app.workspace.openFile(path, { state: { mode: 'visual' } });
  }, { path: PATH, text, files });
  await expect(page.locator('.is-visual-mode')).toBeVisible();
  await page.waitForFunction(() => window.__tessera!.commands.get('editor:set-mode-visual'));
  await expect(page.locator('.is-visual-mode')).toHaveAttribute('data-visual-ready', 'true');
}

const value = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue());
async function select(page: Page, from: number, to = from) {
  await page.evaluate(({ from, to }) => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    view.focus();
  }, { from, to });
}

test('types a formatted document, keeps marks hidden and undoes a formatting action', async ({ app: page }) => {
  await start(page);
  await page.locator('.cm-content').click();
  await page.keyboard.type('# Survey');
  await expect(page.locator('.cm-content')).not.toContainText('# ');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('Bright');
  await expect(page.locator('.lp-strong')).toHaveText('Bright');
  await expect(page.locator('.cm-content')).not.toContainText('**');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type(' water');
  expect(await value(page)).toBe('# Survey\n**Bright** water');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- First');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second');
  await expect(page.locator('.lp-bullet')).toHaveCount(2);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('plain');
  const before = await value(page);
  await select(page, before.length - 5, before.length);
  await page.keyboard.press('ControlOrMeta+i');
  await expect(page.locator('.lp-em')).toHaveText('plain');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await value(page)).toBe(before);
});

test('formats a selection with the keyboard reachable bubble and writes clipboard formats', async ({ app: page }) => {
  await start(page, 'Clear water');
  await select(page, 0, 5);
  const toolbar = page.getByRole('toolbar', { name: 'Text formatting' });
  await expect(toolbar).toBeVisible();
  await page.keyboard.press('Alt+F10');
  await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await value(page)).toBe('**Clear** water');
  await select(page, 2, 7);
  const formats = await page.evaluate(() => {
    const cm = window.__tessera!.workspace.activeEditor()!.cm;
    const clipboard = new DataTransfer();
    cm.contentDOM.dispatchEvent(new ClipboardEvent('copy', { clipboardData: clipboard, bubbles: true, cancelable: true }));
    return { html: clipboard.getData('text/html'), markdown: clipboard.getData('text/markdown'), text: clipboard.getData('text/plain') };
  });
  expect(formats.html).toContain('<strong>Clear</strong>');
  expect(formats.markdown).toBe('**Clear**');
  expect(formats.text).toBe('Clear');
});

test('edits links in a popover and preserves a wikilink target when its text changes', async ({ app: page }) => {
  await start(page, 'Clear [[Target]] water');
  await select(page, 11);
  await page.keyboard.type('x');
  expect(await value(page)).toBe('Clear [[Target|Tarxget]] water');
  await page.locator('.lp-link').click();
  const popup = page.getByRole('dialog', { name: 'Edit link' });
  await expect(popup).toBeVisible();
  await expect(page.locator('.cm-content')).toBeFocused();
  await popup.getByRole('textbox', { name: 'Text', exact: true }).fill('Destination');
  await popup.getByRole('textbox', { name: 'Target', exact: true }).fill('Copper');
  await expect(popup.locator('.ve-suggestion').first()).toBeVisible();
  await popup.getByRole('textbox', { name: 'Target', exact: true }).fill('Moon pool');
  await popup.getByRole('button', { name: 'Apply' }).click();
  expect(await value(page)).toBe('Clear [[Moon pool|Destination]] water');
  await select(page, 20);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(popup).toBeVisible();
  await popup.getByRole('button', { name: 'Remove' }).click();
  expect(await value(page)).toBe('Clear Destination water');
});

test('switches all four modes without changing the file bytes', async ({ app: page }) => {
  const original = '---\r\nkind: "survey"\r\n---\r\n\r\n## Heading\r\n\r\n**Text** and [[Note|alias]].\r\n\r\n- [ ] Task\r\n';
  await start(page, original);
  for (const mode of ['source', 'live', 'reading', 'visual']) {
    await page.evaluate((mode) => window.__tessera!.workspace.activeLeaf()!.patchState({ mode }), mode);
    await expect(page.locator('.md-view')).toHaveAttribute('data-mode', mode);
    await expect(page.locator('.cm-content[data-visual]')).toHaveCount(mode === 'visual' ? 1 : 0);
  }
  await page.getByRole('button', { name: 'Editing mode: Visual' }).first().click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Visual' }).or(page.getByRole('menuitem', { name: 'Visual' }))).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.save!());
  expect(await page.evaluate((path) => window.__tessera!.vault.read(path), PATH)).toBe(original);
});

test('renders reference links and preserves their spelling when the popover stays unchanged', async ({ app: page }) => {
  const source = '[Shore][site]\n\n[site]: Target.md "Survey"\n\nEnd';
  await start(page, source);
  await expect(page.locator('.cm-content')).not.toContainText('[site]');
  await page.locator('.lp-link').click();
  const popup = page.getByRole('dialog', { name: 'Edit link' });
  await expect(popup.getByRole('textbox', { name: 'Target', exact: true })).toHaveValue('Target.md');
  await popup.getByRole('button', { name: 'Apply' }).click();
  expect(await value(page)).toBe(source);
  await select(page, 1, 6);
  const clipboard = await page.evaluate(() => {
    const cm = window.__tessera!.workspace.activeEditor()!.cm;
    const data = new DataTransfer();
    cm.contentDOM.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return { text: data.getData('text/plain'), html: data.getData('text/html') };
  });
  expect(clipboard.text).toBe('Shore');
  expect(clipboard.html).toContain('href="Target.md"');
});

test('moves and selects over hidden syntax with arrows, word motion, Home and End', async ({ app: page }) => {
  const text = '## **Bold** and *soft* `code` [link](Target) [[Note|alias]]\n\n- [ ] Task\n\n> Quote\n\nEnd';
  await start(page, text);
  const hidden = [
    [0, 3], [3, 5], [9, 11],
    [text.indexOf('*soft*'), text.indexOf('*soft*') + 1], [text.indexOf('*soft*') + 5, text.indexOf('*soft*') + 6],
    [text.indexOf('[link]'), text.indexOf('[link]') + 1], [text.indexOf('](Target)'), text.indexOf('](Target)') + 9],
    [text.indexOf('[[Note|'), text.indexOf('[[Note|') + 7], [text.indexOf(']]'), text.indexOf(']]') + 2],
    [text.indexOf('- [ ]'), text.indexOf('- [ ]') + 5], [text.indexOf('> Quote'), text.indexOf('> Quote') + 2],
  ];
  await select(page, 5);
  for (const key of ['Home', 'End', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Alt+ArrowRight', 'Alt+ArrowLeft', ...Array(80).fill('ArrowRight'), ...Array(15).fill('Shift+ArrowLeft')]) {
    await page.keyboard.press(key);
    const ranges = await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.cm.state.selection.ranges.map((r) => ({ anchor: r.anchor, head: r.head })));
    for (const r of ranges) for (const p of [r.anchor, r.head]) expect(hidden.some(([from, to]) => p > from && p < to), `${key} placed caret at ${p}`).toBe(false);
    await expect(page.locator('.cm-content')).not.toContainText('**');
  }
  expect(await value(page)).toBe(text);
});

test('continues a pending mark across spaces and exits it with Enter', async ({ app: page }) => {
  await start(page);
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+b');
  for (const word of ['Clear ', 'water ', 'today']) {
    await page.keyboard.type(word);
    await expect(page.locator('.cm-content')).not.toContainText('**');
  }
  await page.keyboard.press('Enter');
  await page.keyboard.type('Next');
  expect(await value(page)).toBe('**Clear water today**\nNext');
});

test('renders unsupported nested blocks and multiline images with a scoped source affordance', async ({ app: page }) => {
  const source = '- Coast\n\n  <div>Cliff</div>\n\n  > [!note] Tide\n  > Rising[^tide]\n\n![Shore](\nshore.png\n)\n\n![Bay][photo]\n\n[photo]: bay.png\n\n[^tide]: A synthetic tide note.\n\nEnd';
  await start(page, source);
  const content = page.locator('.cm-content');
  await expect(content).toContainText('Cliff');
  await expect(content).not.toContainText('<div>');
  await expect(content).not.toContainText('[!note]');
  await expect(content).not.toContainText('![Shore]');
  await expect(content).not.toContainText('![Bay]');
  await expect(content).not.toContainText('[^tide]');
  const edit = content.getByRole('button', { name: 'Edit as Markdown', exact: true });
  await expect(edit).toHaveCount(4);
  await edit.first().click();
  const popup = page.getByRole('dialog', { name: 'Edit as Markdown' });
  await expect(popup).toBeVisible();
  await expect(popup.getByRole('textbox')).toHaveValue(source.slice(0, source.indexOf('\n\n![Shore]')));
  await popup.getByRole('button', { name: 'Cancel' }).click();
  expect(await value(page)).toBe(source);
});

test('edits a code block without fences and exposes one HTML block through the source affordance', async ({ app: page }) => {
  await start(page, '```js\nconst count = 1;\n```\n\n<div>HTML content</div>\n\nEnd');
  await expect(page.locator('.cm-content')).not.toContainText('```');
  await page.getByRole('button', { name: 'Edit code', exact: true }).click();
  const code = page.getByRole('dialog', { name: 'Edit code' });
  await expect(code.getByRole('textbox')).toHaveValue('const count = 1;');
  await code.getByRole('textbox').fill('const count = 2;');
  await code.getByRole('button', { name: 'Apply' }).click();
  expect(await value(page)).toContain('```js\nconst count = 2;\n```');
  await page.getByRole('button', { name: 'Edit as Markdown' }).click();
  const html = page.getByRole('dialog', { name: 'Edit as Markdown' });
  await expect(html.getByRole('textbox')).toHaveValue('<div>HTML content</div>');
  await html.getByRole('button', { name: 'Cancel' }).click();
});

test('retains a code draft and focus while another editor changes the note', async ({ app: page }) => {
  await start(page, '~~~\noriginal\n~~~\n\nFollowing paragraph');
  await page.evaluate(async (path) => {
    const app = window.__tessera!;
    const original = app.workspace.activeLeaf()!;
    const other = await app.workspace.openFile(path, { target: 'split-right', state: { mode: 'source' } });
    while (!other.editor) await new Promise((r) => requestAnimationFrame(r));
    app.workspace.setActiveLeaf(original);
  }, PATH);
  await page.getByRole('button', { name: 'Edit code', exact: true }).click();
  const popup = page.getByRole('dialog', { name: 'Edit code' });
  const input = popup.getByRole('textbox');
  await input.fill('unfinished draft');
  await input.evaluate((el) => { el.dataset.draftSession = 'original'; });
  await page.evaluate(() => {
    const app = window.__tessera!;
    const cm = app.workspace.leaves().find((leaf) => leaf.viewState().state?.mode === 'source')!.editor!.cm;
    cm.dispatch({ changes: [{ from: 0, insert: 'Before\n\n' }, { from: cm.state.doc.length, insert: '\nAfter' }] });
  });
  await expect(input).toHaveValue('unfinished draft');
  await expect(input).toHaveAttribute('data-draft-session', 'original');
  await expect(input).toBeFocused();
  await popup.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => value(page)).toBe('Before\n\n~~~\nunfinished draft\n~~~\n\nFollowing paragraph\nAfter');
});

test('keeps the following paragraph outside an edited empty fence', async ({ app: page }) => {
  await start(page, '~~~\n~~~\n\nFollowing paragraph');
  await page.getByRole('button', { name: 'Edit code', exact: true }).click();
  const popup = page.getByRole('dialog', { name: 'Edit code' });
  await popup.getByRole('textbox').fill('x');
  await popup.getByRole('button', { name: 'Apply' }).click();
  expect(await value(page)).toBe('~~~\nx\n~~~\n\nFollowing paragraph');
  await expect(page.locator('.ve-block')).not.toContainText('Following paragraph');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await value(page)).toBe('~~~\n~~~\n\nFollowing paragraph');
});

test('preserves a wikilink target through paste, drop and replacement', async ({ app: page }) => {
  await start(page, '[[Note]]');
  for (const event of ['paste', 'drop', 'replace']) {
    await select(page, 4);
    if (event === 'replace') {
      await page.keyboard.press('ControlOrMeta+f');
      const panel = page.locator('.sp-panel');
      await panel.getByPlaceholder('Find', { exact: true }).fill('te');
      await panel.getByRole('button', { name: 'Toggle replace' }).click();
      await panel.getByPlaceholder('Replace', { exact: true }).fill('xte');
      await panel.getByRole('button', { name: 'All', exact: true }).click();
      await page.keyboard.press('Escape');
    } else {
      await page.evaluate((event) => {
        const cm = window.__tessera!.workspace.activeEditor()!.cm;
        const data = new DataTransfer();
        data.setData('text/plain', 'x');
        if (event === 'paste') cm.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        else {
          const rect = cm.coordsAtPos(4)!;
          cm.contentDOM.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, clientX: rect.left, clientY: (rect.top + rect.bottom) / 2 }));
        }
      }, event);
    }
    await expect.poll(() => value(page), event).toBe('[[Note|Noxte]]');
    await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.focus());
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => value(page), event + ' undo').toBe('[[Note]]');
  }
});

test('keeps nested emphasis rendered across spaces', async ({ app: page }) => {
  await start(page, '***bold***');
  await select(page, 7);
  await page.keyboard.type(' ');
  expect(await value(page)).toBe('***bold*** ');
  await page.keyboard.type('again');
  expect(await value(page)).toBe('***bold again***');
  await expect(page.locator('.lp-em .lp-strong, .lp-strong .lp-em')).toHaveText('bold again');
  await expect(page.locator('.cm-content')).not.toContainText('*');
});

test('keeps note prefixes when choosing heading and block suggestions', async ({ app: page }) => {
  await start(page, '[text](Note)', { 'Note.md': '# Section\n\nA paragraph. ^block' });
  for (const [query, suggestion, destination] of [['Note#Sec', 'Section', 'Note#Section'], ['Note#^bl', '^block', 'Note#^block']]) {
    await select(page, 2);
    await page.keyboard.press('ControlOrMeta+k');
    const popup = page.getByRole('dialog', { name: 'Edit link' });
    const target = popup.getByRole('textbox', { name: 'Target', exact: true });
    await target.fill(query);
    await popup.getByRole('button', { name: suggestion, exact: true }).click();
    await expect(target).toHaveValue(destination);
    await popup.getByRole('button', { name: 'Apply' }).click();
    expect(await value(page)).toBe(`[text](${destination})`);
  }
});

test('keeps formatting through browser composition, text drop and find replacement', async ({ app: page }) => {
  await start(page, '**water**');
  await select(page, 3);
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await session.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
  await session.send('Input.insertText', { text: '日本' });
  await session.detach();
  expect(await value(page)).toBe('**w日本ater**');
  await expect(page.locator('.cm-content')).not.toContainText('**');
  await expect(page.locator('.cm-content')).toHaveAttribute('spellcheck', 'true');
  await page.evaluate(() => {
    const cm = window.__tessera!.workspace.activeEditor()!.cm;
    const rect = cm.coordsAtPos(5)!;
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', 'blue');
    cm.contentDOM.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: rect.left, clientY: (rect.top + rect.bottom) / 2 }));
  });
  await expect.poll(() => value(page)).toBe('**w日本blueater**');
  await page.keyboard.press('ControlOrMeta+f');
  const panel = page.locator('.sp-panel');
  await panel.getByPlaceholder('Find', { exact: true }).fill('blue');
  await panel.getByRole('button', { name: 'Toggle replace' }).click();
  await panel.getByPlaceholder('Replace', { exact: true }).fill('green');
  await panel.getByRole('button', { name: 'All', exact: true }).click();
  expect(await value(page)).toBe('**w日本greenater**');
  await expect(page.locator('.cm-content')).not.toContainText('**');
});

test('inherits visual mode when editing an embedded note', async ({ app: page }) => {
  await start(page, '![[Visual child]]\n\nHost', { 'Visual child.md': '**Child** text' });
  const embed = page.locator('.lp-embed-note');
  await expect(embed.locator('.md-embed-content')).toContainText('Child');
  await embed.locator('.md-embed-edit').click();
  const nested = page.locator('.lp-embed.is-editing .is-visual-mode');
  await expect(nested).toHaveAttribute('data-visual-ready', 'true');
  await expect(nested.locator('.cm-content')).toBeFocused();
  await expect(nested.locator('.cm-content')).not.toContainText('**');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' added');
  await embed.locator('.md-embed-done').click();
  await expect.poll(() => page.evaluate(() => window.__tessera!.vault.read('Visual child.md'))).toBe('**Child** text added');
  expect(await value(page)).toBe('![[Visual child]]\n\nHost');
});

test('renders visual editing across the default theme and all skins in both schemes', async ({ app: page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await start(page, '## Survey\n\n**Clear** *water* ~~old~~ ==bright== `code` and [shore](Target).\n\n- [ ] Measure\n\n> Quote\n\nEnd');
  for (const theme of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic']) {
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate(({ theme, scheme }) => {
        window.__tessera!.settings.set('appearance', 'themeName', theme);
        window.__tessera!.settings.set('appearance', 'theme', scheme);
      }, { theme, scheme });
      await settle(page);
      await select(page, 14, 19);
      const toolbar = page.getByRole('toolbar', { name: 'Text formatting' });
      await expect(toolbar).toBeVisible();
      const contrast = await toolbar.evaluate((element) => {
        const luminance = (color: string) => {
          const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
          return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
        };
        const background = luminance(getComputedStyle(element).backgroundColor);
        const foreground = luminance(getComputedStyle(element.querySelector('button')!).color);
        return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
      });
      expect(contrast, `${theme || 'default'} ${scheme} toolbar contrast`).toBeGreaterThanOrEqual(4.5);
      await expect(page.locator('.cm-content')).not.toContainText('**');
      await page.screenshot({ path: info.outputPath(`visual-${theme.split(':').pop() || 'default'}-${scheme}.png`) });
    }
  }
});

test('compares visual and live typing in a 10,000-line note', async ({ app: page }, info) => {
  test.setTimeout(180_000);
  const lines = Array.from({ length: 10_000 }, (_, i) => i % 4 === 0 ? '' : `Line ${i} with **bold**, *emphasis*, \`code\` and [[Survey]].`);
  await start(page, lines.join('\n') + '\n\nTyping here ');
  const results: Record<string, { median: number; p90: number }[]> = { live: [], visual: [] };
  for (const mode of ['live', 'visual', 'visual', 'live', 'live', 'visual']) {
    await page.evaluate((mode) => window.__tessera!.workspace.activeLeaf()!.patchState({ mode }), mode);
    await page.waitForTimeout(400);
    const data = await page.evaluate(async () => {
      const cm = window.__tessera!.workspace.activeEditor()!.cm;
      cm.dispatch({ selection: { anchor: cm.state.doc.length }, scrollIntoView: true });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const samples: number[] = [];
      for (let i = 0; i < 60; i++) {
        const start = performance.now();
        cm.dispatch(cm.state.replaceSelection('x'), { userEvent: 'input.type' });
        (cm as unknown as { measure(): void }).measure();
        void cm.dom.offsetHeight;
        samples.push(performance.now() - start);
        if (i % 10 === 9) await new Promise((resolve) => setTimeout(resolve, 30));
      }
      samples.sort((a, b) => a - b);
      return { median: samples[30], p90: samples[54] };
    });
    results[mode].push(data);
  }
  console.log('VISUAL LATENCY', JSON.stringify(results));
  await info.attach('visual-typing-latency', { body: JSON.stringify(results), contentType: 'application/json' });
  const differences = results.visual.map((run, i) => run.median - results.live[i].median).sort((a, b) => a - b);
  expect(differences[1]).toBeLessThanOrEqual(0.5);
});
