// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYBINDINGS } from '@/core/keybindings/defaults';
import { dispatch, indexByFirstChord, resolveRules } from '@/core/keybindings/engine';
import { chordToString, eventToChord } from '@/core/keybindings/keys';
import { createContext } from '@/core/keybindings/context';
import { typedZoomFactor } from '@/features/canvas/typedZoom';

const idx = indexByFirstChord(resolveRules([{ source: 'default', rules: [...DEFAULT_KEYBINDINGS] }], 'mac').bindings);
const host = document.body.appendChild(document.createElement('div'));
host.className = 'ws-leaf-content';
host.dataset.type = 'canvas';
const viewport = host.appendChild(document.createElement('div'));

/** Counts zooms for one press: the window dispatcher first, then the canvas fallback. */
function zooms(key: string, code: string, shiftKey = false): number {
  const mods = { ctrlKey: false, altKey: false, metaKey: false, shiftKey };
  const r = dispatch(idx, chordToString(eventToChord({ ...mods, key, code })!), null, createContext('mac', viewport));
  const commands = r.kind === 'run' ? r.bindings.map((b) => b.command).filter((c) => c.startsWith('canvas:zoom-')) : [];
  const fallback = typedZoomFactor({ ...mods, key, defaultPrevented: commands.length > 0 }) ? 1 : 0;
  return commands.slice(0, 1).length + fallback;
}

describe('canvas zoom keys', () => {
  it('zoom once on a German layout, where + and - have other codes', () => {
    expect(zooms('+', 'BracketRight')).toBe(1);
    expect(zooms('-', 'Slash')).toBe(1);
  });

  it('zoom once from the numpad', () => {
    expect(zooms('+', 'NumpadAdd')).toBe(1);
    expect(zooms('-', 'NumpadSubtract')).toBe(1);
  });

  it('zoom once on a US layout, not twice', () => {
    expect(zooms('=', 'Equal')).toBe(1);
    expect(zooms('+', 'Equal', true)).toBe(1);
    expect(zooms('-', 'Minus')).toBe(1);
  });

  it('leave modified keys alone', () => {
    expect(typedZoomFactor({ key: '+', metaKey: true, ctrlKey: false, altKey: false, defaultPrevented: false })).toBeNull();
  });
});
