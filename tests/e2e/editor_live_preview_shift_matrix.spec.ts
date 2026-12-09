import type { Page } from '@playwright/test';
import { appendFileSync } from 'node:fs';
import { ORIGIN, test } from './harness';

// Spike measurement for docs/spikes/STABLE_LIVE_PREVIEW_PROPOSALS.md, not for merge. It records
// how far text moves when live preview reveals syntax, across constructs, entry modes, wrapped
// paragraphs, fonts, right-to-left text and tables. It asserts nothing: every number goes to the
// console as an `SLP {...}` line and, with SLP_OUT set, to that JSON-lines file.
//
// SLP_PROTO selects a prototype through the `?lpProto=` query flag (empty: shipped behavior).
// SLP_MODE=visual runs the construct matrix in visual editing mode for comparison.
// Coordinates are relative to the editor's content element, so scrolling cannot read as shift.

const PROTO = process.env.SLP_PROTO ?? '';
const MODE = (process.env.SLP_MODE ?? 'live') as 'live' | 'visual';
const OUT = process.env.SLP_OUT;

test.beforeEach(({}, info) => test.skip(info.project.name === 'mobile', 'desktop layout, widths set per test'));
test.describe.configure({ timeout: 240_000 });

function record(section: string, name: string, data: Record<string, unknown>): void {
  const row = { proto: PROTO || 'current', mode: MODE, section, name, ...data };
  console.log('SLP ' + JSON.stringify(row));
  if (OUT) appendFileSync(OUT, JSON.stringify(row) + '\n');
}

const r1 = (n: number) => Math.round(n * 10) / 10;

interface BootOptions {
  width?: number;
  fontSize?: number;
  textFont?: string;
  readable?: boolean;
  mode?: 'live' | 'visual';
}

async function boot(page: Page, file: string, note: string, o: BootOptions = {}): Promise<void> {
  await page.setViewportSize({ width: o.width ?? 1440, height: 900 });
  if (process.env.SLP_DEBUG) page.on('console', async (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text(), await m.args()[0]?.evaluate((e: any) => e?.stack).catch(() => '')); });
  if (process.env.SLP_DEBUG) page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.goto(`${ORIGIN}/${PROTO ? `?lpProto=${encodeURIComponent(PROTO)}` : ''}`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(async ({ file, note, o }) => {
    const app = window.__tessera!;
    const s = app.settings as any;
    s.set('appearance', 'fontSize', o.fontSize ?? 16);
    s.set('appearance', 'textFont', o.textFont ?? '');
    s.set('appearance', 'readableLineLength', o.readable ?? true);
    s.set('editor', 'autoPairBrackets', false);
    s.set('editor', 'autoPairMarkdown', false);
    app.workspace.toggleSidebar('right', false);
    app.workspace.toggleSidebar('left', false);
    await app.vault.create(file, note);
    await app.workspace.openFile(file, { state: { mode: o.mode ?? 'live' } });
  }, { file, note, o: { ...o, mode: o.mode ?? MODE } });
  await page.waitForSelector(`.md-view[data-mode="${o.mode ?? MODE}"] .cm-content`);
  await page.waitForTimeout(600);
  await installHelpers(page);
}

/** Page-side helpers on window.__slp. Positions are document offsets in the active editor. */
async function installHelpers(page: Page): Promise<void> {
  await page.evaluate(() => {
    const view = () => window.__tessera!.workspace.activeEditor()!.cm as any;
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const origin = () => view().contentDOM.getBoundingClientRect();
    const slp = {
      frame,
      /** Caret-geometry position of `pos`, relative to the content element. */
      pt(pos: number) {
        const c = view().coordsAtPos(pos, 1);
        if (!c) return null;
        const o = origin();
        return { x: c.left - o.left, y: c.top - o.top };
      },
      /** DOM-range position of the character at `pos`, as a cross-check on coordsAtPos. */
      glyph(pos: number) {
        const v = view();
        let at;
        try { at = v.domAtPos(pos); } catch { return null; }
        let node = at.node as Node;
        let offset = at.offset as number;
        if (node.nodeType !== 3) {
          const child = node.childNodes[offset];
          if (!child) return null;
          const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
          const t = child.nodeType === 3 ? child : walker.nextNode();
          if (!t) return null;
          node = t;
          offset = 0;
        }
        if (offset >= (node.textContent ?? '').length) return null;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getBoundingClientRect();
        const o = origin();
        return { x: rect.left - o.left, y: rect.top - o.top, w: rect.width };
      },
      async caret(pos: number, scroll = false) {
        const v = view();
        v.focus();
        v.dispatch({ selection: { anchor: pos }, scrollIntoView: scroll });
        await frame();
      },
      head: () => view().state.selection.main.head as number,
      doc: () => view().state.doc.toString() as string,
      lineFrom: (pos: number) => view().state.doc.lineAt(pos).from as number,
      lineHeight: (pos: number) => view().lineBlockAt(pos).height as number,
      contentLeft: () => origin().left,
      contentTop: () => origin().top,
      posAt: (x: number, y: number) => view().posAtCoords({ x, y }) as number | null,
      path: () => (window.__tessera!.workspace as any).activeFile() as string | null,
    };
    (window as any).__slp = slp;
  });
}

