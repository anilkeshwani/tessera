# Diagram parity

The 628 rows for stock draw.io 32.8.3 include 391 Built, 183 Stock dialog, 44 Not applicable, 7 Missing and 3 Out of scope. Not applicable rows give the reason the stock function has no place in a vault editor. Stock dialog covers routes through the stock editor's dialogs, menus or keyboard handlers. Built includes commands registered in `commandTable.ts: STOCK_ACTIONS`. The How column gives the entry point and any limits of partial coverage. Paths are relative to `src/features/diagrams/` unless they start with `src/`. Arrange includes Insert, which the stock + toolbar repeats. Format: style includes the shared Format controls and the settings shown with no selection.

## File

| Stock function | Tessera | How |
|---|---|---|
| New | Built | `index.ts: diagramsFeature.setup` registers `diagrams:new` to create and open a vault diagram. |
| Open from | Not applicable | Tessera opens diagrams from the vault through the file list, the quick switcher and links. |
| Open from > Browser | Not applicable | Tessera opens and saves diagrams in the vault; the frame has no browser storage. |
| Open from > Device | Built | Drop the file into the vault through `src/features/core/fileExplorer.tsx: FileExplorerPane.onDrop` and `src/features/core/fileActions.ts: importFiles`, then open the copy through the diagram view registered by `index.ts: diagramsFeature.setup`. |
| Open from > URL | Not applicable | Loading from a URL is a network request; the editor makes none. |
| Open Recent | Built | The new-tab view lists and opens recent vault files, including diagrams, in `src/features/core/viewers.tsx: EmptyView`. |
| Open Recent > Recent diagram | Built | The new-tab view lists and opens recent vault files, including diagrams, in `src/features/core/viewers.tsx: EmptyView`. |
| Open Recent > Reset | Not applicable | Recent files are the app's own list in the quick switcher. |
| Synchronize / Refresh | Not applicable | The editor reloads a diagram when the vault reports a change on disk. |
| Save | Built | `diagrams:save-now` (Mod+S) writes at once; every edit also saves 500 ms after the last change, once the pointer is up and the input and view have been quiet for 800 ms, and at most 10 s after the first unsaved edit. |
| Save As | Built | `diagrams:save-copy` writes a copy under a new vault name; the editor stays on the original. |
| Autosave | Not applicable | Every edit saves to the vault, so search, links and sync never see a stale file. |
| Rename | Built | `src/features/core/coreCommands.ts: coreCommandsFeature` registers `app:rename-file`. |
| Make a Copy | Built | `src/features/core/coreCommands.ts: coreCommandsFeature` registers `app:duplicate-file`, which duplicates the saved vault file and opens the copy. |
| Upload | Out of scope | Publishes or shares the diagram through the stock web editor. |
| Presentation Mode | Built | `diagrams:present` (Mod+Alt+Enter): the app container goes fullscreen with page controls; the frame stays without the fullscreen permission. |
| Explore | Built | `diagrams:explore-mode` runs stock `exploreMode`. |
| Import from | Built | `DiagramView.tsx: moreMenu` opens Tessera's device picker through `index.ts: importForeign`, with Visio, Gliffy and Lucidchart inputs. |
| Import from > Browser | Not applicable | Tessera opens and saves diagrams in the vault; the frame has no browser storage. |
| Import from > Device | Built | `index.ts: importForeign` inserts a picked Visio, Gliffy or Lucidchart file through `frame/extensions.ts: importForeign`. The file picker covers these converters. |
| Import from > URL | Not applicable | Loading from a URL is a network request; the editor makes none. |
| Export (`simpleExport`) | Built | More → Export in `DiagramView.tsx: moreMenu` opens `ui/ExportDialog.tsx: ExportDialog`. |
| Export (`lastExport`) | Built | `diagrams:export-again` repeats the last export with its remembered options. |
| Export as | Built | More → Export in `DiagramView.tsx: moreMenu` opens `ui/ExportDialog.tsx: ExportDialog`. |
| Export as > PNG | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports PNG. |
| Export as > JPEG | Built | The export dialog writes JPEG with quality and scale, remembered per format. |
| Export as > WebP | Built | The export dialog writes WebP with quality and scale, remembered per format. |
| Export as > Animation | Missing | Not built: an animated export needs a frame recorder for stock page animations. Still images export in every format. |
| Export as > SVG | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports SVG. |
| Export as > PDF | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports PDF with raster pages; `pdf.ts: buildPdf` adds a link area over each shape with a web or mail link. Pages are not vector. |
| Export as > VSDX | Missing | Not built: stock 32.8.3 ships no VSDX writer in the files Tessera vendors, and a writer is a separate project. |
| Export as > HTML | Built | The export dialog writes an offline HTML page with the diagram and its web links. |
| Export as > XML | Built | `ui/ExportDialog.tsx: ExportDialog.render` exports Diagram, which exports XML with the .drawio extension. |
| Export as > URL | Out of scope | Publishes or shares the diagram through the stock web editor. |
| Export as > JSON | Not applicable | The `.drawio` file is the data. Stock JSON export serves stock embed hosts. |
| New Library | Built | `diagrams:new-library` and "New library…" in the shape panel create a `.drawiolib` file in the vault. |
| New Library > Browser | Not applicable | Tessera opens and saves diagrams in the vault; the frame has no browser storage. |
| New Library > Device | Not applicable | Libraries are vault files, and the vault is the device storage. |
| Open Library from | Built | `diagrams:open-library` lists `.drawiolib` files and library `.xml` files in the vault. |
| Open Library from > Browser | Not applicable | Tessera opens and saves diagrams in the vault; the frame has no browser storage. |
| Open Library from > Device | Not applicable | Libraries are vault files, and the vault is the device storage. |
| Open Library from > URL | Not applicable | Loading from a URL is a network request; the editor makes none. |
| Properties | Built | `diagrams:properties` shows the file, its format and contents and the compression setting. |
| Page Setup | Built | `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Print | Built | `diagrams:print` (Mod+Alt+P) opens print options: pages, selection, paper, fit and background. Electron prints vector PDF; the web uses the browser print dialog. |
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
| Copy as Image | Built | `diagrams:copy-as-image` writes a PNG of the selection, or the page, to the clipboard from the app. |
| Copy as SVG | Built | `diagrams:copy-as-svg` writes the SVG of the selection, or the page, to the clipboard from the app. |
| Paste | Built | `DiagramView.tsx: contextMenu` runs stock `paste` from Tessera's canvas menu. |
| Delete | Built | `index.ts: ACTS` exposes `diagrams:delete`. |
| Duplicate | Built | `index.ts: ACTS` exposes `diagrams:duplicate`. |
| Find/Replace | Built | `DiagramView.tsx: moreMenu` opens `ui/FindBar.tsx: FindBar`. The Replace controls call `frame/bridge.ts: api.replace`, which uses `frame/findReplace.ts: replaceLabels` on the current page. |
| Edit Data | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-data` to stock `editData` through `index.ts: ACTS`. |
| Edit Tooltip | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-tooltip` to stock `editTooltip` through `index.ts: ACTS`. |
| Edit Note | Stock dialog | Focus the canvas and press Option+Shift+N to run stock `editNote`. |
| Edit Style | Built | `diagrams:edit-style`, the context menu's Edit style source and the engine's Cmd+E open Tessera's dialog (`ui/StyleDialogs.tsx: openEditStyle`), one style entry per line, applied to every selected cell in one undo step (`frame/styleSource.ts`). |
| Edit Geometry | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-geometry` to stock `editGeometry` through `index.ts: ACTS`. |
| Edit Polygon | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Edit Polygon on a selected editable polygon. |
| Edit Connection Points | Built | `diagrams:edit-connection-points` and the engine's Option+Shift+K open Tessera's dialog (`ui/StyleDialogs.tsx: openConnectionPoints`): a preview, a table of points (position in percent, offset in points, on the outline), add, remove, default points and whether connectors attach. Stock's drag-to-place preview canvas is not built. |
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
| Tags | Built | `diagrams:toggle-tags` shows the tags panel: filter by tag and tag the selection. |
| Find/Replace | Built | `DiagramView.tsx: moreMenu` opens `ui/FindBar.tsx: FindBar`. The Replace controls call `frame/bridge.ts: api.replace`, which uses `frame/findReplace.ts: replaceLabels` on the current page. |
| Data | Built | `diagrams:edit-data` (Mod+Alt+M) opens Tessera's data dialog: properties, tags, tooltip and placeholders. |
| Action | Built | `diagrams:edit-link` (Alt+Shift+L) edits links and link actions (`ui/LinkDialog.tsx`, `linkActions.ts`). |
| Animation | Stock dialog | `diagrams:page-animation` opens the stock animation dialog. |
| Search Shapes | Built | Search in `ui/Library.tsx: Library` calls `librarySearch`. There is no separate toggle for its search field. |
| Scratchpad | Built | The shape panel's Scratchpad, stored in `.tessera/diagrams/scratchpad.drawiolib`; `diagrams:add-to-scratchpad` adds the selection. |
| In This Diagram | Built | The shape panel's "In this diagram" section lists the shapes on the page. |
| Shapes | Built | `DiagramView.tsx: rail` toggles `Library`. |
| Tool Rail | Built | `diagrams:toggle-rail` shows or hides the tool rail; the choice persists. |
| Page View | Built | `DiagramView.tsx: moreMenu` runs the matching stock toggle. The Page group of `ui/Inspector.tsx: Inspector` also has it. |
| Page Scale | Built | Page scale is a field in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Units | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Points | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Inches | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Millimeters | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Centimeters | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Meters | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Page Tabs | Built | `diagrams:toggle-pages` shows or hides the page strip; the choice persists. |
| Ruler | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-ruler` to stock `ruler` through `index.ts: ACTS`. |
| Tooltips | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-tooltips` to stock `tooltips` through `index.ts: ACTS`. |
| Animations | Built | Animations is a switch in `diagrams:editor-settings`. |
| Zoom with Mouse Wheel | Built | Zoom with mouse wheel is a switch in `diagrams:editor-settings`. |
| Grid | Built | `DiagramView.tsx: moreMenu` runs the matching stock toggle. The Page group of `ui/Inspector.tsx: Inspector` also has it. |
| Guides | Built | `diagrams:toggle-guides`, also a switch in `diagrams:editor-settings`. |
| Connection Arrows | Stock dialog | Focus the canvas and press Option+Shift+A to run stock `connectionArrows`. |
| Connection Points | Stock dialog | Focus the canvas and press Option+Shift+O to run stock `connectionPoints`. |
| Reset View | Stock dialog | Focus the canvas and press Home to run stock `resetView`. Tessera's Reset zoom command sets the scale to 100%. |
| Zoom In | Built | `DiagramView.tsx: DiagramView` has canvas plus and minus buttons. The app also binds plain = and -. |
| Zoom Out | Built | `DiagramView.tsx: DiagramView` has canvas plus and minus buttons. The app also binds plain = and -. |
| Select | Built | `DiagramView.tsx: rail` supplies Select and Hand. |
| Interact / Hand | Built | `DiagramView.tsx: rail` supplies Select and Hand. |
| Read-only | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:read-only` to stock `readOnly` through `index.ts: ACTS`. |
| Fullscreen | Built | `diagrams:focus-mode` hides the app around the editor and makes the app container fullscreen. |
| Zoom toolbar > Reset View | Stock dialog | Focus the canvas and press Home to run stock `resetView`. Tessera's Reset zoom command sets the scale to 100%. |
| Zoom toolbar > Fit Window | Built | `DiagramView.tsx: zoomMenu` calls `zoom("fit")` once. Press Cmd+Shift+H in the frame for stock Fit Window mode. |
| Zoom toolbar > 25% | Built | The zoom menu on the zoom control lists 25% to 400%. |
| Zoom toolbar > 50% | Built | `DiagramView.tsx: zoomMenu` sets the canvas to this percentage. |
| Zoom toolbar > 75% | Built | The zoom menu lists 75%. |
| Zoom toolbar > 100% | Built | `DiagramView.tsx: zoomMenu` sets the canvas to this percentage. |
| Zoom toolbar > 125% | Built | The zoom menu lists 125%. |
| Zoom toolbar > 150% | Built | The zoom menu lists 150%. |
| Zoom toolbar > 200% | Built | `DiagramView.tsx: zoomMenu` sets the canvas to this percentage. |
| Zoom toolbar > 300% | Built | The zoom menu lists 300%. |
| Zoom toolbar > 400% | Built | The zoom menu lists 400%. |
| Zoom toolbar > Fit Page Width | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:fit-page-width` to stock `fitPageWidth` through `index.ts: ACTS`. |
| Zoom toolbar > Fit Page | Stock dialog | Focus the canvas and press Cmd+J to run stock `fitPage`. With page view off, stock first toggles it on. |
| Zoom toolbar > Two Pages | Stock dialog | Focus the canvas and press Cmd+Shift+J to run stock `fitTwoPages`. With page view off, stock first toggles it on. |
| Zoom toolbar > Custom Zoom | Built | `diagrams:custom-zoom` and "Custom…" in the zoom menu take a percentage from 5 to 1600. |
| Zoom toolbar > Outline | Built | `DiagramView.tsx: moreMenu` toggles the minimap through `frame/bridge.ts: minimap`. |
| Zoom toolbar > Fullscreen | Built | `diagrams:focus-mode`. |

