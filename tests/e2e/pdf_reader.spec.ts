import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot } from './skin_acceptance_support';
import { openGuide, PDF_PATH, selectPhrase, waitForPages, writePdf } from './pdf_support';
import { makeSyntheticPdf, truncatePdf } from '../../src/features/pdf/synthetic';

const SHOTS = process.env.PDF_SHOTS;
const SIDECAR = 'Fieldwork/Field guide.annotations.md';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const pageNo = (page: Page) => page.locator('.pdf-page-input').inputValue();
const readSidecar = (page: Page) => page.evaluate((p) => (window.__tessera!.vault.exists(p) ? window.__tessera!.vault.read(p) : ''), SIDECAR);
const bytesHash = (page: Page, path: string) =>
  page.evaluate(async (p) => {
    const b = await window.__tessera!.vault.readBinary(p);
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>));
    return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
  }, path);

async function highlight(page: Page, n: number, phrase: string, key = 'h') {
  await selectPhrase(page, n, phrase);
  await expect(page.locator('.pdf-sel-pop')).toBeVisible();
  await page.keyboard.press(key);
}

test('opens a PDF in the reader with selectable text and no network requests', async ({ app: page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith('http://localhost:4173/')) external.push(r.url());
  });
  await openGuide(page);
  await expect(page.locator('.pdf-page-total')).toHaveText('/ 12');
  const text = await page.locator('.pdf-page[data-page="1"] .textLayer').textContent();
  expect(text).toContain('Tessera reads this synthetic document.');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/smoke-reader.png` });
  expect(external).toEqual([]);
});

test('highlights with a key, saves a sidecar and never changes the PDF bytes', async ({ app: page }) => {
  await openGuide(page);
  const before = await bytesHash(page, PDF_PATH);
  await highlight(page, 1, 'Tessera reads this synthetic document.');
  await expect(page.locator('.pdf-page[data-page="1"] .pdf-mark.is-highlight').first()).toBeVisible();
  await expect.poll(() => readSidecar(page), { timeout: 5000 }).toContain('> Tessera reads this synthetic document.');
  const sidecar = await readSidecar(page);
  expect(sidecar).toContain('annotation-target: "[[Fieldwork/Field guide.pdf]]"');
  expect(sidecar).toContain('[[Fieldwork/Field guide.pdf#page=1&annotation=');
  expect(await bytesHash(page, PDF_PATH)).toBe(before);
});

test('finds text across pages with a count, next and previous', async ({ app: page }) => {
  await openGuide(page);
  await page.locator('.pdf-scroll').focus();
  await page.keyboard.press(`${MOD}+f`);
  const input = page.locator('.pdf-find-input');
  await expect(input).toBeFocused();
  await input.fill('marker');
  await expect(page.locator('.pdf-find-count')).toHaveText('1 of 12', { timeout: 10_000 });
  await expect(page.locator('.pdf-find-mark.is-current')).toHaveCount(1);
  await input.press('Enter');
  await expect(page.locator('.pdf-find-count')).toHaveText('2 of 12');
  await expect.poll(() => pageNo(page)).toBe('2');
  await input.press('Shift+Enter');
  await expect(page.locator('.pdf-find-count')).toHaveText('1 of 12');
  await input.fill('no such phrase');
  await expect(page.locator('.pdf-find-count')).toHaveText('No matches');
  await input.press('Escape');
  await expect(page.locator('.pdf-findbar')).toHaveCount(0);
});

test('edits annotations from the sidebar: note, recolor, delete and undo', async ({ app: page }) => {
  await openGuide(page);
  await highlight(page, 1, 'Tessera reads this synthetic document.');
  await page.getByRole('button', { name: 'Annotations', exact: true }).click();
  const row = page.locator('.pdf-ann-row:not(.is-readonly)').first();
  await expect(row).toContainText('Tessera reads this synthetic document.');
  // The highlight already in the PDF is listed read-only.
  await expect(page.locator('.pdf-ann-group.is-embedded')).toContainText('Check this against the 2025 survey.');
  await row.click();
  const pop = page.locator('.pdf-ann-pop');
  await expect(pop).toBeVisible();
  await pop.locator('.pdf-pop-note').fill('Compare with the tide tables.');
  await expect.poll(() => readSidecar(page), { timeout: 5000 }).toContain('Compare with the tide tables.');
  await pop.getByRole('radio', { name: /Blue/ }).click();
  await expect.poll(() => readSidecar(page)).toContain('"color":"blue"');
  await expect(row).toHaveClass(/c-blue/);
  await pop.getByRole('button', { name: 'Delete (Delete)' }).click();
  await expect(page.locator('.pdf-ann-row:not(.is-readonly)')).toHaveCount(0);
  await expect.poll(() => readSidecar(page)).toContain('tessera-annotation-deleted');
  await page.locator('.pdf-scroll').focus();
  await page.keyboard.press(`${MOD}+z`);
  await expect(page.locator('.pdf-ann-row:not(.is-readonly)')).toHaveCount(1);
  await expect.poll(() => readSidecar(page)).toContain('Compare with the tide tables.');
});

test('follows note links, internal PDF links and back, and hands web links to the browser', async ({ app: page }) => {
  await openGuide(page);
  await page.evaluate(() => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((url: string) => void (window as unknown as { __opened: string[] }).__opened.push(url)) as unknown as typeof window.open;
  });
  // The first link on page 1 points at page 5.
  const link = page.locator('.pdf-page[data-page="1"] .pdf-link').first();
  await expect(link).toBeAttached();
  await link.click();
  await expect.poll(() => pageNo(page)).toBe('5');
  await page.evaluate(() => window.__tessera!.commands.execute('app:go-back'));
  await expect.poll(() => pageNo(page)).toBe('1');
  await page.locator('.pdf-page[data-page="1"] .pdf-link').nth(1).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened)).toEqual(['https://example.com/field-guide']);
  // A wikilink with a page target opens the reader at that page.
  await page.evaluate(() => window.__tessera!.workspace.openLink('Fieldwork/Field guide.pdf#page=9', ''));
  await expect.poll(() => pageNo(page)).toBe('9');
});

test('opens the outline and thumbnails and jumps to a page', async ({ app: page }) => {
  await openGuide(page);
  await page.getByRole('button', { name: 'Pages and outline' }).click();
  await expect(page.locator('.pdf-thumb').first()).toBeVisible();
  await expect(page.locator('.pdf-thumb.is-current')).toHaveAttribute('aria-label', 'Page 1');
  await page.locator('.pdf-thumb[aria-label="Page 3"]').click();
  await expect.poll(() => pageNo(page)).toBe('3');
  await page.getByRole('tab', { name: 'Contents' }).click();
  await page.locator('.pdf-outline-title', { hasText: 'Results' }).click();
  await expect.poll(() => pageNo(page)).toBe('7');
  await page.locator('.pdf-page-input').fill('11');
  await page.locator('.pdf-page-input').press('Enter');
  await expect.poll(() => pageNo(page)).toBe('11');
  // The tab's back and forward step through these jumps before the tab's file history.
  const step = (dir: 'goBack' | 'goForward') => page.evaluate((d) => window.__tessera!.workspace.activeLeaf()![d](), dir);
  await step('goBack');
  await expect.poll(() => pageNo(page)).toBe('7');
  await step('goBack');
  await expect.poll(() => pageNo(page)).toBe('3');
  await step('goForward');
  await expect.poll(() => pageNo(page)).toBe('7');
});

test('extracts highlights to a note with links back and lists it as a linked note', async ({ app: page }) => {
  await openGuide(page);
  await highlight(page, 1, 'Tessera reads this synthetic document.');
  await expect.poll(() => readSidecar(page)).toContain('Tessera reads');
  await page.evaluate(() => window.__tessera!.commands.execute('pdf:extract-highlights'));
  const note = 'Fieldwork/Field guide highlights.md';
  await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.exists(p), note), { timeout: 5000 }).toBe(true);
  const text = await page.evaluate((p) => window.__tessera!.vault.read(p), note);
  expect(text).toContain('Tessera reads this synthetic document.');
  expect(text).toMatch(/\[\[(Fieldwork\/)?Field guide\.pdf#page=1&annotation=[\w-]+\|p\. 1\]\]/);
  // Back in the PDF, the linked-notes tab shows the new note.
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), PDF_PATH);
  await waitForPages(page);
  await page.getByRole('button', { name: 'Annotations', exact: true }).click();
  await page.getByRole('tab', { name: /Linked notes/ }).click();
  await expect(page.locator('.pdf-bl-note', { hasText: 'Field guide highlights' })).toBeVisible({ timeout: 5000 });
});

test('embeds a page and an annotation in a note', async ({ app: page }) => {
  await openGuide(page);
  await highlight(page, 1, 'Tessera reads this synthetic document.');
  await expect.poll(() => readSidecar(page)).toContain('annotation=');
  const id = (await readSidecar(page)).match(/annotation=([\w-]+)/)![1];
  await page.evaluate(async (ann) => {
    const app = window.__tessera!;
    await app.vault.create('Fieldwork/Embeds.md', `# Embeds\n\n![[Field guide.pdf#page=2]]\n\n![[Field guide.pdf#page=1&annotation=${ann}]]\n`);
    await app.workspace.openFile('Fieldwork/Embeds.md', { state: { mode: 'reading' } });
  }, id);
  await expect(page.locator('.pdf-embed canvas')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator('.pdf-embed-caption', { hasText: 'page 2 of 12' })).toBeVisible();
  await expect(page.locator('.pdf-embed-quote')).toContainText('Tessera reads this synthetic document.');
});

