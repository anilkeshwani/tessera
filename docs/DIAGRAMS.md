# Diagrams

Tessera opens and saves `.drawio` and `.dio` files in its own diagram editor. The editor draws with the open-source draw.io engine (Apache-2.0, version 32.8.3) running in a sandboxed frame, and Tessera supplies the interface around it: tool rail, shape library, style panel, pages, layers, find, export and keyboard shortcuts. The feature is called Diagrams; it is not affiliated with draw.io or JGraph.

## Architecture

The editor is the stock draw.io editor core (`EditorUi`) constructed without its menus, toolbars, sidebar or format panel inside a sandboxed `iframe`, driven by a Solid interface in the app over a `MessageChannel`. The stock dialogs for editing the diagram source, a shape's style and the page background open from Tessera's menus.

### Options measured

A spike compared four ways to build the editor, in headless Chromium against local copies only (no public site):

| Option | What it is | Result |
|---|---|---|
| A. Stock app in a frame | The offline draw.io web app with its own interface | Full parity at once, but its interface cannot follow Tessera's skins, it ships 23 MB in 15 files and it carries cloud, plugin and update code paths that all need stubbing |
| B. Engine plus own interface | Graph engine with a Tessera interface only | The engine is not separable: `Graph.js` (62,000 lines) and the diagramly `EditorUi` (52,000 lines) share state, and features such as pages, layers, tables, the label editor and the clipboard live in `EditorUi` |
| C. maxGraph | The TypeScript successor of mxGraph | No draw.io shapes, stencils, styles, pages or file format; reaching parity means rewriting most of draw.io |
| D. Hybrid | Stock `EditorUi` built headlessly in a frame, Tessera interface outside, stock dialogs as fallback | Chosen |

D keeps draw.io's file format, rendering and editing behavior exact (the parts a user notices first when a diagram looks different) and lets the interface be Tessera's. Pointer-driven pieces (selection handles, smart guides, connection arrows, the in-place label editor, the minimap) stay inside the frame and take their colors from Tessera's theme tokens, which the app resolves and sends to the frame.

### Spike numbers

Headless Chromium 159 on an Apple Silicon laptop, fresh browser context per run, synthetic files with N shapes and about N connectors. "Stock" is the offline draw.io embed build; "engine frame" is option D in its sandboxed frame.

| Measure | Stock, 1,000 shapes | Engine frame, 1,000 shapes | Stock, 10,000 shapes | Engine frame, 10,000 shapes |
|---|---|---|---|---|
| Cold open to interactive | 742 to 940 ms | 623 to 721 ms | 2,036 ms | 1,576 ms |
| Warm open | 310 to 357 ms | about 490 ms | 1,613 ms | 1,476 ms |
| Save (serialize) | 196 to 210 ms | 17.5 ms | not measured | 146 to 168 ms |
| JS heap after open | not measured | 91.7 MB | not measured | 188 MB |
| Requests to other hosts | 0 | 0 | 0 | 0 |

The engine frame is faster cold and saves an order of magnitude faster, because it skips the stock app's startup and serializes the model directly. It is slower warm: a frame without `allow-same-origin` has an opaque origin, and Chromium does not reuse its compiled-code cache across loads (engine ready in 263 to 295 ms sandboxed against 49 to 97 ms unsandboxed). Tessera hides most of that cost by keeping one spare frame loaded after the first diagram opens and moving it into the next tab with `Element.moveBefore`, which keeps the frame's state.

### Measured in the finished editor

Tessera opens diagrams faster than stock draw.io and holds about 40 percent less JS heap; dragging matches stock, and panning and zooming 10,000 shapes are slower. Both sides run one routine (`tests/e2e/diagram_perf_measure.ts`) in headless Chromium with a 1,400 by 900 viewport and Playwright tracing off. The routine opens a synthetic file and sets one fixed scale on both sides (0.2 for 1,000 shapes, 0.06 for 10,000), because each app otherwise fits the file to its own canvas. It then drags 200 selected shapes with 30 real mouse moves, pans with 20 wheel steps, zooms with 10 Ctrl+wheel steps and reads the page's JS heap after a forced GC. The Tessera side is `tests/e2e/diagrams_perf.spec.ts` and runs only with `DIAGRAM_PERF=1`. The stock side loads the draw.io 32.8.3 web app in embed mode with every request to another host aborted; its script needs the full upstream checkout, so it stays outside the repo. Each figure is the range of two runs.

