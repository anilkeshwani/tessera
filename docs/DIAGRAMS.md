# Diagrams

Tessera opens and saves `.drawio` and `.dio` files in its own diagram editor. The editor draws with the open-source draw.io engine (Apache-2.0, version 32.8.3) running in a sandboxed frame, and Tessera supplies the interface around it: tool rail, shape library, style panel, pages, layers, find, export and keyboard shortcuts. The feature is called Diagrams; it is not affiliated with draw.io or JGraph.

## Architecture

The editor is the stock draw.io editor core (`EditorUi`) constructed without its menus, toolbars, sidebar or format panel inside a sandboxed `iframe`, driven by a Solid interface in the app over a `MessageChannel`. The stock dialogs for editing the diagram source and the page background open from Tessera's menus; a shape's style source and connection points have Tessera's own dialogs (`ui/StyleDialogs.tsx`).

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

Measured on 2026-12-10 between 12:00 and 12:01, stock and Tessera alternating, three runs each, on a laptop running nothing else of ours, with a load average of 2.7 to 5.2 that includes the benchmark's own browser. Tessera holds about 40 percent less JS heap, opens cold faster, pans 10,000 shapes with worst frames of 17 ms against stock's 50 to 83 ms and matches stock on dragging. It is slower in three measures: warm open of 1,000 shapes (223 to 243 ms against 180 to 201 ms), warm open of 10,000 shapes (1,630 to 1,656 ms against 1,525 to 1,536 ms, about 7 percent) and zooming 10,000 shapes (worst frames of 117 ms against 83 to 100 ms). An earlier run on 2026-12-09 under a load average of 8 to 15 showed the same three gaps, wider.

Both sides run one routine (`tests/e2e/diagram_perf_measure.ts`) in headless Chromium with a 1,400 by 900 viewport and Playwright tracing off. The routine opens a synthetic file and sets one fixed scale on both sides (0.2 for 1,000 shapes, 0.06 for 10,000), because each app otherwise fits the file to its own canvas. It then drags 200 selected shapes with 30 real mouse moves, pans with 20 wheel steps, zooms with 10 Ctrl+wheel steps and reads the page's JS heap after a forced GC. The Tessera side is `tests/e2e/diagrams_perf.spec.ts` and runs only with `DIAGRAM_PERF=1`. The stock side loads the draw.io 32.8.3 web app, unpacked from the same pinned archive as the vendored files, in embed mode with every request to another host aborted; its script needs the full upstream web app, so it stays outside the repo.

| Measure | Stock, 1,000 shapes | Tessera, 1,000 shapes | Stock, 10,000 shapes | Tessera, 10,000 shapes |
|---|---|---|---|---|
| Cold open | 682 to 702 ms | 519 to 524 ms | 1,896 to 1,911 ms | 1,563 to 1,607 ms |
| Warm open | 180 to 201 ms | 223 to 243 ms | 1,525 to 1,536 ms | 1,630 to 1,656 ms |
| Shapes inside the visible canvas | 315 | 360 | 3,283 | 3,762 |
| Drag 200 shapes, worst frame | 33 ms | 33 ms | 100 ms | 83 to 100 ms |
| Pan 20 steps, worst frame | 17 ms | 17 ms | 50 to 83 ms | 17 ms |
| Zoom 10 steps, worst frame | 17 ms | 17 ms | 83 to 100 ms | 117 ms |
| JS heap | 57 MB | 37 MB | 198 MB | 120 MB |
| DOM nodes | 32,606 | 20,144 | 262,639 | 178,177 |

Earlier 1,000-shape runs ended at scale 0.18 and once dragged empty canvas. The routine's Ctrl+wheel step lands after a delay, and it landed after the routine had set the scale; the same delay moved a zoom the user set right after a wheel zoom, so every zoom from Tessera now drops the pending wheel steps (`diagrams_view_settle.spec.ts`). The routine waits for the wheel zoom, checks that the scale it set holds and the spec checks that the drag moved the shapes.

A CPU profile of the slower steps at 10,000 shapes puts the time in the engine and the browser. During the zoom, 1,006 ms went to native layout and paint and 166 ms to the engine's `lazyZoom`; Tessera's bridge took 37 ms, in `emitView`, which reads the container's scroll position after each view change and so forces a layout. The bridge sends the view once per animation frame: that did not shorten the zoom's worst frames, but it shortened the warm open of 10,000 shapes, which fires several view changes while it loads. During the warm open the engine's rendering led (342 ms in `mxText.updateBoundingBox` alone) and the bridge took 56 ms. The rest of the gap matches two engine-side causes measured earlier: Chromium does not reuse compiled code for a frame with an opaque origin, and Tessera's wider canvas draws about 15 percent more shapes at the same scale.

