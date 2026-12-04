// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeSet } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { TableController, TableWidget, type TableHost } from '@/editor/live/table';
import { readingTable } from '@/editor/live/tableReading';
import { parseTable } from '@/editor/logic/tableModel';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { SettingsStore } from '@/core/settings';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';

const source = '| A | B |\n| --- | --- |\n| [ ] gather [x] label | 2 |';
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanups.splice(0).reverse()) await stop(); document.body.replaceChildren(); vi.restoreAllMocks(); });

async function fixture(text = source) {
  const fs = new MemoryFS('Invented tables'), vault = new Vault(fs);
  await vault.load(); await vault.create('Table.md', text);
  const app = {
    vault, settings: new SettingsStore(fs), metadata: { resolve: (path: string) => path },
    workspace: { leavesForFile: () => [] }, ui: { notice: vi.fn() },
  } as unknown as App;
  const docs = new DocRegistry(app); setOpenDocs(app, docs);
  const model = docs.acquire('Table.md'); await model.loaded;
  cleanups.push(async () => { await docs.flushAll(); docs.release(model); docs.dispose(); model.dispose(); setOpenDocs(app, null); vault.dispose(); await app.settings.flush(); });
  return { app, model };
}

async function reading(text = source, table = source, line = 0) {
  const result = await fixture(text), host = document.body.appendChild(document.createElement('div'));
  const originalPeers = result.model.peers.size;
  const stop = readingTable(result.app, 'Table.md', table, line, host);
  cleanups.push(stop); await Promise.resolve();
  const wrap = document.querySelector<HTMLElement>('.lp-table-widget')!;
  return { ...result, wrap, stop, originalPeers };
}

describe('reading table tasks', () => {
  it('preserves a newer header and writes only the task character', async () => {
    const { model, wrap } = await reading();
    const at = source.indexOf('B'); model.replace(at, at + 1, 'C');
    const changes: { from: number; to: number; insert: string }[] = [];
    const capture = (change: ChangeSet) => change.iterChanges((from, to, _a, _b, insert) => changes.push({ from, to, insert: insert.toString() }));
    model.peers.add({ applyRemote: capture, applyReload: capture });
    wrap.querySelector<HTMLInputElement>('input')!.click();
    expect(model.doc.toString()).toBe(source.replace('B', 'C').replace('[ ]', '[x]'));
    expect(changes).toEqual([{ from: source.indexOf('[ ]') + 1, to: source.indexOf('[ ]') + 2, insert: 'x' }]);
    wrap.querySelectorAll<HTMLInputElement>('input')[1].click();
    expect(model.doc.toString()).toContain('[x] gather [ ] label');
  });
  it('maps insertions and deletions above the table', async () => {
    const before = 'Old paragraph.\n\n';
    const { model, wrap } = await reading(before + source, source, 2);
    model.replace(0, before.length, 'A longer paragraph.\nAnother line.\n\n');
    wrap.querySelector<HTMLInputElement>('input')!.click();
    expect(model.doc.toString()).toBe('A longer paragraph.\nAnother line.\n\n' + source.replace('[ ]', '[x]'));
  });
  it('targets tasks after escaped pipes in a cell ending with a backslash', async () => {
    const table = 'A | B\n--- | ---\nleft \\| pipe | [ ] gather\\';
    const { model, wrap } = await reading(table, table);
    wrap.querySelector<HTMLInputElement>('input')!.click();
    expect(model.doc.toString()).toBe(table.replace('[ ]', '[x]'));
  });
  it('rejects a changed target cell and refreshes before another toggle', async () => {
    const { app, model, wrap } = await reading();
    const at = source.indexOf('gather'); model.replace(at, at + 6, 'inspect');
    wrap.querySelector<HTMLInputElement>('input')!.click();
    expect(model.doc.toString()).toBe(source.replace('gather', 'inspect')); expect(app.ui.notice).toHaveBeenCalledOnce();
    wrap.querySelector<HTMLInputElement>('input')!.click();
    expect(model.doc.toString()).toContain('[x] inspect');
  });
  it('rejects a deleted table without touching its replacement', async () => {
    const { model, wrap } = await reading();
    model.replace(0, source.length, 'Keep this paragraph intact.');
    wrap.querySelector<HTMLInputElement>('input')!.click();
    expect(model.doc.toString()).toBe('Keep this paragraph intact.');
  });
  it('removes its document peer on disposal', async () => {
    const { model, stop, originalPeers } = await reading();
    expect(model.peers.size).toBe(originalPeers + 1); stop(); expect(model.peers.size).toBe(originalPeers);
    cleanups.pop();
  });
  it('keeps the original rendering when the model cannot parse the table', async () => {
    const { app } = await fixture(), element = document.body.appendChild(document.createElement('table'));
    element.textContent = 'Source fallback';
    cleanups.push(readingTable(app, 'Table.md', '| A |\ninvalid', 0, element));
    expect(element.isConnected).toBe(true); expect(element.textContent).toBe('Source fallback');
    const view = new EditorView({ parent: document.body }); cleanups.push(() => view.destroy());
    expect(new TableWidget('| A |\ninvalid').toDOM(view).textContent).toBe('| A |\ninvalid');
  });
});

