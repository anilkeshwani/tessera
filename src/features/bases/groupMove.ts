import type { CellChange } from './editHistory';
import { LinkValue, type Column, type ResultGroup, type ResultRow, type Value } from './engine';
import { isEditable, rawValue } from './values';
import type { ColumnType } from './viewOptions';

export type GroupedRow = { row: ResultRow; group: ResultGroup };
type GroupProperty = Pick<Column, 'kind' | 'name'>;

export function noteGroupValue(value: Value, representative: ResultRow | undefined, property: string): unknown {
  if (value === null) return undefined;
  if (value instanceof LinkValue) {
    if (value.isUrl) return value.target;
    return `[[${value.resolved?.replace(/\.md$/i, '') ?? value.target}${value.subpath}${value.display ? `|${value.display}` : ''}]]`;
  }
  return representative ? rawValue(representative, property) : value;
}

export function canMoveNoteGroup(type: ColumnType): boolean {
  return type !== 'multiselect' && type !== 'tags' && type !== 'links';
}

export function groupMoveRefusal(writable: boolean, property: GroupProperty, type: ColumnType, row: ResultRow): string | undefined {
  if (!writable) return 'This database is read-only';
  if (property.kind === 'formula') return 'A formula group cannot be changed';
  if (property.kind === 'file') return 'A file property cannot be changed by moving between groups';
  if (!canMoveNoteGroup(type)) return 'A group based on a list of values cannot be changed';
  if (!isEditable(property, row, type)) return 'Only notes with an editable group property can move between groups';
}

export function resolveGroupTarget(source: ResultGroup, hit: ResultGroup | undefined): ResultGroup | undefined {
  return source === hit ? undefined : hit;
}

export function groupPropertyChange(row: ResultRow, name: string, value: unknown): CellChange {
  return { path: row.path, values: { [name]: value }, expected: { [name]: rawValue(row, name) } };
}

export function planGroupMove(
  source: GroupedRow, target: ResultGroup, rows: Iterable<GroupedRow>,
  writable: boolean, property: GroupProperty, type: ColumnType,
): { changes: CellChange[] } | { refusal: string } {
  const changes: CellChange[] = [];
  if (!resolveGroupTarget(source.group, target)) return { changes };
  const refusal = groupMoveRefusal(writable, property, type, source.row);
  if (refusal) return { refusal };
  const name = property.name;
  const value = noteGroupValue(target.key, target.rows[0], name);
  for (const { row, group } of rows) {
    if (group === target) continue;
    const refusal = groupMoveRefusal(writable, property, type, row);
    if (refusal) return { refusal };
    changes.push(groupPropertyChange(row, name, value));
  }
  return { changes };
}