Cold open is not a like-for-like figure. Stock's includes loading its whole web app, served from disk through Playwright request routing; Tessera's starts with the app loaded and includes booting the first engine frame. Warm open compares the same step: stock loads a second file into its running editor, and Tessera opens a second file in a new tab, which takes the spare frame loaded after the first open. Tessera's canvas is wider (1,082 against 928 pixels, because its panels float over the canvas), so at the same scale it draws about 15 percent more shapes.

Pan and zoom used to be slower at 10,000 shapes (worst frames of 167 to 300 ms). The cause was autosave, not the frame's CSS or DOM: the benchmark edits by dragging, and 500 ms later the save serialized all 10,000 shapes in one long task in the middle of the pan, and once that was deferred, in the middle of the Ctrl+wheel zoom, which reports no view change until it settles. Stock's embed benchmark never saves, so it never paid that cost. Bisecting confirmed it: narrowing Tessera's canvas to stock's width, hiding every floating panel, dropping Tessera's frame stylesheet, silencing the frame's messages and turning off Chromium's isolation of sandboxed frames each changed the worst frames by less than the run-to-run noise (up to 100 ms at this size), while turning off the save cut pan from 217 to 300 ms to 50 ms. A save now waits until the pointer is up and both the view and the frame's own wheel, pointer and key input have been quiet for 800 ms (`armSave` in `session.ts`, `inputAge` in the bridge), for at most 10 seconds; a save that a rename or close asks for still runs at once. Wall time for the drag, pan and zoom steps is the same on both sides, because Playwright paces the input events, so the worst frame during each step is the number to compare. With tracing on, Playwright snapshots the whole DOM after every input and the Tessera numbers triple, so the spec turns it off.

### Getting the engine

`scripts/fetch_drawio.mjs` downloads the pinned release archive once, checks its SHA-256 and extracts only the files listed in `scripts/drawio_vendor.json` into `vendor/drawio/<version>/` (ignored by Git). `vite build` and `vite dev` run it through `scripts/vite_drawio_plugin.mjs` and copy the files into the build as `drawio/<version>/`. The app never downloads anything at run time.

| Field | Value |
|---|---|
| Source | `https://github.com/jgraph/drawio/archive/refs/tags/v32.8.3.tar.gz` |
| Size | 60,100,842 bytes |
| SHA-256 | `9bfe5ea59b3a23a84c96736a39bc17fe2291658e86c92033efca7cc61623c5f4` |
| Shipped | 37 MB: `app.min.js`, `stencils.min.js`, `shapes-14-6-5.min.js`, stylesheets, images, fonts, the English resource file and the math renderer (32 MB), plus the optional extensions (5.4 MB) |

In the installed web app the service worker leaves the engine out of the precache, because it is 37 MB. The service worker also never serves the engine: the frame's page and every file it loads come from a sandboxed document with an opaque origin, which Chromium does not let a service worker control. So the web app opens a diagram only online or from the browser's HTTP cache; the runtime rule for `/drawio/` and `/diagrams/` (`tessera-diagrams`) catches only the files the app page itself fetches, such as templates. The Electron app loads the engine from its bundle. Within a session that has opened a diagram, losing the connection breaks neither dialogs nor embeds: once the first diagram has loaded, the editor fetches the dialog group (`diagramDialogs` in `CHUNK_GROUPS`) and the embed code in idle time, and the service worker caches both (`tessera-lazy`, `isEngineOnly` in `vite.config.ts`). An embed draws with the started spare engine when there is one, so it needs no new frame. `diagrams_offline_cache.spec.ts` checks both. The app's other diagram chunks stay out of the precache because they do nothing without the engine. The file reader and the command table stay precached, because search, links and the shortcut editor use them without the engine. Navigation to `/diagrams/` and `/drawio/` never falls back to the app shell, so the frame cannot load the app inside itself.

