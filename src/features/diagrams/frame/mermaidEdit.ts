import { mermaidFlow, toMermaidProjection, type MermaidOperator, type MermaidShape } from '../mermaid/export';
import { isPanelLabel } from '../mermaid/panel';
import type { MermaidEditApi } from '../protocolAreas';
import { ctx, requireEditable } from './ctx';
import { mermaidInput } from './mermaidInput';
import { sanitizeLabelHtml } from './sanitize';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const mxEvent: any, mxGeometry: any, mxCell: any, mxUtils: any;

const NODE_STYLES: Readonly<Record<MermaidShape, string>> = {
  rect: 'rounded=0;whiteSpace=wrap;html=1;',
  round: 'rounded=1;whiteSpace=wrap;html=1;',
  circle: 'ellipse;whiteSpace=wrap;html=1;aspect=fixed;',
  stadium: 'ellipse;whiteSpace=wrap;html=1;',
  rhombus: 'rhombus;whiteSpace=wrap;html=1;',
  hexagon: 'shape=hexagon;perimeter=hexagonPerimeter2;whiteSpace=wrap;html=1;fixedSize=1;',
  cylinder: 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=15;',
  parallelogram: 'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;fixedSize=1;',
};

const EDGE_STYLE = 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;';
const EDGE_STYLES: Readonly<Record<MermaidOperator, string>> = {
  '-->': EDGE_STYLE,
  '---': EDGE_STYLE + 'endArrow=none;',
  '<-->': EDGE_STYLE + 'startArrow=classic;',
  '-.->': EDGE_STYLE + 'dashed=1;',
  '-.-': EDGE_STYLE + 'endArrow=none;dashed=1;',
  '==>': EDGE_STYLE + 'strokeWidth=3;',
  '===': EDGE_STYLE + 'endArrow=none;strokeWidth=3;',
};

let listening = false;
let modelRevision = 0;

function pageRevision() {
  if (!listening) {
    ctx.graph.model.addListener(mxEvent.CHANGE, () => modelRevision++);
    listening = true;
  }
  return { revision: modelRevision, pageId: String(ctx.ui.currentPage?.getId() ?? '') };
}

function ordinaryLayer(layer: any): boolean {
  const model = ctx.graph.model;
  return !!layer && model.isLayer(layer) && !model.isVertex(layer) && !model.isEdge(layer);
}

function htmlLabel(text: string): string {
  return sanitizeLabelHtml(mxUtils.htmlEntities(text, false).replace(/\r\n?|\n/g, '<br/>'));
}

function setLabel(cell: any, text: string): void {
  const { graph } = ctx;
  const model = graph.model;
  const label = String(graph.getCellStyle(cell).html) === '1' ? htmlLabel(text) : text;
  const old = model.getValue(cell);
  if (old?.nodeType === 1) {
    const value = old.cloneNode(true) as Element;
    value.setAttribute('label', label);
    model.setValue(cell, value);
  } else {
    model.setValue(cell, label);
  }
}

type Box = { x: number; y: number; width: number; height: number };