## Arrange

| Stock function | Tessera | How |
|---|---|---|
| To Front | Built | `ui/Inspector.tsx: Inspector` has the Bring to front control. `index.ts: ACTS` also exposes `diagrams:bring-to-front`. |
| To Back | Built | `ui/Inspector.tsx: Inspector` has the Send to back control. `index.ts: ACTS` also exposes `diagrams:send-to-back`. |
| Bring Forward | Stock dialog | Press Shift+F10 or Menu for stock Bring Forward on an eligible selection. The stock shortcut goes to the app. |
| Send Backward | Stock dialog | Focus the canvas and press Cmd+Option+Shift+B to run stock `sendBackward`. |
| Direction | Stock dialog | The stock style editor supports both flip keys. Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) for a numeric angle. |
| Direction > Flip Horizontal | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set `flipH`. |
| Direction > Flip Vertical | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set `flipV`. |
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
| Navigation > Collapsible | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `collapsible` as a raw style key. |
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
| Insert > Template | Built | `diagrams:insert-template` opens the template chooser with the stock templates (CC BY 4.0) and Tessera's own; `diagrams:new-from-template` starts a new file from one. |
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
| Insert > Table > Rows × columns | Built | `diagrams:insert-table` opens a rows by columns picker (`ui/TablePicker.tsx`). |
| Insert > Table > Title | Built | The table picker's "Title row" switch. |
| Insert > Table > Container | Built | The table picker's "Container" switch. |
| Insert > Table > Insert Column Before | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Insert Column After | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Delete Column | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Insert Row Before | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Insert Row After | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Delete Row | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Merge Cells | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Table > Unmerge Cells | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Insert > Advanced | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced. |
| Insert > Advanced > From Text | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced → From Text. |
| Insert > Advanced > PlantUML | Out of scope | PlantUML import is outside scope. |
| Insert > Advanced > SQL | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced → SQL. |
| Insert > Advanced > CSV | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Advanced → CSV. |
| Insert > Advanced > Create Shape | Stock dialog | In the frame, press Shift+F10 or Menu with an empty selection, then choose Insert → Shape to open the stock stencil editor. |
| Insert > Advanced > Edit Diagram | Stock dialog | More → Edit diagram source in `DiagramView.tsx: moreMenu` or Diagram: edit source in `index.ts: ACTS` runs stock `editDiagram`. |
| Layout | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers a layout picker with preview and apply. |
| Layout > Arrange My Diagram / Choose Layout | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers a layout picker with preview and apply. |
| Layout > Style My Diagram | Built | With nothing selected, the style panel's Diagram style group applies a style preset to every shape on the page in one undo step. |
| Layout > Layout Settings | Built | `diagrams:arrange-layout` opens the layout dialog with each layout's settings. |
| Layout > Run Last Layout | Built | `diagrams:run-last-layout` runs stock `runLastLayout`. |
| Layout > Edit Layout | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-layout` to stock `editLayout` through `index.ts: ACTS`. |
| Layout > Edit Outline | Stock dialog | `diagrams:edit-outline` opens the stock outline editor. |
| Layout > Vertical Flow | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Flow down. |
| Layout > Horizontal Flow | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Flow right. |
| Layout > Vertical Tree | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Tree down. |
| Layout > Horizontal Tree | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Tree right. |
| Layout > Radial Tree | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers ELK radial. This uses the ELK radial layout. |
| Layout > Organic | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Organic. |
| Layout > Org Chart | Missing | Not built: the layout is `js/orgchart.min.js` in the same pinned archive (556,653 bytes, SHA-256 `68e069779f6a9e345f25bfe610e0f2a05690e747602ea8ea55469d06ca92f5f5`). It bundles the Bridge.NET runtime and an OrgChart.Layout assembly, and the archive includes no license texts for them, so it stays unvendored and unbuilt. |
| Layout > Circle | Built | `ui/ArrangeDialogs.tsx: openArrangeLayout` offers Circle. |
| Layout > Balloon Tree | Built | `diagrams:balloon-tree-layout`. |
| Layout > Mindmap | Built | `diagrams:mindmap-layout`. |
| Layout > Orthogonal Routing | Built | `index.ts: ACTS` exposes Route around shapes, using `frame/bridge.ts: route` and libavoid. Applies one pass. |
| Layout > Parallels | Built | `diagrams:parallels-layout`. |
| Layout > Custom | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:run-layout` to stock `runLayout` through `index.ts: ACTS`. |
| Tidy Up | Stock dialog | `diagrams:tidy-up` (More > Arrange menu, `ui/menus.ts`) loads the extension bundle and opens stock's Tidy Up window in the frame (`frame/bridge.ts: tidyUp`), placed inside the app's toolbar and zoom insets. Picking a result is one undo step; nothing reaches the network (`diagrams_extensions.spec.ts`). |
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
| Appearance > High Contrast | Not applicable | Tessera skins and the system contrast setting set the interface; the canvas follows the skin. |
| Theme | Built | Settings → Appearance opens `src/features/core/settings/appearanceTab.tsx: AppearanceTab` and its `ThemePicker`. `theme.ts: readFrameTheme` passes that skin's colors to the frame. |
| Theme > Automatic | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Theme > Classic | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Theme > Simple | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Theme > Fusion | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Theme > Sketch | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Theme > Atlas | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Theme > Minimal | Not applicable | The stock interface theme does not apply: Tessera draws the interface and its skins set the canvas colors. |
| Units | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Points | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Inches | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Millimeters | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Centimeters | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Meters | Built | `diagrams:editor-settings` sets units (pixels, points, inches, millimeters, centimeters, meters) for rulers and dialogs. |
| Units > Page Scale | Built | Page scale is a field in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Mathematical Typesetting | Built | Mathematical typesetting is a switch in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Autosave | Not applicable | Every edit saves to the vault, so search, links and sync never see a stale file. |
| Collapse/Expand | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:collapse-expand` to stock `collapseExpand` through `index.ts: ACTS`. |
| Animations | Built | Animations is a switch in `diagrams:editor-settings`. |
| Tooltips | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-tooltips` to stock `tooltips` through `index.ts: ACTS`. |
| Zoom with Mouse Wheel | Built | Zoom with mouse wheel is a switch in `diagrams:editor-settings`. |
| Ruler | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:toggle-ruler` to stock `ruler` through `index.ts: ACTS`. |
| Edit Diagram | Stock dialog | More → Edit diagram source in `DiagramView.tsx: moreMenu` or Diagram: edit source in `index.ts: ACTS` runs stock `editDiagram`. |
| Configuration | Not applicable | Stock configuration JSON changes the stock interface, which Tessera replaces; skins and editor settings cover its effect on the canvas. |
| All Settings | Built | `diagrams:editor-settings` collects the editor preferences. |

## Format: style

| Stock function | Tessera | How |
|---|---|---|
| Panel header > Search Format | Not applicable | The command palette finds every formatting command by name. |
| Section headers > Expand or collapse a section | Not applicable | The style panel shows only the groups that apply to the selection, so its groups stay open. |
| Presets > Apply a color scheme or reset to Default | Built | The style panel's palette swatches set a matching fill, stroke and font color; "Default" resets them. |
| Presets > Previous and next color schemes | Not applicable | The palette shows every scheme at once, so there is nothing to page through. |
| SVG image > Fill color by CSS selector | Missing | Not built: stock draws these from the image's `editableCssRules` style key and offers a color per matching selector in its Format panel; the code that applies the rules is in `app.min.js`, which Tessera loads, but Tessera's style panel has no controls for them. |
| SVG image > Stroke color by CSS selector | Missing | Not built: as for fill color by CSS selector (`editableCssRules`). |
| SVG image > Gradient-stop color by CSS selector | Missing | Not built: as for fill color by CSS selector (`editableCssRules`). |
| SVG image > Declared CSS variable color | Missing | Not built: stock sets each variable the `cssVars` style key names as a `--name` style key and the engine applies it to the image; the code that applies it is in `app.min.js`, but Tessera's style panel has no controls for it. |
| Fill > Fill toggle and color | Built | `ui/Inspector.tsx: Inspector` sets `fillColor` via `Swatches`. Special fills have separate style keys. |
| Fill > Fill pattern | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `fillStyle` as a raw style key. |
| Fill > Gradient toggle and color | Built | `ui/Inspector.tsx: Inspector` edits `gradientColor` and `gradientDirection` for eligible shapes. |
| Fill > Gradient direction | Built | `ui/Inspector.tsx: Inspector` edits `gradientColor` and `gradientDirection` for eligible shapes. |
| Fill > Lane color | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `swimlaneFillColor` as a raw style key. |
| Fill > Shape-specific primary colors | Built | `diagrams:edit-style` (Mod+Alt+E) opens Tessera's style source dialog (`ui/StyleDialogs.tsx`), which edits every style key the shape defines. |
| Fill > Additional fill or stroke colors | Built | `diagrams:edit-style` (Mod+Alt+E) opens Tessera's style source dialog (`ui/StyleDialogs.tsx`), which edits every style key the shape defines. |
| Line > Line or border toggle and color | Built | `ui/Inspector.tsx: Inspector` sets `strokeColor` and has per-side rectangle border controls. |
| Line > Line style, sharp, rounded or curved | Built | `ui/Inspector.tsx: Inspector` uses Rounded and the curved connector mode. |
| Line > Stroke pattern, solid, dashed, dotted or custom | Built | `ui/Inspector.tsx: Inspector` offers solid and dashed, plus dotted for shapes. For a custom pattern, use Tessera's Edit style dialog and set `dashPattern`. |
| Line > Line width | Built | `ui/Inspector.tsx: Inspector` sets `strokeWidth`. |
| Line > Connection shape, line, link, arrow, simple arrow, tapered arrow, filled edge, pipe or wire | Stock dialog | Press Shift+F10 or Menu in the canvas for the stock Line submenu on selected connectors. |
| Line > Waypoint routing, straight, orthogonal, automatic, elbow, isometric, curved or entity relation | Built | `ui/Inspector.tsx: Inspector` offers straight, orthogonal, elbow and curved. The stock keyboard context menu's Line submenu has more choices. Automatic routing there requires libavoid to be loaded. |
| Line > Start marker, including None and Copy | Built | `ui/Inspector.tsx: Inspector` renders `ArrowPicker` for its marker options and None. The opposite-end Copy option is absent. |
| Line > End marker, including None and Copy | Built | `ui/Inspector.tsx: Inspector` renders `ArrowPicker` for its marker options and None. The opposite-end Copy option is absent. |
| Line > Start marker size | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `startSize` as a raw style key. |
| Line > End marker size | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `endSize` as a raw style key. |
| Line > Start offset | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `sourcePerimeterSpacing` as a raw style key. |
| Line > End offset | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `targetPerimeterSpacing` as a raw style key. |
| Line > Perimeter spacing | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `perimeterSpacing` as a raw style key. |
| Line > Line jump style | Built | `ui/Inspector.tsx: Inspector` sets `jumpStyle` for connectors. |
| Line > Line jump size | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `jumpSize` as a raw style key. |
| Line > Automatic routing spacing | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `libavoidSpacing` as a raw style key. |
| Fill, Line > Style rule indicator and editor | Stock dialog | `diagrams:style-rules` opens the stock style rules dialog. |
| Opacity > Object opacity | Built | `ui/Inspector.tsx: Inspector` sets `opacity` and offers separate fill and stroke opacity sliders. Use the Edit style dialog for `opacityGroup`. |
| Effects > Rounded | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Divider | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `swimlaneLine` as a raw style key. |
| Effects > Sketch | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Glass | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Shadow | Built | `ui/Inspector.tsx: Inspector` sets the named style from its Effects controls. |
| Effects > Multiple | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `multiple` as a raw style key. |
| Effects > Orthogonal Ends | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `orthogonal` as a raw style key. |
| Effects > Follow Terminals | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `followTerminals` as a raw style key. |
| Effects > Auto Label Placement | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelPlacement` as a raw style key. |
| Effects > Shape-specific toggle | Built | `diagrams:edit-style` (Mod+Alt+E) opens Tessera's style source dialog (`ui/StyleDialogs.tsx`), which edits every style key the shape defines. |
| Flow animation > Flow Animation | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimation` as a raw style key. |
| Flow animation > Type, Off, Dashes, Dots or Rings | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimation` / `flowAnimationType` / `flowAnimationDuration` as a raw style key. |
| Flow animation > Speed | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimationDuration` as a raw style key. |
| Flow animation > Direction, Forward, Reverse or Both Ways | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimationDirection` as a raw style key. |
| Flow animation > Repeat, Loop or Once | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimationLoop` as a raw style key. |
| Flow animation > Count, Dots or Rings | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimationCount` as a raw style key. |
| Flow animation > Size | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `flowAnimationSize` as a raw style key. |
| Edit > Edit label | Built | `index.ts: ACTS` exposes `diagrams:edit-label`. |
| Edit > Copy as Text | Built | `diagrams:copy-as-text` writes the labels of the selection to the clipboard from the app. |
| Edit > Edit Link | Built | `ui/Inspector.tsx: Inspector` renders `LinkField`, which calls `setLink`. |
| Edit > Edit Shape | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-shape` to stock `editShape` through `index.ts: ACTS`. |
| Edit > Edit Image | Stock dialog | Select an image and press Shift+F10 or Menu for stock Edit Image in the keyboard context menu. |
| Edit > Edit Data | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-data` to stock `editData` through `index.ts: ACTS`. |
| Edit > Copy Data | Stock dialog | In the frame, Option+Shift+B copies data and Option+Shift+E pastes it. |
| Edit > Paste Data | Stock dialog | In the frame, Option+Shift+B copies data and Option+Shift+E pastes it. |
| Edit > Edit Connection Points | Built | `diagrams:edit-connection-points` opens Tessera's dialog (`ui/StyleDialogs.tsx: openConnectionPoints`). |
| Edit > Edit Geometry | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-geometry` to stock `editGeometry` through `index.ts: ACTS`. |
| Edit > Edit Polygon | Stock dialog | Focus the canvas and press Shift+F10 or Menu for stock Edit Polygon on a selected editable polygon. |
| Edit > Edit Tooltip | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-tooltip` to stock `editTooltip` through `index.ts: ACTS`. |
| Edit > Edit Note | Stock dialog | Focus the canvas and press Option+Shift+N to run stock `editNote`. |
| Edit > Edit Style | Built | `diagrams:edit-style`, the context menu's Edit style source and the engine's Cmd+E open Tessera's dialog (`ui/StyleDialogs.tsx: openEditStyle`). |
| Edit > Open Library | Built | `diagrams:open-library`. |
| Edit > Crop | Stock dialog | Select an image eligible for cropping and press Shift+F10 or Menu for stock Crop. |
| Style actions > Copy Style | Built | `DiagramView.tsx: contextMenu` exposes Copy style and Paste style. `index.ts: ACTS` also registers both commands. |
| Style actions > Paste Style | Built | `DiagramView.tsx: contextMenu` exposes Copy style and Paste style. `index.ts: ACTS` also registers both commands. |
| Style actions > Paste Data | Stock dialog | In the frame, Option+Shift+B copies data and Option+Shift+E pastes it. |
| Style actions > Set as Default Style | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:set-as-default-style` to stock `setAsDefaultStyle` through `index.ts: ACTS`. |
| Style actions > Set as Default for New Connections | Stock dialog | Press Shift+F10 or Menu in the canvas for the stock selection menu on a shape with an eligible connection style. |
| Style actions > Clear Default for New Connections | Stock dialog | Press Shift+F10 or Menu in the canvas for the stock selection menu on a shape with an eligible connection style. |
| Properties > Shape-specific color, checkbox, list, text, number and array editors | Built | `diagrams:edit-style` (Mod+Alt+E) opens Tessera's style source dialog (`ui/StyleDialogs.tsx`), which edits every style key the shape defines. Custom properties use `diagrams:edit-data`. |
| Diagram settings > View > Grid toggle | Built | `DiagramView.tsx: moreMenu`. |
| Diagram settings > View > Grid color | Built | Grid color is a field in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > View > Grid size and stepper | Built | Grid size is a field in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > View > Page View | Built | `DiagramView.tsx: moreMenu`. |
| Diagram settings > View > Background toggle | Built | Background is a field in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > View > Change Background | Built | Background color is a field in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Options > Connection Arrows | Stock dialog | Focus the canvas and press Option+Shift+A to run stock `connectionArrows`. |
| Diagram settings > Options > Connection Points | Stock dialog | Focus the canvas and press Option+Shift+O to run stock `connectionPoints`. |
| Diagram settings > Options > Guides | Built | `diagrams:toggle-guides`. |
| Diagram settings > Options > Autosave | Not applicable | Every edit saves to the vault, so search, links and sync never see a stale file. |
| Diagram settings > Options > Mathematical Typesetting | Built | Mathematical typesetting is a switch in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Paper Size > Paper preset or Custom | Built | Paper size presets are in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Paper Size > Portrait | Built | Portrait is in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Paper Size > Landscape | Built | Landscape is in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Paper Size > Custom width | Built | Custom width is in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Paper Size > Custom height | Built | Custom height is in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Paper Size > Custom units | Built | Paper units are in `diagrams:page-setup` opens Tessera's page setup dialog (`ui/PageSetupDialog.tsx`). |
| Diagram settings > Diagram actions > Edit Data | Built | With an empty selection, `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-data` to stock `editData` on the model root. |
| Diagram settings > Diagram actions > Clear Default Style | Stock dialog | In the frame, Cmd+Shift+R runs the stock action. |
| No selection > Diagram style > Rounded | Built | The style panel's Diagram style group, shown with nothing selected (`ui/DiagramStyleGroup.tsx`). |
| No selection > Diagram style > Sketch | Built | The style panel's Diagram style group. |
| No selection > Diagram style > Shadow | Built | The style panel's Diagram style group. |
| No selection > Diagram style > Light/Dark | Built | `src/features/core/settings/appearanceTab.tsx: AppearanceTab` selects the app scheme. `theme.ts: readFrameTheme` passes it to the frame. |
| No selection > Style presets > Preview and apply a diagram style | Built | The Diagram style group previews each preset and applies it to the page. |
| No selection > Style presets > Previous page, next page and page dots | Not applicable | The presets show in one scrolling grid, so there are no pages to step through. |

## Format: text

| Stock function | Tessera | How |
|---|---|---|
| Font > Block style, Normal, Heading 1 to 6, Formatted or Blockquote | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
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
| Font > Justify | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Font > Align Top | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `verticalAlign` style. |
| Font > Align Middle | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `verticalAlign` style. |
| Font > Align Bottom | Built | `ui/Inspector.tsx: Inspector` sets the selected shape's `verticalAlign` style. |
| Font > Subscript | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Font > Superscript | Stock dialog | Cmd+. runs stock superscript in the frame while editing a formatted label. |
| Font > Numbered List | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Font > Bulleted List | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Font > Increase Indent | Stock dialog | Press Tab while editing a formatted list in the frame. Stock label editing handles the indent. |
| Font > Decrease Indent | Stock dialog | Press Shift+Tab while editing a formatted list in the frame. Stock label editing handles the outdent. |
| Font > Remove Format while editing | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Font > HTML source toggle | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Font > Label position, nine placements | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelPosition` / `verticalLabelPosition` / `align` / `verticalAlign` / `labelPerimeter` as a raw style key. |
| Font > Writing direction, automatic, horizontal or vertical | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `textDirection` as a raw style key. |
| Font > Background mode, None, Solid or Transparent | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelBackgroundColor` and `defaultLabelBackgroundColor` as a raw style key. |
| Font > Background color | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelBackgroundColor` / `defaultLabelBackgroundColor` as a raw style key. |
| Font > Font color and visibility | Built | `ui/Inspector.tsx: Inspector` sets `fontColor`. Use the Edit style dialog for `noLabel`. |
| Font > Border color | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelBorderColor` as a raw style key. |
| Font > Shadow | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `textShadow` as a raw style key. |
| Font > Style rule indicator and editor | Stock dialog | `diagrams:style-rules` opens the stock style rules dialog. |
| Advanced > Word Wrap | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:word-wrap` to stock `wordWrap` through `index.ts: ACTS`. |
| Advanced > Formatted Text | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:formatted-text` to stock `formattedText` through `index.ts: ACTS`. |
| Advanced > Convert Labels to SVG | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `convertToSvg` / `whiteSpace` / `svgWhiteSpace` as a raw style key. |
| Advanced > Auto Rotate Label | Stock dialog | Select an eligible connector or connector label and open the stock inline toolbar's connector options. Stock `InlineToolbar.addToggleOption` exposes Auto Rotate Label where supported. |
| Advanced > Autosize Text | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `autosizeText` / `fontSize` as a raw style key. |
| Advanced > Fit Text to Shape | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `shapeInside` as a raw style key. |
| Advanced > Label Width | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelWidth` as a raw style key. |
| Advanced > Label Padding | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelPadding` as a raw style key. |
| Advanced > Border Width | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `labelBorderWidth` as a raw style key. |
| Opacity > Text opacity | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `textOpacity` as a raw style key. |
| Spacing > Global | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Top | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Right | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Bottom | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Spacing > Left | Built | `ui/Inspector.tsx: Inspector` uses `SPACING` in the Text spacing disclosure. |
| Rich text > Line height | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Insert > Link | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). Links take web, mail and wiki links. |
| Insert > Image | Stock dialog | Drop a local image onto a formatted label while editing it or paste an image into the label. Stock `EditorUi.installCellEditorDropHandler` and `installImagePasteHandler` handle those routes. |
| Insert > Horizontal Rule | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Insert > Table size picker | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Insert Column Before | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Insert Column After | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Delete Column | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Insert Row Before | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Insert Row After | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Delete Row | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Border Color | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Background Color | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Spacing | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Align Left | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Align Center | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Table > Align Right | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Rich-text block properties > Top, right, bottom and left padding | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
| Rich-text block properties > Top, right, bottom and left margins | Built | The text toolbar shown while a label is edited (`ui/TextToolbar.tsx`, `frame/richText.ts`). |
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
| Size / Position > Constrain Proportions | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `aspect` as a raw style key. |
| Size / Position > Left / Line | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit Left for a vertex. The dialog covers vertices. |
| Size / Position > Top / Orthogonal | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit Top for a vertex. The dialog covers vertices. |
| Size / Position > Relative toggle | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and set Relative for a vertex. |
| Size / Position > Relative and orthogonal offsets | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and edit dX and dY for a vertex. The dialog covers vertices. |
| Size / Position > Move to Line Start, Center or Line End | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). Its label presets are Start, Center and End. |
| Size / Position > Automatic bounds | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `transparentBounds` as a raw style key. |
| Group Padding > Global | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set a single `groupPadding` value. The stock Arrange panel also fits the group to its children on change. |
| Group Padding > Top | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set the top slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Group Padding > Right | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set the right slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Group Padding > Bottom | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set the bottom slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Group Padding > Left | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set the left slot in `groupPadding`. The four-value order is top, right, bottom and left. |
| Arrow > Width | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set `width` on an eligible arrow. |
| Arrow > Tapered arrow start width | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `startWidth` as a raw style key. |
| Arrow > Tapered arrow end width | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `endWidth` as a raw style key. |
| Line Start > Left | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). |
| Line Start > Top | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). |
| Line End > Left | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). |
| Line End > Top | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). |
| Waypoints > Left coordinate per waypoint | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). |
| Waypoints > Top coordinate per waypoint | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). |
| Direction > Reverse connector | Stock dialog | With an eligible connector selected, press Cmd+R in the frame or choose Reverse from the stock keyboard context menu. Both run stock `turn`. |
| Direction > Turn unconnected connector | Built | `diagrams:rotate-edge` runs stock `rotateEdge`. |
| Direction > Self-loop side | Built | `diagrams:edit-geometry` opens Tessera's geometry dialog (`ui/GeometryDialog.tsx`). It has a loop side field. |
| Rotation > Angle | Stock dialog | Run `diagrams:edit-geometry` (`commandTable.ts: STOCK_ACTIONS`) and set Rotation in the stock dialog. |
| Rotation > Turn shape | Stock dialog | Select a resizable shape and press Cmd+R in the frame to run stock `turn`. |
| Rotation > Style rule indicator and editor | Stock dialog | `diagrams:style-rules` opens the stock style rules dialog. |
| Flip > Horizontal | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set `flipH`. |
| Flip > Vertical | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set `flipV`. |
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
| Table > Insert Column Before | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Insert Column After | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Delete Column | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Insert Row Before | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Insert Row After | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Delete Row | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Merge Cells | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Unmerge Cells | Built | The More menu Table submenu and the style panel for a selected table cell (`frame/tables.ts`). |
| Table > Collapsed Borders | Built | In Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`), set `tableRender=collapsed`. The stock toggle also converts the existing border sides. |
| Table > Row Stripes and color | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `evenRowColor` as a raw style key. |
| Table > Column Stripes and color | Built | Tessera's Edit style dialog (`diagrams:edit-style`, `ui/StyleDialogs.tsx`) sets `evenColumnColor` as a raw style key. |
| Selection actions > Group | Built | `ui/Inspector.tsx: Inspector` has the Group control. `index.ts: ACTS` also exposes `diagrams:group`. |
| Selection actions > Ungroup | Built | `ui/Inspector.tsx: Inspector` has the Ungroup control. `index.ts: ACTS` also exposes `diagrams:ungroup`. |
| Selection actions > Remove from Group | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:remove-from-group` to stock `removeFromGroup` through `index.ts: ACTS`. |
| Selection actions > Edit Layout | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:edit-layout` to stock `editLayout` through `index.ts: ACTS`. |
| Selection actions > Edit Outline | Stock dialog | `diagrams:edit-outline` opens the stock outline editor. |
| Selection actions > Copy Size | Stock dialog | In the frame, Option+Shift+F copies size and Option+Shift+V pastes it. |
| Selection actions > Paste Size | Stock dialog | In the frame, Option+Shift+F copies size and Option+Shift+V pastes it. |
| Selection actions > Swap | Built | `diagrams:swap` runs stock `swap`. |
| Reset > Waypoints | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:clear-waypoints` to stock `clearWaypoints` through `index.ts: ACTS`. |
| Reset > Label Positions | Stock dialog | Select an eligible connector or connector label and choose Reset Label Positions in the stock inline toolbar. |
| Reset > Connection Points | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:clear-anchors` to stock `clearAnchors` through `index.ts: ACTS`. |
| Selection actions > Lock/Unlock | Built | `commandTable.ts: STOCK_ACTIONS` binds `diagrams:lock-unlock` to stock `lockUnlock` through `index.ts: ACTS`. |
| Selection actions > Explore | Built | `diagrams:explore` runs stock `explore`. |

