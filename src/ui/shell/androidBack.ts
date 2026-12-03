import type { App } from '@/core/app';
import { platform } from '@/platform/platform';
import type { UiImpl } from '../primitives/ui';
import { wsOf } from './leafMenu';

export interface BackState {
  menuOpen: boolean;
  sheetOpen: boolean;
  modalCount: number;
  drawerOpen: boolean;
  canGoBack: boolean;
}

export type BackAction = 'close-menu' | 'close-sheet' | 'close-modal' | 'close-drawer' | 'go-back' | 'exit';

/** Picks what the Android back button does: the topmost overlay first, then tab history, then the app exits. */
export function decideBack(s: BackState): BackAction {
  if (s.menuOpen) return 'close-menu';
  if (s.sheetOpen) return 'close-sheet';
  if (s.modalCount > 0) return 'close-modal';
  if (s.drawerOpen) return 'close-drawer';
  if (s.canGoBack) return 'go-back';
  return 'exit';
}

/** Handles one back press against the live UI. Returns the action taken, or 'exit' when the app should close. */
export function handleBack(app: App): BackAction {
  const ui = app.ui as UiImpl;
  const ws = wsOf(app);
  const modals = ui.modals();
  const state: BackState = {
    menuOpen: !!ui.menuState(),
    sheetOpen: !!document.querySelector('.sheet-layer:not(.is-closing)'),
    modalCount: modals.length,
    drawerOpen: !!ws.mobileDrawer(),
    canGoBack: !!app.workspace.activeLeaf()?.canGoBack(),
  };
  const action = decideBack(state);
  switch (action) {
    case 'close-menu':
      ui.closeMenu();
      break;
    case 'close-sheet':
      // Sheets close on Escape, the same path a keyboard user takes.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      break;
    case 'close-modal':
      modals[modals.length - 1].close();
      break;
    case 'close-drawer':
      ws.setMobileDrawer(null);
      break;
    case 'go-back':
      app.workspace.activeLeaf()?.goBack();
      break;
  }
  return action;
}

/** Routes the Android back button through `handleBack` in the Capacitor shell. Returns a stop function. */
export function startAndroidBack(app: App): () => void {
  if (platform.shell !== 'capacitor') return () => {};
  let stopped = false;
  let remove: (() => void) | null = null;
  void import('@capacitor/app')
    .then(async ({ App: CapApp }) => {
      const handle = await CapApp.addListener('backButton', () => {
        if (handleBack(app) === 'exit') void CapApp.exitApp();
      });
      if (stopped) void handle.remove();
      else remove = () => void handle.remove();
    })
    .catch(() => {});
  return () => {
    stopped = true;
    remove?.();
  };
}
