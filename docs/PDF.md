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
- The browser's built-in viewer (the earlier `<iframe>`) gives the app no text, no page model and no way to draw on the page.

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
- The lines after the comment, up to the first blank line, are generated: the quote with a link back to the PDF, or an embed of the marked area. Tessera rewrites them.
- The text after that blank line, up to the next comment, is the note. You can edit it here or in the reader.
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
3. The best hit gives new `chars` and `rects`. If nothing matches, the annotation keeps its rectangles and the sidebar marks it as not found in the text.

### Merging

Two edited copies of a sidecar merge by annotation id. For an id on both sides, the copy with the later `modified` wins; a tombstone wins over an annotation it postdates. Git's line merge already handles most cases, because each annotation is a separate block. When a sync tool leaves conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) in the file, Tessera reads both sides, merges them this way and writes the file back clean.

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

## Security

- PDF.js runs with scripting off: Tessera never loads the PDF.js scripting sandbox, so JavaScript inside a PDF does not run. PDF.js 6.5 contains no `eval` path.
- The PDF bytes are passed to PDF.js directly. PDF.js never fetches the document by URL, and the worker, character maps, standard fonts and image decoders are bundled with the app. The reader makes no network request.
- Links inside a PDF go through Tessera's link handling. Web links open in the system browser; other schemes are ignored.
- Encrypted PDFs show a message instead of a password prompt. Damaged PDFs show the error PDF.js reports.
