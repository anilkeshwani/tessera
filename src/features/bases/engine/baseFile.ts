import { isMap, parse, parseDocument, stringify, type Document } from 'yaml';

export type Filter = string | { and: Filter[] } | { or: Filter[] } | { not: Filter[] };

export type Direction = 'ASC' | 'DESC';

export interface ViewDef {
  type: string;
  name: string;
  filters?: Filter;
  groupBy?: { property: string; direction: Direction };
  groupOrder?: (string | null)[];
  order?: string[];
  limit?: number;
  summaries?: Record<string, string>;
  /** Unconfirmed key name: ordered list of sort rules. */
  sort?: { property: string; direction: Direction }[];
  /** Unknown keys (card size, image property, column widths) are preserved as written. */
  [extra: string]: unknown;
}

export interface BaseDefinition {
  filters?: Filter;
  formulas: Record<string, string>;
  properties: Record<string, { displayName?: string; [k: string]: unknown }>;
  summaries: Record<string, string>;
  views: ViewDef[];
  /** Unknown top-level keys, preserved on write. */
  extra: Record<string, unknown>;
  /** Problems found while parsing. Not serialized. */
  errors: string[];
}

const KNOWN = ['filters', 'formulas', 'properties', 'summaries', 'views'];

export function emptyBase(): BaseDefinition {
  return { formulas: {}, properties: {}, summaries: {}, views: [], extra: {}, errors: [] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function normalizeFilter(v: unknown, where: string, errors: string[]): Filter | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'string') return v.trim() ? v : undefined;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (isObj(v)) {
    const keys = Object.keys(v);
    const op = keys.find((k) => k === 'and' || k === 'or' || k === 'not');
    if (!op || keys.length !== 1) {
      errors.push(`${where}: a filter object needs exactly one of "and", "or" or "not"`);
      return undefined;
    }
    const list = v[op];
    if (!Array.isArray(list)) {
      errors.push(`${where}.${op}: expected a list`);
      return { [op]: [] } as unknown as Filter;
    }
    const items = list.map((x, i) => normalizeFilter(x, `${where}.${op}[${i}]`, errors)).filter((x): x is Filter => x !== undefined);
    return { [op]: items } as unknown as Filter;
  }
  errors.push(`${where}: invalid filter`);
  return undefined;
}

function normalizeDirection(v: unknown): Direction {
  return typeof v === 'string' && v.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
}

function normalizeView(v: unknown, i: number, errors: string[]): ViewDef | null {
  if (!isObj(v)) {
    errors.push(`views[${i}]: expected a mapping`);
    return null;
  }
  const view: ViewDef = { ...v, type: typeof v.type === 'string' ? v.type : 'table', name: typeof v.name === 'string' ? v.name : '' };
  const f = normalizeFilter(v.filters, `views[${i}].filters`, errors);
  if (f !== undefined) view.filters = f;
  else delete view.filters;
  if (v.groupBy !== undefined) {
    if (isObj(v.groupBy) && typeof v.groupBy.property === 'string') view.groupBy = { property: v.groupBy.property, direction: normalizeDirection(v.groupBy.direction) };
    else {
      errors.push(`views[${i}].groupBy: expected { property, direction }`);
      delete view.groupBy;
    }
  }
  if (v.groupOrder !== undefined) {
    if (Array.isArray(v.groupOrder)) view.groupOrder = v.groupOrder.map((x) => (x === null ? null : String(x)));
    else {
      errors.push(`views[${i}].groupOrder: expected a list`);
      delete view.groupOrder;
    }
  }
  if (v.order !== undefined) {
    if (Array.isArray(v.order)) view.order = v.order.filter((x) => typeof x === 'string');
    else {
      errors.push(`views[${i}].order: expected a list`);
      delete view.order;
    }
  }
  if (v.limit !== undefined) {
    const n = Number(v.limit);
    if (Number.isFinite(n) && n >= 0) view.limit = Math.floor(n);
    else {
      errors.push(`views[${i}].limit: expected a number`);
      delete view.limit;
    }
  }
  if (v.summaries !== undefined) {
    if (isObj(v.summaries)) view.summaries = Object.fromEntries(Object.entries(v.summaries).map(([k, s]) => [k, String(s)]));
    else {
      errors.push(`views[${i}].summaries: expected a mapping`);
      delete view.summaries;
    }
  }
  if (v.sort !== undefined) {
    const raw = Array.isArray(v.sort) ? v.sort : [v.sort];
    const rules = raw
      .filter((r): r is Record<string, unknown> => isObj(r) && typeof r.property === 'string')
      .map((r) => ({ property: r.property as string, direction: normalizeDirection(r.direction) }));
    view.sort = rules;
  }
  return view;
}

