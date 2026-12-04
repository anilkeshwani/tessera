import { formatDate } from '../shared/dates';
import { applyTemplate } from '../templates/templateVars';
import { compileFormat, formatDay, WEEKDAYS } from './periodFormat';
import { dateFromDay, periodEnd, startOfWeek, type PeriodKind, type WeekSystem } from './periodDates';

export interface PeriodTemplateContext {
  kind: PeriodKind;
  /** First day of the period. */
  start: number;
  ws: WeekSystem;
  /** The new note's name, for `{{title}}`. */
  title: string;
  /** Names of the neighboring periods' notes, for `{{previous}}` and `{{next}}`. */
  previous: string;
  next: string;
  now: Date;
  dateFormat: string;
  timeFormat: string;
}

const DAY_VARS = WEEKDAYS.map((d) => d.toLowerCase());
const VARIABLE = new RegExp(`\\{\\{\\s*(date|start|end|previous|next|${DAY_VARS.join('|')})\\s*(?::([^}]*))?\\}\\}`, 'gi');

/** Formats with the periodic engine so week tokens follow the week start; other tokens go to dayjs. */
export function formatForTemplate(day: number, format: string, ws: WeekSystem): string {
  const c = compileFormat(format);
  return c.unsupported.length || c.unbalanced ? formatDate(dateFromDay(day), format) : formatDay(day, c, ws);
}

/**
 * Fills a periodic note template. On top of the usual `{{title}}`, `{{date}}` and `{{time}}`:
 * `{{start:FORMAT}}` and `{{end:FORMAT}}` for the period's first and last day, `{{monday:FORMAT}}`
 * through `{{sunday:FORMAT}}` for the days of its week, and `{{previous}}` and `{{next}}` for the
 * names of the neighboring notes. `{{date}}` is the period's first day.
 */
export function expandPeriodTemplate(text: string, ctx: PeriodTemplateContext): string {
  const filled = text.replace(VARIABLE, (_m, name: string, format: string | undefined) => {
    const v = name.toLowerCase();
    if (v === 'previous') return ctx.previous;
    if (v === 'next') return ctx.next;
    const fmt = format?.trim() || ctx.dateFormat.trim() || 'YYYY-MM-DD';
    let day = ctx.start;
    if (v === 'end') day = periodEnd(ctx.kind, ctx.start, ctx.ws);
    else if (v !== 'date' && v !== 'start') {
      const weekStart = startOfWeek(ctx.start, ctx.ws);
      day = weekStart + ((DAY_VARS.indexOf(v) - ctx.ws.firstDay + 7) % 7);
    }
    return formatForTemplate(day, fmt, ctx.ws);
  });
  return applyTemplate(filled, { title: ctx.title, now: ctx.now, date: dateFromDay(ctx.start), dateFormat: ctx.dateFormat, timeFormat: ctx.timeFormat });
}