describe('mounted table updates', () => {
  it.each([false, true])('preserves peer images with a cell editor active: %s', async editing => {
    const { app } = await fixture();
    const resource = vi.spyOn(app.vault, 'resourceUrl').mockResolvedValue('blob:synthetic-table-image');
    const text = '| Image | Value |\n| --- | --- |\n' + Array.from({ length: 10 }, (_, i) => `| ![Pear](pear.png) | value ${i} |`).join('\n');
    const host: TableHost = { app, path: () => 'Table.md', position: () => 0, write: () => {}, leave: () => {}, raw: () => {}, measure: () => {} };
    const ctl = new TableController(text, host, parseTable(text)!); document.body.append(ctl.wrap); cleanups.push(() => ctl.destroy());
    await Promise.resolve();
    const images = [...ctl.wrap.querySelectorAll('img')], cells = [...ctl.wrap.querySelectorAll('.lp-cell')];
    expect(images).toHaveLength(10); expect(resource).toHaveBeenCalledOnce(); resource.mockClear();
    if (editing) ctl.wrap.querySelector<HTMLElement>('.lp-cell[data-row="1"][data-col="1"]')!.click();
    const editor = ctl.cellEditor;
    expect(ctl.update(text.replace('value 0', 'updated'))).toBe(true);
    await Promise.resolve();
    expect([...ctl.wrap.querySelectorAll('img')]).toEqual(images);
    expect([...ctl.wrap.querySelectorAll('.lp-cell')]).toEqual(cells);
    expect(ctl.cellEditor).toBe(editor); expect(resource).not.toHaveBeenCalled();
    expect(ctl.wrap.querySelector('.lp-cell[data-row="0"][data-col="1"]')?.textContent).toBe('updated');
    ctl.update(text.replace('![Pear]', '![Updated pear]'));
    await Promise.resolve(); expect(resource).not.toHaveBeenCalled();
    expect(ctl.wrap.querySelector('img')?.alt).toBe('Updated pear');
  });
});

describe('table action menus', () => {
  const labels = (items: MenuItem[]): string[] => items.flatMap(item => item.type === 'separator' ? [] : [item.label, ...labels(item.submenu ?? [])]);

  it('filters handle menus by axis and groups column options in submenus', async () => {
    const { app } = await fixture();
    const menu = vi.fn(); app.ui.menu = menu;
    const host: TableHost = { app, path: () => 'Table.md', position: () => 0, write: () => {}, leave: () => {}, raw: () => {}, measure: () => {} };
    const ctl = new TableController(source, host, parseTable(source)!); document.body.append(ctl.wrap); cleanups.push(() => ctl.destroy());
    ctl.wrap.querySelector<HTMLButtonElement>('[aria-label="Column 1 actions"]')!.click();
    const column = menu.mock.lastCall![0] as MenuItem[];
    expect(labels(column).filter(label => /\brow\b/.test(label))).toEqual([]);
    expect(labels(column)).toContain('Duplicate column');
    expect(column.filter(item => item.type === 'separator').length).toBeGreaterThan(2);
    for (const label of ['Alignment', 'Sort', 'Widths']) expect(column.find(item => item.type !== 'separator' && item.label === label)).toHaveProperty('submenu');
    ctl.wrap.querySelector<HTMLButtonElement>('[aria-label="Row 1 actions"]')!.click();
    const row = labels(menu.mock.lastCall![0]);
    expect(row).toContain('Duplicate row');
    expect(row.filter(label => /^(Insert|Move|Duplicate|Delete|Select|Fit) column|Alignment|Sort|Widths/.test(label))).toEqual([]);
    ctl.wrap.querySelector<HTMLElement>('.lp-cell[data-row="-1"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    const header = labels(menu.mock.lastCall![0]);
    expect(header).not.toContain('Delete row'); expect(header).not.toContain('Insert row above'); expect(header).toContain('Insert row below');
  });

  it('keeps reading menus limited to copying and view options', async () => {
    const { app, wrap } = await reading();
    const menu = vi.fn(); app.ui.menu = menu;
    wrap.querySelector<HTMLButtonElement>('[aria-label="Table actions"]')!.click();
    expect(labels(menu.mock.lastCall![0])).toEqual(['Copy range as tab-separated text', 'Copy range as Markdown', 'Widths', 'Fit column to content', 'Reset widths', 'Keep first column visible']);
  });
});

it('maps shifted vertical wheels only while hovered and removes listeners on disposal', async () => {
  const { wrap } = await reading(), ctl = (wrap as HTMLElement & { tableController: TableController }).tableController;
  const scroll = vi.spyOn(ctl.scroller, 'scrollBy').mockImplementation(() => {});
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    // happy-dom's WheelEvent omits mouse modifiers.
    Object.assign(event, { shiftKey: init.shiftKey, ctrlKey: init.ctrlKey, metaKey: init.metaKey });
    ctl.scroller.dispatchEvent(event); return event;
  };
  ctl.scroller.dispatchEvent(new PointerEvent('pointerenter'));
  expect(wheel({ deltaY: 80 }).defaultPrevented).toBe(false);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
  expect(wheel({ deltaY: 80, shiftKey: true }).defaultPrevented).toBe(true);
  expect(scroll).toHaveBeenLastCalledWith({ left: 80 });
  scroll.mockClear();
  expect(wheel({ deltaY: 80 }).defaultPrevented).toBe(false);
  expect(wheel({ deltaX: 80, shiftKey: true }).defaultPrevented).toBe(false);
  expect(wheel({ deltaY: 80, shiftKey: true, ctrlKey: true }).defaultPrevented).toBe(false);
  expect(scroll).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }));
  expect(wheel({ deltaY: 80, shiftKey: true }).defaultPrevented).toBe(false);
  ctl.scroller.dispatchEvent(new PointerEvent('pointerenter', { shiftKey: true }));
  expect(wheel({ deltaY: 80, shiftKey: true }).defaultPrevented).toBe(true);
  window.dispatchEvent(new Event('blur'));
  expect(wheel({ deltaY: 80, shiftKey: true }).defaultPrevented).toBe(false);
  ctl.scroller.dispatchEvent(new Event('pointerleave'));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
  expect(wheel({ deltaY: 80, shiftKey: true }).defaultPrevented).toBe(false);
  ctl.scroller.dispatchEvent(new PointerEvent('pointerenter', { shiftKey: true }));
  ctl.destroy();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
  expect(wheel({ deltaY: 80, shiftKey: true }).defaultPrevented).toBe(false);
});