/** Tolerant: invalid YAML or odd shapes produce an empty or partial definition plus `errors`, never an exception. */
export function parseBase(yamlText: string): BaseDefinition {
  const def = emptyBase();
  let raw: unknown;
  try {
    raw = parse(yamlText, { uniqueKeys: false });
  } catch (e) {
    def.errors.push(`Invalid YAML: ${(e as Error).message.split('\n')[0]}`);
    return def;
  }
  if (raw === null || raw === undefined) return def;
  if (!isObj(raw)) {
    def.errors.push('A database file must be a YAML mapping');
    return def;
  }
  const f = normalizeFilter(raw.filters, 'filters', def.errors);
  if (f !== undefined) def.filters = f;
  if (raw.formulas !== undefined) {
    if (isObj(raw.formulas)) def.formulas = Object.fromEntries(Object.entries(raw.formulas).map(([k, v]) => [k, String(v ?? '')]));
    else def.errors.push('formulas: expected a mapping');
  }
  if (raw.properties !== undefined) {
    if (isObj(raw.properties)) {
      for (const [k, v] of Object.entries(raw.properties)) def.properties[k] = isObj(v) ? (v as BaseDefinition['properties'][string]) : {};
    } else def.errors.push('properties: expected a mapping');
  }
  if (raw.summaries !== undefined) {
    if (isObj(raw.summaries)) def.summaries = Object.fromEntries(Object.entries(raw.summaries).map(([k, v]) => [k, String(v ?? '')]));
    else def.errors.push('summaries: expected a mapping');
  }
  if (raw.views !== undefined) {
    if (Array.isArray(raw.views)) {
      raw.views.forEach((v, i) => {
        const view = normalizeView(v, i, def.errors);
        if (view) def.views.push(view);
      });
    } else def.errors.push('views: expected a list');
  }
  for (const k of Object.keys(raw)) if (!KNOWN.includes(k)) def.extra[k] = raw[k];
  return def;
}

function toPlain(def: BaseDefinition): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (def.filters !== undefined) out.filters = def.filters;
  if (Object.keys(def.formulas).length) out.formulas = def.formulas;
  if (Object.keys(def.properties).length) out.properties = def.properties;
  if (Object.keys(def.summaries).length) out.summaries = def.summaries;
  out.views = def.views.map((v) => {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) if (val !== undefined) o[k] = val;
    return o;
  });
  for (const [k, v] of Object.entries(def.extra)) out[k] = v;
  return out;
}

/** Makes `doc` hold `next`, touching only the nodes that differ so comments and formatting elsewhere survive. */
function patch(doc: Document, path: (string | number)[], prev: unknown, next: unknown): void {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  if (isObj(prev) && isObj(next) && path.length < 4) {
    for (const k of Object.keys(prev)) if (!(k in next) || next[k] === undefined) doc.deleteIn([...path, k]);
    for (const [k, v] of Object.entries(next)) if (v !== undefined) patch(doc, [...path, k], prev[k], v);
    return;
  }
  if (Array.isArray(prev) && Array.isArray(next) && prev.length === next.length && path.length < 3) {
    next.forEach((v, i) => patch(doc, [...path, i], prev[i], v));
    return;
  }
  if (path.length === 0) return;
  doc.setIn(path, doc.createNode(next));
}

/**
 * YAML text for `def`. Pass the file's previous text to keep its comments and key order; only
 * the parts that changed are rewritten.
 */
export function serializeBase(def: BaseDefinition, previousText?: string): string {
  const plain = toPlain(def);
  if (previousText && previousText.trim()) {
    const doc = parseDocument(previousText, { uniqueKeys: false });
    if (!doc.errors.length && isMap(doc.contents)) {
      const prev = doc.toJS() as Record<string, unknown>;
      patch(doc, [], prev, plain);
      const text = doc.toString({ lineWidth: 0 });
      return text.endsWith('\n') ? text : text + '\n';
    }
  }
  return stringify(plain, { lineWidth: 0 });
}

/** Default content of a new base file. */
export function newBaseText(): string {
  return serializeBase({ ...emptyBase(), views: [{ type: 'table', name: 'Table', order: ['file.name'] }] });
}
