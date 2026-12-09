# Diagrams

Tessera opens and saves `.drawio` and `.dio` files in its own diagram editor. The editor draws with the open-source draw.io engine (Apache-2.0, version 32.8.3) running in a sandboxed frame, and Tessera supplies the interface around it: tool rail, shape library, style panel, pages, layers, find, export and keyboard shortcuts. The feature is called Diagrams; it is not affiliated with draw.io or JGraph.

## Architecture

The editor is the stock draw.io editor core (`EditorUi`) constructed without its menus, toolbars, sidebar or format panel inside a sandboxed `iframe`, driven by a Solid interface in the app over a `MessageChannel`. Stock dialogs (edit diagram source, edit style, page background) stay reachable from menus as a fallback.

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

### The frame

- `sandbox="allow-scripts"` without `allow-same-origin`, so the frame cannot read the app's storage, cookies or DOM, and `allow` turns off clipboard, camera, microphone and location.
- A Content-Security-Policy in `diagrams/frame.html`: `default-src 'none'`, scripts and styles from the app's own origin, images and fonts from the app's origin, `data:` and `blob:`, and `connect-src 'none'`, so no request leaves the frame.
- Before the engine loads, `frame/boot.ts` sets every service URL to `https://blocked.invalid`, turns off plugins, update checks, logging, cloud storage and remote fonts, replaces `window.open` and gives the frame an in-memory `localStorage`.
- Labels pass through `frame/sanitize.ts`, which removes scripts, event handlers, `javascript:` and remote URLs and CSS that loads anything. Links pass through `safeLink`, which allows wikilinks, vault paths, web and mail links, `tessera:` and `obsidian:` URIs and the engine's page links; the app opens them, never the frame.
- The protocol (`protocol.ts`) is a fixed set of calls from the app to the frame and events back. The frame accepts one port, once, from its parent window.

### Saving

Opening a file never writes it. A real change marks the tab dirty and saves 500 ms after the last edit, after the pointer is released, through the vault like every other file. Before a rename the app asks open diagrams to save (`tessera:flush`). On a remote vault a save that finds a newer server copy keeps that copy beside the diagram as a conflict copy. When the file changes on disk with no local edits, the editor reloads it and keeps the page and view; with local edits it keeps the user's version and saves the other as a conflict copy. Each file keeps the encoding it had: compressed pages stay compressed and plain XML stays plain, and new files are plain XML so Git diffs stay readable.

## Keyboard

Keys go first to the app's keymap, evaluated with the `diagramFocus` context, and the frame forwards only the keys the keymap claims; everything else (arrows, Delete inside labels, copy and paste) stays with the engine. All commands are listed in the shortcut editor under "Diagram:".
