import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Scenario bodies for the local and remote vault parity spec (`remote_vault_features.spec.ts`).
 * Each one drives the app through the page and reads the result back through an `Io`, so the spec can
 * run the same code against a vault folder on disk (Electron) and against the app's own file system
 * (the browser build, used to check selectors without a VM). Scenarios touch only the files they name,
 * so one failure leaves the rest of a describe usable. Values returned are compared between kinds.
 */

export type Kind = 'local' | 'remote';

export interface Io {
  kind: Kind;
  /** File text, or '' when the file does not exist. */
  read(rel: string): Promise<string>;
  readBytes(rel: string): Promise<Uint8Array | null>;
  exists(rel: string): Promise<boolean>;
  isFolder(rel: string): Promise<boolean>;
  /** A change made behind the app's back, as another program or machine would make it. */
  write(rel: string, text: string): Promise<void>;
  remove(rel: string): Promise<void>;
  /** Vault-relative paths of every file outside dot folders. */
  files(): Promise<string[]>;
}

export interface Facts {
  visibleFiles: number;
  markdownFiles: number;
  folders: number;
  topLevel: string[];
  longNoteLines: number;
  batches: number;
  yirgacheffeNotes: number;
  yirgacheffeSupplierNotes: number;
  tagNotes: Record<string, number>;
  originGuideBacklinkNotes: number;
}

const MOD = 'ControlOrMeta';

/** CSS selector of an explorer row; paths hold quotes, ampersands and emoji. */
export const rowSel = (path: string): string => `.fx-row[data-path="${path.replace(/["\\]/g, '\\$&')}"]`;
export const row = (page: Page, path: string): Locator => page.locator(rowSel(path));
/** Only the focused tab's editor is visible; hidden tabs keep theirs in the DOM. */
export const editor = (page: Page): Locator => page.locator('.cm-content:visible').first();

export const activeFile = (page: Page): Promise<string | null> => page.evaluate(() => window.__tessera!.workspace.activeFile());
export const exec = (page: Page, id: string): Promise<boolean> => page.evaluate((c) => window.__tessera!.commands.execute(c), id);
export const editorText = (page: Page): Promise<string> => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue() ?? '');

export async function openNote(page: Page, path: string, mode: 'live' | 'source' | 'reading' = 'live'): Promise<void> {
  await page.evaluate(async ([p, m]) => {
    const ws = window.__tessera!.workspace;
    await ws.openFile(p, { state: { mode: m } });
    ws.activeLeaf()?.patchState({ mode: m });
  }, [path, mode] as const);
  await expect.poll(() => activeFile(page), { timeout: 15_000 }).toBe(path);
  // Hidden tabs keep their views in the DOM, and embeds hold nested .md-rendered blocks.
  if (mode === 'reading') await expect(page.locator('.md-view[data-mode="reading"]:visible .md-reading > .md-rendered').first()).toBeVisible({ timeout: 15_000 });
  else {
    await expect(editor(page)).toBeVisible({ timeout: 15_000 });
    // Lets the editor settle before typing, as the other specs do.
    await page.waitForTimeout(600);
  }
}

export async function typeAtEnd(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.type(text);
}

export const seedNote = (page: Page, path: string, text: string): Promise<void> =>
  page.evaluate(async ([p, t]) => {
    const app = window.__tessera!;
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    if (dir && !app.vault.exists(dir)) await app.vault.createFolder(dir);
    if (app.vault.exists(p)) await app.vault.modify(p, t);
    else await app.vault.create(p, t);
    await app.metadata.ready;
  }, [path, text] as const);

/** Reveals the explorer row of a file by opening it and revealing it, which scrolls the virtual list. */
export async function showRow(page: Page, path: string): Promise<Locator> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
  await exec(page, 'file-explorer:reveal-active-file');
  await expect(row(page, path)).toBeVisible({ timeout: 15_000 });
  return row(page, path);
}

