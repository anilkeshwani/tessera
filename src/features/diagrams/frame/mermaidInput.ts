/**
 * Classifies the current page (or the selection) for the Mermaid export, with the engine's own
 * predicates and resolved styles. The text itself is written outside the frame by `toMermaid`.
 */
import type { MermaidContainer, MermaidEdge, MermaidInput, MermaidNode, MermaidReportRow, MermaidShape } from '../mermaid/export';
import { endpointPair } from '../mermaid/export';

/* The engine is untyped global script. */
/* eslint-disable @typescript-eslint/no-explicit-any */

const CYLINDERS = new Set(['cylinder', 'cylinder2', 'cylinder3', 'datastore', 'mxgraph.flowchart.database']);

/** Displayed text of a label: placeholders resolved, HTML reduced to text with line breaks. */
function textOf(graph: any, cell: any): { text: string; formatted: boolean } {
  const raw = String(graph.getLabel(cell) ?? '');
  if (!graph.isHtmlLabel(cell)) return { text: raw, formatted: false };
  // DOMParser never runs scripts or loads images, so an untrusted label is safe to read here.
  const html = raw.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|h[1-6])>/gi, '\n');
  const text = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  const formatted = /<(?!br\b|\/?(div|p)\b)[a-z]/i.test(raw);
  return { text: text.replace(/ /g, ' ').replace(/\n{2,}/g, '\n').trim(), formatted };
}

function labelFacts(graph: any, cell: any) {
  const value = graph.model.getValue(cell);
  const wrapper: Element | null = value?.nodeType === 1 ? value : null;
  const html = graph.isHtmlLabelShown(cell) ? String(graph.getLabel(cell) ?? '') : '';
  return {
    formatted: /<[a-z!/]/i.test(html.replace(/<\/?(?:div|p)>|<br\s*\/?>/gi, '')),
    placeholders: wrapper?.getAttribute('placeholders') === '1',
    translated: wrapper?.getAttributeNames().some((name) => name.startsWith('label_')),
  };
}

function shapeOf(graph: any, cell: any, style: any): { shape: MermaidShape; note?: string } {
  const shape = String(style.shape ?? 'rectangle');
  const geo = graph.model.getGeometry(cell);
  if (shape === 'ellipse') {
    const w = geo?.width ?? 0;
    const h = geo?.height ?? 0;
    if (Math.abs(w - h) <= 0.1 * Math.max(w, h)) return { shape: 'circle' };
    return { shape: 'stadium', note: 'ellipse drawn as a stadium' };
  }
  if (shape === 'rhombus') return { shape: 'rhombus' };
  if (shape === 'hexagon') return { shape: 'hexagon' };
  if (CYLINDERS.has(shape)) return { shape: 'cylinder' };
  if (shape === 'parallelogram') return { shape: 'parallelogram' };
  if (shape === 'rectangle' || shape === 'label') return { shape: style.rounded == 1 ? 'round' : 'rect' };
  return { shape: 'rect', note: `${shape} shape drawn as a rectangle` };
}

const noPaint = (v: unknown) => v === undefined || v === null || v === 'none' || v === '';

