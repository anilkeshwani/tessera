import type { App } from '@/core/app';
import type { DiagramUnit, ViewSettings } from './protocolAreas';

const key = 'diagrams:view';
const defaults: ViewSettings = {
  units: 'px',
  zoomWheel: false,
  animations: true,
  guides: true,
  connectionArrows: true,
  connectionPoints: true,
  tooltips: true,
  ruler: false,
  gridColor: null,
};

export const diagramUnits: readonly DiagramUnit[] = ['px', 'pt', 'in', 'mm', 'cm', 'm'];
export const viewToggles = ['zoomWheel', 'animations', 'guides', 'connectionArrows', 'connectionPoints', 'tooltips', 'ruler'] as const;

const hex = '#(?:[0-9a-f]{6}|[0-9a-f]{3})';
const colorPattern = new RegExp(`^(?:none|${hex}|light-dark\\(\\s*${hex}\\s*,\\s*${hex}\\s*\\))$`, 'i');

export function isDiagramColor(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && colorPattern.test(value) && value === value.trim();
}

function validate(value: unknown, fallback: ViewSettings): ViewSettings {
  const settings = { ...fallback };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return settings;
  const data = value as Record<string, unknown>;
  const units = data.units as DiagramUnit;
  if (diagramUnits.includes(units)) settings.units = units;
  for (const field of viewToggles) {
    const value = data[field];
    if (typeof value === 'boolean') settings[field] = value;
  }
  if (data.gridColor === null || isDiagramColor(data.gridColor)) settings.gridColor = data.gridColor;
  return settings;
}

export function loadViewSettings(app: Pick<App, 'settings'>): ViewSettings {
  return validate(app.settings.data<unknown>(key, null), defaults);
}

export function saveViewSettings(app: Pick<App, 'settings'>, patch: Partial<ViewSettings>): ViewSettings {
  const settings = validate(patch, loadViewSettings(app));
  app.settings.setData(key, settings);
  return settings;
}
