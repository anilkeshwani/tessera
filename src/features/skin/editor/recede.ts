import type { App } from '@/core/app';
import './recede.css';

/** Typing this long without a pause fades the chrome. */
const TYPING_MS = 1000;
/** A gap between keys longer than this ends a typing run. */
const PAUSE_MS = 700;
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'Hyper', 'Super', 'OS', 'AltGraph']);
export const RECEDED_CLASS = 'skin-receded';

/**
 * Fades everything but the page and its tab after a second of continuous typing. A keystroke only
 * records a timestamp; one timer checks the run, and the pointer listener exists only while faded.
 */
export function install(_app: App): () => void {
  const root = document.documentElement;
  let start = -Infinity;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let receded = false;

  const restore = () => {
    clearTimeout(timer);
    timer = undefined;
    last = -Infinity;
    if (!receded) return;
    receded = false;
    root.classList.remove(RECEDED_CLASS);
    window.removeEventListener('pointermove', restore, true);
    window.removeEventListener('pointerdown', restore, true);
  };

  const check = () => {
    timer = undefined;
    const now = performance.now();
    if (now - last > PAUSE_MS) return;
    // Keys must span the whole second; a short burst followed by a pause does not count.
    if (last - start < TYPING_MS) {
      timer = setTimeout(check, TYPING_MS - (last - start));
      return;
    }
    receded = true;
    root.classList.add(RECEDED_CLASS);
    window.addEventListener('pointermove', restore, true);
    window.addEventListener('pointerdown', restore, true);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || MODIFIERS.has(e.key)) return restore();
    // Shortcuts are not typing, and only keys typed into a note editor count.
    if (e.metaKey || e.ctrlKey || !(e.target as Element | null)?.classList?.contains('cm-content')) return;
    const now = e.timeStamp;
    if (now - last > PAUSE_MS) start = now;
    last = now;
    if (!receded && timer === undefined) timer = setTimeout(check, TYPING_MS);
  };

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', restore);
  return () => {
    restore();
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', restore);
  };
}
