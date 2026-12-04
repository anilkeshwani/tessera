/**
 * Entry of the panes and graph layout options, loaded lazily by the skin loader the first time any
 * layout option is non-default. The search pane and the graph are lazy chunks that follow their own
 * options (`searchResults`, `graphNodes`, `graphMosaic`, `graphRings`) through `watchLayout`; this
 * entry carries the stylesheet and the parts that decorate startup surfaces (`folderColor`).
 */
import type { App } from '@/core/app';
import { watchLayout } from '@/core/skin/layout';
import { releaseFolderColors, useFolderColors } from './folderColorState';
import './panes.css';

export function installPanesSkin(app: App): () => void {
  useFolderColors(app);
  let off: (() => void) | null = null;
  let token = 0;
  const unwatch = watchLayout('folderColor', (v) => {
    const my = ++token;
    if (v !== 'on') {
      off?.();
      off = null;
      return;
    }
    if (off) return;
    void import('./folderColor').then((m) => {
      // The option may have turned off again while the module loaded.
      if (my === token && !off) off = m.enableFolderColor(app);
    });
  });
  return () => {
    ++token;
    unwatch();
    off?.();
    off = null;
    releaseFolderColors(app);
  };
}
