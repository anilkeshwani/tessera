import type { App } from '@/core/app';
import type { DiagramSession } from './session';

/** Shared state of the diagrams feature: the open sessions by tab id, for commands. */
export interface DiagramContext {
  app: App;
  sessions: Map<string, DiagramSession>;
  /** UI state each view mirrors, keyed by tab id. */
  ui: Map<string, DiagramUiHandle>;
}

/** What commands can ask of a mounted view besides its session. */
export interface DiagramUiHandle {
  toggleLibrary(open?: boolean): void;
  toggleFind(open?: boolean): void;
  toggleLayers(open?: boolean): void;
  toggleMinimap(open?: boolean): void;
  toggleInspector(open?: boolean): void;
  /** Hides the style panel for this view only, without changing the saved preference. */
  hideInspector(): void;
  openExport(): void;
  openMermaid(): void;
  toggleRail(open?: boolean): void;
  togglePages(open?: boolean): void;
  toggleTags(open?: boolean): void;
  toggleTextPanel(open?: boolean): void;
  /** Hides every panel and bar; the app's own page goes fullscreen where the platform allows. */
  toggleFocus(on?: boolean): void;
  /** Read-only, fullscreen page-by-page view with its own bar. */
  present(on?: boolean): void;
  openPrint(): void;
  focusStylePanel(): void;
  focusShapeSearch(): void;
  /** The More button, for pickers that pop from it. */
  anchor(): HTMLElement | null;
}
