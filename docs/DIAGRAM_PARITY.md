# Diagram parity

The 628 rows for stock draw.io 32.8.3 include 186 Built, 246 Stock dialog, 193 Missing and 3 Out of scope. Stock dialog covers routes through the stock editor's dialogs, menus or keyboard handlers. Built includes commands registered in `commandTable.ts: STOCK_ACTIONS`. The How column gives the entry point and any limits of partial coverage. Paths are relative to `src/features/diagrams/` unless they start with `src/`. Arrange includes Insert, which the stock + toolbar repeats. Format: style includes the shared Format controls and the settings shown with no selection.

## File

| Stock function | Tessera | How |
|---|---|---|
| New | Built | `index.ts: diagramsFeature.setup` registers `diagrams:new` to create and open a vault diagram. |
| Open from | Missing | Tessera opens files through the vault. There is no source picker that switches between device, browser storage and URL. |
| Open from > Browser | Missing | `frame/boot.ts: configure` disables stock browser file storage. |
| Open from > Device | Built | Drop the file into the vault through `src/features/core/fileExplorer.tsx: FileExplorerPane.onDrop` and `src/features/core/fileActions.ts: importFiles`, then open the copy through the diagram view registered by `index.ts: diagramsFeature.setup`. |
| Open from > URL | Missing | The frame cannot fetch a URL and the app supplies no URL import route. |
| Open Recent | Built | The new-tab view lists and opens recent vault files, including diagrams, in `src/features/core/viewers.tsx: EmptyView`. |
| Open Recent > Recent diagram | Built | The new-tab view lists and opens recent vault files, including diagrams, in `src/features/core/viewers.tsx: EmptyView`. |
| Open Recent > Reset | Missing | No clear-recents action for the vault history. |
| Synchronize / Refresh | Missing | `session.ts: DiagramSession.onExternalModify` reloads external edits automatically for supported formats. There is no manual refresh or reconciliation command. |
| Save | Missing | `session.ts: DiagramSession.flush` writes vault edits on autosave or close. No manual Tessera save command. |
| Save As | Missing | `ui/ExportDialog.tsx: ExportDialog` exports a copy. There is no Save As command that changes the editor's file. |
| Autosave | Missing | `session.ts: DiagramSession.scheduleSave` always schedules a vault save. There is no autosave toggle. |
| Rename | Built | `src/features/core/coreCommands.ts: coreCommandsFeature` registers `app:rename-file`. |
| Make a Copy | Built | `src/features/core/coreCommands.ts: coreCommandsFeature` registers `app:duplicate-file`, which duplicates the saved vault file and opens the copy. |
| Upload | Out of scope | Publishes or shares the diagram through the stock web editor. |
| Presentation Mode | Missing | No presentation control. The frame denies fullscreen. |
| Explore | Missing | Stock Explore Mode has no Tessera entry point. |
| Import from | Built | `DiagramView.tsx: moreMenu` opens Tessera's device picker through `index.ts: importForeign`, with Visio, Gliffy and Lucidchart inputs. |
| Import from > Browser | Missing | `frame/boot.ts: configure` disables stock browser file storage. |
| Import from > Device | Built | `index.ts: importForeign` inserts a picked Visio, Gliffy or Lucidchart file through `frame/extensions.ts: importForeign`. The file picker covers these converters. |
| Import from > URL | Missing | The frame cannot fetch a URL and the app supplies no URL import route. |
| Export (`simpleExport`) | Built | More → Export in `DiagramView.tsx: moreMenu` opens `ui/ExportDialog.tsx: ExportDialog`. |
| Export (`lastExport`) | Missing | `ui/ExportDialog.tsx: ExportDialog` remembers the format. Other options reopen at their defaults. |
| Export as | Built | More → Export in `DiagramView.tsx: moreMenu` opens `ui/ExportDialog.tsx: ExportDialog`. |
| Export as > PNG | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports PNG. |
| Export as > JPEG | Missing | Tessera exposes no route to stock `exportJpg`. |
| Export as > WebP | Missing | Tessera exposes no route to stock `exportWebp`. |
| Export as > Animation | Missing | Tessera exposes no route to stock `exportAnimatedGif`. |
| Export as > SVG | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports SVG. |
| Export as > PDF | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports PDF with raster pages. |
| Export as > VSDX | Missing | Tessera exposes no route to stock `exportVsdx`. |
| Export as > HTML | Missing | Tessera exposes no route to stock `exportHtml`. |
| Export as > XML | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports Diagram, which exports XML with the .drawio extension. |
| Export as > URL | Out of scope | Publishes or shares the diagram through the stock web editor. |
| Export as > JSON | Missing | Tessera exposes no route to stock `exportJson`. |
| New Library | Missing | Tessera exposes no route to stock `newLibrary`. |
| New Library > Browser | Missing | `frame/boot.ts: configure` disables stock browser file storage. |
| New Library > Device | Missing | Tessera exposes no route to stock `newLibrary`. |
| Open Library from | Missing | Tessera exposes no route to stock `openLibraryFrom`. |
| Open Library from > Browser | Missing | `frame/boot.ts: configure` disables stock browser file storage. |
| Open Library from > Device | Missing | Tessera exposes no route to stock `openLibraryFrom`. |
| Open Library from > URL | Missing | The frame cannot fetch a URL and the app supplies no URL import route. |
| Properties | Missing | Stock file properties need a draw.io file controller. Tessera loads the drawing model into the frame and manages the file in the vault. |
| Page Setup | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:page-setup` to stock `pageSetup` through `index.ts: ACTS`. |
| Print | Missing | Cmd+P goes to the app's quick switcher in `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS`. Tessera exposes no print options. Export → PDF is available in `ui/ExportDialog.tsx: ExportDialog`. |
| Close | Built | `src/features/core/coreCommands.ts: coreCommandsFeature` registers `workspace:close` to close the diagram tab. |
| Save and Exit | Built | Closing the diagram tab runs `session.ts: DiagramSession.dispose`, which calls `flush` before disposing the frame. |
| Exit | Built | `src/features/core/coreCommands.ts: coreCommandsFeature` registers `workspace:close` to close the diagram tab. |

## Edit

| Stock function | Tessera | How |
|---|---|---|
| Undo | Built | `index.ts: ACTS` exposes `diagrams:undo`. |
| Redo | Built | `index.ts: ACTS` exposes `diagrams:redo`. |
| Cut | Built | `DiagramView.tsx: contextMenu` runs stock `cut` from Tessera's canvas menu. |
| Copy | Built | `DiagramView.tsx: contextMenu` runs stock `copy` from Tessera's canvas menu. |
| Copy as Image | Missing | The stock shortcut stays in the frame, whose clipboard-write permission is denied. Tessera exposes no app-side image clipboard route. |
| Copy as SVG | Missing | The stock shortcut stays in the frame, whose clipboard-write permission is denied. Tessera exposes no app-side image clipboard route. |
| Paste | Built | `DiagramView.tsx: contextMenu` runs stock `paste` from Tessera's canvas menu. |
| Delete | Built | `index.ts: ACTS` exposes `diagrams:delete`. |
| Duplicate | Built | `index.ts: ACTS` exposes `diagrams:duplicate`. |
| Find/Replace | Built | `DiagramView.tsx: moreMenu` opens `ui/FindBar.tsx: FindBar`. The Replace controls call `frame/bridge.ts: api.replace`, which uses `frame/findReplace.ts: replaceLabels` on the current page. |
| Edit Data | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-data` to stock `editData` through `index.ts: ACTS`. |
| Edit Tooltip | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-tooltip` to stock `editTooltip` through `index.ts: ACTS`. |
| Edit Note | Stock dialog | Focus the canvas and press Option+Shift+N to run stock `editNote`. |
| Edit Style | Stock dialog | Selected cell → Tessera context menu → Edit style source in `DiagramView.tsx: contextMenu` or Cmd+E in the frame. Both run stock `editStyle`. |
| Edit Geometry | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-geometry` to stock `editGeometry` through `index.ts: ACTS`. |
| Edit Polygon | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Edit Polygon on a selected editable polygon. |
| Edit Connection Points | Stock dialog | Focus the canvas and press Option+Shift+K to run stock `editConnectionPoints`. |
| Edit | Built | `index.ts: ACTS` exposes `diagrams:edit-label`. |
| Edit Link | Built | `ui/Inspector.tsx: Inspector` renders `LinkField`, which calls `setLink`. |
| Open Link | Built | `DiagramView.tsx: followLink` opens a cell link through the app after `frame/bridge.ts: harden` sends the frame link event. |
| Select Vertices | Stock dialog | Focus the canvas and press Cmd+Shift+I to run stock `selectVertices`. |
| Select Edges | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Select Edges on the empty canvas. Cmd+Shift+E opens the app file explorer. |
| Select All | Built | `index.ts: ACTS` exposes `diagrams:select-all`. |
| Select None | Stock dialog | Focus the canvas and press Cmd+Shift+A to run stock `selectNone`. |
| Lock/Unlock | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:lock-unlock` to stock `lockUnlock` through `index.ts: ACTS`. |

## View

| Stock function | Tessera | How |
|---|---|---|
| Format | Built | `DiagramView.tsx: moreMenu` toggles the Style panel. |
| Outline | Built | `DiagramView.tsx: moreMenu` toggles the minimap through `frame/bridge.ts: minimap`. |
| Text Outline | Stock dialog | Focus the canvas and press Option+Shift+U to run stock `textOutline`. |
| Layers | Built | `DiagramView.tsx: moreMenu` opens `ui/LayersPanel.tsx: LayersPanel`. |
| Tags | Missing | Cmd+K starts a Tessera chord. |
| Find/Replace | Built | `DiagramView.tsx: moreMenu` opens `ui/FindBar.tsx: FindBar`. The Replace controls call `frame/bridge.ts: api.replace`, which uses `frame/findReplace.ts: replaceLabels` on the current page. |
| Data | Missing | Tessera exposes no route to stock `dataPanel`. |
| Action | Missing | Tessera exposes no route to stock `actionPanel`. |
| Animation | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`), then choose Animation → Edit in the stock page setup dialog. |
| Search Shapes | Built | Search in `ui/Library.tsx: Library` calls `librarySearch`. There is no separate toggle for its search field. |
| Scratchpad | Missing | Tessera exposes no route to stock `scratchpad`. |
| In This Diagram | Missing | Tessera exposes no route to stock `inThisDiagram`. |
| Shapes | Built | `DiagramView.tsx: rail` toggles `Library`. |
| Tool Rail | Missing | `DiagramView.tsx: DiagramView` renders the rail without a visibility toggle. |
| Page View | Built | `DiagramView.tsx: moreMenu` runs the matching stock toggle. The Page group of `ui/Inspector.tsx: Inspector` also has it. |
| Page Scale | Missing | There is no entry point for stock `pageScale`, which sets the page scale as a percentage. Page Setup offers a separate drawing scale. |
| Units | Missing | Tessera exposes no route to stock `units`. |
| Units > Points | Missing | Tessera exposes no route to stock `points`. |
| Units > Inches | Missing | Tessera exposes no route to stock `inches`. |
| Units > Millimeters | Missing | Tessera exposes no route to stock `millimeters`. |
| Units > Centimeters | Missing | Tessera exposes no route to stock `centimeters`. |
| Units > Meters | Missing | Tessera exposes no route to stock `meters`. |
| Page Tabs | Missing | `DiagramView.tsx: PageStrip` displays pages. There is no page strip toggle. |
| Ruler | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-ruler` to stock `ruler` through `index.ts: ACTS`. |
| Tooltips | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-tooltips` to stock `tooltips` through `index.ts: ACTS`. |
| Animations | Missing | Tessera exposes no route to stock `animations`. |
| Zoom with Mouse Wheel | Missing | Tessera exposes no route to stock `zoomWheel`. |
| Grid | Built | `DiagramView.tsx: moreMenu` runs the matching stock toggle. The Page group of `ui/Inspector.tsx: Inspector` also has it. |
| Guides | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-guides` to stock `guides` through `index.ts: ACTS`. |
| Connection Arrows | Stock dialog | Focus the canvas and press Option+Shift+A to run stock `connectionArrows`. |
| Connection Points | Stock dialog | Focus the canvas and press Option+Shift+O to run stock `connectionPoints`. |
| Reset View | Stock dialog | Focus the canvas and press Home to run stock `resetView`. Tessera's Reset zoom command sets the scale to 100%. |
| Zoom In | Built | `DiagramView.tsx: DiagramView` has canvas plus and minus buttons. The app also binds plain = and -. |
| Zoom Out | Built | `DiagramView.tsx: DiagramView` has canvas plus and minus buttons. The app also binds plain = and -. |
| Select | Built | `DiagramView.tsx: rail` supplies Select and Hand. |
| Interact / Hand | Built | `DiagramView.tsx: rail` supplies Select and Hand. |
| Read-only | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:read-only` to stock `readOnly` through `index.ts: ACTS`. |
| Fullscreen | Missing | No diagram fullscreen action in Tessera. `engine.ts` denies fullscreen to the frame. |
| Zoom toolbar > Reset View | Stock dialog | Focus the canvas and press Home to run stock `resetView`. Tessera's Reset zoom command sets the scale to 100%. |
| Zoom toolbar > Fit Window | Built | `DiagramView.tsx: zoomMenu` calls `zoom("fit")` once. Press Cmd+Shift+H in the frame for stock Fit Window mode. |
| Zoom toolbar > 25% | Missing | Tessera's zoom menu offers 50%, 100% and 200%. No preset for this percentage. |
| Zoom toolbar > 50% | Built | `DiagramView.tsx: zoomMenu` sets the canvas to this percentage. |
| Zoom toolbar > 75% | Missing | Tessera's zoom menu offers 50%, 100% and 200%. No preset for this percentage. |
| Zoom toolbar > 100% | Built | `DiagramView.tsx: zoomMenu` sets the canvas to this percentage. |
| Zoom toolbar > 125% | Missing | Tessera's zoom menu offers 50%, 100% and 200%. No preset for this percentage. |
| Zoom toolbar > 150% | Missing | Tessera's zoom menu offers 50%, 100% and 200%. No preset for this percentage. |
| Zoom toolbar > 200% | Built | `DiagramView.tsx: zoomMenu` sets the canvas to this percentage. |
| Zoom toolbar > 300% | Missing | Tessera's zoom menu offers 50%, 100% and 200%. No preset for this percentage. |
| Zoom toolbar > 400% | Missing | Tessera's zoom menu offers 50%, 100% and 200%. No preset for this percentage. |
| Zoom toolbar > Fit Page Width | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:fit-page-width` to stock `fitPageWidth` through `index.ts: ACTS`. |
| Zoom toolbar > Fit Page | Stock dialog | Focus the canvas and press Cmd+J to run stock `fitPage`. With page view off, stock first toggles it on. |
| Zoom toolbar > Two Pages | Stock dialog | Focus the canvas and press Cmd+Shift+J to run stock `fitTwoPages`. With page view off, stock first toggles it on. |
| Zoom toolbar > Custom Zoom | Missing | Cmd+0 goes to the app's window zoom reset. No canvas percentage input. |
| Zoom toolbar > Outline | Built | `DiagramView.tsx: moreMenu` toggles the minimap through `frame/bridge.ts: minimap`. |
| Zoom toolbar > Fullscreen | Missing | No diagram fullscreen action in Tessera. `engine.ts` denies fullscreen to the frame. |

## Arrange

| Stock function | Tessera | How |
|---|---|---|
| To Front | Built | `ui/Inspector.tsx: Inspector` has the Bring to front control. `index.ts: ACTS` also exposes `diagrams:bring-to-front`. |
| To Back | Built | `ui/Inspector.tsx: Inspector` has the Send to back control. `index.ts: ACTS` also exposes `diagrams:send-to-back`. |
| Bring Forward | Stock dialog | Press Shift+F10 or Menu for stock Bring Forward on an eligible selection. The stock shortcut goes to the app. |
| Send Backward | Stock dialog | Focus the canvas and press Cmd+Option+Shift+B to run stock `sendBackward`. |
| Direction | Stock dialog | The stock style editor supports both flip keys. Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) for a numeric angle. |
| Direction > Flip Horizontal | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set `flipH`. |
| Direction > Flip Vertical | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set `flipV`. |
| Direction > Rotation | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and set Rotation in the stock dialog. |
| Turn | Stock dialog | Focus the canvas and press Cmd+R to run stock `turn`. |
| Align | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method from its Arrange controls. |
| Align > Left Align | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for left alignment. |
| Align > Center | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for center alignment. |
| Align > Right Align | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for right alignment. |
| Align > Top Align | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for top alignment. |
| Align > Middle | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for middle alignment. |
| Align > Bottom Align | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for bottom alignment. |
| Align > Snap to Grid | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Align → Snap to Grid with multiple editable cells. |
| Distribute | Built | `ui/Inspector.tsx: Inspector` calls the frame's `distribute` method from its Arrange controls. |
| Distribute > Horizontal | Built | `ui/Inspector.tsx: Inspector` calls the frame's `distribute` method for horizontal distribution. |
| Distribute > Vertical | Built | `ui/Inspector.tsx: Inspector` calls the frame's `distribute` method for vertical distribution. |
| Distribute > Spacing | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Distribute → Spacing with multiple editable cells. |
| Distribute > Spacing > Horizontal | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Distribute → Spacing with multiple editable cells. |
| Distribute > Spacing > Vertical | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Distribute → Spacing with multiple editable cells. |
| Navigation | Stock dialog | The stock canvas handles Shift+Home and Cmd+Shift+Home/End for group navigation, plus Cmd+Home/End for folding. See the Shortcuts table. |
| Navigation > Home | Stock dialog | Focus the canvas and press Shift+Home to run stock `home`. |
| Navigation > Exit Group | Stock dialog | Focus the canvas and press Cmd+Shift+Home to run stock `exitGroup`. |
| Navigation > Enter Group | Stock dialog | Focus the canvas and press Cmd+Shift+End to run stock `enterGroup`. |
| Navigation > Expand | Stock dialog | Focus the canvas and press Cmd+End to run stock `expand`. |
| Navigation > Collapse | Stock dialog | Focus the canvas and press Cmd+Home to run stock `collapse`. |
| Navigation > Collapsible | Stock dialog | Use Tessera's context menu → Edit style source and set `collapsible`. |
| Insert | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert. Stock `EditorUi.init` adds the submenu when inline toolbars are enabled. |
| Insert > Shapes (`showShapePicker`) | Stock dialog | Focus the canvas and press Cmd+Enter with an empty selection to run stock `showShapePicker`. |
| Insert > Shapes (`toggleShapes`) | Built | `DiagramView.tsx: rail` opens Tessera's shape library. |
| Insert > Rectangle | Built | `DiagramView.tsx: rail`. |
| Insert > Ellipse | Built | `DiagramView.tsx: rail`. |
| Insert > Rhombus | Built | `ui/Library.tsx: Library` inserts a diamond from the shape library. R inserts a rectangle in Tessera. The library can add a diamond. |
| Insert > Line | Stock dialog | Focus the canvas and press C to run stock `insertEdge`. |
| Insert > Note | Built | `DiagramView.tsx: rail`. |
| Insert > Text | Built | `DiagramView.tsx: rail`. |
| Insert > Link | Stock dialog | Focus the canvas and press L to run stock `insertLink`. |
| Insert > Image | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Image for the stock image dialog. The frame allows local image data and blocks remote loads. |
| Insert > Shape | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Shape to open the stock stencil editor. |
| Insert > Polygon | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Polygon. |
| Insert > Template | Missing | No diagram template chooser. Some reusable layouts are in the shape library. |
| Insert > Mermaid | Built | `ui/ArrangeDialogs.tsx: openInsertMermaid` accepts source and calls the lazy Mermaid importer through the frame. |
| Insert > Choose Layout | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` lays out existing cells. |
| Insert > Layout | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` lays out existing cells. |
| Insert > Layout or Insert | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout. The Kennedy theme labels the `insertLayout` submenu Layout. |
| Insert > Layout or Insert > Horizontal Flow | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Horizontal Flow to insert a live layout container. |
| Insert > Layout or Insert > Vertical Flow | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Vertical Flow to insert a live layout container. |
| Insert > Layout or Insert > Horizontal Tree | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Horizontal Tree to insert a live layout container. |
| Insert > Layout or Insert > Vertical Tree | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Vertical Tree to insert a live layout container. |
| Insert > Layout or Insert > Radial Tree | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Radial Tree to insert a live layout container. |
| Insert > Layout or Insert > Balloon Tree | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Balloon Tree to insert a live layout container. |
| Insert > Layout or Insert > Mindmap | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Mindmap to insert a live layout container. |
| Insert > Layout or Insert > Organic | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Organic to insert a live layout container. |
| Insert > Layout or Insert > Circle | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Layout → Circle to insert a live layout container. |
| Insert > Table | Built | `DiagramView.tsx: rail` inserts a fixed 3 × 3 graph table. |
| Insert > Table > Rows × columns | Missing | The rail inserts a fixed 3 × 3 table. No row and column picker. |
| Insert > Table > Title | Missing | Tessera exposes no route to stock `addInsertTableItem`. |
| Insert > Table > Container | Missing | The rail has a generic Container tool. It does not create a table with the stock container option. |
| Insert > Table > Insert Column Before | Missing | Tessera exposes no route to stock `insertColumnBefore`. |
| Insert > Table > Insert Column After | Missing | Tessera exposes no route to stock `insertColumnAfter`. |
| Insert > Table > Delete Column | Missing | Tessera exposes no route to stock `deleteColumn`. |
| Insert > Table > Insert Row Before | Missing | Tessera exposes no route to stock `insertRowBefore`. |
| Insert > Table > Insert Row After | Missing | Tessera exposes no route to stock `insertRowAfter`. |
| Insert > Table > Delete Row | Missing | Tessera exposes no route to stock `deleteRow`. |
| Insert > Table > Merge Cells | Missing | Tessera exposes no route to stock `mergeCells`. |
| Insert > Table > Unmerge Cells | Missing | Tessera exposes no route to stock `unmergeCells`. |
| Insert > Advanced | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced. |
| Insert > Advanced > From Text | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced → From Text. |
| Insert > Advanced > PlantUML | Out of scope | PlantUML import is outside scope. |
| Insert > Advanced > SQL | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced → SQL. |
| Insert > Advanced > CSV | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced → CSV. |
| Insert > Advanced > Create Shape | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Shape to open the stock stencil editor. |
| Insert > Advanced > Edit Diagram | Stock dialog | More → Edit diagram source in `DiagramView.tsx: moreMenu` or Diagram: edit source in `index.ts: ACTS` runs stock `editDiagram`. |
| Layout | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers a layout picker with preview and apply. |
| Layout > Arrange My Diagram / Choose Layout | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers a layout picker with preview and apply. |
| Layout > Style My Diagram | Missing | Tessera exposes no route to stock `styleMyDiagram`. |
| Layout > Layout Settings | Missing | Tessera exposes no route to stock `layoutSettings`. |
| Layout > Run Last Layout | Missing | Cmd+Option+T closes other app tabs. The Tessera layout picker also keeps no last-layout action. |
| Layout > Edit Layout | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-layout` to stock `editLayout` through `index.ts: ACTS`. |
| Layout > Edit Outline | Missing | No outline editor for existing cells. |
| Layout > Vertical Flow | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Flow down. |
| Layout > Horizontal Flow | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Flow right. |
| Layout > Vertical Tree | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Tree down. |
| Layout > Horizontal Tree | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Tree right. |
| Layout > Radial Tree | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers ELK radial. This uses the ELK radial layout. |
| Layout > Organic | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Organic. |
| Layout > Org Chart | Missing | Tessera exposes no route to stock `orgChart`. |
| Layout > Circle | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Circle. |
| Layout > Balloon Tree | Missing | Tessera exposes no route to stock `balloonTree`. |
| Layout > Mindmap | Missing | Tessera exposes no route to stock `mindmap`. |
| Layout > Orthogonal Routing | Built | `index.ts: ACTS` exposes Route around shapes, using `frame/bridge.ts: route` and libavoid. Applies one pass. |
| Layout > Parallels | Missing | Tessera exposes no route to stock `parallels`. |
| Layout > Custom | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:run-layout` to stock `runLayout` through `index.ts: ACTS`. |
| Tidy Up | Missing | `index.ts: ACTS` exposes Tidy connectors. It clears waypoints and switches routing to orthogonal. Stock Tidy Up is broader. |
| Group | Built | `ui/Inspector.tsx: Inspector` has the Group control. `index.ts: ACTS` also exposes `diagrams:group`. |
| Ungroup | Built | `ui/Inspector.tsx: Inspector` has the Ungroup control. `index.ts: ACTS` also exposes `diagrams:ungroup`. |
| Remove from Group | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:remove-from-group` to stock `removeFromGroup` through `index.ts: ACTS`. |
| Clear Waypoints | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:clear-waypoints` to stock `clearWaypoints` through `index.ts: ACTS`. |
| Autosize | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:autosize` to stock `autosize` through `index.ts: ACTS`. |
| Bundle | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock tie actions on eligible selected connectors. |
| Draw a Tie | Stock dialog | In the frame, press Shift+F10 or Menu with eligible connectors selected on a coarse-pointer device. The stock tie menu checks the pointer type. |
| Unbundle | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock tie actions on eligible selected connectors. |
| Select Tied Edges | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock tie actions on eligible selected connectors. |

