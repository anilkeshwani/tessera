import type { App } from '@/core/app';
import type { PrintOptions } from './protocolAreas';

const KEY = 'diagrams:export';
export const exportFormats = ['svg', 'png', 'jpeg', 'webp', 'html', 'pdf', 'drawio'] as const;
export type ExportFormat = typeof exportFormats[number];
export type ExportScope = PrintOptions['scope'];

export interface ExportFormatPrefs {
  scope: ExportScope;
  scale: number;
  quality: number;
  transparent: boolean;
  embed: boolean;
  dark: boolean;
}

export interface PrintPrefs {
  scope: ExportScope;
  fit: boolean;
  scale: number;
  paper: 'setup' | 'a4' | 'letter';
  landscape: boolean;
  background: boolean;
  theme: PrintOptions['theme'];
}

export interface ExportPrefs {
  format?: ExportFormat;
  formats: Partial<Record<ExportFormat, ExportFormatPrefs>>;
  print: PrintPrefs;
}

export function exportDefaults(format: ExportFormat, selected = false): ExportFormatPrefs {
  return {
    scope: selected ? 'selection' : format === 'html' ? 'all' : 'page',
    scale: 2,
    quality: 92,
    transparent: false,
    embed: true,
    dark: false,
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isFormat(value: unknown): value is ExportFormat {
  return exportFormats.some((format) => format === value);
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function range(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function validate(value: unknown): ExportPrefs {
  const data = object(value);
  const stored = object(data.formats);
  const formats: ExportPrefs['formats'] = {};
  for (const format of exportFormats) {
    if (!stored[format] || typeof stored[format] !== 'object' || Array.isArray(stored[format])) continue;
    const o = object(stored[format]);
    const defaults = exportDefaults(format);
    const scope = o.scope === 'selection' || (format === 'pdf' && o.scope === 'all') ||
      (format !== 'html' && o.scope === 'page') ? o.scope : defaults.scope;
    formats[format] = {
      scope,
      scale: typeof o.scale === 'number' && [1, 2, 3, 4].includes(o.scale) ? o.scale : defaults.scale,
      quality: Math.round(range(o.quality, 50, 100, defaults.quality)),
      transparent: bool(o.transparent, defaults.transparent),
      embed: bool(o.embed, defaults.embed),
      dark: bool(o.dark, defaults.dark),
    };
  }
  const p = object(data.print);
  return {
    format: isFormat(data.format) ? data.format : undefined,
    formats,
    print: {
      scope: p.scope === 'selection' || p.scope === 'page' ? p.scope : 'all',
      fit: bool(p.fit, true),
      scale: range(p.scale, 0.1, 10, 1),
      paper: p.paper === 'a4' || p.paper === 'letter' ? p.paper : 'setup',
      landscape: bool(p.landscape, false),
      background: bool(p.background, true),
      theme: p.theme === 'dark' ? 'dark' : 'light',
    },
  };
}

export function loadExportPrefs(app: Pick<App, 'settings'>): ExportPrefs {
  return validate(app.settings.data<unknown>(KEY, null));
}

export function saveExportPrefs(app: Pick<App, 'settings'>, prefs: ExportPrefs): void {
  app.settings.setData(KEY, validate(prefs));
}
