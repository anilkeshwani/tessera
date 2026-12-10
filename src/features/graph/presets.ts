import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { CONFIG_DIR } from '@/core/settings';
import { DEFAULT_GRAPH_OPTIONS, DEFAULT_LOCAL_OPTIONS, type LocalGraphOptions } from './settings';

export type GraphScope = 'global' | 'local';
export interface GraphLayout {
  camera: { x: number; y: number; zoom: number };
  pins: { id: string; x: number; y: number }[];
}
export interface GraphSnapshot {
  options: LocalGraphOptions;
  includeLayout: boolean;
  layout?: GraphLayout;
}
export interface GraphPreset extends GraphSnapshot {
  id: string;
  name: string;
  scope: GraphScope;
  readonly?: boolean;
}
export interface GraphPresetSurface {
  id: () => string | null;
  includeLayout: () => boolean;
  setIncludeLayout(value: boolean): void;
  snapshot(): GraphSnapshot;
  modified(preset: GraphPreset): boolean;
  apply(preset: GraphPreset): void;
  select(id: string | null): void;
}

export const GRAPH_PRESETS_FILE = `${CONFIG_DIR}/graph-presets.json`;
export const PRESET_JSON_LIMIT = 4_000_000;
export const MAX_GRAPH_GROUPS = 64;
const MAX_PRESETS = 100;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string') throw new Error('Expected text.');
  return value.slice(0, max);
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected true or false.');
  return value;
}
function number(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Expected a finite number.');
  return Math.min(max, Math.max(min, value));
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`Expected at most ${max} items.`);
  return value;
}