## Extras

| Stock function | Tessera | How |
|---|---|---|
| Appearance | Built | `src/features/core/settings/appearanceTab.tsx: AppearanceTab` chooses System, Light or Dark. `theme.ts: readFrameTheme` sends the resulting scheme to the frame. |
| Appearance > Automatic | Built | Settings → Appearance → System in `src/features/core/settings/appearanceTab.tsx: AppearanceTab`. `theme.ts: readFrameTheme` passes the scheme to the frame. |
| Appearance > Light | Built | Settings → Appearance → Light in `src/features/core/settings/appearanceTab.tsx: AppearanceTab`. `theme.ts: readFrameTheme` passes the scheme to the frame. |
| Appearance > Dark | Built | Settings → Appearance → Dark in `src/features/core/settings/appearanceTab.tsx: AppearanceTab`. `theme.ts: readFrameTheme` passes the scheme to the frame. |
| Appearance > High Contrast | Missing | Tessera exposes no route to stock `highContrast`. |
| Theme | Built | Settings → Appearance opens `src/features/core/settings/appearanceTab.tsx: AppearanceTab` and its `ThemePicker`. `theme.ts: readFrameTheme` passes that skin's colors to the frame. |
| Theme > Automatic | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Theme > Classic | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Theme > Simple | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Theme > Fusion | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Theme > Sketch | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Theme > Atlas | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Theme > Minimal | Missing | Stock editor UI theme. Tessera applies its own skins. |
| Units | Missing | Tessera exposes no route to stock `units`. |
| Units > Points | Missing | Tessera exposes no route to stock `points`. |
| Units > Inches | Missing | Tessera exposes no route to stock `inches`. |
| Units > Millimeters | Missing | Tessera exposes no route to stock `millimeters`. |
| Units > Centimeters | Missing | Tessera exposes no route to stock `centimeters`. |
| Units > Meters | Missing | Tessera exposes no route to stock `meters`. |
| Units > Page Scale | Missing | There is no entry point for stock `pageScale`. Page Setup offers a separate drawing scale. |
| Mathematical Typesetting | Missing | Tessera exposes no route to stock `mathematicalTypesetting`. |
| Autosave | Missing | `session.ts: DiagramSession.scheduleSave` always schedules a vault save. There is no autosave toggle. |
| Collapse/Expand | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:collapse-expand` to stock `collapseExpand` through `index.ts: ACTS`. |
| Animations | Missing | Tessera exposes no route to stock `animations`. |
| Tooltips | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-tooltips` to stock `tooltips` through `index.ts: ACTS`. |
| Zoom with Mouse Wheel | Missing | Tessera exposes no route to stock `zoomWheel`. |
| Ruler | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-ruler` to stock `ruler` through `index.ts: ACTS`. |
| Edit Diagram | Stock dialog | More → Edit diagram source in `DiagramView.tsx: moreMenu` or Diagram: edit source in `index.ts: ACTS` runs stock `editDiagram`. |
| Configuration | Missing | Tessera exposes no route to stock `configuration`. |
| All Settings | Missing | The app's settings screen has no equivalent collection of stock diagram settings. |

## Format: style

| Stock function | Tessera | How |
|---|---|---|
| Panel header > Search Format | Missing | Tessera exposes no control for this setting. |
| Section headers > Expand or collapse a section | Missing | The Text spacing disclosure in `ui/Inspector.tsx: Inspector` is collapsible. The other inspector sections have fixed headers. |
| Presets > Apply a color scheme or reset to Default | Missing | `ui/Inspector.tsx: Inspector` offers individual swatches and presets for new shapes. No preset chooser for the selected cells. |
| Presets > Previous and next color schemes | Missing | Tessera exposes no control for this setting. |
| SVG image > Fill color by CSS selector | Missing | No SVG property editor or linked-image conversion control. |
| SVG image > Stroke color by CSS selector | Missing | No SVG property editor or linked-image conversion control. |
| SVG image > Gradient-stop color by CSS selector | Missing | No SVG property editor or linked-image conversion control. |
| SVG image > Declared CSS variable color | Missing | No SVG property editor or linked-image conversion control. |
| Fill > Fill toggle and color | Built | `ui/Inspector.tsx: Inspector` sets `fillColor` via `Swatches`. Special fills have separate style keys. |
| Fill > Fill pattern | Stock dialog | Use Tessera's context menu → Edit style source for `fillStyle`. |
| Fill > Gradient toggle and color | Built | `ui/Inspector.tsx: Inspector` edits `gradientColor` and `gradientDirection` for eligible shapes. |
| Fill > Gradient direction | Built | `ui/Inspector.tsx: Inspector` edits `gradientColor` and `gradientDirection` for eligible shapes. |
| Fill > Lane color | Stock dialog | Use Tessera's context menu → Edit style source for `swimlaneFillColor`. |
| Fill > Shape-specific primary colors | Missing | Tessera exposes no control for this setting. |
| Fill > Additional fill or stroke colors | Missing | Tessera exposes no control for this setting. |
| Line > Line or border toggle and color | Built | `ui/Inspector.tsx: Inspector` sets `strokeColor` and has per-side rectangle border controls. |
| Line > Line style, sharp, rounded or curved | Built | `ui/Inspector.tsx: Inspector` uses Rounded and the curved connector mode. |
| Line > Stroke pattern, solid, dashed, dotted or custom | Built | `ui/Inspector.tsx: Inspector` offers solid and dashed, plus dotted for shapes. For a custom pattern, use the stock Edit style source dialog and set `dashPattern`. |
| Line > Line width | Built | `ui/Inspector.tsx: Inspector` sets `strokeWidth`. |
| Line > Connection shape, line, link, arrow, simple arrow, tapered arrow, filled edge, pipe or wire | Stock dialog | Press Shift+F10 or Menu in the canvas for the stock Line submenu on selected connectors. |
| Line > Waypoint routing, straight, orthogonal, automatic, elbow, isometric, curved or entity relation | Built | `ui/Inspector.tsx: Inspector` offers straight, orthogonal, elbow and curved. The stock keyboard context menu's Line submenu has more choices. Automatic routing there requires libavoid to be loaded. |
| Line > Start marker, including None and Copy | Built | `ui/Inspector.tsx: Inspector` renders `ArrowPicker` for its marker options and None. The opposite-end Copy option is absent. |
| Line > End marker, including None and Copy | Built | `ui/Inspector.tsx: Inspector` renders `ArrowPicker` for its marker options and None. The opposite-end Copy option is absent. |
| Line > Start marker size | Stock dialog | Use Tessera's context menu → Edit style source for `startSize`. |
| Line > End marker size | Stock dialog | Use Tessera's context menu → Edit style source for `endSize`. |
| Line > Start offset | Stock dialog | Use Tessera's context menu → Edit style source for `sourcePerimeterSpacing`. |
| Line > End offset | Stock dialog | Use Tessera's context menu → Edit style source for `targetPerimeterSpacing`. |
| Line > Perimeter spacing | Stock dialog | Use Tessera's context menu → Edit style source for `perimeterSpacing`. |
| Line > Line jump style | Built | `ui/Inspector.tsx: Inspector` sets `jumpStyle` for connectors. |
| Line > Line jump size | Stock dialog | Use Tessera's context menu → Edit style source for `jumpSize`. |
| Line > Automatic routing spacing | Stock dialog | Use Tessera's context menu → Edit style source for `libavoidSpacing`. |
| Fill, Line > Style rule indicator and editor | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`), then open Style Rules → Edit in the stock dialog. The field-level rule indicator is absent. |
| Opacity > Object opacity | Built | `ui/Inspector.tsx: Inspector` sets `opacity` and offers separate fill and stroke opacity sliders. Use Edit style source for `opacityGroup`. |
| Effects > Rounded | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Divider | Stock dialog | Use Tessera's context menu → Edit style source for `swimlaneLine`. |
| Effects > Sketch | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Glass | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Shadow | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Multiple | Stock dialog | Use Tessera's context menu → Edit style source for `multiple`. |
| Effects > Orthogonal Ends | Stock dialog | Use Tessera's context menu → Edit style source for `orthogonal`. |
| Effects > Follow Terminals | Stock dialog | Use Tessera's context menu → Edit style source for `followTerminals`. |
| Effects > Auto Label Placement | Stock dialog | Use Tessera's context menu → Edit style source for `labelPlacement`. |
| Effects > Shape-specific toggle | Missing | Tessera exposes no control for this setting. |
| Flow animation > Flow Animation | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimation`. |
| Flow animation > Type, Off, Dashes, Dots or Rings | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimation` / `flowAnimationType` / `flowAnimationDuration`. |
| Flow animation > Speed | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimationDuration`. |
| Flow animation > Direction, Forward, Reverse or Both Ways | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimationDirection`. |
| Flow animation > Repeat, Loop or Once | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimationLoop`. |
| Flow animation > Count, Dots or Rings | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimationCount`. |
| Flow animation > Size | Stock dialog | Use Tessera's context menu → Edit style source for `flowAnimationSize`. |
| Edit > Edit label | Built | `index.ts: ACTS` exposes `diagrams:edit-label`. |
| Edit > Copy as Text | Missing | Stock `copyAsText` needs native clipboard writes. The frame denies clipboard-write and the app supplies no equivalent. |
| Edit > Edit Link | Built | `ui/Inspector.tsx: Inspector` renders `LinkField`, which calls `setLink`. |
| Edit > Edit Shape | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-shape` to stock `editShape` through `index.ts: ACTS`. |
| Edit > Edit Image | Stock dialog | Select an image and press Shift+F10 or Menu for stock Edit Image in the keyboard context menu. |
| Edit > Edit Data | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-data` to stock `editData` through `index.ts: ACTS`. |
| Edit > Copy Data | Stock dialog | In the frame, Option+Shift+B copies data and Option+Shift+E pastes it. |
| Edit > Paste Data | Stock dialog | In the frame, Option+Shift+B copies data and Option+Shift+E pastes it. |
| Edit > Edit Connection Points | Stock dialog | Focus the canvas and press Option+Shift+K to run stock `editConnectionPoints`. |
| Edit > Edit Geometry | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-geometry` to stock `editGeometry` through `index.ts: ACTS`. |
| Edit > Edit Polygon | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Edit Polygon on a selected editable polygon. |
| Edit > Edit Tooltip | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-tooltip` to stock `editTooltip` through `index.ts: ACTS`. |
| Edit > Edit Note | Stock dialog | Focus the canvas and press Option+Shift+N to run stock `editNote`. |
| Edit > Edit Style | Stock dialog | Selected cell → Tessera context menu → Edit style source in `DiagramView.tsx: contextMenu` or Cmd+E in the frame. Both run stock `editStyle`. |
| Edit > Open Library | Missing | The stock Open Library action concerns a custom library. Tessera's built-in shape library is separate. |
| Edit > Crop | Stock dialog | Select an image eligible for cropping and press Shift+F10 or Menu for stock Crop. |
| Style actions > Copy Style | Built | `DiagramView.tsx: contextMenu` exposes Copy style and Paste style. `index.ts: ACTS` also registers both commands. |
| Style actions > Paste Style | Built | `DiagramView.tsx: contextMenu` exposes Copy style and Paste style. `index.ts: ACTS` also registers both commands. |
| Style actions > Paste Data | Stock dialog | In the frame, Option+Shift+B copies data and Option+Shift+E pastes it. |
| Style actions > Set as Default Style | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:set-as-default-style` to stock `setAsDefaultStyle` through `index.ts: ACTS`. |
| Style actions > Set as Default for New Connections | Stock dialog | Press Shift+F10 or Menu in the canvas for the stock selection menu on a shape with an eligible connection style. |
| Style actions > Clear Default for New Connections | Stock dialog | Press Shift+F10 or Menu in the canvas for the stock selection menu on a shape with an eligible connection style. |
| Properties > Shape-specific color, checkbox, list, text, number and array editors | Missing | Tessera exposes no control for this setting. |
| Diagram settings > View > Grid toggle | Built | `DiagramView.tsx: moreMenu`. |
| Diagram settings > View > Grid color | Missing | Tessera exposes no control for this setting. |
| Diagram settings > View > Grid size and stepper | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and edit Grid Size in the stock dialog. It accepts a numeric value. |
| Diagram settings > View > Page View | Built | `DiagramView.tsx: moreMenu`. |
| Diagram settings > View > Background toggle | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`), then choose Background → Change. Clear the color, gradient and image there. |
| Diagram settings > View > Change Background | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`), then choose Background → Change. The More menu calls `editPage`, which the vendored engine lacks. |
| Diagram settings > Options > Connection Arrows | Stock dialog | Focus the canvas and press Option+Shift+A to run stock `connectionArrows`. |
| Diagram settings > Options > Connection Points | Stock dialog | Focus the canvas and press Option+Shift+O to run stock `connectionPoints`. |
| Diagram settings > Options > Guides | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-guides` to stock `guides` through `index.ts: ACTS`. |
| Diagram settings > Options > Autosave | Missing | `session.ts: DiagramSession.scheduleSave` always schedules a vault save. There is no autosave toggle. |
| Diagram settings > Options > Mathematical Typesetting | Missing | Tessera exposes no control for this setting. |
| Diagram settings > Paper Size > Paper preset or Custom | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and choose a preset or Custom in the stock paper size controls. |
| Diagram settings > Paper Size > Portrait | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and choose Portrait for a preset in the stock paper size controls. |
| Diagram settings > Paper Size > Landscape | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and choose Landscape for a preset in the stock paper size controls. |
| Diagram settings > Paper Size > Custom width | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and choose Custom and edit the width in the stock paper size controls. |
| Diagram settings > Paper Size > Custom height | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and choose Custom and edit the height in the stock paper size controls. |
| Diagram settings > Paper Size > Custom units | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`) and choose Custom and set the unit in the stock paper size controls. |
| Diagram settings > Diagram actions > Edit Data | Built | With an empty selection, `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-data` to stock `editData` on the model root. |
| Diagram settings > Diagram actions > Clear Default Style | Stock dialog | In the frame, Cmd+Shift+R runs the stock action. |
| No selection > Diagram style > Rounded | Missing | Tessera exposes no control for this setting. |
| No selection > Diagram style > Sketch | Missing | Tessera exposes no control for this setting. |
| No selection > Diagram style > Shadow | Missing | Tessera exposes no control for this setting. |
| No selection > Diagram style > Light/Dark | Built | `src/features/core/settings/appearanceTab.tsx: AppearanceTab` selects the app scheme. `theme.ts: readFrameTheme` passes it to the frame. |
| No selection > Style presets > Preview and apply a diagram style | Missing | `ui/Inspector.tsx: Inspector` previews presets. `session.ts: DiagramSession.applyPreset` sets defaults for future insertions only. |
| No selection > Style presets > Previous page, next page and page dots | Missing | Tessera exposes no control for this setting. |

## Format: text

| Stock function | Tessera | How |
|---|---|---|
| Font > Block style, Normal, Heading 1 to 6, Formatted or Blockquote | Missing | Tessera exposes no control for this setting. |
| Font > Font family picker, including custom fonts | Built | `ui/Inspector.tsx: Inspector` uses `chooseFont` for theme fonts and bundled choices. For a custom font name on an eligible connector label, use Text → Font family → Custom in the stock inline toolbar. |
| Font > Remove a custom font or reset the font list | Stock dialog | On an eligible connector label, open Text → Font family → Reset in the stock inline toolbar. The stock font menu offers Reset when custom fonts exist. |
| Font > Font size and stepper | Built | `ui/Inspector.tsx: Inspector` sets `fontSize` for selected shapes. |
| Font > Bold | Built | `ui/Inspector.tsx: Inspector` sets the relevant `fontStyle` bit. Stock label editing also has its keyboard shortcuts. |
| Font > Italic | Built | `ui/Inspector.tsx: Inspector` sets the relevant `fontStyle` bit. Stock label editing also has its keyboard shortcuts. |
| Font > Underline | Built | `ui/Inspector.tsx: Inspector` sets the relevant `fontStyle` bit. Stock label editing also has its keyboard shortcuts. |
| Font > Strikethrough | Stock dialog | On an eligible connector label, open Text in the stock inline toolbar and choose Strikethrough. Stock `InlineToolbar.showTextMenu` supplies the control. |
| Font > Vertical text | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:vertical-text` to stock `vertical` through `index.ts: ACTS`. |
| Font > Align Left | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `align` style. |
| Font > Align Center | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `align` style. |
| Font > Align Right | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `align` style. |
| Font > Justify | Missing | Tessera exposes no control for this setting. |
| Font > Align Top | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `verticalAlign` style. |
| Font > Align Middle | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `verticalAlign` style. |
| Font > Align Bottom | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `verticalAlign` style. |
| Font > Subscript | Missing | Cmd+, opens app settings. No label subscript control. |
| Font > Superscript | Stock dialog | Cmd+. runs stock superscript in the frame while editing a formatted label. |
| Font > Numbered List | Missing | Tessera exposes no control for this setting. |
| Font > Bulleted List | Missing | Tessera exposes no control for this setting. |
| Font > Increase Indent | Stock dialog | Press Tab while editing a formatted list in the frame. Stock label editing handles the indent. |
| Font > Decrease Indent | Stock dialog | Press Shift+Tab while editing a formatted list in the frame. Stock label editing handles the outdent. |
| Font > Remove Format while editing | Missing | `diagrams:remove-format` calls stock `removeFormat` on selected cells outside label editing. Tessera exposes no remove-format control for a text selection in a label. |
| Font > HTML source toggle | Missing | Tessera exposes no control for this setting. |
| Font > Label position, nine placements | Stock dialog | Use Tessera's context menu → Edit style source for `labelPosition` / `verticalLabelPosition` / `align` / `verticalAlign` / `labelPerimeter`. |
| Font > Writing direction, automatic, horizontal or vertical | Stock dialog | Use Tessera's context menu → Edit style source for `textDirection`. |
| Font > Background mode, None, Solid or Transparent | Stock dialog | Use Tessera's context menu → Edit style source for `labelBackgroundColor` and `defaultLabelBackgroundColor`. |
| Font > Background color | Stock dialog | Use Tessera's context menu → Edit style source for `labelBackgroundColor` / `defaultLabelBackgroundColor`. |
| Font > Font color and visibility | Built | `ui/Inspector.tsx: Inspector` sets `fontColor`. Use Edit style source for `noLabel`. |
| Font > Border color | Stock dialog | Use Tessera's context menu → Edit style source for `labelBorderColor`. |
| Font > Shadow | Stock dialog | Use Tessera's context menu → Edit style source for `textShadow`. |
| Font > Style rule indicator and editor | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`), then open Style Rules → Edit in the stock dialog. The field-level rule indicator is absent. |
| Advanced > Word Wrap | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:word-wrap` to stock `wordWrap` through `index.ts: ACTS`. |
| Advanced > Formatted Text | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:formatted-text` to stock `formattedText` through `index.ts: ACTS`. |
| Advanced > Convert Labels to SVG | Stock dialog | Use Tessera's context menu → Edit style source for `convertToSvg` / `whiteSpace` / `svgWhiteSpace`. |
| Advanced > Auto Rotate Label | Stock dialog | Select an eligible connector or connector label and open the stock inline toolbar's connector options. Stock `InlineToolbar.addToggleOption` exposes Auto Rotate Label where supported. |
| Advanced > Autosize Text | Stock dialog | Use Tessera's context menu → Edit style source for `autosizeText` / `fontSize`. |
| Advanced > Fit Text to Shape | Stock dialog | Use Tessera's context menu → Edit style source for `shapeInside`. |
| Advanced > Label Width | Stock dialog | Use Tessera's context menu → Edit style source for `labelWidth`. |
| Advanced > Label Padding | Stock dialog | Use Tessera's context menu → Edit style source for `labelPadding`. |
| Advanced > Border Width | Stock dialog | Use Tessera's context menu → Edit style source for `labelBorderWidth`. |
| Opacity > Text opacity | Stock dialog | Use Tessera's context menu → Edit style source for `textOpacity`. |
| Spacing > Global | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Top | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Right | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Bottom | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Left | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Rich text > Line height | Missing | Tessera exposes no control for this setting. |
| Insert > Link | Missing | `ui/Inspector.tsx: LinkField` edits a cell link. No link insertion control for the text inside a label. |
| Insert > Image | Stock dialog | Drop a local image onto a formatted label while editing it or paste an image into the label. Stock `EditorUi.installCellEditorDropHandler` and `installImagePasteHandler` handle those routes. |
| Insert > Horizontal Rule | Missing | Tessera exposes no control for this setting. |
| Insert > Table size picker | Missing | Tessera exposes no control for this setting. |
| Table > Insert Column Before | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Insert Column After | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Delete Column | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Insert Row Before | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Insert Row After | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Delete Row | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Border Color | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Background Color | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Spacing | Missing | No HTML label-table controls. The rail inserts a graph table. |
| Table > Align Left | Missing | `ui/Inspector.tsx: Inspector` aligns a cell's label. Tessera lacks alignment controls for the HTML table inside the label. |
| Table > Align Center | Missing | `ui/Inspector.tsx: Inspector` aligns a cell's label. Tessera lacks alignment controls for the HTML table inside the label. |
| Table > Align Right | Missing | `ui/Inspector.tsx: Inspector` aligns a cell's label. Tessera lacks alignment controls for the HTML table inside the label. |
| Rich-text block properties > Top, right, bottom and left padding | Missing | Tessera exposes no control for this setting. |
| Rich-text block properties > Top, right, bottom and left margins | Missing | Tessera exposes no control for this setting. |
| Text actions > Copy Text Style | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:copy-text-style` to stock `copyTextStyle` through `index.ts: ACTS`. |
| Text actions > Paste Text Style | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:paste-text-style` to stock `pasteTextStyle` through `index.ts: ACTS`. |
| Text actions > Remove Format | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:remove-format` to stock `removeFormat` through `index.ts: ACTS`. |
| Text actions > Match Connector | Stock dialog | Select an eligible connector label and open Text → Match Connector in the stock inline toolbar (`InlineToolbar.showTextMenu`). |

