import { Emitter } from './events';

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
  /** Default hotkeys. Users can override them in settings. */
  hotkeys?: Hotkey[];
  /** Runs the command. */
  run?: () => void | Promise<void>;
  /**
   * Conditional command. Called with `checking: true` to ask whether the command is available now
   * (return true or false, with no side effects), and with `false` to execute.
   */
  check?: (checking: boolean) => boolean | void;
  /** Hide from the command palette (still bindable). */
  hidden?: boolean;
}

export type CommandEvents = { changed: []; executed: [id: string] };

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
  const key = h.key.length === 1 ? h.key.toUpperCase() : ({ ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↵', ' ': 'Space' } as Record<string, string>)[h.key] ?? h.key;
  if (isApple) {
    const sym: Record<Modifier, string> = { Mod: '⌘', Meta: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' };
    return (['Ctrl', 'Alt', 'Shift', 'Mod', 'Meta'] as Modifier[]).filter((m) => h.modifiers.includes(m)).map((m) => sym[m]).join('') + key;
  }
  return [...(['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift'] as Modifier[]).filter((m) => h.modifiers.includes(m)).map((m) => (m === 'Mod' ? 'Ctrl' : m)), key].join('+');
}

export function eventToHotkeyString(e: KeyboardEvent): string | null {
  if (['Control', 'Meta', 'Alt', 'Shift', 'Dead', 'Unidentified', 'Process'].includes(e.key)) return null;
  const mods: Modifier[] = [];
  const mod = isApple ? e.metaKey : e.ctrlKey;
  if (mod) mods.push('Mod');
  if (isApple && e.ctrlKey) mods.push('Ctrl');
  if (!isApple && e.metaKey) mods.push('Meta');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  // With Alt held, macOS reports composed characters ("π"), so fall back to the physical key.
  let key = e.key;
  if ((e.altKey || key.length !== 1) && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (e.altKey && /^Digit\d$/.test(e.code)) key = e.code.slice(5);
  return hotkeyToString({ modifiers: mods, key });
}

export class CommandRegistry extends Emitter<CommandEvents> {
  private commands = new Map<string, Command>();
  /** User overrides: command id -> hotkey strings. An empty list removes the defaults. */
  private overrides: Record<string, string[]> = {};
  private keymap: Map<string, string[]> | null = null;

  register(cmd: Command): () => void {
    this.commands.set(cmd.id, cmd);
    this.keymap = null;
    this.emit('changed');
    return () => {
      this.commands.delete(cmd.id);
      this.keymap = null;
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

  private canRun(c: Command): boolean {
    if (!c.check) return true;
    try {
      return c.check(true) === true;
    } catch {
      return false;
    }
  }

  execute(id: string): boolean {
    const c = this.commands.get(id);
    if (!c || !this.canRun(c)) return false;
    try {
      if (c.check) c.check(false);
      else void Promise.resolve(c.run?.()).catch((err) => console.error(`command ${id} failed`, err));
    } catch (err) {
      console.error(`command ${id} failed`, err);
    }
    this.emit('executed', id);
    return true;
  }

  setOverrides(overrides: Record<string, string[]>): void {
    this.overrides = overrides;
    this.keymap = null;
    this.emit('changed');
  }

  hotkeysFor(id: string): Hotkey[] {
    const o = this.overrides[id];
    if (o) return o.map(parseHotkey);
    return this.commands.get(id)?.hotkeys ?? [];
  }

  private buildKeymap(): Map<string, string[]> {
    const map = new Map<string, string[]>();
    for (const c of this.commands.values()) {
      for (const h of this.hotkeysFor(c.id)) {
        const k = hotkeyToString(h).toLowerCase();
        const list = map.get(k);
        if (list) list.push(c.id);
        else map.set(k, [c.id]);
      }
    }
    return map;
  }

  /** Command ids bound to the same hotkey as another command. */
  conflicts(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [k, ids] of (this.keymap ??= this.buildKeymap())) if (ids.length > 1) out.set(k, ids);
    return out;
  }

  /** Global keydown handler. Returns true when a command consumed the event. */
  handleKeydown(e: KeyboardEvent): boolean {
    const s = eventToHotkeyString(e);
    if (!s) return false;
    const ids = (this.keymap ??= this.buildKeymap()).get(s.toLowerCase());
    if (!ids) return false;
    for (const id of ids) {
      if (this.execute(id)) {
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
    }
    return false;
  }
}
