# Stable live preview: proposals

> Spike branch `spike/stable-live-preview`. Not for merge. The prototypes in `src/editor/live/proto.ts` (switched on with the `?lpProto=` query flag) and the measuring spec `tests/e2e/editor_live_preview_shift_matrix.spec.ts` exist only as evidence for this document. Without the flag, live preview behaves exactly as on `main`.

## Recommendation

Build a hybrid by construct class, in this order:

1. **Links fold their target into a chip.** When the caret enters a Markdown link or a wikilink, the label stays as it is and the hidden part (`](url)`, `[[target|`, `]]`) becomes one small chip after the label. Clicking the chip or pressing a key opens the target for editing, ideally in the visual-mode link popover. This cuts the largest shifts (Markdown link 170.6 px, aliased wikilink 104.8 px, a long URL that rewraps the paragraph) to the chip's width, 16.4 px, and it never rewraps. Link expansion is the most common complaint about shifting that I found in other editors' forums. The prototype has one serious flaw to fix first: Delete at the end of a label silently removes the whole folded `](url)`, and Backspace at the start of an alias removes `[[target|`.
2. **Short paired marks keep their place at reduced size.** `**`, `*`, `` ` ``, `==` and `~~` stay in the text flow at half size: invisible (or faint, as a setting) at rest and faint when revealed. The reveal moves nothing because the width never changes. The price is a small gap around formatted words at rest (16.4 px around a bold word at 16 px text), and revealed marks are small: `**` and `==` read clearly at half size, `*` and `` ` `` barely, and `__` and `~~` look like a single character.
3. **Block prefixes hang in the margin, as headings already do**, and block reveals swap in rows of equal height.

Together, items 1 and 2 bring the share of reveals that rewrap a paragraph from 48% to 3% at readable line length, and from 55% to 13% on a phone-width column. Every horizontal shift of paired marks goes to zero, including headings, list items, right-to-left text and every font size tested. I would not build overlay ("floating") marks, line freezing or delayed reveal; the reasons are below. Estimated effort for items 1 to 3 with tests: 5 to 8 working days, plus 2 days for table cells, which need their own change.

Narrow plus chip leaves these inline shifts in place: inline HTML tags (61.1 px for `<u>`), footnote references (21.4), autolinks (19.5), inline math (19.1, a rendered widget swapped for source) and escapes (4.6). Autolinks and footnote references can take the chip or narrow treatment; inline HTML and math need the swap-for-source pattern replaced, which I did not prototype.

## Comparison of mechanisms

Shift numbers are from the spec at 16 px text, 1440 by 900, default theme. "Rewrap" is the share of 31 reveals in six realistic paragraphs that moved at least one later word to another visual line, at readable line length.

| Mechanism | Prototype | Paired marks shift | Link shift | Rewrap | What it costs | Effort |
| --- | --- | --- | --- | --- | --- | --- |
| Shipped behavior | none | 14.1 to 43.4 px | 23.2 to 245.8 px | 48% | Text jumps on every reveal and on leaving | |
| Reserve: marks invisible, full width | `reserve` | 0 | unchanged | 23% | Visible gaps of a full mark's width at rest (29.8 px around bold); paragraphs grow | 1 day |
| Dim: marks always faint, full width | `dim` | 0 | unchanged | 23% | Syntax always visible; same layout as reserve | 1 day |
| Narrow: marks at half size | `narrow`, `dim,narrow` | 0 | unchanged | 26% | Gaps half as wide (16.4 px around bold); faint dots in the `dim,narrow` variant | 1 to 2 days |
| Float: revealed marks drawn outside the flow | `float` | 0 | 0 | 0% | Marks overlap neighboring text; a link at a visual line start strands its `[` at the end of the previous line; the URL overlay covers the next line | 3 to 5 days, and still awkward |
| Chip: link targets fold into a chip | `chip` | unchanged | 16.4 px | 32% | Editing a URL takes a click or key; caret skips the folded part; expanding shifts as today (195.1 px), but on request; delete keys must not swallow the folded part | 3 to 4 days with popover |
| Narrow plus chip (recommended) | `narrow,chip` | 0 | 16.4 px | 3% | Both costs above | 4 to 6 days |
| Hang block prefixes in the margin | (exists for headings) | n/a | n/a | n/a | Marks can be cut off in narrow panes | 1 to 2 days |
| Delay or animate the reveal | not built | unchanged | unchanged | unchanged | Same shift, later; adds lag to typing | |
| Line freeze | not built | unchanged | unchanged | lower | Needs manual line layout; CodeMirror has no hook for it | weeks |
| Visual editing mode (reference) | exists | 0 | 0 | 0% | No direct editing of syntax | |

## The problem, measured

The spec records, for each construct, the position of a marker word later on the same line and of a word on the following line, before and after the caret enters. All coordinates are relative to the editor's content element, so scrolling cannot read as shift. In the construct matrix, each marker position is also read from a DOM range rectangle as a cross-check on `coordsAtPos`; the two agreed everywhere except the callout, where the marker sits inside a widget.

