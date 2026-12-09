/**
 * Settings text for the features that can be turned off, kept out of the startup chunk. Only the
 * Features settings tab reads it. The lazy features also carry the text on the real feature, and
 * `tests/unit/lazy_features_manifest.test.ts` keeps the two equal.
 */
export const FEATURE_DESCRIPTIONS: Record<string, string> = {
  home: 'Open recent notes and bookmarks.',
  attachments: 'Find unused and missing attachments.',
  search: 'Search the vault with operators, regular expressions and property filters.',
  git: 'Stage, commit, push and review changes with the system git.',
  bookmarks: 'Bookmark notes, folders, searches, headings and blocks, and organize them in groups.',
  backlinks: 'See which notes link to the current note, and link plain-text mentions.',
  'outgoing-links': 'Lists the links in the current note, unresolved links and mentions of other notes.',
  'tags-view': 'Browse every tag in the vault, search by tag, and rename, merge, nest or delete tags across notes.',
  outline: 'Shows the headings of the current note and lets you jump to or reorder sections.',
  tasks: 'Lists the tasks in every note by due date, and toggles tasks or sets due dates in place.',
  'properties-view': 'Edit the properties of the current note and manage property names and types across the vault.',
  'footnotes-view': 'Lists the footnotes of the current note and jumps to their references.',
  bases: 'Table, board, gallery and list views over the properties of your notes, saved as .base files or base code blocks.',
  canvas: 'Lay out notes, media and links on an infinite board saved as JSON Canvas.',
  sync: 'Syncs the vault between devices through a private git repository you own (GitHub, GitLab, Gitea or any HTTPS git server).',
  'daily-notes': 'Daily, weekly, monthly, quarterly and yearly notes, with a calendar.',
  templates: 'Inserts snippets of note text from a template folder, with date, time and title variables.',
  'unique-note': 'Creates a note named with a timestamp, for Zettelkasten-style ids.',
  'note-composer': 'Merges notes and splits a selection or a heading section into other notes.',
  'random-note': 'Opens a random note from the vault.',
  'file-recovery': 'Keeps recent snapshots of your notes so you can compare and restore earlier text.',
  workspaces: 'Saves the arrangement of tabs and panes under a name and loads it later.',
  slides: 'Presents a note as full-screen slides separated by --- lines.',
  'audio-recorder': 'Records audio from the microphone and embeds it in the active note.',
  'web-viewer': 'Opens web pages in a tab, with an address bar and a way to save links to notes.',
  'import-export': 'Imports a folder of Markdown files, converts link styles, and exports the vault as a ZIP or a note as HTML.',
  plugins: 'Loads plugins from the vault. Off until the user enables plugins.',
  'obsidian-import': 'Imports documented settings from the .obsidian folder, once.',
  graph: 'Shows notes and the links between them as an interactive graph, globally or around the active note.',
  uri: 'Handles tessera:// and obsidian:// links that open, create or search notes, and copies links to notes.',
};
