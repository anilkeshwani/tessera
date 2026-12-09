/**
 * Ids and icons of the diagram editor's commands, in command-palette order. The lazy manifest
 * registers a stub for each, so this module is in the startup bundle; names live in
 * `featureText.ts` and actions in the feature.
 */
const TABLE =
  'undo undo-2,redo redo-2,select-all text-select,duplicate copy,group layout-grid,ungroup grid-2x2,delete trash-2,edit-label pencil,' +
  'bring-to-front arrow-up,send-to-back arrow-down,copy-style clipboard-copy,paste-style clipboard-paste,format-painter wand-2,' +
  'zoom-in zoom-in,zoom-out zoom-out,zoom-to-fit maximize-2,zoom-to-selection locate-fixed,reset-zoom search,select-tool move-right,' +
  'hand-tool grip-vertical,insert-rectangle square,insert-ellipse circle,insert-text type,insert-note message-square,insert-container folder,insert-table table,' +
  'toggle-library shapes,find search,toggle-layers layers,toggle-minimap map,toggle-style-panel panel-right,export download,edit-source code,compare-with-file git-compare,copy-as-mermaid code,' +
  'import-foreign file-up,insert-mermaid code,arrange-layout layout-grid,route-around route,tidy-connectors workflow,tidy-up wand-2,' +
  'edit-geometry sliders-horizontal,edit-data file-json,edit-tooltip message-square,edit-layout layout-grid,edit-shape square-pen,' +
  'remove-from-group grid-2x2,clear-anchors ban,clear-waypoints rotate-ccw,lock-unlock pin-off,autosize maximize,word-wrap text,' +
  'copy-text-style clipboard-copy,paste-text-style clipboard-paste,remove-format ban,vertical-text text,formatted-text text-quote,' +
  'set-as-default-style wand-2,fit-page-width maximize-2,toggle-ruler sliders-horizontal,toggle-tooltips message-square,' +
  'collapse-expand fold-vertical,read-only eye-off,run-layout file-code,' +
  // File
  'save-now save,save-copy copy,new-from-template layout-template,properties info,export-again download,page-setup settings,print printer,' +
  'present presentation,explore-mode locate-fixed,explore locate-fixed,' +
  // Edit
  'copy-as-image image,copy-as-svg file-code,copy-as-text clipboard,edit-link link,edit-style code,edit-connection-points locate-fixed,' +
  'select-vertices square,select-edges workflow,select-none x,copy-size sliders-horizontal,paste-size sliders-horizontal,copy-data file-json,paste-data file-json,' +
  'toggle-bold bold,toggle-italic italic,toggle-underline underline,' +
  // View
  'toggle-tags tags,toggle-text-panel file-text,toggle-rail panel-left,toggle-pages panel-bottom,focus-mode maximize,toggle-grid grid-2x2,toggle-page-view file,' +
  'toggle-guides sliders-horizontal,toggle-connection-arrows arrow-right,toggle-connection-points locate-fixed,custom-zoom search,fit-page file,fit-two-pages book-open,reset-view house,' +
  'editor-settings settings,focus-style-panel panel-right,shape-search search,' +
  // Insert and arrange
  'insert-rhombus square,insert-image image,insert-template layout-template,insert-link link,' +
  'table-insert-row-before between-horizontal-start,table-insert-row-after between-horizontal-end,table-delete-row trash,' +
  'table-insert-column-before arrow-left-to-line,table-insert-column-after arrow-right-to-line,table-delete-column trash,table-merge-cells columns-2,table-unmerge-cells split-square-horizontal,' +
  'bring-forward arrow-up,send-backward arrow-down,flip-horizontal repeat,flip-vertical arrow-up-down,turn rotate-cw,rotate-edge rotate-cw,swap shuffle,' +
  'run-last-layout play,balloon-tree-layout network,mindmap-layout network,parallels-layout minus,edit-outline list-tree,snap-to-grid grid-2x2,' +
  'enter-group folder-input,exit-group log-out,home-group house,add-to-scratchpad bookmark-plus,new-library library,open-library library,' +
  'style-rules wand-2,page-animation video,text-outline text,clear-default-style ban';

export const DIAGRAM_COMMANDS: { id: string; icon: string }[] = TABLE.split(',').map((e) => {
  const [k, icon] = e.split(' ');
  return { id: 'diagrams:' + k, icon };
});
