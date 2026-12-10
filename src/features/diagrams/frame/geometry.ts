import type { GeometryApi, LoopSide } from '../protocolAreas';
import { plainCellLabel } from './cellData';
import { ctx, requireEditable, requireUnlocked } from './ctx';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const mxPoint: new (x: number, y: number) => { x: number; y: number };
declare const ArrangePanel: { prototype: { getLoopDirection(state: unknown): LoopSide | null } };

const LOOP_SIDES: LoopSide[] = ['north', 'east', 'south', 'west'];
const DIMENSIONS = ['x', 'y', 'width', 'height'] as const;
const PATCH_KEYS = new Set<string>([
  ...DIMENSIONS, 'relative', 'rotation', 'aspectFixed', 'offset', 'source', 'target', 'points',
  'loopSide', 'edgeLabelPosition',
]);

function selected() {
  const { graph } = ctx;
  const model = graph.model;
  const cell = graph.getSelectionCount() === 1 ? graph.getSelectionCell() : null;
  if (!cell) return null;
  const geo = model.getGeometry(cell);
  const edge = model.isEdge(cell);
  if (!geo || (!edge && !model.isVertex(cell))) return null;
  const source = edge ? model.getTerminal(cell, true) : null;
  const target = edge ? model.getTerminal(cell, false) : null;
  return {
    cell, geo, edge, source, target,
    loop: source != null && source === target,
    edgeLabel: !edge && (graph.isEdgeLabelCell(cell) || (geo.relative && model.isEdge(model.getParent(cell)))),
  };
}

function loopSides(state: any): LoopSide[] {
  const axis = state && ctx.graph.getLoopFixedAxis(state);
  if (axis === 'x') return ['east', 'west'];
  if (axis === 'y') return ['north', 'south'];
  return [...LOOP_SIDES];
}

function numberInRange(value: unknown, field: string, min = -1e6, max = 1e6): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${field} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function point(value: unknown) {
  if (typeof value !== 'object' || value === null || !('x' in value) || !('y' in value)) {
    throw new Error('Enter both point coordinates.');
  }
  return new mxPoint(numberInRange(value.x, 'X'), numberInRange(value.y, 'Y'));
}

function plainPoint(value: { x: number; y: number } | null | undefined) {
  return value ? { x: value.x, y: value.y } : null;
}

