import { unwrap } from 'solid-js/store';
import type { App } from '@/core/app';

export interface GraphGroup {
  query: string;
  /** CSS hex color. */
  color: string;
}

export interface GraphOptions {
  search: string;
  showTags: boolean;
  showAttachments: boolean;
  existingOnly: boolean;
  showOrphans: boolean;
  groups: GraphGroup[];
  showArrows: boolean;
  /** Zoom-relative label threshold; -3 shows labels early, 3 only when zoomed far in. */
  textFade: number;
  nodeSize: number;
  linkThickness: number;
  centerForce: number;
  repelForce: number;
  linkForce: number;
  linkDistance: number;
}

export interface LocalGraphOptions extends GraphOptions {
  depth: number;
  incoming: boolean;
  outgoing: boolean;
  neighborLinks: boolean;
}

export const DEFAULT_GRAPH_OPTIONS: GraphOptions = {
  search: '',
  showTags: false,
  showAttachments: false,
  existingOnly: false,
  showOrphans: true,
  groups: [],
  showArrows: false,
  textFade: 0,
  nodeSize: 1,
  linkThickness: 1,
  centerForce: 0.5,
  repelForce: 10,
  linkForce: 0.6,
  linkDistance: 160,
};

export const DEFAULT_LOCAL_OPTIONS: LocalGraphOptions = {
  ...DEFAULT_GRAPH_OPTIONS,
  depth: 1,
  incoming: true,
  outgoing: true,
  neighborLinks: true,
  linkDistance: 120,
};

/** Settings pane state shared by every graph tab. */
export interface GraphPaneState {
  /** Collapsed section ids. */
  collapsed: Record<string, boolean>;
  /** True once the pane has been revealed automatically for the first graph view. */
  revealed: boolean;
}

export const DEFAULT_PANE_STATE: GraphPaneState = { collapsed: { groups: true, forces: true }, revealed: false };

interface StoredGraphData {
  global?: Partial<GraphOptions>;
  local?: Partial<LocalGraphOptions>;
  pane?: Partial<GraphPaneState>;
}

function stored(app: App): StoredGraphData {
  const raw = app.settings.data<unknown>('graph', {});
  // The settings store hands out reactive proxies, which structuredClone and re-saving cannot handle.
  return raw && typeof raw === 'object' ? (unwrap(raw) as StoredGraphData) : {};
}

export function loadOptions(app: App, scope: 'global'): GraphOptions;
export function loadOptions(app: App, scope: 'local'): LocalGraphOptions;
export function loadOptions(app: App, scope: 'global' | 'local'): GraphOptions | LocalGraphOptions {
  const defaults = scope === 'global' ? DEFAULT_GRAPH_OPTIONS : DEFAULT_LOCAL_OPTIONS;
  const saved = stored(app)[scope] ?? {};
  const out: Record<string, unknown> = { ...defaults };
  for (const [k, v] of Object.entries(saved)) {
    const d = (defaults as unknown as Record<string, unknown>)[k];
    if (d === undefined || v === undefined || v === null) continue;
    if (Array.isArray(d) ? Array.isArray(v) : typeof v === typeof d) out[k] = structuredClone(v);
  }
  return out as unknown as GraphOptions;
}

export function saveOptions(app: App, scope: 'global' | 'local', opts: GraphOptions | LocalGraphOptions): void {
  const current = stored(app);
  app.settings.setData('graph', { ...current, [scope]: structuredClone(opts) });
}

export function loadPaneState(app: App): GraphPaneState {
  const saved = stored(app).pane ?? {};
  const collapsed = saved.collapsed && typeof saved.collapsed === 'object' ? { ...saved.collapsed } : { ...DEFAULT_PANE_STATE.collapsed };
  return { collapsed, revealed: saved.revealed === true };
}

export function savePaneState(app: App, pane: GraphPaneState): void {
  app.settings.setData('graph', { ...stored(app), pane: structuredClone(pane) });
}
