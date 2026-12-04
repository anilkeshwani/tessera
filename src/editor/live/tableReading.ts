import type { App } from '@/core/app';
import { openDocs } from '../doc/openDocs';
import { TableController } from './table';
import { isolateHistory } from '@codemirror/commands';

export function readingTable(app: App, path: string, source: string, line: number, element: HTMLElement, footnotes?: ReadonlyMap<string, number>): () => void {
  let ctl: TableController;
  const position = () => {
    const doc = openDocs(app)?.get(path)?.doc;
    return doc ? doc.line(Math.min(line + 1, doc.lines)).from : Number(element.dataset.position ?? 0);
  };
  ctl = new TableController(source.replace(/\r\n/g, '\n'), {
    app, path: () => path, position, reading: true, footnotes, measure: () => {}, leave: () => {}, raw: () => {},
    write(from, to, insert) {
      const model = openDocs(app)?.get(path), pos = position();
      const editor = app.workspace.leavesForFile(path).find(leaf => leaf.editor)?.editor;
      if (editor) editor.cm.dispatch({ changes: { from: pos + from, to: pos + to, insert }, userEvent: 'input.table.action', annotations: isolateHistory.of('full') });
      else if (model) model.replace(pos + from, pos + to, insert);
      else void app.vault.process(path, text => {
        const sep = text.includes('\r\n') ? '\r\n' : '\n', lines = text.split(/\r?\n/);
        const before = lines.slice(0, line).join('\n').length + (line ? 1 : 0), normalized = lines.join('\n');
        return (normalized.slice(0, before + from) + insert + normalized.slice(before + to)).replace(/\n/g, sep);
      }).catch(() => app.ui.notice('Could not update the table', { kind: 'error' }));
    },
  });
  element.replaceWith(ctl.wrap);
  return () => ctl.destroy();
}