test('remembers the reading position per file', async ({ app: page }) => {
  await openGuide(page);
  await page.locator('.pdf-page-input').fill('8');
  await page.locator('.pdf-page-input').press('Enter');
  await expect.poll(() => pageNo(page)).toBe('8');
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Glass basin field journal.md'));
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), PDF_PATH);
  await waitForPages(page);
  await expect.poll(() => pageNo(page)).toBe('8');
});

test('explains encrypted and damaged files instead of failing', async ({ app: page }) => {
  await boot(page, 'light');
  await writePdf(page, 'Fieldwork/Locked.pdf', { pages: 2, userPassword: 'tide' });
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Locked.pdf'));
  await expect(page.locator('.pdf-error')).toContainText('protected with a password');
  const broken = Buffer.from(truncatePdf(makeSyntheticPdf({ pages: 3 }), 0.3)).toString('base64');
  await page.evaluate(async (b64) => {
    const app = window.__tessera!;
    await app.vault.create('Fieldwork/Broken.pdf', Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    await app.workspace.openFile('Fieldwork/Broken.pdf');
  }, broken);
  await expect(page.locator('.pdf-error')).toContainText(/damaged|could not/i);
});

test('adds PDF text to vault search when the setting is on', async ({ app: page }) => {
  await openGuide(page);
  const hits = () => page.evaluate(async () => (await window.__tessera!.search.search('"Tessera reads this synthetic"')).map((r) => r.path));
  expect(await hits()).not.toContain(PDF_PATH);
  await page.evaluate(() => window.__tessera!.commands.execute('pdf:toggle-vault-search'));
  await expect.poll(hits, { timeout: 15_000 }).toContain(PDF_PATH);
  const line = await page.evaluate(async (p) => (await window.__tessera!.search.search('"page 4 marker"')).find((r) => r.path === p)?.matches[0]?.line, PDF_PATH);
  expect(line).toBe(3);
  await page.evaluate(() => window.__tessera!.commands.execute('pdf:toggle-vault-search'));
  await expect.poll(hits, { timeout: 5000 }).not.toContain(PDF_PATH);
});

test('marks an area by dragging and keeps marks on the page after rotating', async ({ app: page }) => {
  await openGuide(page);
  await page.locator('.pdf-scroll').focus();
  await page.keyboard.press('a');
  const box = (await page.locator('.pdf-page[data-page="1"]').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.pdf-page[data-page="1"] .pdf-mark.is-area')).toHaveCount(1);
  await expect.poll(() => readSidecar(page), { timeout: 5000 }).toContain('"type":"area"');
  const data = JSON.parse((await readSidecar(page)).match(/<!-- tessera-annotation (\{.*"type":"area".*\}) -->/)![1]);
  const [x1, y1, x2, y2] = data.rects[0] as number[];
  // About 20% to 50% across a 612-point page, and 30% to 45% down a 792-point page (PDF y grows upward).
  expect(x1).toBeGreaterThan(100);
  expect(x2).toBeLessThan(320);
  expect(y1).toBeGreaterThan(420);
  expect(y2).toBeLessThan(570);
  expect(await readSidecar(page)).toContain('#page=1&rect=');
  await page.keyboard.press('Escape');
  await page.locator('.pdf-scroll').focus();
  await page.keyboard.press('r');
  await expect.poll(async () => {
    const p = (await page.locator('.pdf-page[data-page="1"]').boundingBox())!;
    return p.width > p.height;
  }).toBe(true);
  const pageBox = (await page.locator('.pdf-page[data-page="1"]').boundingBox())!;
  const mark = (await page.locator('.pdf-page[data-page="1"] .pdf-mark.is-area').boundingBox())!;
  // Rotated a quarter turn clockwise, the area now sits in the upper half and right of center.
  expect(mark.x).toBeGreaterThan(pageBox.x + pageBox.width * 0.5);
  expect(mark.y + mark.height).toBeLessThan(pageBox.y + pageBox.height * 0.55);
});

test('keeps PDF text searchable after a reload without opening the PDF', async ({ app: page }) => {
  await openGuide(page);
  await page.evaluate(() => window.__tessera!.commands.execute('pdf:toggle-vault-search'));
  const hits = () => page.evaluate(async () => (await window.__tessera!.search.search('"page 12 marker"')).map((r) => r.path));
  await expect.poll(hits, { timeout: 15_000 }).toContain(PDF_PATH);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Glass basin field journal.md'));
  await page.waitForTimeout(1500);
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera?.search);
  await expect.poll(hits, { timeout: 15_000 }).toContain(PDF_PATH);
});

test('hostile text highlighted in a PDF renders inert in the sidecar and the extracted note', async ({ app: page }) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('evil.example')) requests.push(r.url());
  });
  await boot(page, 'light');
  // Short enough to stay on one line of the generated page, so one selection covers it.
  const hostile = '![[Glass basin field journal]] <img src=https://evil.example/b.png>';
  const second = '[x](https://evil.example/l) #tag $x$ %%c%%';
  await writePdf(page, 'Fieldwork/Hostile.pdf', { pages: 1, pageText: () => ['Intro line.', hostile, second] });
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Hostile.pdf'));
  await waitForPages(page);
  await highlight(page, 1, hostile);
  await highlight(page, 1, second);
  await expect.poll(() => page.evaluate(() => window.__tessera!.vault.exists('Fieldwork/Hostile.annotations.md'))).toBe(true);
  await page.evaluate(() => window.__tessera!.commands.execute('pdf:extract-highlights'));
  const note = 'Fieldwork/Hostile highlights.md';
  await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.exists(p), note), { timeout: 5000 }).toBe(true);
  for (const path of [note, 'Fieldwork/Hostile.annotations.md']) {
    await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { state: { mode: 'reading' } }), path);
    const view = page.locator('.md-reading').last();
    await expect(view).toContainText('![[Glass basin field journal]]');
    await expect(view).toContainText('[x](https://evil.example/l) #tag $x$ %%c%%');
    await expect(view.locator('img')).toHaveCount(0);
    await expect(view.locator('.internal-embed, .md-embed')).toHaveCount(0);
    // The only links are the ones Tessera wrote to the PDF (back links and the sidecar's target property), besides heading anchors.
    const hrefs = await view.locator('a').evaluateAll((as) => as.map((a) => `${a.getAttribute('data-href') ?? a.getAttribute('href') ?? ''} ${a.textContent}`));
    expect(hrefs.filter((h) => !/Hostile\.pdf/.test(h) && !/^#page-\d+ /.test(h))).toEqual([]);
  }
  await page.waitForTimeout(500);
  expect(requests).toEqual([]);
});