## Shortcuts

These rows use stock Mac keys, Tessera's default keymap and canvas focus unless a row specifies a different context. `session.ts: DiagramSession.pushKeys` sends the first chords of applicable app bindings to `frame/bridge.ts: api.setClaimedKeys`. The frame's capture listener `onKeyDown` stops claimed events and sends them to `DiagramSession.forwardKey`, which checks the claims again and dispatches a keydown on the iframe element for the app. While an app chord is pending, the bridge also forwards normalizable continuation keys. Other keys stay in the frame for the engine or browser. In a label, form control or stock dialog outside a pending chord, the bridge forwards only claimed Cmd/Ctrl events and leaves literal lowercase `z`, `a`, `c`, `v`, `x`, `b`, `i` and `u` in the frame. Stock handlers depend on focus, selection and editing state.

| Stock function | Tessera | How |
|---|---|---|
| ⌥⇧Y · `synchronize` | Not applicable | The editor reloads a diagram when the vault reports a change on disk. |
| ⌘S · `save` | Built | Mod+S runs `diagrams:save-now`. |
| ⌘⇧S · `saveAs` | Not applicable | The key belongs to the app (none by default); `diagrams:save-copy` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘P · `print` | Built | Mod+Alt+P runs `diagrams:print`; Mod+P opens the quick switcher. |
| ⌘S in save-and-exit mode · `saveAndExit` | Not applicable | Stock save-and-exit mode is off; closing the tab saves. |
| ⌘Z · `undo` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:undo`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧Z or ⌘Y · `redo` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:redo`. `index.ts: ACTS` runs the diagram command. |
| ⌘X · `cut` | Stock dialog | Stays in the frame for stock `cut`. Tessera also has a pointer context-menu entry. |
| ⌘C · `copy` | Stock dialog | Stays in the frame for stock `copy`. Tessera also has a pointer context-menu entry. |
| ⌘⌥X · `copyAsImage` | Not applicable | The key belongs to the app (none by default); `diagrams:copy-as-image` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘⌥⇧X · `copyAsSvg` | Not applicable | The key belongs to the app (none by default); `diagrams:copy-as-svg` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘V · `paste` | Stock dialog | Stays in the frame for stock `paste`. Tessera also has a pointer context-menu entry. |
| ⌫ or ⌦ · `delete` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:delete`. `index.ts: ACTS` runs the diagram command. |
| ⌘D · `duplicate` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:duplicate`. `index.ts: ACTS` runs the diagram command. |
| ⌘F · `findReplace` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:find`. `index.ts: ACTS` opens `ui/FindBar.tsx: FindBar`, which includes Replace. |
| ⌘M · `editData` | Stock dialog | Stays in the frame for stock `editData`. |
| ⌥⇧T · `editTooltip` | Stock dialog | Stays in the frame for stock `editTooltip`. |
| ⌥⇧N · `editNote` | Stock dialog | Stays in the frame for stock `editNote`. |
| ⌘E · `editStyle` | Built | The frame's stock key runs `editStyle`, which `frame/bridge.ts` points at Tessera's Edit style dialog. |
| ⌘⇧M · `editGeometry` | Built | Mod+Alt+Shift+M runs `diagrams:edit-geometry`; Mod+Shift+M shows the minimap. |
| ⌥⇧K · `editConnectionPoints` | Stock dialog | Stays in the frame for stock `editConnectionPoints`. |
| F2 · `edit` | Not applicable | The key belongs to the app (F2 renames the file); `diagrams:edit-label` runs from the More menu and the command palette, and the shortcut editor can bind it. Enter and typing also start editing. |
| ⌥⇧L · `editLink` | Stock dialog | Stays in the frame for stock `editLink`. |
| ⌘⇧I · `selectVertices` | Stock dialog | Stays in the frame for stock `selectVertices`. |
| ⌘⇧E · `selectEdges` | Built | Mod+Alt+Shift+E runs `diagrams:select-edges`; Mod+Shift+E opens the file explorer. |
| ⌘A · `selectAll` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:select-all`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧A · `selectNone` | Stock dialog | Stays in the frame for stock `selectNone`. |
| ⌘L · `lockUnlock` | Stock dialog | Stays in the frame for stock `lockUnlock`. |
| ⌘⇧P · `format` | Not applicable | The key belongs to the app (Mod+Shift+P opens the command palette); `diagrams:focus-style-panel` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘⇧O · `outline` | Stock dialog | Stays in the frame for stock `outline`. |
| ⌥⇧U · `textOutline` | Stock dialog | Stays in the frame for stock `textOutline`. |
| ⌘⇧L · `layers` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:toggle-layers`. `index.ts: ACTS` runs the diagram command. |
| ⌘K · `tags` | Not applicable | The key belongs to the app (Mod+K starts app chords); `diagrams:toggle-tags` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘⇧K · `toggleShapes` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:toggle-library`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧G · `grid` | Stock dialog | Stays in the frame for stock `grid`. |
| ⌥⇧A · `connectionArrows` | Stock dialog | Stays in the frame for stock `connectionArrows`. |
| ⌥⇧O · `connectionPoints` | Stock dialog | Stays in the frame for stock `connectionPoints`. |
| Home · `resetView` | Stock dialog | Stays in the frame for stock `resetView`. |
| ⌘+ or ⌘= · `zoomIn` | Built | = zooms in on the canvas; Mod+= zooms the app window. |
| ⌘ with keypad + · `zoomIn` | Built | Keypad + zooms in on the canvas. |
| ⌘− · `zoomOut` | Built | - zooms out on the canvas; Mod+- zooms the app window. |
| ⌘ with keypad − · `zoomOut` | Built | Keypad - zooms out on the canvas. |
| V · `selectTool` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:select-tool`. `index.ts: ACTS` runs the diagram command. |
| H · `handTool` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:hand-tool`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧H · `fitWindow` | Stock dialog | Stays in the frame for stock `fitWindow`. |
| ⌘J · `fitPage` | Stock dialog | Stays in the frame for stock `fitPage`. |
| ⌘⇧J · `fitTwoPages` | Stock dialog | Stays in the frame for stock `fitTwoPages`. |
| ⌘0 · `customZoom` | Not applicable | The key belongs to the app (Mod+0 resets the window zoom); `diagrams:custom-zoom` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘⇧F · `toFront` | Built | Mod+Alt+Shift+] runs `diagrams:bring-to-front`; Mod+Shift+F opens search. |
| ⌘⇧B · `toBack` | Built | Mod+Alt+Shift+[ runs `diagrams:send-to-back`; Mod+Shift+B opens backlinks. |
| ⌘⌥⇧F · `bringForward` | Built | Mod+] runs `diagrams:bring-forward`; Mod+Alt+Shift+F replaces in search. |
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
| R · `insertRhombus` | Not applicable | The key belongs to the app (R inserts a rectangle); `diagrams:insert-rhombus` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| C · `insertEdge` | Stock dialog | Stays in the frame for stock `insertEdge`. |
| S · `insertNote` | Stock dialog | Stays in the frame for stock `insertNote`. |
| A · `insertText` | Stock dialog | Stays in the frame for stock `insertText`. |
| L · `insertLink` | Stock dialog | Stays in the frame for stock `insertLink`. |
| ⌘⌥T · `runLastLayout` | Not applicable | The key belongs to the app (Mod+Alt+T closes other tabs); `diagrams:run-last-layout` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘G · `group` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:group`. `index.ts: ACTS` runs the diagram command. |
| ⌘⇧U · `ungroup` | Built | App handles it through `src/core/keybindings/defaults.ts: DEFAULT_KEYBINDINGS` → `diagrams:ungroup`. `index.ts: ACTS` runs the diagram command. |
| ⌥⇧R · `clearWaypoints` | Stock dialog | Stays in the frame for stock `clearWaypoints`. |
| ⌘⇧Y · `autosize` | Stock dialog | Stays in the frame for stock `autosize`. |
| ↩ · `keyPressEnter` (edit selected label or fit diagram) | Stock dialog | Stays in the frame for stock `keyPressEnter`. |
| ⌘↩ with a selection · `ctrlEnter` (duplicate cells or table rows) | Stock dialog | Stays in the frame for stock `ctrlEnter`. |
| ⇧↩ · `focusFormatPanel` | Not applicable | The key belongs to the app (Shift+Enter stays with the canvas); `diagrams:focus-style-panel` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘⇧↩ in a tree · `addChild` | Stock dialog | Stays in the frame for stock `addChild`. |
| ⌘⌥↩ in a tree · `addParent` | Stock dialog | Stays in the frame for stock `addParent`. |
| ⌘↩ in a tree · `addSibling` (after) | Stock dialog | Stays in the frame for stock `addSibling`. |
| ⇧↩ in a tree · `addSibling` (before) | Stock dialog | Stays in the frame for stock `addSibling`. |
| Tab · `moveTabFocus` / `selectCell` (`insertTab` or indent while editing) | Stock dialog | Stays in the frame for stock tab navigation and label editing. Hidden stock regions have no visible tab stops. |
| ⇧Tab · `moveTabFocus` / `selectParentOrPreviousCell` (apply or outdent while editing) | Stock dialog | Stays in the frame for stock tab navigation and label editing. Hidden stock regions have no visible tab stops. |
| ⌥Tab · `selectParentCell` (`stopEditing` while editing) | Stock dialog | Stays in the frame for stock parent selection or ending label editing. |
| Esc · `escape` (cancel or clear selection) | Stock dialog | Stays in the frame for stock `escape`. |
| ⇧F10 or Menu key · `showContextMenu` | Stock dialog | Stays in the frame. Stock `EditorUi.showContextMenu` calls `popupMenuHandler.popup` directly, bypassing the bridge's pointer-trigger override. |
| / · `openSearch` | Not applicable | The key belongs to the app (/ types into labels); `diagrams:shape-search` runs from the More menu and the command palette, and the shortcut editor can bind it. |
| ⌘⌥P · `searchActions` | Not applicable | The app's command palette lists every diagram command. |
| End · `refresh` | Stock dialog | Stays in the frame for stock graph refresh. This refreshes the stock graph. |
| ⌘⌫ or ⌘⌦ · `deleteAll` | Stock dialog | Stays in the frame for stock `deleteAll`. |
| ⇧⌫ or ⇧⌦ · `deleteLabels` | Stock dialog | Stays in the frame for stock `deleteLabels`. |
| ⌘⇧V · Plain-text paste handler | Stock dialog | Stays in the frame. The app's Cmd+Shift+V applies only in Markdown view. |
| ⌘B · `bold` | Built | Mod+Alt+Shift+B runs `diagrams:toggle-bold`; Mod+B toggles the sidebar. |
| ⌘I · `italic` | Stock dialog | Stays in the frame for stock label formatting. |
| ⌘U · `underline` | Stock dialog | Stays in the frame for stock label formatting. |
| ⌘. · `superscript` | Stock dialog | Stays in the frame for stock label formatting. |
| ⌘, · `subscript` | Not applicable | Mod+, opens settings. Subscript is in the text toolbar while a label is edited. |
| ⌘⇧[ or ⌘⇧keypad − · `decreaseFontSize` | Stock dialog | Stays in the frame for stock `decreaseFontSize`. |
| ⌘⇧] or ⌘⇧keypad + · `increaseFontSize` | Stock dialog | Cmd+Shift+] stays in the frame and runs stock `increaseFontSize`. If the keypad event reports `+`, `src/core/keybindings/keys.ts: eventToChord` normalizes it to Cmd+Shift+= and the app runs `window:zoom-in`. |
| ⌘⇧D · `setAsDefaultStyle` | Stock dialog | Stays in the frame for stock `setAsDefaultStyle`. |
| ⌘⇧R · `clearDefaultStyle` | Stock dialog | Stays in the frame for stock `clearDefaultStyle`. |
| ⌘⇧6 · `adaptiveColors` | Stock dialog | Stays in the frame and opens the stock Adaptive Colors window. |
| ⌥C or ⌥⇧Q · `copyStyle` | Stock dialog | Stays in the frame. Stock binds the Option+Shift variant in its editor initialization. Tessera also gives whole-style copy and paste its own Cmd+Option bindings. Plain Option+C depends on stock platform handling. |
| ⌥V or ⌥⇧W · `pasteStyle` | Stock dialog | Stays in the frame. Stock binds the Option+Shift variant in its editor initialization. Tessera also gives whole-style copy and paste its own Cmd+Option bindings. Plain Option+V depends on stock platform handling. |
| ⌘⌥C · `copyTextStyle` | Built | Mod+Alt+Shift+C runs `diagrams:copy-text-style`. |
| ⌘⌥V · `pasteTextStyle` | Built | Mod+Alt+Shift+V runs `diagrams:paste-text-style`. |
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

- Export: animation and VSDX. Stock 32.8.3 ships neither writer in the vendored files.
- Arrange: the org chart layout, whose script comes without license texts.
- Style: recoloring parts of an SVG image by CSS selector or CSS variable (four rows). Stock 32.8.3 has them in `StyleFormatPanel.addSvgStyles` (`editableCssRules`, `cssVars`).
- Stock dialogs Tessera opens unchanged apart from its stylesheet: style rules, outline editing and page animation.
