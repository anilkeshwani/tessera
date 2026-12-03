// Conversions between canonical chords and other programs' key names: Electron menu accelerators
// and CodeMirror keymap names. Separate from keys.ts so the startup chunk carries neither.
import { chordToString, NAMED_EVENT_KEYS, normalizeKeyName, parseSequence, PUNCT, type Chord, type OS } from './keys';

const ACCEL_KEYS: Record<string, string> = {
  enter: 'Return', escape: 'Escape', tab: 'Tab', space: 'Space', backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
  home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
};

/**
 * Electron accelerator for a single-chord sequence ("Shift+Cmd+P"). Null for chords of two steps,
 * which a native menu cannot show, and for keys Electron has no name for.
 */
export function toElectronAccelerator(text: string, os: OS): string | null {
  const seq = parseSequence(text, os);
  if (!seq || seq.length !== 1) return null;
  const c = seq[0];
  let key: string | undefined;
  if (/^[a-z]$/.test(c.key)) key = c.key.toUpperCase();
  else if (/^[0-9]$/.test(c.key) || PUNCT.has(c.key)) key = c.key;
  else if (/^f\d+$/.test(c.key)) key = c.key.toUpperCase();
  else if (/^numpad[0-9]$/.test(c.key)) key = `num${c.key.slice(6)}`;
  else key = ACCEL_KEYS[c.key];
  if (!key) return null;
  const mods = [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.meta && (os === 'mac' ? 'Cmd' : 'Super')].filter(Boolean);
  return [...mods, key].join('+');
}

/** CodeMirror key names ("Mod-Shift-k", "Alt-ArrowUp", "Ctrl-Space") to a canonical chord string. */
export function codeMirrorKeyToChord(name: string, os: OS): string | null {
  const parts = name.split(/-(?!$)/);
  let key = parts.pop()!;
  const c: Chord = { ctrl: false, shift: false, alt: false, meta: false, key: '' };
  for (const p of parts) {
    if (/^(cmd|meta|m)$/i.test(p)) c.meta = true;
    else if (/^(ctrl|control|c)$/i.test(p)) c.ctrl = true;
    else if (/^(alt|a)$/i.test(p)) c.alt = true;
    else if (/^(shift|s)$/i.test(p)) c.shift = true;
    else if (/^mod$/i.test(p)) c[os === 'mac' ? 'meta' : 'ctrl'] = true;
    else return null;
  }
  if (key === 'Space') key = ' ';
  const n = NAMED_EVENT_KEYS[key] ? { key: NAMED_EVENT_KEYS[key], shift: false } : normalizeKeyName(key);
  if (!n) return null;
  c.key = n.key;
  // CodeMirror lowercases letters and uses the shifted character for punctuation ("Mod-Shift-{" is rare); keep Shift as written.
  if (n.shift) c.shift = true;
  return chordToString(c);
}