| Measure | Stock, 1,000 shapes | Tessera, 1,000 shapes | Stock, 10,000 shapes | Tessera, 10,000 shapes |
|---|---|---|---|---|
| Cold open | 764 to 797 ms | 573 to 582 ms | 2,158 to 2,209 ms | 1,844 to 1,848 ms |
| Warm open | 208 to 219 ms | 195 to 197 ms | 1,805 to 1,825 ms | 1,530 to 1,558 ms |
| Shapes inside the visible canvas | 315 | 360 | 3,283 | 3,762 |
| Drag 200 shapes, worst frame | 33 ms | 33 ms | 117 to 133 ms | 100 to 117 ms |
| Pan 20 steps, worst frame | 17 ms | 17 ms | 100 ms | 133 to 167 ms |
| Zoom 10 steps, worst frame | 17 ms | 17 ms | 83 ms | 117 to 133 ms |
| JS heap | 57 MB | 34 MB | 198 MB | 122 to 124 MB |
| DOM nodes | 32,606 | 19,907 | 262,639 | 177,942 |

Cold open is not a like-for-like figure. Stock's includes loading its whole web app, served from disk through Playwright request routing; Tessera's starts with the app loaded and includes booting the first engine frame. Warm open compares the same step: stock loads a second file into its running editor, and Tessera opens a second file in a new tab, which takes the spare frame loaded after the first open. Tessera's canvas is wider (1,082 against 928 pixels, because its panels are narrower), so at the same scale it shows about 15 percent more shapes. The cause of the slower pan and zoom at 10,000 shapes is not established. A CPU profile of 30 pan and zoom steps puts Tessera's own code (the bridge and the app) at about 1 ms a step; the rest is the browser's style, layout and paint, and removing the page shadow changed nothing. The worst frame also varies by up to 100 ms between identical runs at this size. Wall time for the drag, pan and zoom steps is the same on both sides, because Playwright paces the input events, so the worst frame during each step is the number to compare. With tracing on, Playwright snapshots the whole DOM after every input and the Tessera numbers triple, so the spec turns it off.

The first run found the minimap's outline (a second rendering of the whole graph) built and hidden in every editor, even with the minimap off. It repainted on every change and held a third of the frame's DOM. The outline now exists only while the minimap is shown.

### Getting the engine

`scripts/fetch_drawio.mjs` downloads the pinned release archive once, checks its SHA-256 and extracts only the files listed in `scripts/drawio_vendor.json` into `vendor/drawio/<version>/` (ignored by Git). `vite build` and `vite dev` run it through `scripts/vite_drawio_plugin.mjs` and copy the files into the build as `drawio/<version>/`. The app never downloads anything at run time.

| Field | Value |
|---|---|
| Source | `https://github.com/jgraph/drawio/archive/refs/tags/v32.8.3.tar.gz` |
| Size | 60,100,842 bytes |
| SHA-256 | `9bfe5ea59b3a23a84c96736a39bc17fe2291658e86c92033efca7cc61623c5f4` |
| Shipped | 30 MB: `app.min.js`, `stencils.min.js`, `shapes-14-6-5.min.js`, stylesheets, images, fonts, the English resource file and the math renderer |

