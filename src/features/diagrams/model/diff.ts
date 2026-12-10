import type { DiagramCell, DiagramDoc, DiagramGeometry, DiagramPage } from './reader';

type Values<T> = { from: T; to: T };
type PropertyEntry = { name: string } & Values<string | null>;
type StyleEntry = { key: string } & Values<string | true | null>;
type SimpleChangeType = 'formatting' | 'moved' | 'resized' | 'rerouted' | 'labelMoved' | 'restacked' | 'other';

export type Change = { layout: boolean; labelCellId?: string } & (
  | { type: 'added'; label?: string }
  | { type: 'removed'; label?: string }
  | ({ type: 'relabeled' } & Values<string>)
  | { [T in SimpleChangeType]: { type: T } }[SimpleChangeType]
  | { type: 'restyled'; entries: StyleEntry[]; raw?: Values<string> }
  | { type: 'reconnected'; end: 'source' | 'target'; fromId: string | null; toId: string | null;
      fromLabel: string | null; toLabel: string | null; attachment?: boolean }
  | { type: 'regrouped'; fromParent: string | null; toParent: string | null; labels: Values<string | null> }
  | { type: 'properties'; entries: PropertyEntry[]; childXml?: boolean }
  | { type: 'visibility'; visible: boolean }
  | { type: 'collapsed'; collapsed: boolean }
);

export interface CellDiff {
  cellId: string;
  status: 'added' | 'removed' | 'changed';
  kind: 'shape' | 'connector' | 'layer' | 'other';
  label: string;
  endpoints?: { source: string | null; target: string | null };
  changes: Change[];
  layoutOnly: boolean;
}

export type PageChange = { type: 'pageSettings'; layout: true; entries: PropertyEntry[] };

export interface PageDiff {
  key: string;
  oldIndex: number | null;
  newIndex: number | null;
  oldName: string | null;
  newName: string | null;
  status: 'added' | 'removed' | 'matched';
  renamed: boolean;
  moved: boolean;
  changes: PageChange[];
  cells: CellDiff[];
  replacedCopies: boolean;
}

export interface DiagramDiff {
  pages: PageDiff[];
  summary: { added: number; removed: number; changed: number; layout: number };
  ambiguous: boolean;
}

type CellsById = ReadonlyMap<string, DiagramCell>;

function changedEntries<T>(oldValues: Record<string, T>, newValues: Record<string, T>, ignored: string[] = []) {
  const keys = new Set([...Object.keys(oldValues), ...Object.keys(newValues)]);
  const entries: ({ name: string } & Values<T | null>)[] = [];
  for (const name of keys) {
    if (ignored.includes(name)) continue;
    const from = Object.hasOwn(oldValues, name) ? oldValues[name] : null;
    const to = Object.hasOwn(newValues, name) ? newValues[name] : null;
    if (from !== to) entries.push({ name, from, to });
  }
  return entries;
}

function restackedCells(newCells: DiagramCell[], oldById: CellsById): Set<string> {
  const siblings = new Map<string | undefined, { id: string; index: number }[]>();
  for (const cell of newCells) {
    const before = oldById.get(cell.id);
    if (!before || before.parentId !== cell.parentId) continue;
    const group = siblings.get(cell.parentId);
    const entry = { id: cell.id, index: before.index };
    if (group) group.push(entry);
    else siblings.set(cell.parentId, [entry]);
  }

  const restacked = new Set<string>();
  // An LIS preserves the largest set of siblings in their original stacking order.
  for (const group of siblings.values()) {
    const tails: number[] = [];
    const previous: number[] = [];
    for (let i = 0; i < group.length; i++) {
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (group[tails[mid]].index < group[i].index) low = mid + 1;
        else high = mid;
      }
      previous[i] = tails[low - 1] ?? -1;
      tails[low] = i;
    }
    if (tails.length === group.length) continue;
    let kept = tails[tails.length - 1];
    for (let i = group.length - 1; i >= 0; i--) {
      if (i === kept) kept = previous[i];
      else restacked.add(group[i].id);
    }
  }
  return restacked;
}

