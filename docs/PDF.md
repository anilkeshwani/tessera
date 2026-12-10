# PDF reader and annotation

Tessera opens PDFs in its own reader, built on Mozilla PDF.js. You can highlight, underline and strike through text, mark a rectangle around a figure, attach a note to any of them, and link to a page, a passage or an annotation from any note. Annotations live in a Markdown file beside the PDF, so the PDF itself is never rewritten.

## What users of other readers ask for

A short survey of forum threads, plugin pages and reviews for PDF++ and Annotator (Obsidian plugins), Zotero's reader, Readwise Reader and macOS Preview shaped the design. The conclusions, in our words:

- **Losing annotations is the complaint that never goes away.** Preview users report highlights that vanish after a save, or that still exist in the file but no longer draw. Writing into the PDF ties every annotation to the correctness of one save path, and a bad save damages the reader's own document. Tessera never writes the PDF.
- **Annotations locked inside one tool worry people.** PDF++ users praise how highlights link into notes, and worry in the same breath about losing them if the plugin stops working. Zotero keeps annotations in its database for fast, conflict-free sync, and its own users then ask how to reach them outside Zotero. Tessera's annotations are a plain Markdown note that any editor, Git and the vault's search can read.
- **Sync across devices has to be boring.** Annotator users report annotations made on one device not showing on another. Zotero's database approach exists to make sync merge cleanly. A sidecar file merges line by line in Git, and Tessera merges two edited copies by annotation id.
- **The link between a passage and a note is the feature.** PDF++ is loved because a link to a selection opens the PDF at that passage and the passage shows which notes cite it. Readwise Reader is praised for sending highlights to note apps without copying and pasting. Tessera links to pages, passages and annotations with the ordinary link syntax, shows backlinks inside the reader and extracts highlights into a note with links back.
- **Existing annotations must stay visible.** Zotero shows annotations already inside a PDF as read-only, locked items. Tessera does the same: it draws them and lists them, and never edits them.
- **Color matters, and so do rectangles.** Annotator users miss colored highlights and region selections. Tessera has several colors from the active skin's palette and an area tool for figures and equations.
- **Failure should be explicit.** Readwise added a clear message with a fallback when its PDF processing fails. Tessera says plainly when a PDF is encrypted or damaged.
- **Touch precision is hard.** Annotator users on iPad struggle to select text accurately with a pencil. Tessera's selection uses the browser's own text selection over the PDF text layer, which phones and tablets handle natively.

Sources consulted: the PDF++ plugin pages and forum threads, the Obsidian forum request for PDF annotation, the Annotator plugin page and forum threads, Zotero's knowledge base article on why annotations live in its database, Apple Community threads about Preview annotations, and Readwise Reader reviews.

## Library

The reader uses `pdfjs-dist` 6.5.438 (Mozilla PDF.js, Apache-2.0), pinned to that exact version. It parses PDFs in a web worker, renders pages to canvas, exposes each page's text with positions, and lays out a selectable text layer.

Alternatives considered:

- `mupdf.js` (WASM) renders and extracts text more accurately, but its AGPL license conflicts with Tessera's MIT license.
- `pdf-lib` writes PDFs but cannot render them or extract text. Tessera does not need it, because it never writes PDF files.
- The browser's built-in viewer in an `<iframe>` gives the app no text, no page model and no way to draw on the page.

`pdfjs-dist` declares `@napi-rs/canvas` as an optional dependency for rendering under Node. It installs into `node_modules` for development but is never imported by the app, and the built app does not contain it.

## Storage

### Decision

Annotations for `Papers/Paper.pdf` are stored in `Papers/Paper.annotations.md`, an ordinary Markdown note beside the PDF. The PDF file is opened read-only and never written.

Writing standard PDF annotations into the file was the alternative. It makes annotations visible in every PDF reader, but:

- a write bug corrupts the user's document, which is the failure users fear most;
- a PDF is a binary file, so two devices that both annotate produce a conflict that no tool can merge;
- Git and sync tools store a full copy of the PDF for every annotation change;
- the vault's search and backlinks cannot see inside it.

The sidecar has the opposite properties: Git diffs and merges it line by line, the vault indexes it like any note, Obsidian and any text editor can read it, and losing it never harms the PDF. An "Export annotated PDF" command that writes a copy with standard annotations for sharing is not built.

### Format