type Pt = { x: number; y: number } | null;
type Glyph = { x: number; y: number; w: number } | null;

// ---------------------------------------------------------------------------------------------
// A. Construct matrix

interface Case { name: string; src: string; inside: [string, number] }

const CASES: Case[] = [
  // Short paired marks.
  { name: 'bold', src: 'Some **bold** text MARK', inside: ['**bold', 3] },
  { name: 'italic', src: 'Some *italic* text MARK', inside: ['*italic', 2] },
  { name: 'bold italic', src: 'Some ***both*** text MARK', inside: ['***both', 4] },
  { name: 'underscore bold', src: 'Some __bold__ text MARK', inside: ['__bold', 3] },
  { name: 'inline code', src: 'Some `code` text MARK', inside: ['`code', 2] },
  { name: 'highlight', src: 'Some ==marked== text MARK', inside: ['==marked', 3] },
  { name: 'strikethrough', src: 'Some ~~struck~~ text MARK', inside: ['~~struck', 3] },
  { name: 'inline html u', src: 'Some <u>under</u> text MARK', inside: ['<u>under', 4] },
  { name: 'inline html span', src: 'Some <span>spanned</span> text MARK', inside: ['<span>spanned', 7] },
  { name: 'escape', src: 'Some \\*star text MARK', inside: ['\\*star', 1] },
  // Long hidden payloads.
  { name: 'wikilink', src: 'Some [[Other note]] text MARK', inside: ['[[Other', 3] },
  { name: 'wikilink with alias', src: 'Some [[Other note|alias]] text MARK', inside: ['|alias', 2] },
  { name: 'wikilink heading', src: 'Some [[Other note#Section]] text MARK', inside: ['[[Other', 3] },
  { name: 'markdown link', src: 'Some [label](https://example.com) text MARK', inside: ['[label', 2] },
  { name: 'long markdown link', src: 'Some [label](https://example.com/a/rather/long/path/to/a/page?query=value&more=1) text MARK', inside: ['[label', 2] },
  { name: 'autolink', src: 'Some <https://example.com> text MARK', inside: ['<https', 3] },
  { name: 'footnote reference', src: 'Some text[^1] more MARK', inside: ['[^1', 2] },
  { name: 'inline math', src: 'Some $x^2 + y$ text MARK', inside: ['$x^2', 1] },
  { name: 'tag', src: 'Some #tagged text MARK', inside: ['#tagged', 2] },
  // Inline marks inside block contexts.
  { name: 'heading', src: '## Heading MARK', inside: ['## Heading', 4] },
  { name: 'level 6 heading', src: '###### Small MARK', inside: ['###### Small', 8] },
  { name: 'bold in heading', src: '## Heading **bold** MARK', inside: ['**bold', 3] },
  { name: 'bold in list item', src: '- Item **bold** text MARK', inside: ['**bold', 3] },
  { name: 'bold in nested list item', src: '- Parent\n  - Nested **bold** text MARK', inside: ['**bold', 3] },
  { name: 'bold in quote', src: '> Quote **bold** text MARK', inside: ['**bold', 3] },
  // Block prefixes revealed by the caret.
  { name: 'bullet marker', src: '- Item text MARK', inside: ['- Item', 1] },
  { name: 'task marker', src: '- [ ] Task text MARK', inside: ['[ ]', 1] },
  { name: 'quote marker', src: '> Quoted text MARK', inside: ['Quoted', 2] },
  { name: 'heading in list', src: '- ## Listed heading MARK', inside: ['Listed', 2] },
  { name: 'heading in quote', src: '> ## Quoted heading MARK', inside: ['Quoted', 2] },
  // Block constructs: MARK is absent, NEXT shows the vertical effect on what follows.
  { name: 'fenced code', src: '```js\nconst x = 1;\n```', inside: ['const', 2] },
  { name: 'horizontal rule', src: '---', inside: ['---', 1] },
  { name: 'setext heading', src: 'Setext title MARK\n===', inside: ['Setext', 2] },
  { name: 'block math', src: '$$\nx^2 + y^2\n$$', inside: ['x^2', 1] },
  { name: 'callout', src: '> [!note] Callout title\n> Callout body MARK', inside: ['Callout body', 2] },
  { name: 'image', src: 'Picture ![alt text](missing.png) MARK', inside: ['alt', 1] },
];

function matrixNote(cases: Case[]): string {
  return ['Top line.', '', ...cases.flatMap((c) => [c.src, '', `NEXT line follows ${c.name}`, '', ''])].join('\n');
}

async function measureCase(page: Page, c: Case) {
  return page.evaluate(async (c) => {
    const slp = (window as any).__slp;
    const doc: string = slp.doc();
    const start = doc.indexOf(c.src);
    if (start < 0) throw new Error('case not found: ' + c.name);
    const mark = doc.indexOf('MARK', start) >= 0 && doc.indexOf('MARK', start) < start + c.src.length ? doc.indexOf('MARK', start) : -1;
    const next = doc.indexOf(`NEXT line follows ${c.name}`, start);
    const parked = next + `NEXT line follows ${c.name}`.length + 2;
    const inside = start + c.src.indexOf(c.inside[0]) + c.inside[1];
    await slp.caret(parked, true);
    await slp.caret(parked);
    const before = { mark: mark >= 0 ? slp.pt(mark) : null, markGlyph: mark >= 0 ? slp.glyph(mark) : null, next: slp.pt(next), h: slp.lineHeight(start) };
    await slp.caret(inside);
    const after = { mark: mark >= 0 ? slp.pt(mark) : null, markGlyph: mark >= 0 ? slp.glyph(mark) : null, next: slp.pt(next), h: slp.lineHeight(start) };
    const caretOk = slp.head() === inside;
    await slp.caret(parked);
    return { before, after, caretOk, landed: slp.head() };
  }, c);
}