const tolerance = 0.5;
const emptyGeometry: DiagramGeometry = {
  x: 0, y: 0, width: 0, height: 0, relative: false, offset: null, points: [],
  sourcePoint: null, targetPoint: null, alternateBounds: null,
};

function pointChanged(a: { x: number; y: number } | null, b: { x: number; y: number } | null, threshold = tolerance): boolean {
  if (!a || !b) return a !== b;
  return Math.abs(a.x - b.x) > threshold || Math.abs(a.y - b.y) > threshold;
}

function boundsChanged(a: DiagramGeometry['alternateBounds'], b: DiagramGeometry['alternateBounds']): boolean {
  if (!a || !b) return a !== b;
  return pointChanged(a, b) || Math.abs(a.width - b.width) > tolerance || Math.abs(a.height - b.height) > tolerance;
}

function geometryChanges(before: DiagramGeometry | null, after: DiagramGeometry | null, edgeLabel: boolean): Change[] {
  if (!before && !after) return [];
  const a = before ?? emptyGeometry;
  const b = after ?? emptyGeometry;
  const moved = a.relative !== b.relative || pointChanged(a, b, a.relative || b.relative ? 0 : tolerance)
    || pointChanged(a.offset, b.offset);
  const resized = Math.abs(a.width - b.width) > tolerance || Math.abs(a.height - b.height) > tolerance
    || boundsChanged(a.alternateBounds, b.alternateBounds);
  const rerouted = a.points.length !== b.points.length || a.points.some((point, i) => pointChanged(point, b.points[i]))
    || pointChanged(a.sourcePoint, b.sourcePoint) || pointChanged(a.targetPoint, b.targetPoint);
  const changes: Change[] = [];
  if (edgeLabel ? moved || resized : moved) changes.push({ type: edgeLabel ? 'labelMoved' : 'moved', layout: true });
  if (!edgeLabel && resized) changes.push({ type: 'resized', layout: true });
  if (rerouted) changes.push({ type: 'rerouted', layout: true });
  if (!changes.length && (!before || !after)) changes.push({ type: 'other', layout: false });
  return changes;
}

const attachmentKeys = {
  source: ['sourcePort', 'exitX', 'exitY'],
  target: ['targetPort', 'entryX', 'entryY'],
} as const;

function cellLabel(cells: CellsById, id: string | undefined): string | null {
  if (id === undefined) return null;
  return cells.get(id)?.labelText || id;
}

function sharedStyleKeys(cell: DiagramCell, other: DiagramCell): string[] {
  return cell.styleTokens.map((token) => token.split('=', 1)[0])
    .filter((key) => key === '' || Object.hasOwn(other.styleMap, key));
}

