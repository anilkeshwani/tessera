/**
 * Labels of the built-in settings, by tab, for the palette's Settings scope. Tabs registered by
 * features and plugins are listed by their titles from the workspace, so only the built-in rows
 * need names here. `tests/unit/palette_settings_index.test.ts` fails when a label here no longer
 * appears in the tab sources.
 */
export interface SettingEntry {
  tab: string;
  /** Exact text of the row's name in the settings window. */
  label: string;
  /** Extra search words, such as the names a skin gives the row. */
  keywords?: string;
  /** CSS selector for an element inside the row, for rows a skin relabels. The jump finds the row through it. */
  anchor?: string;
}

const rows = (tab: string, labels: string[]): SettingEntry[] => labels.map((label) => ({ tab, label }));

const ACCENT: SettingEntry = { tab: 'appearance', label: 'Accent color', keywords: 'ink signal glaze accent', anchor: '[data-accent-row]' };

export const BUILTIN_SETTINGS: SettingEntry[] = [
  ...rows('general', ['Show ribbon', 'Show tab title bar', 'Show status bar', 'Zoom', 'Empty workspace']),
  ...rows('editor', [
    'Default editing mode', 'Properties in documents', 'Date format', 'Date and time format', 'Show relative dates', 'Spellcheck', 'Strict line breaks', 'Vim key bindings', 'Line numbers', 'Indentation guides',
    'Backlinks in document', 'Edit embedded notes in place', 'Fold headings', 'Fold indented lines', 'Auto-pair brackets', 'Auto-pair Markdown syntax',
    'Smart lists', 'Indent with tabs', 'Tab size',
  ]),
  { tab: 'editor', label: 'Detect language of untagged code blocks', keywords: 'syntax highlighting python code language' },
  ...rows('files', [
    'Default location for new notes', 'Folder for new notes', 'Use [[Wikilinks]]', 'New link format', 'Update links when files move', 'Open links in',
    'Open files from the explorer in', 'Reuse a tab that already shows the note', 'Show all file extensions', 'Sticky folders', 'New items in manual order',
    'Excluded files', 'Attachment location', 'Attachment folder', 'Attachment name pattern', 'Rename dropped files', 'Attachments follow their note', 'Keep attachments', 'Confirm before deleting', 'Deleted files',
  ]),
  ...rows('appearance', [
    'Base color scheme', 'Font size', 'Line height', 'Readable line length', 'Show inline title', 'Interface font', 'Text font',
    'Monospace font', 'Font ligatures',
  ]),
  ACCENT,
  ...rows('hotkeys', ['Keyboard shortcuts', 'Keymap', 'Custom rules']),
];
