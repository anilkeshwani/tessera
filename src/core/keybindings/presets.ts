import type { KeybindingRule } from './engine';
import { DEFAULT_KEYBINDINGS } from './defaults';

export { PRESETS, type KeymapPreset } from './presetInfo';

const ED = 'editorTextFocus';

/** The keys these commands had before the VS Code-style defaults, written as Obsidian writes them. */
const OBSIDIAN_KEYS: [string, string[], string?][] = [
  ['command-palette:open', ['mod+p']],
  ['switcher:open', ['mod+o']],
  ['graph:open', ['mod+g']],
  ['editor:toggle-reading', ['mod+e']],
  ['editor:toggle-code', ['mod+shift+e'], ED],
  ['editor:insert-link', ['mod+k'], ED],
  ['editor:toggle-checklist-status', ['mod+l'], ED],
  ['editor:follow-link', ['alt+enter'], ED],
  ['editor:paste-plain', ['mod+shift+v'], ED],
  ['app:go-back', ['mod+alt+left']],
  ['app:go-forward', ['mod+alt+right']],
  ['app:toggle-left-sidebar', ['mod+shift+[']],
  ['app:toggle-right-sidebar', ['mod+shift+]']],
  ['workspace:split-down', ['mod+shift+\\']],
  ['workspace:next-tab', ['ctrl+tab', 'mod+pagedown']],
  ['workspace:previous-tab', ['ctrl+shift+tab', 'mod+pageup']],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): [string, string[]] => [`workspace:goto-tab-${n}`, [`mod+${n}`]]),
  ['workspace:goto-last-tab', ['mod+9']],
  ...(['left', 'right', 'up', 'down'] as const).map((d): [string, string[]] => [`workspace:focus-${d}`, [`mod+ctrl+${d}`]]),
];

/** Defaults that would collide with a restored Obsidian key, removed by the preset. */
const DROPPED: { command: string; mac?: string; win?: string }[] = [
  { command: 'file-explorer:open' },
  { command: 'app:switch-vault' },
  { command: 'editor:select-line' },
  { command: 'editor:jump-to-bracket' },
  { command: 'workspace:move-tab-next-group' },
  { command: 'workspace:move-tab-previous-group' },
  { command: 'workspace:focus-group-1' },
  { command: 'workspace:focus-group-2' },
  { command: 'workspace:focus-group-3' },
  { command: 'editor:find-next', mac: 'meta+g' },
  { command: 'editor:go-to-line', win: 'ctrl+g' },
  { command: 'editor:fold', win: 'ctrl+shift+[' },
  { command: 'editor:unfold', win: 'ctrl+shift+]' },
];

const startsWithModK = (rule: KeybindingRule) =>
  [rule.key, rule.mac, rule.win, rule.linux].some((k) => !!k && /^mod\+k\s/.test(k.trim().toLowerCase()));

/**
 * The Obsidian preset as rules applied after the defaults: the earlier Tessera keys for the
 * commands that moved, with every `Cmd+K` chord removed so `Cmd+K` can insert a link.
 */
export function obsidianPresetRules(): KeybindingRule[] {
  const out: KeybindingRule[] = [];
  for (const rule of DEFAULT_KEYBINDINGS) {
    if (startsWithModK(rule)) out.push({ key: rule.key, mac: rule.mac, win: rule.win, linux: rule.linux, command: `-${rule.command}`, ...(rule.when ? { when: rule.when } : {}) });
  }
  for (const d of DROPPED) out.push({ ...(d.mac ? { mac: d.mac } : {}), ...(d.win ? { win: d.win } : {}), command: `-${d.command}` });
  for (const [command, keys, when] of OBSIDIAN_KEYS) {
    out.push({ command: `-${command}` });
    for (const key of keys) out.push({ key, command, ...(when ? { when } : {}) });
  }
  return out;
}

export function presetRules(id: string | undefined): KeybindingRule[] {
  return id === 'obsidian' ? obsidianPresetRules() : [];
}