test('A. construct matrix', async ({ app: page }) => {
  await boot(page, 'Shift matrix.md', matrixNote(CASES));
  for (const c of CASES) {
    const { before, after, caretOk } = await measureCase(page, c);
    const b = before.mark as Pt, a = after.mark as Pt, bg = before.markGlyph as Glyph, ag = after.markGlyph as Glyph;
    record('matrix', c.name, {
      dx: b && a ? r1(a.x - b.x) : null,
      dy: b && a ? r1(a.y - b.y) : null,
      glyphDx: bg && ag ? r1(ag.x - bg.x) : null,
      nextDy: before.next && after.next ? r1(after.next.y - before.next.y) : null,
      restX: b ? r1(b.x) : null,
      caretOk,
    });
  }
});

// ---------------------------------------------------------------------------------------------
// B. Entry modes: arrow keys, click, drag, typing

const ENTRY: { name: string; src: string; open: string; close: string }[] = [
  { name: 'bold', src: 'Entry line with **bold** words and then MARK here', open: '**bold', close: '**' },
  { name: 'inline code', src: 'Entry line with `code` words and then MARK here', open: '`code', close: '`' },
  { name: 'markdown link', src: 'Entry line with [label](https://example.com/page) words and then MARK here', open: '[label', close: ')' },
  { name: 'wikilink with alias', src: 'Entry line with [[Other note|alias]] words and then MARK here', open: '[[Other', close: ']]' },
];