export async function pickMenu(page: Page, label: string | RegExp): Promise<void> {
  await page.locator('.menu-item').filter({ hasText: label }).first().click();
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens the switcher or palette and returns once its input has focus. */
async function openPicker(page: Page, id: 'switcher:open' | 'command-palette:open'): Promise<Locator> {
  await exec(page, id);
  const input = page.locator('.suggest-input');
  await expect(input).toBeFocused({ timeout: 10_000 });
  return input;
}

// ---- Overview, switcher, palette -------------------------------------------------------------

export async function explorerOverview(page: Page, io: Io, facts: Facts): Promise<unknown> {
  await page.evaluate(() => window.__tessera!.metadata.ready);
  const info = await page.evaluate(() => {
    const a = window.__tessera!;
    return { files: a.vault.files().length, folders: a.vault.folders().length, markdown: a.vault.markdownFiles().length };
  });
  expect(info.files).toBe(facts.visibleFiles);
  expect(info.folders).toBe(facts.folders);
  expect(info.markdown).toBe(facts.markdownFiles);
  expect((await io.files()).length).toBe(facts.visibleFiles);
  for (const name of facts.topLevel) await expect(row(page, name), `top-level row ${name}`).toBeVisible({ timeout: 20_000 });
  for (const p of [
    "Tasting notes/Mara's cupping notes.md",
    'Tasting notes/Q&A with growers.md',
    '☕ Brew guides/V60 recipe.md',
    'Café Partners/Liste des partenaires.md',
    'Edge cases/Batch #12 review.md',
    'Edge cases/Deep/Deeper/Deepest/Bottom note.md',
    'Green coffee buying/Contracts/2026/Kaffa 2026.md',
  ]) {
    expect(await page.evaluate((x) => window.__tessera!.vault.exists(x), p), p).toBe(true);
  }
  return info;
}

export async function switcherAndPalette(page: Page): Promise<void> {
  for (const [query, expected] of [
    ['origin guide', 'Reference/Origin guide.md'],
    ["Mara's cupping", "Tasting notes/Mara's cupping notes.md"],
    ['Q&A with', 'Tasting notes/Q&A with growers.md'],
    ['V60 recipe', '☕ Brew guides/V60 recipe.md'],
    ['Bottom note', 'Edge cases/Deep/Deeper/Deepest/Bottom note.md'],
  ] as const) {
    const input = await openPicker(page, 'switcher:open');
    await input.fill(query);
    await expect(page.locator('.suggest-item').first()).toContainText(expected.replace(/^.*\//, '').replace(/\.md$/, ''), { timeout: 10_000 });
    await page.keyboard.press('Enter');
    await expect.poll(() => activeFile(page), { message: query }).toBe(expected);
  }
  // An empty query lists the most recently opened note first.
  await openPicker(page, 'switcher:open');
  await expect(page.locator('.suggest-item').first()).toContainText('Bottom note', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  const recent = await page.evaluate(() => window.__tessera!.workspace.recentFiles().slice(0, 2));
  expect(recent).toEqual(['Edge cases/Deep/Deeper/Deepest/Bottom note.md', '☕ Brew guides/V60 recipe.md']);

  const palette = await openPicker(page, 'command-palette:open');
  await palette.fill('Backlinks: show backlinks pane');
  await expect(page.locator('.suggest-item').first()).toContainText('Backlinks', { timeout: 10_000 });
  await page.keyboard.press('Enter');
  await expect(page.locator('.bl').first()).toBeVisible({ timeout: 10_000 });
}

// ---- Editor ------------------------------------------------------------------------------------

export async function editorModes(page: Page): Promise<void> {
  await openNote(page, 'Reference/Syntax tour.md', 'live');
  await expect(page.locator('.is-live-preview').first()).toBeVisible();
  await expect(page.locator('.lp-callout .callout').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.lp-table-widget')).toHaveCount(1);
  await expect(editor(page)).not.toContainText('[!note]');
  // The editor renders only what is in view, so the tasks at the end need a scroll.
  await page.locator('.cm-scroller:visible').first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(page.locator('.lp-task-checkbox').first()).toBeVisible();

  await openNote(page, 'Reference/Syntax tour.md', 'source');
  // The tab keeps its scroll position from live preview.
  await page.locator('.cm-scroller:visible').first().evaluate((el) => { el.scrollTop = 0; });
  await expect(editor(page)).toContainText('[!note] Roast reminder');
  await expect(editor(page)).toContainText('| Origin | Process | Altitude |');

  await openNote(page, 'Reference/Syntax tour.md', 'reading');
  const reading = page.locator('.md-view[data-mode="reading"]:visible .md-reading > .md-rendered').first();
  await expect(reading.locator('h1', { hasText: 'Syntax tour' })).toBeVisible();
  await expect(reading.locator('.callout')).toHaveCount(2);
  await expect(reading.locator('table')).toHaveCount(1);
  await expect(reading.locator('.katex').first()).toBeAttached({ timeout: 20_000 });
  // The grammar loads on first use, so tokens appear shortly after the block does.
  await expect.poll(() => reading.locator('.md-code-block[data-lang="js"] code span').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(reading.locator('svg[id^="mermaid"], .mermaid svg, svg[aria-roledescription]').first()).toBeAttached({ timeout: 20_000 });
  await expect(reading.locator('.md-footnote-ref a').first()).toBeAttached();
  await expect(reading.locator('.internal-embed.mod-note')).toContainText('roast within two minutes', { timeout: 10_000 });
  // The embedded image loads through vault:// for both kinds.
  await expect.poll(() => page.evaluate(() => {
    const img = [...document.querySelectorAll<HTMLImageElement>('.md-view[data-mode="reading"] img')].find((i) => /roast-curve\.png/.test(i.src));
    return img?.naturalWidth ?? -1;
  }), { timeout: 20_000 }).toBe(3);
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.patchState({ mode: 'live' }));
}

export async function attachmentViewers(page: Page): Promise<void> {
  await page.evaluate(() => window.__tessera!.workspace.openFile('Attachments/bean-closeup.png'));
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLImageElement>('.vw-image img')?.naturalWidth ?? -1), { timeout: 15_000 }).toBe(4);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Attachments/logo.svg'));
  await expect.poll(() => page.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>('.vw-image img');
    return !!img && /logo\.svg/.test(img.src) && img.naturalWidth > 0;
  }), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Attachments/sourcing-guide.pdf'));
  const frame = page.locator('.vw-pdf iframe');
  await expect(frame).toBeVisible({ timeout: 15_000 });
  const src = await frame.getAttribute('src');
  expect(src).toBeTruthy();
  // The viewer loads the file through the same URL scheme as images, so its bytes must arrive intact.
  const head = await page.evaluate(async (u) => {
    const res = await fetch(u!);
    return { status: res.status, magic: new TextDecoder().decode((await res.arrayBuffer()).slice(0, 5)) };
  }, src);
  expect(head).toEqual({ status: 200, magic: '%PDF-' });
}

export async function readingCheckbox(page: Page, io: Io): Promise<void> {
  const path = 'Green coffee buying/Buying checklist.md';
  await openNote(page, path, 'reading');
  const boxes = page.locator('.md-view[data-mode="reading"]:visible .md-rendered input.task-list-item-checkbox');
  await expect(boxes).toHaveCount(4);
  await boxes.first().click();
  await expect.poll(() => io.read(path), { timeout: 20_000 }).toContain('- [x] Request a sample');
  expect(await io.read(path)).toContain('- [ ] Cup the sample twice');
}

export async function crlfKeepsLineEnds(page: Page, io: Io): Promise<void> {
  const path = 'Edge cases/Crlf note.md';
  await openNote(page, path, 'source');
  await typeAtEnd(page, 'Added in the app.');
  await expect.poll(() => io.read(path), { timeout: 20_000 }).toContain('Added in the app.');
  const text = await io.read(path);
  expect(text.startsWith('# Crlf note\r\n\r\nThis note uses Windows line ends.\r\nSecond line.\r\n')).toBe(true);
  expect(text.replace(/\r\n/g, '')).not.toContain('\n');
}

export async function bomKeepsMark(page: Page, io: Io): Promise<void> {
  const path = 'Edge cases/Bom note.md';
  await openNote(page, path, 'source');
  await typeAtEnd(page, 'Added after the mark.');
  await expect.poll(() => io.read(path), { timeout: 20_000 }).toContain('Added after the mark.');
  const bytes = (await io.readBytes(path))!;
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(Buffer.from(bytes.subarray(3)).toString('utf8').startsWith('# Bom note\n')).toBe(true);
}

export async function longNoteEdits(page: Page, io: Io, facts: Facts): Promise<void> {
  const path = 'Archive/Long roast log.md';
  await openNote(page, path, 'source');
  await expect(editor(page)).toContainText('Roast log entry 0001');
  expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.lineCount())).toBe(facts.longNoteLines + 1);
  await typeAtEnd(page, 'Closing entry typed at the end.');
  await expect(editor(page)).toContainText('Closing entry typed at the end.');
  expect(await page.locator('.cm-scroller:visible').first().evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  await expect.poll(async () => (await io.read(path)).endsWith('\nClosing entry typed at the end.'), { timeout: 20_000 }).toBe(true);
  const lines = (await io.read(path)).split('\n');
  expect(lines).toHaveLength(facts.longNoteLines + 1);
  expect(lines[2]).toContain('Roast log entry 0001');
}

// ---- Explorer ----------------------------------------------------------------------------------

export async function explorerCreate(page: Page, io: Io): Promise<void> {
  const before = new Set(await io.files());
  await page.locator('[data-testid=fx-new-note]').click();
  await expect.poll(() => activeFile(page), { timeout: 15_000 }).toMatch(/Untitled.*\.md$/);
  const created = (await activeFile(page))!;
  await expect.poll(() => io.exists(created), { timeout: 20_000 }).toBe(true);
  expect(before.has(created)).toBe(false);
  await page.locator('.fx-toolbar button[aria-label="New folder"]').click();
  const input = page.locator('.fx-rename');
  await expect(input).toBeFocused({ timeout: 10_000 });
  await input.fill('Cold storage');
  await page.keyboard.press('Enter');
  // The explorer creates the folder next to the note it has focused, which is the note just created.
  const folder = `${created.includes('/') ? created.slice(0, created.lastIndexOf('/') + 1) : ''}Cold storage`;
  await expect.poll(() => page.evaluate((f) => window.__tessera!.vault.get(f)?.isFolder ?? false, folder), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => io.isFolder(folder), { timeout: 20_000 }).toBe(true);
}

export async function explorerRenameUpdatesLinks(page: Page, io: Io): Promise<void> {
  await seedNote(page, 'Scratch/Rename target.md', '# Rename target\n');
  await seedNote(page, 'Scratch/Rename source.md', 'See [[Rename target]] and [[Rename target|the target]].\n');
  const target = await showRow(page, 'Scratch/Rename target.md');
  await target.click({ button: 'right' });
  await expect(page.locator('.menu').first()).toBeVisible();
  await pickMenu(page, 'Rename');
  const input = page.locator('.fx-rename');
  await expect(input).toBeFocused();
  await input.fill('Renamed target');
  await page.keyboard.press('Enter');
  await expect.poll(() => io.exists('Scratch/Renamed target.md'), { timeout: 20_000 }).toBe(true);
  expect(await io.exists('Scratch/Rename target.md')).toBe(false);
  await expect.poll(() => io.read('Scratch/Rename source.md'), { timeout: 20_000 }).toBe('See [[Renamed target]] and [[Renamed target|the target]].\n');
}

export async function explorerMove(page: Page, io: Io): Promise<void> {
  await seedNote(page, 'Scratch/Move me.md', '# Move me\n');
  await openNote(page, 'Scratch/Move me.md', 'source');
  await exec(page, 'app:move-file');
  const input = page.locator('.suggest-input');
  await expect(input).toBeFocused({ timeout: 10_000 });
  await input.fill('Projects');
  await expect(page.locator('.suggest-item').first()).toContainText('Projects');
  await page.keyboard.press('Enter');
  await expect.poll(() => io.exists('Projects/Move me.md'), { timeout: 20_000 }).toBe(true);
  expect(await io.exists('Scratch/Move me.md')).toBe(false);
  expect(await io.read('Projects/Move me.md')).toBe('# Move me\n');
}

export async function explorerDuplicate(page: Page, io: Io): Promise<void> {
  await seedNote(page, 'Scratch/Duplicate me.md', '# Duplicate me\n\nBody text.\n');
  await openNote(page, 'Scratch/Duplicate me.md', 'source');
  await exec(page, 'app:duplicate-file');
  await expect.poll(() => io.exists('Scratch/Duplicate me 1.md'), { timeout: 20_000 }).toBe(true);
  expect(await io.read('Scratch/Duplicate me 1.md')).toBe(await io.read('Scratch/Duplicate me.md'));
}

/** Deletes with the vault's trash mode; returns where the file went so the spec can state it per kind. */
export async function explorerDelete(page: Page, io: Io): Promise<string> {
  await seedNote(page, 'Scratch/Delete me.md', '# Delete me\n');
  await page.evaluate(() => { const f = window.__tessera!.settings; f.set('files', 'trash', 'vault'); f.set('files', 'confirmDelete', false); });
  await openNote(page, 'Scratch/Delete me.md', 'source');
  await exec(page, 'app:delete-file');
  await expect.poll(() => io.exists('Scratch/Delete me.md'), { timeout: 20_000 }).toBe(false);
  await expect.poll(() => io.exists('.trash/Delete me.md'), { timeout: 20_000 }).toBe(true);
  expect(await io.read('.trash/Delete me.md')).toBe('# Delete me\n');
  return '.trash/Delete me.md';
}

export async function explorerSortAndCollapse(page: Page): Promise<void> {
  const names = () => page.locator('.fx-row[data-path^="People/"] .fx-name').allTextContents();
  const collapseAll = page.locator('.fx-toolbar button[aria-label="Collapse all"]');
  if (await collapseAll.count()) await collapseAll.click();
  await expect(page.locator('.fx-row[data-path*="/"]')).toHaveCount(0, { timeout: 10_000 });
  await row(page, 'People').click();
  await expect(row(page, 'People/Wei Chen.md')).toBeVisible();
  const ascending = await names();
  expect(ascending).toHaveLength(10);
  await page.locator('.fx-toolbar button[aria-label="Change sort order"]').click();
  await pickMenu(page, 'File name (Z to A)');
  await expect.poll(names).toEqual([...ascending].reverse());
  await page.locator('.fx-toolbar button[aria-label="Change sort order"]').click();
  await pickMenu(page, 'File name (A to Z)');
  await expect.poll(names).toEqual(ascending);
  await page.locator('.fx-toolbar button[aria-label="Collapse all"]').click();
  await expect(page.locator('.fx-row[data-path*="/"]')).toHaveCount(0, { timeout: 10_000 });
}

// ---- Links, backlinks, hover -----------------------------------------------------------------------

export async function followLinks(page: Page): Promise<void> {
  await openNote(page, 'Link zoo.md', 'reading');
  await page.locator('.md-view[data-mode="reading"]:visible .md-reading > .md-rendered a.internal-link[data-href="Origin guide"]').first().click();
  await expect.poll(() => activeFile(page)).toBe('Reference/Origin guide.md');
  for (const link of ['Origin guide#Ethiopia', 'Origin guide#^washed-note']) {
    await openNote(page, 'Link zoo.md', 'reading');
    await page.evaluate((l) => window.__tessera!.workspace.openLink(l, 'Link zoo.md'), link);
    await expect.poll(() => activeFile(page), { message: link }).toBe('Reference/Origin guide.md');
  }
  // A heading link scrolls reading view to the heading.
  await openNote(page, 'Link zoo.md', 'reading');
  await page.evaluate(() => window.__tessera!.workspace.openLink('Origin guide#Ethiopia', 'Link zoo.md', { state: { mode: 'reading' } }));
  await expect(page.locator('.md-view[data-mode="reading"]:visible .md-reading > .md-rendered h2', { hasText: 'Ethiopia' }).first()).toBeInViewport({ timeout: 10_000 });
}

export async function createNoteFromUnresolvedLink(page: Page, io: Io): Promise<void> {
  await seedNote(page, 'Scratch/Link source.md', 'Maybe [[Autumn blend ideas]] later.\n');
  expect(await io.exists('Autumn blend ideas.md')).toBe(false);
  await page.evaluate(() => window.__tessera!.workspace.openLink('Autumn blend ideas', 'Scratch/Link source.md'));
  await expect.poll(() => io.exists('Autumn blend ideas.md'), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => activeFile(page)).toBe('Autumn blend ideas.md');
}

export async function backlinksAndOutgoing(page: Page, facts: Facts): Promise<unknown> {
  await openNote(page, 'Reference/Origin guide.md');
  await page.evaluate(() => window.__tessera!.workspace.revealPane('backlinks'));
  await expect(page.locator('.bl-file')).toHaveCount(facts.originGuideBacklinkNotes, { timeout: 20_000 });
  await page.locator('.ps-section-toggle', { hasText: /unlinked mentions/i }).click();
  await expect(page.locator('.bl-unlinked').first()).toContainText('this note never links to it', { timeout: 20_000 });

  await openNote(page, 'Link zoo.md');
  await page.evaluate(() => window.__tessera!.workspace.revealPane('outgoing-links'));
  await expect(page.locator('.og-row.is-unresolved')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator('.og-row.is-unresolved', { hasText: 'Cupping rubric' })).toBeVisible();
  const outgoing = await page.locator('.og-row').count();
  expect(outgoing).toBeGreaterThan(6);
  const counts = await page.evaluate(() => {
    const m = window.__tessera!.metadata;
    return { resolved: [...(m.resolvedLinks.get('Link zoo.md') ?? [])].length, unresolved: [...(m.unresolvedLinks.get('Link zoo.md') ?? [])].length };
  });
  expect(counts.unresolved).toBe(2);
  return { outgoing, ...counts };
}

export async function hoverPreview(page: Page): Promise<void> {
  await openNote(page, 'Link zoo.md', 'reading');
  const link = page.locator('.md-view[data-mode="reading"]:visible .md-reading > .md-rendered a.internal-link[data-href="Origin guide"]').first();
  await link.hover();
  await expect(page.locator('.md-hover-card-title')).toContainText('Origin guide', { timeout: 10_000 });
  await expect(page.locator('.md-hover-card-body')).toContainText('Where Northlight', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 0);
}

export async function linkAutocomplete(page: Page): Promise<void> {
  await seedNote(page, 'Scratch/Autocomplete target.md', 'Start: ');
  await openNote(page, 'Scratch/Autocomplete target.md', 'source');
  await typeAtEnd(page, '[[Origin');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('Origin guide', { timeout: 10_000 });
  await page.keyboard.press('Escape');
}

// ---- Search, tags, properties ----------------------------------------------------------------------------

async function search(page: Page, query: string): Promise<Locator> {
  await page.evaluate(() => window.__tessera!.workspace.revealPane('search'));
  const input = page.locator('.sr-input-field');
  await expect(input).toBeVisible();
  await input.fill(query);
  return page.locator('.sr-file');
}

export async function searchPane(page: Page, facts: Facts): Promise<unknown> {
  await page.evaluate(() => window.__tessera!.metadata.ready);
  const word = await search(page, 'yirgacheffe');
  await expect(word).toHaveCount(facts.yirgacheffeNotes, { timeout: 20_000 });
  const engine = await page.evaluate(async () => (await window.__tessera!.search.search('yirgacheffe')).map((r) => r.path).sort());
  expect(engine).toHaveLength(facts.yirgacheffeNotes);
  await expect(await search(page, 'yirgacheffe path:Suppliers')).toHaveCount(facts.yirgacheffeSupplierNotes, { timeout: 20_000 });
  const tag = await search(page, 'tag:#origin/ethiopia');
  await expect(tag).toHaveCount(facts.tagNotes['#origin/ethiopia'], { timeout: 20_000 });
  // A result opens the note at the match.
  await search(page, 'yirgacheffe');
  await expect(page.locator('.sr-match mark').first()).toHaveText(/yirgacheffe/i, { timeout: 20_000 });
  await page.locator('.sr-match').first().click();
  await expect.poll(() => activeFile(page)).not.toBeNull();
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getSelection() ?? ''), { timeout: 10_000 }).toMatch(/yirgacheffe/i);
  return { word: engine, tag: await tag.count() };
}

