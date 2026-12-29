import { Emitter } from './events';
import { createContext, isEditableElement } from './keybindings/context';
import { isBuiltinCommand } from './keybindings/builtin';
import {
  dispatch, indexByFirstChord, mentions, resolveRules, bindingApplies,
  type KeybindingRule, type ResolvedBinding, type RuleIssue, type RuleLayer,
} from './keybindings/engine';
import { chordToString, detectOS, eventToChord, parseSequence, sequenceLabel, type Chord, type LayoutMap, type OS } from './keybindings/keys';
import type { ContextGetter } from './keybindings/when';

export type { KeybindingRule, ResolvedBinding, RuleIssue } from './keybindings/engine';

export type Modifier = 'Mod' | 'Ctrl' | 'Meta' | 'Alt' | 'Shift';

/** `Mod` is Cmd on Apple platforms and Ctrl elsewhere. `key` is a KeyboardEvent.key value, case-insensitive. */
export interface Hotkey {
  modifiers: Modifier[];
  key: string;
}

export interface Command {
  /** Stable id, namespaced: "editor:toggle-bold", "daily-notes:open-today". */
  id: string;
  name: string;
  /** Lucide icon name. */
  icon?: string;
  /**
   * Default hotkeys for plugin commands. Built-in commands take their keys from the default
   * keymap (`src/core/keybindings/defaults.ts`), which ignores this field for them.
   */
  hotkeys?: Hotkey[];
  /** Runs the command. `args` comes from the keybinding rule that triggered it, if any. */
  run?: (args?: unknown) => void | Promise<void>;
  /**
   * Conditional command. Called with `checking: true` to ask whether the command is available now
   * (return true or false, with no side effects), and with `false` to execute.
   */
  check?: (checking: boolean, args?: unknown) => boolean | void;
  /** Hide from the command palette (still bindable). */
  hidden?: boolean;
  /** When run from a key, leave the keystroke's default action alone (plain paste relies on the native paste). */
  allowDefault?: boolean;
}

export interface ChordState {
  /** Canonical first step, "meta+k". */
  prefix: string | null;
  /** Shown in the status bar. */
  message: string;
  failed?: boolean;
}

export type CommandEvents = { changed: []; executed: [id: string]; keymap: []; chord: [state: ChordState | null] };

export type KeyCaptureHandler = (e: KeyboardEvent) => void;

const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function hotkeyToString(h: Hotkey): string {
  const order: Modifier[] = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift'];
  const mods = order.filter((m) => h.modifiers.includes(m));
  return [...mods, h.key.length === 1 ? h.key.toUpperCase() : h.key].join('+');
}

export function parseHotkey(s: string): Hotkey {
  const parts = s.split('+');
  const key = parts.pop() || '+';
  return { modifiers: parts as Modifier[], key };
}

/** Human-readable label: "⌘⇧P" on Apple platforms, "Ctrl+Shift+P" elsewhere. */
export function hotkeyLabel(h: Hotkey): string {
  const os: OS = isApple ? 'mac' : 'windows';
  return sequenceLabel(hotkeyToString(h), os);
}

/** The pressed key as a legacy hotkey string ("Mod+Shift+P"). Punctuation and digits come from the physical key. */
export function eventToHotkeyString(e: KeyboardEvent): string | null {
  const c = eventToChord(e);
  return c ? chordToHotkey(c, isApple ? 'mac' : 'windows') : null;
}

function chordToHotkey(c: Chord, os: OS): string {
  const mods: Modifier[] = [];
  if (os === 'mac' ? c.meta : c.ctrl) mods.push('Mod');
  if (os === 'mac' && c.ctrl) mods.push('Ctrl');
  if (os !== 'mac' && c.meta) mods.push('Meta');
  if (c.alt) mods.push('Alt');
  if (c.shift) mods.push('Shift');
  const names: Record<string, string> = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', enter: 'Enter', escape: 'Escape', tab: 'Tab', space: ' ', backspace: 'Backspace', delete: 'Delete', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End' };
  const key = names[c.key] ?? (/^f\d+$/.test(c.key) ? c.key.toUpperCase() : c.key);
  return hotkeyToString({ modifiers: mods, key });
}