```markdown
---
annotation-target: "[[Papers/Paper.pdf]]"
pdf-fingerprint: 3f1c0e9b2a7d4c55e01f9a2b6c3d4e5f
tessera-annotations: 1
---

## Page 3

<!-- tessera-annotation {"id":"k3x9q2","type":"highlight","color":"yellow","page":3,"quote":{"exact":"the quoted passage","prefix":"text before ","suffix":" text after"},"chars":[118,136],"rects":[[72.5,640.12,298.4,652.3]],"created":"2026-12-09T10:21:00Z","modified":"2026-12-09T10:21:00Z"} -->
> the quoted passage [[Papers/Paper.pdf#page=3&annotation=k3x9q2|p. 3]]

A note about the passage. Any Markdown.

<!-- tessera-annotation {"id":"w8m1d0","type":"area","color":"blue","page":3,"rects":[[70,300,520,480]],"created":"2026-12-09T10:25:00Z","modified":"2026-12-09T10:25:00Z"} -->
![[Papers/Paper.pdf#page=3&rect=70,300,520,480]]
```

- The frontmatter's `annotation-target` links to the PDF. Renaming the PDF rewrites that link like any other, and Tessera finds a moved sidecar through it, so the pair stays together.
- `pdf-fingerprint` is the PDF's own document id. When the PDF is replaced by a new version, the id changes and Tessera places each annotation again by its quote.
- Each annotation starts with a one-line HTML comment holding its data as JSON. Reading view hides it. One annotation per line of JSON keeps Git diffs small.
- The lines right after the comment that have the generated form are rewritten by Tessera: the quote line ending in a link back to the annotation, or the embed of the marked area and its link. Any other text up to the next comment is the note, even when it starts on the line after the quote. You can edit it here or in the reader.
- Text from the PDF is escaped before it is written, in the sidecar and in extracted notes, so a quote cannot become HTML, an embed, a link, a tag, math, a comment or block syntax. `<`, `>` and `&` become entities, Markdown punctuation gets a backslash and `://` and `www.` are broken so they are not linked.
- An `id` must be 1 to 64 characters from letters, digits and `_` `-`. A data line with another id is kept as text and not read as an annotation.
- Tessera writes to `X.annotations.md` only when it is its own: the frontmatter has `tessera-annotations`, or the file has annotation lines. A note that only shares the name is left alone; annotations go to `X.annotations 2.md` (or the next free number) and a notice names the file that was passed over. Text Tessera does not own inside a sidecar is kept as written.
- `## Page N` headings group annotations by page. Annotations are sorted by page, then from the top of the page down.
- Deleted annotations leave a one-line tombstone, `<!-- tessera-annotation-deleted {"id":"…","deleted":"…"} -->`, at the end of the file, so merging two copies does not bring a deleted annotation back.
- Fields Tessera does not know are kept as they are.

| Field | Meaning |
| --- | --- |
| `id` | Random id, unique within the file. |
| `type` | `highlight`, `underline`, `strike` or `area`. |
| `color` | `yellow`, `green`, `blue`, `pink`, `purple` or `red`. The reader draws it with the active skin's color of that name. |
| `page` | Page number, starting at 1. |
| `quote` | Text annotations only. `exact` is the selected text; `prefix` and `suffix` are up to 32 characters around it. |
| `chars` | Start and end offsets of the quote in the page's text, as Tessera extracts it. A hint for finding the quote again. |
| `rects` | Rectangles `[x1, y1, x2, y2]` in PDF points on the unrotated page, origin at the bottom left. |
| `created`, `modified` | ISO 8601 timestamps. |

### Anchoring

An annotation is drawn from its `rects`, which are in the PDF's own coordinate system and so do not change with zoom, rotation or screen density. When the text has moved (a new version of the PDF, or a different text extraction), Tessera places it again from its quote:

1. If the page's text at `chars` is still `exact`, the anchor holds.
2. Otherwise Tessera searches the page, then the pages up to three before and after, for `exact`, and scores each hit by how much of `prefix` and `suffix` match and how close it is to the old position.
3. The best hit gives new `chars` and `rects`. The rectangles are measured again even when `chars` did not change, because a new version can keep the text and move it on the page. If nothing matches, the annotation keeps its old rectangles.

When the fingerprint changed, every annotation is placed again in the background when the PDF opens. A notice at the top of the reader counts the annotations that were placed again and those that could not be found; it closes by itself after ten seconds. Placing again is saved like any edit but is not an undo step.

