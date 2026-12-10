/** Commands that run a stock draw.io action of the same purpose, by its action name. */
export const STOCK_ACTIONS: Record<string, string> = {
  'edit-layout': 'editLayout', 'edit-shape': 'editShape', 'remove-from-group': 'removeFromGroup', 'clear-anchors': 'clearAnchors',
  'clear-waypoints': 'clearWaypoints', 'lock-unlock': 'lockUnlock', autosize: 'autosize', 'word-wrap': 'wordWrap',
  'copy-text-style': 'copyTextStyle', 'paste-text-style': 'pasteTextStyle', 'remove-format': 'removeFormat',
  'vertical-text': 'vertical', 'formatted-text': 'formattedText', 'set-as-default-style': 'setAsDefaultStyle',
  'fit-page-width': 'fitPageWidth', 'toggle-ruler': 'ruler', 'toggle-tooltips': 'tooltips',
  'collapse-expand': 'collapseExpand', 'read-only': 'readOnly', 'run-layout': 'runLayout',
  'explore-mode': 'exploreMode', explore: 'explore', 'select-vertices': 'selectVertices', 'select-edges': 'selectEdges',
  'select-none': 'selectNone', 'copy-size': 'copySize', 'paste-size': 'pasteSize', 'copy-data': 'copyData', 'paste-data': 'pasteData',
  'toggle-grid': 'grid', 'toggle-page-view': 'pageView', 'fit-page': 'fitPage', 'fit-two-pages': 'fitTwoPages', 'reset-view': 'resetView',
  'insert-link': 'insertLink', 'bring-forward': 'bringForward', 'send-backward': 'sendBackward', turn: 'turn', 'rotate-edge': 'rotateEdge',
  swap: 'swap', 'run-last-layout': 'runLastLayout', 'balloon-tree-layout': 'balloonTree', 'mindmap-layout': 'mindmap',
  'edit-outline': 'editOutline', 'snap-to-grid': 'snapToGrid', 'enter-group': 'enterGroup', 'exit-group': 'exitGroup', 'home-group': 'home',
  'style-rules': 'styleRules', 'page-animation': 'animation', 'text-outline': 'textOutline', 'clear-default-style': 'clearDefaultStyle',
};
