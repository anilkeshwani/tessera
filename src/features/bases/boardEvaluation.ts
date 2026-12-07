import { compareGroupKeys, compareSortKeys, evaluateBase, parsePropertyId, sortRulesFor, type EvalContext, type EvalResult, type ResultGroup, type ResultRow } from './engine/evaluate';
import { parseExpression, type Node } from './engine/parser';
import { BUILTIN_SUMMARIES } from './engine/summaries';
import { FileValue, isEmptyValue, type Value } from './engine/values';
import type { BaseDefinition, Filter } from './engine';

const fileValues = new Set(['name', 'basename', 'path', 'folder', 'ext', 'size', 'ctime', 'mtime', 'tags', 'links', 'embeds', 'properties']);
const localFileCalls = new Set(['inFolder', 'hasTag', 'hasProperty']);

function localDependencies(filter: Filter | undefined, notes: Set<string>): boolean {
  if (!filter) return true;
  if (typeof filter !== 'string') {
    return Object.values(filter).every((children: Filter[]) => children.every((child) => localDependencies(child, notes)));
  }
  const local = (node: Node): boolean => {
    switch (node.t) {
      case 'num': case 'str': case 'bool': case 'null': case 'regex': return true;
      case 'id':
        if (['file', 'note', 'formula', 'this'].includes(node.name)) return false;
        notes.add(node.name);
        return true;
      case 'member':
        if (node.obj.t !== 'id') return false;
        if (node.obj.name === 'file') return fileValues.has(node.name);
        if (node.obj.name !== 'note') return false;
        notes.add(node.name);
        return true;
      case 'bin': return local(node.l) && local(node.r);
      case 'unary': return local(node.arg);
      case 'list': return node.items.every(local);
      case 'call': {
        const { callee } = node;
        return callee.t === 'member' && callee.obj.t === 'id' && callee.obj.name === 'file' &&
          localFileCalls.has(callee.name) && node.args.every(local);
      }
      default: return false;
    }
  };
  try {
    return local(parseExpression(filter));
  } catch {
    return false;
  }
}

const get = (file: FileValue, property: ReturnType<typeof parsePropertyId>): Value =>
  property.kind === 'file' ? file.fileProp(property.name) : file.note(property.name);
const groupKey = (g: ResultGroup) => g.key === null ? null : g.label;

/** Row-local expressions let the board replace affected lanes and the calendar replace affected entries. */
export function createBoardEvaluation(def: BaseDefinition, viewIndex: number, initial: EvalResult, ctx: EvalContext, files: FileValue[]) {
  const { view, columns, summarizeRows } = initial;
  const group = view.groupBy;
  const calendar = view.type === 'calendar';
  if (calendar ? Object.keys(def.formulas).length > 0 : view.type !== 'kanban' || !group || view.groupOrder || !initial.groups) return null;
  if (view.limit !== undefined || !summarizeRows || initial.errors.length) return null;
  const summaries = new Set<string>(BUILTIN_SUMMARIES.map((name) => name.toLowerCase()));
  if (columns.some((col) => col.summary && !summaries.has(col.summary.toLowerCase()))) return null;
  const sortRules = sortRulesFor(view);
  if (typeof view.image === 'string' && view.image.startsWith('formula.')) return null;
  const groupProp = calendar ? null : parsePropertyId(group!.property);
  const sortProps = sortRules.map((rule) => parsePropertyId(rule.property));
  const notes = new Set<string>();
  for (const property of [...(groupProp ? [groupProp] : []), ...sortProps, ...columns]) {
    if (property.kind === 'formula' || (property.kind === 'file' && !fileValues.has(property.name))) return null;
    if (property.kind === 'note') notes.add(property.name);
  }
  if (!localDependencies(def.filters, notes) || !localDependencies(view.filters, notes)) return null;
  const propertyTypes = [...notes].map((name) => [name, ctx.source.propertyType?.(name)] as const);
  const groupByPath = new Map<string, string | null>();
  const ranks = new Map(files.map((file, i) => [file.path, i]));
  for (const lane of initial.groups ?? []) for (const row of lane.rows) groupByPath.set(row.path, groupKey(lane));
  let current = initial;
  const sortKeys = new WeakMap<ResultRow, Value[]>();
  const keys = (row: ResultRow) => {
    let result = sortKeys.get(row);
    if (!result) sortKeys.set(row, result = sortProps.map((property) => get(row.file, property)));
    return result;
  };
  const compareRows = (a: ResultRow, b: ResultRow) => compareSortKeys(sortRules, keys(a), keys(b)) || ranks.get(a.path)! - ranks.get(b.path)!;
  if (calendar) initial.compareRows = compareRows;
  const subset = { ...def, views: def.views.map((v, i) => i === viewIndex ? { ...v, summaries: undefined } : v) };

  return (paths: Set<string>, context: EvalContext): EvalResult | null => {
    if (paths.size > 128 || propertyTypes.some(([name, type]) => context.source.propertyType?.(name) !== type)) return null;
    const changed: FileValue[] = [];
    for (const path of paths) {
      const record = context.source.record(path);
      if (record && !path.startsWith('.') && !path.includes('/.')) {
        if (!ranks.has(path)) return null;
        changed.push(new FileValue(context.source, record));
      }
    }
    const fresh = evaluateBase(subset, viewIndex, changed, context);
    if (fresh.errors.length) return null;
    if (calendar) {
      const previous = current.rows;
      const rows = previous.filter((row) => !paths.has(row.path));
      const updates = new Map<string, ResultRow | undefined>();
      for (const path of paths) updates.set(path, undefined);
      for (const row of fresh.rows) {
        let lo = 0;
        let hi = rows.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (compareRows(rows[mid], row) > 0) hi = mid;
          else lo = mid + 1;
        }
        rows.splice(lo, 0, row);
        updates.set(row.path, row);
      }
      current = { ...current, rows, total: rows.length, summaries: summarizeRows(rows), rowChanges: { previous, rows: updates } };
      return current;
    }
    const byKey = new Map(current.groups!.map((lane) => [groupKey(lane), lane]));
    const additions = new Map(fresh.groups!.map((lane) => [groupKey(lane), lane.rows]));
    const affected = new Set(additions.keys());
    for (const path of paths) {
      if (groupByPath.has(path)) affected.add(groupByPath.get(path)!);
      groupByPath.delete(path);
    }
    if (!affected.size) return current;
    for (const key of affected) {
      const rows = byKey.get(key)?.rows.filter((row) => !paths.has(row.path)) ?? [];
      for (const row of additions.get(key) ?? []) {
        let lo = 0;
        let hi = rows.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (compareRows(rows[mid], row) > 0) hi = mid;
          else lo = mid + 1;
        }
        rows.splice(lo, 0, row);
        groupByPath.set(row.path, key);
      }
      if (rows.length) {
        const value = get(rows[0].file, groupProp!);
        byKey.set(key, { key: isEmptyValue(value) ? null : value, label: key ?? 'None', rows, summaries: summarizeRows(rows) });
      } else byKey.delete(key);
    }
    const groups = [...byKey.values()].sort((a, b) => compareGroupKeys(a.key, b.key, group!.direction) || compareRows(a.rows[0], b.rows[0]));
    const rows = groups.flatMap((lane) => lane.rows);
    current = { ...current, groups, rows, total: rows.length, summaries: summarizeRows(rows) };
    return current;
  };
}
