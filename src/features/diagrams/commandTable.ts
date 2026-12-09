/**
 * Ids and icons of the diagram editor's commands, shared by the eager stub and the feature. The
 * default name is derived from the id ("zoom-to-fit" is "Diagram: zoom to fit"), which keeps the stub small
 * in the startup bundle. Order is command-palette order.
 */
const TABLE =
  'undo undo-2,redo redo-2,select-all text-select,duplicate copy,group layout-grid,ungroup grid-2x2,delete trash-2,edit-label pencil,' +
  'bring-to-front arrow-up,send-to-back arrow-down,copy-style clipboard-copy,paste-style clipboard-paste,format-painter wand-2,' +
  'zoom-in zoom-in,zoom-out zoom-out,zoom-to-fit maximize-2,zoom-to-selection locate-fixed,reset-zoom search,select-tool move-right,' +
  'hand-tool grip-vertical,insert-rectangle square,insert-ellipse circle,insert-text type,insert-note message-square,insert-container folder,insert-table table,' +
  'toggle-library shapes,find search,toggle-layers layers,toggle-minimap map,toggle-style-panel panel-right,export download,edit-source code,compare-with-file git-compare,copy-as-mermaid code,' +
  'import-foreign file-up,insert-mermaid code,arrange-layout layout-grid,route-around route,tidy-connectors workflow,' +
  'page-setup file-properties,edit-geometry sliders-horizontal,edit-data file-json,edit-tooltip message-square,edit-layout layout-grid,edit-shape square-pen,' +
  'remove-from-group grid-2x2,clear-anchors ban,clear-waypoints rotate-ccw,lock-unlock pin-off,autosize maximize,word-wrap text,' +
  'copy-text-style clipboard-copy,paste-text-style clipboard-paste,remove-format ban,vertical-text text,formatted-text text-quote,' +
  'set-as-default-style wand-2,fit-page-width maximize-2,toggle-ruler sliders-horizontal,toggle-guides layout-grid,toggle-tooltips message-square,' +
  'collapse-expand fold-vertical,read-only eye-off,run-layout file-code';

/** Commands that run a stock draw.io action of the same purpose, by its action name. */
export const STOCK_ACTIONS: Record<string, string> = {
  'page-setup': 'pageSetup', 'edit-geometry': 'editGeometry', 'edit-data': 'editData', 'edit-tooltip': 'editTooltip',
  'edit-layout': 'editLayout', 'edit-shape': 'editShape', 'remove-from-group': 'removeFromGroup', 'clear-anchors': 'clearAnchors',
  'clear-waypoints': 'clearWaypoints', 'lock-unlock': 'lockUnlock', autosize: 'autosize', 'word-wrap': 'wordWrap',
  'copy-text-style': 'copyTextStyle', 'paste-text-style': 'pasteTextStyle', 'remove-format': 'removeFormat',
  'vertical-text': 'vertical', 'formatted-text': 'formattedText', 'set-as-default-style': 'setAsDefaultStyle',
  'fit-page-width': 'fitPageWidth', 'toggle-ruler': 'ruler', 'toggle-guides': 'guides', 'toggle-tooltips': 'tooltips',
  'collapse-expand': 'collapseExpand', 'read-only': 'readOnly', 'run-layout': 'runLayout',
};

const names: Record<string, string> = {
  'import-foreign': 'Import Visio, Gliffy or Lucidchart file…',
  'insert-mermaid': 'Insert from Mermaid…',
  'arrange-layout': 'Arrange layout…',
  'route-around': 'Route around shapes',
  'tidy-connectors': 'Tidy connectors',
};

export const diagramCommands = (): { id: string; name: string; icon: string }[] =>
  TABLE.split(',').map((e) => {
    const [k, icon] = e.split(' ');
    return { id: 'diagrams:' + k, name: names[k] ?? 'Diagram: ' + k.replace(/-/g, ' '), icon };
  });