test('B. entry modes', async ({ app: page }) => {
  const note = ['Top line.', '', ...ENTRY.flatMap((e) => [e.src, '', '']), 'Typing area:', '', ''].join('\n');
  await boot(page, 'Shift entry.md', note);
  for (const e of ENTRY) {
    // Arrow keys: walk from two characters before the construct to two after it.
    const arrow = await page.evaluate(async (e) => {
      const slp = (window as any).__slp;
      const doc: string = slp.doc();
      const line = doc.indexOf(e.src);
      const from = line + e.src.indexOf(e.open);
      const to = line + e.src.indexOf(e.close, e.src.indexOf(e.open) + e.open.length) + e.close.length;
      const mark = doc.indexOf('MARK', line);
      await slp.caret(from - 2, true);
      await slp.caret(from - 2);
      return { from, to, mark, rest: slp.pt(mark) };
    }, e);
    const xs: number[] = [];
    let presses = 0;
    let landedVisible = 0;
    let prevCaretX: number | null = null;
    while (presses < 200) {
      await page.keyboard.press('ArrowRight');
      presses++;
      const s = await page.evaluate(async (mark) => {
        const slp = (window as any).__slp;
        await slp.frame();
        const head = slp.head();
        return { head, mark: slp.pt(mark), caret: slp.pt(head) };
      }, arrow.mark);
      xs.push(s.mark!.x);
      // A press that leaves the caret where it was on screen looks like a dead key to the user.
      if (prevCaretX === null || Math.abs(s.caret!.x - prevCaretX) > 0.5) landedVisible++;
      prevCaretX = s.caret!.x;
      if (s.head >= arrow.to + 2) break;
    }
    const shifts = xs.map((x, i) => Math.abs(x - (i ? xs[i - 1] : arrow.rest!.x))).filter((d) => d > 0.5);
    record('entry', `${e.name} / arrow`, {
      presses, sourceChars: arrow.to + 2 - (arrow.from - 2), visibleCaretMoves: landedVisible,
      shiftEvents: shifts.length, maxDx: r1(Math.max(0, ...xs.map((x) => Math.abs(x - arrow.rest!.x)))),
    });

    // Click: aim at the second visible character of the construct's text in the resting layout.
    const aim = await page.evaluate(async (e) => {
      const slp = (window as any).__slp;
      const doc: string = slp.doc();
      const line = doc.indexOf(e.src);
      const content = line + e.src.indexOf(e.open) + e.open.length - (e.name === 'wikilink with alias' ? 0 : e.open.length - (e.open.startsWith('**') ? 2 : 1));
      // Content start: after the opening mark for paired marks, the alias start for aliased wikilinks.
      const target = e.name === 'wikilink with alias' ? line + e.src.indexOf('alias') + 1 : content + 1;
      await slp.caret(line + e.src.length + 1, true);
      await slp.caret(line + e.src.length + 1);
      const a = slp.pt(target), b = slp.pt(target + 1);
      return { target, x: (a.x + b.x) / 2 + slp.contentLeft(), y: a.y + slp.contentTop() + 8, path: slp.path() };
    }, e);
    if (process.env.SLP_DEBUG) await page.screenshot({ path: `${process.env.SLP_DEBUG}/${e.name}-before-click.png` });
    await page.mouse.click(aim.x, aim.y);
    if (process.env.SLP_DEBUG) await page.screenshot({ path: `${process.env.SLP_DEBUG}/${e.name}-after-click.png` });
    const click = await page.evaluate(async ({ aim }) => {
      const slp = (window as any).__slp;
      await slp.frame();
      const path = slp.path();
      if (path !== aim.path) return { navigated: true, path };
      const head = slp.head();
      if (Math.abs(head - aim.target) > 40) return { navigated: false, followed: true, head };
      const under = slp.posAt(aim.x, aim.y);
      const caret = slp.pt(head);
      return { navigated: false, head, under, caretFromPointer: r1(caret.x + slp.contentLeft() - aim.x) };
      function r1(n: number) { return Math.round(n * 10) / 10; }
    }, { aim });
    if (click.navigated) {
      await page.evaluate(async (p) => { await window.__tessera!.workspace.openFile(p, { state: { mode: 'live' } }); }, aim.path);
      await page.waitForTimeout(400);
      await installHelpers(page);
      record('entry', `${e.name} / click`, { navigated: true, openedPath: click.path });
    } else if ((click as any).followed) {
      record('entry', `${e.name} / click`, { navigated: false, caretPlaced: false, note: 'plain click follows the link; caret stays put' });
    } else {
      record('entry', `${e.name} / click`, {
        navigated: false, aimedOffset: 0, landedOffset: (click.head as number) - aim.target,
        glyphUnderPointerAfter: (click.under as number) - aim.target, caretFromPointerPx: click.caretFromPointer,
      });
    }

    // Drag: press at the line start, drag to the middle of MARK, release.
    const drag = await page.evaluate(async (e) => {
      const slp = (window as any).__slp;
      const doc: string = slp.doc();
      const line = doc.indexOf(e.src);
      const mark = doc.indexOf('MARK', line);
      await slp.caret(line + e.src.length + 1, true);
      await slp.caret(line + e.src.length + 1);
      const s = slp.pt(line), m = slp.pt(mark + 2);
      return { line, mark, sx: s.x + slp.contentLeft() + 1, sy: s.y + slp.contentTop() + 8, ex: m.x + slp.contentLeft(), ey: m.y + slp.contentTop() + 8 };
    }, e);
    await page.mouse.move(drag.sx, drag.sy);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) await page.mouse.move(drag.sx + ((drag.ex - drag.sx) * i) / 20, drag.sy, { steps: 1 });
    await page.mouse.up();
    const dragEnd = await page.evaluate(async () => {
      const slp = (window as any).__slp;
      await slp.frame();
      return { head: slp.head(), path: slp.path() };
    });
    record('entry', `${e.name} / drag`, { intendedHead: 0, headError: dragEnd.head - (drag.mark + 2) });
  }

  // Typing: type constructs at the end of the note one key at a time and log caret jumps.
  const typed: [string, string][] = [
    ['bold', 'Some **bold** text and more'],
    ['inline code', 'Some `code` text and more'],
    ['markdown link', 'See [label](https://example.com) now and more'],
    ['wikilink with alias', 'See [[Other note|alias]] now and more'],
  ];
  for (const [name, text] of typed) {
    await page.evaluate(async () => {
      const slp = (window as any).__slp;
      const end = slp.doc().length;
      await slp.caret(end, true);
    });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    let prev = await page.evaluate(() => (window as any).__slp.pt((window as any).__slp.head()).x as number);
    const jumps: { key: string; at: number; dx: number }[] = [];
    for (let i = 0; i < text.length; i++) {
      await page.keyboard.type(text[i]);
      const x = await page.evaluate(async () => { const s = (window as any).__slp; await s.frame(); return s.pt(s.head()).x as number; });
      const dx = x - prev;
      // A typed character moves the caret right by about one glyph; anything else is a jump.
      if (dx < -0.5 || dx > 18) jumps.push({ key: text[i], at: i, dx: r1(dx) });
      prev = x;
    }
    record('entry', `${name} / typing`, { text, jumps });
  }
});

// ---------------------------------------------------------------------------------------------
// C. Reflow of wrapped paragraphs

const CORPUS = [
  'The survey team reached the **northern ridge** shortly after dawn, and the first readings from the *upper station* matched the [[Field log 12|earlier field log]] almost exactly. Mara noted the wind speed in `ws-07` and flagged a ==possible sensor drift== for the next visit, linking the calibration sheet at [the maintenance page](https://example.com/maintenance/sensors/upper-station) so the night crew could check it.',
  'Before the next trip we should decide whether the [[Northlight budget]] can cover a second anemometer. The quote from the supplier (see [their catalog entry](https://example.com/catalog/instruments/anemometers/model-x4)) is **valid until the end of the month**, and the *installation* would take one afternoon if the ~~old mast~~ new mast arrives on time.',
  'Weekly summary: the archive migration is *mostly done*. Two folders still hold files with `.tmp` suffixes, and the [[Archive plan#Open questions|open questions]] section lists the owners. **Action:** move the remaining scans, then update the index in [[Archive index]] and tell the reading group that the ==old links will stop working== after Friday.',
  'A short note on terminology: we call the cleaned readings **level two** data and the raw stream **level zero**. The conversion script lives in `tools/convert.py`, the format is described in [the data format note](https://example.com/docs/formats/level-two), and the field names follow [[Glossary|the glossary]] where possible.',
  'Reading list for the winter: *The Living Mountain*, a few chapters of **Weather and Climate**, and the essays collected in [[Reading list 2026|this year\'s list]]. If anyone finds a good introduction to `snowpack` modeling, add it under ==Suggestions== with a one-line summary and a link like [this one](https://example.com/articles/snowpack-introduction-for-beginners).',
  'The ridge camp needs a new water filter, two spare headlamps and a *repair kit* for the tent poles. Order through the usual account, note the order number in [[Supplies 2026]], and mark the request as **urgent** if the delivery date is after the fifteenth.',
];

