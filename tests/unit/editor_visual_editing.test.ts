// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Compartment, EditorSelection, EditorState, Transaction, type StateCommand, type TransactionSpec } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { history, redo, undo } from '@codemirror/commands';
import { EditorView, runScopeHandlers, showTooltip } from '@codemirror/view';
import { markdownSupport } from '@/editor/cm/language';
import { liveContext, visualBehavior, visualMode } from '@/editor/live/context';
import { buildInline } from '@/editor/visual/previewInline';
import { blockField, blockTreeAt } from '@/editor/visual/previewBlocks';
import { footnoteNumbers } from '@/editor/live/footnoteNumbers';
import { visualEditing } from '@/editor/visual';
import { deleteVisual, hiddenAt, safeCaret } from '@/editor/visual/caret';
import { visualWrap, pendingMarks, markContinuation, createdAliases } from '@/editor/visual/marks';
import { selectionToolbar } from '@/editor/visual/toolbar';
import { indentVisualList, openingFence, paragraphBackspace, visualEnter } from '@/editor/visual/blocks';
import { insertNewlineContinueList } from '@/editor/cm/lists';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { DocRegistry } from '@/editor/doc/registry';
import type { App } from '@/core/app';
import { popup, setPopup } from '@/editor/visual/popover';
import { parseMarkdown } from '@/core/metadata/parse';
import { createCompartments, createExtensions, modeExtension } from '@/editor/cm/setup';
import { DEFAULT_SETTINGS } from '@/core/settings';
import { HeaderWidget } from '@/editor/live/header';
import { buildInline as buildLiveInline } from '@/editor/live/inline';

const context = liveContext.of({ app: null, path: () => 'Synthetic.md', resolve: () => 'Note.md', properties: () => 'visible', showInlineTitle: () => false });
const visual = () => [visualMode.of(true), visualEditing(), blockField, footnoteNumbers];
function create(doc: string, anchor = 0, head = anchor): EditorState {
  // Completed-tree fixtures must not depend on the parser's wall-clock budget.
  const now = Date.now;
  const tick = now();
  Date.now = () => tick;
  try {
    const state = EditorState.create({ doc, selection: EditorSelection.range(anchor, head), extensions: [EditorState.allowMultipleSelections.of(true), markdownSupport(), context, history(), visual()] });
    expect(ensureSyntaxTree(state, state.doc.length, 2000)).not.toBeNull();
    return state.update({}).state;
  } finally { Date.now = now; }
}
function command(state: EditorState, run: StateCommand): EditorState {
  let next = state;
  expect(run({ state, dispatch: (tr) => { next = tr.state; } })).toBe(true);
  return next;
}
function type(state: EditorState, text: string): EditorState {
  return state.update(state.replaceSelection(text), { userEvent: 'input.type' }).state;
}

describe('visual mode isolation', () => {
  it.each(['visible', 'collapsed', 'hidden'] as const)('shows properties in visual mode when the preference is %s', (properties) => {
    const state = EditorState.create({ doc: '---\nsite: Lantern Shoal\n---\n\nText', extensions: [markdownSupport(), liveContext.of({ app: null, path: () => 'Synthetic.md', resolve: () => null, properties: () => properties, showInlineTitle: () => false }), visual()] });
    let header: HeaderWidget | undefined;
    state.field(blockField).decos.between(0, state.doc.length, (_from, _to, deco) => { if (deco.spec.widget instanceof HeaderWidget) header = deco.spec.widget; });
    expect(header?.showProps).toBe(properties !== 'hidden');
  });
  it.each(['live', 'source'] as const)('leaves no visual hooks in %s after switching out of visual mode', (mode) => {
    const c = createCompartments();
    const ctx = { app: null, path: () => 'Synthetic.md', resolve: () => 'Note.md', properties: () => 'visible' as const, showInlineTitle: () => false };
    let state = EditorState.create({ doc: '**word** and [[Note]]', extensions: createExtensions(null, ctx, DEFAULT_SETTINGS, mode, c) });
    const fields = [pendingMarks, markContinuation, createdAliases, popup, selectionToolbar, blockField];
    for (const field of fields) expect(state.field<unknown>(field, false)).toBeUndefined();
    const filters = state.facet(EditorState.transactionFilter);
    const listeners = state.facet(EditorView.updateListener);
    state = state.update({ effects: c.mode.reconfigure(visual()) }).state;
    expect(state.field(pendingMarks)).toEqual([]);
    state = state.update({ effects: c.mode.reconfigure(modeExtension(mode)) }).state;
    for (const field of fields) expect(state.field<unknown>(field, false)).toBeUndefined();
    expect(state.facet(EditorState.transactionFilter)).toEqual(filters);
    expect(state.facet(EditorView.updateListener)).toEqual(listeners);
    expect(state.facet(EditorView.contentAttributes).some((attrs) => typeof attrs !== 'function' && attrs['data-visual'])).toBe(false);
    const facet = vi.spyOn(EditorState.prototype, 'facet');
    try {
      state = type(state, 'x');
      if (mode === 'live') buildLiveInline(state, [{ from: 0, to: state.doc.length }]);
      expect(facet.mock.calls.some(([f]) => f === visualMode || f === visualBehavior)).toBe(false);
    } finally {
      facet.mockRestore();
    }
  });
});

