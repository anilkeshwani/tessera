// Conflict detection for the shortcut editor and the recorder. Kept out of the engine so the
// startup chunk does not carry the satisfiability search.
import { platformContext, type ResolvedBinding } from './engine';
import type { OS } from './keys';
import { evaluateWhen, whenKeys, type WhenExpr } from './when';

function eqValues(e: WhenExpr, out = new Map<string, Set<string>>()): Map<string, Set<string>> {
  if (e.t === 'eq') {
    if (!out.has(e.k)) out.set(e.k, new Set());
    out.get(e.k)!.add(e.v);
  } else if (e.t === 'not') eqValues(e.e, out);
  else if (e.t === 'and' || e.t === 'or') {
    eqValues(e.a, out);
    eqValues(e.b, out);
  }
  return out;
}

/**
 * Where keyboard focus is. At most one of these is true at a time; `editorFocus` is derived
 * (editor text or its find panel).
 */
export const FOCUS_KEYS = ['editorTextFocus', 'searchPanelFocus', 'inputFocus', 'explorerFocus', 'graphFocus', 'canvasFocus', 'basesFocus', 'diagramFocus', 'terminalFocus'] as const;

/**
 * Whether both expressions can be true at once, checked by enumerating every assignment of the
 * context keys they mention. Focus keys are one-hot, `editorFocus` follows from them, and keys in
 * `fixed` (the platform) take their known value. Falls back to true when there are too many keys.
 */
export function canOverlap(a: WhenExpr | undefined, b: WhenExpr | undefined, fixed: Record<string, unknown> = {}): boolean {
  if (!a || !b) {
    const only = a ?? b;
    return only ? satisfiable(only, fixed) : true;
  }
  const both: WhenExpr = { t: 'and', a, b };
  return satisfiable(both, fixed);
}

export function satisfiable(e: WhenExpr, fixed: Record<string, unknown> = {}): boolean {
  const keys = [...whenKeys(e)].filter((k) => !(k in fixed));
  const eqs = eqValues(e);
  const focusSet = new Set<string>(FOCUS_KEYS);
  const bools = keys.filter((k) => !focusSet.has(k) && k !== 'editorFocus' && !eqs.has(k));
  const valued = keys.filter((k) => eqs.has(k) && !focusSet.has(k));
  if (bools.length > 12) return true;
  const focusOptions: (string | null)[] = [null, ...FOCUS_KEYS];
  const valueOptions = valued.map((k) => [...eqs.get(k)!, '\u0000other', '']);
  let combos = focusOptions.length * 2 ** bools.length;
  for (const v of valueOptions) combos *= v.length;
  if (combos > 200_000) return true;
  const ctx: Record<string, unknown> = { ...fixed };
  const get = (k: string) => ctx[k];
  const tryValued = (i: number): boolean => {
    if (i === valued.length) return evaluateWhen(e, get);
    for (const v of valueOptions[i]) {
      ctx[valued[i]] = v === '' ? undefined : v;
      if (tryValued(i + 1)) return true;
    }
    return false;
  };
  for (const focus of focusOptions) {
    for (const k of FOCUS_KEYS) ctx[k] = k === focus;
    ctx.editorFocus = focus === 'editorTextFocus' || focus === 'searchPanelFocus';
    for (let mask = 0; mask < 2 ** bools.length; mask++) {
      bools.forEach((k, i) => (ctx[k] = !!(mask & (1 << i))));
      if (tryValued(0)) return true;
    }
  }
  return false;
}

/** Context keys the shell provides, for validation hints and the editor's autocomplete. */
export const KNOWN_CONTEXT_KEYS = [
  'editorFocus', ...FOCUS_KEYS, 'editorHasSelection', 'modalOpen', 'leftSidebarVisible', 'rightSidebarVisible',
  'activeViewType', 'isMac', 'isWindows', 'isLinux', 'zenMode',
];

/**
 * True when two bindings can fire on the same keystroke: same sequence, or one is a prefix of
 * the other's chord, and their `when` clauses can hold together.
 */
export function bindingsConflict(a: ResolvedBinding, b: ResolvedBinding, os: OS): boolean {
  if (a === b || !a.command || !b.command) return false;
  if (a.command === b.command && a.key === b.key) return false;
  const sameOrPrefix = a.key === b.key || (a.chords.length !== b.chords.length && a.chords[0] === b.chords[0]);
  if (!sameOrPrefix) return false;
  return canOverlap(a.whenExpr, b.whenExpr, platformContext(os));
}

/** Every binding that conflicts with `b`, among `all`. */
export function conflictsWith(b: ResolvedBinding, all: readonly ResolvedBinding[], os: OS): ResolvedBinding[] {
  return all.filter((o) => bindingsConflict(b, o, os));
}
