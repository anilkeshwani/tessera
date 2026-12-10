import { isXmlText } from '../linkActions';
import type { ConnectionPoint, StyleSourceApi } from '../protocolAreas';
import { ctx, requireEditable, requireUnlocked } from './ctx';

/* eslint-disable @typescript-eslint/no-explicit-any */
const MAX_POINTS = 1000;

function styledCells(): any[] {
  const { graph } = ctx;
  return graph.getSelectionCells().filter((cell: any) => graph.model.isVertex(cell) || graph.model.isEdge(cell));
}

function oneShape(): any {
  const { graph } = ctx;
  const cell = graph.getSelectionCount() === 1 ? graph.getSelectionCell() : null;
  return cell && graph.model.isVertex(cell) ? cell : null;
}

function finite(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${field} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function checkedPoint(value: unknown): ConnectionPoint {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid connection point.');
  const p = value as Record<string, unknown>;
  if (typeof p.perimeter !== 'boolean') throw new Error('Invalid connection point.');
  return {
    x: finite(p.x, 'X', 0, 1), y: finite(p.y, 'Y', 0, 1),
    dx: finite(p.dx, 'Offset X', -1e6, 1e6), dy: finite(p.dy, 'Offset Y', -1e6, 1e6),
    perimeter: p.perimeter,
  };
}

/** Reads stock's `points` style, `[[x,y,perimeter,dx,dy],...]`; anything else counts as no custom points. */
function parsePoints(text: unknown): ConnectionPoint[] | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    const list = JSON.parse(text);
    if (!Array.isArray(list)) return null;
    return list.filter(Array.isArray).map((p: unknown[]) => ({
      x: Number(p[0]) || 0, y: Number(p[1]) || 0, perimeter: p[2] == null ? true : Number(p[2]) !== 0,
      dx: Number(p[3]) || 0, dy: Number(p[4]) || 0,
    }));
  } catch {
    return null;
  }
}

export const styleSourceApi: StyleSourceApi = {
  styleSource() {
    const cells = styledCells();
    if (!cells.length) return null;
    return { style: String(ctx.graph.model.getStyle(cells[0]) ?? ''), count: cells.length };
  },

  setStyleSource(style) {
    requireEditable();
    if (typeof style !== 'string' || !isXmlText(style)) throw new Error('The style is too long or holds characters a file cannot store.');
    const cells = styledCells();
    if (!cells.length) throw new Error('Select a shape or connector to edit its style.');
    requireUnlocked(cells);
    // As stock's dialog: line breaks typed into the box are not part of a style.
    const next = style.replace(/[\r\n]+/g, '').trim();
    const { graph } = ctx;
    if (cells.every((cell: any) => (graph.model.getStyle(cell) ?? '') === next)) return;
    graph.model.beginUpdate();
    try {
      graph.setCellStyle(next, cells);
    } finally {
      graph.model.endUpdate();
    }
  },

  connectionPoints() {
    const cell = oneShape();
    if (!cell) return null;
    const { graph } = ctx;
    const state = graph.view.getState(cell) ?? graph.view.createState(cell);
    const geo = graph.model.getGeometry(cell);
    const current = (graph.getAllConnectionConstraints(state, true) ?? []).filter((c: any) => c?.point).map((c: any) => ({
      x: c.point.x, y: c.point.y, perimeter: c.perimeter !== false, dx: c.dx || 0, dy: c.dy || 0,
    }));
    return {
      custom: parsePoints(graph.getCurrentCellStyle(cell).points),
      current,
      connectable: graph.isCellConnectable(cell),
      width: geo?.width ?? 0,
      height: geo?.height ?? 0,
    };
  },

  setConnectionPoints(points, connectable) {
    requireEditable();
    if (points !== null && (!Array.isArray(points) || points.length > MAX_POINTS)) throw new Error(`Use at most ${MAX_POINTS} connection points.`);
    if (typeof connectable !== 'boolean') throw new Error('Choose whether connectors may attach.');
    const cell = oneShape();
    if (!cell) throw new Error('Select one shape to edit its connection points.');
    requireUnlocked([cell]);
    const list = points?.map(checkedPoint) ?? null;
    const { graph } = ctx;
    graph.model.beginUpdate();
    try {
      graph.setCellStyles('points', list && `[${list.map((p) => `[${p.x},${p.y},${p.perimeter ? 1 : 0},${p.dx},${p.dy}]`).join(',')}]`, [cell]);
      if (connectable !== graph.isCellConnectable(cell)) graph.setCellStyles('connectable', connectable ? null : '0', [cell]);
    } finally {
      graph.model.endUpdate();
    }
  },
};