const CONSTRUCT_RE = /\*\*[^*]+\*\*|(?<![*\w])\*[^*\s][^*]*\*(?!\*)|`[^`]+`|==[^=]+==|~~[^~]+~~|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\)/g;

for (const [label, width, readable] of [['readable 1440', 1440, true], ['900 full width', 900, false], ['phone 412', 412, false]] as const) {
  test(`C. reflow in wrapped paragraphs, ${label}`, async ({ app: page }) => {
    const note = ['Top line.', '', ...CORPUS.flatMap((p) => [p, '']), 'After the corpus.', ''].join('\n');
    await boot(page, `Reflow ${width}.md`, note, { width, readable });
    const res = await page.evaluate(async ({ corpus, reSrc }) => {
      const slp = (window as any).__slp;
      const doc: string = slp.doc();
      const parked = doc.indexOf('Top line.') + 3;
      const out: { construct: string; rewrapped: number; words: number; heightDelta: number; nextDy: number; firstMovedLine: number }[] = [];
      let restHeight = 0;
      for (let p = 0; p < corpus.length; p++) {
        const para = doc.indexOf(corpus[p]);
        const nextPara = p + 1 < corpus.length ? doc.indexOf(corpus[p + 1]) : doc.indexOf('After the corpus.');
        await slp.caret(para, true);
        await slp.caret(parked);
        restHeight += slp.lineHeight(para);
        const re = new RegExp(reSrc, 'g');
        for (let m = re.exec(corpus[p]); m; m = re.exec(corpus[p])) {
          const from = para + m.index;
          const to = from + m[0].length;
          const inner = m[0].startsWith('[[') && m[0].includes('|') ? from + m[0].indexOf('|') + 2 : from + (m[0].startsWith('**') || m[0].startsWith('==') || m[0].startsWith('~~') || m[0].startsWith('[[') ? 3 : 2);
          const words: number[] = [];
          for (const w of corpus[p].slice(to - para).matchAll(/(?<=\s)\S/g)) words.push(to + w.index!);
          await slp.caret(para, true);
          await slp.caret(parked);
          const y0 = words.map((w) => slp.pt(w)?.y ?? 0);
          const h0 = slp.lineHeight(para);
          const n0 = slp.pt(nextPara)?.y ?? 0;
          const firstLineY = slp.pt(para)?.y ?? 0;
          await slp.caret(inner);
          const y1 = words.map((w) => slp.pt(w)?.y ?? 0);
          const h1 = slp.lineHeight(para);
          const n1 = slp.pt(nextPara)?.y ?? 0;
          let rewrapped = 0;
          let firstMoved = -1;
          for (let i = 0; i < words.length; i++) if (Math.abs(y1[i] - y0[i]) > 2) { rewrapped++; if (firstMoved < 0) firstMoved = y0[i]; }
          const lineH = parseFloat(getComputedStyle(document.querySelector('.md-view .cm-line')!).lineHeight) || 24;
          out.push({ construct: m[0].slice(0, 40), rewrapped, words: words.length, heightDelta: Math.round(h1 - h0), nextDy: Math.round(n1 - n0), firstMovedLine: firstMoved < 0 ? -1 : Math.round((firstMoved - firstLineY) / lineH) });
        }
      }
      await slp.caret(parked);
      return { out, restHeight };
    }, { corpus: CORPUS, reSrc: CONSTRUCT_RE.source });
    const reveals = res.out.length;
    const withRewrap = res.out.filter((r) => r.rewrapped > 0);
    const withHeight = res.out.filter((r) => r.heightDelta !== 0);
    record('reflow', label, {
      reveals,
      rewrapPct: Math.round((100 * withRewrap.length) / reveals),
      heightChangePct: Math.round((100 * withHeight.length) / reveals),
      meanWordsMovedWhenRewrapped: withRewrap.length ? r1(withRewrap.reduce((s, r) => s + r.rewrapped, 0) / withRewrap.length) : 0,
      maxWordsMoved: Math.max(0, ...res.out.map((r) => r.rewrapped)),
      maxNextDy: Math.max(0, ...res.out.map((r) => Math.abs(r.nextDy))),
      restHeight: Math.round(res.restHeight),
      detail: res.out,
    });
  });
}

// ---------------------------------------------------------------------------------------------
// D. Fonts and sizes

const FONT_CASES = CASES.filter((c) => ['bold', 'italic', 'inline code', 'wikilink with alias', 'markdown link'].includes(c.name));

for (const [label, fontSize, textFont] of [
  ['proportional 12', 12, ''], ['proportional 16', 16, ''], ['proportional 24', 24, ''],
  ['monospace 16', 16, 'ui-monospace, Menlo, Consolas, monospace'], ['serif 16', 16, 'Georgia, serif'],
] as const) {
  test(`D. fonts, ${label}`, async ({ app: page }) => {
    await boot(page, `Fonts ${fontSize}.md`, matrixNote(FONT_CASES), { fontSize, textFont });
    const row: Record<string, unknown> = {};
    for (const c of FONT_CASES) {
      const { before, after } = await measureCase(page, c);
      row[c.name] = before.mark && after.mark ? r1(after.mark.x - before.mark.x) : null;
    }
    record('fonts', label, row);
  });
}

// ---------------------------------------------------------------------------------------------
// E. Right-to-left text

const RTL: Case[] = [
  { name: 'hebrew bold', src: 'זה **מודגש** טקסט סמן', inside: ['**מודגש', 3] },
  { name: 'hebrew markdown link', src: 'ראה [קישור](https://example.com) טקסט סמן', inside: ['[קישור', 2] },
  { name: 'arabic bold', src: 'هذا **عريض** نص علامة', inside: ['**عريض', 3] },
  { name: 'mixed: latin bold in hebrew', src: 'זה **bold** טקסט סמן', inside: ['**bold', 3] },
];

test('E. right-to-left text', async ({ app: page }) => {
  await boot(page, 'Shift rtl.md', matrixNote(RTL));
  for (const c of RTL) {
    const markWord = c.src.split(' ').at(-1)!;
    const res = await page.evaluate(async ({ c, markWord }) => {
      const slp = (window as any).__slp;
      const doc: string = slp.doc();
      const start = doc.indexOf(c.src);
      const mark = start + c.src.lastIndexOf(markWord);
      const parked = doc.indexOf(`NEXT line follows ${c.name}`) + `NEXT line follows ${c.name}`.length + 2;
      await slp.caret(parked, true);
      await slp.caret(parked);
      const b = slp.glyph(mark), bf = slp.glyph(start);
      await slp.caret(start + c.src.indexOf(c.inside[0]) + c.inside[1]);
      const a = slp.glyph(mark), af = slp.glyph(start);
      await slp.caret(parked);
      return { b, a, bf, af };
    }, { c, markWord });
    record('rtl', c.name, { lastWordDx: res.a && res.b ? r1(res.a.x - res.b.x) : null, firstWordDx: res.af && res.bf ? r1(res.af.x - res.bf.x) : null, dy: res.a && res.b ? r1(res.a.y - res.b.y) : null });
  }
});

// ---------------------------------------------------------------------------------------------
// F. Tables

test('F. table cell editing', async ({ app: page }) => {
  const note = ['Top line.', '', '| Notes | Status |', '| --- | --- |', '| **bold** and [label](https://example.com/some/long/path) end | other |', '| row two | cell |', '', 'After table.', ''].join('\n');
  await boot(page, 'Shift table.md', note);
  const find = (word: string) => page.evaluate((word) => {
    const root = document.querySelector('.md-view .lp-table-widget');
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(word);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + 1);
      const b = r.getBoundingClientRect();
      return { x: b.left, y: b.top };
    }
    return null;
  }, word);
  const before = { other: await find('other'), row2: await find('row two'), end: await find('end') };
  const after0 = await page.evaluate(() => document.querySelector('.md-view .cm-content')!.textContent!.includes('After table.'));
  const cell = await find('bold');
  if (!cell || !after0) { record('table', 'cell with bold and link', { error: 'table widget not found' }); return; }
  await page.mouse.click(cell.x + 3, cell.y + 6);
  await page.waitForTimeout(400);
  const after = { other: await find('other'), row2: await find('row two'), end: await find('end') };
  const d = (a: { x: number; y: number } | null, b: { x: number; y: number } | null) => (a && b ? { dx: r1(b.x - a.x), dy: r1(b.y - a.y) } : null);
  record('table', 'cell with bold and link', { neighborCell: d(before.other, after.other), rowBelow: d(before.row2, after.row2), sameCellLastWord: d(before.end, after.end) });
});

// ---------------------------------------------------------------------------------------------
// G. Screenshots for the proposals document (SLP_SHOTS names the output folder)

test('G. screenshots', async ({ app: page }) => {
  const dir = process.env.SLP_SHOTS;
  test.skip(!dir, 'SLP_SHOTS not set');
  const para = 'The survey team reached the **northern ridge** at dawn, and the readings matched the [earlier field log](https://example.com/logs/field-12) almost exactly, so Mara flagged a possible drift.';
  await boot(page, 'Shot.md', ['Top line.', '', para, '', 'The next paragraph starts here and keeps going.', ''].join('\n'), { width: 1100 });
  const tag = (PROTO || 'current').replace(/,/g, '+');
  const clip = await page.evaluate((para) => {
    const slp = (window as any).__slp;
    const at = slp.doc().indexOf(para);
    const p = slp.pt(at);
    return { x: slp.contentLeft() + p.x - 40, y: slp.contentTop() + p.y - 26, width: 720, height: 120, at };
  }, para);
  for (const [state, needle, delta] of [['rest', null, 0], ['bold', '**northern', 4], ['link', '[earlier', 3]] as const) {
    await page.evaluate(async ({ at, para, needle, delta }) => {
      const slp = (window as any).__slp;
      await slp.caret(needle ? at + para.indexOf(needle) + delta : 3);
      await new Promise((r) => setTimeout(r, 150));
    }, { at: clip.at, para, needle, delta });
    await page.screenshot({ path: `${dir}/${tag}-${state}.png`, clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
  }
});

// ---------------------------------------------------------------------------------------------
// H. Out-of-flow marks: awkward cases (meaningful with SLP_PROTO=float)

test('H. float awkward cases', async ({ app: page }) => {
  const note = [
    'Top line.', '',
    '**Bold** at the start of a line MARK', '',
    'Adjacent **one***two* and `code`**bold** MARK', '',
    'Link here [label](https://example.com/a/long/path) then words MARK',
    'Under the overlay words sit on this line',
    '',
  ].join('\n');
  await boot(page, 'Float cases.md', note, { width: 1100 });
  const res = await page.evaluate(async () => {
    const slp = (window as any).__slp;
    const doc: string = slp.doc();
    const out: Record<string, unknown> = {};
    const leftEdge = document.querySelector('.md-view .cm-scroller')!.getBoundingClientRect().left;
    // 1. Opening mark at a line start hangs left of the text column.
    await slp.caret(doc.indexOf('**Bold') + 3);
    const open = document.querySelector('.md-view .lp-proto-float-open, .md-view .cm-line .lp-formatting');
    const r = open?.getBoundingClientRect();
    out.lineStartMarkLeftOfScroller = r ? Math.round(leftEdge - r.left) : null;
    out.lineStartMarkLeftOfContent = r ? Math.round(slp.contentLeft() - r.left) : null;
    // 2. ArrowDown from inside the link label: where does the caret go?
    const label = doc.indexOf('[label') + 3;
    await slp.caret(label);
    const v = window.__tessera!.workspace.activeEditor()!.cm as any;
    const under = doc.indexOf('Under the overlay');
    out.overlayCoversNextLine = (() => {
      const o = document.querySelector('.md-view .lp-proto-float-below');
      if (!o) return null;
      const a = o.getBoundingClientRect();
      const n = slp.pt(under + 12);
      const ny = n.y + slp.contentTop();
      const nx = n.x + slp.contentLeft();
      return ny >= a.top - 4 && ny <= a.bottom && nx >= a.left && nx <= a.right;
    })();
    // 3. Click on next-line text hidden under the overlay.
    const target = slp.pt(under + 12);
    out.clickTarget = { x: target.x + slp.contentLeft() + 2, y: target.y + slp.contentTop() + 8, intended: under + 12 };
    // 4. Selection across the floated payload: do selection rects cover it?
    v.dispatch({ selection: { anchor: doc.indexOf('Link here'), head: doc.indexOf('then words') } });
    await slp.frame();
    out.selectionRects = document.querySelectorAll('.md-view .cm-selectionBackground').length;
    return out;
  });
  // Real ArrowDown and a real click on the covered word.
  await page.evaluate(async () => { const s = (window as any).__slp; await s.caret(s.doc().indexOf('[label') + 3); });
  await page.keyboard.press('ArrowDown');
  const down = await page.evaluate(() => { const s = (window as any).__slp; const d: string = s.doc(); return { head: s.head(), underStart: d.indexOf('Under the overlay'), linkEnd: d.indexOf(') then') }; });
  await page.evaluate(async () => { const s = (window as any).__slp; await s.caret(s.doc().indexOf('[label') + 3); });
  const t = res.clickTarget as { x: number; y: number; intended: number };
  await page.mouse.click(t.x, t.y);
  const clicked = await page.evaluate(() => (window as any).__slp.head() as number);
  record('float-cases', 'awkward', {
    ...res, clickTarget: undefined,
    arrowDownLandsOnNextLine: down.head >= down.underStart, arrowDownHeadMinusLineStart: down.head - down.underStart,
    clickOnCoveredWordError: clicked - t.intended,
  });
});

// ---------------------------------------------------------------------------------------------
// I. IME composition inside a revealed construct (Chromium's CDP composition, not a real OS IME)

test('I. IME composition', async ({ app: page }) => {
  const src = 'Some **bold** text and [label](https://example.com) then MARK';
  await boot(page, 'Shift ime.md', ['Top line.', '', src, ''].join('\n'));
  const cdp = await page.context().newCDPSession(page);
  for (const [name, needle, delta] of [['bold', '**bold', 4], ['markdown link', '[label', 3]] as const) {
    const before = await page.evaluate(async ({ src, needle, delta }) => {
      const s = (window as any).__slp;
      const d: string = s.doc();
      const at = d.indexOf(src);
      await s.caret(at + src.indexOf(needle) + delta);
      return { mark: s.pt(d.indexOf('MARK', at)), at };
    }, { src, needle, delta });
    await cdp.send('Input.imeSetComposition', { text: 'かな', selectionStart: 2, selectionEnd: 2 });
    const during = await page.evaluate(async (at) => { const s = (window as any).__slp; await s.frame(); const d: string = s.doc(); return s.pt(d.indexOf('MARK', at)); }, before.at);
    await cdp.send('Input.insertText', { text: '仮名' });
    const after = await page.evaluate(async (at) => { const s = (window as any).__slp; await s.frame(); const d: string = s.doc(); return { line: d.slice(at, d.indexOf('\n', at)), head: s.head() }; }, before.at);
    record('ime', name, { markDxDuringComposition: r1(during.x - before.mark.x), committedLine: after.line });
    await page.keyboard.press('ControlOrMeta+z');
  }
});

// ---------------------------------------------------------------------------------------------
// J. Link chip: expanding, and what Backspace and Delete remove (meaningful with SLP_PROTO=chip)

test('J. link chip expand and delete', async ({ app: page }) => {
  const md = 'Chip line [label](https://example.com/page) then MARK';
  const wl = 'Wiki line [[Other note|alias]] then MARK';
  await boot(page, 'Chip cases.md', ['Top line.', '', md, '', wl, ''].join('\n'));
  const state = (src: string) => page.evaluate(async (src) => {
    const s = (window as any).__slp;
    await s.frame();
    const d: string = s.doc();
    const at = d.indexOf(src.slice(0, 9));
    const line = d.slice(at, d.indexOf('\n', at));
    return { line, head: s.head() - at, mark: s.pt(at + line.indexOf('MARK'))?.x ?? null, urlVisible: (document.querySelector('.md-view .cm-content')!.textContent ?? '').includes(src.includes('[[') ? 'Other note|' : 'example.com/page'), chips: document.querySelectorAll('.md-view .lp-proto-chip-widget').length };
  }, src);
  // Visiting another line first folds any expanded link again.
  const caretIn = (src: string, needle: string, delta: number) => page.evaluate(async ({ src, needle, delta }) => {
    const s = (window as any).__slp;
    const d: string = s.doc();
    const at = d.indexOf(src.slice(0, 9));
    await s.caret(2);
    await s.caret(at + src.indexOf(needle) + delta);
  }, { src, needle, delta });
  for (const src of [md, wl]) {
    const kind = src === md ? 'markdown link' : 'wikilink with alias';
    // Alt+Enter from inside the label.
    await caretIn(src, src === md ? '[label' : '|alias', 3);
    const folded = await state(src);
    await page.keyboard.press('Alt+Enter');
    const altEnter = await state(src);
    // Click on the chip.
    await caretIn(src, src === md ? '[label' : '|alias', 3);
    const chip = page.locator('.md-view .lp-proto-chip-widget').first();
    let clicked: Awaited<ReturnType<typeof state>> | null = null;
    if (await chip.count()) {
      await chip.click();
      clicked = await state(src);
    }
    // Backspace at the start of the visible text, Delete at its end.
    await caretIn(src, src === md ? '[label' : '|alias', 1);
    await page.keyboard.press('Backspace');
    const back = await state(src);
    await page.keyboard.press('ControlOrMeta+z');
    await caretIn(src, src === md ? '](' : ']]', 0);
    await page.keyboard.press('Delete');
    const del = await state(src);
    await page.keyboard.press('ControlOrMeta+z');
    record('chip-cases', kind, {
      foldedChips: folded.chips,
      altEnterExpands: altEnter.urlVisible, altEnterDx: folded.mark !== null && altEnter.mark !== null ? r1(altEnter.mark - folded.mark) : null,
      clickExpands: clicked?.urlVisible ?? null, clickCaretInPayload: clicked ? clicked.head : null, clickDx: clicked && folded.mark !== null && clicked.mark !== null ? r1(clicked.mark - folded.mark) : null,
      backspaceAtTextStart: back.line, deleteAtTextEnd: del.line,
    });
  }
});

// ---------------------------------------------------------------------------------------------
// K. Legibility of revealed marks at 2x, all paired marks revealed at once with several carets

test.describe('K. revealed mark legibility', () => {
  test.use({ deviceScaleFactor: 2 });
  test('K. revealed marks at 2x', async ({ app: page }) => {
    const dir = process.env.SLP_SHOTS;
    test.skip(!dir, 'SLP_SHOTS not set');
    const line = 'Marks: **bold** and __under__ and *it* and `code` and ==mark== and ~~gone~~ end';
    await boot(page, 'Legibility.md', ['Top line.', '', line, ''].join('\n'), { width: 1100 });
    const clip = await page.evaluate(async (line) => {
      const s = (window as any).__slp;
      const v = window.__tessera!.workspace.activeEditor()!.cm as any;
      const d: string = s.doc();
      const at = d.indexOf(line);
      const ES = v.state.selection.constructor;
      const carets = ['bold', 'under', 'it ', 'code', 'mark=', 'gone'].map((w) => ES.cursor(at + line.indexOf(w) + 1));
      v.dispatch({ selection: ES.create(carets) });
      await s.frame();
      const p = s.pt(at);
      return { x: s.contentLeft() + p.x - 10, y: s.contentTop() + p.y - 14, width: 640, height: 50, ranges: v.state.selection.ranges.length };
    }, line);
    await page.screenshot({ path: `${dir}/${(PROTO || 'current').replace(/,/g, '+')}-marks-2x.png`, clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
    record('legibility', 'carets', { ranges: clip.ranges });
  });
});