/** How long a chord's first step waits for the second. */
export const CHORD_TIMEOUT_MS = 5000;

export class CommandRegistry extends Emitter<CommandEvents> {
  private commands = new Map<string, Command>();
  readonly os: OS;
  private defaults: readonly KeybindingRule[];
  private preset: readonly KeybindingRule[] = [];
  private user: readonly KeybindingRule[] = [];
  private extensionRules: KeybindingRule[] | null = null;
  private resolvedCache: { bindings: ResolvedBinding[]; issues: RuleIssue[]; index: Map<string, ResolvedBinding[]> } | null = null;
  private fileProblems: string[] = [];
  private fileError: string | null = null;
  private contextProvider: ((target: Element | null) => ContextGetter) | null = null;
  private capture: KeyCaptureHandler | null = null;
  private pending: string | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private failTimer: ReturnType<typeof setTimeout> | undefined;
  private persist: ((rules: KeybindingRule[]) => Promise<void>) | null = null;
  private layout: LayoutMap = null;
  /** Name of the active preset, for the shortcut editor. */
  presetName = 'tessera';

  constructor(opts: { os?: OS; defaults?: readonly KeybindingRule[] } = {}) {
    super();
    this.os = opts.os ?? detectOS();
    this.defaults = opts.defaults ?? [];
    const kb = typeof navigator !== 'undefined' ? (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } }).keyboard : undefined;
    kb?.getLayoutMap?.().then(
      (m) => {
        this.layout = m;
        this.emit('keymap');
      },
      () => {},
    );
  }

  register(cmd: Command): () => void {
    this.commands.set(cmd.id, cmd);
    if (cmd.hotkeys?.length && !isBuiltinCommand(cmd.id)) this.invalidate();
    this.emit('changed');
    return () => {
      this.commands.delete(cmd.id);
      if (cmd.hotkeys?.length && !isBuiltinCommand(cmd.id)) this.invalidate();
      this.emit('changed');
    };
  }

  get(id: string): Command | undefined {
    return this.commands.get(id);
  }

  list(): Command[] {
    return [...this.commands.values()];
  }

  /** Commands that can run right now, for the palette. */
  available(): Command[] {
    return this.list().filter((c) => !c.hidden && this.canRun(c));
  }

  private canRun(c: Command, args?: unknown): boolean {
    if (!c.check) return true;
    try {
      return c.check(true, args) === true;
    } catch {
      return false;
    }
  }

  execute(id: string, args?: unknown): boolean {
    const c = this.commands.get(id);
    if (!c || !this.canRun(c, args)) return false;
    try {
      if (c.check) c.check(false, args);
      else void Promise.resolve(c.run?.(args)).catch((err) => console.error(`command ${id} failed`, err));
    } catch (err) {
      console.error(`command ${id} failed`, err);
    }
    this.emit('executed', id);
    return true;
  }

  // Keybinding layers

  private invalidate(): void {
    this.resolvedCache = null;
    this.extensionRules = null;
    this.emit('keymap');
    this.emit('changed');
  }

  private extensions(): KeybindingRule[] {
    if (this.extensionRules) return this.extensionRules;
    const out: KeybindingRule[] = [];
    for (const c of this.commands.values()) {
      if (!c.hotkeys?.length || isBuiltinCommand(c.id)) continue;
      for (const h of c.hotkeys) out.push({ key: hotkeyToString(h), command: c.id });
    }
    return (this.extensionRules = out);
  }

  private resolve() {
    if (this.resolvedCache) return this.resolvedCache;
    const layers: RuleLayer[] = [
      { source: 'default', rules: this.defaults },
      { source: 'preset', rules: this.preset },
      { source: 'extension', rules: this.extensions() },
      { source: 'user', rules: this.user },
    ];
    const { bindings, issues } = resolveRules(layers, this.os);
    this.resolvedCache = { bindings, issues, index: indexByFirstChord(bindings) };
    return this.resolvedCache;
  }

  /** Replaces the default layer. Bootstrap sets the table from `keybindings/defaults.ts`. */
  setDefaults(rules: readonly KeybindingRule[]): void {
    this.defaults = rules;
    this.invalidate();
  }

  setPreset(rules: readonly KeybindingRule[], name = 'tessera'): void {
    this.preset = rules;
    this.presetName = name;
    this.invalidate();
  }

  defaultRules(): readonly KeybindingRule[] {
    return this.defaults;
  }

  presetRules(): readonly KeybindingRule[] {
    return this.preset;
  }

  /** User rules from `.tessera/keybindings.json`, in file order. */
  userRules(): KeybindingRule[] {
    return this.user.map((r) => ({ ...r }));
  }

  /** Replaces the user rules without saving (used when the file changes on disk). `problems` are file-level messages. */
  setUserRules(rules: readonly KeybindingRule[], problems: string[] = []): void {
    this.user = rules;
    this.fileProblems = problems;
    this.fileError = null;
    this.invalidate();
  }

  /** Records that the keybindings file does not parse. The last good rules stay in effect. */
  setFileError(error: string | null): void {
    this.fileError = error;
    this.emit('keymap');
  }

  /** Where `updateUserRules` saves. Set by the shell to write `.tessera/keybindings.json`. */
  setPersister(fn: ((rules: KeybindingRule[]) => Promise<void>) | null): void {
    this.persist = fn;
  }

  /** Changes the user rules and saves them. */
  async updateUserRules(fn: (rules: KeybindingRule[]) => KeybindingRule[]): Promise<void> {
    const next = fn(this.userRules());
    this.setUserRules(next, []);
    await this.persist?.(next);
  }

  /** Every effective binding, defaults first, in resolution order. */
  resolved(): readonly ResolvedBinding[] {
    return this.resolve().bindings;
  }

  /** Invalid rules and file problems, for the shortcut editor. */
  issues(): { rules: RuleIssue[]; file: string[]; error: string | null } {
    return { rules: this.resolve().issues, file: this.fileProblems, error: this.fileError };
  }

  keybindingsFor(id: string): ResolvedBinding[] {
    return this.resolve().bindings.filter((b) => b.command === id);
  }

  /** The binding to show for a command: its first global binding, else its first binding. */
  primaryBinding(id: string): ResolvedBinding | undefined {
    const list = this.keybindingsFor(id);
    return list.find((x) => !x.when) ?? list[0];
  }

  /** Label of a command's primary binding ("⇧⌘P", "⌘K ⌘S"), or undefined when unbound. */
  keyLabel(id: string): string | undefined {
    const b = this.primaryBinding(id);
    return b ? this.label(b.key) : undefined;
  }

  label(sequence: string): string {
    return sequenceLabel(sequence, this.os, this.layout);
  }

  layoutMap(): LayoutMap {
    return this.layout;
  }

  /** Single-step bindings as legacy hotkeys. Prefer `keybindingsFor`, which includes chords and `when`. */
  hotkeysFor(id: string): Hotkey[] {
    const out: Hotkey[] = [];
    for (const b of this.keybindingsFor(id)) {
      if (b.chords.length !== 1) continue;
      const seq = parseSequence(b.key, this.os);
      if (seq) out.push(parseHotkey(chordToHotkey(seq[0], this.os)));
    }
    return out;
  }

  // Dispatch

  /** Supplies context keys for a keystroke's target. Without one, a DOM-only context is used. */
  setContextProvider(fn: ((target: Element | null) => ContextGetter) | null): void {
    this.contextProvider = fn;
  }

  contextFor(target: Element | null): ContextGetter {
    return this.contextProvider?.(target) ?? createContext(this.os, target);
  }

  /**
   * Routes every keydown to `handler` until the returned function is called, before any binding
   * runs. The shortcut editor records keys this way, so recording Cmd+W does not close the tab.
   */
  captureKeys(handler: KeyCaptureHandler): () => void {
    this.capture = handler;
    this.cancelChord();
    return () => {
      if (this.capture === handler) this.capture = null;
    };
  }

  pendingChord(): string | null {
    return this.pending;
  }

  cancelChord(): void {
    if (!this.pending) return;
    this.pending = null;
    clearTimeout(this.pendingTimer);
    this.emit('chord', null);
  }

  private startChord(prefix: string): void {
    this.pending = prefix;
    clearTimeout(this.pendingTimer);
    clearTimeout(this.failTimer);
    this.pendingTimer = setTimeout(() => this.cancelChord(), CHORD_TIMEOUT_MS);
    this.emit('chord', { prefix, message: `(${this.label(prefix)}) was pressed. Waiting for the second key of the chord...` });
  }

  /**
   * True when a binding would take this chord in the current context, so CodeMirror leaves it
   * alone even when the bound command declined to run.
   */
  claimsKey(chord: string, target: Element | null): boolean {
    if (this.pending) return true;
    const list = this.resolve().index.get(chord);
    if (!list) return false;
    const get = this.contextFor(target);
    return list.some((b) => b.command && bindingApplies(b, get));
  }

  /** Global keydown handler. Returns true when a binding consumed the event. */
  handleKeydown(e: KeyboardEvent): boolean {
    if (this.capture) {
      e.preventDefault();
      e.stopPropagation();
      this.capture(e);
      return true;
    }
    const chord = eventToChord(e);
    if (!chord) return false;
    const key = chordToString(chord);
    const target = e.target instanceof Element ? e.target : null;
    const consume = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const { index } = this.resolve();

    if (this.pending) {
      const prefix = this.pending;
      this.pending = null;
      clearTimeout(this.pendingTimer);
      consume();
      if (key === 'escape') {
        this.emit('chord', null);
        return true;
      }
      const get = this.contextFor(target);
      const res = dispatch(index, key, prefix, get);
      if (res.kind === 'run') {
        for (const b of res.bindings) {
          if (this.execute(b.command, b.args)) {
            this.emit('chord', null);
            return true;
          }
        }
      }
      if (res.kind === 'disabled') {
        this.emit('chord', null);
        return true;
      }
      this.emit('chord', { prefix: null, failed: true, message: `The key combination (${this.label(`${prefix} ${key}`)}) is not a command.` });
      clearTimeout(this.failTimer);
      this.failTimer = setTimeout(() => this.emit('chord', null), 2500);
      return true;
    }

    // Plain typing in a text field stays with the field; only modifier chords and F-keys run commands there.
    const editable = isEditableElement(target);
    if (editable && !chord.ctrl && !chord.meta && !chord.alt && !/^f\d+$/.test(chord.key)) return false;
    // AltGr (Ctrl+Alt on Windows layouts) types characters.
    if (editable && e.getModifierState?.('AltGraph')) return false;
    if (!index.has(key)) return false;
    const get = this.contextFor(target);
    const modal = !!get('modalOpen');
    // The shell needs Ctrl, Option and F-keys, and Cmd+K clears it, so only plain Cmd shortcuts leave the terminal.
    // Off macOS, Ctrl+Shift+C and Ctrl+Shift+V are the terminal's own copy and paste.
    const terminalOwn = this.os !== 'mac' && chord.ctrl && chord.shift && (chord.key === 'c' || chord.key === 'v');
    const leaves = chord.meta || (chord.ctrl && chord.key === 'tab') || (this.os !== 'mac' && chord.ctrl && chord.shift && !terminalOwn);
    const eligible = modal
      ? (b: ResolvedBinding) => mentions(b, 'modalOpen')
      : get('terminalFocus')
        ? (b: ResolvedBinding) => b.chords.length === 1 && (leaves || b.command.startsWith('terminal:'))
        : undefined;
    const res = dispatch(index, key, null, get, eligible);
    if (res.kind === 'pending') {
      consume();
      this.startChord(res.prefix);
      return true;
    }
    if (res.kind !== 'run') return false;
    for (const b of res.bindings) {
      if (this.execute(b.command, b.args)) {
        if (!this.commands.get(b.command)?.allowDefault) e.preventDefault();
        e.stopPropagation();
        return true;
      }
    }
    return false;
  }
}