describe('visual caret ranges', () => {
  it('places clicks at rendered block edges in adjacent paragraphs and leaves controls usable', () => {
    const code = '~~~\ncode\n~~~';
    const doc = 'Intro\n\n' + code + '\n\nEnd';
    let state = create(doc);
    const widget = state.field(blockField).decos.iter().value!.spec.widget;
    const view = {
      get state() { return state; }, posAtDOM: () => 7, focus: vi.fn(),
      dispatch: (spec: TransactionSpec) => { state = state.update(spec).state; },
    } as unknown as EditorView;
    const block: HTMLElement = widget.toDOM(view);
    try {
      vi.spyOn(block, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 100 } as DOMRect);
      for (const [y, anchor] of [[101, 6], [199, 8 + code.length]]) {
        const event = new MouseEvent('mousedown', { button: 0, clientY: y, bubbles: true, cancelable: true });
        block.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(view.state.selection.main.head).toBe(anchor);
      }
      block.querySelector<HTMLButtonElement>('.ve-block-edit')!.click();
      expect(view.state.field(popup)?.kind).toBe('block');
      for (const className of ['md-callout-fold', 'md-callout-title', 'md-copy-code']) {
        const control = block.appendChild(document.createElement('div'));
        control.className = className;
        const before = view.state;
        const event = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
        control.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(view.state).toBe(before);
      }
      expect(view.state.doc.toString()).toBe(doc);
    } finally { widget.destroy(block); }
  });

  it('adds blocks parsed while an unrelated paragraph changes', () => {
    const doc = 'Intro\n\n~~~\nfirst\n~~~\n\n~~~\nsecond\n~~~\n\nEnd';
    let tick = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => tick += 100);
    try {
      let state = EditorState.create({ doc, extensions: [markdownSupport(), context, visual()] });
      expect(syntaxTree(state).length).toBeLessThan(7);
      expect(state.field(blockField).decos.size).toBe(0);
      clock.mockImplementation(() => tick);
      expect(ensureSyntaxTree(state, state.doc.length, 5)).not.toBeNull();
      state = state.update({ changes: { from: 2, insert: 'x' } }).state;
      expect(state.field(blockField).decos.size).toBe(2);
      expect(safeCaret(state, 8, 1)).toBe(7);
    } finally { clock.mockRestore(); }
  });

  it.each([
    ['emphasis', '*word*'], ['strong', '**word**'], ['strike', '~~word~~'], ['highlight', '==word=='],
    ['code', '`word`'], ['link', '[word](Note.md)'], ['multiline link', '[word](\nNote.md\n)'], ['reference link', '[word][ref]\n\n[ref]: Note.md'], ['wikilink', '[[Note|word]]'], ['heading', '## word'],
    ['bullet', '- word'], ['task', '- [ ] word'], ['number', '1. word'], ['quote', '> word'],
    ['rule', '---'], ['reference', 'word[^n]\n\n[^n]: Footnote'], ['tag', '#word'],
    ['embed', '![[Note]]'], ['math', '$x^2$'], ['fence', '```js\nlet x = 1\n```'],
    ['callout', '> [!note] Title\n> word'], ['frontmatter', '---\na: b\n---'], ['HTML', '<div>word</div>'],
    ['multiline image', '![shore](\nshore.png\n)'], ['reference image', '![shore][photo]\n\n[photo]: shore.png'],
    ['nested HTML', '- item\n\n  <div>word</div>'], ['nested code', '- item\n\n  ```js\n  word\n  ```'],
    ['nested math', '- item\n\n  $$\n  x^2\n  $$'], ['nested callout', '- item\n\n  > [!note] Title\n  > word'],
  ])('%s never permits a caret inside a hidden range in either direction', (_name, text) => {
    const doc = text + '\n\nEnd';
    const state = create(doc, doc.length);
    const ranges = [...buildInline(state, [{ from: 0, to: state.doc.length }]).atomic];
    state.field(blockField).decos.between(0, state.doc.length, (from, to, value) => { if (from < to) ranges.push(value.range(from, to)); });
    expect(ranges.length).toBeGreaterThan(0);
    for (const r of ranges) for (let p = r.from + 1; p < r.to; p++) {
      for (const dir of [-1, 1]) {
        const result = safeCaret(state, p, dir);
        expect(result <= r.from || result >= r.to, `${text} at ${p} moving ${dir} landed ${result}`).toBe(true);
      }
    }
  });

  it('keeps markers hidden while the caret or selection touches their content', () => {
    const text = '**bold** and [link](target)';
    for (let pos = 0; pos <= text.length; pos++) {
      const state = create(text, pos);
      const result = buildInline(state, [{ from: 0, to: text.length }]);
      expect(result.decorations.some((d) => d.value.spec.class === 'lp-formatting')).toBe(false);
      expect(result.atomic.some((d) => d.from === 0 && d.to === 2)).toBe(true);
    }
  });

  it('normalizes programmatic selections, Home and End targets', () => {
    let state = create('## **word**');
    state = state.update({ selection: { anchor: 1 } }).state;
    expect(state.selection.main.head).toBe(3);
    state = state.update({ selection: { anchor: 4 } }).state;
    expect(state.selection.main.head).toBe(5);
    expect(hiddenAt(state, state.selection.main.head).every((r) => state.selection.main.head <= r.from || state.selection.main.head >= r.to)).toBe(true);
  });

  it('keeps a ranged block selection within its exact source bounds', () => {
    const code = '~~~\nvalue\n~~~';
    const from = 7;
    const to = from + code.length;
    const state = create('Intro\n\n' + code + '\n\nEnd').update({ selection: { anchor: from, head: to } }).state;
    expect(state.selection.main.from).toBe(from);
    expect(state.selection.main.to).toBe(to);
  });

  it('rebuilds only the touched items in a 10,000-item list', () => {
    const text = '- First\n\n  <div>Cliff</div>\n\n' + Array.from({ length: 10_000 }, (_, i) => `- item ${i}`).join('\n');
    let tick = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => tick += 100);
    let state: EditorState;
    try { state = create(text, text.indexOf('item 5000') + 5); }
    finally { clock.mockRestore(); }
    expect(syntaxTree(state).length).toBe(state.doc.length);
    const build = vi.spyOn(state.facet(visualBehavior)!, 'block');
    state = state.update({ selection: { anchor: state.selection.main.head + 1 } }).state;
    expect(build).not.toHaveBeenCalled();
    state = type(state, 'x');
    expect(build.mock.calls.length).toBeLessThan(3);
    const ranges: number[] = [];
    state.field(blockField).decos.between(0, state.doc.length, (from, to) => { if (to > from) ranges.push(from); });
    expect(ranges).toEqual([0]);
    build.mockRestore();
  });

  it('refreshes a rendered reference image when its definition changes', () => {
    const text = '![Bay][photo]\n\n[photo]: old.png\n\nEnd';
    let state = create(text, text.length);
    const from = text.indexOf('old.png');
    state = state.update({ changes: { from, to: from + 7, insert: 'new.png' }, userEvent: 'input.visual' }).state;
    let references = '';
    state.field(blockField).decos.between(0, 12, (_from, _to, value) => { references = value.spec.widget.references; });
    expect(references).toContain('[photo]: new.png');
    expect(references).not.toContain('old.png');
  });
});