function compareCells(a: DiagramCell, b: DiagramCell, oldById: CellsById, newById: CellsById,
  restacked: boolean, edgeChild: boolean): Change[] {
  const changes: Change[] = [];
  if (a.labelText !== b.labelText) {
    changes.push({ type: 'relabeled', layout: false, from: a.labelText, to: b.labelText });
  } else if (a.labelRaw !== b.labelRaw) {
    changes.push({ type: 'formatting', layout: false });
  }

  const tokensChanged = a.styleTokens.length !== b.styleTokens.length
    || a.styleTokens.some((token, i) => token !== b.styleTokens[i]);
  if (tokensChanged) {
    const entries = changedEntries(a.styleMap, b.styleMap).map(({ name, from, to }) => ({ key: name, from, to }));
    const oldKeys = sharedStyleKeys(a, b);
    const newKeys = sharedStyleKeys(b, a);
    const raw = !entries.length || a.styleAmbiguous || b.styleAmbiguous
      || oldKeys.length !== newKeys.length || oldKeys.some((key, i) => key !== newKeys[i]);
    changes.push({ type: 'restyled', layout: false, entries, ...(raw && { raw: { from: a.style, to: b.style } }) });
  }

  for (const end of ['source', 'target'] as const) {
    const from = a[`${end}Id`];
    const to = b[`${end}Id`];
    const attachment = from === to && (a.kind === 'edge' || b.kind === 'edge')
      && attachmentKeys[end].some((key) => a.styleMap[key] !== b.styleMap[key]);
    if (from !== to || attachment) {
      changes.push({
        type: 'reconnected', layout: false, end, fromId: from ?? null, toId: to ?? null,
        fromLabel: cellLabel(oldById, from), toLabel: cellLabel(newById, to), ...(attachment && { attachment }),
      });
    }
  }

  if (a.parentId !== b.parentId) {
    changes.push({
      type: 'regrouped', layout: false, fromParent: a.parentId ?? null, toParent: b.parentId ?? null,
      labels: { from: cellLabel(oldById, a.parentId), to: cellLabel(newById, b.parentId) },
    });
  }

  const entries = changedEntries(a.attrs, b.attrs, ['label']);
  const childXml = a.wrapperChildrenXml !== b.wrapperChildrenXml;
  if (entries.length || childXml) changes.push({ type: 'properties', layout: false, entries, ...(childXml && { childXml }) });
  if (restacked) changes.push({ type: 'restacked', layout: false });
  if (a.visible !== b.visible) changes.push({ type: 'visibility', layout: false, visible: b.visible });
  if (a.collapsed !== b.collapsed) changes.push({ type: 'collapsed', layout: false, collapsed: b.collapsed });

  changes.push(...geometryChanges(a.geometry, b.geometry, edgeChild || a.kind === 'edge' || b.kind === 'edge'));
  // Link spans and sibling indices also shift when unrelated cells change.
  if (a.connectable !== b.connectable || a.kind !== b.kind || a.isLayer !== b.isLayer
    || a.wrapperName !== b.wrapperName || (!tokensChanged && a.style !== b.style)
    || (a.labelRaw === b.labelRaw && a.attrs.label !== b.attrs.label)) {
    if (!changes.some((change) => change.type === 'other')) changes.push({ type: 'other', layout: false });
  }
  return changes;
}

function cellKind(cell: DiagramCell): CellDiff['kind'] {
  if (cell.isLayer) return 'layer';
  if (cell.kind === 'edge') return 'connector';
  if (cell.kind === 'vertex') return 'shape';
  return 'other';
}

function edgeParent(cell: DiagramCell | undefined, cells: CellsById): string | undefined {
  if (cell?.kind === 'vertex' && cell.parentId !== undefined && cells.get(cell.parentId)?.kind === 'edge') {
    return cell.parentId;
  }
}

function replacedCopies(cells: CellDiff[]): boolean {
  const removed = new Map<string, number>();
  for (const cell of cells) {
    if (cell.status === 'removed') {
      removed.set(cell.label, (removed.get(cell.label) ?? 0) + 1);
    }
  }
  let pairs = 0;
  for (const cell of cells) {
    if (cell.status !== 'added') continue;
    const count = removed.get(cell.label) ?? 0;
    if (!count) continue;
    removed.set(cell.label, count - 1);
    if (++pairs === 3) return true;
  }
  return false;
}

