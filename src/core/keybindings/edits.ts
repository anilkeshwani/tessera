import type { KeybindingRule, ResolvedBinding } from './engine';
import { sequenceToPortable, type OS } from './keys';

/**
 * Edits to the user rule list behind the shortcut editor. A user rule is edited in place; a
 * default or preset binding is replaced by a `-command` rule plus a new user rule, as VS Code does.
 */

const portable = (b: ResolvedBinding, os: OS) => sequenceToPortable(b.key, os);
const withWhen = (when: string | undefined) => (when ? { when } : {});

function removal(b: ResolvedBinding, os: OS): KeybindingRule {
  return { key: portable(b, os), command: `-${b.command}`, ...withWhen(b.when) };
}

export function addBinding(rules: KeybindingRule[], command: string, key: string, when?: string): KeybindingRule[] {
  return [...rules, { key, command, ...withWhen(when?.trim() || undefined) }];
}

export function removeBinding(rules: KeybindingRule[], b: ResolvedBinding, os: OS): KeybindingRule[] {
  if (b.source === 'user') return rules.filter((_, i) => i !== b.ruleIndex);
  return [...rules, removal(b, os)];
}

export function changeBindingKey(rules: KeybindingRule[], b: ResolvedBinding, key: string, os: OS): KeybindingRule[] {
  if (b.source === 'user') return rules.map((r, i) => (i === b.ruleIndex ? { ...r, key, mac: undefined, win: undefined, linux: undefined } : r)).map(clean);
  return [...rules, removal(b, os), { key, command: b.command, ...withWhen(b.when) }];
}

export function changeBindingWhen(rules: KeybindingRule[], b: ResolvedBinding, when: string, os: OS): KeybindingRule[] {
  const w = when.trim() || undefined;
  if (b.source === 'user') return rules.map((r, i) => (i === b.ruleIndex ? clean({ ...r, when: w }) : r));
  return [...rules, removal(b, os), { key: portable(b, os), command: b.command, ...withWhen(w) }];
}

/** Drops every user rule for a command, so it falls back to its default or preset keys. */
export function resetCommand(rules: KeybindingRule[], command: string): KeybindingRule[] {
  return rules.filter((r) => r.command !== command && r.command !== `-${command}`);
}

/** Removes the other bindings on a key so a new binding can take it ("Replace" in the recorder). */
export function removeBindings(rules: KeybindingRule[], others: ResolvedBinding[], os: OS): KeybindingRule[] {
  const userIdx = new Set(others.filter((o) => o.source === 'user').map((o) => o.ruleIndex));
  const kept = rules.filter((_, i) => !userIdx.has(i));
  return [...kept, ...others.filter((o) => o.source !== 'user').map((o) => removal(o, os))];
}

function clean(r: KeybindingRule): KeybindingRule {
  const out: KeybindingRule = { command: r.command };
  for (const f of ['key', 'mac', 'win', 'linux', 'when', 'args'] as const) if (r[f] !== undefined) (out as unknown as Record<string, unknown>)[f] = r[f];
  return out;
}

/** Keys macOS keeps for itself; the recorder refuses them there. */
export const MAC_RESERVED: Record<string, string> = {
  'meta+tab': 'switches apps', 'shift+meta+tab': 'switches apps', 'meta+`': 'switches windows', 'meta+h': 'hides the app',
  'alt+meta+h': 'hides other apps', 'meta+m': 'minimizes the window', 'meta+q': 'quits the app', 'meta+space': 'opens Spotlight',
  'ctrl+space': 'switches the input source', 'alt+meta+space': 'opens a Finder search', 'alt+meta+escape': 'opens Force Quit',
  'shift+meta+3': 'takes a screenshot', 'shift+meta+4': 'takes a screenshot', 'shift+meta+5': 'opens the screenshot tools',
};