describe('visual formatting and deletion', () => {
  it.each(['$x$', '![[Note]]', '![image](image.png)', '---', '```\nx\n```', '[[Note#Heading]]'])('deletes %s as one rendered object in either direction', (text) => {
    const prefix = text === '---' ? '\n' : '';
    for (const direction of [-1, 1] as const) {
      let state = create(prefix + text + '\n\nEnd', prefix.length + (direction < 0 ? text.length : 0));
      const view = { get state() { return state; }, composing: false, dispatch: (tr: { state: EditorState }) => { state = tr.state; } } as unknown as EditorView;
      expect(deleteVisual(view, direction)).toBe(true);
      expect(state.doc.toString()).toBe(prefix + '\n\nEnd');
      state = command(state, undo);
      expect(state.doc.toString()).toBe(prefix + text + '\n\nEnd');
    }
  });
  it.each(['#x', '^[x]'])('removes the syntax of an emptied %s', (text) => {
    const from = text.indexOf('x');
    let state = create(text, from, from + 1);
    state = state.update(state.replaceSelection(''), { userEvent: 'delete.backward' }).state;
    expect(state.doc.toString()).toBe('');
  });
  it.each(['**word**', '*word*', '~~word~~', '==word==', '`word`', '[[word]]', '[[Target|word]]', '[word](Target)', '## word', '- word', '> word'])('preserves %s after typing and deleting at every content position', (text) => {
    const start = text.indexOf('word');
    for (let pos = start; pos <= start + 4; pos++) {
      let state = type(create(text, pos), 'x');
      const head = state.selection.main.head;
      state = state.update({ changes: { from: head - 1, to: head }, selection: { anchor: head - 1 }, userEvent: 'delete.backward' }).state;
      expect(state.doc.toString(), `at ${pos}`).toBe(text);
    }
  });

  it('formats independent selections and collapses overlapping formatting actions', () => {
    let state = create('one two');
    state = state.update({ selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]) }).state;
    state = command(state, visualWrap('**'));
    expect(state.doc.toString()).toBe('**one** **two**');
    state = create('**abcd**');
    state = state.update({ selection: EditorSelection.create([EditorSelection.range(2, 3), EditorSelection.range(4, 5)]) }).state;
    state = command(state, visualWrap('**'));
    expect(state.selection.ranges).toHaveLength(1);
    expect(state.doc.toString()).toBe('a**bcd**');
  });
  it.each(['**', '*', '~~', '==', '`'])('sets and cancels pending %s without touching the document', (mark) => {
    let state = create('word', 4);
    state = command(state, visualWrap(mark));
    expect(state.doc.toString()).toBe('word');
    expect(state.field(pendingMarks)).toHaveLength(1);
    state = command(state, visualWrap(mark));
    expect(state.field(pendingMarks)).toHaveLength(0);
    state = command(state, visualWrap(mark));
    state = type(state, 'x');
    expect(state.doc.toString()).toBe(`word${mark}x${mark}`);
    state = type(state, 'y');
    expect(state.doc.toString()).toBe(`word${mark}xy${mark}`);
  });

  it.each(['**', '*', '~~', '==', '`'])('toggles ranged %s and removes its empty syntax', (mark) => {
    let state = command(create('word', 0, 4), visualWrap(mark));
    expect(state.doc.toString()).toBe(`${mark}word${mark}`);
    state = command(state, visualWrap(mark));
    expect(state.doc.toString()).toBe('word');
    state = create(`${mark}x${mark}`, mark.length, mark.length + 1);
    state = state.update(state.replaceSelection(''), { userEvent: 'delete.backward' }).state;
    expect(state.doc.toString()).toBe('');
    state = command(state, undo);
    expect(state.doc.toString()).toBe(`${mark}x${mark}`);
    state = command(state, redo);
    expect(state.doc.toString()).toBe('');
  });

  it('removes companion syntax when deletion crosses a formatting boundary', () => {
    let state = create('**bold** plain', 4, 10);
    state = state.update(state.replaceSelection(''), { userEvent: 'delete.cut' }).state;
    expect(state.doc.toString()).toBe('bolain');
  });

  it('keeps a mark rendered across spaces between words', () => {
    let state = create('**Clear**', 7);
    state = type(state, ' ');
    expect(state.doc.toString()).toBe('**Clear** ');
    state = type(state, 'water');
    expect(state.doc.toString()).toBe('**Clear water**');
    state = type(state, ' ');
    state = type(state, 'today ');
    expect(state.doc.toString()).toBe('**Clear water today** ');
  });

  it('turns formatting off after a trailing space', () => {
    let state = type(create('**Clear**', 7), ' ');
    state = command(state, visualWrap('**'));
    state = type(state, 'water');
    expect(state.doc.toString()).toBe('**Clear** water');
  });

  it.each(['***bold***', '**_bold_**', '*~~bold~~*', '==**bold**=='])('continues the full delimiter stack in %s across spaces', (text) => {
    const head = text.indexOf('bold') + 4;
    let state = type(create(text, head), ' ');
    expect(state.doc.toString()).toBe(text + ' ');
    state = type(state, ' again ');
    expect(state.doc.toString()).toBe(text.slice(0, head) + '  again' + text.slice(head) + ' ');
    state = type(state, 'today');
    expect(state.doc.toString()).toBe(text.slice(0, head) + '  again today' + text.slice(head));
    state = command(state, undo);
    expect(state.doc.toString()).toBe(text);
  });

  it.each(['input.paste', 'input.drop', 'input.replace', 'input.type.compose'])('preserves wikilink destinations for %s and restores them on undo', (userEvent) => {
    for (const [from, to, expected] of [[4, 4, 'Noxte'], [3, 5, 'Nxe'], [2, 6, 'x']] as const) {
      let state = create('[[Note]]', from, to);
      state = state.update(state.replaceSelection('x'), { userEvent }).state;
      expect(state.doc.toString()).toBe(`[[Note|${expected}]]`);
      state = command(state, undo);
      expect(state.doc.toString()).toBe('[[Note]]');
      state = command(state, redo);
      expect(state.doc.toString()).toBe(`[[Note|${expected}]]`);
    }
  });

  it('adds a wikilink alias while preserving the target', () => {
    let state = create('[[Note]]', 5);
    state = type(state, 'x');
    expect(state.doc.toString()).toBe('[[Note|Notxe]]');
    const head = state.selection.main.head;
    state = state.update({ changes: { from: head - 1, to: head }, selection: { anchor: head - 1 }, userEvent: 'delete.backward' }).state;
    expect(state.doc.toString()).toBe('[[Note]]');
  });

  it('removes formatting only from the selected part of a span', () => {
    const state = command(create('**abcd**', 3, 5), visualWrap('**'));
    expect(state.doc.toString()).toBe('**a**bc**d**');
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('bc');
  });

  it('turns a mark off at its end and in its middle', () => {
    let end = command(create('**ab**', 4), visualWrap('**'));
    end = type(end, 'x');
    expect(end.doc.toString()).toBe('**ab**x');
    let middle = command(create('**ab**', 3), visualWrap('**'));
    middle = type(middle, 'x');
    expect(middle.doc.toString()).toBe('**a**x**b**');
  });
});