The alternatives were a Git submodule (the repository is over 1 GB with history, and CI would clone it) and committing the subset (30 MB of minified code in Tessera's history at every engine update). A pinned, checksummed fetch keeps the repository small and makes an update one line.

`extensions.min.js` is not shipped. It holds the Visio, Gliffy and Lucidchart importers, Mermaid and PlantUML import, ELK layouts and the `libavoid` router, and bundles libavoid under LGPL-2.1 and ELK under EPL-2.0 alongside Apache-2.0 code. Shipping it is an owner decision; without it those importers and the ELK layouts are missing (see the parity table).

### Security

The engine and every file it opens are treated as untrusted. The app reaches the engine only through the frame protocol, and the frame reaches nothing.

| Guard | Where | Verified by |
|---|---|---|
| `sandbox="allow-scripts"` and nothing else. Scripts are the only grant the engine needs. Without `allow-same-origin` the frame has an opaque origin and no access to the app's storage, cookies or DOM; without the other tokens it cannot open popups, submit forms, navigate the app, download files, lock the pointer or show modal dialogs | `engine.ts` | `diagrams_editor.spec.ts` checks the attribute |
| The iframe's `allow` attribute denies every permission the editor does not use: `focus-without-user-activation` (Chromium grants it to frames by default, so it is denied explicitly), the clipboard, camera, microphone, location, screen capture, fullscreen, payment and USB, serial, HID and Bluetooth devices. Only the app moves focus into the frame: it calls `iframe.focus()` and then sends the frame a `focus` call, after a tool click, a library drop or a dialog closes. Copy and paste stay inside the engine | `engine.ts`, `DiagramView.tsx` | `diagrams_editor.spec.ts` runs a frame script without a user gesture (through CDP, because Playwright's own evaluate counts as a gesture) that calls `window.focus()` and focuses elements while an app input has focus, and checks that typing still reaches the input. With the permission granted the same test fails |
| Response header `Content-Security-Policy: sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; ...` on `diagrams/frame.html`, so the page has an opaque origin and only the app can embed it even when opened directly | `scripts/drawio_frame_policy.mjs`, sent by the Vite dev server, written to `_headers` in the build, sent by the Electron `app:` protocol | `diagrams_editor.spec.ts` checks `_headers` in the build; the dev server and Electron paths are not covered by an automated test yet |
| The same policy minus `sandbox` and `frame-ancestors` in a meta tag, for static hosts that cannot send headers: `connect-src 'none'`, `frame-src 'none'`, images and fonts only from the app, `data:` and `blob:` | `diagrams/frame.html` | `diagrams_editor.spec.ts` (hostile fixture: remote image, iframe, CSS `url()` and link reach no network) |
| The frame refuses to start unless `self.origin` is `"null"` and it has a parent: opened directly, it stops the parser before the engine scripts load | `frame/boot.ts`, `frame/bridge.ts` | `diagrams_editor.spec.ts` opens the page top-level and checks that the engine never loads |
| The frame accepts one `MessagePort`, once, from `window.parent`; the app accepts the handshake only from the frame's own `contentWindow` | `frame/bridge.ts`, `engine.ts` | Code review |
| Every service URL points at `https://blocked.invalid`; plugins, update checks, logging, cloud storage, drafts and remote fonts are off; `window.open` returns nothing; storage is in memory | `frame/boot.ts`, `frame/bridge.ts` | Zero requests to other hosts in every browser test |
| Labels pass a second sanitizer after the engine's DOMPurify: scripts, event handlers, `javascript:` and remote URLs and CSS that loads anything are removed | `frame/sanitize.ts` | `diagrams_editor.spec.ts` (hostile fixture: `onerror`, `<script>`, SVG `onload`) |
| Links: the frame passes only wikilinks, vault paths, web and mail links and `tessera:` and `obsidian:` URIs, and the app checks the link again before opening it | `frame/sanitize.ts`, `DiagramView.tsx` | `diagrams_editor.spec.ts` (a `javascript:` link opens nothing) |
| Keys: the frame forwards only keys the app's keymap claims, and the app checks each forwarded key against that list again before replaying it | `frame/bridge.ts`, `session.ts` | `diagrams_editor.spec.ts` (Mod+D reaches the app's duplicate command) |
| Electron blocks any navigation of the frame | `electron/main.ts` (`will-frame-navigate`) | Not yet run in the VM |

A static web host must send the `_headers` rule for `/diagrams/frame.html` (Netlify and Cloudflare Pages read the file; other hosts need the same header configured). Without it the meta policy still blocks every request, the iframe's `sandbox` attribute still gives the frame an opaque origin inside the app, and the start guard keeps the page inert when opened on its own.