function placement(flow: 'TD' | 'LR') {
  const { graph } = ctx;
  const { model, view } = graph;
  const cells: any[] = model.getDescendants();
  const cache = graph.createBoundingBoxCache(cells);
  const occupied: Box[] = [];
  const anchors = new Map<any, Box>();
  let bottom = -Infinity;
  let left = Infinity;
  const occupy = (box: Box) => {
    if (![box.x, box.y, box.x + box.width, box.y + box.height].every(Number.isFinite)) {
      throw new Error('A shape or connector has invalid bounds.');
    }
    occupied.push(box);
    bottom = Math.max(bottom, box.y + box.height);
    left = Math.min(left, box.x);
  };
  for (const cell of cells) {
    if (!model.isVertex(cell) && !model.isEdge(cell)) continue;
    const bounds = graph.getBoundingBoxFromGeometry([cell], true, cells, false, cache);
    if (bounds) {
      occupy(bounds);
      if (model.isVertex(cell)) anchors.set(cell, bounds);
    }
    const state = view.getState(cell);
    const drawing = state && view.getBoundingBox(state, false);
    if (drawing) {
      const box = {
        x: drawing.x / view.scale - view.translate.x,
        y: drawing.y / view.scale - view.translate.y,
        width: drawing.width / view.scale,
        height: drawing.height / view.scale,
      };
      occupy(box);
      if (model.isVertex(cell) && !anchors.has(cell)) anchors.set(cell, box);
    }
  }
  const step = 40;
  const pageX = occupied.length ? left : 0;
  const pageY = occupied.length ? bottom + step : 0;

  return (width: number, height: number, near: any): Box => {
    const anchor = anchors.get(near);
    if (near && !anchor) throw new Error('The nearby shape has no bounds.');
    const across = !!anchor && flow === 'LR';
    const x = anchor ? anchor.x + (across ? anchor.width + step : 0) : pageX;
    const y = anchor ? anchor.y + (across ? 0 : anchor.height + step) : pageY;
    const main = across ? x : y;
    const mainSize = across ? width : height;
    const crossStart = across ? y : x;
    const crossSize = across ? height : width;
    const blocked: { start: number; end: number }[] = [];
    for (const box of occupied) {
      const lo = across ? box.x : box.y;
      const hi = lo + (across ? box.width : box.height);
      if (lo >= main + mainSize + 1 || hi <= main - 1) continue;
      const start = across ? box.y : box.x;
      blocked.push({ start: start - crossSize - 1, end: start + (across ? box.height : box.width) + 1 });
    }

    // Jump across blocked spans in 40-unit steps, even if a shape spans thousands of steps.
    let cross = crossStart;
    for (const { start, end } of blocked.sort((a, b) => a.start - b.start)) {
      if (cross <= start) break;
      if (cross < end) {
        const next = crossStart + Math.ceil((end - crossStart) / step) * step;
        if (next < end || next <= cross) throw new Error('There is no room to place the new shape.');
        cross = next;
      }
    }
    const box = { x: across ? x : cross, y: across ? cross : y, width, height };
    if (box.x + width <= box.x || box.y + height <= box.y) throw new Error('There is no room to place the new shape.');
    occupy(box);
    return box;
  };
}