test('a PDF link or outline entry opens only web and mail addresses', async ({ app: page }) => {
  await boot(page, 'light');
  const unsafe = ['tessera://open?file=Secret', 'obsidian://new?file=Pwned&content=x', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<b>x</b>'];
  const safe = ['https://example.com/ok', 'mailto:someone@example.com'];
  const all = [...unsafe, ...safe];
  // One link per line down page 1, each 300 by 20 points.
  const rect = (i: number): [number, number, number, number] => [72, 700 - i * 40, 372, 720 - i * 40];
  await writePdf(page, 'Fieldwork/Links.pdf', {
    pages: 2,
    links: all.map((uri, i) => ({ page: 0, rect: rect(i), uri })),
    outline: [...all.map((uri) => ({ title: `Go ${uri.slice(0, 12)}`, page: 0, uri })), { title: 'Second page', page: 1 }],
  });
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[]; __uris: string[] };
    w.__opened = [];
    w.__uris = [];
    window.open = ((url: string) => void w.__opened.push(url)) as unknown as typeof window.open;
    window.addEventListener('tessera:open-uri', (e) => w.__uris.push(String((e as CustomEvent).detail?.url)), true);
  });
  const files = () => page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).sort());
  const before = await files();
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Links.pdf'));
  await waitForPages(page);
  const pg = page.locator('.pdf-page[data-page="1"]');
  await expect(pg.locator('.pdf-link').first()).toBeAttached();
  const box = (await pg.boundingBox())!;
  // Click each link's area, whether or not PDF.js kept a link element there.
  for (let i = 0; i < all.length; i++) {
    const [x1, , , y2] = rect(i);
    await page.mouse.click(box.x + ((x1 + 20) / 612) * box.width, box.y + ((792 - y2 + 10) / 792) * box.height);
  }
  const hrefs = await pg.locator('.pdf-link').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  expect(hrefs.filter((h) => h !== '#' && !/^(https?:|mailto:)/.test(h ?? ''))).toEqual([]);
  await page.getByRole('button', { name: 'Pages and outline' }).click();
  await page.getByRole('tab', { name: 'Contents' }).click();
  for (const uri of all) await page.locator('.pdf-outline-title', { hasText: `Go ${uri.slice(0, 12)}` }).click();
  await page.waitForTimeout(300);
  const seen = await page.evaluate(() => {
    const w = window as unknown as { __opened: string[]; __uris: string[] };
    return { opened: w.__opened, uris: w.__uris };
  });
  // Each safe address opens twice (link and outline entry); nothing else opens or reaches the URI handler.
  expect(seen.opened.sort()).toEqual([...safe, ...safe].sort());
  expect(seen.uris).toEqual([]);
  expect(await files()).toEqual(before);
});