### Merging

Two edited copies of a sidecar merge by annotation id. For an id on both sides, the copy with the later `modified` wins; a tombstone wins over an annotation it postdates. Git's line merge already handles most cases, because each annotation is a separate block. When a sync tool leaves conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) in the file, Tessera reads both sides, merges them this way and writes the file back clean.

## Reading

A PDF opens in its own tab. The toolbar holds the page panel toggle, the page number, zoom, the annotation colors, the area tool, dark pages, find and the annotations panel. The zoom menu sets fit width, fit page, fixed zoom levels, continuous or single-page scrolling, rotation and whether PDFs are included in vault search.

- Pages draw as they scroll into view. The left panel shows page thumbnails or the PDF's own table of contents.
- The reader remembers each file's page and zoom. Following a link inside the PDF, a thumbnail or an outline entry records a jump, and the app's back and forward step through those jumps before they change files.
- Dark pages recolor the page with the theme's text and background colors. In a dark theme they are on by default; `D` switches between them and the original colors.
- Find (Cmd+F or Ctrl+F) searches the whole document page by page, counts matches as it goes, marks every match on visible pages and moves with Enter and Shift+Enter.
- Annotations already stored inside the PDF are drawn by PDF.js and listed read-only under "In the PDF file".

### Keyboard

| Key | Action |
| --- | --- |
| `H`, `U`, `S` | Highlight, underline or strike through the selected text. |
| `1` to `6` | With text selected, highlight in that color. With an annotation selected, recolor it. |
| `N` | Highlight the selection and open its note. |
| `L` | Copy a link to the selection. |
| `A`, or Alt and drag | Mark an area. |
| `Delete`, `Enter` | Delete the selected annotation, or open its note. |
| Cmd+Z, Shift+Cmd+Z | Undo and redo annotation changes. |
| `=`, `-`, `0` | Zoom in, zoom out, fit width. Cmd with these keys still zooms the whole window. |
| `G` | Focus the page number. |
| `R`, Shift+`R` | Rotate clockwise or counterclockwise. |
| `[`, `]` | Toggle the pages panel or the annotations panel. |
| `D` | Dark pages on or off. |
| `Esc` | Close the popover, the find bar or the selection, in that order. |

The command palette lists the same actions under "PDF:" once a PDF has been opened in the session.

### Notes and extraction

The annotations panel lists annotations by page, with a color filter. Clicking one scrolls to it and opens its popover: color, style, copy link, delete and the note. "Extract to note" writes a new note, `<name> highlights`, with every quote and note in page order and a link back to each annotation. The "Linked notes" tab lists notes that link to the PDF, with the page each link points at.

## Links

Links to a PDF use the ordinary link syntax with a subpath. Tessera understands these keys, joined with `&`:

| Subpath | Opens |
| --- | --- |
| `#page=3` | Page 3. This is the common form other tools write. |
| `#page=3&chars=118-136` | Page 3 with that passage selected. |
| `#page=3&annotation=k3x9q2` | The annotation, flashed and selected. |
| `#page=3&rect=70,300,520,480` | Page 3 scrolled to that area. As an embed, a crop of that area. |
| `#height=400` | Embeds only: the embed's height in pixels. |

`[[Paper.pdf#page=3]]`, `[label](Paper.pdf#page=3)` and `![[Paper.pdf#page=3&rect=…]]` all work. Unknown keys are ignored, so links written by other tools still open the right page.

### Embeds

`![[Paper.pdf#page=3]]` draws page 3 in the note. With `rect=` it draws only that area (with a small margin), at the embed's width, and with `annotation=` it draws the annotated area or passage with its note under it. An embed renders when it scrolls near the viewport, and several embeds of one PDF share one parsed document. Clicking an embed opens the PDF there.

## Vault search

PDF text can feed the vault search index. It is off by default; turn it on in Settings, PDF reader, from the zoom menu ("Include PDFs in vault search") or with the palette command. When it is on:

