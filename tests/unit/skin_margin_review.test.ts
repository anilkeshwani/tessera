// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { MarginLayer, readingMargin } from '@/features/skin/editor/margin';
import { createMarkdownIt } from '@/editor/render/markdown';

class Observer {
  static all: Observer[] = [];
  targets = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) { Observer.all.push(this); }
  observe(el: Element) { this.targets.add(el); }
  unobserve(el: Element) { this.targets.delete(el); }
  disconnect() { this.targets.clear(); }
  fire(el: Element, width = 1200) {
    this.callback([{ target: el, contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}
let frame: FrameRequestCallback | undefined;
beforeEach(() => {
  Observer.all = [];
  frame = undefined;
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined; });
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});
function flush() { const cb = frame; frame = undefined; cb?.(0); }
function root() {
  const root = document.body.appendChild(document.createElement('div'));
  root.className = 'md-view';
  root.setAttribute('data-margin-wide', '');
  return root;
}
function editor() {
  const outer = root();
  const dom = outer.appendChild(document.createElement('div'));
  const scrollDOM = dom.appendChild(document.createElement('div'));
  const contentDOM = scrollDOM.appendChild(document.createElement('div'));
  const state = EditorState.create({ doc: 'A[^a] B[^b]\n\n[^a]: Alpha\n[^b]: Beta' });
  let req: { read: () => unknown; write: (m: unknown) => void };
  const view = {
    dom, scrollDOM, contentDOM, state, documentTop: 0,
    visibleRanges: [{ from: 0, to: state.doc.length }],
    lineBlockAt: () => ({ top: 0 }),
    requestMeasure: vi.fn((r) => { req = r; }),
  };
  const layer = new MarginLayer(view as unknown as EditorView);
  return { outer, dom, view, layer, measure: () => req.write(req.read()) };
}
it('ignores a measurement queued before margin disposal', () => {
  const f = editor();
  f.layer.destroy();
  f.measure();
  expect(Observer.all.flatMap((o) => [...o.targets])).toEqual([]);
  expect(f.dom.querySelector('.skin-margin-col')).toBeNull();
});
it('ignores observer deliveries after disposal', () => {
  const f = editor();
  f.measure();
  const observers = [...Observer.all];
  f.layer.destroy();
  f.view.requestMeasure.mockClear();
  for (const o of observers) o.fire(f.outer, 1200);
  expect(f.view.requestMeasure).not.toHaveBeenCalled();
  expect(f.outer.hasAttribute('data-margin-wide')).toBe(false);
});
it('restacks editor notes when their rendered heights change', () => {
  const f = editor();
  f.measure();
  const notes = [...f.dom.querySelectorAll<HTMLElement>('.skin-margin-note')];
  let height = 30;
  for (const n of notes) Object.defineProperty(n, 'offsetHeight', { get: () => height });
  f.measure();
  expect(notes[1].style.transform).toBe('translateY(42px)');
  height = 90;
  const observer = Observer.all.find((o) => o.targets.has(notes[0]));
  expect(observer).toBeDefined();
  observer!.fire(notes[0]);
  f.measure();
  expect(notes[1].style.transform).toBe('translateY(102px)');
  f.layer.destroy();
  expect(Observer.all.every((o) => !o.targets.size)).toBe(true);
});
function reading() {
  const outer = root();
  outer.dataset.mode = 'reading';
  const page = outer.appendChild(document.createElement('div'));
  const host = page.appendChild(document.createElement('div'));
  host.className = 'md-rendered';
  host.innerHTML = createMarkdownIt({ breaks: false }).render('```\n[^a]\n```\n\nB[^b] C[^c]\n\n[^a]: Wrong\n[^b]: [Site](https://example.com) *Beta*\n[^c]: Gamma');
  const decoration = readingMargin({ root: outer, page, host, scroll: outer, text: () => '', path: () => 'Synthetic.md', editAt: () => {} });
  decoration.rendered?.();
  flush();
  return { host, decoration };
}
it('uses parser numbering and preserves rendered links and reference targets', () => {
  const { host, decoration } = reading();
  const note = host.querySelector('.skin-margin-col #fn-1')!;
  expect(note.textContent).toContain('Beta');
  expect(note.textContent).not.toContain('Wrong');
  expect(note.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
  expect(note.querySelector('em')?.textContent).toBe('Beta');
  const ref = host.querySelector('.md-footnote-ref a')!;
  expect(host.querySelector(ref.getAttribute('href')!)).toBe(note);
  decoration.dispose();
});
it('restacks reading notes when a note resizes without resizing the host', () => {
  const { host, decoration } = reading();
  const notes = [...host.querySelectorAll<HTMLElement>('.skin-margin-note')];
  let height = 30;
  for (const n of notes) Object.defineProperty(n, 'offsetHeight', { get: () => height });
  decoration.rendered?.();
  flush();
  expect(notes[1].style.transform).toBe('translateY(42px)');
  height = 90;
  const observer = Observer.all.find((o) => o.targets.has(notes[0]));
  expect(observer).toBeDefined();
  observer!.fire(notes[0]);
  flush();
  expect(notes[1].style.transform).toBe('translateY(102px)');
  decoration.dispose();
  expect(Observer.all.every((o) => !o.targets.size)).toBe(true);
});
