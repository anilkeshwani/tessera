import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import type { SelectionInfo } from '../protocol';

/** One menu row: label, command id (without `diagrams:`) and icon. */
type Row = [label: string, id: string, icon: string] | '-';

/** What the More menu needs to know to show checks and disable rows. */
export interface MenuState {
  selection: SelectionInfo;
  /** Whether a toggle is on; undefined for rows that are not toggles. */
  checked(id: string): boolean | undefined;
}

const FILE: Row[] = [
  ['Save now', 'save-now', 'save'], ['Save a copy as…', 'save-copy', 'copy'], ['New from template…', 'new-from-template', 'layout-template'], '-',
  ['Page setup…', 'page-setup', 'settings'], ['Properties…', 'properties', 'info'], '-',
  ['Export…', 'export', 'download'], ['Export again', 'export-again', 'download'], ['Print or save as PDF…', 'print', 'printer'], '-',
  ['Import Visio, Gliffy or Lucidchart file…', 'import-foreign', 'file-up'], ['Edit diagram source', 'edit-source', 'code'],
];
const EDIT: Row[] = [
  ['Select shapes', 'select-vertices', 'square'], ['Select connectors', 'select-edges', 'workflow'], ['Select none', 'select-none', 'x'], '-',
  ['Edit style…', 'edit-style', 'code'], ['Edit data…', 'edit-data', 'file-json'], ['Edit link…', 'edit-link', 'link'],
  ['Edit tooltip…', 'edit-tooltip', 'message-square'], ['Edit geometry…', 'edit-geometry', 'sliders-horizontal'],
  ['Edit connection points…', 'edit-connection-points', 'locate-fixed'], ['Edit shape…', 'edit-shape', 'square-pen'], '-',
  ['Copy as image', 'copy-as-image', 'image'], ['Copy as SVG', 'copy-as-svg', 'file-code'], ['Copy as text', 'copy-as-text', 'clipboard'],
  ['Copy as Mermaid…', 'copy-as-mermaid', 'code'], '-',
  ['Copy size', 'copy-size', 'sliders-horizontal'], ['Paste size', 'paste-size', 'sliders-horizontal'],
  ['Copy data', 'copy-data', 'file-json'], ['Paste data', 'paste-data', 'file-json'],
  ['Copy text style', 'copy-text-style', 'clipboard-copy'], ['Paste text style', 'paste-text-style', 'clipboard-paste'],
  ['Set as default style', 'set-as-default-style', 'wand-2'], ['Clear default style', 'clear-default-style', 'ban'], '-',
  ['Find and replace', 'find', 'search'],
];
const VIEW: Row[] = [
  ['Tool rail', 'toggle-rail', 'panel-left'], ['Page strip', 'toggle-pages', 'panel-bottom'], ['Style panel', 'toggle-style-panel', 'panel-right'],
  ['Layers', 'toggle-layers', 'layers'], ['Tags', 'toggle-tags', 'tags'], ['Mermaid text', 'toggle-text-panel', 'file-text'], ['Minimap', 'toggle-minimap', 'map'], '-',
  ['Grid', 'toggle-grid', 'grid-2x2'], ['Page view', 'toggle-page-view', 'file'], ['Ruler', 'toggle-ruler', 'sliders-horizontal'],
  ['Guides', 'toggle-guides', 'sliders-horizontal'], ['Connection arrows', 'toggle-connection-arrows', 'arrow-right'],
  ['Connection points', 'toggle-connection-points', 'locate-fixed'], ['Tooltips', 'toggle-tooltips', 'message-square'], '-',
  ['Focus mode', 'focus-mode', 'maximize'], ['Present', 'present', 'presentation'], ['Explore', 'explore-mode', 'locate-fixed'], '-',
  ['Custom zoom…', 'custom-zoom', 'search'], ['Fit page', 'fit-page', 'file'], ['Fit page width', 'fit-page-width', 'maximize-2'],
  ['Fit two pages', 'fit-two-pages', 'book-open'], ['Reset view', 'reset-view', 'house'], '-',
  ['Editor settings…', 'editor-settings', 'settings'],
];
const INSERT: Row[] = [
  ['Rectangle', 'insert-rectangle', 'square'], ['Ellipse', 'insert-ellipse', 'circle'], ['Rhombus', 'insert-rhombus', 'square'],
  ['Text', 'insert-text', 'type'], ['Note', 'insert-note', 'message-square'], ['Container', 'insert-container', 'folder'], '-',
  ['Table…', 'insert-table', 'table'], ['Image…', 'insert-image', 'image'], ['Link…', 'insert-link', 'link'],
  ['Template…', 'insert-template', 'layout-template'], ['From Mermaid…', 'insert-mermaid', 'code'],
];
const ARRANGE: Row[] = [
  ['Bring forward', 'bring-forward', 'arrow-up'], ['Send backward', 'send-backward', 'arrow-down'],
  ['Bring to front', 'bring-to-front', 'arrow-up'], ['Send to back', 'send-to-back', 'arrow-down'], '-',
  ['Flip horizontally', 'flip-horizontal', 'repeat'], ['Flip vertically', 'flip-vertical', 'arrow-up-down'], ['Turn', 'turn', 'rotate-cw'],
  ['Rotate connector', 'rotate-edge', 'rotate-cw'], ['Swap shapes', 'swap', 'shuffle'], '-',
  ['Arrange layout…', 'arrange-layout', 'layout-grid'], ['Run last layout', 'run-last-layout', 'play'], ['Balloon tree', 'balloon-tree-layout', 'network'],
  ['Mind map', 'mindmap-layout', 'network'], ['Parallel connectors', 'parallels-layout', 'minus'], ['Edit layout…', 'edit-layout', 'layout-grid'],
  ['Edit outline…', 'edit-outline', 'list-tree'], ['Route around shapes', 'route-around', 'route'], ['Tidy connectors', 'tidy-connectors', 'workflow'], ['Tidy up…', 'tidy-up', 'wand-2'], '-',
  ['Enter group', 'enter-group', 'folder-input'], ['Exit group', 'exit-group', 'log-out'], ['Top level', 'home-group', 'house'],
  ['Remove from group', 'remove-from-group', 'grid-2x2'], ['Collapse or expand', 'collapse-expand', 'fold-vertical'], ['Snap to grid', 'snap-to-grid', 'grid-2x2'],
  ['Clear waypoints', 'clear-waypoints', 'rotate-ccw'], ['Clear anchors', 'clear-anchors', 'ban'], ['Autosize', 'autosize', 'maximize'],
];
const TABLE: Row[] = [
  ['Insert row above', 'table-insert-row-before', 'between-horizontal-start'], ['Insert row below', 'table-insert-row-after', 'between-horizontal-end'],
  ['Delete row', 'table-delete-row', 'trash'], '-',
  ['Insert column left', 'table-insert-column-before', 'arrow-left-to-line'], ['Insert column right', 'table-insert-column-after', 'arrow-right-to-line'],
  ['Delete column', 'table-delete-column', 'trash'], '-',
  ['Merge cells', 'table-merge-cells', 'columns-2'], ['Unmerge cells', 'table-unmerge-cells', 'split-square-horizontal'],
];
const EXTRAS: Row[] = [
  ['Style rules…', 'style-rules', 'wand-2'], ['Page animation…', 'page-animation', 'video'], ['Text outline', 'text-outline', 'type'],
  ['Read-only', 'read-only', 'eye-off'], ['Add selection to scratchpad', 'add-to-scratchpad', 'bookmark-plus'],
  ['New shape library…', 'new-library', 'library'], ['Open shape library…', 'open-library', 'library'],
];