### Shift per construct

`dx` is the horizontal shift of the marker word on the line; `next dy` is the vertical shift of the line after the construct.

| Construct | dx (px) | next dy (px) |
| --- | --- | --- |
| Bold `**` | 29.8 | 0 |
| Italic `*` | 14.1 | 0 |
| Bold italic `***` | 43.4 | 0 |
| Bold written as `__bold__` | 37.7 | 0 |
| Inline code | 15.4 | 0 |
| Highlight | 39.1 | 0 |
| Strikethrough | 39.1 | 0 |
| Inline HTML `<u>` | 61.1 | 0 |
| Escape `\*` | 4.6 | 0 |
| Wikilink | 23.2 | 0 |
| Wikilink with alias | 104.8 | 0 |
| Wikilink to a heading | 14.8 | 0 |
| Markdown link | 170.6 | 0 |
| Markdown link with a long URL | -84.2 (rewraps) | 25.6 |
| Autolink `<https://...>` | 19.5 | 0 |
| Footnote reference | 21.4 | 0 |
| Inline math | 19.1 | 0 |
| Tag, `<span>` | 0 | 0 |
| Heading, level 6 heading | 0 (hang) | 0 |
| Bold in a heading | 21.3 | 0 |
| Bold in a list item, nested or not | 29.8 | 0 |
| Bold in a quote | 43.7 (14.0 is the `>` reveal) | 0 |
| Bullet marker | -2.8 | 0 |
| Task checkbox | 4.0 | 0 |
| Quote marker `>` | 14.0 | 0 |
| Heading in a list item | 14.8 | 0 |
| Heading in a quote | 26.1 | 0 |
| Fenced code block | n/a | 28.0 |
| Setext heading | 0 | 20.4 |
| Block math | n/a | 12.9 |
| Callout | n/a (inside a widget) | -22.8 |
| Image | -182.4 | 55.2 (the line grows 189.6) |
| Horizontal rule | n/a | 0 |

`docs/LIVE_PREVIEW_STABILITY.md` says no construct shifts text vertically. That holds for the twelve inline constructs it measures and is false for blocks: revealing a fenced code block pushes what follows down 28 px, because hidden fence lines shrink to `--space-3` and grow back to full code lines; a setext heading pushes it 20.4 px and block math 12.9 px. Callouts and images swap a rendered widget for source and move everything.

### Fonts and sizes

The shift scales linearly with font size and is larger in monospace, where every mark is as wide as a letter.

| Font | Bold | Italic | Inline code | Wikilink with alias | Markdown link |
| --- | --- | --- | --- | --- | --- |
| Proportional 12 px | 23.3 | 11.0 | 12.0 | 82.2 | 133.4 |
| Proportional 16 px | 29.8 | 14.1 | 15.4 | 104.8 | 170.6 |
| Proportional 24 px | 44.6 | 19.9 | 24.2 | 147.9 | 242.0 |
| Monospace 16 px | 38.5 | 19.3 | 19.3 | 144.5 | 221.6 |
| Serif 16 px | 30.8 | 15.1 | 16.0 | 106.2 | 174.1 |

### Entry modes

| Entry | Bold | Markdown link | Wikilink with alias |
| --- | --- | --- | --- |
| Arrow keys: presses to cross, shift events | 12 presses, 2 shifts of up to 29.8 px | 37 presses, 2 shifts of up to 211.4 px | 24 presses, 2 shifts of up to 104.8 px |
| Click on the construct's text | caret lands right, then the glyph moves 10.1 px away from the pointer | no reveal: a plain click follows the link | no reveal: a plain click opens the note (it created `Other note.md` for an unresolved link) |
| Drag from line start to a later word | selection ends 3 characters short | 26 characters short | 13 characters short |
| Typing the construct | caret jumps back 25.6 px on the space after `**` | 166.4 px on the space after `)` | 100.6 px on the space after `]]` |

Two findings stand out. Dragging a selection across a link reveals it mid-drag, so the word under the pointer moves and the selection ends 26 characters before the word the user aimed at. And while typing, the jump happens when the caret *leaves*: the space after a closing mark hides the marks, and the caret leaps left by their width. Leaving a construct by arrow key mirrors entering it.

### Wrapped paragraphs

Six realistic paragraphs (planning notes with bold, italic, code, highlights, links and wikilinks; 31 constructs) were measured at three column widths. For each construct the spec moves the caret inside and records every later word in the paragraph.

| Column | Reveals that rewrap | Reveals that change paragraph height | Words moved per rewrap (mean, max) | Largest push on the next paragraph |
| --- | --- | --- | --- | --- |
| Readable line length at 1440 | 48% | 6% | 5.1, 22 | 51 px |
| 900 px, full width | 48% | 10% | 4.7, 24 | 26 px |
| Phone, 412 px | 55% | 16% | 8.6, 30 | 51 px |