The alternatives were a Git submodule (the repository is over 1 GB with history, and CI would clone it) and committing the subset (30 MB of minified code in Tessera's history at every engine update). A pinned, checksummed fetch keeps the repository small and makes an update one line.

`extensions.min.js` (4.8 MB) and `gliffy/drawio-gliffy.min.js` (0.6 MB) ship as separate files that the frame loads the first time an import, Mermaid insert, layout or routing command runs; opening the editor loads neither (`frame/extensions.ts`, `tests/e2e/diagrams_extensions.spec.ts`). They bundle libavoid under LGPL-2.1 and ELK under EPL-2.0 alongside Apache-2.0 code; they ship by the owner's decision, with the license texts and source pointers in `js/extensions.NOTICE.txt`, `js/elk/LICENSE.md` and `js/libavoid-js/` beside them. `"extensions": false` in `scripts/drawio_vendor.json` removes them from the vendor folder and the build; the commands then report that the extension is unavailable. `THIRD_PARTY_DIAGRAMS.md` lists the files, their notices and the license texts. PlantUML import is left out: it adds 1.9 MB for a text format Tessera does not otherwise read.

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
| Links: the frame passes only wikilinks, vault paths, web and mail links and `tessera:` and `obsidian:` URIs, and the app checks the link again before opening it. The engine strips `javascript:` from a cell's link, which would leave a relative-looking vault path, so a link the app refuses is no link at all to the engine (`getLinkForCell`). `tessera:` and `obsidian:` links go through the URI handler and its confirmation and never name a note | `frame/sanitize.ts`, `frame/bridge.ts`, `DiagramView.tsx` | `diagrams_review_regressions.spec.ts` (F7 follows links through the link hint under a selected shape: a web link arrives, a `javascript:` link does not; F2 routes `tessera://`), `diagram_open_limits.test.ts` |
| Links and keys from the frame act only right after the user did something in it: the frame has focus and the page has transient user activation. A script in the frame cannot open links, create notes or run commands on its own. Keys for commands that sync, close many tabs or leave the vault are never replayed from the frame, and the second key of a chord must complete an allowed chord | `session.ts` (`fromUser`, `NOT_FROM_FRAME`) | `diagrams_review_regressions.spec.ts` (L2) |
| Electron blocks any navigation of the frame. In every build a second document loading in the frame (the frame navigated itself) cuts the engine off: the frame is removed and the diagram becomes read-only | `electron/main.ts` (`will-frame-navigate`), `engine.ts` (`onLost`) | `diagrams_electron.spec.ts` in the VM |
| Size: a small compressed page can expand to gigabytes. In Electron the frame runs in its own renderer process, so a runaway inflate stalls the diagram and leaves the app window responsive; in a browser the frame may share the app's process. Before the engine sees a file, the editor and embeds check it against 32 MB of text, 32 MB inflated and 50,000 cells; the editor then offers "Open anyway" and an embed shows a message. Inside the frame `Graph.decompress` is replaced by a streaming inflate that stops at the same limit, which also covers pages selected later and imports. An embed render that takes over 20 seconds replaces the hidden renderer frame, which is also released after a minute with no embed on screen | `model/openLimits.ts`, `frame/inflateLimit.ts`, `embed.ts` | `diagrams_review_regressions.spec.ts` (F5 embeds, H2 editor), `diagram_open_limits.test.ts`, `diagrams_electron.spec.ts` in the VM (the frame's OS process differs from the window's) |
| Frame replies the app turns into images or PDF links are checked again: a page image must be a PNG data URL, and PDF link annotations take web and mail links only | `pdf.ts` | `diagram_open_limits.test.ts` |

A static web host must send the `_headers` rule for `/diagrams/frame.html` (Netlify and Cloudflare Pages read the file; other hosts need the same header configured). Without it the meta policy still blocks every request, the iframe's `sandbox` attribute still gives the frame an opaque origin inside the app, and the start guard keeps the page inert when opened on its own.

Print jobs have three limits. A page whose `<use>` elements would draw more than 50,000 elements beyond the markup's own (nested reuse that multiplies at each level, or a reference cycle) is refused: the SVG file check applies the cap to every page before it prints or previews and to the SVG export and clipboard copy, and shows `Page "name" contains unsafe or invalid SVG.` or `The export contains unsafe or invalid SVG.`. In Electron the print window checks the cap again and refuses a document that repeats shapes too many times. The hidden Electron print window runs one job at a time, so a second job fails at once with "A print job is already running." A job that has not produced a PDF 30 s after its window opens is abandoned: it fails with "The print job took too long and was stopped." and the window is destroyed, which frees the print window for the next job. In a browser the page prints through `window.print()` with no deadline and no refusal of a second job; the next print removes the previous job's sheets, so a browser that never fires `afterprint` does not block it. Tests: `diagram_print_safety.test.ts` (the cap), `electron_diagram_print.test.ts` (cap, deadline with fake timers, one job at a time, a window that cannot be created), `diagrams_electron.spec.ts` in the VM (the print window refuses a use bomb and leaves no window behind) and `diagrams_print_browser.spec.ts` (a second print after a missing `afterprint`).

### Saving

Opening a file never writes it. A file that fails to load, or that changes on disk to something the engine cannot read, leaves the editor read-only: the rail and toolbar go away, commands do nothing, the engine's model is disabled with an empty undo history and no save can run until a good load. The message offers "Reload" and "Open as text"; an outside change to a readable file reloads it by itself. A real change marks the tab dirty and saves 500 ms after the last edit, then waits until the pointer is up and the input and view have been quiet for 800 ms (at most 10 s after the first unsaved edit), through the vault like every other file. A save counts as pending from its first moment: it replaces the session's save promise before it asks the frame for the XML, so closing the tab, quitting, renaming, switching vaults and outside-change handling all wait for it. Closing a tab with a save in progress keeps the frame alive until the write lands. Before a rename, a vault switch and on quit the app asks open diagrams to save (`tessera:flush`); the web app also starts the save when the page is hidden or closed. On a remote vault that is offline, the pending write keeps its own text and retries when the connection returns, also after the tab closed; a retry whose text a later save replaced is dropped, so a reconnect during a second save never writes the older text over the newer one (`diagram_session_save_race.test.ts`). On a remote vault a save that finds a newer server copy keeps that copy beside the diagram as a conflict copy. When the file changes on disk with no local edits, the editor reloads it and keeps the page and view; with local edits it keeps the user's version and saves the other as a conflict copy. Editable PNG files follow the same rules, compared by their bytes; their conflict copy keeps the `.drawio.png` extension. Each page keeps the encoding it had: compressed pages stay compressed and plain pages stay plain, a page added to a fully compressed file is compressed, and new files are plain XML so Git diffs stay readable. `diagrams_roundtrip.spec.ts` loads plain, compressed and mixed files in the engine, saves them without edits and compares every page and cell (labels, styles, links, wrapper properties, geometry and sibling order) with the shared reader.

## Look and color

New shapes and connectors take a design preset that follows the active skin (`presets.ts`). Each skin has a default (Tile for Mosaic and Vanilla, Print for Editorial, Blueprint for Instrument) and the style panel offers the rest: Tile, Outline, Solid, Mono and Sketch in every skin. A preset sets the label font from the theme (Editorial uses its reading serif, the others their interface face), corner radius, line weight, arrowheads, label size and fill and line colors. The colors are `light-dark()` pairs, which draw.io reads natively, so a shape drawn in one scheme reads well in the other and in other draw.io editors. Presets apply only to new cells; a file opened from elsewhere keeps its styles. The frame cannot fetch the app's fonts, so the app sends the font bytes and the frame registers them (`frameAssets.ts`). The swatches in the style panel are each skin's named palette, nine hues with tint and ink pairs plus six neutrals.

The dark scheme never rewrites a file to display it. Three cases:

- A file with explicit colors keeps them in both schemes, as stock does.
- A file whose shapes leave fill or line unset draws them with the theme's shape colors in dark: the bridge sets draw.io's `--ge-dark-color` and `--ge-light-color` variables on the frame. `diagrams_skins.spec.ts` opens such a file in dark mode, checks the fill is dark and checks the file is never written.
- A file that uses `light-dark()` colors, such as everything Tessera draws, shows each scheme's half.

Selection handles, guides and the rubber band take the skin's accent. A new empty diagram shows three getting-started cards (add a shape, grow it with the hover arrows, browse the library) that disappear with the first shape.

## Keyboard

Keys go first to the app's keymap, evaluated with the `diagramFocus` context, and the frame forwards only the keys the keymap claims; everything else (arrows, Delete inside labels, copy and paste) stays with the engine. The shortcut editor lists every diagram command under Diagrams, also before the first diagram opens.

## Diagram diff

A diff of one `.drawio` or `.dio` file opens as two read-only canvases with a change list. Open it from Source control, commit history, "Git: Open changes of current file" or the "Open diagram diff" button in a multi-file diff. Git reads each side of a rename from the path it had at that revision. "Diagram: compare with file" compares two vault files without Git. "Show XML" opens the text diff.

- `model/diff.ts` matches pages by id (two single-page files match whatever their ids) and cells by id within a page. It reports additions, removals, relabels, formatting, restyles per style key, reconnections, regrouping, property and child XML changes, moves, resizes, reroutes, restacking, visibility and folding. Edge labels count as part of their connector.
- Layout changes (moves, resizes, reroutes, restacking) are hidden by default; the toolbar says how many are hidden and a toggle shows them.
- The canvases pan and zoom together. Removed cells are outlined on the old side, added cells on the new side and changed cells on both, each with a sign badge. Selecting a row reveals the cell on both sides without changing either file; F7 and Shift+F7 step through the changes.
- Selecting or hovering over a moved shape's row draws a dashed arrow from its old center to its new center on the new canvas. "Show moves" displays all move arrows on the page, including moves hidden from the change list.
- In a multi-file diff, visible diagram sections show shape counts next to "Open diagram diff". The summary omits zero counts and shows "Diagram: layout only" for layout changes alone or "Diagram: no shape changes" for unchanged shapes. An added or deleted file compares against an empty side. The summary requires readable diagram data and unambiguous IDs.
- A file that the reader cannot parse, that is over the reader's limits or that has repeated page or cell ids shows the reason and a button for the text diff.
- `diagrams_roundtrip.spec.ts` checks that a file and the engine's save of it diff as unchanged; `diagram_diff.test.ts` covers the change model; `diagrams_diff.spec.ts` covers the view.

## Copy as Mermaid

"Diagram: copy as mermaid" (also in the editor's more menu) writes the selection, or the current page when nothing is selected, as a Mermaid flowchart. The dialog shows the text beside a report and copies it as a fenced code block or as plain source. The `.drawio` file stays the source of truth; nothing is written to it.

- The frame classifies cells with the engine's own predicates and resolved styles (`frame/mermaidInput.ts`): layers, containers and swimlanes, tables, edges, edge labels, parts of composite shapes and nodes. `mermaid/export.ts` writes the text and is unit tested.
- Node shapes map to eight Mermaid forms (rectangle, rounded, circle, stadium, rhombus, hexagon, cylinder, parallelogram). Edges keep their arrowheads and, where Mermaid has a matching operator, their dashed or thick stroke. Containers become nested subgraphs and every edge is written after the last `end`.
- Ids are `n_` or `g_` plus a slug of the label, unique in model order, so they never collide with Mermaid's reserved words.
- The report lists what was simplified (formatting, approximated shapes, reversed arrows, folded tables, collapsed groups, joined labels) and what was left out (hidden layers, invisible cells, unlabeled images, connectors with a missing, hidden or unselected endpoint). It opens with a warning when a connector is missing from the text, and clicking a row selects that cell.
- Positions, sizes, colors, fonts and waypoints are never exported.

The Mermaid 12.4.1 parser in the app rejects an empty quoted label (`a[""]`), an empty subgraph title, a `%%` comment at the end of a statement and the bare ids `end` and `interpolate`; `"#160;"`, standalone comments and prefixed ids all parse. The exporter relies on each of these, and `diagram_mermaid.test.ts` runs its output through that parser.

### Mermaid text panel

"Diagram: toggle text panel" (View > Mermaid text) shows the current page as Mermaid text that edits the drawing. Applying the text relabels shapes and connectors and adds new shapes and connectors in one undo step; it never removes, moves or restyles anything.

- `mermaid/panel.ts` parses the panel's text with a strict grammar and plans the change against the projection the exporter produced (`mermaid/export.ts`). Deleting a line is an error that asks the user to delete on the canvas, and lines the projection marked read-only (folded tables, joined labels, images) cannot change.
- The frame applies the plan only when the page and its model revision match the ones the text came from (`frame/mermaidEdit.ts`). After any canvas edit or page switch the panel keeps the user's text and asks for a reload. A failed operation rolls back the whole plan without an undo step or a save.
- New shapes are placed next to the shape they connect to, without overlap. Labels are escaped, a locked layer or shape refuses the change and other layers are untouched.
- `diagram_mermaid_panel.test.ts` covers the grammar and planner; `diagrams_mermaid_panel.spec.ts` covers apply, undo, stale text, rollback and round trips of each form and operator in the engine.

## Status and parity

What works today, measured against the draw.io desktop and web editor. `DIAGRAM_PARITY.md` goes function by function through stock's menus and shortcuts. "Built" means implemented and covered by a test or a screenshot; "partial" names what is missing.

| Area | draw.io | Tessera | State |
|---|---|---|---|
| Open and save `.drawio`, `.dio` | Yes | Yes, no write on open, per-page encoding kept | Built |
| `.drawio.xml`, `.drawio.svg`, `.drawio.png` | Yes | Routed to the editor and saved back in the same form; an empty file opens as a new diagram. Shape links to notes in a `.drawio.svg` file stay in it as relative `<a>` links, which load nothing; the link index reads shape links from the diagram's own XML and skips exported SVG and PNG (`DIAGRAM_LINKS.md`) | Built (`tests/e2e/diagrams_formats.spec.ts`) |
| Multi-page files | Yes | Page strip: add, rename, duplicate, reorder, delete | Built |
| Undo and redo per file | Yes | Yes | Built |
| External change and conflicts | Desktop reloads | Reload without local edits, conflict copy with them, remote vaults as canvases | Built (`tests/e2e/diagrams_formats.spec.ts`) |
| Shapes | Full libraries | All libraries in `app.min.js` and the stencils, searchable, with recents and favorites | Built |
| Style editing | Format panel | Contextual style panel with skin palettes and custom color, gradients, font family, vertical alignment, text spacing, per-side borders, fill and line opacity, glass, shadow, line styles, line jumps and arrowhead pickers; style source dialog | Built; label position only through the style source |
| Arrange | Align, distribute, order, group, lock | Same, in the style panel and menus | Built |
| Layers | Yes | Layers panel: add, rename, hide, lock, reorder, move selection | Built |
| Find | Find and replace | Find and replace in labels, with regular expressions, one undo step (HTML labels change only in their text) | Built |
| Format painter, copy and paste style | Yes | Yes | Built |
| Minimap | Outline | Yes | Built |
| Export SVG, PNG | Yes | Yes, with scale, transparency, dark version, editable embed; save to vault or download | Built (`tests/e2e/diagrams_export.spec.ts`) |
| Export PDF | Vector with links | Raster pages (one JPEG per page) with clickable web and mail links on linked shapes | Partial: text and shapes are not vector, and links inside label text are not clickable |
| Visio, Gliffy, Lucidchart import, ELK layouts, libavoid routing, Mermaid import | Yes | Import command for Visio, Gliffy and Lucidchart files; Insert from Mermaid; ten layouts with a preview before applying; Route around shapes, Tidy connectors and stock's Tidy up window; all from the lazily loaded extension, with no network | Built; PlantUML left out |
| Collaboration, cloud storage, plugins, AI | Yes | Out of scope | Not planned |
| Free-hand and pen drawing | Yes | Out of scope by request | Not planned |
| Copy as Mermaid with a report | No (imports Mermaid only) | Selection or page, eight shapes, subgraphs, edge styles | Built; see Copy as Mermaid |
| Shape-level diff of two revisions | Overlay in the web app's revision dialog | Side-by-side canvases with a change list and move arrows for Git and vault comparisons | Built. Git handles renames and shows shape counts in multi-file diffs. |
| Mermaid text panel that applies edits to the drawing | No | Relabels and adds shapes and connectors in one undo step; never removes; refuses stale text | Built; see Mermaid text panel |
| Embeds in notes | n/a | `![[x.drawio]]` and `![[x.drawio#Page]]` render read-only as images through one hidden engine frame, only while on screen; clicking opens the diagram | Built |
| Shape backlinks, rename repair, graph | n/a | See `DIAGRAM_LINKS.md` | Built |
| Shape text in vault search | n/a | Vault search matches page names, shape labels (as plain text, compressed pages included) and tooltips; it never matches the XML itself | Built |
| Themes | Light, dark, sketch | The canvas, page, grid, selection and panels take Tessera's theme tokens in all four skins, light and dark (`tests/e2e/diagrams_skins.spec.ts`) | Built |
| Desktop app | Electron app | Same editor under the `app://` protocol, which sends the frame policy header (`tests/e2e-electron/diagrams_electron.spec.ts`, run in the test VM) | Built |
| Explorer icon | n/a | Diagram files show the `workflow` icon | Built |
| Demo diagrams | n/a | Six files in the demo vault's `Diagrams` folder: a workflow, an architecture with a Notes layer, a swimlane process, a roadmap with a Crew org chart page, an entity relationship model and a network layout. Each is embedded in the note it explains, colors are `light-dark()` pairs, and shapes link to demo notes (`tests/e2e/diagrams_roundtrip.spec.ts` opens, renders and round-trips each) | Built |
| Speed against stock | n/a | About 40 percent less heap; cold open is faster and drag matches stock; panning 10,000 shapes has worst frames of 17 ms against stock's 50 to 83 ms | Partial: warm open and zooming 10,000 shapes are slower than stock, for engine and browser causes; see Measured in the finished editor |
