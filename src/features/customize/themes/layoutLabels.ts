import type { LayoutKey } from '@/core/skin/layout';

/** Names and descriptions of the layout options for the settings and the command palette. */
export const LAYOUT_LABELS: Record<LayoutKey, { name: string; description: string; command?: string }> = {
  ribbon: { name: 'Ribbon', description: "The icon strip at the window's left edge. Hidden moves its actions into the sidebar header.", command: 'toggle ribbon' },
  margin: { name: 'Margin notes', description: 'Sets footnotes, properties and citations in a column beside the text.', command: 'toggle margin notes' },
  searchResults: { name: 'Search results', description: 'Concordance aligns the matched term of every search hit in one column.', command: 'toggle concordance search results' },
  recede: { name: 'Recede while typing', description: 'Fades everything but the page while you type.', command: 'toggle recede while typing' },
  palette: { name: 'Command palette', description: 'Index sets the command palette like a book index, with leaders to the shortcut.', command: 'toggle index command palette' },
  focusTile: { name: 'Focus tile', description: 'Marks the element with keyboard focus with a small square, and the selection of unfocused panes with a hollow one.', command: 'toggle focus tile' },
  statusBar: { name: 'Status bar', description: 'Readout turns the status bar into a band of live figures: cursor, counts, save age and key-to-paint latency.', command: 'toggle status bar readout' },
  keyLegends: { name: 'Key legends', description: "Shows each control's shortcut as a keycap while the Command key is held.", command: 'toggle key legends' },
  rulers: { name: 'Rulers', description: 'Adds a character scale above the note and a heading ruler at its right edge.', command: 'toggle rulers' },
  folderColor: { name: 'Folder colors', description: 'Gives each top-level folder a color that follows its notes into tabs, lists, Git changes and the graph.', command: 'toggle folder colors' },
  graphNodes: { name: 'Graph nodes', description: 'The shape of notes in the graph.', command: 'toggle square graph nodes' },
  graphMosaic: { name: 'Graph mosaic', description: "Adds the graph's web and mosaic toggle, which settles the layout into folder patches." },
  graphRings: { name: 'Graph range rings', description: 'Draws range rings around the current note in the local graph.' },
  diffHunks: { name: 'Diff hunks', description: 'Cards groups diff hunks into cards titled by the nearest Markdown heading.' },
  startScreen: { name: 'Start screen', description: 'The screen shown when no vault is open. Title page sets it like a book, mosaic draws a thumbnail of each vault, and console splits it into a gridded brand half and a column of vaults and actions.' },
  vibrancy: { name: 'Sidebar vibrancy', description: 'Makes the sidebar translucent over the desktop.' },
};

const VALUE_LABELS: Record<string, string> = { 'title-page': 'Title page' };

/** "title-page" -> "Title page", "on" -> "On". */
export function layoutValueLabel(value: string): string {
  return VALUE_LABELS[value] ?? value[0].toUpperCase() + value.slice(1);
}
