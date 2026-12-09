import type { TablesApi } from '../protocolAreas';
import { ctx, requireEditable } from './ctx';

const operations = [
  'insertRowBefore', 'insertRowAfter', 'deleteRow',
  'insertColumnBefore', 'insertColumnAfter', 'deleteColumn', 'merge', 'unmerge',
];

export const tablesApi: TablesApi = {
  insertTableShape(opts, at) {
    if (!opts || typeof opts !== 'object' || !Number.isInteger(opts.rows) || opts.rows < 1 || opts.rows > 50 ||
        !Number.isInteger(opts.cols) || opts.cols < 1 || opts.cols > 50 ||
        (opts.title !== undefined && typeof opts.title !== 'boolean') ||
        (opts.container !== undefined && typeof opts.container !== 'boolean')) {
      throw new Error('Choose 1 to 50 rows and columns and valid table options.');
    }
    if (at != null && (typeof at !== 'object' || ![at.x, at.y].every((n) => Number.isFinite(n) && Math.abs(n) <= 1_000_000))) {
      throw new Error('Invalid table position.');
    }
    requireEditable();
    const { graph } = ctx;
    const parent = graph.getDefaultParent();
    if (graph.isCellLocked(parent)) throw new Error('The active layer is locked.');

    const { rows, cols, title, container } = opts;
    const table = container
      ? graph.createCrossFunctionalSwimlane(rows, cols, null, null, title ? 'Cross-functional flowchart' : null)
      : graph.createTable(rows, cols, 80, 40, title ? 'Table' : null);
    const bounds = graph.getBoundingBoxFromGeometry([table], true);
    const canvas = graph.container as HTMLElement;
    const { scale, translate } = graph.view;
    const x = (canvas.scrollLeft + (at?.x ?? canvas.clientWidth / 2)) / scale - translate.x;
    const y = (canvas.scrollTop + (at?.y ?? canvas.clientHeight / 2)) / scale - translate.y;
    const dx = graph.snap(x - bounds.width / 2) - bounds.x;
    const dy = graph.snap(y - bounds.height / 2) - bounds.y;
    const { mxEventObject } = window as any;

    let inserted;
    graph.model.beginUpdate();
    try {
      inserted = graph.importCells([table], dx, dy, parent);
      if (inserted.length) {
        graph.fireEvent(new mxEventObject('cellsInserted', 'cells', graph.model.getDescendants(inserted[0])));
      }
    } finally {
      graph.model.endUpdate();
    }
    if (inserted.length) {
      graph.setSelectionCells(inserted);
      graph.scrollCellToVisible(inserted[0]);
    }
  },

  tableOp(op) {
    if (!operations.includes(op)) throw new Error('Unknown table operation.');
    const { graph, ui } = ctx;
    const { model } = graph;
    const selection: any[] = graph.getSelectionCells();
    const targets = selection.map((selected) => {
      for (let cell = selected; cell; cell = model.getParent(cell)) {
        if (graph.isTableCell(cell) || graph.isTableRow(cell)) return cell;
      }
      return null;
    }).filter(Boolean);
    const cell = targets[0];
    if (!cell) return false;
    requireEditable();
    if (targets.some((target: any) => graph.isCellLocked(target))) return false;

    if (op === 'merge' || op === 'unmerge') {
      const cells = [...new Set(targets.filter((target) => graph.isTableCell(target)))];
      if (!cells.length) return false;
      if (op === 'unmerge' && !cells.some((target) => {
        const style = graph.getCellStyle(target);
        return style.rowspan != null || style.colspan != null;
      })) return false;
      const normalized = cells.length !== selection.length || cells.some((target, i) => target !== selection[i]);
      if (normalized) graph.setSelectionCells(cells);
      if (op === 'merge' && !ui.getSelectionState().mergeCell) {
        if (normalized) graph.setSelectionCells(selection);
        return false;
      }
    }

    model.beginUpdate();
    try {
      switch (op) {
        case 'insertRowBefore': graph.insertTableRow(cell, true); break;
        case 'insertRowAfter': graph.insertTableRow(cell, false); break;
        case 'deleteRow': graph.deleteTableRow(cell); break;
        case 'insertColumnBefore': graph.insertTableColumn(cell, true); break;
        case 'insertColumnAfter': graph.insertTableColumn(cell, false); break;
        case 'deleteColumn': graph.deleteTableColumn(cell); break;
        case 'merge': ui.actions.get('mergeCells').funct(); break;
        case 'unmerge': ui.actions.get('unmergeCells').funct(); break;
      }
    } finally {
      model.endUpdate();
    }
    return true;
  },
};