### Saving

Opening a file never writes it. A real change marks the tab dirty and saves 500 ms after the last edit, after the pointer is released, through the vault like every other file. Before a rename the app asks open diagrams to save (`tessera:flush`). On a remote vault a save that finds a newer server copy keeps that copy beside the diagram as a conflict copy. When the file changes on disk with no local edits, the editor reloads it and keeps the page and view; with local edits it keeps the user's version and saves the other as a conflict copy. Each page keeps the encoding it had: compressed pages stay compressed and plain pages stay plain, a page added to a fully compressed file is compressed, and new files are plain XML so Git diffs stay readable. `diagrams_roundtrip.spec.ts` loads plain, compressed and mixed files in the engine, saves them without edits and compares every page and cell (labels, styles, links, wrapper properties, geometry and sibling order) with the shared reader.

## Keyboard

Keys go first to the app's keymap, evaluated with the `diagramFocus` context, and the frame forwards only the keys the keymap claims; everything else (arrows, Delete inside labels, copy and paste) stays with the engine. The shortcut editor lists every diagram command under Diagrams, also before the first diagram opens.

## Diagram diff

A diff of one `.drawio` or `.dio` file opens as two read-only canvases with the changes listed beside them. Clicking the file in source control, "Git: Open changes of current file", the staged and commit diffs of one file and the "Open diagram diff" button on a diagram in a multi-file diff all open it; "Diagram: compare with file" compares the open diagram with another one in the vault and also works without Git. "Show XML" opens the text diff of the same file.

- `model/diff.ts` matches pages by id (two single-page files match whatever their ids) and cells by id within a page. It reports additions, removals, relabels, formatting, restyles per style key, reconnections, regrouping, property and child XML changes, moves, resizes, reroutes, restacking, visibility and folding. Edge labels count as part of their connector.
- Layout changes (moves, resizes, reroutes, restacking) are hidden by default; the toolbar says how many are hidden and a toggle shows them.
- The canvases pan and zoom together. Removed cells are outlined on the old side, added cells on the new side and changed cells on both, each with a sign badge. Selecting a row reveals the cell on both sides without changing either file; F7 and Shift+F7 step through the changes.
- A file that the reader cannot parse, that is over the reader's limits or that has repeated page or cell ids shows the reason and a button for the text diff.
- `diagrams_roundtrip.spec.ts` checks that a file and the engine's save of it diff as unchanged; `diagram_diff.test.ts` covers the change model; `diagrams_diff.spec.ts` covers the view.

Not built: the summary line in multi-file diffs ("Diagram: 2 added, 1 removed") and the moved-shape line from old to new center. A renamed file is read from its new path on both sides.

## Copy as Mermaid

