import type { App } from '@/core/app';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import { isNestedPath } from '@/core/metadata/propertyPath';
import type { BoardOptions } from './boardOrder';
import type { CalendarOptions } from './calendarEntries';
import type { BaseDefinition, Column, ViewDef } from './engine';

/**
 * Database options that only Tessera reads live under one `tessera` key in each view entry, because
 * the format lets views carry extra keys and Obsidian ignores the ones it does not know. Older keys
 * that sit directly on the view (`columnSize`, `rowHeight`, `cardSize`, `image`, `imageFit`,
 * `markers`, `separator`) are still read and written where they are.
 */
export interface TesseraViewOptions {
  /** Vault path of the template for notes created in this view. */
  template?: string;
  /** Display type per column id where it differs from the stored property type: "select", "url", "text". */
  columnTypes?: Record<string, string>;
  /** Column ids whose cells wrap instead of truncating. */
  wrap?: string[];
  /** Number format per column id. */
  numberFormat?: Record<string, NumberFormat>;
  /** Chip color per column id and option value. Unlisted values get a color derived from their text. */
  optionColors?: Record<string, Record<string, ChipColor>>;
  /** Groups shown collapsed, by group label. */
  collapsed?: string[];
  board?: BoardOptions;
  calendar?: CalendarOptions;
}

export type NumberFormat = 'plain' | 'commas' | 'percent' | 'decimal2' | 'currency';
export const NUMBER_FORMATS: { id: NumberFormat; label: string }[] = [
  { id: 'plain', label: 'Number' },
  { id: 'commas', label: 'Number with commas' },
  { id: 'decimal2', label: 'Two decimals' },
  { id: 'percent', label: 'Percent' },
  { id: 'currency', label: 'Currency' },
];

export const CHIP_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export type ChipColor = (typeof CHIP_COLORS)[number];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function tesseraOptions(view: ViewDef | undefined): TesseraViewOptions {
  const t = view?.tessera;
  return isObj(t) ? (t as TesseraViewOptions) : {};
}

/** Edits the `tessera` map of `view` in place and drops it when it ends up empty. */
export function editTessera(view: ViewDef, fn: (t: TesseraViewOptions) => void): void {
  const t: TesseraViewOptions = isObj(view.tessera) ? (view.tessera as TesseraViewOptions) : {};
  fn(t);
  for (const [k, v] of Object.entries(t)) {
    if (v === undefined || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0)) delete (t as Record<string, unknown>)[k];
  }
  if (Object.keys(t).length) view.tessera = t;
  else delete view.tessera;
}

/** Stable color for an option value: the same text gets the same color in every database. */
export function hashColor(value: string): ChipColor {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  // Gray is left for explicit choice, so derived colors are always tinted.
  return CHIP_COLORS[1 + ((h >>> 0) % (CHIP_COLORS.length - 1))];
}

export function optionColor(view: ViewDef | undefined, columnId: string, value: string): ChipColor {
  const c = tesseraOptions(view).optionColors?.[columnId]?.[value];
  return c && (CHIP_COLORS as readonly string[]).includes(c) ? c : hashColor(value);
}

/** True when two property ids name the same property: `note.status` and `status` are one column. */
export function sameProperty(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  return a.replace(/^note\./, '') === b.replace(/^note\./, '');
}

// ---- column types ----

export type ColumnType =
  | 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'datetime' | 'select' | 'multiselect' | 'tags'
  | 'url' | 'links' | 'formula' | 'file';

export const TYPE_ICONS: Record<ColumnType, string> = {
  title: 'type',
  text: 'align-left',
  number: 'hash',
  checkbox: 'square-check',
  date: 'calendar',
  datetime: 'clock',
  select: 'circle',
  multiselect: 'list',
  tags: 'tags',
  url: 'link',
  links: 'link-2',
  formula: 'sigma',
  file: 'file',
};