function diffCells(oldCells: DiagramCell[], newCells: DiagramCell[]): CellDiff[] {
  const oldById = new Map(oldCells.map((cell) => [cell.id, cell]));
  const newById = new Map(newCells.map((cell) => [cell.id, cell]));
  const restacked = restackedCells(newCells, oldById);
  const ownChanges = new Map<string, Change[]>();
  const labelChanges = new Map<string, Change[]>();
  const ordered = [...newCells, ...oldCells.filter((cell) => !newById.has(cell.id))];

  for (const cell of ordered) {
    const before = oldById.get(cell.id);
    const after = newById.get(cell.id);
    const owner = edgeParent(after, newById) ?? edgeParent(before, oldById);
    const changes = before && after
      ? compareCells(before, after, oldById, newById, restacked.has(cell.id), owner !== undefined)
      : [{ type: after ? 'added' : 'removed', layout: false } as const];
    if (!changes.length) continue;
    if (owner === undefined) {
      ownChanges.set(cell.id, changes);
    } else {
      const rows = labelChanges.get(owner) ?? [];
      for (const change of changes) {
        rows.push({
          ...change, labelCellId: cell.id,
          ...((change.type === 'added' || change.type === 'removed') && { label: cell.labelText }),
        });
      }
      labelChanges.set(owner, rows);
    }
  }

  const cells: CellDiff[] = [];
  for (const cell of ordered) {
    const own = ownChanges.get(cell.id);
    const labels = labelChanges.get(cell.id);
    if (!own && !labels) continue;
    const changes = (own ?? []).concat(labels ?? []);
    const status = !oldById.has(cell.id) ? 'added' : !newById.has(cell.id) ? 'removed' : 'changed';
    const kind = cellKind(cell);
    const row: CellDiff = { cellId: cell.id, status, kind, label: cell.labelText, changes, layoutOnly: changes.every((change) => change.layout) };
    if (kind === 'connector') {
      const side = newById.has(cell.id) ? newById : oldById;
      row.endpoints = {
        source: cellLabel(side, cell.sourceId),
        target: cellLabel(side, cell.targetId),
      };
    }
    cells.push(row);
  }
  return cells;
}

export function diffDiagrams(oldDoc: DiagramDoc, newDoc: DiagramDoc): DiagramDiff {
  const summary = { added: 0, removed: 0, changed: 0, layout: 0 };
  if (oldDoc.ambiguous || newDoc.ambiguous) return { pages: [], summary, ambiguous: true };

  const singlePage = oldDoc.pages.length === 1 && newDoc.pages.length === 1;
  const oldById = new Map(oldDoc.pages.map((page) => [page.id, page]));
  const newById = new Map(newDoc.pages.map((page) => [page.id, page]));
  const oldRanks = new Map(oldDoc.pages.filter((page) => newById.has(page.id)).map((page, i) => [page.id, i]));
  const pairs: [DiagramPage | undefined, DiagramPage | undefined][] = [];
  for (const page of newDoc.pages) pairs.push([singlePage ? oldDoc.pages[0] : oldById.get(page.id), page]);
  if (!singlePage) {
    for (const page of oldDoc.pages) if (!newById.has(page.id)) pairs.push([page, undefined]);
  }

  let fallbackKey = 'page';
  while (oldById.has(fallbackKey) || newById.has(fallbackKey)) fallbackKey += '-';
  let matchedRank = 0;
  const pages = pairs.map(([before, after]): PageDiff => {
    const cells = diffCells(before?.cells ?? [], after?.cells ?? []);
    for (const cell of cells) {
      if (cell.layoutOnly) summary.layout++;
      else summary[cell.status]++;
    }

    const status = before && after ? 'matched' : after ? 'added' : 'removed';
    const entries = before && after ? changedEntries(before.settings, after.settings, ['dx', 'dy']) : [];
    return {
      key: after?.id ?? before?.id ?? fallbackKey,
      oldIndex: before?.index ?? null, newIndex: after?.index ?? null,
      oldName: before?.name ?? null, newName: after?.name ?? null,
      status,
      renamed: status === 'matched' && before?.name !== after?.name,
      moved: status === 'matched' && !singlePage && oldRanks.get(before?.id) !== matchedRank++,
      changes: entries.length ? [{ type: 'pageSettings', layout: true, entries }] : [],
      cells,
      replacedCopies: replacedCopies(cells),
    };
  });
  return { pages, summary, ambiguous: false };
}