export async function tagsPane(page: Page, facts: Facts): Promise<unknown> {
  await page.evaluate(() => window.__tessera!.metadata.ready);
  const counts = await page.evaluate(() => Object.fromEntries([...window.__tessera!.metadata.tagCounts()].filter(([t]) => /^#(roast|origin)/.test(t))));
  for (const [tag, n] of Object.entries(facts.tagNotes)) expect(counts[tag], tag).toBe(n);
  await page.evaluate(() => window.__tessera!.workspace.revealPane('tags'));
  const origin = page.locator('.tg-row', { hasText: 'origin' }).first();
  await expect(origin).toBeVisible({ timeout: 15_000 });
  await expect(origin).toContainText(String(facts.tagNotes['#origin']));
  await origin.locator('.tg-chevron').click();
  await expect(page.locator('.tg-row', { hasText: 'ethiopia' })).toBeVisible();
  await page.locator('.tg-row', { hasText: 'ethiopia' }).click();
  await expect(page.locator('.sr-input-field')).toHaveValue('tag:#origin/ethiopia');
  await expect(page.locator('.sr-file')).toHaveCount(facts.tagNotes['#origin/ethiopia'], { timeout: 20_000 });
  return counts;
}

export async function propertyTypes(page: Page): Promise<unknown> {
  await page.evaluate(() => window.__tessera!.metadata.ready);
  const types = await page.evaluate(() => {
    const names = window.__tessera!.metadata.propertyNames();
    return Object.fromEntries(['headline', 'categories', 'batch_count', 'reviewed', 'review_date', 'review_time', 'tags', 'aliases', 'roast_level', 'batch_kg', 'roast_date', 'roasted', 'url'].map((n) => [n, names.get(n)?.type ?? null]));
  });
  expect(types).toEqual({
    headline: 'text', categories: 'multitext', batch_count: 'number', reviewed: 'checkbox', review_date: 'date', review_time: 'datetime', tags: 'tags', aliases: 'aliases',
    roast_level: 'text', batch_kg: 'number', roast_date: 'date', roasted: 'checkbox', url: 'text',
  });
  return types;
}

export async function propertyEdits(page: Page, io: Io): Promise<void> {
  const path = 'Reference/Property showcase.md';
  await openNote(page, path);
  await page.evaluate(() => window.__tessera!.workspace.revealPane('file-properties'));
  await expect(page.locator('.pr-row')).toHaveCount(8, { timeout: 15_000 });
  const text = page.getByLabel('headline', { exact: true });
  await text.fill('Edited headline');
  await text.press('Enter');
  await expect.poll(() => io.read(path), { timeout: 20_000 }).toContain('headline: Edited headline');
  const list = page.getByLabel('categories', { exact: true });
  await list.fill('tasting');
  await list.press('Enter');
  await expect.poll(() => io.read(path), { timeout: 20_000 }).toMatch(/categories:[\s\S]*tasting/);
  const number = page.getByLabel('batch_count', { exact: true });
  await number.fill('13');
  await number.press('Enter');
  await expect.poll(() => io.read(path), { timeout: 20_000 }).toContain('batch_count: 13');
  const saved = await io.read(path);
  // Only the edited keys change; the rest of the block and the body survive.
  expect(saved).toContain('reviewed: true');
  expect(saved).toContain('review_date: 2026-03-02');
  expect(saved).toContain('# Property showcase');
}

// ---- Graph, canvas, database ------------------------------------------------------------------------------

export async function graphView(page: Page): Promise<unknown> {
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
  const status = page.locator('.gr-status').first();
  await expect(status).toContainText('nodes', { timeout: 30_000 });
  await expect.poll(async () => Number(((await status.locator('.gr-stat').first().textContent()) ?? '').replace(/[^\d]/g, '')), { timeout: 30_000 }).toBeGreaterThan(100);
  return { nodes: await status.locator('.gr-stat').nth(0).textContent(), links: await status.locator('.gr-stat').nth(1).textContent() };
}

async function dblclickEmptyCanvas(page: Page): Promise<void> {
  const box = (await page.locator('.cv-viewport').boundingBox())!;
  await page.mouse.dblclick(box.x + box.width - 160, box.y + box.height - 140);
}

export async function canvasEdits(page: Page, io: Io, path = 'Boards/Roast week.canvas'): Promise<void> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
  await expect(page.locator('.cv-node')).toHaveCount(4, { timeout: 20_000 });
  await expect(page.locator('.cv-edge')).toHaveCount(3);
  await expect(page.locator('.cv-node[data-node-id="quarter"]')).toContainText('Roast plan Q1', { timeout: 15_000 });
  await expect(page.locator('.cv-node[data-node-id="guide"]')).toBeVisible();
  await page.waitForTimeout(400);
  const before = JSON.parse(await io.read(path)) as { nodes: { id: string; x: number }[] };
  // Move the first card.
  const card = page.locator('.cv-node[data-node-id="plan"]');
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 40, { steps: 6 });
  await page.mouse.up();
  // A text card from a double click on empty space.
  await dblclickEmptyCanvas(page);
  await expect(page.locator('.cv-textarea')).toBeFocused({ timeout: 10_000 });
  await page.keyboard.type('Added from the parity spec');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cv-node')).toHaveCount(5);
  await expect.poll(async () => (await io.read(path)).includes('Added from the parity spec'), { timeout: 20_000 }).toBe(true);
  const saved = JSON.parse(await io.read(path)) as { nodes: { id: string; x: number; text?: string }[]; edges: unknown[] };
  expect(saved.nodes).toHaveLength(5);
  expect(saved.edges).toHaveLength(3);
  expect(saved.nodes.find((n) => n.text === 'Added from the parity spec')).toBeTruthy();
  expect(saved.nodes.find((n) => n.id === 'plan')!.x).not.toBe(before.nodes.find((n) => n.id === 'plan')!.x);
}

const sidebars = (page: Page, open: boolean) =>
  page.evaluate((o) => {
    const ws = window.__tessera!.workspace as unknown as { toggleSidebar(side: 'left' | 'right', open: boolean): void };
    ws.toggleSidebar('left', o);
    ws.toggleSidebar('right', o);
  }, open);

export async function databaseViews(page: Page, io: Io, facts: Facts): Promise<unknown> {
  // The view tabs collapse into a menu when the pane is narrow, so the database gets the full width.
  await sidebars(page, false);
  try {
    return await databaseViewsBody(page, io, facts);
  } finally {
    await sidebars(page, true);
  }
}

async function databaseViewsBody(page: Page, io: Io, facts: Facts): Promise<unknown> {
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Roasts/Roast batches.base'));
  // The table mounts only the rows in view, so the grid's own row count stands for the total.
  const grid = page.locator('.db-scroll[role="grid"]');
  const rows = page.locator('.db-tbody .db-tr:not(.db-group-tr)');
  await expect(grid).toHaveAttribute('aria-rowcount', String(facts.batches), { timeout: 30_000 });
  const folderNotes = await page.evaluate(() => window.__tessera!.vault.markdownFiles().filter((f) => f.path.startsWith('Roasts/Batches/')).map((f) => f.name).sort());
  expect(folderNotes).toHaveLength(facts.batches);
  expect(await rows.locator('.bs-filename').allTextContents()).toContain('Batch 01 Kaffa');
  // A trailing .db-tab with no text is the add-view button.
  await expect(page.locator('.db-tab', { hasText: /\S/ })).toHaveText(['All batches', 'By level', 'Schedule']);

  await page.locator('.db-tab', { hasText: 'By level' }).click();
  await expect(page.locator('.db-board')).toBeVisible({ timeout: 15_000 });
  // Each lane mounts the cards in view only and states its full size on every card.
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.db-lane')].reduce((n, lane) => n + Number(lane.querySelector('[aria-setsize]')?.getAttribute('aria-setsize') ?? 0), 0)), { timeout: 15_000 }).toBe(facts.batches);
  for (const lane of ['Light', 'Medium', 'Dark']) await expect(page.locator('.db-lane', { hasText: lane }).first()).toBeVisible();

  await page.locator('.db-tab', { hasText: 'Schedule' }).click();
  await expect(page.locator('.db-cal .db-cal-month')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.db-cal').getByText(`${facts.batches} entries`)).toBeVisible();

  await page.locator('.db-tab', { hasText: 'All batches' }).click();
  await expect(grid).toHaveAttribute('aria-rowcount', String(facts.batches));
  // Edit a text cell and a checkbox cell: only that note's frontmatter changes.
  const kaffa = 'Roasts/Batches/Batch 01 Kaffa.md';
  const before = await io.read(kaffa);
  const url = page.locator(`.db-tbody .db-tr[data-path="${kaffa}"] .db-td[data-col="url"]`);
  await url.dblclick();
  await expect(page.locator('.bs-editor')).toBeVisible({ timeout: 10_000 });
  await page.locator('.bs-editor').fill('https://example.org/northlight/edited');
  await page.keyboard.press('Enter');
  await expect.poll(() => io.read(kaffa), { timeout: 20_000 }).toContain('url: https://example.org/northlight/edited');
  expect((await io.read(kaffa)).replace(/^url: .*$/m, '')).toBe(before.replace(/^url: .*$/m, ''));
  const last = 'Roasts/Batches/Batch 24 Boquete.md';
  const check = page.locator(`.db-tbody .db-tr[data-path="${last}"] .db-td[data-col="roasted"] .db-check`);
  await grid.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await check.scrollIntoViewIfNeeded();
  await check.click();
  await expect.poll(() => io.read(last), { timeout: 20_000 }).toContain('roasted: true');
  // A new row creates a note in the database's folder.
  const filesBefore = new Set(await io.files());
  await page.locator('.db-new-row-btn').click();
  await expect(grid).toHaveAttribute('aria-rowcount', String(facts.batches + 1), { timeout: 20_000 });
  await expect.poll(async () => (await io.files()).filter((f) => !filesBefore.has(f)), { timeout: 20_000 }).toHaveLength(1);
  const created = (await io.files()).find((f) => !filesBefore.has(f))!;
  expect(created).toMatch(/^Roasts\/Batches\/.+\.md$/);
  return { rows: facts.batches, folderNotes: folderNotes.length };
}

// ---- Workflow ---------------------------------------------------------------------------------------------------

export const localDate = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export async function dailyNotesAndCalendar(page: Page, io: Io): Promise<void> {
  const today = `Daily/${localDate()}.md`;
  expect(await io.exists(today)).toBe(false);
  await exec(page, 'daily-notes:open-today');
  await expect.poll(() => io.exists(today), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => activeFile(page)).toBe(today);
  const text = await io.read(today);
  expect(text).toMatch(/^# \w+, \w+ \d+\n/);
  expect(text).toContain('Created from the daily template.');
  await page.evaluate(() => window.__tessera!.workspace.revealPane('calendar'));
  await expect(page.locator('.cal-grid')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.cal-day[aria-current="date"]')).toHaveAttribute('aria-label', /has a daily note/, { timeout: 15_000 });
  // The fixed week from the vault is reachable through the previous-note command.
  await exec(page, 'daily-notes:open-previous');
  await expect.poll(() => activeFile(page)).toMatch(/^Daily\/2026-03-0[2-8]\.md$/);
}

export async function templatesInsert(page: Page, io: Io): Promise<void> {
  await seedNote(page, 'Scratch/Template target.md', '');
  await openNote(page, 'Scratch/Template target.md', 'source');
  await editor(page).click();
  await exec(page, 'templates:insert');
  const input = page.locator('.suggest-input');
  await expect(input).toBeFocused({ timeout: 10_000 });
  await expect(page.locator('.suggest-item')).toHaveCount(2);
  await input.fill('Tasting');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toContainText('## Aroma', { timeout: 10_000 });
  await expect.poll(() => io.read('Scratch/Template target.md'), { timeout: 20_000 }).toContain('## Aroma');
  expect(await io.read('Scratch/Template target.md')).toContain('# Template target');
}

export async function bookmarks(page: Page, io: Io): Promise<void> {
  await openNote(page, 'Home.md');
  await exec(page, 'bookmarks:bookmark-current-file');
  await page.evaluate(() => window.__tessera!.workspace.revealPane('bookmarks'));
  await expect(page.locator('.bk-row', { hasText: 'Home' })).toBeVisible({ timeout: 10_000 });
  // On a remote vault the write goes through the settings queue, so allow a short wait.
  await expect.poll(() => io.read('.tessera/bookmarks.json'), { timeout: 20_000 }).toContain('Home.md');
}

export async function outlineAndStatus(page: Page): Promise<unknown> {
  await openNote(page, 'Reference/Origin guide.md', 'source');
  await page.evaluate(() => window.__tessera!.workspace.revealPane('outline'));
  await expect(page.locator('.ou-row')).toHaveCount(6, { timeout: 15_000 });
  const text = await editorText(page);
  const line = text.split('\n').findIndex((l) => l === '## Colombia');
  await page.locator('.ou-row', { hasText: 'Colombia' }).click();
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getCursor().line), { timeout: 10_000 }).toBe(line);
  const words = page.locator('.ed-word-count');
  await expect(words).toHaveText(/^\d+ words? · \d+ characters?$/, { timeout: 10_000 });
  return { rows: 6, words: await words.textContent() };
}

const PASTE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8Dwn4GBgYEJRDAAAB4EAQkHGS8JAAAAAElFTkSuQmCC';

export async function pasteImage(page: Page, io: Io): Promise<void> {
  await seedNote(page, 'Scratch/Paste target.md', 'Image below:\n\n');
  await openNote(page, 'Scratch/Paste target.md', 'source');
  await editor(page).click();
  await page.keyboard.press(`${MOD}+End`);
  const before = new Set(await io.files());
  await page.evaluate((png) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'pasted.png', { type: 'image/png' }));
    window.__tessera!.workspace.activeEditor()!.cm.contentDOM.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, PASTE_PNG);
  await expect.poll(async () => (await io.files()).filter((f) => !before.has(f) && f.endsWith('.png')), { timeout: 20_000 }).toHaveLength(1);
  const saved = (await io.files()).find((f) => !before.has(f) && f.endsWith('.png'))!;
  const bytes = (await io.readBytes(saved))!;
  expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(await editorText(page)).toContain(`![[${saved.split('/').pop()}]]`);
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.patchState({ mode: 'live' }));
  await expect.poll(() => page.evaluate((name) => {
    const img = [...document.querySelectorAll<HTMLImageElement>('.cm-content img')].find((i) => i.src.includes(encodeURIComponent(name)) || i.src.includes(name));
    return img?.naturalWidth ?? -1;
  }, saved.split('/').pop()!), { timeout: 20_000 }).toBe(2);
}

