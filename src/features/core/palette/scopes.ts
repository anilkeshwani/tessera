/** Scopes of the combined command palette and quick switcher, and the rules for moving between them. */

export type ScopeId = 'commands' | 'notes' | 'headings' | 'tags' | 'settings';

export interface ScopeDef {
  id: ScopeId;
  label: string;
  /** A first character that switches to this scope. */
  prefix: string;
  /** Input placeholder; it doubles as the input's accessible name. */
  placeholder: string;
  icon: string;
}

export const SCOPES: readonly ScopeDef[] = [
  { id: 'commands', label: 'Commands', prefix: '>', placeholder: 'Type a command...', icon: 'command' },
  { id: 'notes', label: 'Notes', prefix: '/', placeholder: 'Find or create a note...', icon: 'file-search' },
  { id: 'headings', label: 'Headings', prefix: '#', placeholder: 'Jump to a heading...', icon: 'heading' },
  { id: 'tags', label: 'Tags', prefix: '@', placeholder: 'Find a tag...', icon: 'hash' },
  { id: 'settings', label: 'Settings', prefix: ',', placeholder: 'Find a setting...', icon: 'settings' },
];

export const scopeDef = (id: ScopeId): ScopeDef => SCOPES.find((s) => s.id === id)!;

export interface ScopedInput {
  scope: ScopeId;
  /** The input text without a prefix that switched the scope. */
  query: string;
  switched: boolean;
}

/**
 * A prefix switches scope only as the first character and only when it names another scope, so
 * `/` typed in Notes stays part of a folder path.
 */
export function parseScopedInput(raw: string, current: ScopeId): ScopedInput {
  const first = raw.charAt(0);
  const target = first ? SCOPES.find((s) => s.prefix === first) : undefined;
  if (target && target.id !== current) return { scope: target.id, query: raw.slice(1), switched: true };
  return { scope: current, query: raw, switched: false };
}

/** The scope after `current` in tab order, wrapping around; `step` -1 goes backward. */
export function cycleScope(current: ScopeId, step: 1 | -1 = 1): ScopeId {
  const i = SCOPES.findIndex((s) => s.id === current);
  return SCOPES[(i + step + SCOPES.length) % SCOPES.length].id;
}

/** Backspace on an empty query leaves a scope the user moved into and returns to the one the palette opened in. */
export function scopeAfterBackspace(current: ScopeId, base: ScopeId, query: string): ScopeId | null {
  return query === '' && current !== base ? base : null;
}
