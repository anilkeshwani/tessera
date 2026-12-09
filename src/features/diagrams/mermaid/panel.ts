import type { MermaidOp } from '../protocolAreas';
import { endpointPair, type MermaidEdgeLine, type MermaidOperator, type MermaidProjection, type MermaidShape } from './export';

const ID = '[A-Za-z0-9_][A-Za-z0-9_-]*';
const DECLARATION = new RegExp(`^(${ID})([^"]+)"([^"]*)"([^"]+)$`);
const SUBGRAPH = new RegExp(`^subgraph\\s+(${ID})\\["([^"]*)"\\]$`);
const EDGE = new RegExp(`^(${ID}?)\\s*(<-->|-\\.->|-\\.-|-->|---|==>|===)\\s*(?:\\|"([^"]*)"\\|\\s*)?(${ID})$`);

const FORMS: ReadonlyMap<string, MermaidShape> = new Map([
  ['[]', 'rect'], ['()', 'round'], ['(())', 'circle'], ['([])', 'stadium'],
  ['{}', 'rhombus'], ['{{}}', 'hexagon'], ['[()]', 'cylinder'], ['[//]', 'parallelogram'],
]);

type Declaration = {
  kind: 'declaration';
  line: number;
  id: string;
  form: MermaidShape | 'subgraph';
  label: string;
  parent: string | null;
};

type Edge = {
  kind: 'edge';
  line: number;
  source: string;
  target: string;
  operator: MermaidOperator;
  label: string | null;
};

type Statement = Declaration | Edge | { kind: 'header'; line: number; flow: 'TD' | 'LR' };
type PanelError = { line: number; message: string };
type ParsedPanel = { statements: Statement[]; errors: PanelError[] };
type PanelPlan = { ops: MermaidOp[]; summary: string; errors: PanelError[] };

export function parsePanel(text: string): ParsedPanel {
  const statements: Statement[] = [];
  const errors: PanelError[] = [];
  const open: { id: string; line: number }[] = [];
  const declared = new Set<string>();
  let header = false;
  const declare = (id: string, form: Declaration['form'], label: string, line: number) => {
    if (declared.has(id)) errors.push({ line, message: `The id ${id} is already declared.` });
    declared.add(id);
    statements.push({ kind: 'declaration', line, id, form, label, parent: open.at(-1)?.id ?? null });
  };

  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const line = index + 1;
    const source = raw.trim();
    if (!source || source.startsWith('%%')) continue;
    const direction = /^flowchart\s+(TD|LR)$/.exec(source)?.[1];
    if (direction === 'TD' || direction === 'LR') {
      if (header || open.length) errors.push({ line, message: 'Use one flowchart header at the top level.' });
      header = true;
      statements.push({ kind: 'header', line, flow: direction });
      continue;
    }
    if (source === 'end') {
      if (!open.pop()) errors.push({ line, message: 'This end has no subgraph.' });
      continue;
    }
    const subgraph = SUBGRAPH.exec(source);
    if (subgraph) {
      declare(subgraph[1], 'subgraph', subgraph[2], line);
      open.push({ id: subgraph[1], line });
      continue;
    }
    const edge = EDGE.exec(source);
    if (edge) {
      if (open.length) errors.push({ line, message: 'Put connectors after the subgraphs.' });
      statements.push({
        kind: 'edge', line, source: edge[1], operator: edge[2] as MermaidOperator, label: edge[3] ?? null, target: edge[4],
      });
      continue;
    }
    const node = DECLARATION.exec(source);
    const form = node && FORMS.get(node[2] + node[4]);
    if (node && form) declare(node[1], form, node[3], line);
    else errors.push({ line, message: 'Unsupported Mermaid statement.' });
  }
  if (!header) errors.push({ line: 1, message: 'Use a flowchart TD or flowchart LR header.' });
  for (const group of open) errors.push({ line: group.line, message: `Subgraph ${group.id} needs an end.` });
  for (const stmt of statements) {
    if (stmt.kind !== 'edge') continue;
    const missing = [stmt.source, stmt.target].find((id) => !declared.has(id));
    if (missing !== undefined) errors.push({ line: stmt.line, message: `The id ${missing} is not declared.` });
  }
  return { statements, errors: errors.sort((a, b) => a.line - b.line) };
}