/** Rows that act on a selection, disabled without one. */
const NEEDS_SELECTION = new Set([
  'edit-style', 'edit-data', 'edit-link', 'edit-tooltip', 'edit-geometry', 'edit-connection-points', 'edit-shape', 'copy-size', 'paste-size',
  'copy-data', 'paste-data', 'copy-text-style', 'paste-text-style', 'set-as-default-style', 'bring-forward', 'send-backward', 'bring-to-front',
  'send-to-back', 'flip-horizontal', 'flip-vertical', 'turn', 'swap', 'remove-from-group', 'clear-waypoints', 'clear-anchors', 'autosize',
  'add-to-scratchpad', 'copy-as-text',
]);

/** The More menu: the editor's full command set by area, every row a registered command. */
export function moreMenu(app: App, state: MenuState): MenuItem[] {
  const run = (id: string) => () => void app.commands.execute(`diagrams:${id}`);
  const rows = (list: Row[]): MenuItem[] =>
    list.map((r) => {
      if (r === '-') return { type: 'separator' };
      const [label, id, icon] = r;
      return {
        label,
        icon,
        checked: state.checked(id),
        hotkey: app.commands.keyLabel(`diagrams:${id}`),
        disabled: NEEDS_SELECTION.has(id) && !state.selection.count,
        onClick: run(id),
      };
    });
  const menu: MenuItem[] = [
    { label: 'File', icon: 'file', submenu: rows(FILE) },
    { label: 'Edit', icon: 'pencil', submenu: rows(EDIT) },
    { label: 'View', icon: 'eye', submenu: rows(VIEW) },
    { label: 'Insert', icon: 'plus', submenu: rows(INSERT) },
    { label: 'Arrange', icon: 'layout-grid', submenu: rows(ARRANGE) },
  ];
  if (state.selection.inTable) menu.push({ label: 'Table', icon: 'table', submenu: rows(TABLE) });
  menu.push({ label: 'Extras', icon: 'wrench', submenu: rows(EXTRAS) }, { type: 'separator' });
  menu.push(...rows([['Find and replace', 'find', 'search'], ['Export…', 'export', 'download'], ['Print or save as PDF…', 'print', 'printer']]));
  return menu;
}

/** Every command id the menu names, for the test that each one is registered. */
export const MENU_COMMAND_IDS = [FILE, EDIT, VIEW, INSERT, ARRANGE, TABLE, EXTRAS].flat().flatMap((r) => (r === '-' ? [] : [r[1]]));