export function mermaidInput(graph: any, selectionOnly: boolean): MermaidInput {
  const model = graph.model;
  const nodes: MermaidNode[] = [];
  const containers: MermaidContainer[] = [];
  const simplified: MermaidReportRow[] = [];
  const leftOut: MermaidReportRow[] = [];
  /** Exported node or container cell id for each cell an edge may end on. */
  const target = new Map<any, string>();
  const edges: any[] = [];
  const transparentGroups = new Set<any>();
  const collapsedGroups = new Set<any>();
  let order = 0;

  // A selection takes in the descendants of selected groups.
  let scope: Set<any> | null = null;
  if (selectionOnly && !graph.isSelectionEmpty()) {
    scope = new Set();
    const add = (c: any) => {
      scope!.add(c);
      for (let i = 0; i < model.getChildCount(c); i++) add(model.getChildAt(c, i));
    };
    for (const c of graph.getSelectionCells()) add(c);
  }
  const inScope = (c: any) => !scope || scope.has(c);
  const nameOf = (c: any) => textOf(graph, c).text.replace(/\n/g, ' ') || (model.isEdge(c) ? 'unlabeled connector' : 'unlabeled shape');
  const center = (c: any) => {
    const s = graph.view.getState(c);
    if (s) return { cx: s.getCenterX(), cy: s.getCenterY() };
    const g = model.getGeometry(c);
    return { cx: (g?.x ?? 0) + (g?.width ?? 0) / 2, cy: (g?.y ?? 0) + (g?.height ?? 0) / 2 };
  };
  const hasEdges = (c: any) => model.getEdgeCount(c) > 0;
  const mapDescendants = (c: any, to: string) => {
    for (let i = 0; i < model.getChildCount(c); i++) {
      const ch = model.getChildAt(c, i);
      if (model.isVertex(ch)) {
        target.set(ch, to);
        mapDescendants(ch, to);
      }
    }
  };
  const countVertices = (c: any): number => {
    let n = 0;
    for (let i = 0; i < model.getChildCount(c); i++) {
      const ch = model.getChildAt(c, i);
      if (model.isVertex(ch)) n += 1 + countVertices(ch);
    }
    return n;
  };

  const visit = (cell: any, container: string | null, parentNode: string | null) => {
    if (model.isEdge(cell)) {
      if (model.isVisible(cell)) edges.push(cell);
      return;
    }
    if (!model.isVertex(cell)) return;
    const included = inScope(cell);
    const label = textOf(graph, cell);
    if (!model.isVisible(cell)) {
      if (included && (label.text || hasEdges(cell))) leftOut.push({ cellId: cell.id, label: `Shape ${nameOf(cell)}`, reason: 'invisible' });
      return;
    }
    const style = graph.getCellStyle(cell);
    const isTable = graph.isTable?.(cell);
    // A swimlane can carry container=0 and still hold children; any vertex child makes a group.
    let isContainer = false;
    for (let i = 0; !isTable && i < model.getChildCount(cell); i++) if (model.isVertex(model.getChildAt(cell, i))) isContainer = true;
    const transparent = isContainer && !graph.isSwimlane(cell) && !graph.isContainer(cell) && noPaint(style.fillColor) && noPaint(style.strokeColor);

    // Parts: a vertex inside a shape that is not a container goes with that shape.
    if (parentNode) {
      target.set(cell, parentNode);
      if (included && hasEdges(cell)) simplified.push({ cellId: cell.id, label: `Shape ${nameOf(cell)}`, reason: 'part of another shape; its connectors end on that shape' });
      for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i), container, parentNode);
      return;
    }
    if (transparent) {
      transparentGroups.add(cell);
      for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i), container, null);
      return;
    }
    if (isTable) {
      if (!included) return;
      nodes.push({ cellId: cell.id, label: label.text || 'Table', shape: 'rect', parent: container, order: order++, ...center(cell), ...labelFacts(graph, cell) });
      target.set(cell, cell.id);
      mapDescendants(cell, cell.id);
      simplified.push({ cellId: cell.id, label: `Table ${nameOf(cell)}`, reason: 'table folded into one node' });
      return;
    }
    if (isContainer && graph.isCellCollapsed(cell)) {
      if (!included) return;
      collapsedGroups.add(cell);
      nodes.push({ cellId: cell.id, label: label.text, shape: 'rect', parent: container, order: order++, ...center(cell), ...labelFacts(graph, cell) });
      target.set(cell, cell.id);
      mapDescendants(cell, cell.id);
      simplified.push({ cellId: cell.id, label: `Group ${nameOf(cell)}`, reason: `collapsed; the ${countVertices(cell)} shapes inside are left out` });
      return;
    }
    if (isContainer) {
      if (included) {
        containers.push({ cellId: cell.id, label: label.text, parent: container, order: order++, ...center(cell), ...labelFacts(graph, cell) });
        target.set(cell, cell.id);
        if (label.formatted) simplified.push({ cellId: cell.id, label: `Group ${nameOf(cell)}`, reason: 'label formatting dropped' });
      }
      for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i), included ? cell.id : container, null);
      return;
    }
    if (!included) return;
    if (!label.text && !hasEdges(cell)) {
      if (style.shape === 'image') leftOut.push({ cellId: cell.id, label: 'Image', reason: 'images without labels are left out' });
      return;
    }
    const sh = shapeOf(graph, cell, style);
    nodes.push({ cellId: cell.id, label: label.text, shape: sh.shape, parent: container, order: order++, ...center(cell), ...labelFacts(graph, cell) });
    target.set(cell, cell.id);
    if (sh.note) simplified.push({ cellId: cell.id, label: `Shape ${nameOf(cell)}`, reason: sh.note });
    if (label.formatted) simplified.push({ cellId: cell.id, label: `Shape ${nameOf(cell)}`, reason: 'label formatting dropped' });
    for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i), container, cell.id);
  };

  const root = model.getRoot();
  for (let i = 0; i < model.getChildCount(root); i++) {
    const layer = model.getChildAt(root, i);
    if (!model.isVisible(layer)) {
      let n = 0;
      for (let k = 0; k < model.getChildCount(layer); k++) if (inScope(model.getChildAt(layer, k))) n++;
      if (n) leftOut.push({ cellId: layer.id, label: `Layer ${nameOf(layer)}`, reason: `hidden; its ${n} cells are left out` });
      continue;
    }
    for (let k = 0; k < model.getChildCount(layer); k++) visit(model.getChildAt(layer, k), null, null);
  }

  const out: MermaidEdge[] = [];
  const actualPairs = new Map<string, number>();
  const exportedEdges = new Map<any, MermaidEdge>();
  const hasPort = (id: unknown) => typeof id === 'string' && !!model.getCell(id);
  for (const e of edges) {
    const s = model.getTerminal(e, true);
    const t = model.getTerminal(e, false);
    const touches = inScope(e) || (s && inScope(s)) || (t && inScope(t));
    if (!touches) continue;
    const name = `${s ? nameOf(s) : '?'} to ${t ? nameOf(t) : '?'}`;
    const row = (reason: string) => leftOut.push({ cellId: e.id, label: `Connector ${name}`, reason, connector: true });
    if (!s || !t) {
      row('an endpoint is missing');
      continue;
    }
    if (scope && (!scope.has(s) || !scope.has(t))) {
      row('an endpoint is outside the selection');
      continue;
    }
    const a = target.get(s);
    const b = target.get(t);
    if (!a || !b) {
      row('an endpoint is hidden or not exported');
      continue;
    }
    const style = graph.getCellStyle(e);
    const labels = [textOf(graph, e).text];
    const labelCells = [e];
    for (let i = 0; i < model.getChildCount(e); i++) {
      const ch = model.getChildAt(e, i);
      if (model.isVertex(ch) && model.isVisible(ch)) {
        labels.push(textOf(graph, ch).text);
        labelCells.push(ch);
      }
    }
    const facts = labelCells.map((cell) => labelFacts(graph, cell));
    const contributors = labelCells.filter((_cell, i) => labels[i].trim());
    const labelCell = contributors.length === 1 ? contributors[0] : e;
    const edge: MermaidEdge = {
      cellId: e.id,
      source: a,
      target: b,
      start: !noPaint(style.startArrow),
      end: !noPaint(style.endArrow),
      dashed: style.dashed == 1,
      thick: Number(style.strokeWidth ?? 1) >= 3,
      labels,
      name,
      formatted: facts.some((f) => f.formatted),
      placeholders: facts.some((f) => f.placeholders),
      translated: facts.some((f) => f.translated),
      labelCellId: labelCell.id === e.id ? undefined : labelCell.id,
      multipleLabelCells: contributors.length > 1,
      folded: a !== s.id || b !== t.id || hasPort(style.sourcePort) || hasPort(style.targetPort),
    };
    out.push(edge);
    exportedEdges.set(e, edge);
  }
  const omitted = { shapes: 0, connectors: 0 };
  const countOmitted = (cell: any, insideCollapsed: boolean) => {
    if (model.isEdge(cell)) {
      const source = model.getTerminal(cell, true);
      const dest = model.getTerminal(cell, false);
      if (source && dest) {
        const key = endpointPair(source.id, dest.id);
        actualPairs.set(key, (actualPairs.get(key) ?? 0) + 1);
      }
      if (!exportedEdges.has(cell) && (inScope(cell) || (source && inScope(source)) || (dest && inScope(dest)))) omitted.connectors++;
      return;
    }
    if (model.isVertex(cell) && inScope(cell) && (insideCollapsed || (!target.has(cell) && !transparentGroups.has(cell)))) omitted.shapes++;
    for (let i = 0; i < model.getChildCount(cell); i++) {
      countOmitted(model.getChildAt(cell, i), insideCollapsed || collapsedGroups.has(cell));
    }
  };
  countOmitted(root, false);
  for (const [cell, edge] of exportedEdges) {
    const key = endpointPair(model.getTerminal(cell, true).id, model.getTerminal(cell, false).id);
    edge.parallel = (actualPairs.get(key) ?? 0) > 1;
  }
  return { nodes, containers, edges: out, simplified, leftOut, omitted };
}