export const TYPE_LABELS: Record<ColumnType, string> = {
  title: 'Title',
  text: 'Text',
  number: 'Number',
  checkbox: 'Checkbox',
  date: 'Date',
  datetime: 'Date and time',
  select: 'Select',
  multiselect: 'Multi-select',
  tags: 'Tags',
  url: 'URL',
  links: 'Links',
  formula: 'Formula',
  file: 'File property',
};

/** Types a note property can be switched to from the header menu, with the shared store type each maps to. */
export const SETTABLE_TYPES: { type: ColumnType; store: string }[] = [
  { type: 'text', store: 'text' },
  { type: 'number', store: 'number' },
  { type: 'select', store: 'text' },
  { type: 'multiselect', store: 'multitext' },
  { type: 'checkbox', store: 'checkbox' },
  { type: 'date', store: 'date' },
  { type: 'datetime', store: 'datetime' },
  { type: 'tags', store: 'tags' },
  { type: 'url', store: 'text' },
];

const SELECT_HINT = /^(status|state|stage|priority|category|kind|type|level|phase)$/i;

/**
 * Display type of a column. Note properties take their type from the shared property type store
 * (the one the properties editor writes), then from values the indexer saw. Select and URL are
 * display modes over text, stored per view.
 */
export function columnType(app: App, view: ViewDef | undefined, col: Column): ColumnType {
  if (col.id === 'file.name') return 'title';
  if (col.kind === 'formula') return 'formula';
  if (col.kind === 'file') {
    switch (col.name) {
      case 'size': return 'number';
      case 'ctime': case 'mtime': return 'datetime';
      case 'tags': return 'tags';
      case 'links': case 'embeds': case 'backlinks': return 'links';
      default: return 'file';
    }
  }
  const store =
    propertyTypes(app).get(col.name) ??
    app.metadata.propertyNames().get(col.name)?.type ??
    (isNestedPath(col.name) ? app.metadata.propertyPaths?.().get(col.name)?.type : undefined);
  const override = tesseraOptions(view).columnTypes?.[col.id];
  if (override === 'select' && (store === undefined || store === 'text')) return 'select';
  if (override === 'url' && (store === undefined || store === 'text')) return 'url';
  switch (store) {
    case 'number': return 'number';
    case 'checkbox': return 'checkbox';
    case 'date': return 'date';
    case 'datetime': return 'datetime';
    case 'tags': return 'tags';
    case 'multitext': case 'aliases': return 'multiselect';
  }
  if (override === 'text') return 'text';
  if (/^(url|link|website|homepage|source)$/i.test(col.name)) return 'url';
  if (SELECT_HINT.test(col.name)) return 'select';
  return 'text';
}

export function isReadOnlyType(t: ColumnType): boolean {
  return t === 'formula' || t === 'file' || t === 'links';
}

// ---- calculations ----

/**
 * Calculations a footer cell can show. Most map to the format's built-in summary names. "Count" and
 * "Percent checked" are custom summaries, written to the database's top-level `summaries` map as
 * formulas over `values`, so other apps that read the format compute them too.
 */
export interface CalcDef {
  /** Summary name stored in the view's `summaries` map. */
  name: string;
  label: string;
  /** Custom summary formula, for names that are not built in. */
  formula?: string;
  /** Column types it applies to; undefined means every type. */
  types?: ColumnType[];
}

const NUMERIC: ColumnType[] = ['number', 'formula'];
const DATES: ColumnType[] = ['date', 'datetime'];

