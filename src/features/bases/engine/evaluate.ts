import type { BaseDefinition, Filter, ViewDef } from './baseFile';
import { compileExpression, runExpression } from './compile';
import { Env, Scope, type CompiledExpr } from './env';
import { summarize, type SummaryResult } from './summaries';
import type { BaseDataSource } from './source';
import { FileValue, compareValues, isEmptyValue, toStr, type Value } from './values';

export interface EvalContext {
  source: BaseDataSource;
  /** Path of the file `this` refers to: the base file, or the note that embeds it. */
  thisPath?: string | null;
  now?: Date;
}

export interface Column {
  /** Property id as stored in `order`: "file.name", "note.age", "formula.ppu" or a bare name. */
  id: string;
  kind: 'file' | 'note' | 'formula';
  /** Name without the prefix. */
  name: string;
  label: string;
  summary?: string;
}

export interface ResultRow {
  path: string;
  file: FileValue;
  cells: Value[];
  cover?: Value;
}

export interface ResultGroup {
  key: Value;
  label: string;
  rows: ResultRow[];
  /** One entry per column, undefined where the column has no summary. */
  summaries: (SummaryResult | undefined)[];
}

export interface EvalResult {
  view: ViewDef;
  columns: Column[];
  /** Sorted and limited rows, in display order (group order when grouped). */
  rows: ResultRow[];
  groups: ResultGroup[] | null;
  summaries: (SummaryResult | undefined)[];
  /** Recomputes the column summaries over a subset of the rows, for example the rows that match a search. */
  summarizeRows?: (rows: ResultRow[]) => (SummaryResult | undefined)[];
  /** Rows matching the filters before `limit`. */
  total: number;
  errors: string[];
  formulaValue?: (row: ResultRow, name: string) => Value;
  compareRows?: (a: ResultRow, b: ResultRow) => number;
  rowChanges?: { previous: ResultRow[]; rows: ReadonlyMap<string, ResultRow | undefined> };
}

export function createRows(source: BaseDataSource): FileValue[] {
  return source.files().map((rec) => new FileValue(source, rec));
}

export function parsePropertyId(id: string): { kind: Column['kind']; name: string } {
  if (id.startsWith('file.')) return { kind: 'file', name: id.slice(5) };
  if (id.startsWith('formula.')) return { kind: 'formula', name: id.slice(8) };
  if (id.startsWith('note.')) return { kind: 'note', name: id.slice(5) };
  return { kind: 'note', name: id };
}

type Getter = (env: Env) => Value;

function propertyGetter(id: string): Getter {
  const { kind, name } = parsePropertyId(id);
  if (kind === 'file') return (e) => e.row.fileProp(name);
  if (kind === 'formula') return (e) => e.formula(name);
  return (e) => e.row.note(name);
}

type Pred = (env: Env) => boolean;

export function compileFilter(f: Filter | undefined, scope: Scope, errors: string[]): Pred | null {
  if (f === undefined) return null;
  if (typeof f === 'string') {
    if (!f.trim()) return null;
    const c = compileExpression(f);
    if (c.error) {
      errors.push(`filter "${f}": ${c.error}`);
      return () => false;
    }
    return (env) => {
      const v = runExpression(c, env);
      return v !== null && v !== false && v !== 0 && v !== '' && !(typeof v === 'number' && Number.isNaN(v));
    };
  }
  const op = 'and' in f ? 'and' : 'or' in f ? 'or' : 'not';
  const items = ((f as Record<string, Filter[]>)[op] ?? []).map((x) => compileFilter(x, scope, errors)).filter((x): x is Pred => x !== null);
  if (!items.length) return null;
  if (op === 'and') return (e) => items.every((p) => p(e));
  if (op === 'or') return (e) => items.some((p) => p(e));
  return (e) => !items.some((p) => p(e));
}

export function pickView(def: BaseDefinition, viewName?: string | number | null): ViewDef {
  if (typeof viewName === 'number') return def.views[viewName] ?? def.views[0] ?? { type: 'table', name: '' };
  if (viewName) {
    const v = def.views.find((x) => x.name === viewName) ?? def.views.find((x) => x.name.toLowerCase() === viewName.toLowerCase());
    if (v) return v;
  }
  return def.views[0] ?? { type: 'table', name: 'Table' };
}

export function columnLabel(def: BaseDefinition, id: string): string {
  const cfg = def.properties[id] ?? def.properties[parsePropertyId(id).name];
  if (cfg && typeof cfg.displayName === 'string' && cfg.displayName) return cfg.displayName;
  const { kind, name } = parsePropertyId(id);
  if (kind === 'file') return FILE_LABELS[name] ?? `file ${name}`;
  return name;
}

/** Readable names for `file.*` properties, used as column headers. */
export const FILE_LABELS: Record<string, string> = {
  name: 'Name', basename: 'Base name', path: 'Path', folder: 'Folder', ext: 'Extension', size: 'Size',
  ctime: 'Created', mtime: 'Modified', tags: 'File tags', links: 'Links', embeds: 'Embeds', backlinks: 'Backlinks', properties: 'Properties',
};

export function viewColumns(def: BaseDefinition, view: ViewDef): Column[] {
  const ids = view.order?.length ? view.order : view.order ? [] : ['file.name'];
  return ids.map((id) => {
    const { kind, name } = parsePropertyId(id);
    return { id, kind, name, label: columnLabel(def, id), summary: view.summaries?.[id] };
  });
}

export function sortRulesFor(view: ViewDef): NonNullable<ViewDef['sort']> {
  return view.sort?.length ? view.sort : [{ property: 'file.name', direction: 'ASC' }];
}

