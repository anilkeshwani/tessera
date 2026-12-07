# Live preview stability

Live preview hides Markdown syntax and reveals it only for the construct under the cursor (headings reveal for the whole heading line). `tests/e2e/editor_live_preview_shift.spec.ts` measures how far text moves when the cursor enters a construct: it records the position of a marker word later on the same line and of a word on the next line, before and after the cursor moves in.

## Measured shift

Desktop project, 1440 by 900 viewport, default theme. `dx` is the horizontal shift of the marker word on the same line; `dy` and next-line `dy` are vertical shifts.

| Construct | dx before | dx after | dy | Next line dy |
| --- | --- | --- | --- | --- |
| Bold | 29.8 | 29.8 | 0 | 0 |
| Italic | 14.1 | 14.1 | 0 | 0 |
| Inline code | 15.4 | 15.4 | 0 | 0 |
| Wikilink | 23.2 | 23.2 | 0 | 0 |
| Wikilink with alias | 104.8 | 104.8 | 0 | 0 |
| Markdown link | 170.6 | 170.6 | 0 | 0 |
| Heading | 19.3 | 0 | 0 | 0 |
| Level 6 heading | not measured | 0 | 0 | 0 |
| Highlight | 39.1 | 39.1 | 0 | 0 |
| Strikethrough | 39.1 | 39.1 | 0 | 0 |
| Tag | 0 | 0 | 0 | 0 |
| Footnote reference | 21.4 | 21.4 | 0 | 0 |

No construct moves text vertically. The spec fails if any vertical shift exceeds half a pixel or if heading text moves sideways.

## Headings

When the cursor is on a heading line, the leading `#` marks and the space after them hang in the left padding of the line (`lp-heading-hang` in `src/editor/live/inline.ts`). The heading text stays where it was. Headings with no text yet hang their marks too, and a line class (`lp-heading-empty`) gives the line its height, so the first typed letter does not move. Headings indented with spaces and headings inside lists, blockquotes and callouts (`- ## Title`, `> ## Title`) keep their marks inline, so their text still shifts by the width of the marks. While the cursor is inside the marks, the caret sits in the margin. The spec checks that level 6 marks stay inside the scroller with readable line length off; embedded editors have no left inset, so they keep the marks inline. In a narrow pane or on mobile the marks can be cut off, which is not verified.

## Inline constructs

Inline constructs shift later text by the width of the revealed syntax. Reveal is already limited to the construct under the cursor, so the remaining shift is the syntax itself; removing it would mean drawing the marks outside the text flow, which changes how the cursor moves through them.

## Fenced code in list items

A fenced code block indented under a list item renders as a code block with syntax highlighting and fence lines. Indentation is wrong and not fixed: the code block background starts at the line edge (556.7 px in the spec's layout), left of the list item text (572.9 px), and the two-space list indent shows inside the block.
