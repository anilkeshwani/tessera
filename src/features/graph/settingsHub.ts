import { createSignal, type Accessor } from 'solid-js';
import type { GraphPresetStore, GraphPresetSurface } from './presets';
import type { App } from '@/core/app';
import { loadPaneState, savePaneState, type GraphPaneState, type LocalGraphOptions } from './settings';

export const GRAPH_SETTINGS_PANE = 'graph-settings';

/** What the settings pane needs from one graph surface (a graph tab or the sidebar local graph). */
export interface GraphSurfaceHandle {
  id: string;
  mode: 'global' | 'local';
  /** Name shown at the top of the pane, for example "Graph view" or "Local graph of Notes". */
  label: Accessor<string>;
  /** Reactive options store of the surface. */
  opts: LocalGraphOptions;
  set<K extends keyof LocalGraphOptions>(key: K, value: LocalGraphOptions[K]): void;
  preset?: GraphPresetSurface;
  reset(): void;
  animate(): void;
  /** Frees every node pinned by dragging. */
  unpinAll(): void;
  searchError: Accessor<string | null>;
  /** Link types in the current graph with their link counts, sorted by name. Empty when no link is typed. */
  linkTypes?: Accessor<{ name: string; count: number }[]>;
}

/**
 * Connects graph surfaces to the settings pane. The pane edits the surface that was activated
 * last; closing it falls back to the previous one. Created per app by the graph feature.
 */
export class GraphSettingsHub {
  presets?: GraphPresetStore;
  private surfaces = createSignal<GraphSurfaceHandle[]>([]);
  /** Surface ids, most recently active first. */
  private recent = createSignal<string[]>([]);
  private pane = createSignal<GraphPaneState | null>(null);
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private app: App) {}

  readonly current: Accessor<GraphSurfaceHandle | null> = () => {
    const list = this.surfaces[0]();
    for (const id of this.recent[0]()) {
      const hit = list.find((s) => s.id === id);
      if (hit) return hit;
    }
    return list[list.length - 1] ?? null;
  };

  register(handle: GraphSurfaceHandle): () => void {
    this.surfaces[1]((l) => [...l.filter((s) => s.id !== handle.id), handle]);
    return () => {
      this.surfaces[1]((l) => l.filter((s) => s !== handle));
      this.recent[1]((r) => r.filter((id) => id !== handle.id));
    };
  }

  /** Makes the pane follow this surface. */
  activate(id: string): void {
    this.recent[1]((r) => (r[0] === id ? r : [id, ...r.filter((x) => x !== id)]));
  }

  private state(): GraphPaneState {
    let s = this.pane[0]();
    if (!s) {
      s = loadPaneState(this.app);
      this.pane[1](s);
    }
    return s;
  }

  isCollapsed(section: string): boolean {
    return !!this.state().collapsed[section];
  }

  toggleSection(section: string): void {
    const s = this.state();
    const next = { ...s, collapsed: { ...s.collapsed, [section]: !s.collapsed[section] } };
    this.pane[1](next);
    this.persist(next);
  }

  /** Shows the pane in the sidebar (the drawer on phones) for the given surface. */
  openSettings(id?: string): void {
    if (id) this.activate(id);
    this.app.workspace.revealPane(GRAPH_SETTINGS_PANE);
  }

  /** Reveals the pane the first time a graph tab opens. Later opens leave the sidebar as the user set it. */
  noteGraphOpened(): void {
    if (this.app.workspace.isMobile()) return;
    const s = this.state();
    if (s.revealed) return;
    const next = { ...s, revealed: true };
    this.pane[1](next);
    savePaneState(this.app, next);
    this.app.workspace.revealPane(GRAPH_SETTINGS_PANE);
  }

  private persist(next: GraphPaneState): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => savePaneState(this.app, next), 300);
  }

  dispose(): void {
    if (this.saveTimer === undefined) return;
    clearTimeout(this.saveTimer);
    const s = this.pane[0]();
    if (s) savePaneState(this.app, s);
  }
}
