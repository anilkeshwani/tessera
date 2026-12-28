import type { KeybindingRule } from './engine';

/**
 * The default keymap: VS Code-style keys on macOS, Windows and Linux (docs/KEYBOARD_SHORTCUTS.md).
 * This table is the only source of default keys for built-in commands; `hotkeys` declared on a
 * command registration apply only to commands this table does not know (plugins).
 * `key` applies everywhere unless `mac`, `win` or `linux` replaces it; "mod" is Cmd on macOS
 * and Ctrl elsewhere.
 */

const ED = 'editorTextFocus';
const MD = "activeViewType == 'markdown'";
const PANEL = 'searchPanelFocus';
const CV = 'canvasFocus';
const DG = 'diagramFocus';
const TM = 'terminalFocus';

const r = (command: string, key: string | { mac?: string; win?: string; linux?: string; key?: string }, when?: string): KeybindingRule => {
  if (typeof key === 'string' && key.startsWith('mod+k ')) when = `${when ? `(${when}) && ` : ''}!visualEditorTextFocus && !${TM}`;
  return typeof key === 'string' ? { key, command, ...(when ? { when } : {}) } : { ...key, command, ...(when ? { when } : {}) };
};

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

export const DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  // General
  r('command-palette:open', 'mod+shift+p'),
  r('command-palette:open', 'f1'),
  r('app:open-settings', 'mod+,'),
  r('app:open-hotkeys', 'mod+k mod+s'),
  r('theme:toggle', 'mod+k mod+t'),
  r('sync:now', 'mod+k s'),

  // Navigation
  r('switcher:open', 'mod+o'),
  r('switcher:open', 'mod+p'),
  r('editor:go-to-heading', 'mod+shift+o', MD),
  r('editor:go-to-line', 'ctrl+g', `${MD} && !${CV} && !${DG}`),
  r('app:go-back', { mac: 'ctrl+-', win: 'alt+left', linux: 'ctrl+alt+-' }),
  r('app:go-forward', { mac: 'ctrl+shift+-', win: 'alt+right', linux: 'ctrl+shift+-' }),
  r('editor:follow-link', 'f12', ED),
  r('editor:follow-link-new-tab', 'mod+alt+enter', ED),
  r('editor:follow-link-split', 'mod+k f12', ED),

  // Tabs and panes
  r('workspace:new-tab', 'mod+t'),
  r('workspace:close', 'mod+w', `!${TM}`),
  r('workspace:close-others', 'mod+alt+t'),
  r('workspace:close-all', 'mod+k mod+w'),
  r('workspace:close-group', 'mod+k w'),
  r('workspace:undo-close-pane', 'mod+shift+t'),
  r('workspace:next-tab', 'ctrl+tab'),
  r('workspace:next-tab', { mac: 'meta+alt+right', win: 'ctrl+pagedown' }),
  r('workspace:previous-tab', 'ctrl+shift+tab'),
  r('workspace:previous-tab', { mac: 'meta+alt+left', win: 'ctrl+pageup' }),
  ...range(8).map((n) => r(`workspace:goto-tab-${n}`, { mac: `ctrl+${n}`, win: `alt+${n}` })),
  r('workspace:goto-last-tab', { mac: 'ctrl+9', win: 'alt+9' }),
  ...range(3).map((n) => r(`workspace:focus-group-${n}`, `mod+${n}`)),
  r('workspace:split-right', 'mod+\\'),
  r('workspace:split-down', 'mod+k mod+\\'),
  r('workspace:focus-left', 'mod+k mod+left'),
  r('workspace:focus-right', 'mod+k mod+right'),
  r('workspace:focus-up', 'mod+k mod+up'),
  r('workspace:focus-down', 'mod+k mod+down'),
  r('workspace:move-tab-next-group', { mac: 'ctrl+meta+right', win: 'ctrl+alt+right' }),
  r('workspace:move-tab-previous-group', { mac: 'ctrl+meta+left', win: 'ctrl+alt+left' }),
  r('workspace:toggle-pin', 'mod+k shift+enter'),

  // Sidebars and panes
  r('app:toggle-left-sidebar', 'mod+b', `!${ED}`),
  r('app:toggle-left-sidebar', 'mod+k mod+b'),
  r('app:toggle-right-sidebar', 'mod+alt+b'),
  r('backlinks:open', 'mod+shift+b'),
  r('terminal:toggle', 'ctrl+`'),
  r('terminal:clear', { mac: 'meta+k' }, TM),
  r('terminal:kill', { mac: 'meta+w' }, TM),

  // File explorer
  r('file-explorer:open', 'mod+shift+e'),
  r('file-explorer:reveal-active-file', 'mod+k e'),
  r('app:new-note', 'mod+n'),
  r('app:rename-file', 'f2', '!explorerFocus'),
  r('app:copy-path', 'mod+k p'),
  r('app:reveal-in-finder', 'mod+k r'),

  // Editor: editing
  r('editor:toggle-reading', 'mod+shift+v', MD),
  r('editor:toggle-reading-side', 'mod+k v', MD),
  r('editor:toggle-source', 'mod+k m', MD),
  r('editor:toggle-comment', 'mod+/', ED),
  r('editor:indent', 'mod+]', ED),
  r('editor:outdent', 'mod+[', ED),
  r('editor:move-line-up', 'alt+up', ED),
  r('editor:move-line-down', 'alt+down', ED),
  r('editor:duplicate-line', { key: 'shift+alt+down', linux: 'ctrl+shift+alt+down' }, ED),
  r('editor:copy-line-up', { key: 'shift+alt+up', linux: 'ctrl+shift+alt+up' }, ED),
  r('editor:delete-line', 'mod+shift+k', ED),
  r('editor:insert-line-below', 'mod+enter', ED),
  r('editor:insert-line-above', 'mod+shift+enter', ED),
  r('editor:fold', { mac: 'meta+alt+[', win: 'ctrl+shift+[' }, ED),
  r('editor:unfold', { mac: 'meta+alt+]', win: 'ctrl+shift+]' }, ED),
  r('editor:toggle-fold', 'mod+k mod+l', ED),
  r('editor:fold-all', 'mod+k mod+0', ED),
  r('editor:unfold-all', 'mod+k mod+j', ED),
  r('editor:add-property', 'mod+;', MD),
  r('editor:toggle-properties', 'mod+k i', MD),
  r('editor:paste-plain', 'mod+alt+shift+v', ED),

  // Editor: formatting
  r('editor:toggle-bold', 'mod+b', ED),
  r('editor:toggle-italic', 'mod+i', ED),
  r('editor:toggle-strikethrough', 'mod+shift+x', ED),
  r('editor:toggle-highlight', 'mod+shift+h', ED),
  r('editor:toggle-code', 'mod+e', ED),
  r('editor:toggle-math', 'mod+shift+m', ED),
  r('editor:insert-codeblock', 'mod+shift+c', ED),
  r('editor:insert-link', 'mod+alt+k', ED),
  r('editor:insert-link', 'mod+k', `visualEditorTextFocus && !${TM}`),
  r('editor:insert-wikilink', 'mod+alt+l', ED),
  r('editor:toggle-bullet-list', 'mod+shift+8', ED),
  r('editor:toggle-numbered-list', 'mod+shift+7', ED),
  r('editor:toggle-checklist', 'mod+shift+9', ED),
  r('editor:toggle-checklist-status', 'mod+alt+x', ED),
  ...range(6).map((n) => r(`editor:set-heading-${n}`, `mod+alt+${n}`, ED)),
  r('editor:set-paragraph', 'mod+alt+0', ED),
  r('editor:toggle-blockquote', 'mod+shift+.', ED),

  // Editor: selection and multi-cursor
  r('editor:select-next-occurrence', 'mod+d', ED),
  r('editor:select-all-occurrences', 'mod+shift+l', ED),
  r('editor:select-all-occurrences-word', 'mod+f2', ED),
  r('editor:add-cursor-above', { mac: 'meta+alt+up', win: 'ctrl+alt+up', linux: 'shift+alt+up' }, ED),
  r('editor:add-cursor-below', { mac: 'meta+alt+down', win: 'ctrl+alt+down', linux: 'shift+alt+down' }, ED),
  r('editor:add-cursors-line-ends', 'shift+alt+i', `${ED} && editorHasSelection`),
  r('editor:select-line', 'mod+l', ED),
  r('editor:undo-selection', 'mod+u', ED),
  r('editor:expand-selection', { mac: 'ctrl+shift+meta+right', win: 'shift+alt+right' }, ED),
  r('editor:shrink-selection', { mac: 'ctrl+shift+meta+left', win: 'shift+alt+left' }, ED),
  r('editor:jump-to-bracket', 'mod+shift+\\', ED),

  // Search
  r('global-search:open', 'mod+shift+f'),
  // Cmd+Shift+H, the usual replace-in-files key, is Highlight here (docs/KEYBOARD_SHORTCUTS.md, D6).
  r('global-search:replace', 'mod+alt+shift+f'),
  r('editor:find', 'mod+f', `!${DG}`),
  r('editor:replace', 'mod+alt+f'),
  r('editor:replace', { win: 'ctrl+h' }),
  // Reading view has no CodeMirror ancestor, so `editorFocus` alone would leave these keys dead there.
  r('editor:find-next', { mac: 'meta+g', win: 'f3' }, `editorFocus || (${MD} && !${CV} && !${DG})`),
  r('editor:find-previous', { mac: 'meta+shift+g', win: 'shift+f3' }, `editorFocus || ${MD}`),
  r('editor:find-toggle-case', { mac: 'meta+alt+c', win: 'alt+c' }, PANEL),
  r('editor:find-toggle-regex', { mac: 'meta+alt+r', win: 'alt+r' }, PANEL),
  r('editor:find-toggle-word', { mac: 'meta+alt+w', win: 'alt+w' }, PANEL),
  r('editor:find-select-all', 'alt+enter', PANEL),

  // Graph and canvas
  r('graph:open', 'ctrl+shift+g'),
  r('graph:open-local', 'mod+k g'),
  r('canvas:new', 'mod+k c'),

  // Canvas view keys, active only while a canvas (not a card's text) has focus
  r('canvas:undo', 'mod+z', CV),
  r('canvas:redo', 'mod+shift+z', CV),
  r('canvas:redo', 'mod+y', CV),
  r('canvas:select-all', 'mod+a', CV),
  r('canvas:duplicate', 'mod+d', CV),
  r('canvas:group', 'mod+g', CV),
  r('canvas:delete', 'delete', CV),
  r('canvas:delete', 'backspace', CV),
  r('canvas:clear-selection', 'escape', CV),
  r('canvas:zoom-to-fit', 'shift+1', CV),
  r('canvas:zoom-to-selection', 'shift+2', CV),
  r('canvas:zoom-in', '=', CV),
  r('canvas:zoom-in', 'shift+=', CV),
  r('canvas:zoom-out', '-', CV),

  // Diagram view keys, active while a diagram (not a label being edited) has focus
  r('diagrams:new', 'mod+k n'),
  r('diagrams:undo', 'mod+z', DG),
  r('diagrams:redo', 'mod+shift+z', DG),
  r('diagrams:redo', 'mod+y', DG),
  r('diagrams:select-all', 'mod+a', DG),
  r('diagrams:duplicate', 'mod+d', DG),
  r('diagrams:group', 'mod+g', DG),
  r('diagrams:ungroup', 'mod+shift+u', DG),
  r('diagrams:delete', 'delete', DG),
  r('diagrams:delete', 'backspace', DG),
  r('diagrams:find', 'mod+f', DG),
  r('diagrams:zoom-in', '=', DG),
  r('diagrams:zoom-out', '-', DG),
  r('diagrams:zoom-to-fit', 'shift+1', DG),
  r('diagrams:zoom-to-selection', 'shift+2', DG),
  r('diagrams:reset-zoom', 'shift+0', DG),
  r('diagrams:select-tool', 'v', DG),
  r('diagrams:hand-tool', 'h', DG),
  r('diagrams:toggle-library', 'mod+shift+k', DG),
  r('diagrams:insert-rectangle', 'r', DG),
  r('diagrams:insert-ellipse', 'o', DG),
  r('diagrams:insert-text', 't', DG),
  r('diagrams:insert-note', 'n', DG),
  r('diagrams:toggle-layers', 'mod+shift+l', DG),
  r('diagrams:toggle-minimap', 'mod+shift+m', DG),
  r('diagrams:copy-style', 'mod+alt+c', DG),
  r('diagrams:paste-style', 'mod+alt+v', DG),
  // Stock draw.io keys where they are free in Tessera; the others move to a nearby key because
  // Tessera's own keys (sidebar, global search, backlinks, file explorer) keep working in diagrams.
  r('diagrams:save-now', 'mod+s', DG),
  r('diagrams:print', 'mod+alt+p', DG),
  r('diagrams:edit-style', 'mod+alt+e', DG),
  r('diagrams:edit-data', 'mod+alt+m', DG),
  r('diagrams:edit-link', 'alt+shift+l', DG),
  r('diagrams:edit-geometry', 'mod+alt+shift+m', DG),
  r('diagrams:bring-forward', 'mod+]', DG),
  r('diagrams:send-backward', 'mod+[', DG),
  r('diagrams:bring-to-front', 'mod+alt+shift+]', DG),
  r('diagrams:send-to-back', 'mod+alt+shift+[', DG),
  r('diagrams:select-vertices', 'mod+shift+i', DG),
  r('diagrams:select-edges', 'mod+alt+shift+e', DG),
  r('diagrams:select-none', 'mod+shift+a', DG),
  r('diagrams:copy-text-style', 'mod+alt+shift+c', DG),
  r('diagrams:paste-text-style', 'mod+alt+shift+v', DG),
  r('diagrams:toggle-bold', 'mod+alt+shift+b', DG),
  r('diagrams:toggle-italic', 'mod+i', DG),
  r('diagrams:toggle-underline', 'mod+u', DG),
  r('diagrams:turn', 'mod+alt+r', DG),
  r('diagrams:lock-unlock', 'mod+l', DG),
  r('diagrams:enter-group', 'mod+shift+end', DG),
  r('diagrams:exit-group', 'mod+shift+home', DG),
  r('diagrams:home-group', 'mod+home', DG),
  r('diagrams:present', 'mod+alt+enter', DG),

  // Notes workflow
  r('daily-notes:open-today', 'mod+k d'),
  r('templates:insert', 'mod+k t', ED),
  r('bookmarks:bookmark-current-file', 'mod+k b'),
  r('read-aloud:toggle', 'mod+k a'),

  // Window
  r('window:zoom-in', 'mod+='),
  r('window:zoom-in', 'mod+shift+='),
  r('window:zoom-out', 'mod+-'),
  r('window:reset-zoom', 'mod+0'),
  r('app:switch-vault', 'mod+k mod+o'),
  r('app:toggle-zen-mode', 'mod+k z'),
];