Half of all reveals push at least one word onto another line, and one in six on a phone changes the paragraph's height, which moves every later paragraph. Links cause most of it.

### Right-to-left text

The editor lays out lines left to right, so an RTL run is anchored at its left edge. Revealing `**` inside a Hebrew or Arabic sentence moves the *earlier* words (the first word moves 29.8 px) while the last word stays put; a Latin bold word inside Hebrew moves the last word instead. A Markdown link in Hebrew moves the last word 245.8 px and the first -63.3 px, because the URL is a left-to-right run that reorders the line.

### Tables

Clicking a table cell opens a nested editor that shows the cell's full Markdown source. For a cell with bold text and a link, the row below moved down 76.8 px (the cell wrapped onto more lines) and the cell's last word moved 108.2 px left. No prototype touches this.

### Visual editing mode

Visual mode, run through the same matrix, measured 0 for every construct, entry mode and paragraph, as expected: it never reveals syntax. Its arrow keys cross a Markdown link in 11 presses (37 in live preview), and a drag lands exactly. It still jumps when a typed link completes (153.2 px on `)`), because the source being typed collapses into the rendered link. For block cases, visual mode's caret filter kept the caret out of the block, so those zeros mean "never revealed".

## How other editors handle it

From public behavior, documentation and forum threads, gathered by a research pass that read some pages in full and saw others only as search-result snippets. "Snippet" marks a source seen only that way; "from memory" marks a claim with no source found.