describe('visual popover sessions', () => {
  function open(doc: string, kind: 'block' | 'link', label: string, to: number, app?: App) {
    let state = EditorState.create({ doc, extensions: [markdownSupport(), popup, history(), liveContext.of({
      app: app ?? null, path: () => 'Synthetic.md', resolve: () => 'Note.md', properties: () => 'visible', showInlineTitle: () => false,
    })] });
    const view = {
      get state() { return state; },
      dispatch: (spec: Transaction | TransactionSpec) => { state = spec instanceof Transaction ? spec.state : state.update(spec).state; },
      focus() {},
    } as unknown as EditorView;
    view.dispatch({ effects: setPopup.of({ kind, label, from: 0, to }) });
    const tooltip = state.facet(showTooltip).find((t) => t)!;
    return { view, tooltip, form: tooltip.create(view).dom };
  }

  const apply = (form: HTMLElement) => [...form.querySelectorAll('button')].find((b) => b.textContent === 'Apply')!.click();

  it('uses the displayed wikilink text as the placeholder and keeps an empty alias absent', () => {
    const { view, form } = open('[[Target]]', 'link', '', 10);
    const text = form.querySelector<HTMLInputElement>('[aria-label="Text"]')!;
    expect(text.value).toBe('');
    expect(text.placeholder).toBe('Target');
    form.querySelector<HTMLInputElement>('[aria-label="Target"]')!.value = 'Other target';
    apply(form);
    expect(view.state.doc.toString()).toBe('[[Other target]]');
  });

  it('removes a cleared alias without leaving an empty pipe', () => {
    const { view, form } = open('[[Target|Label]]', 'link', '', 16);
    const text = form.querySelector<HTMLInputElement>('[aria-label="Text"]')!;
    expect(text.value).toBe('Label');
    text.value = '';
    apply(form);
    expect(view.state.doc.toString()).toBe('[[Target]]');
  });

  it('keeps the tooltip factory and draft while edits map its range', () => {
    const code = '~~~\noriginal\n~~~';
    const { view, form, tooltip } = open(code + '\n\nEnd', 'block', 'Edit code', code.length);
    form.querySelector('textarea')!.value = 'unfinished draft';
    view.dispatch({ changes: [{ from: 0, insert: 'Before\n\n' }, { from: view.state.doc.length, insert: '\nAfter' }] });
    const mapped = view.state.facet(showTooltip).find((t) => t)!;
    expect(mapped.create).toBe(tooltip.create);
    expect(mapped.pos).toBe(8);
    apply(form);
    expect(view.state.doc.toString()).toBe('Before\n\n~~~\nunfinished draft\n~~~\n\nEnd\nAfter');
  });

  it('preserves the original source for conflict checks after a block changes', () => {
    const notice = vi.fn();
    const code = '~~~\noriginal\n~~~';
    const { view, form, tooltip } = open(code, 'block', 'Edit code', code.length, { ui: { notice } } as unknown as App);
    form.querySelector('textarea')!.value = 'unfinished draft';
    view.dispatch({ changes: { from: 4, to: 12, insert: 'external' } });
    expect(view.state.facet(showTooltip).find((t) => t)!.create).toBe(tooltip.create);
    apply(form);
    expect(view.state.doc.toString()).toBe('~~~\nexternal\n~~~');
    expect(notice).toHaveBeenCalledOnce();
    expect(form.querySelector('textarea')!.value).toBe('unfinished draft');
  });

  it('maps an empty link insertion point without reversing its range', () => {
    const { view, form } = open('', 'link', '', 0);
    form.querySelector<HTMLInputElement>('[aria-label="Text"]')!.value = 'draft';
    form.querySelector<HTMLInputElement>('[aria-label="Target"]')!.value = 'Note';
    view.dispatch({ changes: { from: 0, insert: 'Before ' } });
    const mapped = view.state.facet(showTooltip).find((t) => t)!;
    expect(mapped.pos).toBe(7);
    expect(mapped.end).toBe(7);
    apply(form);
    expect(view.state.doc.toString()).toBe('Before [draft](Note)');
  });

  it.each(['~~~', '```', '~~~~ts'])('keeps the closing %s fence on its own line when an empty block gains content', (fence) => {
    const close = fence.replace('ts', '');
    const code = fence + '\n' + close;
    const { view, form } = open(code + '\n\nFollowing paragraph', 'block', 'Edit code', code.length);
    form.querySelector('textarea')!.value = 'x';
    apply(form);
    const expected = fence + '\nx\n' + close + '\n\nFollowing paragraph';
    expect(view.state.doc.toString()).toBe(expected);
    expect(parseMarkdown(expected).sections.map((s) => s.type)).toEqual(['code', 'paragraph']);
    undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
    expect(view.state.doc.toString()).toBe(code + '\n\nFollowing paragraph');
  });

  it.each([['Note#Sec', 'Section', 'Note#Section'], ['Note#^bl', '^block', 'Note#^block'], ['#Sec', 'Section', '#Section']])('keeps the destination prefix for %s suggestions', async (query, choice, target) => {
    vi.useFakeTimers();
    try {
      const cache = parseMarkdown('# Section\n\nA paragraph. ^block');
      const app = { vault: { get: () => undefined }, metadata: { resolve: () => 'Note.md', getCache: () => cache } } as unknown as App;
      const { view, form } = open('[text](Note)', 'link', '', 12, app);
      const input = form.querySelector<HTMLInputElement>('[aria-label="Target"]')!;
      input.value = query;
      input.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(120);
      [...form.querySelectorAll<HTMLButtonElement>('.ve-suggestion')].find((b) => b.textContent === choice)!.click();
      expect(input.value).toBe(target);
      apply(form);
      expect(view.state.doc.toString()).toBe(`[text](${target})`);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('visual lists and blocks', () => {
  it.each(['```', '```ts', '~~~', '~~~ts', '````ts', '~~~~ts'])('pairs only the opening %s fence', (opening) => {
    const fence = opening.replace('ts', '');
    const state = create(opening, opening.length);
    expect(openingFence(state)).toBe(fence);
    expect(command(state, visualEnter).doc.toString()).toBe(opening + '\n\n' + fence + '\n');
    const closed = opening + '\nconst a = 1;\n' + fence;
    expect(openingFence(create(closed, closed.length))).toBeNull();
    expect(openingFence(create(closed + '\n', closed.length + 1))).toBeNull();
  });

  it.each(['- one', '1. first', '  - nested', '  12. nested', '- [ ] task', '  - [x] nested'])('keeps the visible space after %s', (text) => {
    const state = create(text + '\n\nEnd', text.length + 5);
    const result = buildInline(state, [{ from: 0, to: text.length }]);
    const space = text.lastIndexOf(' ');
    expect(result.decorations.some((r) => r.value.spec.widget && r.from <= space && r.to > space)).toBe(false);
    expect(result.atomic.some((r) => r.from < space && r.to === space + 1)).toBe(true);
  });
  it('continues a formatted list without breaking its closing marks', () => {
    const state = command(create('- **word**', 8), visualEnter);
    expect(state.doc.toString()).toBe('- **word**\n- ');
  });
  it('splits formatted content into valid spans on Enter', () => {
    const state = command(create('**word**', 4), visualEnter);
    expect(state.doc.toString()).toBe('**wo**\n**rd**');
  });
  it('continues a list and exits an empty item', () => {
    let state = command(create('- one', 5), insertNewlineContinueList);
    expect(state.doc.toString()).toBe('- one\n- ');
    state = command(state, insertNewlineContinueList);
    expect(state.doc.toString()).toBe('- one\n');
  });
  it('indents and outdents children with their parent', () => {
    const doc = '- parent\n  - child\n- sibling';
    let state = command(create(doc, 4), indentVisualList());
    expect(state.doc.toString()).toBe('  - parent\n    - child\n- sibling');
    state = command(state, indentVisualList(true));
    expect(state.doc.toString()).toBe(doc);
  });
  it.each(['## ', '> ', '- ', '- [ ] '])('turns %s into a paragraph before joining', (prefix) => {
    const state = command(create(prefix + 'word', prefix.length), paragraphBackspace);
    expect(state.doc.toString()).toBe('word');
    expect(state.selection.main.head).toBe(0);
  });
});

describe.each(['complete', 'expired'] as const)('visual block boundary keys (%s parse budget)', (budget) => {
  // Let the worker deliver Vitest's pending messages between destroyed views.
  afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

  const table = '| Name | Value |\n| :-- | --: |\n| Apple | 2 |';
  const blocks = [table, '> [!note] Tide\n> Rising', '$$\nx^2\n$$', '> Quote\n> More', '<div>\nHTML\n</div>'];
  const corpus = blocks.map((block) => 'Intro\n\n' + block + '\n\nEnd');
  corpus.push('---\ntitle: Synthetic\n---\n\nEnd');
  for (const fence of ['```', '~~~']) for (const language of ['', 'ts']) {
    const code = fence + language + '\nconst a = 1;\n' + fence;
    for (const next of ['', table, '- one\n- two', '# Heading', '```\nsecond\n```', '~~~\nsecond\n~~~']) {
      corpus.push('Intro\n\n' + code + '\n\n' + next);
    }
  }

  function viewFor(doc: string, pos: number, incomplete = false) {
    const c = createCompartments();
    const ctx = { app: null, path: () => 'Synthetic.md', resolve: () => 'Note.md', properties: () => 'visible' as const, showInlineTitle: () => false };
    let tick = Date.now();
    // Expiring every parser slice exercises recovery without depending on CPU load.
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => tick += incomplete || budget === 'expired' ? 100 : 0);
    try {
      let state = EditorState.create({ doc, selection: { anchor: pos }, extensions: [createExtensions(null, ctx, DEFAULT_SETTINGS, 'source', c), EditorState.lineSeparator.of(doc.includes('\r\n') ? '\r\n' : '\n')] });
      if (incomplete) expect(syntaxTree(state).length).toBeLessThan(pos);
      if (incomplete && budget === 'complete') clock.mockImplementation(() => tick);
      state = state.update({ effects: c.mode.reconfigure(visual()) }).state;
      state = state.update({ selection: state.selection }).state;
      return new EditorView({ state, parent: document.body });
    } finally { clock.mockRestore(); }
  }

  function press(view: EditorView, key: string, shiftKey = false) {
    let tick = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => tick += budget === 'expired' ? 100 : 0);
    try {
      return runScopeHandlers(view, new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }), 'editor');
    } finally { clock.mockRestore(); }
  }


  it('places the caret beside a fence when the initial parse stops before it', () => {
    const doc = 'Intro\n\n~~~\ncode\n~~~\n\nEnd';
    const view = viewFor(doc, 7, true);
    try {
      expect(view.state.selection.main.head).toBe(6);
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe('Intro\n\n\n~~~\ncode\n~~~\n\nEnd');
    } finally { view.destroy(); }
  });

  it('recovers a boundary beyond the initial viewport without parsing the remaining note', () => {
    const prefix = 'Intro\n\n'.repeat(1000);
    const code = '~~~\ncode\n~~~';
    const end = prefix.length + code.length;
    const doc = prefix + code + '\n\n' + 'Tail\n\n'.repeat(1000);
    const view = viewFor(doc, end, true);
    try {
      expect(view.state.selection.main.head).toBe(end + 1);
      const tree = blockTreeAt(view.state, end);
      expect(tree.length).toBeGreaterThanOrEqual(end);
      expect(tree.length).toBeLessThan(end + 100);
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.doc.toString()).toBe(doc.slice(0, end + 1) + '\n' + doc.slice(end + 1));
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
    } finally { view.destroy(); }
  });

  function paragraphCarets(doc: string): { requested: number; paragraph: number }[] {
    const state = create(doc);
    const positions: { requested: number; paragraph: number }[] = [];
    for (let n = 1; n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      if (!line.text) positions.push({ requested: line.from, paragraph: line.from });
    }
    state.field(blockField).decos.between(0, doc.length, (from, to) => {
      if (from === to) return;
      if (from > 0 && !state.doc.lineAt(from - 1).text) positions.push({ requested: from, paragraph: from - 1 });
      if (to < doc.length && !state.doc.lineAt(to + 1).text) positions.push({ requested: to, paragraph: to + 1 });
    });
    return positions;
  }

  const carets = corpus.flatMap((doc, index) => paragraphCarets(doc).map(({ requested, paragraph }) => ({ doc, index, requested, offset: paragraph })));
  const enters = carets.flatMap((caret) => ['\n', '\r\n'].map((separator) => ({ ...caret, separator, ending: separator === '\n' ? 'LF' : 'CRLF' })));

  it.each(enters)('Enter changes only the caret line and undo restores every byte in document $index at $requested ($ending)', ({ doc, requested, offset, separator }) => {
    const original = doc.replace(/\n/g, separator);
    const view = viewFor(original, requested);
    try {
      expect(view.state.selection.main.head).toBe(offset);
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.sliceDoc()).toBe((doc.slice(0, offset) + '\n' + doc.slice(offset)).replace(/\n/g, separator));
      expect(view.state.field(popup)).toBeNull();
      expect(undo(view)).toBe(true);
      expect(view.state.sliceDoc()).toBe(original);
    } finally { view.destroy(); }
  });

  const keys = carets.flatMap((caret) => ['Shift-Enter', 'Backspace', 'Delete', 'Tab', 'Shift-Tab', ' ', '`'].map((key) => ({ ...caret, key })));
  it.each(keys)('keeps $key local in document $index at $requested', ({ doc, requested, offset, key }) => {
    const view = viewFor(doc, requested);
    try {
      expect(view.state.selection.main.head).toBe(offset);
      let expected = doc;
      if (key === ' ' || key === '`') {
        const insert = () => view.state.update(view.state.replaceSelection(key), { userEvent: 'input.type' });
        if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, offset, offset, key, insert))) view.dispatch(insert());
        expected = doc.slice(0, offset) + key + doc.slice(offset);
      } else {
        press(view, key.replace('Shift-', ''), key.startsWith('Shift-'));
        if (key === 'Shift-Enter' || key === 'Tab') expected = doc.slice(0, offset) + (key === 'Shift-Enter' ? '\n' : '\t') + doc.slice(offset);
        if (key === 'Backspace' && offset > 0) expected = doc.slice(0, offset - 1) + doc.slice(offset);
        if (key === 'Delete' && offset < doc.length) expected = doc.slice(0, offset) + doc.slice(offset + 1);
      }
      expect(view.state.doc.toString(), `${key} at ${offset} in ${doc}`).toBe(expected);
      expect(view.state.field(popup)).toBeNull();
      if (expected !== doc) {
        expect(undo(view)).toBe(true);
        expect(view.state.doc.toString()).toBe(doc);
      }
    } finally { view.destroy(); }
  });

  it.each(['```', '~~~'])('Enter at the closing %s edge leaves the following blocks intact', (fence) => {
    const code = fence + 'ts\nconst a = 1;\n' + fence;
    for (const tail of ['', '\n', '\n\n' + table]) {
      const doc = code + tail;
      const view = viewFor(doc, code.length);
      try {
        expect(press(view, 'Enter')).toBe(true);
        expect(view.state.doc.toString()).toBe(code + '\n' + tail);
        expect(view.state.field(popup)).toBeNull();
        expect(undo(view)).toBe(true);
        expect(view.state.doc.toString()).toBe(doc);
      } finally { view.destroy(); }
    }
  });

  it('types beside a rendered block without extending its closing fence', () => {
    const code = '~~~ts\nconst a = 1;\n~~~';
    const doc = code + '\n\n' + table;
    const view = viewFor(doc, code.length);
    try {
      view.dispatch(view.state.replaceSelection('`'), { userEvent: 'input.type' });
      expect(view.state.doc.toString()).toBe(code + '\n`\n' + table);
    } finally { view.destroy(); }
  });
});