test('the annotation popovers never cover the selected or marked text', async ({ app: page }) => {
  await openGuide(page);
  const overlap = () =>
    page.evaluate(() => {
      const pop = document.querySelector('.pdf-popover')!.getBoundingClientRect();
      const sel = window.getSelection();
      const marks = [...document.querySelectorAll('.pdf-mark.is-selected, .pdf-mark[aria-selected="true"]')].map((m) => m.getBoundingClientRect());
      const rects = sel && sel.rangeCount && !sel.isCollapsed ? [...sel.getRangeAt(0).getClientRects()] : marks;
      if (!rects.length) throw new Error('nothing selected');
      return rects.some((r) => r.width > 0 && r.left < pop.right && r.right > pop.left && r.top < pop.bottom && r.bottom > pop.top);
    });
  const placement = () =>
    page.evaluate(() => {
      const pop = document.querySelector('.pdf-popover')!.getBoundingClientRect();
      const sel = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      return pop.bottom <= sel.top ? 'above' : pop.top >= sel.bottom ? 'below' : 'over';
    });
  // A line scrolled to the top edge of the view leaves no room above, so the popover goes below.
  await page.locator('.pdf-scroll').evaluate((el) => {
    const span = [...el.querySelectorAll('.pdf-page[data-page="1"] .textLayer span')].find((x) => x.textContent!.includes('Tessera reads'))!;
    el.scrollTop += span.getBoundingClientRect().top - el.getBoundingClientRect().top - 4;
  });
  await selectPhrase(page, 1, 'Tessera reads this synthetic document.');
  await expect(page.locator('.pdf-sel-pop')).toBeVisible();
  expect(await overlap()).toBe(false);
  expect(await placement()).toBe('below');
  // Text in the middle of the view: the popover goes above it.
  await page.evaluate(() => window.getSelection()!.removeAllRanges());
  await page.locator('.pdf-page-input').fill('2');
  await page.locator('.pdf-page-input').press('Enter');
  await expect(page.locator('.pdf-page[data-page="2"] .textLayer span').first()).toBeAttached();
  await page.locator('.pdf-scroll').evaluate((el) => (el.scrollTop -= el.clientHeight / 2));
  await waitForPages(page);
  const phrase = await page.locator('.pdf-page[data-page="2"] .textLayer span').first().textContent();
  await selectPhrase(page, 2, phrase!.trim().slice(0, 20));
  await expect(page.locator('.pdf-sel-pop')).toBeVisible();
  expect(await overlap()).toBe(false);
  expect(await placement()).toBe('above');
  // A highlight's own popover keeps clear of the marked text too.
  await page.keyboard.press('h');
  await page.evaluate(() => window.getSelection()!.removeAllRanges());
  await page.getByRole('button', { name: 'Annotations', exact: true }).click();
  await page.locator('.pdf-ann-row:not(.is-readonly)').first().click();
  await expect(page.locator('.pdf-ann-pop')).toBeVisible();
  await expect(page.locator('.pdf-mark.is-selected').first()).toBeAttached();
  const markOverlap = await page.evaluate(() => {
    const pop = document.querySelector('.pdf-ann-pop')!.getBoundingClientRect();
    return [...document.querySelectorAll('.pdf-mark.is-selected')].some((m) => {
      const r = m.getBoundingClientRect();
      return r.left < pop.right && r.right > pop.left && r.top < pop.bottom && r.bottom > pop.top;
    });
  });
  expect(markOverlap).toBe(false);
});