## Format: arrange

| Stock function | Tessera | How |
|---|---|---|
| Order > To Front | Built | `ui/Inspector.tsx: Inspector` has the Bring to front control. `index.ts: ACTS` also exposes `diagrams:bring-to-front`. |
| Order > To Back | Built | `ui/Inspector.tsx: Inspector` has the Send to back control. `index.ts: ACTS` also exposes `diagrams:send-to-back`. |
| Order > Bring Forward | Stock dialog | Press Shift+F10 or Menu for stock Bring Forward on an eligible selection. The stock shortcut goes to the app. |
| Order > Send Backward | Stock dialog | Focus the canvas and press Cmd+Option+Shift+B to run stock `sendBackward`. |
| Size / Position > Width | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit Width for a vertex. |
| Size / Position > Height | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit Height for a vertex. |
| Size / Position > Autosize | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:autosize` to stock `autosize` through `index.ts: ACTS`. |
| Size / Position > Constrain Proportions | Stock dialog | Use Tessera's context menu → Edit style source for `aspect`. |
| Size / Position > Left / Line | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit Left for a vertex. The dialog covers vertices. |
| Size / Position > Top / Orthogonal | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit Top for a vertex. The dialog covers vertices. |
| Size / Position > Relative toggle | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and set Relative for a vertex. |
| Size / Position > Relative and orthogonal offsets | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit dX and dY for a vertex. The dialog covers vertices. |
| Size / Position > Move to Line Start, Center or Line End | Missing | Tessera exposes no control for this setting. |
| Size / Position > Automatic bounds | Stock dialog | Use Tessera's context menu → Edit style source for `transparentBounds`. |
| Group Padding > Global | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set a single `groupPadding` value. The stock Arrange panel also fits the group to its children on change. |
| Group Padding > Top | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set the top slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Group Padding > Right | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set the right slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Group Padding > Bottom | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set the bottom slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Group Padding > Left | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set the left slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Arrow > Width | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set `width` on an eligible arrow. |
| Arrow > Tapered arrow start width | Stock dialog | Use Tessera's context menu → Edit style source for `startWidth`. |
| Arrow > Tapered arrow end width | Stock dialog | Use Tessera's context menu → Edit style source for `endWidth`. |
| Line Start > Left | Missing | Tessera exposes no control for this setting. |
| Line Start > Top | Missing | Tessera exposes no control for this setting. |
| Line End > Left | Missing | Tessera exposes no control for this setting. |
| Line End > Top | Missing | Tessera exposes no control for this setting. |
| Waypoints > Left coordinate per waypoint | Missing | Tessera exposes no control for this setting. |
| Waypoints > Top coordinate per waypoint | Missing | Tessera exposes no control for this setting. |
| Direction > Reverse connector | Stock dialog | With an eligible connector selected, press Cmd+R in the frame or choose Reverse from the stock keyboard context menu. Both run stock `turn`. |
| Direction > Turn unconnected connector | Missing | `rotateEdge` is a distinct stock action. Cmd+R runs `turn`. |
| Direction > Self-loop side | Missing | Tessera exposes no control for this setting. |
| Rotation > Angle | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and set Rotation in the stock dialog. |
| Rotation > Turn shape | Stock dialog | Select a resizable shape and press Cmd+R in the frame to run stock `turn`. |
| Rotation > Style rule indicator and editor | Stock dialog | Run `diagrams:page-setup` (`commandTable.ts: STOCK_ACTIONS`), then open Style Rules → Edit in the stock dialog. The field-level rule indicator is absent. |
| Flip > Horizontal | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set `flipH`. |
| Flip > Vertical | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set `flipV`. |
| Align > Left | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for left alignment. |
| Align > Center | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for center alignment. |
| Align > Right | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for right alignment. |
| Align > Top | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for top alignment. |
| Align > Middle | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for middle alignment. |
| Align > Bottom | Built | `ui/Inspector.tsx: Inspector` calls the frame's `align` method for bottom alignment. |
| Align > Snap to Grid | Stock dialog | In the frame, press Shift+F10 or Menu with multiple editable cells, then choose Align → Snap to Grid. |
| Distribute > Horizontal | Built | `ui/Inspector.tsx: Inspector` calls the frame's `distribute` method for horizontal distribution. |
| Distribute > Vertical | Built | `ui/Inspector.tsx: Inspector` calls the frame's `distribute` method for vertical distribution. |
| Distribute > Spacing | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Distribute → Spacing with multiple editable cells. |
| Table > Insert Column Before | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Insert Column After | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Delete Column | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Insert Row Before | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Insert Row After | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Delete Row | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Merge Cells | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Unmerge Cells | Missing | The rail inserts a graph table. The table structure controls are absent. |
| Table > Collapsed Borders | Stock dialog | In `DiagramView.tsx: contextMenu`, choose Edit style source and set `tableRender=collapsed`. The stock toggle also converts the existing border sides. |
| Table > Row Stripes and color | Stock dialog | Use Tessera's context menu → Edit style source for `evenRowColor`. |
| Table > Column Stripes and color | Stock dialog | Use Tessera's context menu → Edit style source for `evenColumnColor`. |
| Selection actions > Group | Built | `ui/Inspector.tsx: Inspector` has the Group control. `index.ts: ACTS` also exposes `diagrams:group`. |
| Selection actions > Ungroup | Built | `ui/Inspector.tsx: Inspector` has the Ungroup control. `index.ts: ACTS` also exposes `diagrams:ungroup`. |
| Selection actions > Remove from Group | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:remove-from-group` to stock `removeFromGroup` through `index.ts: ACTS`. |
| Selection actions > Edit Layout | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-layout` to stock `editLayout` through `index.ts: ACTS`. |
| Selection actions > Edit Outline | Missing | No outline editor for existing cells. |
| Selection actions > Copy Size | Stock dialog | In the frame, Option+Shift+F copies size and Option+Shift+V pastes it. |
| Selection actions > Paste Size | Stock dialog | In the frame, Option+Shift+F copies size and Option+Shift+V pastes it. |
| Selection actions > Swap | Missing | Tessera exposes no control for this setting. |
| Reset > Waypoints | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:clear-waypoints` to stock `clearWaypoints` through `index.ts: ACTS`. |
| Reset > Label Positions | Stock dialog | Select an eligible connector or connector label and choose Reset Label Positions in the stock inline toolbar. |
| Reset > Connection Points | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:clear-anchors` to stock `clearAnchors` through `index.ts: ACTS`. |
| Selection actions > Lock/Unlock | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:lock-unlock` to stock `lockUnlock` through `index.ts: ACTS`. |
| Selection actions > Explore | Missing | No equivalent selection viewer. Tessera has zoom to selection. |