| Editor | What it does | What the user pays | Source |
| --- | --- | --- | --- |
| Obsidian live preview | Hides syntax, reveals the construct at the caret; also reveals links during a selection | Long URLs expand and rewrap; users report hesitating to add links, cursor jumps and punctuation wrapping alone after hidden markup | [link expansion](https://forum.obsidian.md/t/live-preview-inhibit-disable-automatic-link-address-expansion/85279), [lines shift](https://forum.obsidian.md/t/to-hide-markdown-syntax-in-live-preview-so-it-doesn-t-show-formatting-markers/109155), [punctuation wraps](https://forum.obsidian.md/t/live-preview-punctuation-marks-parenthesis-and-spaces-after-words-that-are-bold-highlighted-math-or-after-links-gets-pushed-to-next-line/33544) |
| Typora | Expands a span to source when the caret enters | Same class of shift; no first-party write-up found | from memory |
| Bear 2 | "Markdown hiding" option hides markers outside the caret or selection; no always-show mode | Shift not documented; users report missing `#` reveals | [changelog](https://community.bear.app/t/bear-2-beta-changelog-apr-21-2023/10127) (snippet) |
| iA Writer | Never hides; Markdown is dimmed | No shift; syntax always visible. iA names reflow from show-near-cursor as the reason | [iA essay](https://ia.net/topics/markdown-and-the-slow-fade-of-the-formatting-fetish) |
| Ulysses | Markup stays visible, styled by theme; links edit in a popover | No shift; visual clutter | [Ulysses help](https://help.ulysses.app/editor/markup) (snippet) |
| Notion, Craft | Rich text with Markdown input shortcuts; links edit in a popover | No shift; syntax is gone after typing | [Notion shortcuts](https://www.notion.com/help/keyboard-shortcuts); Craft and the popover detail from memory |
| Zettlr | Setting to show syntax when the caret is inside or adjacent | Shift as in Obsidian, by description; the cited thread reports the setting not working | [Zettlr forum](https://forum.zettlr.com/d/175-show-markdown-syntax-setting-doesnt-work) |
| Logseq | Whole block switches to raw text while edited | Block-level jump; users report jitter | [Logseq forum](https://discuss.logseq.com/t/about-the-text-jitter-problem-when-editing-label-content/2120) (snippet) |
| HedgeDoc | Source editor with a separate preview pane | No shift; no inline rendering (inferred) | [feature page](https://pad.stuve.uni-ulm.de/s/features) (snippet) |
| Milkdown, Lexical | ProseMirror or Lexical rich text with input rules; Milkdown edits links in a tooltip | No shift; no syntax editing | [Lexical shortcuts](https://lexical.dev/docs/api/modules/lexical_react_LexicalMarkdownShortcutPlugin); Milkdown tooltip from a snippet |
| SilverBullet | Reveal at caret, plus Alt-click reveal and a toggle for raw view | Shift, with an escape hatch | [SilverBullet](https://silverbullet.md/Live%20Preview) |
| VS Code inline-preview extensions | Hide syntax with decorations; `markless` reveals near the cursor and has a show-all toggle | Shift near the cursor | [markless](https://github.com/MartinMarwad/markless) |
| Obsidian plugin "Link Hover Reveal" | Links stay collapsed; raw source only when the caret is strictly inside; hover popup edits the URL | Its stated purpose is avoiding jumps when arrowing through links | [plugin page](https://community.obsidian.md/plugins/link-hover-reveal) |

The CodeMirror forum discusses hiding syntax in terms of cursor motion (`atomicRanges`, keeping the caret out of replaced ranges) and does not treat layout shift ([hide markdown syntax](https://discuss.codemirror.net/t/hide-markdown-syntax/7602), [replace and cursor motion](https://discuss.codemirror.net/t/decorations-replace-and-cursor-motion/9330)). One thread reports a stuck cursor when hiding with transparent text and negative margins, fixed by `drawSelection` ([thread](https://discuss.codemirror.net/t/regarding-the-issue-of-cursor-misalignment-when-using-decoration-mark-to-hide-symbols/9354)); Tessera already draws its own selection.

Across editors there are four answers: reveal and accept the shift (Obsidian, Typora, Zettlr), never hide (iA Writer, Ulysses), never show (Notion, Milkdown, Tessera's visual mode), and collapse links with a popover editor (Ulysses, Milkdown, the Link Hover Reveal plugin). Of the change requests found, most concern links. The survey found no editor that keeps reveal-at-caret and removes the shift for paired marks, but it was not exhaustive.

## Candidate mechanisms

Each mechanism is described in CodeMirror 6 terms, with what it does to editing and what the user sees. "Measured" means the prototype ran through the full spec.

### Reserve the width (measured: `reserve`)

The paired marks stay in the document flow as text: a mark decoration (`lp-proto-mark`) with `color: transparent` at rest and the faint syntax color when revealed. Nothing is replaced, so revealing changes only a color.

- Shift: 0 for all paired marks, in every font, in headings, lists and RTL text. Typing a closing mark no longer makes the caret jump.
- Cost: a bold word carries 29.8 px of blank space at rest, visible as double spaces (`reserve-rest.png`). Paragraphs grow: the corpus at readable width needed one more line (589 to 614 px). Because a link's reveal now starts from a wider line, more reveals change paragraph height (13% against 6%).
- Editing: caret, selection, copy, undo and IME behave as in source mode because the text is real. The caret steps through the invisible marks one press at a time, but entering reveals them, so the user sees what they cross.
- Risks not verified: screen readers will read the transparent marks ("star star"), unlike replaced ranges, which leave the DOM. `aria-hidden` on a span inside `contenteditable` needs testing. Search highlights matches inside invisible marks.

### Never hide, only dim (measured: `dim`)

The same layout as reserve, with the marks faint at rest. This is iA Writer's answer. It is honest about the gaps, since they now contain visible marks, and it removes the "where did that space come from" question. For many readers it is no longer live preview, since the point of the mode is a clean page.

### Narrow marks (measured: `narrow` and `dim,narrow`)

Reserve, with the marks set at `font-size: 0.5em`. Revealed marks keep the same size, so the reveal still moves nothing.

- Shift: 0 for paired marks. Rest cost halves: 16.4 px around bold instead of 29.8 px, 7.8 px around italic.
- With `dim,narrow` the marks at rest are small faint dots (`dim+narrow-rest.png`), which reads as deliberate typography. With `narrow` alone the gap is empty (`narrow-rest.png`).
- Revealed marks at half size are small (`narrow-marks-2x.png`, at 2x): `**` and `==` read clearly, `*` and `` ` `` barely, and `__` and `~~` look like one underscore and one dash. At 12 px text they are 6 px tall. Drawing them larger with a transform keeps the layout but makes them collide with the neighboring letters (`bigreveal`). A compromise is to reveal at 0.65em over a 0.5em rest size, which brings back a 2 to 4 px shift per construct; not measured. A smaller size (0.35em) would shrink the gap further and make revealed marks hard to read; 0.5em is the compromise I would test with users.
- Letter-spacing and condensed fonts do not help much: `**` is two narrow glyphs whose width is mostly side bearing, and font-stretch needs a variable font with a width axis, which the default text font does not have.

### Out-of-flow marks (measured: `float`)

Revealed marks get `position: absolute` with no offsets, so they keep their static position but take no space, then a transform raises them above the line at 0.7em (the same trick as the existing heading hang). Link targets draw as a bordered overlay below the line.

- Shift: 0 for everything it covers, including links, and 0% rewrap.
- What the user sees is the problem (`float-bold.png`, `float-link.png`). Raised `**` sit over the previous line's descenders. When a link starts a visual line, its `[` is stranded at the end of the line above, because that is where its static position falls. The URL overlay covers the start of the following line. Marks at a line start hang into the margin (9 px left of the text column in the spec).
- Editing, as measured: arrow down from a link label lands on the next line, and a click on the following line landed correctly, but the overlay did not cover the clicked word, so the spec proves little. Expected and not observed: the caret is drawn inside the floating spans, so moving through `**` should show it jump up and back, and clicks on text under the URL overlay hit the overlay. In RTL text the fixed left-pointing transform puts opening marks on the wrong side (layout measured, placement not checked by eye).
- Verdict: it trades movement for overlap. The heading hang works because the left margin is empty; nowhere inside a paragraph is.

### Link chip (measured: `chip`)

When the caret enters a Markdown link, the `[` is hidden and `](url)` is replaced by an atomic widget (a 0.75em arrow chip) with the URL as its tooltip. For wikilinks, `[[target|` is hidden and `]]` becomes the chip. Hidden pieces are added to `atomicRanges`, so the caret skips them. A click on the chip, or Alt+Enter in the prototype, expands the link to full source until the caret leaves the line.

- Shift: 16.4 px for every link, whatever the URL length (12.4 px at 12 px text, 24.1 px at 24 px). No rewraps from long URLs.
- Arrow keys cross a link in 11 presses instead of 37. A drag across a link ends 1 character off instead of 26.
- Typing a link: the URL stays visible while being typed and folds into the chip on the closing `)` (a 148.5 px jump), the same moment visual mode collapses it.
- Measured on expand: Alt+Enter and a click on the chip both show the source; the click puts the caret in the URL. Expanding shifts the line as today (195.1 px for the Markdown link, 88.5 px for the aliased wikilink), but only on request.
- Measured breakage: CodeMirror's delete commands treat an atomic range as one unit. Delete at the end of a label removed the whole `](https://example.com/page)`, leaving `[label`; Backspace at the start of an alias removed `[[Other note|`, leaving `alias]]`. Shipped behavior removes one character in both cases. The real feature needs a delete handler: either step into the folded part (expand it and delete one character) or remove the link syntax as a whole and keep the label, in one undo step.
- Cost: changing a URL needs an explicit action. That is the trade users ask for, but it must be discoverable: the chip needs a hover state and a keyboard command named in the command palette. The visual-mode popover (`src/editor/visual/popover.ts`) already edits link text and target with suggestions; reusing it is the main work.
- Search: a match inside a folded URL is invisible until expanded. Find should expand the link holding the current match.

### Hanging block prefixes (exists for headings)

Headings already hang their `#` marks in the left padding. The same applies to quote markers (14.0 px), headings inside lists and quotes (14.8 and 26.1 px) and the `>` reveal under bold in a quote. Lists are already stable (bullet -2.8 px, checkbox 4.0 px), because their hanging indent is measured per line.

Block reveals need equal-height swaps. Hidden fence lines shrink to `--space-3` (the reading view's padding) and the revealed fences are full code lines, so the block grows 28 px; a hidden setext underline is set to `line-height: 0.6`; block math renders 12.9 px shorter than its source. Keeping hidden fence lines and the setext underline at full line height removes those jumps, at the cost of a taller code block at rest (the language label has room in the fence line). Callouts and images cannot swap in place; there the better answer is visual mode's pattern, an edit control or a source popover.

### Compensate width (not built)

Reveal the marks and shrink something else by the same amount: negative margins on the marks, or negative letter-spacing on the construct's text. Margins equal to the mark's width are the reserve mechanism with extra steps: zero-width marks overlapping the text, so revealed marks overprint letters. Squeezing the word by 29.8 px over "bold" means about 7 px less per letter, which destroys it. Only tiny marks could be compensated, and those are better reserved.

### Shift the other side, or anchor the clicked word (not built)

Inline text can only grow to the right in a left-to-right line; moving text before the construct means shifting the line start, so the paragraph's left edge moves instead. For a click, the editor could keep the clicked glyph under the pointer by scrolling, but horizontal scrolling inside a wrapped paragraph does not exist. The measured click problem (the glyph moves 10.1 px from the pointer) disappears with reserved marks anyway.

### Delay or animate (not built)

Revealing after the caret rests (say 400 ms) or animating the width does not reduce the shift, it moves it in time; the eye can follow an animation, but the text under the caret still moves, and replace decorations cannot animate width without a widget per mark. One small part is worth keeping: a "sticky" reveal that waits for the caret to leave the word before hiding would remove the jump on the space after a closing mark. With reserved marks it is not needed.

### Reveal on intent only (exists as visual mode)

Revealing only on a key, double-click or a second arrow press at the boundary is visual mode with a shortcut to source. Tessera has both modes, so a third is a setting for few users. The link chip is this idea applied where it pays most.

### Line freeze (not built)

Locking the paragraph's line breaks while the caret is inside, so that a reveal only lengthens the current visual line, would need line breaks the editor controls. CodeMirror leaves wrapping to the browser; freezing would mean inserting soft breaks as widgets or measuring every line, with its own bugs at every edit. With narrow marks and link chips, only 3% of reveals rewrap at readable width, so there is little left for it to fix.

## Prototype results

Shift and reflow per prototype, from the same spec. Paired marks are bold, italic, bold italic, code, highlight and strikethrough.

| Measure | Shipped | Reserve | Narrow | Float | Chip | Narrow plus chip | Visual mode |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Paired marks, largest dx | 43.4 | 0 | 0 | 0 | 43.4 | 0 | 0 |
| Markdown link dx | 170.6 | 170.6 | 170.6 | 0 | 16.4 | 16.4 | 0 |
| Wikilink with alias dx | 104.8 | 104.8 | 104.8 | 0 | 16.4 | 16.4 | 0 |
| Long link next-line dy | 25.6 | 25.6 | 25.6 | 0 | 0 | 0 | 0 |
| Rest width added before a marker after bold | 0 | 29.8 | 16.4 | 0 | 0 | 16.4 | 0 |
| Rewrap, readable width | 48% | 23% | 26% | 0% | 32% | 3% | 0% |
| Rewrap, 900 px | 48% | 19% | 19% | 0% | 32% | 6% | |
| Rewrap, 412 px | 55% | 19% | 19% | 0% | 48% | 13% | |
| Words moved per rewrap, readable (mean, max) | 5.1, 22 | 8.6, 21 | 7.5, 21 | 0 | 2.2, 5 | 1.0, 1 | 0 |
| Paragraph height changes, readable | 6% | 13% | 10% | 0% | 0% | 0% | 0% |
| Corpus height at rest, readable | 589 | 614 | 614 | 589 | 589 | 614 | 589 |
| Drag across bold / link: selection error (chars) | -3 / -26 | 0 / -26 | 0 / -26 | 0 / 0 | -3 / -1 | 0 / -1 | 0 / 0 |
| Arrow presses to cross a link | 37 | 37 | 37 | 37 | 11 | 11 | 11 |
| Caret jump on typing past bold | -25.6 | 0 | 0 | -6.8 | -25.6 | 0 | -5.0 |
| Hebrew bold, first word dx | 29.8 | 0 | 0 | 0 | 29.8 | 0 | |
| Table cell, row below dy | 76.8 | 76.8 | 76.8 | 76.8 | 76.8 | 76.8 | |

### Shift per construct and prototype

Horizontal shift of the marker word in px; "next" is the vertical push on the following line where it is not zero. Reserve and dim give the same numbers as narrow.

| Construct | Shipped | Narrow | Float | Chip | Narrow plus chip | Visual mode |
| --- | --- | --- | --- | --- | --- | --- |
| Bold | 29.8 | 0 | 0 | 29.8 | 0 | 0 |
| Italic | 14.1 | 0 | 0 | 14.1 | 0 | 0 |
| Bold italic | 43.4 | 0 | 0 | 43.4 | 0 | 0 |
| Bold as `__bold__` | 37.7 | 0 | 0 | 37.7 | 0 | 0 |
| Inline code | 15.4 | 0 | 0 | 15.4 | 0 | 0 |
| Highlight | 39.1 | 0 | 0 | 39.1 | 0 | 0 |
| Strikethrough | 39.1 | 0 | 0 | 39.1 | 0 | 0 |
| Inline html u | 61.1 | 61.1 | 61.1 | 61.1 | 61.1 | 0 |
| Inline html span | 0 | 0 | 0 | 0 | 0 | 0 |
| Escape | 4.6 | 4.6 | 4.6 | 4.6 | 4.6 | 0 |
| Wikilink | 23.2 | 23.2 | 0 | 16.4 | 16.4 | 0 |
| Wikilink with alias | 104.8 | 104.8 | 0 | 16.4 | 16.4 | 0 |
| Wikilink heading | 14.8 | 14.8 | -8.4 | 8 | 8 | 0 |
| Markdown link | 170.6 | 170.6 | 0 | 16.4 | 16.4 | 0 |
| Long markdown link | -84.2 (next 25.6) | -84.2 (next 25.6) | 0 | 16.4 | 16.4 | 0 |
| Autolink | 19.5 | 19.5 | 19.5 | 19.5 | 19.5 | 0 |
| Footnote reference | 21.4 | 21.4 | 21.4 | 21.4 | 21.4 | 0 |
| Inline math | 19.1 | 19.1 | 19.1 | 19.1 | 19.1 | 0 |
| Tag | 0 | 0 | 0 | 0 | 0 | 0 |
| Heading | 0 | 0 | 0 | 0 | 0 | 0 |
| Level 6 heading | 0 | 0 | 0 | 0 | 0 | 0 |
| Bold in heading | 21.3 | 0 | 0 | 21.3 | 0 | 0 |
| Bold in list item | 29.8 | 0 | 0 | 29.8 | 0 | 0 |
| Bold in nested list item | 29.8 | 0 | 0 | 29.8 | 0 | 0 |
| Bold in quote | 43.7 | 14 | 14 | 43.7 | 14 | 0 |
| Bullet marker | -2.8 | -2.8 | -2.8 | -2.8 | -2.8 | 0 |
| Task marker | 4 | 4 | 4 | 4 | 4 | 0 |
| Quote marker | 14 | 14 | 14 | 14 | 14 | 0 |
| Heading in list | 14.8 | 14.8 | 14.8 | 14.8 | 14.8 | 0 |
| Heading in quote | 26.1 | 26.1 | 26.1 | 26.1 | 26.1 | 0 |
| Fenced code | n/a (next 28) | n/a (next 28) | n/a (next 28) | n/a (next 28) | n/a (next 28) | n/a |
| Horizontal rule | n/a | n/a | n/a | n/a | n/a | n/a |
| Setext heading | 0 (next 20.4) | 0 (next 20.4) | 0 (next 20.4) | 0 (next 20.4) | 0 (next 20.4) | 0 |
| Block math | n/a (next 12.9) | n/a (next 12.9) | n/a (next 12.9) | n/a (next 12.9) | n/a (next 12.9) | n/a |
| Callout | n/a (next -22.8) | n/a (next -22.8) | n/a (next -22.8) | n/a (next -22.8) | n/a (next -22.8) | n/a |
| Image | -182.4 (next 55.2) | -182.4 (next 55.2) | -182.4 (next 55.2) | -182.4 (next 55.2) | -182.4 (next 55.2) | 0 |

### Editing concerns per mechanism

M is measured in the spec, R is reasoned from how the mechanism works, U is unverified.

| Concern | Narrow (and reserve, dim) | Float | Chip | Block hang and equal-height swaps |
| --- | --- | --- | --- | --- |
| Caret by arrow keys | M: same presses as shipped (12 across bold), no dead presses | M: same presses; R: caret drawn up in raised marks | M: 11 presses across a link instead of 37 | R: as headings today |
| Click and drag selection | M: click and drag land exactly | M: exact in the spec | M: drag 1 character off across a link | R: unchanged |
| Typing past a closing mark | M: no caret jump | M: 2 to 7 px jumps | M: 148.5 px jump on the closing `)` as the URL folds | n/a |
| Copy and undo | R: document text unchanged, copy gives source | R: same | M: Delete and Backspace swallow the folded part; R: undo restores it | R: unchanged |
| IME | M (CDP only): correct | M (CDP only): correct | M (CDP only): correct | U |
| Find highlights | R: matches inside invisible marks highlight a gap | R: highlights on raised marks | R: matches in a folded URL are hidden until expanded | R: unchanged |
| Spell check | R: marks are punctuation; U | R: same | R: URL leaves the DOM while folded | R: unchanged |
| Screen readers | U: transparent marks are in the DOM and may be read | U | R: chip has an aria-label | U |
| Right-to-left text | M: 0 shift in Hebrew and Arabic | M: 0 shift; R: marks drawn on the wrong side | M: 16.4 px | U |
| Mobile and touch | U: half-size marks are small | U: overlays on small screens | U: chip is a small tap target | U: marks cut off in narrow panes |
| Long notes | R: decorations cover the viewport only, as today; one mark decoration replaces each hidden range | R: same as narrow | R: widgets only for revealed links | R: unchanged |

IME composition through Chromium's composition API (`Input.imeSetComposition`) inserted the composed text correctly inside bold and inside a link label in the shipped build and in the narrow, float and chip prototypes; no reveal flipped during composition. This is not a test with a real OS input method.

Breakage seen: in the float prototype the `[` of a link at a visual line start strands at the previous line end. In the chip prototype, Delete and Backspace next to the folded part remove all of it (above), and the first version used the same class name for the editor flag and the widget, so every click was taken for a chip click; renaming fixed it, but the real feature needs a click test on each construct class. No breakage of caret movement or selection was seen in reserve, dim or narrow.

### Screenshots

Each image is one paragraph at 16 px with readable line length: at rest, with the caret in "northern ridge", and with the caret in the link "earlier field log".

| | |
| --- | --- |
| Shipped, at rest | ![](stable_live_preview/current-rest.png) |
| Shipped, caret in bold | ![](stable_live_preview/current-bold.png) |
| Shipped, caret in link: the URL rewraps the paragraph | ![](stable_live_preview/current-link.png) |
| Reserve, at rest: full-width gaps | ![](stable_live_preview/reserve-rest.png) |
| Dim, at rest | ![](stable_live_preview/dim-rest.png) |
| Narrow, at rest | ![](stable_live_preview/narrow-rest.png) |
| Dim plus narrow, at rest | ![](stable_live_preview/dim+narrow-rest.png) |
| Narrow, caret in bold | ![](stable_live_preview/narrow-bold.png) |
| Narrow plus chip, caret in link | ![](stable_live_preview/narrow+chip-link.png) |
| Chip, caret in link | ![](stable_live_preview/chip-link.png) |
| Narrow, six marks revealed at once, at 2x | ![](stable_live_preview/narrow-marks-2x.png) |
| Shipped, the same six revealed, at 2x | ![](stable_live_preview/current-marks-2x.png) |
| Narrow with revealed marks scaled up by a transform (`bigreveal`): they collide with neighbors | ![](stable_live_preview/narrow+bigreveal-marks-2x.png) |
| Float, caret in bold | ![](stable_live_preview/float-bold.png) |
| Float, caret in link: stranded `[` and URL overlay | ![](stable_live_preview/float-link.png) |

## Proposal

### Build first

1. **Link chip with the popover** (3 to 4 days, including a delete handler that never removes a folded part silently). It removes the largest shifts and most of the reflow, it matches what users of other editors request, and Tessera already has the popover. Keyboard: Cmd+K on a link opens the popover, as in visual mode; Right Arrow at the label end steps over the chip. The chip needs a visible focus and hover state in all four skins.
2. **Narrow paired marks** (1 to 2 days), with a setting for the rest state: hidden gap (default) or faint dots. This is the item where the owner should look at `narrow-rest.png` and `dim+narrow-rest.png` and decide whether the gap is acceptable; if it is not, the honest fallback is shipped behavior for paired marks, since their shift is small (14 to 43 px) and never rewraps more than a word or two once links are folded.
3. **Hang quote markers and headings in lists and quotes; equal-height block swaps** for fenced code and setext headings (1 to 2 days).
4. **Table cells** (2 days, separate): run the live-preview inline extension with the same mechanisms inside the cell editor instead of raw source, so entering a cell stops growing the row.

### Offer as a setting

"Syntax at rest" with two values for paired marks: *hidden* (narrow, invisible) and *faint* (narrow, dim). Possibly a third, *full source on reveal*, for users who want shipped behavior. I would not expose more than that; the chip for links should not be optional once it has a popover.

### Do not build

Floating marks (overlap is worse than movement inside a paragraph), compensating widths, line freeze, delayed or animated reveal, and a separate intent-only mode.

### Risks

- Accessibility: transparent marks are in the DOM and may be read aloud; needs a screen reader check on macOS and Windows.
- Mobile: half-size marks and the chip are small touch targets; neither was tested on a device.
- Search and spell check: matches inside invisible marks or folded URLs; spell check skipping punctuation was assumed, not tested.
- Plugins and themes that style `.cm-formatting` or rely on replaced marks will see marks in the DOM.
- Users who edit URLs often will find the chip slower than typing in place.

### Tests that would prove it

- The matrix spec, turned into assertions: dx at most 0.5 px for paired marks, dx at most the chip width for links, in proportional, serif and monospace fonts at 12, 16 and 24 px, in headings, lists, quotes and RTL lines.
- Reflow: no rewrap from paired marks and at most one moved word from links across the corpus at the three widths.
- Entry modes with real input: arrow keys, click, drag, typing and leaving by typing a space; selection end equals the aimed offset.
- Unit tests on `buildInline`: which ranges are marks, replaced or atomic for each construct and caret position.
- Popover tests reused from visual mode for the chip.
- Copy, undo, find and IME (CDP composition) checks per construct class, and an Electron run in the VM for the desktop build.

## Fenced code inside list items

The indentation bug belongs in a separate change. It shares nothing with reveal except the hanging-indent measurement in `inline.ts`. The block background starts at the line edge because `lp-code-line` styles the whole `.cm-line`, while the list's two-space indent is ordinary text inside it. Fixing it takes: in the `FencedCode` branch, find an enclosing `ListItem`, measure its content offset with the existing `hang()` helper, apply it as `margin-inline-start` on the code lines, and hide the indent columns on each code line (a replace decoration, atomic so the caret cannot land inside). The fence lines need the same. About half a day with a browser test that compares the code block's left edge with the list item text, which the existing spec already measures (556.7 px against 572.9 px).

## Reproducing the numbers

Build once, then run the spec with and without a prototype:

```
npx vite build --outDir dist-slp
SLP_OUT=shift.jsonl TESSERA_DIST=$PWD/dist-slp npx playwright test --project=desktop tests/e2e/editor_live_preview_shift_matrix.spec.ts
SLP_PROTO=narrow,chip SLP_OUT=shift.jsonl TESSERA_DIST=$PWD/dist-slp npx playwright test --project=desktop tests/e2e/editor_live_preview_shift_matrix.spec.ts
SLP_MODE=visual SLP_OUT=shift.jsonl TESSERA_DIST=$PWD/dist-slp npx playwright test --project=desktop tests/e2e/editor_live_preview_shift_matrix.spec.ts -g "A\.|B\.|C\."
SLP_SHOTS=docs/spikes/stable_live_preview SLP_PROTO=float TESSERA_DIST=$PWD/dist-slp npx playwright test --project=desktop tests/e2e/editor_live_preview_shift_matrix.spec.ts -g "G\."
```

In the app, open `/?lpProto=narrow,chip` (or `reserve`, `dim`, `dim,narrow`, `narrow,bigreveal`, `float`, `chip`) in a web build. The flag is read once at startup. Adding the prototypes grows the web entry chunk by 4 gzip bytes (113,442 to 113,446); the editor code itself loads lazily.
