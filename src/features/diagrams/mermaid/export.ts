/**
 * Writes a Mermaid flowchart from the cells the frame classified (`MermaidInput`). Pure, so the
 * mapping rules are unit tested without the engine. The `.drawio` file stays the source of truth;
 * the text is a copy, and the report says what it does not carry.
 */

export type MermaidShape = 'rect' | 'round' | 'circle' | 'stadium' | 'rhombus' | 'hexagon' | 'cylinder' | 'parallelogram';

export interface MermaidNode {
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

export interface MermaidContainer {
  cellId: string;
  label: string;
  parent: string | null;
  cx: number;
  cy: number;
  order: number;
}

export interface MermaidEdge {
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
}

export interface MermaidOutput {
  text: string;
  simplified: MermaidReportRow[];
  leftOut: MermaidReportRow[];
  /** Connectors in the drawing that the text does not have. */
  connectorsLeftOut: number;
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

function shapeText(shape: MermaidShape, label: string): string {
  const l = encodeLabel(label);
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

export function toMermaid(input: MermaidInput): MermaidOutput {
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
  // Header: LR when most edges run more across than down.
  const center = new Map<string, { cx: number; cy: number }>();
  for (const c of [...input.containers, ...input.nodes]) center.set(c.cellId, c);
  let across = 0;
  for (const e of input.edges) {
    const a = center.get(e.source);
    const b = center.get(e.target);
    if (a && b && Math.abs(b.cx - a.cx) > Math.abs(b.cy - a.cy)) across++;
  }
  const lines = [across * 2 > input.edges.length ? 'flowchart LR' : 'flowchart TD'];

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
      if (item.kind === 'node') {
        const n = nodeBy.get(item.cellId)!;
        lines.push(`${pad}${ids.get(n.cellId)}${shapeText(n.shape, n.label)}`);
      } else {
        const c = containerBy.get(item.cellId)!;
        lines.push(`${pad}subgraph ${ids.get(c.cellId)}[${encodeLabel(c.label)}]`);
        emit(c.cellId, depth + 1);
        lines.push(`${pad}end`);
      }
    }
  };
  emit(null, 1);

  // Edges after the last `end`: an edge inside a subgraph would pull its endpoints into it.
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
    let op: string;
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
    const label = labels.length ? `|${encodeLabel(labels.join(' / '))}|` : '';
    lines.push(`  ${a} ${op}${label} ${b}`);
  }

  return { text: lines.join('\n') + '\n', simplified, leftOut, connectorsLeftOut: leftOut.filter((r) => r.connector).length };
}