describe('adaptive table controls', () => {
  it('does not persist a captured drag after the table is removed', async () => {
    const { app } = await fixture();
    const position = vi.fn(() => 0);
    const host: TableHost = { app, path: () => 'Table.md', position, write: () => {}, leave: () => {}, raw: () => {}, measure: () => {} };
    const ctl = new TableController(source, host, parseTable(source)!);
    document.body.append(ctl.wrap); await Promise.resolve();
    const edge = ctl.wrap.querySelector<HTMLElement>('.lp-table-resize')!;
    edge.setPointerCapture = vi.fn();
    edge.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 100 }));
    ctl.destroy(); position.mockClear();
    edge.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true }));
    expect(position).not.toHaveBeenCalled();
  });

  it('puts one full-height resize control per column outside the sticky header', async () => {
    const { wrap } = await reading();
    expect(wrap.querySelectorAll('.lp-table-edges > .lp-table-resize')).toHaveLength(2);
    expect(wrap.querySelector('thead .lp-table-resize')).toBeNull();
    const edge = wrap.querySelector('.lp-table-resize')!;
    expect(edge.getAttribute('aria-orientation')).toBe('vertical');
    expect(edge.hasAttribute('aria-valuemin')).toBe(true);
    expect(edge.hasAttribute('aria-valuemax')).toBe(true);
  });

  it('uses the vertical viewport only above the measured row threshold', async () => {
    const { wrap } = await reading();
    const ctl = (wrap as HTMLElement & { tableController: TableController }).tableController;
    const table = (rows: number) => '| Label |\n| --- |\n' + Array.from({ length: rows }, (_, row) => `| Station ${row} |`).join('\n');
    ctl.update(table(60));
    expect(wrap.classList.contains('lp-table-virtual')).toBe(false);
    expect(wrap.querySelectorAll('tbody .lp-cell')).toHaveLength(60);
    ctl.update(table(2000));
    expect(wrap.classList.contains('lp-table-virtual')).toBe(true);
    expect(wrap.querySelectorAll('tbody .lp-cell').length).toBeLessThan(100);
    ctl.update(table(7));
    expect(wrap.classList.contains('lp-table-virtual')).toBe(false);
    expect(wrap.querySelectorAll('tbody .lp-cell')).toHaveLength(7);
  });

  it('leaves inserted columns adaptive and clears saved widths on reset', async () => {
    const { app } = await fixture();
    const host: TableHost = { app, path: () => 'Table.md', position: () => 0, write: () => {}, leave: () => {}, raw: () => {}, measure: () => {} };
    const ctl = new TableController(source, host, parseTable(source)!);
    document.body.append(ctl.wrap); cleanups.push(() => ctl.destroy());
    await Promise.resolve();
    ctl.wrap.querySelector('.lp-table-resize')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    ctl.act('column-after', { row: -1, col: 0 });
    const saved = () => app.settings.data<Record<string, { widths: number[] }[]>>('tableViews', {})['Table.md'].at(-1)!.widths;
    expect(saved()[0]).toBeGreaterThan(0); expect(saved()[1]).toBe(0);
    ctl.act('reset-widths'); expect(saved()).toEqual([]);
  });
});
