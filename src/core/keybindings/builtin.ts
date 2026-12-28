/** Command ids the default table speaks for, bound or not. Registration `hotkeys` are ignored for these. */
export const BUILTIN_COMMAND_PREFIXES = [
  'app:', 'workspace:', 'workspaces:', 'editor:', 'command-palette:', 'switcher:', 'file-explorer:', 'global-search:', 'search:',
  'graph:', 'canvas:', 'bases:', 'theme:', 'themes:', 'snippets:', 'plugins:', 'obsidian-import:', 'sync:', 'window:',
  'backlinks:', 'outgoing-links:', 'tags-view:', 'outline:', 'properties:', 'footnotes:', 'bookmarks:', 'daily-notes:',
  'templates:', 'unique-note:', 'note-composer:', 'file-recovery:', 'slides:', 'audio-recorder:', 'web-viewer:', 'import:',
  'export:', 'uri:', 'random-note:', 'read-aloud:', 'terminal:',
];

export function isBuiltinCommand(id: string): boolean {
  return BUILTIN_COMMAND_PREFIXES.some((p) => id.startsWith(p));
}