export function diagramSummaryLine(diff: DiagramDiff): string | null {
  if (diff.ambiguous) return null;
  const { added, removed, changed, layout } = diff.summary;
  if (!added && !removed && !changed) {
    const hasLayout = layout || diff.pages.some((page) => page.moved || page.changes.length);
    return hasLayout ? 'Diagram: layout only' : 'Diagram: no shape changes';
  }
  // Each cell counts once: a cell with content changes is "changed" even if it also moved, and
  // layout-only cells are "moved" when every one of them moved, otherwise "rearranged".
  const layoutCells = diff.pages.flatMap((page) => page.cells.filter((cell) => cell.layoutOnly));
  const allMoves = layoutCells.every((cell) => cell.changes.some((change) => change.type === 'moved'));
  const counts: [string, number][] = [['added', added], ['removed', removed], ['changed', changed], [allMoves ? 'moved' : 'rearranged', layout]];
  return `Diagram: ${counts.filter(([, count]) => count > 0).map(([label, count]) => `${count} ${label}`).join(', ')}`;
}

export function filterLayout(diff: DiagramDiff, hide: boolean): { pages: PageDiff[]; hidden: number } {
  if (!hide) return { pages: diff.pages, hidden: 0 };
  let hidden = 0;
  const pages = diff.pages.map((page) => {
    const cells = page.cells.filter((cell) => !cell.layoutOnly);
    hidden += page.cells.length - cells.length + page.changes.length;
    return { ...page, changes: [], cells };
  });
  return { pages, hidden };
}

function describeValues({ from, to }: Values<string | true | null>): string {
  if (from === null) return to === true ? 'added' : `set to ${to}`;
  if (to === null) return from === true ? 'removed' : `${from} removed`;
  return `${from === true ? 'named style' : from} to ${to === true ? 'named style' : to}`;
}

export function describeChange(change: Change | PageChange): string {
  switch (change.type) {
    case 'added':
    case 'removed': {
      const action = change.type === 'added' ? 'Added' : 'Removed';
      if (change.labelCellId === undefined) return action;
      return change.label ? `Label ${action.toLowerCase()}: '${change.label}'` : `Label ${action.toLowerCase()}`;
    }
    case 'relabeled': return `Relabeled: '${change.from}' to '${change.to}'`;
    case 'formatting': return 'Formatting changed';
    case 'restyled': {
      if (change.raw) return `Restyled: '${change.raw.from}' to '${change.raw.to}'`;
      return `Restyled: ${change.entries.map((entry) => `${entry.key} ${describeValues(entry)}`).join(', ')}`;
    }
    case 'reconnected': {
      const from = change.fromLabel ?? 'unconnected';
      const to = change.toLabel ?? 'unconnected';
      return change.attachment
        ? `Reconnected: ${change.end} attachment changed on ${to}`
        : `Reconnected: ${change.end} was ${from}`;
    }
    case 'regrouped': return `Regrouped: ${change.labels.from ?? 'no parent'} to ${change.labels.to ?? 'no parent'}`;
    case 'properties': {
      const details = change.entries.map((entry) => `${entry.name} ${describeValues(entry)}`);
      if (change.childXml) details.push('child XML changed');
      return `Properties changed: ${details.join(', ')}`;
    }
    case 'moved': return 'Moved';
    case 'resized': return 'Resized';
    case 'rerouted': return 'Rerouted';
    case 'labelMoved': return 'Label moved';
    case 'restacked': return 'Restacked';
    case 'visibility': return change.visible ? 'Shown' : 'Hidden';
    case 'collapsed': return change.collapsed ? 'Collapsed' : 'Expanded';
    case 'other': return 'Other change';
    case 'pageSettings': return `Page settings changed: ${change.entries.map((entry) => `${entry.name} ${describeValues(entry)}`).join(', ')}`;
  }
}

export function describeCell(cell: CellDiff): string {
  const kind = { shape: 'Shape', connector: 'Connector', layer: 'Layer', other: 'Cell' }[cell.kind];
  if (cell.endpoints && (cell.endpoints.source !== null || cell.endpoints.target !== null)) {
    return `${kind}: ${cell.endpoints.source ?? 'unconnected'} to ${cell.endpoints.target ?? 'unconnected'}`;
  }
  return cell.label ? `${kind}: ${cell.label}` : kind;
}
