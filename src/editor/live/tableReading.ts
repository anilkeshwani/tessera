import type { App } from '@/core/app';
import { openDocs } from '../doc/openDocs';
import { TableController } from './table';
import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, type ChangeDesc } from '@codemirror/state';
import { parseTable, tableCellRange } from '../logic/tableModel';
import type { DocPeer } from '../doc/registry';

export function readingTable(app: App, path: string, source: string, line: number, element: HTMLElement, footnotes?: ReadonlyMap<string, number>): () => void {
  source = source.replace(/\r\n/g, '\n');
  const table = parseTable(source);
  if (!table) return () => {};
  const registry = openDocs(app), model = registry?.acquire(path);
  let start = 0, changes: ChangeDesc | undefined, dead = false;
  const position = () => changes?.mapPos(start, 1) ?? Number(element.dataset.position ?? 0);
  const track = (next: ChangeSet) => { if (changes) changes = changes.composeDesc(next); };
  const peer: DocPeer = { applyRemote: track, applyReload: track };
  const ctl = new TableController(source, {
    app, path: () => model?.path ?? path, position, reading: true, footnotes, measure: () => {}, leave: () => {}, raw: () => {}, write: () => {},
    toggleTask(cell, offset, checked) {
      const range = tableCellRange(ctl.text, ctl.model, cell.row, cell.col);
      const from = position(), to = changes?.mapPos(start + ctl.text.length, -1) ?? from;
      const current = model?.doc.sliceString(from, Math.max(from, to)) ?? '';
      const parsed = parseTable(current);
      const cellFrom = range && changes?.mapPos(start + range.from, 1);
      const cellTo = range && changes?.mapPos(start + range.to, -1);
      const valid = model && !model.disposed && changes && range && parsed && cellFrom != null && cellTo != null
        && !changes.touchesRange(start + range.from, start + range.to)
        && model.doc.sliceString(cellFrom, cellTo) === ctl.text.slice(range.from, range.to)
        && /^\[[ xX]\]$/.test(ctl.text.slice(range.from + offset - 1, range.from + offset + 2));
      if (valid) {
        const at = cellFrom + offset, insert = checked ? 'x' : ' ';
        const editor = app.workspace.leavesForFile(model.path).find(leaf => leaf.editor)?.editor;
        if (editor) editor.cm.dispatch({ changes: { from: at, to: at + 1, insert }, userEvent: 'input.table.action', annotations: isolateHistory.of('full') });
        else model.replace(at, at + 1, insert);
      } else app.ui.notice('The table changed. Try the task again after it refreshes.');
      if (model && changes && parsed) {
        const updated = model.doc.sliceString(from, Math.max(from, to));
        ctl.update(updated);
        start = from; changes = ChangeSet.empty(model.doc.length).desc;
      }
    },
  }, table);
  if (model) {
    void model.loaded.then(() => {
      if (dead || model.disposed) return;
      start = model.doc.line(Math.min(line + 1, model.doc.lines)).from;
      if (model.doc.sliceString(start, start + source.length) === source) changes = ChangeSet.empty(model.doc.length).desc;
      model.peers.add(peer);
    });
  }
  element.replaceWith(ctl.wrap);
  return () => { dead = true; model?.peers.delete(peer); if (model) registry!.release(model); ctl.destroy(); };
}
