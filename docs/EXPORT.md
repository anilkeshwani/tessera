# Export

Tessera exports a note as a self-contained HTML page and copies notes to the clipboard as rich text. All of these run from the command palette while a note is open.

## Copy as rich text

**Copy as rich text** copies the selection, or the whole note when nothing is selected, in two clipboard formats: `text/html` for apps that accept formatting (mail, Google Docs, Word) and `text/plain` for everything else. **Copy as HTML source** puts the same HTML on the clipboard as plain text, so pasting into a text editor shows the markup.

Both commands render the note with the reading view renderer and then rewrite the result for pasting:

- Headings, tables, code blocks and quotes get inline styles, because pasted HTML cannot carry a stylesheet. Tables get cell borders.
- Highlighted code keeps its token colors as inline `color` values.
- Task checkboxes become the characters ☑ and ☐.
- Callouts become bordered blocks with a bold title. Fold controls and footnote back links are removed.
- Math keeps the rendered KaTeX markup. Math that did not render is shown as monospace source.
- Vault images are kept as data URLs up to about 1.5 MB. Remote images are never downloaded; they, and larger or unreadable images, are replaced by their alt text in brackets.
- Wikilinks become plain text.
- Embeds appear as the reading view renders them.
- Scripts, frames, form controls, event handler attributes and `javascript:` links are removed.

## HTML export

**Export: Download this note as HTML** saves the rendered note as one HTML file with the theme colors inlined and vault images embedded as data URLs. Remote images keep their web address and are not downloaded. **Export: Download this note as HTML with contents** adds a table of contents built from the headings at the top.

Every heading gets an `id` from its text (lowercase, spaces as hyphens, a number appended for duplicates). Links such as `[jump](#Setup steps)` are rewritten to point at that id, and footnote references link to their notes, so links within the page work in a browser and in a PDF printed from it.

## Printing to PDF

Open the exported HTML file in a browser and print it to PDF. The page includes print CSS: 2 cm top and bottom margins, code blocks, tables and images kept on one page where they fit, and headings kept with the text that follows.

The page number appears at the bottom center as "3 / 12" through an `@page` `@bottom-center` margin box. Chromium supports `@page` margin boxes from version 131, and Electron 45 ships a newer Chromium, so page numbers appear when printing the exported file from Chrome or Edge. Tessera's own print command prints the open editor and does not use this CSS. Browsers without margin box support print the page without numbers, and some browsers add their own header and footer unless "Headers and footers" is turned off in the print dialog.
