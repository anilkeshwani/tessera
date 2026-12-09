/**
 * Writes a Mermaid flowchart from the cells the frame classified (`MermaidInput`). Pure, so the
 * mapping rules are unit tested without the engine. The `.drawio` file stays the source of truth;
 * the text is a copy, and the report says what it does not carry.
 */

export type MermaidShape = 'rect' | 'round' | 'circle' | 'stadium' | 'rhombus' | 'hexagon' | 'cylinder' | 'parallelogram';
export type MermaidOperator = '-->' | '---' | '<-->' | '-.->' | '-.-' | '==>' | '===';

interface MermaidLabelFacts {
  formatted?: boolean;
  placeholders?: boolean;
  translated?: boolean;
}

export interface MermaidNode extends MermaidLabelFacts {
  cellId: string;
  label: string;
  shape: MermaidShape;
  /** Cell id of the enclosing exported container, or null at the top level. */
  parent: string | null;
  cx: number;
  cy: number;
  /** Position in model order, shared with containers. */
  order: number;
}

export interface MermaidContainer extends MermaidLabelFacts {
  cellId: string;
  label: string;
  parent: string | null;
  cx: number;
  cy: number;
  order: number;
}

export interface MermaidEdge extends MermaidLabelFacts {
  cellId: string;
  /** Cell ids of exported nodes or containers. */
  source: string;
  target: string;
  start: boolean;
  end: boolean;
  dashed: boolean;
  thick: boolean;
  /** The edge's own label first, then its label cells. Empty strings are dropped. */
  labels: string[];
  /** Name for the report, such as "Auth to Cache". */
  name: string;
  /** The cell to relabel when a single child supplies the entire connector label. */
  labelCellId?: string;
  multipleLabelCells?: boolean;
  parallel?: boolean;
  folded?: boolean;
}

export interface MermaidReportRow {
  cellId: string;
  /** "Connector Auth to Cache", "Shape Queue". */
  label: string;
  reason: string;
  connector?: boolean;
}

export interface MermaidInput {
  nodes: MermaidNode[];
  containers: MermaidContainer[];
  edges: MermaidEdge[];
  simplified: MermaidReportRow[];
  leftOut: MermaidReportRow[];
  /** Actual omitted cells, even when the export combines them into one report row. */
  omitted?: { shapes: number; connectors: number };
}

export interface MermaidOutput {
  text: string;
  simplified: MermaidReportRow[];
  leftOut: MermaidReportRow[];
  /** Connectors in the drawing that the text does not have. */
  connectorsLeftOut: number;
}

export interface MermaidDeclarationLine {
  line: number;
  text: string;
  cellId: string;
  parent: string | null;
  form: MermaidShape | 'subgraph';
  label: string;
}

export interface MermaidEdgeLine {
  line: number;
  cellId: string;
  text: string;
  source: string;
  target: string;
  operator: MermaidOperator;
  label: string | null;
  labelCellId: string;
  name: string;
}

export interface MermaidProjection extends MermaidOutput {
  flow: 'TD' | 'LR';
  declarations: Map<string, MermaidDeclarationLine>;
  edges: Map<number, MermaidEdgeLine>;
  readOnly: Map<number, string[]>;
  summaryComment: string | null;
}

export const NOT_EXPORTED = 'Positions, sizes, colors, fonts and waypoints are never exported.';

const ENTITIES: Record<string, string> = { '"': '#quot;', '#': '#35;', '<': '#lt;', '>': '#gt;', '&': '#amp;', '`': '#96;', '|': '#124;' };

/**
 * One encoder for every label: Mermaid entity codes for characters its parser treats as syntax, and
 * `<br/>` for newlines. Mermaid 12.4.1 rejects an empty quoted label, so empty becomes a no-break space.
 */
