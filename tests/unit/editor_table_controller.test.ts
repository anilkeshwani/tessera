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
