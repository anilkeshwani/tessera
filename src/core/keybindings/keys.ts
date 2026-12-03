/**
 * Key names, parsing, normalization and labels for keybindings.
 *
 * A chord is one keystroke: modifiers plus a key, stored canonically as
 * "ctrl+shift+alt+meta+key" in lowercase. A sequence is one or two chords joined by a space
 * ("meta+k meta+s"). Digits and punctuation are named by their US-layout character and captured
 * from `KeyboardEvent.code`, so a binding records the same string on every keyboard layout.
 */

export type OS = 'mac' | 'windows' | 'linux';

export function detectOS(): OS {
  if (typeof navigator === 'undefined') return 'linux';
  const p = `${navigator.platform || ''} ${navigator.userAgent || ''}`;
  if (/Mac|iPhone|iPad|iPod/.test(p)) return 'mac';
  if (/Win/.test(p)) return 'windows';
  return 'linux';
}

export interface Chord {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  /** Canonical key name: "a", "1", "[", "enter", "up", "f12". */
  key: string;
}

const NAMED = new Set([
  'enter', 'escape', 'tab', 'space', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown',
  'up', 'down', 'left', 'right', 'contextmenu',
]);
export const PUNCT = new Set(['`', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/']);

/** `KeyboardEvent.code` to canonical key, for keys whose printed character depends on the layout. */
const CODE_KEYS: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', IntlBackslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Space: 'space',
};

/** Shifted US characters and other spellings, mapped to the canonical key. The boolean adds Shift. */
const ALIASES: Record<string, [string, boolean]> = {
  '~': ['`', true], '!': ['1', true], '@': ['2', true], '#': ['3', true], $: ['4', true], '%': ['5', true], '^': ['6', true],
  '&': ['7', true], '*': ['8', true], '(': ['9', true], ')': ['0', true], _: ['-', true], '+': ['=', true], '{': ['[', true],
  '}': [']', true], '|': ['\\', true], ':': [';', true], '"': ["'", true], '<': [',', true], '>': ['.', true], '?': ['/', true],
  plus: ['=', true], minus: ['-', false], equal: ['=', false], period: ['.', false], comma: [',', false], slash: ['/', false],
  backslash: ['\\', false], semicolon: [';', false], quote: ["'", false], backquote: ['`', false],
  bracketleft: ['[', false], bracketright: [']', false],
  arrowup: ['up', false], arrowdown: ['down', false], arrowleft: ['left', false], arrowright: ['right', false],
  esc: ['escape', false], return: ['enter', false], del: ['delete', false], ' ': ['space', false], spacebar: ['space', false],
  pgup: ['pageup', false], pgdn: ['pagedown', false],
};

/** Normalizes one key token. Returns null when the name is not a key. */
export function normalizeKeyName(raw: string): { key: string; shift: boolean } | null {
  const lower = raw.length === 1 ? raw.toLowerCase() : raw.toLowerCase().replace(/\s+/g, '');
  if (/^[a-z0-9]$/.test(lower)) return { key: lower, shift: false };
  if (PUNCT.has(lower)) return { key: lower, shift: false };
  if (NAMED.has(lower)) return { key: lower, shift: false };
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return { key: lower, shift: false };
  if (/^numpad([0-9]|_?(add|subtract|multiply|divide|decimal|enter))$/.test(lower)) return { key: lower.replace('_', ''), shift: false };
  const a = ALIASES[lower] ?? ALIASES[raw];
  if (a) return { key: a[0], shift: a[1] };
  return null;
}

const MOD_TOKENS: Record<string, (os: OS) => keyof Omit<Chord, 'key'>> = {
  mod: (os) => (os === 'mac' ? 'meta' : 'ctrl'),
  cmd: () => 'meta', command: () => 'meta', meta: () => 'meta', win: () => 'meta', super: () => 'meta',
  ctrl: () => 'ctrl', control: () => 'ctrl',
  alt: () => 'alt', option: () => 'alt', opt: () => 'alt',
  shift: () => 'shift',
};

/** Parses one chord such as "mod+shift+p", "Cmd+Option+[", "Mod+Shift+{" or "ctrl++". Case-insensitive. */
export function parseChord(text: string, os: OS): Chord | null {
  const s = text.trim();
  if (!s) return null;
  let parts = s.split('+');
  // "ctrl++" and a bare "+" name the plus key.
  if (s.endsWith('++') || s === '+') parts = [...parts.slice(0, -2), '+'];
  const keyToken = parts.pop()!;
  const c: Chord = { ctrl: false, shift: false, alt: false, meta: false, key: '' };
  for (const p of parts) {
    const m = MOD_TOKENS[p.trim().toLowerCase()];
    if (!m) return null;
    c[m(os)] = true;
  }
  const k = normalizeKeyName(keyToken.trim() === '' ? keyToken : keyToken.trim());
  if (!k) return null;
  c.key = k.key;
  if (k.shift) c.shift = true;
  return c;
}

/** Parses "mod+k mod+s" into one or two chords. Null when any part is invalid or there are more than two. */
export function parseSequence(text: string, os: OS): Chord[] | null {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return null;
  const out: Chord[] = [];
  for (const p of parts) {
    const c = parseChord(p, os);
    if (!c) return null;
    out.push(c);
  }
  return out;
}

export function chordToString(c: Chord): string {
  return [c.ctrl && 'ctrl', c.shift && 'shift', c.alt && 'alt', c.meta && 'meta', c.key].filter(Boolean).join('+');
}

export function sequenceToString(chords: Chord[]): string {
  return chords.map(chordToString).join(' ');
}

/** Canonical form of a key string, or null when it does not parse. */
export function normalizeSequence(text: string, os: OS): string | null {
  const s = parseSequence(text, os);
  return s ? sequenceToString(s) : null;
}

/** Portable form for `.tessera/keybindings.json`: the platform's primary modifier is written "mod". */
export function chordToPortable(c: Chord, os: OS): string {
  const mod = os === 'mac' ? 'meta' : 'ctrl';
  const parts: string[] = [];
  if (c[mod]) parts.push('mod');
  if (c.ctrl && mod !== 'ctrl') parts.push('ctrl');
  if (c.shift) parts.push('shift');
  if (c.alt) parts.push('alt');
  if (c.meta && mod !== 'meta') parts.push('meta');
  parts.push(c.key);
  return parts.join('+');
}

export function sequenceToPortable(text: string, os: OS): string {
  const s = parseSequence(text, os);
  return s ? s.map((c) => chordToPortable(c, os)).join(' ') : text;
}

/** True for keystrokes that only press a modifier. */
export function isModifierKey(key: string): boolean {
  return ['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'Fn', 'FnLock', 'OS', 'Hyper', 'Super', 'NumLock', 'ScrollLock'].includes(key);
}

export const NAMED_EVENT_KEYS: Record<string, string> = {
  Enter: 'enter', Escape: 'escape', Esc: 'escape', Tab: 'tab', Backspace: 'backspace', Delete: 'delete', Insert: 'insert',
  Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left',
  ArrowRight: 'right', ContextMenu: 'contextmenu', ' ': 'space', Spacebar: 'space',
};

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> & { isComposing?: boolean; keyCode?: number };

/**
 * The chord a keydown event represents, or null for modifier-only presses, IME composition and
 * unidentified keys. Letters come from `key` when it is a plain a-z (so the printed letter wins on
 * AZERTY or Dvorak) and from `code` otherwise (Option on macOS composes "π" for P). Digits and
 * punctuation always come from `code`.
 */
export function eventToChord(e: KeyEventLike): Chord | null {
  if (e.isComposing || e.keyCode === 229) return null;
  if (!e.key || isModifierKey(e.key) || e.key === 'Unidentified' || e.key === 'Process') return null;
  const mods = { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey };
  const named = NAMED_EVENT_KEYS[e.key];
  if (named && (named !== 'space' || e.code === 'Space' || !e.code)) return { ...mods, key: named };
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) return { ...mods, key: e.key.toLowerCase() };
  const code = e.code || '';
  if (/^[a-zA-Z]$/.test(e.key)) return { ...mods, key: e.key.toLowerCase() };
  if (/^Key[A-Z]$/.test(code)) return { ...mods, key: code.slice(3).toLowerCase() };
  if (/^Digit[0-9]$/.test(code)) return { ...mods, key: code.slice(5) };
  if (/^Numpad[0-9]$/.test(code)) return { ...mods, key: `numpad${code.slice(6)}` };
  if (CODE_KEYS[code]) return { ...mods, key: CODE_KEYS[code] };
  // No usable code (synthetic events, unusual hardware): fall back to the character.
  if (e.key === 'Dead') return null;
  const n = normalizeKeyName(e.key);
  if (!n) return null;
  return { ...mods, key: n.key, shift: mods.shift || n.shift };
}

export function eventToSequenceString(e: KeyEventLike): string | null {
  const c = eventToChord(e);
  return c ? chordToString(c) : null;
}

const MAC_SYMBOLS: Record<string, string> = {
  enter: '↩', escape: '⎋', tab: '⇥', space: 'Space', backspace: '⌫', delete: '⌦', up: '↑', down: '↓', left: '←', right: '→',
  pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End', insert: 'Ins', contextmenu: 'Menu',
};
const PC_NAMES: Record<string, string> = {
  enter: 'Enter', escape: 'Esc', tab: 'Tab', space: 'Space', backspace: 'Backspace', delete: 'Delete', up: '↑', down: '↓',
  left: '←', right: '→', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End', insert: 'Insert', contextmenu: 'Menu',
};
/** Canonical key to the `code` that produces it, for rendering the current layout's glyph. */
const KEY_CODES: Record<string, string> = Object.fromEntries(Object.entries(CODE_KEYS).filter(([c]) => c !== 'IntlBackslash').map(([c, k]) => [k, c]));

/** Optional `code -> printed character` map from `navigator.keyboard.getLayoutMap()`. */
export type LayoutMap = { get(code: string): string | undefined } | null;

function keyGlyph(key: string, os: OS, layout: LayoutMap): string {
  if (/^[a-z]$/.test(key)) return key.toUpperCase();
  if (/^f\d+$/.test(key)) return key.toUpperCase();
  if (key.startsWith('numpad')) return `Num ${key.slice(6)}`;
  const named = (os === 'mac' ? MAC_SYMBOLS : PC_NAMES)[key];
  if (named) return named;
  const code = KEY_CODES[key];
  const printed = code ? layout?.get(code) : undefined;
  return printed && printed.length === 1 ? printed.toUpperCase() : key;
}

/** Keycap texts for one chord: ["⇧", "⌘", "P"] on macOS, ["Ctrl", "Shift", "P"] elsewhere. */
export function chordParts(c: Chord, os: OS, layout: LayoutMap = null): string[] {
  const key = keyGlyph(c.key, os, layout);
  if (os === 'mac') return [c.ctrl && '⌃', c.alt && '⌥', c.shift && '⇧', c.meta && '⌘', key].filter(Boolean) as string[];
  return [c.ctrl && 'Ctrl', c.shift && 'Shift', c.alt && 'Alt', c.meta && (os === 'windows' ? 'Win' : 'Super'), key].filter(Boolean) as string[];
}

/** Compact label: "⇧⌘P", "⌘K ⌘S" on macOS; "Ctrl+Shift+P", "Ctrl+K Ctrl+S" elsewhere. */
export function sequenceLabel(text: string, os: OS, layout: LayoutMap = null): string {
  const seq = parseSequence(text, os);
  if (!seq) return text;
  return seq.map((c) => chordParts(c, os, layout).join(os === 'mac' ? '' : '+')).join(' ');
}