export const geometryApi: GeometryApi = {
  geometry() {
    const current = selected();
    if (!current) return null;
    const { graph } = ctx;
    const { cell, geo, source, target, edge, loop, edgeLabel } = current;
    const style = graph.getCurrentCellStyle(cell);
    const state = loop ? graph.view.getState(cell) : null;
    return {
      kind: edge ? 'edge' : 'vertex',
      x: geo.x,
      y: geo.y,
      width: geo.width,
      height: geo.height,
      rotation: Number(style.rotation) || 0,
      relative: !!geo.relative,
      offset: plainPoint(geo.offset),
      aspectFixed: style.aspect === 'fixed',
      source: edge && !source ? plainPoint(geo.getTerminalPoint(true)) : null,
      target: edge && !target ? plainPoint(geo.getTerminalPoint(false)) : null,
      sourceLabel: source ? plainCellLabel(source) : null,
      targetLabel: target ? plainCellLabel(target) : null,
      points: edge ? (geo.points ?? []).flatMap((p: { x: number; y: number } | null) => p ? [{ x: p.x, y: p.y }] : []) : [],
      loop,
      ...(loop ? { loopSide: ArrangePanel.prototype.getLoopDirection(state) ?? undefined, loopSides: loopSides(state) } : {}),
      edgeLabel: edgeLabel ? { position: geo.x } : null,
    };
  },

  setGeometry(patch) {
    requireEditable();
    const current = selected();
    if (!current) throw new Error('Select one shape or connector to edit its geometry.');
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch) ||
        Object.keys(patch).some((key) => !PATCH_KEYS.has(key))) throw new Error('Invalid geometry fields.');
    const { graph } = ctx;
    const model = graph.model;
    const { cell, geo, source, target, edge, loop, edgeLabel } = current;
    requireUnlocked([cell]);
    const next = geo.clone();
    const styles: [key: string, value: string | null][] = [];
    let changed = false;
    for (const key of DIMENSIONS) {
      if (patch[key] === undefined) continue;
      const labelX = edgeLabel && key === 'x';
      const min = key === 'width' || key === 'height' ? 1 : labelX ? -1 : -1e6;
      const value = numberInRange(patch[key], key, min, labelX ? 1 : 1e6);
      if (next[key] !== value) {
        next[key] = value;
        changed = true;
      }
    }
    if (patch.relative !== undefined) {
      if (typeof patch.relative !== 'boolean') throw new Error('Invalid relative position flag.');
      next.relative = patch.relative;
      changed ||= !!geo.relative !== next.relative;
    }
    if (patch.offset !== undefined) {
      next.offset = patch.offset === null ? null : point(patch.offset);
      changed = true;
    }
    if (patch.rotation !== undefined) {
      styles.push(['rotation', String(numberInRange(patch.rotation, 'Rotation'))]);
    }
    if (patch.aspectFixed !== undefined) {
      if (typeof patch.aspectFixed !== 'boolean') throw new Error('Invalid keep proportions flag.');
      styles.push(['aspect', patch.aspectFixed ? 'fixed' : null]);
    }
    for (const end of ['source', 'target'] as const) {
      const value = patch[end];
      if (value === undefined) continue;
      const isSource = end === 'source';
      if (!edge || (isSource ? source : target)) throw new Error('Move the attached shape to change this connector end.');
      next.setTerminalPoint(value === null ? null : point(value), isSource);
      changed = true;
    }
    if (patch.points !== undefined) {
      if (!edge || !Array.isArray(patch.points) || patch.points.length > 10_000) throw new Error('Invalid connector waypoints.');
      next.points = Array.from(patch.points, point);
      changed = true;
    }
    if (patch.edgeLabelPosition !== undefined) {
      if (!edgeLabel) throw new Error('Select a connector label to set its position.');
      const position = numberInRange(patch.edgeLabelPosition, 'Position along the line', -1, 1);
      changed ||= next.x !== position || !next.relative;
      next.x = position;
      next.relative = true;
    }
    if (patch.loopSide !== undefined) {
      if (!loop) throw new Error('Select a self-loop to change its side.');
      if (patch.points !== undefined) throw new Error('Apply the loop side and waypoint changes separately.');
      const state = graph.view.getState(cell);
      const terminal = state?.getVisibleTerminalState(true);
      const side = patch.loopSide;
      if (!terminal || !loopSides(state).includes(side)) throw new Error('This side is unavailable for the loop.');

      // Explicit loop waypoints take precedence over the legacy direction style.
      const off = 2 * graph.gridSize * graph.view.scale;
      const x = side === 'east' ? terminal.x + terminal.width + off
        : side === 'west' ? terminal.x - off : terminal.getCenterX();
      const y = side === 'south' ? terminal.y + terminal.height + off
        : side === 'north' ? terminal.y - off : terminal.getCenterY();
      const route = graph.getLoopAroundPoints(state, new mxPoint(x, y));
      if (!route) throw new Error('The loop could not be routed to this side.');
      next.points = graph.keepLoopOutsideShape(state, route);
      styles.push(['edgeStyle', 'orthogonalEdgeStyle'], ['innerLoopWaypoints', '1']);
      changed = true;
    }
    if (!changed && !styles.length) return;

    model.beginUpdate();
    try {
      if (changed) model.setGeometry(cell, next);
      for (const [key, value] of styles) graph.setCellStyles(key, value, [cell]);
    } finally {
      model.endUpdate();
    }
  },
};