export function encodeLabel(text: string): string {
  const t = text.replace(/\r\n?/g, '\n').trim();
  if (!t) return '"#160;"';
  const body = t.replace(/["#<>&`|]/g, (c) => ENTITIES[c]).replace(/\n/g, '<br/>');
  return `"${body}"`;
}

/** ASCII letters and digits in lower case, other runs as `_`, at most 24 characters. */
export function slug(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24)
    .replace(/_+$/, '');
}

function shapeText(shape: MermaidShape, l: string): string {
  switch (shape) {
    case 'round':
      return `(${l})`;
    case 'circle':
      return `((${l}))`;
    case 'stadium':
      return `([${l}])`;
    case 'rhombus':
      return `{${l}}`;
    case 'hexagon':
      return `{{${l}}}`;
    case 'cylinder':
      return `[(${l})]`;
    case 'parallelogram':
      return `[/${l}/]`;
    default:
      return `[${l}]`;
  }
}

export function mermaidFlow(input: MermaidInput): 'TD' | 'LR' {
  const center = new Map([...input.containers, ...input.nodes].map((c) => [c.cellId, c]));
  let across = 0;
  for (const e of input.edges) {
    const a = center.get(e.source);
    const b = center.get(e.target);
    if (a && b && Math.abs(b.cx - a.cx) > Math.abs(b.cy - a.cy)) across++;
  }
  return across * 2 > input.edges.length ? 'LR' : 'TD';
}

export function endpointPair(a: string, b: string): string {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

function labelReasons(label: MermaidLabelFacts): string[] {
  const reasons: string[] = [];
  if (label.formatted) reasons.push('formatted label');
  if (label.placeholders) reasons.push('label uses placeholders');
  if (label.translated) reasons.push('translated label');
  return reasons;
}

type ProjectionMap = Pick<MermaidProjection, 'declarations' | 'edges' | 'readOnly'>;

function writeMermaid(input: MermaidInput, flow: 'TD' | 'LR', projection?: ProjectionMap): MermaidOutput {
  const simplified = [...input.simplified];
  const leftOut = [...input.leftOut];

  // Ids: one namespace for nodes and subgraphs, assigned in model order.
  const ids = new Map<string, string>();
  const used = new Set<string>();
  const counters = { n: 0, g: 0 };
  const assign = (cellId: string, label: string, prefix: 'n' | 'g') => {
    const s = slug(label);
    let base = s ? `${prefix}_${s}` : `${prefix}_${++counters[prefix]}`;
    while (!s && used.has(base)) base = `${prefix}_${++counters[prefix]}`;
    let id = base;
    for (let k = 2; used.has(id); k++) id = `${base}_${k}`;
    used.add(id);
    ids.set(cellId, id);
  };
  const lines = [`flowchart ${flow}`];
  const markReadOnly = (pad: string, reasons: string[]) => {
    if (!projection || !reasons.length) return;
    lines.push(`${pad}%% read-only: edit on the canvas`);
    projection.readOnly.set(lines.length + 1, reasons);
  };

  // Declarations, nested as in the drawing.
  const childrenOf = new Map<string | null, { kind: 'node' | 'container'; cellId: string }[]>();
  const push = (parent: string | null, item: { kind: 'node' | 'container'; cellId: string }) => {
    const list = childrenOf.get(parent) ?? [];
    list.push(item);
    childrenOf.set(parent, list);
  };
  const byPos = [...input.containers.map((c) => ({ kind: 'container' as const, c })), ...input.nodes.map((c) => ({ kind: 'node' as const, c }))].sort(
    (a, b) => a.c.order - b.c.order,
  );
  for (const { kind, c } of byPos) assign(c.cellId, c.label, kind === 'container' ? 'g' : 'n');
  const containerIds = new Set(input.containers.map((c) => c.cellId));
  for (const { kind, c } of byPos) push(c.parent && containerIds.has(c.parent) ? c.parent : null, { kind, cellId: c.cellId });
  const nodeBy = new Map(input.nodes.map((n) => [n.cellId, n]));
  const containerBy = new Map(input.containers.map((c) => [c.cellId, c]));
  const emit = (parent: string | null, depth: number) => {
    const pad = '  '.repeat(depth);
    for (const item of childrenOf.get(parent) ?? []) {
      const id = ids.get(item.cellId)!;
      const node = item.kind === 'node' ? nodeBy.get(item.cellId)! : undefined;
      const cell = node ?? containerBy.get(item.cellId)!;
      const label = encodeLabel(cell.label);
      const form = node?.shape ?? 'subgraph';
      const text = form === 'subgraph' ? `subgraph ${id}[${label}]` : `${id}${shapeText(form, label)}`;
      if (projection) {
        markReadOnly(pad, labelReasons(cell));
        projection.declarations.set(id, {
          line: lines.length + 1, text, cellId: cell.cellId, parent: parent === null ? null : ids.get(parent)!, form, label: label.slice(1, -1),
        });
      }
      lines.push(pad + text);
      if (form === 'subgraph') {
        emit(cell.cellId, depth + 1);
        lines.push(`${pad}end`);
      }
    }
  };
  emit(null, 1);

  // Edges after the last `end`: an edge inside a subgraph would pull its endpoints into it.
  const pairs = new Map<string, number>();
  if (projection) {
    for (const e of input.edges) {
      const key = endpointPair(e.source, e.target);
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
  }
  for (const e of input.edges) {
    let a = ids.get(e.source);
    let b = ids.get(e.target);
    if (!a || !b) {
      leftOut.push({ cellId: e.cellId, label: `Connector ${e.name}`, reason: 'an endpoint is not in the text', connector: true });
      continue;
    }
    let { start, end } = e;
    if (start && !end) {
      [a, b] = [b, a];
      [start, end] = [false, true];
      simplified.push({ cellId: e.cellId, label: `Connector ${e.name}`, reason: 'arrowhead at the start, written reversed' });
    }
    let op: MermaidOperator;
    if (start && end) {
      op = '<-->';
      if (e.dashed || e.thick) simplified.push({ cellId: e.cellId, label: `Connector ${e.name}`, reason: `${e.dashed ? 'dashed' : 'thick'} line drawn as a plain line` });
    } else if (e.dashed) {
      op = end ? '-.->' : '-.-';
    } else if (e.thick) {
      op = end ? '==>' : '===';
    } else {
      op = end ? '-->' : '---';
    }
    const labels = e.labels.map((l) => l.trim()).filter(Boolean);
    if (labels.length > 1) simplified.push({ cellId: e.cellId, label: `Connector ${e.name}`, reason: `${labels.length} labels joined into one` });
    const label = labels.length ? encodeLabel(labels.join(' / ')) : null;
    const text = `${a} ${op}${label === null ? '' : `|${label}|`} ${b}`;
    if (projection) {
      const reasons = labelReasons(e);
      if (labels.length > 1 || e.multipleLabelCells) reasons.push('connector has several labels');
      if (e.parallel || (pairs.get(endpointPair(e.source, e.target)) ?? 0) > 1) reasons.push('parallel connector');
      if (e.start && !e.end) reasons.push('connector was written reversed');
      if (e.folded) reasons.push('connector has a folded endpoint');
      markReadOnly('  ', reasons);
      const line = lines.length + 1;
      projection.edges.set(line, {
        line, cellId: e.cellId, text, source: a, target: b, operator: op, label: label?.slice(1, -1) ?? null,
        labelCellId: e.labelCellId ?? e.cellId, name: e.name,
      });
    }
    lines.push(`  ${text}`);
  }

  return { text: lines.join('\n') + '\n', simplified, leftOut, connectorsLeftOut: leftOut.filter((r) => r.connector).length };
}

export function toMermaid(input: MermaidInput): MermaidOutput {
  return writeMermaid(input, mermaidFlow(input));
}

export function toMermaidProjection(input: MermaidInput): MermaidProjection {
  const maps: ProjectionMap = { declarations: new Map(), edges: new Map(), readOnly: new Map() };
  const flow = mermaidFlow(input);
  const out = writeMermaid(input, flow, maps);
  const shapes = input.omitted?.shapes ?? out.leftOut.length - out.connectorsLeftOut;
  const connectors = (input.omitted?.connectors ?? out.connectorsLeftOut) + (input.omitted ? out.leftOut.length - input.leftOut.length : 0);
  const summaryComment = shapes || connectors
    ? `%% Not in this text: ${shapes} ${shapes === 1 ? 'shape' : 'shapes'}, ${connectors} ${connectors === 1 ? 'connector' : 'connectors'}`
    : null;
  return { ...out, ...maps, flow, summaryComment, text: summaryComment ? out.text + summaryComment + '\n' : out.text };
}
