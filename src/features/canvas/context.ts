import type { App } from '@/core/app';
import type { CanvasController } from './controller';
import type { RenderMarkdown } from './markdown';

/** Shared by the feature and every canvas view of one app. */
export interface CanvasContext {
  app: App;
  /** Leaf id -> controller of the canvas shown in that leaf. */
  controllers: Map<string, CanvasController>;
  loadMarkdown: () => Promise<RenderMarkdown | null>;
}
