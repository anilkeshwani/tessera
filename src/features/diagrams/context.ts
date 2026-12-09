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
  openExport(): void;
  openMermaid(): void;
}