- Each PDF's text is extracted page by page on a PDF.js worker of its own, one file at a time in idle time, so an open reader never waits behind it. One page may take 3 seconds and one file 30 seconds; past that the file's text stops at the last page read.
- The text goes to the search engine through `feedIndexedText`, the same channel as note text, as one line per page, so a result's line number is its page and opening a result scrolls to the match. Ranking and the query engine are unchanged.
- Extracted text is cached in IndexedDB (`tessera-pdf-text:<vault>`) by the file's SHA-256 hash, and each path remembers its size and modification time, so unchanged files are not read again. The cache keeps the 2,000 most recently used texts, tracked in a small `lru` record so pruning reads no text. Deleting or renaming a PDF drops or moves its path record. A file that cannot be read (encrypted or damaged) is remembered by hash and not parsed again until it changes.
- Files over 50 MB are skipped, and text stops at 500,000 characters per file, on a page boundary.
- Turning it off removes PDF text from the index.

While the setting is on, the reader's code loads in the background at startup, feeds cached text back into the index and indexes new or changed PDFs.

## Performance and loading

Nothing PDF-related loads at startup. The reader, its stylesheet and PDF.js are lazy chunks under `assets/lazy/` (the `pdf` group in `CHUNK_GROUPS` puts the reader, embeds, the demo generator and PDF.js in one chunk, so the startup bundle names one PDF chunk), which the service worker does not precache, and the worker, character maps, standard fonts, WASM image decoders and ICC profiles are copied from `pdfjs-dist` into `assets/lazy/pdfjs-6.5.438/`.

| Chunk | Raw | Gzip |
| --- | --- | --- |
| Reader, embeds, demo PDF generator and the PDF.js main thread library | 549,031 | 168,436 |
| Reader stylesheet | 16,793 | 3,675 |
| PDF.js worker (`pdf.worker.min.mjs`) | 1,271,915 | 378,396 |
| Worker assets folder, total | 4.6 MB | |

Measured in headless Chromium on an Apple silicon laptop with synthetic PDFs (`src/features/pdf/synthetic.ts`), scrolling at 2,400 pixels per second for 6 seconds (`PDF_PERF=1`, `tests/e2e/pdf_perf.spec.ts`):

| Pages | First page drawn | Frame p50 | Frame p95 | Longest frame | Canvases kept | JS heap growth |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | 348 ms | 16.7 ms | 18.1 ms | 26.6 ms | 3 | 1.7 MB |
| 300 | 230 ms | 16.7 ms | 19.9 ms | 34.2 ms | 4 | 2.1 MB |
| 1,000 | 230 ms | 16.7 ms | 19.5 ms | 36 ms | 4 | 2.6 MB |

Every PDF canvas, in the reader, thumbnails and embeds, is held to 16 million pixels and 8,192 pixels per side; past that it renders at lower density.

First-page time includes loading the reader chunks and starting the worker. Page sizes for long files are measured in batches of 50 after the first page draws. The canvases kept on screen hold about 4.3 million pixels (about 17 MB of bitmap memory) at these sizes; the cache limit is 26 million pixels. Extracting text for search took about 1 ms per page.

## Not built

- Export annotated PDF: writing a copy of the PDF with standard annotations for sharing.
- Editing or deleting annotations stored inside the PDF file; they are read-only.
- Opening encrypted PDFs with a password.
- Freehand ink, text boxes and stamps.
- Reflowed text or a reading mode for scanned PDFs, and OCR.

## Security

- PDF.js runs with scripting off: Tessera never loads the PDF.js scripting sandbox, so JavaScript inside a PDF does not run. PDF.js 6.5 contains no `eval` path.
- The PDF bytes are passed to PDF.js directly. PDF.js never fetches the document by URL, and the worker, character maps, standard fonts and image decoders are bundled with the app. The reader makes no network request.
- Links and outline entries inside a PDF open only `http`, `https` and `mailto` addresses, in the system browser with `noopener` (`openPdfLink` in `controller.ts`). Every other scheme is ignored with a notice: `tessera://` and `obsidian://` app links, which could create or change notes, and `file:`, `javascript:` and `data:` among them. A link element on the page carries no other address in its `href`. Links to another page of the PDF scroll the reader. Embeds draw the page as an image and follow no link inside it.
- Back and forward in a PDF tab step through jumps inside the document first, through `Leaf.setViewHistory`, then through the tab's file history.
- Encrypted PDFs show "This PDF is protected with a password" instead of a password prompt. Damaged or truncated files show "This file is damaged or is not a PDF".
- Pages render one at a time, nearest the viewport first, and only the visible pages and a small cache keep canvases, so a 1,000-page file does not hold 1,000 bitmaps.