export function compareSortKeys(rules: ReturnType<typeof sortRulesFor>, a: Value[], b: Value[]): number {
  for (let i = 0; i < rules.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x == null || y == null) {
      if (x == null && y == null) continue;
      return x == null ? 1 : -1;
    }
    const cmp = compareValues(x, y);
    if (cmp) return rules[i].direction === 'DESC' ? -cmp : cmp;
  }
  return 0;
}

export function compareGroupKeys(a: Value, b: Value, direction: NonNullable<ViewDef['groupBy']>['direction']): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return (direction === 'DESC' ? -1 : 1) * compareValues(a, b);
}

/** Rows matching a base's filters, sorted, grouped and limited, with column values and summaries. */
export function evaluateBase(def: BaseDefinition, viewName: string | number | null | undefined, rows: FileValue[], ctx: EvalContext): EvalResult {
  const view = pickView(def, viewName);
  const grouped = view.type !== 'calendar' ? view.groupBy : undefined;
  const errors: string[] = [];
  const scope = new Scope(ctx.source, ctx.now);
  scope.thisPath = ctx.thisPath ?? null;
  if (scope.thisPath) {
    const rec = ctx.source.record(scope.thisPath);
    scope.thisValue = rec ? new FileValue(ctx.source, rec) : null;
  }
  for (const [name, src] of Object.entries(def.formulas)) {
    const c = compileExpression(src);
    if (c.error) errors.push(`formula.${name}: ${c.error}`);
    scope.formulas.set(name, c);
  }

  const globalPred = compileFilter(def.filters, scope, errors);
  const viewPred = compileFilter(view.filters, scope, errors);
  const columns = viewColumns(def, view);
  const getters = columns.map((c) => propertyGetter(c.id));

  const matched: { env: Env }[] = [];
  for (const row of rows) {
    const env = new Env(row, scope);
    if (globalPred && !globalPred(env)) continue;
    if (viewPred && !viewPred(env)) continue;
    matched.push({ env });
  }
  const total = matched.length;

  // Sort keys are computed once per row so the comparator does no evaluation.
  const sortRules = sortRulesFor(view);
  const sortGetters = sortRules.map((r) => propertyGetter(r.property));
  const keyed = matched.map((m) => ({ m, keys: sortGetters.map((g) => g(m.env)) }));
  keyed.sort((a, b) => compareSortKeys(sortRules, a.keys, b.keys));

  let ordered = keyed.map((k) => k.m);
  if (view.limit !== undefined && !grouped) ordered = ordered.slice(0, view.limit);

  let groups: ResultGroup[] | null = null;
  let groupEnvs: { env: Env; key: Value }[] = [];
  if (grouped) {
    const g = propertyGetter(grouped.property);
    groupEnvs = ordered.map((m) => ({ env: m.env, key: g(m.env) }));
  }

  const rowFrom = (env: Env): ResultRow => ({ path: env.row.rec.path, file: env.row, cells: getters.map((g) => g(env)) });
  const cover = (view.type === 'kanban' || view.type === 'cards') && typeof view.image === 'string' && view.image.startsWith('formula.')
    ? propertyGetter(view.image) : undefined;
  const toRow = cover ? (env: Env): ResultRow => {
    const row = rowFrom(env);
    row.cover = cover(env);
    return row;
  } : rowFrom;

  let resultRows: ResultRow[];
  if (grouped) {
    const direction = grouped.direction;
    const buckets = new Map<string, { key: Value; envs: Env[] }>();
    for (const { env, key } of groupEnvs) {
      const id = isEmptyValue(key) ? '\u0000' : toStr(key);
      let b = buckets.get(id);
      if (!b) buckets.set(id, (b = { key: isEmptyValue(key) ? null : key, envs: [] }));
      b.envs.push(env);
    }
    let list = [...buckets.values()];
    list.sort((a, b) => compareGroupKeys(a.key, b.key, direction));
    if (view.groupOrder) {
      const order = view.groupOrder;
      const pos = (b: { key: Value }) => order.findIndex((o) => (o === null ? b.key === null : b.key !== null && toStr(b.key) === o));
      list = list.filter((b) => pos(b) >= 0).sort((a, b) => pos(a) - pos(b));
    }
    let remaining = view.limit ?? Infinity;
    groups = [];
    for (const b of list) {
      if (remaining <= 0) break;
      const envs = b.envs.slice(0, remaining);
      remaining -= envs.length;
      groups.push({ key: b.key, label: b.key === null ? 'None' : toStr(b.key), rows: envs.map(toRow), summaries: [] });
    }
    resultRows = groups.flatMap((g) => g.rows);
  } else {
    resultRows = ordered.map((m) => toRow(m.env));
  }

  const summaryEnv = (): Env => new Env(resultRows[0]?.file ?? rows[0] ?? new FileValue(ctx.source, { path: '', name: '', basename: '', folder: '', ext: '', size: 0, ctime: 0, mtime: 0 }), scope);
  const computeFor = (list: ResultRow[]): (SummaryResult | undefined)[] =>
    columns.map((c, i) => (c.summary ? summarize(c.summary, list.map((r) => r.cells[i]), def.summaries, summaryEnv()) : undefined));
  const summaries = computeFor(resultRows);
  if (groups) for (const g of groups) g.summaries = computeFor(g.rows);

  errors.push(...scope.errors);
  const result: EvalResult = { view, columns, rows: resultRows, groups, summaries, summarizeRows: computeFor, total, errors };
  if (view.type === 'calendar' && scope.formulas.size) {
    const cache = new WeakMap<ResultRow, Env>();
    result.formulaValue = (row, name) => {
      let env = cache.get(row);
      if (!env) cache.set(row, (env = new Env(row.file, scope)));
      return env.formula(name);
    };
  }
  return result;
}

export type { CompiledExpr };