export const CALCULATIONS: CalcDef[] = [
  { name: 'Count', label: 'Count all', formula: 'values.length' },
  { name: 'Filled', label: 'Count values' },
  { name: 'Unique', label: 'Count unique' },
  { name: 'Empty', label: 'Count empty' },
  { name: 'Sum', label: 'Sum', types: NUMERIC },
  { name: 'Average', label: 'Average', types: NUMERIC },
  { name: 'Median', label: 'Median', types: NUMERIC },
  { name: 'Min', label: 'Min', types: [...NUMERIC, ...DATES] },
  { name: 'Max', label: 'Max', types: [...NUMERIC, ...DATES] },
  { name: 'Range', label: 'Range', types: [...NUMERIC, ...DATES] },
  { name: 'Earliest', label: 'Earliest', types: DATES },
  { name: 'Latest', label: 'Latest', types: DATES },
  { name: 'Checked', label: 'Checked', types: ['checkbox'] },
  { name: 'Unchecked', label: 'Unchecked', types: ['checkbox'] },
  {
    name: 'Percent checked',
    label: 'Percent checked',
    formula: 'if(values.length > 0, (values.filter(value == true).length / values.length * 100).round(1), 0)',
    types: ['checkbox'],
  },
];

export function calcsFor(t: ColumnType): CalcDef[] {
  return CALCULATIONS.filter((c) => !c.types || c.types.includes(t));
}

export function calcLabel(name: string): string {
  return CALCULATIONS.find((c) => c.name === name)?.label ?? name;
}

const SHORT: Record<string, string> = { Count: 'Count', Filled: 'Values', Unique: 'Unique', Empty: 'Empty', 'Percent checked': 'Checked' };

/** Compact label shown next to a calculated value in footers and group headers. */
export function calcShortLabel(name: string): string {
  return SHORT[name] ?? calcLabel(name);
}

/** Sets or clears the calculation of a column, adding the custom summary formula it needs. */
export function setCalculation(def: BaseDefinition, view: ViewDef, columnId: string, name: string | null): void {
  if (!name) {
    if (view.summaries) {
      delete view.summaries[columnId];
      if (!Object.keys(view.summaries).length) delete view.summaries;
    }
    return;
  }
  const calc = CALCULATIONS.find((c) => c.name === name);
  if (calc?.formula && def.summaries[name] === undefined) def.summaries[name] = calc.formula;
  (view.summaries ??= {})[columnId] = name;
}

// ---- layouts ----

export const LAYOUTS = [
  { type: 'table', label: 'Table', icon: 'table-2' },
  { type: 'kanban', label: 'Board', icon: 'kanban' },
  { type: 'calendar', label: 'Calendar', icon: 'calendar-days' },
  { type: 'cards', label: 'Gallery', icon: 'layout-grid' },
  { type: 'list', label: 'List', icon: 'layout-list' },
] as const;

export type LayoutType = (typeof LAYOUTS)[number]['type'];

export function layoutOf(view: ViewDef | undefined): LayoutType {
  return LAYOUTS.find((entry) => entry.type === view?.type)?.type ?? 'table';
}

export const CARD_SIZES = [
  { id: 'small', label: 'Small', px: 180 },
  { id: 'medium', label: 'Medium', px: 240 },
  { id: 'large', label: 'Large', px: 320 },
] as const;

export const ROW_HEIGHTS: Record<string, number> = { short: 30, medium: 36, tall: 52, 'extra tall': 72 };

export function rowHeightOf(view: ViewDef | undefined): number {
  const h = view?.rowHeight;
  return typeof h === 'number' ? Math.max(28, Math.min(200, h)) : (ROW_HEIGHTS[String(h)] ?? ROW_HEIGHTS.medium);
}

export function columnWidths(view: ViewDef | undefined): Record<string, number> {
  const s = view?.columnSize;
  return isObj(s) ? (s as Record<string, number>) : {};
}

// ---- number formatting ----

export function formatNumber(n: number, f: NumberFormat | undefined): string {
  if (!Number.isFinite(n)) return String(n);
  switch (f) {
    case 'commas': return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
    case 'decimal2': return n.toFixed(2);
    case 'percent': return `${(n * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
    case 'currency': return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    default: return String(Math.round(n * 1e6) / 1e6);
  }
}