## Shortcuts

These rows use stock Mac keys, Tessera's default keymap and canvas focus unless a row specifies a different context. `session.ts: DiagramSession.pushKeys` sends the first chords of applicable app bindings to `frame/bridge.ts: api.setClaimedKeys`. The frame's capture listener `onKeyDown` stops claimed events and sends them to `DiagramSession.forwardKey`, which checks the claims again and dispatches a keydown on the iframe element for the app. While an app chord is pending, the bridge also forwards normalizable continuation keys. Other keys stay in the frame for the engine or browser. In a label, form control or stock dialog outside a pending chord, the bridge forwards only claimed Cmd/Ctrl events and leaves literal lowercase `z`, `a`, `c`, `v`, `x`, `b`, `i` and `u` in the frame. Stock handlers depend on focus, selection and editing state.

| Stock function | Tessera | How |
|---|---|---|
| ⌥⇧Y · `synchronize` | Missing | Stays in the frame. Stock `synchronize` expects a stock file. Tessera listens for vault changes. |
| ⌘S · `save` | Missing | Stays in the frame. The stock file flow has no vault writer. `session.ts: DiagramSession.flush` saves the vault file on autosave or close. |
| ⌘⇧S · `saveAs` | Missing | Stays in the frame. The stock file flow has no vault writer. `session.ts: DiagramSession.flush` saves the vault file on autosave or close. |
| ⌘P · `print` | Missing | The app handles Cmd+P through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `switcher:open`. Stock print receives no key. |
| ⌘S in save-and-exit mode · `saveAndExit` | Missing | Stays in the frame. Tessera leaves stock embed save-and-exit mode off. Closing the diagram tab calls `session.ts: DiagramSession.dispose` and flushes edits. |
| ⌘Z · `undo` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:undo`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧Z or ⌘Y · `redo` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:redo`. `index.ts: ACTS` runs the diagram command. |
| ⌘X · `cut` | Stock dialog | Stays in the frame for stock `cut`. Tessera also has a pointer context-menu entry. |
| ⌘C · `copy` | Stock dialog | Stays in the frame for stock `copy`. Tessera also has a pointer context-menu entry. |
| ⌘⌥X · `copyAsImage` | Missing | Stays in the frame. Native clipboard write is denied by `engine.ts`. |
| ⌘⌥⇧X · `copyAsSvg` | Missing | Stays in the frame. Native clipboard write is denied by `engine.ts`. |
| ⌘V · `paste` | Stock dialog | Stays in the frame for stock `paste`. Tessera also has a pointer context-menu entry. |
| ⌫ or ⌦ · `delete` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:delete`. `index.ts: ACTS` runs the diagram command. |
| ⌘D · `duplicate` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:duplicate`. `index.ts: ACTS` runs the diagram command. |
| ⌘F · `findReplace` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:find`. `index.ts: ACTS` opens `ui/FindBar.tsx: FindBar`, which includes Replace. |
| ⌘M · `editData` | Stock dialog | Stays in the frame for stock `editData`. |
| ⌥⇧T · `editTooltip` | Stock dialog | Stays in the frame for stock `editTooltip`. |
| ⌥⇧N · `editNote` | Stock dialog | Stays in the frame for stock `editNote`. |
| ⌘E · `editStyle` | Stock dialog | Stays in the frame for stock `editStyle`. |
| ⌘⇧M · `editGeometry` | Missing | The app handles Cmd+Shift+M through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:toggle-minimap`. The palette command `diagrams:edit-geometry` opens Edit Geometry. |
| ⌥⇧K · `editConnectionPoints` | Stock dialog | Stays in the frame for stock `editConnectionPoints`. |
| F2 · `edit` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `app:rename-file`. For the label, use Enter on a selected cell or the app's Edit label command. |
| ⌥⇧L · `editLink` | Stock dialog | Stays in the frame for stock `editLink`. |
| ⌘⇧I · `selectVertices` | Stock dialog | Stays in the frame for stock `selectVertices`. |
| ⌘⇧E · `selectEdges` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `file-explorer:open`. Use the stock keyboard context menu on an empty canvas to select edges. |
| ⌘A · `selectAll` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:select-all`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧A · `selectNone` | Stock dialog | Stays in the frame for stock `selectNone`. |
| ⌘L · `lockUnlock` | Stock dialog | Stays in the frame for stock `lockUnlock`. |
| ⌘⇧P · `format` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `command-palette:open`. The app style panel has its own toggle command. |
| ⌘⇧O · `outline` | Stock dialog | Stays in the frame for stock `outline`. |
| ⌥⇧U · `textOutline` | Stock dialog | Stays in the frame for stock `textOutline`. |
| ⌘⇧L · `layers` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:toggle-layers`. `index.ts: ACTS` runs the diagram command. |
| ⌘K · `tags` | Missing | App claims Cmd+K as a chord prefix. The stock Tags action does not receive it. |
| ⌘⇧K · `toggleShapes` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:toggle-library`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧G · `grid` | Stock dialog | Stays in the frame for stock `grid`. |
| ⌥⇧A · `connectionArrows` | Stock dialog | Stays in the frame for stock `connectionArrows`. |
| ⌥⇧O · `connectionPoints` | Stock dialog | Stays in the frame for stock `connectionPoints`. |
| Home · `resetView` | Stock dialog | Stays in the frame for stock `resetView`. |
| ⌘+ or ⌘= · `zoomIn` | Missing | The app claims Cmd+= and Cmd+Shift+= for `window:zoom-in`. |
| ⌘ with keypad + · `zoomIn` | Missing | The app handles a keypad event whose key is `+` through `window:zoom-in`. `src/core/keybindings/keys.ts: eventToChord` normalizes that character to the app's zoom binding. Unrecognized key values stay in the frame. |
| ⌘− · `zoomOut` | Missing | The app claims Cmd+- for `window:zoom-out`. |
| ⌘ with keypad − · `zoomOut` | Missing | The app handles a keypad event whose key is `-` through `window:zoom-out`. `src/core/keybindings/keys.ts: eventToChord` normalizes that character to the app's zoom binding. Unrecognized key values stay in the frame. |
| V · `selectTool` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:select-tool`. `index.ts: ACTS` runs the diagram command. |
| H · `handTool` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:hand-tool`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧H · `fitWindow` | Stock dialog | Stays in the frame for stock `fitWindow`. |
| ⌘J · `fitPage` | Stock dialog | Stays in the frame for stock `fitPage`. |
| ⌘⇧J · `fitTwoPages` | Stock dialog | Stays in the frame for stock `fitTwoPages`. |
| ⌘0 · `customZoom` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `window:reset-zoom`. |
| ⌘⇧F · `toFront` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `global-search:open`. |
| ⌘⇧B · `toBack` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `backlinks:open`. |
| ⌘⌥⇧F · `bringForward` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `global-search:replace`. |
| ⌘⌥⇧B · `sendBackward` | Stock dialog | Stays in the frame for stock `sendBackward`. |
| ⌘R · `turn` | Stock dialog | Stays in the frame for stock `turn`. |
| ⇧Home · `home` | Stock dialog | Stays in the frame for stock `home`. |
| ⌘⇧Home · `exitGroup` | Stock dialog | Stays in the frame for stock `exitGroup`. |
| ⌘⇧End · `enterGroup` | Stock dialog | Stays in the frame for stock `enterGroup`. |
| ⌘End · `expand` | Stock dialog | Stays in the frame for stock `expand`. |
| ⌘Home · `collapse` | Stock dialog | Stays in the frame for stock `collapse`. |
| ⌘↩ with an empty selection · `showShapePicker` | Stock dialog | Stays in the frame for stock `showShapePicker`. |
| D · `insertRectangle` | Stock dialog | Stays in the frame for stock `insertRectangle`. |
| F · `insertEllipse` | Stock dialog | Stays in the frame for stock `insertEllipse`. |
| R · `insertRhombus` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:insert-rectangle`. Use the app's shape library for a diamond. |
| C · `insertEdge` | Stock dialog | Stays in the frame for stock `insertEdge`. |
| S · `insertNote` | Stock dialog | Stays in the frame for stock `insertNote`. |
| A · `insertText` | Stock dialog | Stays in the frame for stock `insertText`. |
| L · `insertLink` | Stock dialog | Stays in the frame for stock `insertLink`. |
| ⌘⌥T · `runLastLayout` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `workspace:close-others`. |
| ⌘G · `group` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:group`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧U · `ungroup` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:ungroup`. `index.ts: ACTS` runs the diagram command. |
| ⌥⇧R · `clearWaypoints` | Stock dialog | Stays in the frame for stock `clearWaypoints`. |
| ⌘⇧Y · `autosize` | Stock dialog | Stays in the frame for stock `autosize`. |
| ↩ · `keyPressEnter` (edit selected label or fit diagram) | Stock dialog | Stays in the frame for stock `keyPressEnter`. |
| ⌘↩ with a selection · `ctrlEnter` (duplicate cells or table rows) | Stock dialog | Stays in the frame for stock `ctrlEnter`. |
| ⇧↩ · `focusFormatPanel` | Missing | Stays in the frame. The stock format panel is hidden by `frame/frame.css` and the key cannot focus the app inspector. |
| ⌘⇧↩ in a tree · `addChild` | Stock dialog | Stays in the frame for stock `addChild`. |
| ⌘⌥↩ in a tree · `addParent` | Stock dialog | Stays in the frame for stock `addParent`. |
| ⌘↩ in a tree · `addSibling` (after) | Stock dialog | Stays in the frame for stock `addSibling`. |
| ⇧↩ in a tree · `addSibling` (before) | Stock dialog | Stays in the frame for stock `addSibling`. |
| Tab · `moveTabFocus` / `selectCell` (`insertTab` or indent while editing) | Stock dialog | Stays in the frame for stock tab navigation and label editing. Hidden stock regions have no visible tab stops. |
| ⇧Tab · `moveTabFocus` / `selectParentOrPreviousCell` (apply or outdent while editing) | Stock dialog | Stays in the frame for stock tab navigation and label editing. Hidden stock regions have no visible tab stops. |
| ⌥Tab · `selectParentCell` (`stopEditing` while editing) | Stock dialog | Stays in the frame for stock parent selection or ending label editing. |
| Esc · `escape` (cancel or clear selection) | Stock dialog | Stays in the frame for stock `escape`. |
| ⇧F10 or Menu key · `showContextMenu` | Stock dialog | Stays in the frame. Stock `EditorUi.showContextMenu` calls `popupMenuHandler.popup` directly, bypassing the bridge's pointer-trigger override. |
| / · `openSearch` | Missing | Stays in the frame. The stock Omnibox is disabled for the frame's Kennedy theme. |
| ⌘⌥P · `searchActions` | Missing | Stays in the frame. The stock Omnibox is disabled for the frame's Kennedy theme. |
| End · `refresh` | Stock dialog | Stays in the frame for stock graph refresh. This refreshes the stock graph. |
| ⌘⌫ or ⌘⌦ · `deleteAll` | Stock dialog | Stays in the frame for stock `deleteAll`. |
| ⇧⌫ or ⇧⌦ · `deleteLabels` | Stock dialog | Stays in the frame for stock `deleteLabels`. |
| ⌘⇧V · Plain-text paste handler | Stock dialog | Stays in the frame. The app's Cmd+Shift+V applies only in Markdown view. |
| ⌘B · `bold` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `app:toggle-left-sidebar`. Plain Cmd+B stays in the frame inside a label and can format its text. |
| ⌘I · `italic` | Stock dialog | Stays in the frame for stock label formatting. |
| ⌘U · `underline` | Stock dialog | Stays in the frame for stock label formatting. |
| ⌘. · `superscript` | Stock dialog | Stays in the frame for stock label formatting. |
| ⌘, · `subscript` | Missing | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `app:open-settings`. Cmd+, has no label-editing exemption in `frame/bridge.ts: onKeyDown`. |
| ⌘⇧[ or ⌘⇧keypad − · `decreaseFontSize` | Stock dialog | Stays in the frame for stock `decreaseFontSize`. |
| ⌘⇧] or ⌘⇧keypad + · `increaseFontSize` | Stock dialog | Cmd+Shift+] stays in the frame and runs stock `increaseFontSize`. If the keypad event reports `+`, `src/core/keybindings/keys.ts: eventToChord` normalizes it to Cmd+Shift+= and the app runs `window:zoom-in`. |
| ⌘⇧D · `setAsDefaultStyle` | Stock dialog | Stays in the frame for stock `setAsDefaultStyle`. |
| ⌘⇧R · `clearDefaultStyle` | Stock dialog | Stays in the frame for stock `clearDefaultStyle`. |
| ⌘⇧6 · `adaptiveColors` | Stock dialog | Stays in the frame and opens the stock Adaptive Colors window. |
| ⌥C or ⌥⇧Q · `copyStyle` | Stock dialog | Stays in the frame. Stock binds the Option+Shift variant in its editor initialization. Tessera also gives whole-style copy and paste its own Cmd+Option bindings. Plain Option+C depends on stock platform handling. |
| ⌥V or ⌥⇧W · `pasteStyle` | Stock dialog | Stays in the frame. Stock binds the Option+Shift variant in its editor initialization. Tessera also gives whole-style copy and paste its own Cmd+Option bindings. Plain Option+V depends on stock platform handling. |
| ⌘⌥C · `copyTextStyle` | Missing | The app handles the canvas key through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:copy-style` for the whole cell style. The key stays in the frame while editing if the event reports lowercase `c`. |
| ⌘⌥V · `pasteTextStyle` | Missing | The app handles the canvas key through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:paste-style` for the whole cell style. The key stays in the frame while editing if the event reports lowercase `v`. |
| ⌥⇧F · `copySize` | Stock dialog | Stays in the frame for stock `copySize`. |
| ⌥⇧V · `pasteSize` | Stock dialog | Stays in the frame for stock `pasteSize`. |
| ⌥⇧B · `copyData` | Stock dialog | Stays in the frame for stock `copyData`. |
| ⌥⇧E · `pasteData` | Stock dialog | Stays in the frame for stock `pasteData`. |
| ⌥⇧D · `describeSelection` | Stock dialog | Stays in the frame for stock `describeSelection`. |
| ⌥⇧P · `selectParent` | Stock dialog | Stays in the frame for stock `selectParent`. |
| ⌥⇧C · `selectChildren` | Stock dialog | Stays in the frame for stock `selectChildren`. |
| ⌥⇧X · `selectDescendants` | Stock dialog | Stays in the frame for stock `selectDescendants`. |
| ⌥⇧S · `selectSiblings` | Stock dialog | Stays in the frame for stock `selectSiblings`. |
| Arrow keys with a selection · `nudge` (move cells or reorder stack items) | Stock dialog | Stays in the frame for stock `nudge`. |
| Arrow keys in a tree · `selectCell` (navigate tree nodes) | Stock dialog | Stays in the frame for stock `selectCell`. |
| ⇧Arrow keys with a selection · `nudge` (move by grid spacing) | Stock dialog | Stays in the frame for stock `nudge`. |
| ⌥Arrow keys with a selection · `selectCellInDirection` | Stock dialog | Stays in the frame for stock `selectCellInDirection`. |
| ⌥⇧Arrow keys with a selected shape · `connectVertex` (clone and connect) | Stock dialog | Stays in the frame for stock `connectVertex`. |
| ⌘Arrow keys with a selection · `nudge` (resize) | Stock dialog | Stays in the frame for stock `nudge`. |
| ⌘⇧Arrow keys with a selection · `nudge` (resize by grid spacing) | Stock dialog | Stays in the frame for stock `nudge`. |
| ⇧Arrow keys with an empty selection · `focusTabStopInDirection` | Stock dialog | Stays in the frame for stock `focusTabStopInDirection`. |
| ⌘← or ⌘→ with an empty selection · `selectNextPage` (previous or next page) | Stock dialog | Stays in the frame for stock `selectNextPage`. |
| ⌘↑ or ⌘↓ with an empty selection · `selectPage` (first or last page) | Stock dialog | Stays in the frame for stock `selectPage`. |
| ⌘⇧← or ⌘⇧→ with an empty selection · `movePage` (one position earlier or later) | Stock dialog | Stays in the frame for stock `movePage`. |
| ⌘⇧↑ or ⌘⇧↓ with an empty selection · `movePage` (first or last position) | Stock dialog | Stays in the frame for stock `movePage`. |
| ⌘⇧Page Up · `previousPage` | Stock dialog | Stays in the frame for stock `previousPage`. |
| ⌘⇧Page Down · `nextPage` | Stock dialog | Stays in the frame for stock `nextPage`. |

