import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import type { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { emptyTable, serializeTable } from '../logic/tableModel';
import { tableActions, tableControllerFor } from './table';
import { setTableRaw } from './tableState';

export function tableCommands(app: App): Command[] {
  return tableActions.map(([action, name]) => ({ id: `editor:table-${action}`, name: `Table: ${name.toLowerCase()}`, check(checking) {
    const view = app.workspace.activeEditor()?.cm;
    if (!view) return false;
    const ctl = tableControllerFor(view);
    if (action === 'raw') {
      let node = syntaxTree(view.state).resolveInner(view.state.selection.main.head, 1);
      while (node.parent && node.name !== 'Table') node = node.parent;
      if (node.name === 'Table') {
        if (!checking) view.dispatch({ selection: { anchor: view.state.doc.lineAt(node.from).from }, effects: setTableRaw.of(view.state.doc.lineAt(node.from).from) });
        return true;
      }
    }
    if (!ctl) return false;
    if (!checking) ctl.act(action);
    return true;
  } }));
}

export function insertTablePicker(app: App, view: EditorView): void {
  let cols = 3, rows = 3;
  app.ui.modal({ title: 'Insert table', content: close => <form class="lp-table-picker" onSubmit={e => {
    e.preventDefault(); const text = '\n' + serializeTable(emptyTable(cols, rows)) + '\n';
    view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.table.action' }); close(); view.focus();
  }}>
    <label>Columns<input type="number" min="1" max="100" value={cols} onInput={e => cols = Math.max(1, Math.min(100, Number(e.currentTarget.value) || 1))} /></label>
    <label>Rows<input type="number" min="1" max="500" value={rows} onInput={e => rows = Math.max(1, Math.min(500, Number(e.currentTarget.value) || 1))} /></label>
    <button type="submit">Insert table</button>
  </form> });
}
