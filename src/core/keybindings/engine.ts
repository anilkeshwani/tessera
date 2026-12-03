import { normalizeSequence, type OS } from './keys';
import { evaluateWhen, parseWhen, whenKeys, type ContextGetter, type WhenExpr } from './when';

/**
 * One keybinding rule, as in `.tessera/keybindings.json` and the default table.
 * `key` uses "mod" for Cmd on macOS and Ctrl elsewhere; `mac`, `win` and `linux` replace it on
 * that platform (Linux falls back to `win`). A `command` starting with "-" removes earlier
 * bindings of that command (only those on `key`, and with the same `when`, when given).
 * An empty `command` disables the key.
 */
export interface KeybindingRule {
  key?: string;
  mac?: string;
  win?: string;
  linux?: string;
  command: string;
  when?: string;
  args?: unknown;
}

export type BindingSource = 'default' | 'preset' | 'extension' | 'user';

export interface ResolvedBinding {
  /** Canonical sequence: "meta+k meta+s". */
  key: string;
  chords: string[];
  command: string;
  when?: string;
  whenExpr?: WhenExpr;
  args?: unknown;
  source: BindingSource;
  /** Index of the rule in its layer, for editing user rules. */
  ruleIndex: number;
}

export interface RuleIssue {
  source: BindingSource;
  index: number;
  message: string;
}

export interface RuleLayer {
  source: BindingSource;
  rules: readonly KeybindingRule[];
}

export function ruleKeyFor(rule: KeybindingRule, os: OS): string | undefined {
  if (os === 'mac') return rule.mac ?? rule.key;
  if (os === 'windows') return rule.win ?? rule.key;
  return rule.linux ?? rule.win ?? rule.key;
}

const whenCache = new Map<string, WhenExpr | Error>();
function compileWhen(src: string): WhenExpr {
  let c = whenCache.get(src);
  if (!c) {
    try {
      c = parseWhen(src);
    } catch (err) {
      c = err as Error;
    }
    if (whenCache.size > 2000) whenCache.clear();
    whenCache.set(src, c);
  }
  if (c instanceof Error) throw c;
  return c;
}

/**
 * Applies rule layers in order (defaults, preset, extension, user). Later rules are appended, so
 * at dispatch the last matching binding wins. Invalid rules are skipped and reported.
 */
export function resolveRules(layers: readonly RuleLayer[], os: OS): { bindings: ResolvedBinding[]; issues: RuleIssue[] } {
  let out: ResolvedBinding[] = [];
  const issues: RuleIssue[] = [];
  for (const layer of layers) {
    layer.rules.forEach((rule, index) => {
      const issue = (message: string) => issues.push({ source: layer.source, index, message });
      if (!rule || typeof rule !== 'object') return issue('A rule must be an object with "key" and "command"');
      if (typeof rule.command !== 'string') return issue('"command" must be a string');
      if (rule.when !== undefined && typeof rule.when !== 'string') return issue('"when" must be a string');
      let whenExpr: WhenExpr | undefined;
      const when = rule.when?.trim() || undefined;
      if (when) {
        try {
          whenExpr = compileWhen(when);
        } catch (err) {
          return issue(`"when" does not parse: ${(err as Error).message}`);
        }
      }
      const rawKey = ruleKeyFor(rule, os);
      let key: string | null = null;
      if (rawKey !== undefined) {
        if (typeof rawKey !== 'string') return issue('"key" must be a string');
        key = normalizeSequence(rawKey, os);
        if (!key) return issue(`"${rawKey}" is not a key combination Tessera understands`);
      }
      // A platform-specific rule with no key for this platform does not apply here.
      const otherPlatformOnly = key === null && rule.key === undefined && !!(rule.mac || rule.win || rule.linux);
      if (otherPlatformOnly) return;
      if (rule.command.startsWith('-')) {
        const id = rule.command.slice(1);
        out = out.filter((b) => !(b.command === id && (key === null || b.key === key) && (!when || b.when === when)));
        return;
      }
      if (key === null) return issue('"key" is missing');
      out.push({ key, chords: key.split(' '), command: rule.command, when, whenExpr, args: rule.args, source: layer.source, ruleIndex: index });
    });
  }
  return { bindings: out, issues };
}

export function bindingApplies(b: ResolvedBinding, get: ContextGetter): boolean {
  return !b.whenExpr || evaluateWhen(b.whenExpr, get);
}

/** Constant context keys for conflict checks on this platform. */
export function platformContext(os: OS): Record<string, boolean> {
  return { isMac: os === 'mac', isWindows: os === 'windows', isLinux: os === 'linux' };
}

/** Bindings grouped by first chord, for fast lookup at dispatch. */
export function indexByFirstChord(bindings: readonly ResolvedBinding[]): Map<string, ResolvedBinding[]> {
  const m = new Map<string, ResolvedBinding[]>();
  for (const b of bindings) {
    const list = m.get(b.chords[0]);
    if (list) list.push(b);
    else m.set(b.chords[0], [b]);
  }
  return m;
}

/** Whether a binding's clause mentions a context key, without evaluating it. */
export function mentions(b: ResolvedBinding, key: string): boolean {
  return !!b.whenExpr && whenKeys(b.whenExpr).has(key);
}

export type DispatchResult =
  | { kind: 'none' }
  | { kind: 'pending'; prefix: string }
  | { kind: 'run'; bindings: ResolvedBinding[] }
  | { kind: 'disabled' }
  | { kind: 'unmatched-chord'; sequence: string };

/**
 * Decides what a keystroke does. `pending` is the first chord of an unfinished sequence.
 * Matches are returned last-defined first, so the caller tries the rule that wins first and
 * falls back to earlier ones only when a command declines to run.
 */
export function dispatch(index: Map<string, ResolvedBinding[]>, chord: string, pending: string | null, get: ContextGetter, eligible: (b: ResolvedBinding) => boolean = () => true): DispatchResult {
  if (pending) {
    const seq = `${pending} ${chord}`;
    const matches = (index.get(pending) ?? []).filter((b) => b.key === seq && eligible(b) && bindingApplies(b, get)).reverse();
    if (!matches.length) return { kind: 'unmatched-chord', sequence: seq };
    if (!matches[0].command) return { kind: 'disabled' };
    return { kind: 'run', bindings: matches.filter((b) => b.command) };
  }
  const list = index.get(chord);
  if (!list) return { kind: 'none' };
  const live = list.filter((b) => eligible(b) && bindingApplies(b, get));
  // A key that starts a two-step chord waits for the second step, as in VS Code.
  if (live.some((b) => b.chords.length > 1 && b.command)) return { kind: 'pending', prefix: chord };
  const single = live.filter((b) => b.chords.length === 1).reverse();
  if (!single.length) return { kind: 'none' };
  if (!single[0].command) return { kind: 'disabled' };
  return { kind: 'run', bindings: single.filter((b) => b.command) };
}