export async function exportCopiesHtml(page: Page, readClipboard: () => Promise<string>): Promise<void> {
  await openNote(page, 'Reference/Syntax tour.md');
  await exec(page, 'export:copy-html-source');
  await expect.poll(readClipboard, { timeout: 20_000 }).toContain('Syntax tour');
  const html = await readClipboard();
  expect(html).toContain('<table');
  expect(html).toContain('roast within two minutes');
}

// ---- Differences between kinds ---------------------------------------------------------------------------------

export interface Differences {
  revealCommand: boolean;
  revealMenuItem: boolean;
  systemTrash: boolean;
  remoteStatusItem: number;
  syncCommand: boolean;
}

export async function observeDifferences(page: Page): Promise<Differences> {
  await openNote(page, 'Home.md');
  const revealCommand = await page.evaluate(() => window.__tessera!.commands.get('app:reveal-in-finder')?.check?.(true) === true);
  const systemTrash = await page.evaluate(() => typeof window.__tessera!.fs.systemTrash === 'function');
  const syncCommand = await page.evaluate(() => !!window.__tessera!.commands.get('sync:setup'));
  const remoteStatusItem = await page.locator('.rv-status').count();
  const target = await showRow(page, 'Home.md');
  await target.click({ button: 'right' });
  await expect(page.locator('.menu').first()).toBeVisible();
  const revealMenuItem = (await page.locator('.menu-item', { hasText: /Reveal in Finder|Show in system explorer/ }).count()) > 0;
  await page.keyboard.press('Escape');
  return { revealCommand, revealMenuItem, systemTrash, remoteStatusItem, syncCommand };
}

