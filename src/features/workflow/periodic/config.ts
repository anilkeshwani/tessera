import type { App } from '@/core/app';
import { joinPath, normalizePath } from '@/core/path';
import type { Settings } from '@/core/settings';
import { compileFormat, formatDay, parsePeriodName, type CompiledFormat } from './periodFormat';
import { weekSystemFor, type PeriodKind, type WeekStartSetting, type WeekSystem } from './periodDates';

export type PeriodSettingsKey = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
export const SETTINGS_KEY: Record<PeriodKind, PeriodSettingsKey> = { day: 'daily', week: 'weekly', month: 'monthly', quarter: 'quarterly', year: 'yearly' };

export const DEFAULT_FORMATS: Record<PeriodKind, string> = {
  day: 'YYYY-MM-DD',
  week: 'gggg-[W]ww',
  month: 'YYYY-MM',
  quarter: 'YYYY-[Q]Q',
  year: 'YYYY',
};

export const PERIOD_LABEL: Record<PeriodKind, { adjective: string; noun: string }> = {
  day: { adjective: 'Daily', noun: 'day' },
  week: { adjective: 'Weekly', noun: 'week' },
  month: { adjective: 'Monthly', noun: 'month' },
  quarter: { adjective: 'Quarterly', noun: 'quarter' },
  year: { adjective: 'Yearly', noun: 'year' },
};

export interface PeriodConfig {
  kind: PeriodKind;
  enabled: boolean;
  folder: string;
  /** The format as typed; empty means the default. */
  format: string;
  template: string;
}

/** Effective format, falling back to the default when the setting is empty. */
export const effectiveFormat = (c: Pick<PeriodConfig, 'kind' | 'format'>) => c.format.trim() || DEFAULT_FORMATS[c.kind];

type PeriodicSettings = NonNullable<Settings['periodicNotes']>;

/** Reads a period's settings. Daily notes keep their folder, format and template in `dailyNotes`. */
export function readPeriodConfig(settings: Pick<Settings, 'dailyNotes' | 'periodicNotes'>, kind: PeriodKind): PeriodConfig {
  const own = settings.periodicNotes?.[SETTINGS_KEY[kind]] ?? {};
  const enabled = own.enabled !== false;
  if (kind === 'day') {
    const d = settings.dailyNotes;
    return { kind, enabled, folder: normalizePath(d?.folder ?? ''), format: d?.format ?? '', template: d?.template ?? '' };
  }
  return { kind, enabled, folder: normalizePath(own.folder ?? ''), format: own.format ?? '', template: own.template ?? '' };
}

export function periodConfig(app: App, kind: PeriodKind): PeriodConfig {
  return readPeriodConfig(app.settings.store, kind);
}

/** Writes one field of a period's settings, routing daily folder, format and template to `dailyNotes`. */
export function setPeriodSetting(app: App, kind: PeriodKind, key: 'enabled' | 'folder' | 'format' | 'template', value: string | boolean): void {
  if (kind === 'day' && key !== 'enabled') {
    app.settings.set('dailyNotes', key, value as string);
    return;
  }
  const all: PeriodicSettings = { ...(app.settings.store.periodicNotes ?? {}) };
  all[SETTINGS_KEY[kind]] = { ...(all[SETTINGS_KEY[kind]] ?? {}), [key]: value };
  app.settings.set('periodicNotes', all);
}

// ---- calendar preferences ----

/** Kept under `data.calendar`, where the earlier calendar saved its week start and week numbers. */
export interface CalendarPrefs {
  weekStart: WeekStartSetting;
  weekNumbers: boolean;
  /** Ask before a click on an empty day creates its note. */
  confirmCreate: boolean;
}

export const DEFAULT_PREFS: CalendarPrefs = { weekStart: 'monday', weekNumbers: false, confirmCreate: false };

export function calendarPrefs(app: App): CalendarPrefs {
  const raw = app.settings.data<Partial<CalendarPrefs>>('calendar', {});
  const weekStart = (['monday', 'sunday', 'saturday', 'locale'] as const).includes(raw.weekStart as WeekStartSetting) ? (raw.weekStart as WeekStartSetting) : DEFAULT_PREFS.weekStart;
  return { weekStart, weekNumbers: typeof raw.weekNumbers === 'boolean' ? raw.weekNumbers : DEFAULT_PREFS.weekNumbers, confirmCreate: raw.confirmCreate === true };
}

export function setCalendarPrefs(app: App, patch: Partial<CalendarPrefs>): void {
  app.settings.setData('calendar', { ...app.settings.data<Record<string, unknown>>('calendar', {}), ...patch });
}

/** The app's locale for month and weekday names: the document language, else the system's. */
export function appLocale(): string | undefined {
  if (typeof document !== 'undefined' && document.documentElement.lang) return document.documentElement.lang;
  return typeof navigator !== 'undefined' ? navigator.language : undefined;
}

export function weekSystem(app: App): WeekSystem {
  return weekSystemFor(calendarPrefs(app).weekStart, appLocale());
}

// ---- paths ----

/** A period's naming rule, compiled once and shared by every lookup. */
export interface PeriodNaming {
  kind: PeriodKind;
  folder: string;
  format: CompiledFormat;
  ws: WeekSystem;
}

export function naming(cfg: PeriodConfig, ws: WeekSystem): PeriodNaming {
  return { kind: cfg.kind, folder: cfg.folder, format: compileFormat(effectiveFormat(cfg)), ws };
}

/** Vault path, with ".md", of the note for the period that starts on `start`. */
export function periodNotePath(n: PeriodNaming, start: number): string {
  return normalizePath(joinPath(n.folder, formatDay(start, n.format, n.ws) + '.md'));
}

/** The period start a path names, or null when the path is not this period's note. */
export function parsePeriodPath(n: PeriodNaming, path: string): number | null {
  let rest = path;
  if (n.folder) {
    if (!path.startsWith(n.folder + '/')) return null;
    rest = path.slice(n.folder.length + 1);
  }
  if (!/\.md$/i.test(rest)) return null;
  return parsePeriodName(n.kind, rest.slice(0, -3), n.format, n.ws);
}