export { BUILTIN_COMMAND_PREFIXES, isBuiltinCommand } from './builtin';

/** Cheat sheet and shortcut editor sections, in display order. */
export const CATEGORIES = [
  'General', 'Navigation', 'Tabs and panes', 'Sidebars and panes', 'File explorer', 'Editor', 'Search', 'Graph', 'Canvas', 'Diagrams', 'Databases',
  'Notes workflow', 'Window', 'Plugins',
] as const;
export type Category = (typeof CATEGORIES)[number];

const EXACT: Record<string, Category> = {
  'app:open-settings': 'General', 'app:open-hotkeys': 'General', 'app:open-hotkeys-json': 'General',
  'app:print-keyboard-cheat-sheet': 'General', 'app:import-obsidian-hotkeys': 'General', 'app:select-keymap-preset': 'General',
  'app:go-back': 'Navigation', 'app:go-forward': 'Navigation', 'editor:go-to-heading': 'Navigation', 'editor:go-to-line': 'Navigation',
  'home:open': 'Navigation',
  'editor:follow-link': 'Navigation', 'editor:follow-link-new-tab': 'Navigation', 'editor:follow-link-split': 'Navigation',
  'app:toggle-left-sidebar': 'Sidebars and panes', 'app:toggle-right-sidebar': 'Sidebars and panes', 'app:toggle-ribbon': 'Sidebars and panes', 'bookmarks:show': 'Sidebars and panes',
  'editor:find': 'Search', 'editor:replace': 'Search', 'app:switch-vault': 'Window', 'app:toggle-zen-mode': 'Window',
};
const PREFIX: [string, Category][] = [
  ['command-palette:', 'General'], ['theme:', 'General'], ['themes:', 'General'], ['snippets:', 'General'], ['plugins:', 'General'],
  ['obsidian-import:', 'General'], ['sync:', 'General'], ['switcher:', 'Navigation'], ['random-note:', 'Navigation'],
  ['workspace:', 'Tabs and panes'], ['workspaces:', 'Tabs and panes'], ['backlinks:', 'Sidebars and panes'],
  ['outgoing-links:', 'Sidebars and panes'], ['tags-view:', 'Sidebars and panes'], ['outline:', 'Sidebars and panes'],
  ['properties:', 'Sidebars and panes'], ['footnotes:', 'Sidebars and panes'], ['terminal:', 'Sidebars and panes'], ['file-explorer:', 'File explorer'],
  ['editor:find', 'Search'], ['global-search:', 'Search'], ['search:', 'Search'], ['editor:', 'Editor'], ['graph:', 'Graph'],
  ['canvas:', 'Canvas'], ['diagrams:', 'Diagrams'], ['bases:', 'Databases'], ['window:', 'Window'], ['app:', 'File explorer'],
];
const WORKFLOW = ['daily-notes:', 'templates:', 'unique-note:', 'note-composer:', 'bookmarks:', 'file-recovery:', 'slides:', 'audio-recorder:', 'web-viewer:', 'import:', 'export:', 'uri:', 'read-aloud:'];

export function categoryOf(id: string): Category {
  if (EXACT[id]) return EXACT[id];
  if (WORKFLOW.some((p) => id.startsWith(p))) return 'Notes workflow';
  for (const [p, c] of PREFIX) if (id.startsWith(p)) return c;
  return 'Plugins';
}