// ---- External changes -------------------------------------------------------------------------------------------

export const SEEN_WITHIN_MS = { local: 5_000, remote: 35_000 } as const;

/** Presses Rescan in the remote status panel, then closes it. */
export async function rescanRemote(page: Page): Promise<void> {
  await page.locator('.rv-status').click();
  const panel = page.getByRole('dialog', { name: 'Remote vault' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Rescan' }).click();
  await expect(panel.getByRole('button', { name: 'Rescan' })).toBeEnabled({ timeout: 30_000 });
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
}

/** Waits for `cond`: 5 s on a local vault; on a remote one 5 s, then a rescan, then up to 35 s. */
export async function untilSeen(page: Page, kind: Kind, cond: () => Promise<boolean>): Promise<void> {
  const first = await expect.poll(cond, { timeout: 5_000 }).toBe(true).then(() => true, () => false);
  if (first) return;
  if (kind === 'local') throw new Error('the app did not notice the change within 5 s');
  await rescanRemote(page);
  await expect.poll(cond, { timeout: SEEN_WITHIN_MS.remote }).toBe(true);
}

export async function externalChanges(page: Page, io: Io): Promise<void> {
  const note = 'Projects/Roaster maintenance.md';
  await openNote(page, note, 'source');
  await io.write(note, '# Roaster maintenance\n\nRewritten from outside the app.\n');
  await untilSeen(page, io.kind, async () => (await editorText(page)).includes('Rewritten from outside the app.'));

  await io.write('External root note.md', '# External root note\n');
  await untilSeen(page, io.kind, () => page.evaluate(() => window.__tessera!.vault.exists('External root note.md')));
  await expect(row(page, 'External root note.md')).toBeVisible({ timeout: 10_000 });

  await io.remove('Projects/Cupping app.md');
  await untilSeen(page, io.kind, () => page.evaluate(() => !window.__tessera!.vault.exists('Projects/Cupping app.md')));
}

export { delay };
