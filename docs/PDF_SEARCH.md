# PDF search design

Tessera shows a PDF by pointing an `<iframe>` at the file's object URL (`PdfView` in `src/features/core/viewers.tsx`). The browser's built-in PDF viewer draws the pages, so the app has no access to the text, no page model and no way to highlight a match. No PDF library is installed in `node_modules`, and the build has no network access, so neither in-viewer find nor vault indexing of PDF text can ship until a library is added. This document is the plan for when one is.

## Library

Use `pdfjs-dist` (Mozilla PDF.js), Apache 2.0. It parses PDFs in a web worker, exposes `page.getTextContent()` with per-item strings and transforms, and ships a `TextLayer` class that places transparent, selectable spans over the canvas. It runs the same way in Electron, the web build and Capacitor web views.

Alternatives considered:

- `mupdf.js` (WASM): faster and more accurate text extraction, but AGPL 3.0, which conflicts with distributing Tessera under its own license.
- `pdf-lib`: writes and edits PDFs; it has no text extraction or rendering.
- Electron `webContents.findInPage` on the built-in viewer: desktop only, gives no page number or match positions to the app, and cannot feed the vault index.

Licensing work: the repo has only its own `LICENSE`, so add a third-party notices file with the PDF.js Apache 2.0 license and ship it with the app. PDF.js bundles the standard 14 font metrics and CMaps (also Apache 2.0); ship the CMaps so CJK text extracts correctly.

## Loading

PDF.js adds hundreds of kilobytes gzip for the main module and more for the worker (measure on install), far above the 300 byte startup budget. Both load only on demand:

- The `pdf` view type stays registered in `features/core/viewers.tsx`, but its component becomes a small stub that `import()`s `features/pdf/PdfViewer.tsx` the first time a PDF tab opens.
- The worker is a separate Vite asset (`new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)`), so the main bundle never contains it. One worker is shared by every open PDF tab and the indexer.
- `isEvalSupported: false` and no remote font fetching, so the app's content security policy stays unchanged.

## Viewer

`PdfViewer` renders pages into a scrolling column. Each page has a canvas and a text-layer `div` built with PDF.js `TextLayer`. Only pages within one screen of the viewport render; pages further away release their canvas so a 500-page file does not hold 500 bitmaps. Text content per page is cached in memory for the life of the tab because find needs it for every page.

## Find in a PDF tab

Cmd+F (`editor:find`) in a focused PDF tab opens a find bar with the same controls as the editor's: query field, match count ("3 of 41"), next and previous (Enter, Shift+Enter, Cmd+G, Cmd+Shift+G), case and whole-word toggles (the existing `editor:find-toggle-case` and `editor:find-toggle-word` bindings). The command checks the active view type, so no new keybinding is needed.

Matching runs on a per-page string built by joining the page's text items, with an offset table from string index back to item index. Hyphenated line ends and whitespace runs are normalized before matching, and the offset table maps normalized positions back to the original items. Search runs page by page in idle callbacks and updates the count as it goes, so typing never blocks on a long file.

Highlighting wraps the matched character range in each affected text-layer span with a `mark` element styled with the editor's search match tokens. The current match gets the selected-match token and scrolls into view; if its page is not rendered yet, the viewer renders it first. Highlights on pages that scroll out are rebuilt when the page renders again.

## Vault search index

A setting `pdfSearch.indexText`, off by default, adds PDF text to the search pane. When on:

- The indexer walks PDF files from the metadata index in idle time slices of about 8 ms, one page per slice, on the shared worker.
- Each file's extracted text is stored in the existing search persistence (`src/core/search/persist.ts`, IndexedDB via `idb-keyval`) under a `pdf:` key, with the file's `mtime` and `size`. A file is reextracted only when either changes.
- The stored record is `{ mtime, size, pages: string[] }`, one normalized string per page. Text is capped at 200 kB per file and files above 50 MB are skipped; both limits are settings.
- Page strings feed the same tokenizer as notes, with document ids of the form `path#page=N`, so ranking and snippets work unchanged.
- A result opens the PDF view with `{ file, page: N }` in its view state, and the viewer scrolls to that page and runs find for the query.

Turning the setting off deletes the `pdf:` records.

## Buildable without the library

Everything above depends on reading PDF text. Without PDF.js the app could only route Cmd+F to Electron's `findInPage` while a PDF iframe has focus, which works on desktop alone and gives no match count to the app. It is left out to avoid a desktop-only code path that the library replaces.

## Tests

- Unit: generate a two-page PDF in the test as a string (a minimal PDF 1.4 file with one Helvetica text object per page and a computed `xref` table), load it with PDF.js in Node, and check page text, match counts with case and whole-word toggles, and hyphen normalization.
- Unit: the indexer skips unchanged files by `mtime` and `size`, honors the caps and stores nothing while the setting is off.
- End to end: write the generated PDF into a synthetic vault, open it, press Cmd+F, type a word, and check the count, the highlighted span and that Enter moves to the second page.