describe('Markdown byte identity', () => {
  const corpus = [
    '- one\n  - two\n    4) three\n\nEnd',
    '| A | B |\n|:--|--:|\n| x\\|y | **z** |\n\nEnd',
    'word[^a] and ^[inline]\n\n[^a]: text\n    continuation\n\nEnd',
    '<div data-x="a">\n<p>HTML &amp; text</p>\n</div>\n\nEnd',
    '$x$\n\n$$\n\\frac{1}{2}\n$$\n\nEnd',
    '> [!note]- Title\n> body\n> - child\n\nEnd',
    '~~~~ts\nconst literal = "```";\n~~~~\n\nEnd',
    '---\ntitle: "A: B"\nlist: [one, two]\n---\n\nEnd',
    '# Title\r\n\r\n**bold** and [[Target|alias]]\r\n\r\nEnd\r\n',
  ];
  it.each(corpus)('switching modes and inserting then deleting keeps bytes: %s', async (text) => {
    const vault = new Vault(new MemoryFS('Synthetic visual corpus', { 'Corpus.md': text }));
    await vault.load();
    const app = { vault, ui: { notice() {} } } as unknown as App;
    const docs = new DocRegistry(app);
    const model = docs.acquire('Corpus.md');
    await model.loaded;
    const slot = new Compartment();
    let state = EditorState.create({ doc: model.doc, selection: { anchor: model.doc.length }, extensions: [markdownSupport(), context, slot.of([])] });
    for (const extension of [visual(), [], visual(), []]) {
      const tr = state.update({ effects: slot.reconfigure(extension) });
      expect(tr.docChanged).toBe(false);
      state = tr.state;
    }
    state = state.update({ effects: slot.reconfigure(visual()) }).state;
    const add = state.update(state.replaceSelection('x'), { userEvent: 'input.type' });
    model.applyLocal(null, add.changes, add.state.doc);
    state = add.state;
    const remove = state.update({ changes: { from: state.selection.main.head - 1, to: state.selection.main.head }, userEvent: 'delete.backward' });
    model.applyLocal(null, remove.changes, remove.state.doc);
    await model.flush();
    expect(await vault.read('Corpus.md')).toBe(text);
    docs.release(model);
    docs.dispose();
    vault.dispose();
  });
});
