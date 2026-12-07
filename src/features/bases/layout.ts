import type { App } from '@/core/app';
import type { BaseController } from './controller';
import { toStr, type Column, type EvalResult, type SummaryResult } from './engine';
import { formatDate } from './cell';
import { columnType, formatNumber, optionColor, tesseraOptions, type ChipColor, type ColumnType, type NumberFormat } from './viewOptions';

/** What every layout receives from the database surface. */
export interface LayoutProps {
  app: App;
  ctl: BaseController;
  result: EvalResult;
  sourcePath: string;
  embed?: boolean;
  /** Opens a note in the side peek. */
  peek: (path: string) => void;
  /** The note the side peek shows, so its row can show as current. */
  peeked?: () => string | null;
  /** Creates a page that fits the view, plus `props`, and shows it. */
  newPage: (props?: Record<string, unknown>, folder?: string) => void;
  /** True while the search box filters the rows. */
  searching: boolean;
  /** Adds a filter condition on a property to the view and opens its editor. */
  addFilter: (propertyId: string) => void;
}

/** Per-column display helpers shared by the layouts. */
export interface ColumnInfo {
  col: Column;
  index: number;
  type: ColumnType;
  numberFormat?: NumberFormat;
  color: (value: string) => ChipColor;
}

export function columnInfos(props: Pick<LayoutProps, 'app' | 'ctl' | 'result'>): ColumnInfo[] {
  const view = props.ctl.view();
  const opts = tesseraOptions(view);
  return props.result.columns.map((col, index) => ({
    col,
    index,
    type: columnType(props.app, view, col),
    numberFormat: opts.numberFormat?.[col.id],
    color: (v: string) => optionColor(view, col.id, v),
  }));
}

export function summaryText(s: SummaryResult | undefined, info?: ColumnInfo, app?: App): string {
  if (!s || s.value === null || s.value === undefined) return '';
  const v = s.value;
  if (typeof v === 'number') {
    if (s.name === 'Percent checked') return `${Math.round(v * 10) / 10}%`;
    const counts = ['Count', 'Filled', 'Unique', 'Empty', 'Checked', 'Unchecked'];
    if (counts.includes(s.name)) return String(v);
    // Averages and medians rarely land on a round number; two decimals is enough for a footer.
    return info?.numberFormat ? formatNumber(v, info.numberFormat) : String(Math.round(v * 100) / 100);
  }
  if (v instanceof Date) return formatDate(v, info?.type !== 'date', app);
  return toStr(v);
}