export const mermaidEditApi: MermaidEditApi = {
  revision() {
    const { graph } = ctx;
    const rev = pageRevision();
    const layer = graph.getDefaultParent();
    return { ...rev, layerLocked: !ordinaryLayer(layer) || graph.isCellLocked(layer), flow: mermaidFlow(mermaidInput(graph, false)) };
  },

  applyMermaid(ops, expected) {
    try {
      if (!expected || typeof expected.pageId !== 'string' || !Number.isSafeInteger(expected.revision) || expected.revision < 0 || !Array.isArray(ops)) {
        throw new Error('Invalid Mermaid edit.');
      }
      const current = pageRevision();
      if (expected.pageId !== current.pageId || expected.revision !== current.revision) {
        return { ok: false, error: 'The diagram changed. Reload the text and try again.' };
      }
      requireEditable();
      const { graph } = ctx;
      const model = graph.model;
      const layer = graph.getDefaultParent();
      if (!ordinaryLayer(layer)) throw new Error('Select an ordinary layer to apply text edits.');
      if (graph.isCellLocked(layer)) throw new Error('The current layer is locked.');
      if (graph.isEditing() || model.updateLevel !== 0 || model.endingUpdate) throw new Error('Finish editing the canvas before applying text edits.');
      if (!ops.length) return { ok: true, added: [] };

      const projection = toMermaidProjection(mermaidInput(graph, false));
      const endpoints = new Set<string>();
      const writableLabels = new Set<string>();
      for (const line of projection.declarations.values()) {
        endpoints.add(line.cellId);
        if (!projection.readOnly.has(line.line)) writableLabels.add(line.cellId);
      }
      for (const line of projection.edges.values()) {
        if (!projection.readOnly.has(line.line)) writableLabels.add(line.labelCellId);
      }
      const getCell = (id: unknown, allowed: Set<string>) => (
        typeof id === 'string' && allowed.has(id) ? model.getCell(id) : null
      );
      const refs = new Map<string, any>();
      const added: any[] = [];
      const place = ops.some((op) => op?.op === 'addNode') ? placement(projection.flow) : null;
      const edit = model.currentEdit;
      const start = edit.changes.length;
      const nextId = model.nextId;
      const maintainParents = model.maintainEdgeParent;
      const layout = graph.layoutManager;
      const layoutEnabled = layout?.isEnabled();
      const eventsEnabled = model.isEventsEnabled();

      // Keep connectors on this layer and keep container layouts from moving existing cells.
      model.maintainEdgeParent = false;
      layout?.setEnabled(false);
      model.beginUpdate();
      model.setEventsEnabled(false);
      try {
        for (const op of ops) {
          if (!op || typeof op !== 'object') throw new Error('Invalid Mermaid operation.');
          switch (op.op) {
            case 'relabel': {
              const cell = getCell(op.cellId, writableLabels);
              if (!cell || !isPanelLabel(op.text)) throw new Error('Invalid or read-only Mermaid label.');
              if (graph.isCellLocked(cell)) throw new Error('Unlock the shape or its layer to edit it.');
              setLabel(cell, op.text);
              break;
            }
            case 'addNode': {
              if (typeof op.ref !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(op.ref) || refs.has(op.ref) || endpoints.has(op.ref)
                || typeof op.form !== 'string' || !Object.hasOwn(NODE_STYLES, op.form) || !isPanelLabel(op.text)) {
                throw new Error('Invalid Mermaid shape.');
              }
              const near = op.near === null ? null : getCell(op.near, endpoints);
              if (op.near !== null && !near) throw new Error('The nearby shape does not exist.');
              const circle = op.form === 'circle';
              const { x, y, width, height } = place!(circle ? 80 : 120, circle ? 80 : 60, near);
              const cell = new mxCell(htmlLabel(op.text), new mxGeometry(x, y, width, height), NODE_STYLES[op.form as MermaidShape]);
              cell.setVertex(true);
              model.add(layer, cell);
              refs.set(op.ref, cell);
              added.push(cell);
              break;
            }
            case 'addEdge': {
              const terminal = (id: unknown) => typeof id === 'string' ? refs.get(id) ?? getCell(id, endpoints) : null;
              const source = terminal(op.source);
              const target = terminal(op.target);
              if (!source || !target) throw new Error('A connector endpoint does not exist.');
              if (graph.isCellLocked(source) || graph.isCellLocked(target)) throw new Error('Unlock the shape or its layer to edit it.');
              if (!graph.isCellConnectable(source) || !graph.isCellConnectable(target)) throw new Error('A connector endpoint does not accept connections.');
              if (typeof op.operator !== 'string' || !Object.hasOwn(EDGE_STYLES, op.operator) || (op.text !== null && !isPanelLabel(op.text))) {
                throw new Error('Invalid Mermaid connector.');
              }
              const geometry = new mxGeometry();
              geometry.relative = true;
              const cell = new mxCell(htmlLabel(op.text ?? ''), geometry, EDGE_STYLES[op.operator as MermaidOperator]);
              cell.setEdge(true);
              model.add(layer, cell);
              model.setTerminals(cell, source, target);
              added.push(cell);
              break;
            }
            default:
              throw new Error('Unknown Mermaid operation.');
          }
        }
      } catch (error) {
        // The uncommitted changes are reversible. Clearing them before endUpdate prevents save and undo events.
        for (let i = edit.changes.length - 1; i >= start; i--) edit.changes[i].execute();
        edit.changes.length = start;
        model.nextId = nextId;
        throw error;
      } finally {
        try {
          model.setEventsEnabled(eventsEnabled);
          model.endUpdate();
        } finally {
          model.maintainEdgeParent = maintainParents;
          layout?.setEnabled(layoutEnabled);
        }
      }
      if (added.length) graph.setSelectionCells(added);
      return { ok: true, added: added.map((cell) => String(cell.id)) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not apply the Mermaid text.' };
    }
  },
};
