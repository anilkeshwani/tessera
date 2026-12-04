// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { EditorState } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { Rulers } from '@/features/skin/editor/rulers';
import * as model from '@/features/skin/editor/rulerModel';
const rulerCss = readFileSync('src/features/skin/editor/rulers.css', 'utf8');

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

function fixture(count = 1000) {
  vi.useFakeTimers();
  const style = document.body.appendChild(document.createElement('style'));
  style.textContent = rulerCss;
  const dom = document.body.appendChild(document.createElement('div'));
  const scrollDOM = dom.appendChild(document.createElement('div'));
  const contentDOM = scrollDOM.appendChild(document.createElement('div'));
  let measure: { read: () => unknown; write: (value: unknown) => void };
  const view = {
    dom, scrollDOM, contentDOM,
    state: EditorState.create({ doc: Array.from({ length: count }, (_, i) => `# Heading ${i}\nBody text.`).join('\n') }),
    dispatch: vi.fn(),
    focus: vi.fn(),
    requestMeasure: vi.fn((request) => { measure = request; }),
    contentHeight: count * 40, documentTop: 0, defaultCharacterWidth: 8,
    coordsAtPos: () => null,
    lineBlockAt: vi.fn((from: number) => ({ top: view.state.doc.lineAt(from).number * 20 })),
  };
  const plugin = new Rulers(view as unknown as EditorView);
  const toolbar = dom.querySelector<HTMLElement>('[role="toolbar"]')!;
  Object.defineProperty(toolbar, 'clientHeight', { value: 600, configurable: true });
  const flush = () => measure.write(measure.read());
  flush();
  const ticks = () => [...toolbar.querySelectorAll<HTMLButtonElement>('button')];
  const select = (anchor: number) => {
    view.state = view.state.update({ selection: { anchor } }).state;
    plugin.update({ selectionSet: true } as ViewUpdate);
    flush();
  };
  return { view, plugin, toolbar, ticks, flush, select };
}

describe('ruler review regressions', () => {
  it('restores cached ticks when the caret leaves their neighborhood', () => {
    const base = [0, 2];
    const ys = [0, 2, 50];
    expect(model.currentTicks(base, ys, 600, 1)).toEqual(new Set([1, 2]));
    expect(model.currentTicks(base, ys, 600, 2)).toEqual(new Set([0, 2]));
    expect(model.currentTicks(base, ys, 600, -1)).toEqual(new Set(base));
    expect(base).toEqual([0, 2]);
  });

  it('excludes quiet ticks from pointer targets while retaining keyboard activation', () => {
    const f = fixture();
    const ticks = f.ticks();
    const quiet = ticks[1];
    expect(quiet.hasAttribute('data-quiet')).toBe(true);
    expect(getComputedStyle(quiet).pointerEvents).toBe('none');
    expect(getComputedStyle(ticks[0]).pointerEvents).not.toBe('none');
    expect(quiet.disabled).toBe(false);
    ticks[0].focus();
    ticks[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(quiet);
    expect(quiet.tabIndex).toBe(0);
    quiet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(f.view.dispatch.mock.calls[0][0].selection.anchor).toBe(Number(quiet.dataset.from));
    ticks[0].click();
    expect(f.view.dispatch.mock.calls[1][0].selection.anchor).toBe(0);
    f.plugin.destroy();
  });

  it('reuses thinning and touches only affected tick elements on caret changes', () => {
    const thinning = vi.spyOn(model, 'visibleTicks');
    const f = fixture(5000);
    expect(thinning).toHaveBeenCalledOnce();
    thinning.mockClear();
    const reads = vi.spyOn(Element.prototype, 'hasAttribute');
    const writes = vi.spyOn(Element.prototype, 'toggleAttribute');
    const ticks = f.ticks();
    for (const index of [1, 2, 125, 126, 0]) {
      reads.mockClear();
      writes.mockClear();
      f.select(Number(ticks[index].dataset.from));
      expect(thinning).not.toHaveBeenCalled();
      expect(reads.mock.calls.length).toBeLessThan(10);
      expect(writes.mock.calls.length).toBeLessThan(10);
      expect(ticks[index].hasAttribute('data-current')).toBe(true);
      expect(ticks[index].hasAttribute('data-quiet')).toBe(false);
      expect(f.toolbar.querySelectorAll('[data-current]')).toHaveLength(1);
      const shown = ticks.filter((tick) => !tick.hasAttribute('data-quiet'));
      const ys = shown.map((tick) => Number(tick.style.transform.match(/[\d.]+/)![0])).sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(25);
    }
    writes.mockClear();
    f.select(2);
    expect(writes).not.toHaveBeenCalled();
    f.plugin.destroy();
  });

  it('recomputes thinning after debounced edits and geometry changes', () => {
    const thinning = vi.spyOn(model, 'visibleTicks');
    const f = fixture();
    thinning.mockClear();
    for (let i = 0; i < 3; i++) {
      const head = f.view.state.doc.length;
      f.view.state = f.view.state.update({ changes: { from: head, insert: 'x' }, selection: { anchor: head + 1 } }).state;
      f.plugin.update({ docChanged: true, selectionSet: true, geometryChanged: true } as ViewUpdate);
      f.flush();
      vi.advanceTimersByTime(100);
    }
    expect(thinning).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    f.flush();
    expect(thinning).toHaveBeenCalledOnce();
    thinning.mockClear();
    Object.defineProperty(f.toolbar, 'clientHeight', { value: 300 });
    f.plugin.update({ geometryChanged: true } as ViewUpdate);
    vi.advanceTimersByTime(250);
    f.flush();
    expect(thinning).toHaveBeenCalledOnce();
    expect(thinning.mock.calls[0][2]).toBe(300);
    f.plugin.destroy();
  });
});