"Diagram: copy as mermaid" (also in the editor's more menu) writes the selection, or the current page when nothing is selected, as a Mermaid flowchart. The dialog shows the text beside a report and copies it as a fenced code block or as plain source. The `.drawio` file stays the source of truth; nothing is written to it.

- The frame classifies cells with the engine's own predicates and resolved styles (`frame/mermaidInput.ts`): layers, containers and swimlanes, tables, edges, edge labels, parts of composite shapes and nodes. `mermaid/export.ts` writes the text and is unit tested.
- Node shapes map to eight Mermaid forms (rectangle, rounded, circle, stadium, rhombus, hexagon, cylinder, parallelogram). Edges keep their arrowheads and, where Mermaid has a matching operator, their dashed or thick stroke. Containers become nested subgraphs and every edge is written after the last `end`.
- Ids are `n_` or `g_` plus a slug of the label, unique in model order, so they never collide with Mermaid's reserved words.
- The report lists what was simplified (formatting, approximated shapes, reversed arrows, folded tables, collapsed groups, joined labels) and what was left out (hidden layers, invisible cells, unlabeled images, connectors with a missing, hidden or unselected endpoint). It opens with a warning when a connector is missing from the text, and clicking a row selects that cell.
- Positions, sizes, colors, fonts and waypoints are never exported.

The Mermaid 12.4.1 parser in the app rejects an empty quoted label (`a[""]`), an empty subgraph title, a `%%` comment at the end of a statement and the bare ids `end` and `interpolate`; `"#160;"`, standalone comments and prefixed ids all parse. The exporter relies on each of these, and `diagram_mermaid.test.ts` runs its output through that parser.

The text panel that edits the drawing from Mermaid (milestone 2 of the enhancement plan) is not built.

## Status and parity

What works today, measured against the draw.io desktop and web editor. "Built" means implemented and covered by a test or a screenshot; "partial" names what is missing.

| Area | draw.io | Tessera | State |
|---|---|---|---|
| Open and save `.drawio`, `.dio` | Yes | Yes, no write on open, per-page encoding kept | Built |
| `.drawio.xml`, `.drawio.svg`, `.drawio.png` | Yes | Routed to the editor and saved back in the same form | Partial: no browser test yet |
| Multi-page files | Yes | Page strip: add, rename, duplicate, reorder, delete | Built |
| Undo and redo per file | Yes | Yes | Built |
| External change and conflicts | Desktop reloads | Reload without local edits, conflict copy with them, remote vaults as canvases | Partial: no browser test for the conflict path |
| Shapes | Full libraries | All libraries in `app.min.js` and the stencils, searchable, with recents and favorites | Built |
| Style editing | Format panel | Contextual style panel with skin palettes and custom color; stock style source dialog | Partial: gradients, fonts, spacing and per-side borders only through the style source |
| Arrange | Align, distribute, order, group, lock | Same, in the style panel and menus | Built |
| Layers | Yes | Layers panel: add, rename, hide, lock, reorder, move selection | Built |
| Find | Find and replace | Find with regular expressions | Partial: no replace |
| Format painter, copy and paste style | Yes | Yes | Built |
| Minimap | Outline | Yes | Built |
| Export SVG, PNG | Yes | Yes, with scale, transparency, dark version, editable embed; save to vault or download | Built, no automated test yet |
| Export PDF | Vector | Raster pages (one JPEG per page) | Partial |
| Visio, Gliffy, Lucidchart import, ELK layouts, libavoid routing, Mermaid and PlantUML import | Yes | No: `extensions.min.js` is not shipped (license decision) | Missing |
| Collaboration, cloud storage, plugins, AI | Yes | Out of scope | Not planned |
| Free-hand and pen drawing | Yes | Out of scope by request | Not planned |
| Copy as Mermaid with a report | No (imports Mermaid only) | Selection or page, eight shapes, subgraphs, edge styles | Built; see Copy as Mermaid |
| Shape-level diff of two revisions | Overlay in the web app's revision dialog | Side by side with a change list, from Git or two vault files | Partial: no summary line or moved-shape line; see Diagram diff |
| Mermaid text panel that applies edits to the drawing | No | Not built | Missing |
| Embeds in notes | n/a | `![[x.drawio]]` and `![[x.drawio#Page]]` render read-only as images through one hidden engine frame, only while on screen; clicking opens the diagram | Built |
| Shape backlinks, rename repair, graph | n/a | See `DIAGRAM_LINKS.md` | Built |
| Shape text in vault search | n/a | Vault search matches page names, shape labels (as plain text, compressed pages included) and tooltips; it never matches the XML itself | Built |
| Themes | Light, dark, sketch | The canvas, page, grid, selection and panels take Tessera's theme tokens in all four skins, light and dark (`tests/e2e/diagrams_skins.spec.ts`) | Built |
| Desktop app | Electron app | Same editor under the `app://` protocol, which sends the frame policy header (`tests/e2e-electron/diagrams_electron.spec.ts`, run in the test VM) | Built |
| Explorer icon | n/a | Diagram files show the `workflow` icon | Built |
| Demo diagrams | n/a | `Diagrams/Garden workflow.drawio` in the demo vault, embedded in the diagrams guide, with shapes linking to project notes | Built |
| Speed against stock | n/a | Opens 7 to 15 percent faster warm with about 40 percent less heap; drag matches; panning and zooming 10,000 shapes have worst frames 30 to 70 ms longer | Partial; see Measured in the finished editor |
