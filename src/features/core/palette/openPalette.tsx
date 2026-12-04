import type { App } from '@/core/app';
import { PaletteView, type PaletteHandle } from './PaletteView';
import type { ScopeId } from './scopes';
import type { PaletteInit } from './types';

let current: PaletteHandle | null = null;

/** Opens the palette in `scope`, or moves the open one to it, so the command and note shortcuts work from inside the other. */
export function openPalette(app: App, scope: ScopeId, init?: PaletteInit): void {
  if (current) return current.setScope(scope);
  app.ui.modal({
    class: 'modal-suggest modal-palette',
    content: (close) => <PaletteView app={app} scope={scope} init={init} close={close} register={(h) => (current = h)} />,
  });
}