const optionSchema: { [K in keyof LocalGraphOptions]-?: (value: unknown) => LocalGraphOptions[K] } = {
  search: (v) => text(v, 4096),
  showTags: bool,
  showAttachments: bool,
  showCanvases: bool,
  showDiagrams: bool,
  existingOnly: bool,
  showOrphans: bool,
  groups: (v) => list(v, MAX_GRAPH_GROUPS).map((raw) => {
    const g = record(raw);
    const color = text(g.color, 32);
    if (!/^#[\da-f]{6}$/i.test(color)) throw new Error('Group colors must use six hex digits.');
    return { query: text(g.query, 4096), color: color.toLowerCase() };
  }),
  hiddenLinkTypes: (v) => [...new Set(list(v, 256).map((t) => text(t, 128).toLowerCase()))].sort(),
  showArrows: bool,
  pinDragged: bool,
  textFade: (v) => number(v, -3, 3),
  nodeSize: (v) => number(v, .3, 4),
  linkThickness: (v) => number(v, .2, 5),
  centerForce: (v) => number(v, 0, 1),
  repelForce: (v) => number(v, 0, 20),
  linkForce: (v) => number(v, 0, 1),
  linkDistance: (v) => number(v, 30, 500),
  depth: (v) => Math.round(number(v, 1, 5)),
  incoming: bool,
  outgoing: bool,
  neighborLinks: bool,
};

export function defaultGraphOptions(scope: GraphScope): LocalGraphOptions {
  return structuredClone(scope === 'local' ? DEFAULT_LOCAL_OPTIONS : { ...DEFAULT_LOCAL_OPTIONS, ...DEFAULT_GRAPH_OPTIONS });
}

export function parseGraphOptions(value: unknown, scope: GraphScope): LocalGraphOptions {
  const raw = record(value);
  const out = defaultGraphOptions(scope);
  for (const key of Object.keys(optionSchema) as (keyof LocalGraphOptions)[]) {
    if (Object.hasOwn(raw, key)) (out as unknown as Record<string, unknown>)[key] = optionSchema[key](raw[key]);
  }
  return out;
}

export function parseGraphLayout(value: unknown): GraphLayout {
  const raw = record(value);
  const c = record(raw.camera);
  const seen = new Set<string>();
  return {
    camera: { x: number(c.x, -1e7, 1e7), y: number(c.y, -1e7, 1e7), zoom: number(c.zoom, .02, 8) },
    pins: list(raw.pins, 25_000).map((value) => {
      const p = record(value);
      const id = text(p.id, 4096);
      if (!id || seen.has(id)) throw new Error('Pinned nodes need unique names.');
      seen.add(id);
      return { id, x: number(p.x, -1e7, 1e7), y: number(p.y, -1e7, 1e7) };
    }).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function parseSnapshot(value: unknown, scope: GraphScope): GraphSnapshot {
  const raw = record(value);
  const includeLayout = bool(raw.includeLayout ?? false);
  return { options: parseGraphOptions(raw.options, scope), includeLayout, ...(raw.layout ? { layout: parseGraphLayout(raw.layout) } : {}) };
}

export function parseGraphTabSnapshot(value: unknown, scope: GraphScope): GraphSnapshot {
  const raw = record(value);
  if (!raw.layout) return parseSnapshot(raw, scope);
  const layout = record(raw.layout);
  if (typeof layout.pins !== 'string') return parseSnapshot(raw, scope);
  if (layout.pins.length > PRESET_JSON_LIMIT) throw new Error('Saved graph layout is too large.');
  return parseSnapshot({ ...raw, layout: { ...layout, pins: JSON.parse(layout.pins) } }, scope);
}

export function importGraphPreset(json: string): Omit<GraphPreset, 'id'> {
  if (json.length > PRESET_JSON_LIMIT) throw new Error('Preset JSON is too large.');
  const raw = record(JSON.parse(json));
  if (raw.version !== 1) throw new Error('Unsupported preset version.');
  if (raw.scope !== 'global' && raw.scope !== 'local') throw new Error('Expected a global or local preset.');
  const name = text(raw.name, 80).trim();
  if (!name) throw new Error('Enter a preset name.');
  const snapshot = parseSnapshot(raw, raw.scope);
  if (snapshot.includeLayout && !snapshot.layout) throw new Error('This preset is missing its layout.');
  return { name, scope: raw.scope, ...snapshot, ...(!snapshot.includeLayout ? { layout: undefined } : {}) };
}

export function exportGraphPreset(preset: GraphPreset): string {
  const { name, scope, options, includeLayout, layout } = preset;
  return JSON.stringify({ version: 1, name, scope, options, includeLayout, ...(includeLayout ? { layout } : {}) }, null, 2);
}

export function presetModified(preset: GraphPreset, snapshot: GraphSnapshot): boolean {
  let options: LocalGraphOptions;
  try { options = parseGraphOptions(snapshot.options, preset.scope); }
  catch { return true; }
  if (preset.includeLayout !== snapshot.includeLayout || JSON.stringify(preset.options) !== JSON.stringify(options)) return true;
  if (!preset.includeLayout || preset.layout === snapshot.layout) return false;
  const a = preset.layout, b = snapshot.layout;
  if (!a || !b) return true;
  if (a.camera.x !== b.camera.x || a.camera.y !== b.camera.y || a.camera.zoom !== b.camera.zoom) return true;
  return a.pins !== b.pins && (a.pins.length !== b.pins.length || a.pins.some((p, i) => p.id !== b.pins[i].id || p.x !== b.pins[i].x || p.y !== b.pins[i].y));
}

export function builtinGraphPresets(scope: GraphScope): GraphPreset[] {
  const options = defaultGraphOptions(scope);
  const make = (id: string, name: string, patch: Partial<LocalGraphOptions>): GraphPreset => ({ id, name, scope, readonly: true, includeLayout: false, options: { ...structuredClone(options), ...patch } });
  return [
    make('builtin:everything', 'Everything', { showTags: true, showAttachments: true, existingOnly: false, showOrphans: true }),
    make('builtin:notes', 'Notes only', {}),
    make('builtin:tags', 'Tags and notes', { showTags: true }),
  ];
}

export class GraphPresetStore {
  private state = createSignal<{ presets: GraphPreset[]; defaults: Partial<Record<GraphScope, string>> }>({ presets: [], defaults: {} });
  private committed = this.state[0]();
  private loading?: Promise<void>;
  private writing = Promise.resolve();
  private loaded = createSignal(false);
  readonly ready = this.loaded[0];
  private failure = createSignal<string | null>(null);
  readonly error = this.failure[0];

  constructor(private app: App) {}

  load(): Promise<void> {
    return this.loading ??= this.read().catch((error) => {
      this.loading = undefined;
      throw error;
    });
  }

  private async read(): Promise<void> {
    this.failure[1](null);
    try {
      if (await this.app.fs.stat(GRAPH_PRESETS_FILE)) {
        const json = await this.app.fs.readText(GRAPH_PRESETS_FILE);
        if (json.length > PRESET_JSON_LIMIT * 2) throw new Error('Graph preset storage is too large.');
        const raw = record(JSON.parse(json));
        if (raw.version !== 1) throw new Error('Unsupported graph preset storage version.');
        const presets: GraphPreset[] = [];
        for (const value of list(raw.presets, MAX_PRESETS)) {
          try {
            const p = record(value);
            const id = text(p.id, 128);
            if (!/^preset:[\w-]+$/.test(id) || presets.some((p) => p.id === id)) continue;
            presets.push({ ...importGraphPreset(JSON.stringify({ ...p, version: 1 })), id });
          } catch { /* A damaged preset does not hide the other presets. */ }
        }
        const defaults: Partial<Record<GraphScope, string>> = {};
        const saved = record(raw.defaults ?? {});
        for (const scope of ['global', 'local'] as const) {
          const id = saved[scope];
          if (typeof id === 'string' && [...builtinGraphPresets(scope), ...presets.filter((p) => p.scope === scope)].some((p) => p.id === id)) defaults[scope] = id;
        }
        this.committed = { presets, defaults };
        this.state[1](this.committed);
      }
      this.loaded[1](true);
    } catch (error) {
      const message = `Could not load graph presets: ${String(error)}`;
      this.failure[1](message);
      this.app.ui.notice(message, { kind: 'error' });
      throw error;
    }
  }

  list(scope: GraphScope): GraphPreset[] { return [...builtinGraphPresets(scope), ...this.state[0]().presets.filter((p) => p.scope === scope)]; }
  find(id: string | null, scope: GraphScope): GraphPreset | undefined { return this.list(scope).find((p) => p.id === id); }
  defaultId(scope: GraphScope): string | undefined { return this.state[0]().defaults[scope]; }
  default(scope: GraphScope): GraphPreset | undefined { return this.find(this.defaultId(scope) ?? null, scope); }

  async save(preset: Omit<GraphPreset, 'id'>, id = `preset:${crypto.randomUUID()}`): Promise<GraphPreset> {
    await this.load();
    if (!/^preset:[\w-]+$/.test(id)) throw new Error('Built-in presets are read-only.');
    const clean = { ...importGraphPreset(exportGraphPreset({ ...preset, id })), id };
    const current = this.state[0]();
    const i = current.presets.findIndex((p) => p.id === id);
    if (i < 0 && current.presets.length >= MAX_PRESETS) throw new Error('The vault already has 100 graph presets.');
    const presets = [...current.presets];
    if (i < 0) presets.push(clean); else presets[i] = clean;
    await this.persist({ ...current, presets });
    return clean;
  }

  async delete(id: string): Promise<void> {
    await this.load();
    const current = this.state[0]();
    if (!current.presets.some((p) => p.id === id)) return;
    const defaults = { ...current.defaults };
    for (const scope of ['global', 'local'] as const) if (defaults[scope] === id) delete defaults[scope];
    await this.persist({ presets: current.presets.filter((p) => p.id !== id), defaults });
  }

  async setDefault(scope: GraphScope, id: string): Promise<void> {
    await this.load();
    if (!this.find(id, scope)) throw new Error('This preset is unavailable for this graph.');
    await this.persist({ ...this.state[0](), defaults: { ...this.state[0]().defaults, [scope]: id } });
  }

  private persist(next: ReturnType<typeof this.state[0]>): Promise<void> {
    if (JSON.stringify(next) === JSON.stringify(this.state[0]())) return this.writing;
    const json = JSON.stringify({ version: 1, ...next }, null, 2);
    if (json.length > PRESET_JSON_LIMIT * 2) return Promise.reject(new Error('Graph presets exceed the vault storage limit.'));
    this.state[1](next);
    const write = this.writing.then(() => this.app.fs.writeText(GRAPH_PRESETS_FILE, json)).then(() => { this.committed = next; });
    this.writing = write.catch(() => { if (this.state[0]() === next) this.state[1](this.committed); });
    return write;
  }
}
