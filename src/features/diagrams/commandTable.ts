/**
 * Ids and icons of the diagram editor's commands, shared by the eager stub and the feature. The
 * name is derived from the id ("zoom-to-fit" is "Diagram: zoom to fit"), which keeps the stub small
 * in the startup bundle. Order is command-palette order.
 */
const TABLE =
  'undo undo-2,redo redo-2,select-all text-select,duplicate copy,group layout-grid,ungroup grid-2x2,delete trash-2,edit-label pencil,' +
  'bring-to-front arrow-up,send-to-back arrow-down,copy-style clipboard-copy,paste-style clipboard-paste,format-painter wand-2,' +
  'zoom-in zoom-in,zoom-out zoom-out,zoom-to-fit maximize-2,zoom-to-selection locate-fixed,reset-zoom search,select-tool move-right,' +
  'hand-tool grip-vertical,insert-rectangle square,insert-ellipse circle,insert-text type,insert-note message-square,insert-container folder,insert-table table,' +
  'toggle-library shapes,find search,toggle-layers layers,toggle-minimap map,toggle-style-panel panel-right,export download,edit-source code,compare-with-file git-compare,copy-as-mermaid code';

export const diagramCommands = (): { id: string; name: string; icon: string }[] =>
  TABLE.split(',').map((e) => {
    const [k, icon] = e.split(' ');
    return { id: 'diagrams:' + k, name: 'Diagram: ' + k.replace(/-/g, ' '), icon };
  });