const ENTITIES: Record<string, string> = {
  '#quot;': '"', '#35;': '#', '#lt;': '<', '#gt;': '>', '#amp;': '&', '#96;': '`', '#124;': '|', '<br/>': '\n',
};

function decodeLabel(text: string): string {
  if (text === '#160;') return '';
  return text.replace(/#(?:quot|35|lt|gt|amp|96|124);|<br\/>/g, (entity) => ENTITIES[entity]);
}

/** XML 1.0 characters, including paired surrogates for non-BMP characters. */
export function isPanelLabel(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 2000 && !/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(text);
}

type Connector = Pick<Edge, 'source' | 'target' | 'operator' | 'label'>;

function edgeKey(edge: Connector): string {
  return JSON.stringify([edge.source, edge.target, edge.operator, edge.label]);
}

function groupEdges<T extends Connector>(edges: Iterable<T>): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const edge of edges) {
    const key = endpointPair(edge.source, edge.target);
    const group = groups.get(key) ?? [];
    group.push(edge);
    groups.set(key, group);
  }
  return groups;
}

export function planPanel(projection: MermaidProjection, parsed: ParsedPanel): PanelPlan {
  const errors: PanelError[] = [...parsed.errors];
  const relabels: MermaidOp[] = [];
  const newNodes: Declaration[] = [];
  const newEdges: Edge[] = [];
  const declared = new Set<string>();
  const editedEdges: Edge[] = [];
  const error = (line: number, message: string) => errors.push({ line, message });
  const writable = (originalLine: number, line: number) => {
    const reasons = projection.readOnly.get(originalLine);
    if (!reasons) return true;
    error(line, `Edit on the canvas (${reasons.join(', ')}).`);
    return false;
  };
  const labelText = (label: string, line: number): string | undefined => {
    const text = decodeLabel(label);
    if (isPanelLabel(text)) return text;
    error(line, 'Use at most 2000 characters and text that can be stored in XML.');
    return undefined;
  };
  const relabel = (cellId: string, label: string, line: number) => {
    const text = labelText(label, line);
    if (text !== undefined) relabels.push({ op: 'relabel', cellId, text });
  };
  const removed = (line: number, name: string) => error(line, `Delete on the canvas (line ${line} removed the ${name})`);

  for (const stmt of parsed.statements) {
    if (stmt.kind === 'header') {
      if (stmt.flow !== projection.flow) error(stmt.line, 'Change the flowchart direction on the canvas.');
      continue;
    }
    if (stmt.kind === 'edge') {
      editedEdges.push(stmt);
      continue;
    }
    declared.add(stmt.id);
    const old = projection.declarations.get(stmt.id);
    if (!old) {
      if (stmt.form === 'subgraph') error(stmt.line, 'Add subgraphs on the canvas.');
      else if (stmt.parent !== null) error(stmt.line, 'Add shapes inside subgraphs on the canvas.');
      else newNodes.push(stmt);
      continue;
    }
    if (old.form === stmt.form && old.parent === stmt.parent && old.label === stmt.label) continue;
    if (!writable(old.line, stmt.line)) continue;
    if (old.form !== stmt.form) error(stmt.line, 'Change the shape form on the canvas.');
    else if (old.parent !== stmt.parent) error(stmt.line, 'Move shapes between subgraphs on the canvas.');
    else relabel(old.cellId, stmt.label, stmt.line);
  }
  for (const [id, old] of projection.declarations) {
    if (!declared.has(id)) {
      const kind = old.form === 'subgraph' ? 'subgraph' : 'shape';
      removed(old.line, `${kind} ${decodeLabel(old.label) || id}`);
    }
  }

  const editedGroups = groupEdges(editedEdges);
  const oldGroups = groupEdges(projection.edges.values());
  const missing: MermaidEdgeLine[] = [];
  for (const [pair, oldGroup] of oldGroups) {
    const edited = editedGroups.get(pair) ?? [];
    editedGroups.delete(pair);
    const exact = new Map<string, number>();
    for (const line of edited) {
      const key = edgeKey(line);
      exact.set(key, (exact.get(key) ?? 0) + 1);
    }
    const oldKeys = new Set<string>();
    const unmatched = oldGroup.filter((old) => {
      const key = edgeKey(old);
      oldKeys.add(key);
      const count = exact.get(key) ?? 0;
      if (!count) return true;
      exact.set(key, count - 1);
      return false;
    });
    const remaining = [...new Map(edited.filter((line) => !oldKeys.has(edgeKey(line))).map((line) => [edgeKey(line), line])).values()];

    if (!unmatched.length) {
      newEdges.push(...remaining);
    } else if (!remaining.length) {
      missing.push(...unmatched);
    } else if (oldGroup.length > 1 || !writable(unmatched[0].line, remaining[0].line)) {
      if (oldGroup.length > 1) error(remaining[0].line, 'Edit on the canvas (parallel connector).');
    } else {
      const [old] = unmatched;
      const [line] = remaining;
      if (remaining.length > 1) error(line.line, 'Relabel the connector or add one, in separate steps');
      else if (old.source !== line.source || old.target !== line.target || old.operator !== line.operator) error(line.line, 'Reconnect on the canvas');
      else relabel(old.labelCellId, line.label ?? '', line.line);
    }
  }
  for (const group of editedGroups.values()) {
    newEdges.push(...new Map(group.map((line) => [edgeKey(line), line])).values());
  }
  if (missing.length && newEdges.length) {
    error(newEdges[0].line, 'Reconnect on the canvas');
  } else {
    for (const old of missing) removed(old.line, `connector ${old.name}`);
  }
  if (errors.length) return { ops: [], summary: '', errors: errors.sort((a, b) => a.line - b.line) };

  const oldId = (id: string) => projection.declarations.get(id)?.cellId;
  const near = new Map<string, string>();
  for (const edge of newEdges) {
    const source = oldId(edge.source);
    const target = oldId(edge.target);
    if (source === undefined && target !== undefined && !near.has(edge.source)) near.set(edge.source, target);
    if (target === undefined && source !== undefined && !near.has(edge.target)) near.set(edge.target, source);
  }
  const cellIds = new Set([...projection.declarations.values()].map((line) => line.cellId));
  const refs = new Map<string, string>();
  const nodes: MermaidOp[] = [];
  for (const node of newNodes) {
    let ref = node.id;
    while (cellIds.has(ref)) ref = `_${ref}`;
    refs.set(node.id, ref);
    cellIds.add(ref);
    const text = labelText(node.label, node.line);
    if (text !== undefined) nodes.push({ op: 'addNode', ref, form: node.form, text, near: near.get(node.id) ?? null });
  }
  const connectors: MermaidOp[] = [];
  for (const edge of newEdges) {
    const text = edge.label === null ? null : labelText(edge.label, edge.line);
    if (text !== undefined) connectors.push({
      op: 'addEdge', source: oldId(edge.source) ?? refs.get(edge.source)!, target: oldId(edge.target) ?? refs.get(edge.target)!,
      operator: edge.operator, text,
    });
  }
  if (errors.length) return { ops: [], summary: '', errors: errors.sort((a, b) => a.line - b.line) };
  const additions = [
    nodes.length ? `${nodes.length} ${nodes.length === 1 ? 'shape' : 'shapes'}` : '',
    connectors.length ? `${connectors.length} ${connectors.length === 1 ? 'connector' : 'connectors'}` : '',
  ].filter(Boolean);
  const summary = [
    additions.length ? `add ${additions.join(' and ')}` : '',
    relabels.length ? `relabel ${relabels.length}` : '',
  ].filter(Boolean).join(' and ');
  return { ops: [...relabels, ...nodes, ...connectors], summary: summary ? `Will ${summary}` : 'No changes to apply.', errors: [] };
}