## Not built

- File operations and export. Source picker, browser storage, URL open and import, recent-list reset, manual sync, Save, Save As and the autosave toggle, custom libraries, file properties, presentation, Explore and print. Export gaps include last-used settings, JPEG, WebP, animation, VSDX, HTML and JSON.
- View and Extras. Tags, Data, Action, Scratchpad and In This Diagram panels. Tool rail and page tab visibility, page scale, measurement units, animation and wheel-zoom toggles, fullscreen, six zoom presets and custom zoom. High contrast, stock theme choices, math typesetting, Configuration and All Settings.
- Arrange. Diagram templates, table size and title options, table containers, row and column editing, merge and unmerge. Diagram styling, layout settings, repeat layout, outline editing, org chart, balloon tree, mind map, parallel connector spacing and stock Tidy Up.
- Style. Format search, general section toggles, selection presets, SVG recoloring, shape-specific fills and effects, copy as text, custom libraries, shape property editors, grid color and whole-diagram presets, rounding, sketch and shadow.
- Text. Rich-text block styles, justification, subscript, lists, remove format during editing, HTML source, line height, link and horizontal rule insertion, HTML table insertion and editing, block padding and margins.
- Geometry. Exact line endpoint and waypoint coordinates, line-label positioning presets, turning disconnected connectors, self-loop placement, swapping geometry and selection Explore.
- Shortcuts. Stock file keys, image and SVG copy, the keys that the app claims for a different command and the shortcuts for focusing the stock format panel or opening its search. The Shortcuts table lists each affected key.
