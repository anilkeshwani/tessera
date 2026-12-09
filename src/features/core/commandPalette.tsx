import type { App, Feature } from '@/core/app';
import { onCleanup } from 'solid-js';
import type { ModalHandle } from '@/ui/api';
import type { PaletteEvent } from './palette/types';
import type { ScopeId } from './palette/scopes';
import { loadFeatureText } from '@/features/lazyFeature';

interface PaletteData {
  pinned: string[];
  recent: string[];
}

export function paletteData(app: App): PaletteData {
  const d = app.settings.data<Partial<PaletteData>>('command-palette', {});
  return { pinned: d.pinned ?? [], recent: d.recent ?? [] };
}

type PaletteModule = typeof import('./palette/openPalette');
let loaded: PaletteModule | null = null;
let shell: ModalHandle | null = null;

const NAV_KEYS = new Set(['Enter', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Tab', 'Backspace']);
const SHELL_PLACEHOLDER: Partial<Record<ScopeId, string>> = { commands: 'Type a command...', notes: 'Find or create a note...' };

/**
 * Opens the palette in a scope. The code loads on first use, so none of it is in the startup bundle.
 * While it loads, a plain input in a real dialog takes the keys (text, IME composition, navigation
 * keys with their modifiers) and hands them over, so nothing typed is lost and Escape cancels the open.
 * Later opens skip the shell and render in the same task as the shortcut.
 */
export function openPaletteScope(app: App, scope: ScopeId): void {
  if (loaded) return loaded.openPalette(app, scope);
  if (shell) return;
  const events: PaletteEvent[] = [];
  let input!: HTMLInputElement;
  let composing = false;
  let cancelled = false;
  shell = app.ui.modal({
    class: 'modal-suggest modal-palette',
    content: () => {
      onCleanup(() => {
        cancelled = true;
        shell = null;
      });
      return (
        <div class="suggest palette">
          <div class="suggest-input-row">
            <input
              ref={(el) => {
                input = el;
                queueMicrotask(() => el.focus());
              }}
              class="suggest-input"
              placeholder={SHELL_PLACEHOLDER[scope]}
              aria-label={SHELL_PLACEHOLDER[scope]}
              spellcheck={false}
              autocomplete="off"
              onCompositionStart={() => (composing = true)}
              onCompositionEnd={(e) => {
                composing = false;
                events.push({ text: e.currentTarget.value, isComposing: false });
              }}
              onInput={(e) => events.push({ text: e.currentTarget.value, isComposing: e.isComposing })}
              onKeyDown={(e) => {
                const nav = NAV_KEYS.has(e.key) || (e.ctrlKey && (e.key === 'n' || e.key === 'p'));
                if (e.isComposing || composing || !nav) return;
                events.push({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey });
                if (e.key !== 'Backspace') e.preventDefault();
                e.stopPropagation();
              }}
            />
          </div>
        </div>
      );
    },
  });
  void Promise.all([import('./palette/openPalette'), loadFeatureText()])
    .then(async ([m]) => {
      loaded = m;
      while (composing && !cancelled) await new Promise((r) => setTimeout(r, 20));
      if (cancelled) return;
      const focused = document.activeElement === input;
      shell?.close();
      if (focused) m.openPalette(app, scope, { events });
    })
    .catch((err) => {
      shell?.close();
      app.ui.notice(`Could not open the palette: ${(err as Error).message}`, { kind: 'error' });
    });
}

export const openCommandPalette = (app: App): void => openPaletteScope(app, 'commands');

export const commandPaletteFeature: Feature = {
  id: 'command-palette',
  name: 'Command palette',
  core: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'command-palette:open', name: 'Open command palette', icon: 'command', run: () => openCommandPalette(app) }),
    ];
    return () => {
      shell?.close();
      offs.forEach((o) => o());
    };
  },
};
