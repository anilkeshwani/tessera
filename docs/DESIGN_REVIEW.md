# Tessera design review

Reviewed build: commit fb179e1 ("Move graph settings into a right sidebar pane"), run from `.cache/wt-release` against a working copy of a real vault with about 7,800 files. Review date 2026-12-04. All file:line references are at fb179e1. Windows were 1440x900 and 1728x1064 (the display capped the window height at 1064, short of 1117); 1728 coverage is partial: the chrome tour shots 01-05 and the ten theme shots. Screenshot names refer to files in the reviewer's scratch directory; none are stored in the repo.

## Verdict

Tessera is fast and its core shell is well built: the explorer, quick switcher, command palette and list virtualization feel as quick as VS Code or Raycast, and startup to a usable window takes under a second. Trust breaks in the editor. One CSS class collision clips almost every KaTeX fraction, subscript and matrix in both live preview and reading view, and dark-mode Mermaid pie charts and mindmaps are unreadable. Visually the app looks assembled from parts: six pixel font sizes and nine radius values outside the token scale, uppercase letter-spaced headers next to sentence-case ones, white section bars on gray chrome and live preview and reading view that disagree on title size, properties styling and footnotes. Fixing math, Mermaid theming and the right sidebar strip, then consolidating tokens and adopting the Border theme's card layout as the default, would move it from "capable clone" to a tool that looks deliberate.

## Design direction

The target is a calm, dense tool in the spirit of Linear and Things: one gray chrome surface, content on white cards, hairline borders, elevation only for floating layers, and type that does the hierarchy work. The Border theme already does most of this and is the best-looking theme in the build (`T-1440-border-light-07-code.png`, `T-1440-border-dark-10-settings.png`).

### System values

| Area | Value |
|---|---|
| Spacing | 4 px grid; tokens 4, 8, 12, 16, 24, 32 (`--space-1` to `--space-8`, adding `--space-8: 32px`). Row padding 4/8, pane padding 12, modal padding 24. |
| UI type | 11 (badges, key hints only), 12 (secondary, section headers), 13 (body UI), 15 (modal titles). UI weights 400, 500 and 600; content headings 700; drop 650 and 750. |
| Text type | 16 px, line height 1.6, measure 40rem (from 44rem). Headings h1 1.75em, h2 1.4em, h3 1.2em, h4 1.1em, h5 1em, h6 0.9em in sentence case (no uppercase). Inline title equals h1. |
| Fonts | System UI stack for both interface and text; `ui-monospace` for code. Keep as is. |
| Color roles | One chrome gray (`--bg-secondary`), one content white (`--bg-primary`), one hover, one selected (accent 12% light, 20% dark), accent for focus, links and primary buttons only. Section headers use `--text-muted`, never a fill. |
| Borders vs elevation | Panes and tiles: 1 px `--border`, no shadow. Floating layers (menus, popovers, hover previews, modals, notices): `--shadow-m` plus 1 px `--border`. Modals: `--shadow-l` plus backdrop in every theme. |
| Radii | 4 (chips, inputs, small buttons), 6 (rows, tabs, menu items), 8 (cards, popovers, menus), 12 (modals); plus `--radius-pill: 999px`. Nothing else. |
| Icons | 16 px Lucide at stroke 1.5 in a 28 px hit target; 14 px at stroke 1.75 inside 24 px rows. |
| Density | Rows 26 px (explorer, outline, search results), sidebar header 36 px, tab strip 38 px (`--tab-height`, unchanged) holding 28 px tabs, status bar 24 px. |
| Motion | 120 ms (hover, press, small reveals) and 200 ms (panels, modals) with `--ease`. Remove every other literal timing. Respect `prefers-reduced-motion`. |
| Layers | z-index tokens: `--z-sticky: 10`, `--z-pane-overlay: 20`, `--z-popover: 50`, `--z-modal: 60`, `--z-notice: 70`, `--z-tooltip: 80`. |

### Token changes

In `src/styles/tokens.css` (lines 1-62 and the scheme blocks; leave the database chip lines alone):

- `--line-width: 40rem;` (from 44rem).
- Add `--space-8: 32px;`, `--radius-row: 6px;`, `--radius-pill: 999px;`.
- Add `--font-size-ui-xs: 11px;` and `--font-weight-strong: 600;`.
- Add the six z-index tokens listed above.
- Move the chrome tokens from `src/styles/base.css:20-37` (`--chrome-bg`, `--tile-border`, `--tab-active-bg`, `--row-selected`, `--row-active`) into `tokens.css` so themes override them in one place. Set `--row-selected` to accent 12% (light) and 20% (dark); `--row-active` to 18% and 26%.
- Add `--section-header-size: 12px`, `--section-header-weight: 600`, `--section-header-transform: none`, `--section-header-tracking: 0`.
- Add Mermaid derivation tokens (`--chart-1` to `--chart-8`) mixed from `--color-*` at 70% over `--bg-primary` in light and 55% in dark, so Mermaid, the graph and Bases share one categorical palette.

## Findings

Severity: P0 is broken or loses trust; P1 clearly hurts daily use or looks unfinished; P2 is polish. "Shot" names a screenshot in the scratch directory. Sizes in names are the window width (1440 or 1728).

### Math

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 1 | P0 | KaTeX output is clipped in both modes: fraction denominators, subscripts, the last row of `aligned`, matrix and `cases` rows and equation numbers are cut off. The app's virtual-list class `.vlist` matches KaTeX's own `.vlist` spans, so `contain: strict; overflow-y: auto` applies inside every formula. Injecting a scoped override fixes every case. | `src/styles/primitives.css:806` | Rename the app class to `.ui-vlist` (and `-sizer`, `-overlay` at 813, 818) or scope it as `.vlist:not(.katex *)`. One rule. | `M-1440-read-near0.png` to `near3`, `B-1440-default-light-mathtorture-read-feature.png`, `V-1440-C1-before.png`, `V-1440-C1-after-fix.png`, `V-1440-C1-after-fix-live.png` |
| 2 | P0 | Live preview leaves `$$...$$` as raw purple monospace source when it sits inside a paragraph without blank lines around it; reading view renders the same text. Web-clipped notes across the vault use this form. | `src/editor/live/blocks.ts` (`blockKindOf`, `widgetFor`, around lines 58-70) | Detect `$$` blocks that start and end a line even inside a paragraph node and render them as block widgets. | `M-1440-ctc-live-25.png`, `M-1440-ctc-read-25.png` |
| 3 | P1 | Display math has `overflow-y: hidden`, which clips tall formulas even after #1 is fixed, and nothing marks horizontal overflow on wide equations. | `src/styles/markdown.css:801-808` | `overflow-y: visible; overflow-x: auto; padding-block: 4px;` plus a right-edge fade mask when `scrollWidth > clientWidth`. | from CSS; no dedicated shot |
| 4 | P1 | Math inside table cells is not rendered in live preview. | `src/editor/live/` table widget | Run inline math rendering on table cell content. | `V3-1440-L-table.png`, `M-1440-live-near2.png` |
| 5 | P1 | Fenced ```` ```math ```` blocks are shown as plain code in both modes. | `src/editor/render/math.ts`, code block renderer | Treat the `math` info string as display math. | `B-1440-default-light-mathtorture2-read-feature.png` |
| 6 | P1 | An undefined or unsupported macro renders as a red raw string with no message. | `src/editor/render/math.ts` | Set KaTeX `throwOnError: false` with `errorColor` from `--text-error`, show the error text in a tooltip, and keep a per-note macro table so `\newcommand` definitions apply to later formulas. | `B-1440-default-light-mathtorture2-read-feature.png` (top edge) |
| 7 | P1 | Putting the cursor in a display equation swaps the rendered output for source with no preview; the line jumps about 11 px. | `src/styles/editor.css:187-189` (`.lp-math-src`, `.lp-math-block`) | Keep the rendered block below the source while editing (Obsidian and Typora do this) and reserve its height. | `M-1440-live-cursor-in.png`, `M-1440-live-cursor-out.png` |
| 8 | P1 | Live preview leaves 80-100 px gaps below display blocks, and display math inside list items is centered on the page instead of indented with the item. | `src/styles/editor.css:187-189` | Block margin `0.5em 0`; indent block widgets inside lists by the list's hanging indent. | `M-1440-live-block0.png`, `B-1440-default-light-mathtorture2-read-feature.png` |
| 9 | P2 | The outline shows raw `$\mathbf{...}$` and `_` characters for headings that contain math. | outline pane, `src/features/panes/outline/` | Strip or render inline math in heading labels. | `C-1440-default-light-16-outline-long.png`, `V3-1440-D-outline-longest.png` |

### Diagrams

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 10 | P0 | In dark themes (default and Flexoki) pie slices and mindmap nodes are near-black and their labels are illegible. In light, pie and mindmap ignore the theme and use pure blue and neon colors. Mermaid starts from its `dark`/`default` theme and only base variables are overridden. | `src/editor/render/mermaid.ts:72`, `src/ui/mermaidTheme.ts` | Use `theme: 'base'` and derive `pie1`-`pie8`, `cScale0`-`cScale11`, `cScaleLabel0`-`11`, `git0`-`git7` and `pieStrokeColor` from the `--chart-*` tokens. | `T-1440-default-dark-05-read-mermaid-lower.png`, `T-1440-flexoki-dark-05-read-mermaid-lower.png`, `T-1728-default-light-05-read-mermaid-lower.png` |
| 11 | P2 | Mermaid parse errors are truncated to "Parse error on line 2:" with the detail cut. | `src/editor/render/mermaid.ts` | Show the full message in a muted mono block under the source. | `T-1728-default-light-06-read-mermaid-bottom.png` |
| 12 | P2 | PlantUML and Graphviz `dot` blocks render as plain code with no hint that they are unsupported. | code block renderer | Add a small "Diagram type not supported" caption under the block. | `B-1440-default-light-mermaid-read-feature.png` |

### Editor: live preview, source and reading

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 13 | P0 | A caret 374-913 px tall is drawn over the properties widget and inline title in live preview, visible as a purple vertical bar on open. | `src/editor/live/` properties and title widgets; `src/styles/editor.css` | Give block widgets `ignoreEvent`/`coordsAt` handling so the cursor never measures against the widget box; place the initial selection after frontmatter. | `A-1440-default-light-02-right-sidebar.png` |
| 14 | P1 | Opening a note places the cursor on line 1, so the first heading shows its `#` syntax. | `src/editor/view/MarkdownView.tsx` | Restore the last selection, or open with no caret in the content until the user clicks or presses a key. | observed on note opens; no dedicated shot |
| 15 | P1 | The inline title is 33.6 px in live preview, 27.3 px in reading view and h1 is 28.8 px. Switching modes jumps. | `src/styles/editor.css:398-407` (`.lp-inline-title` 2.1em, weight 750), `.md-reading-title` | Both titles `font-size: 1.75em; font-weight: 700;` (equal to h1) with the same margins. | `B-1440-default-light-sampler-live-top.png`, `B-1440-default-light-sampler-read-top.png` |
| 16 | P1 | Most notes start with an h1 equal to the file name, so the inline title is printed twice. | inline title logic | Hide the inline title when the first block is an h1 whose text matches the file name (Bear and iA Writer show one title). | `B-1440-default-light-mathtorture-read-feature.png`, `B-1440-default-light-sampler-live-top.png` |
| 17 | P1 | Properties look different per mode: an uppercase zebra table with ISO dates in reading view, native date inputs and chips in live preview. | `src/styles/markdown.css:871`, `:933`; `src/editor/properties/properties.css` | Render the live widget in reading view too, read only. | `B-1440-default-light-sampler-live-top.png`, `B-1440-default-light-sampler-read-top.png` |
| 18 | P1 | Footnote references render as "1" in live preview and "[1]" in reading view. | `src/styles/markdown.css:748` | Drop the bracket pseudo-elements; superscript number at 0.75em in both. | `B-1440-default-light-footnotes-live-feature.png`, `B-1440-default-light-footnotes-read-feature.png` |
| 19 | P1 | List items in live preview lack a hanging indent, so wrapped lines start under the bullet. | `src/styles/editor.css` list line styles | `padding-inline-start` equal to marker width plus 0.4em with matching negative `text-indent`. | `V3-1440-L-footnotes.png`, `V3-1440-L-tasks.png` |
| 20 | P1 | Raw inline and block HTML is shown as source in live preview: walls of SVG path data and `<a><span>` tags. | `src/editor/live/` | Render HTML blocks as sanitized widgets when the cursor is outside them; collapse inline tags. | `M-1440-bnn-live-30.png`, `B-1440-default-light-html-live-feature.png` |
| 21 | P1 | Broken remote images (403s) show only an "↗" glyph or a broken-image icon. | `src/styles/markdown.css:96`; image widget | A 1 px dashed 4:3 placeholder at 160 px height with the host name and "Image unavailable". | `V3-1440-L-image.png`, `B-1440-default-light-images-live-feature.png` |
| 22 | P1 | Unresolved block embeds render as large dashed "not found / Create note" boxes that dominate the note. | embed widget, `src/styles/markdown.css` | Show unresolved embeds inline as a muted link with a small "missing" badge. | `B-1440-default-light-embeds-live-feature.png`, `V3-1440-L-embed.png` |
| 23 | P1 | Reading view on a 26k-line note takes 4.5 s to settle; reading view is not virtualized (live preview of the same note takes 0.45 s). | `src/editor/view/MarkdownView.tsx` (reading path), `src/editor/render/render.ts` | Render reading view in sections with `content-visibility: auto` and `contain-intrinsic-size` per block, or reuse the CodeMirror viewport. | measured below |
| 24 | P2 | Code blocks use a tiny lowercase language label and show the copy button only on hover; faint seams appear between lines in live preview. | `src/styles/editor.css`, `src/styles/markdown.css` code styles | Label at 11 px `--text-faint` top-right, always visible copy icon at 40% opacity; give code lines one background on the block instead of per line. | `B-1440-default-light-code-live-feature.png`, `V3-1440-L-code.png` |
| 25 | P2 | Long code lines scroll the whole block with no edge cue. | code block CSS | Right-edge fade mask when overflowing. | `B-1440-default-light-code-live-feature.png` |
| 26 | P2 | Tab inside the editor never moves focus out and there is no documented key to leave the editor. | editor keymap | Bind Escape (outside vim mode) or Ctrl+Tab family to focus the tab strip; document it in the palette. | keyboard test, no shot |
| 27 | P2 | Headings use 6 sizes with an uppercase h6, which looks like a UI label. | `src/styles/markdown.css:69-74`, `src/styles/editor.css:106-111` | Use the heading scale above; h6 in `--text-muted`, no uppercase. | `B-1440-default-light-sampler-read-top.png` |

### Properties

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 28 | P1 | Date values use a native `<input type=date>` that shows locale dd/mm/yyyy with a calendar glyph while the source is ISO; the glyph draws above modal backdrops. | `src/editor/properties/Properties.tsx:406` | Use a text field with ISO display and a custom popover calendar. | `B-1440-default-light-sampler-live-top.png` |
| 29 | P2 | The key column is 30% wide, leaving a wide gap; rows are 30 px. | `src/editor/properties/properties.css:26-29` | `grid-template-columns: 20px minmax(80px, 140px) minmax(0, 1fr); min-height: 28px;` | `B-1440-default-light-sampler-live-top.png` |
| 30 | P2 | Empty values render nothing, so an empty property looks like a layout gap. | `Properties.tsx` | Placeholder "Empty" in `--text-faint`. | `B-1440-default-light-sampler-live-top.png` |

### Chrome: tabs, ribbon, sidebars, status bar

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 31 | P1 | The right sidebar strip has 10 pane icons in 228 px (`scrollWidth` 298 vs `clientWidth` 228). The last icons are clipped and the scrollbar is hidden, so they are unreachable by mouse. | `src/styles/shell.css:462-497` | Show the first 5 icons and an overflow chevron menu; or let users hide panes from the strip. Icons 16 px in 28 px targets with 2 px gaps. | `A-1440-default-light-02-right-sidebar.png`, `A-1728-default-light-02-right-sidebar.png` |
| 32 | P1 | With 30 tabs, each shrinks to 96 px with 3-character titles and there is no overflow control. | `src/styles/shell.css:166-176` | `min-width: 120px`, horizontal scroll with fade edges, and a tab-list dropdown at the right end (VS Code). | `A-1440-default-light-12-tabs-30.png` |
| 33 | P1 | The left sidebar header has two rows (pane tabs and actions) whose icons do not align with each other or with the ribbon. | `src/styles/shell.css`, `.ws-sidebar-head` | Single 36 px header row; put actions in a trailing group; align icon centers on the ribbon's 44 px column grid. | `A-1440-default-light-01-workspace.png` |
| 34 | P1 | The right sidebar mixes white section bars with gray chrome and uppercase letter-spaced headers with sentence-case ones. | `src/styles/panes.css:257-261`, `:374-377`; `src/styles/markdown.css:871`, `:933`; `src/features/graph/settingsPane.css:77` | Section headers 12 px/600, sentence case, no fill, `--text-muted`. | `C-1440-default-light-15-tags-pane.png`, `C-1440-default-light-29-graph-settings.png` |
| 35 | P1 | Tooltips overlap the explorer header when shown from the ribbon. | `src/styles/primitives.css` tooltip | Position to the right with 8 px offset and `--z-tooltip`. | `D-1440-default-light-12-tooltip.png` |
| 36 | P2 | Tab radius is 7 px and the active tab uses a separate token from rows. | `src/styles/shell.css:176`, `:217` (5px) | `--radius-row` (6 px) for tabs and rows. | `A-1440-default-light-01-workspace.png` |
| 37 | P2 | During indexing the status bar shows "Indexing N of 7,810" while the backlinks count shows "0 backlinks". | status bar backlinks item, `src/features/panes/backlinks/` (exact line not located) | Show "Indexing…" in the backlinks slot until `tessera:index-ready`. | `startup-cold0-t1.png` |
| 38 | P2 | The status bar's "349 backlinks" counts links while the pane counts 100 source files under the same word. | `src/features/panes/backlinks/` | Status bar "100 linked notes", or the pane shows both "100 notes, 349 links". | `C-1440-default-light-13-backlinks-heavy.png` |

### Explorer

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 39 | P1 | No visible focus indicator for keyboard focus in the tree. | `src/styles/explorer.css` | `:focus-visible` row outline 2 px accent at 40%, inset. | `D-1440-default-light-13-focus-ring-explorer.png` |
| 40 | P2 | Explorer extension badges are uppercase 10.5 px on a filled chip ("CANVAS", "BASE", "HTML", "TSV") and compete with names. The explorer shares the class with switcher badges. | `src/styles/primitives.css:622-633` (`.sg-badge, .fx-ext`) | Split `.fx-ext` out: lowercase, 11 px, `--text-faint`, no fill. | `A-1440-default-light-04-explorer-big-folder.png` |
| 41 | P2 | The sticky folder header has a fill that looks like a selected row, and a hardcoded shadow. | `src/styles/explorer.css:134-154` (shadow at 151) | Background `--bg-secondary`, bottom hairline `--border`, no shadow. | `A-1440-default-light-05-explorer-scrolled-sticky.png` |
| 42 | P2 | Folder chevrons are faint (text-faint at 12 px). | `src/styles/explorer.css` | 14 px at `--text-muted`. | `A-1440-default-light-04-explorer-big-folder.png` |
| 43 | P2 | A newly created note is not revealed or selected in the explorer. | `src/features/core/fileActions.ts`, `src/features/core/fileExplorer.tsx` | Reveal, select and scroll into view after creation. | `D-1440-default-light-33-new-note.png` |

### Search, backlinks, tags and hover previews

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 44 | P1 | Results are ordered alphabetically by file name, so the best match can be on page 20. | `src/features/panes/search/SearchPane.tsx` | Default sort by relevance (title match, then match count, then recency); keep name sort as an option. | `V3-1440-A2-search-ranking.png` |
| 45 | P1 | Snippets truncate the match itself ("att…"), show raw Markdown, and the summary line wraps into the input area. | `SearchPane.tsx`, `src/styles/panes.css` | Center the snippet on the match with 40 characters either side; strip Markdown; summary on one line with ellipsis. | `C-1440-default-light-07-search-attention.png`, `C-1440-default-light-08-search-the.png` |
| 46 | P1 | The search options popover draws recent searches on top of the operator list with unclipped text, and the regex error repeats itself ("Invalid regular expression: Invalid regular expression"). | `src/styles/panes.css:374-377` and popover | Stack sections vertically in one scroll container; print the error once. | `C-1440-default-light-12b-search-popover.png`, `C-1440-default-light-11-search-bad-regex.png` |
| 47 | P1 | Results stop at 500 files ("1,983 matches in 500 files") with no way to load more. | `SearchPane.tsx:214` | "Show more" row that pages 500 at a time. | `C-1440-default-light-08-search-the.png` |
| 48 | P2 | The 220 ms debounce makes search feel slow: about 530-580 ms from last keystroke to results, of which 220 ms is waiting. | `SearchPane.tsx:15` | `DEBOUNCE_MS = 100`. | measured below |
| 49 | P1 | At 272 px wide, backlink and unlinked-mention contexts are cut to 15-30 characters, show raw `[[...]]`, and every row has a "Link" button. | `src/features/panes/backlinks/LinkedMentions.tsx`, `src/styles/panes.css` | Two-line context at 12 px with rendered links; "Link" appears on hover or focus only. | `D-1440-default-light-02-unlinked-mentions.png`, `C-1440-default-light-14-unlinked-expanded.png` |
| 50 | P1 | The hover preview has no title header and its content is cut at the bottom. | `src/editor/render/hover.ts:52-55` (`.md-hover-card`) | 32 px header with note title and an "Open" button; max height 60vh with internal scroll. | `D-1440-default-light-03-hover-preview.png` |
| 51 | P1 | The tags pane lists junk tags (template placeholders, hex color codes, numeric ranges) first because sorting is alphabetical. | `src/features/panes/tags/` | Default sort by count; exclude tags that are pure digits or hex colors from the index (Obsidian requires a non-numeric character). | `C-1440-default-light-15-tags-pane.png`, `C-1440-default-light-15b-tags-scrolled.png` |
| 52 | P2 | A skeleton loader stays in the unlinked mentions section until the index is ready with no label. | `src/features/panes/backlinks/BacklinksPane.tsx`; `src/styles/panes.css:203` | Text "Waiting for index" under the skeleton. | `D-1440-default-light-13-focus-ring-explorer.png` |

### Graph

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 53 | P1 | The default graph shows 24,595 nodes (about 3x the file count) because unresolved links and orphans are on; it settles into a dense flower in 8.8 s. | `src/features/graph/model.ts:27-28`, `:147`, `:173` | Default `existingOnly: true`, `showOrphans: false`. | `C-1440-default-light-23-graph-0.3s.png` to `25-graph-8.5s.png` |
| 54 | P1 | When zoomed in, nodes become 60 px gray discs and labels overlap each other. | `src/features/graph/render/webgl.ts`, `src/features/graph/render/labels.ts` | Cap rendered node radius at 12 px screen size; hide labels that collide (draw in degree order, skip overlaps). | `C-1440-default-light-27-graph-zoomed-in.png` |
| 55 | P1 | The local graph opens as a split pane and nodes clip at its edge. | `src/features/graph/index.tsx` (`graph:open-local`) | Open in the right sidebar by default and fit to bounds with 24 px padding on open and resize. | `C-1440-default-light-30-local-graph.png` |
| 56 | P1 | A graph settings slider shows 0.0 at its midpoint, so the thumb position disagrees with the value. | `src/features/graph/GraphSettingsPane.tsx` | Map the slider range so min sits at the left edge; show value right-aligned at 12 px. | `C-1440-default-light-29-graph-settings.png` |
| 57 | P2 | Graph settings uses white section bars and uppercase headers. | `src/features/graph/settingsPane.css:77` | Same section header style as #34. | `C-1440-default-light-29-graph-settings.png` |

### Settings, themes, notices and modals

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 58 | P1 | The theme preview sticks: hovering a theme then pressing Esc leaves `themePreview()` set, so the app stays tinted after settings close. | `src/features/customize/themes/ThemesTab.tsx:43`, `:57`; `controller.ts:106-122` | Call `c.preview(null)` in `onCleanup` of the tab and on modal close. | `V-1440-B2-after-escape.png`; `D-` shots after step 22 are tinted by this bug |
| 59 | P1 | Settings has no search. | `src/features/core/settings/index.tsx` | Search field at the top of the nav that filters settings by label and description (VS Code, Raycast). | `D-1440-default-light-21-settings-search.png` |
| 60 | P1 | The settings nav has an item called "Features" and also a section header called "Features". | `src/features/core/settings/index.tsx` | Rename the item to "Feature toggles" or fold it into the section. | `D-1440-default-light-20-settings-features.png` |
| 61 | P1 | The theme picker shows 20 rows, each with a filled purple "Use" button and tiny swatches. | `ThemesTab.tsx`, `src/styles/customize.css` | Grid of 160x100 preview cards (chrome, text and accent sample) with the active one ringed; apply on click. | `D-1440-default-light-22-theme-picker.png` |
| 63 | P1 | Notices sit at the top right over the right sidebar strip, and two notice styles look unrelated. | `src/styles/primitives.css:637-666` | Bottom right, 16 px from the status bar, one style: `--bg-elevated`, `--shadow-m`, 8 px radius, 13 px text, error adds a 3 px left accent in `--text-error`. | `D-1440-default-light-11-notices.png` |
| 64 | P2 | The settings modal keeps the same size at 1440 and 1728 px, leaving wide margins on the larger window. | `src/styles/settings.css` | `width: min(1000px, 90vw); height: min(720px, 85vh)`. | `D-1440-default-light-20-settings-appearance.png` with `T-1728-default-light-10-settings.png` |
| 65 | P2 | The start screen shows a redundant "No vaults yet" line plus a divider above the empty list. | `src/styles/start.css:62-164` | Remove the line and divider; keep the two primary actions. | `V3-1440-start-screen.png` |

### Narrow window (900 px)

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 66 | P1 | With both sidebars open, the note gets about 300 px and words break mid-word. Sidebars never collapse automatically. | `src/ui/shell/Shell.tsx`, `src/styles/shell.css` | Below 1100 px, collapse the right sidebar; below 800 px, collapse both and show them as overlays. | `D-1440-default-light-41-narrow-900-right-open.png`, `V3-1440-D-900-both-sidebars.png` |

### Productivity

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 67 | P1 | There is no rename-heading command; the outline row menu offers only Go to, Move section up/down and Copy link. | `src/features/panes/outline/` | Add "Rename heading" that updates links to it. | `V-1440-D-outline-row-menu.png` |
| 68 | P2 | Move file and open today's daily note have no default hotkey in this build (daily note has a ribbon button; move file is in the tab menu). | `src/features/core/coreCommands.ts:101`, `src/features/lazyFeatures.ts:196` | Add defaults after checking with the keybindings work; Cmd+Shift+D and Cmd+Shift+M are unused by any command in this build. | command list from `window.__tessera.commands` |

### Canvas

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 62 | P2 | In a split pane, a two-card board opens fitted at 43%, so card text renders at about 6 px and is unreadable. | `src/features/canvas/controller.ts:625-643` (`zoomToRect`, `zoomToFit`) | Clamp the fit zoom to at least 0.75 and center the content, letting it overflow the pane. | `D-1440-default-light-30-canvas.png` |

### Reviewed with no significant issues

- Source mode: plain and readable; frontmatter and math source are styled consistently (`B-1440-default-light-sampler-source.png`, `B-1440-default-light-mathtorture-source.png`).
- Context menus for files, folders, tabs and the editor: consistent rows, icons and separators (`D-1440-default-light-04-ctx-file.png`, `D-1440-default-light-06-ctx-tab.png`, `D-1440-default-light-07-ctx-editor.png`, `V3-1440-D-ctx-folder.png`).
- Rename and move modals: small, focused, primary action on the right (`D-1440-default-light-09-rename-modal.png`, `D-1440-default-light-10-move-modal.png`).
- GitHub Dark: good contrast in text, code and the switcher; it shares the white-bar and uppercase-header issues of #34 (`T-1440-github-dark-07-code.png`, `T-1440-github-dark-08-switcher.png`).
- Calendar, bookmarks, file properties, footnotes and outgoing links panes: functional at 272 px; they share the header issues of #33 and #34 (`C-1440-default-light-17-file-properties.png` to `C-1440-default-light-22-calendar.png`).

### Bases (brief; being rebuilt)

| # | Sev | Problem | Where | Change | Shot |
|---|---|---|---|---|---|
| 69 | P2 | Blue link titles fill the table and view tabs are clipped. | `src/features/bases/` (held by another agent) | Titles in `--text-normal` with link color on hover; view tabs scroll with fade. | `V3-1440-D-base.png` |

### CSS consistency audit

Method: `grep` over the 25 CSS files in `src/` at fb179e1, excluding `tokens.css`, theme palettes and Bases.

| # | Sev | Problem | Where | Change |
|---|---|---|---|---|
| 70 | P2 | Font sizes bypass the tokens. Literal on-scale values: 15px x14, 16px x8, 12px x5. Off-scale values: 11px x7, 14px x4, 20px x2, 22px, 17px, 10.5px and 34px, plus em values 0.92 (x6), 0.88 (x6), 0.86 (x6), 0.9 (x5), 0.75 (x4), 0.94 (x3) and 0.7 (x3). Token uses: ui-small x66, ui x24, ui-large x5, text x3. | 11px: `panes.css:54,257,374,1282,1314`, `primitives.css:100`, `graph/settingsPane.css:77`; 14px: `panes.css:1420`, `start.css:97,164`, `canvas/canvas.css:177`; 20px: `settings.css:103,296`; 22px: `start.css:39`; 10.5px: `primitives.css:629` | Replace literals with `--font-size-ui-xs` (new, 11), `-ui-small`, `-ui` or `-ui-large`; replace 14px with 13 or 15; titles at 20-22 px get a `--font-size-title: 20px` token. |
| 71 | P2 | Radii outside the 4/8/12 scale: 6px x14, 10px x5, 3px x3, 9px x3, 7px x2, 11px x2 and 14px x2, plus 2px x10 and 1px x4 on small marks. | 6px: `panes.css:456,543,564,616,720,765,849,936,1126,1154,1189,1254`; others: `viewers.css:50`, `primitives.css:165,192,844`, `explorer.css:45`, `settings.css:178,272,315,326,373`, `shell.css:176,217`, `start.css:62,82,179`, `base.css:132`, `canvas/canvas.css:446,464` | Map to 4, 6 (`--radius-row`), 8, 12 or pill. |
| 72 | P2 | z-index values are ad hoc: 0-5, 8, 10, 20, 21, 50, 60, 65, 66, 70 and 1000. | `panes.css:358`; `editor.css:532`; `properties.css:54`; `primitives.css:287,313,400,639,692`; `markdown.css:1121`; `workflow.css:298`; `canvas/canvas.css:385,452,518` | Use the z-index tokens. |
| 73 | P2 | Literal timings bypass the two duration tokens: 80, 90, 100, 140, 150, 180, 220 and 240 ms in transitions, plus spinner and flash loops. | `primitives.css:296,329,430,663,678,700,714,715`; `shell.css:117,367`; `editor.css:413`; `markdown.css:320` | `--duration-fast` or `--duration`; name the 1.2 s heading flash `--duration-flash`; leave spinner loops as literals. |
| 74 | P2 | Hardcoded colors and shadows outside tokens. | `primitives.css:183`; `explorer.css:151`; `settings.css:179`; `workflow.css:459` (`#fff`); `canvas/canvas.css:71` | `--shadow-s`, `--border` and `--on-accent`. |
| 75 | P2 | Chrome tokens live in `base.css` instead of `tokens.css`, so themes must know two files. | `src/styles/base.css:20-37` | Move to `tokens.css` (see token changes). |

### What works well

- Explorer and list virtualization: a 3,746-child folder expands in 15-16 ms and scrolls at 120 fps.
- Quick switcher and command palette: 15-27 ms per keystroke, right-aligned keycaps and key hints in the footer (`C-1440-default-light-06-palette-typed.png`).
- Button focus rings, callouts and context menus are clean and consistent.
- The Border theme's card layout is the strongest visual direction in the app.
- The local graph in the sidebar is useful and fast.
- Startup: usable shell in under a second.

## Measured numbers

Machine: Apple M5 laptop; graph runs on WebGL2 through ANGLE Metal. Vault: about 7,810 indexed files. Method: Playwright Electron, one app instance at a time, wall clock from the test process plus app `performance` marks (`tessera:*`). "Settled" is the time of the last DOM mutation in the editor after open, observed with a MutationObserver until 300 ms of quiet.

| Measure | Runs | Result |
|---|---|---|
| Launch to usable shell | 9 | 0.43-0.86 s wall; `tessera:restored` at 200-340 ms after navigation start |
| Launch to index ready (`tessera:index-ready`) | 9 (fresh and reused profiles, one with no `.tessera` cache) | 2.0-4.5 s; 2.35 s with no cache |
| Open, display-math note | 3 per mode | live 620-635 ms wall / 314-332 ms settled; reading 824-972 / 515-642 |
| Open, inline-math note | 3 per mode | live 838-880 / 528-535; reading 642-866 wall |
| Open, 15k-line note with 602 code blocks | 3 per mode | live 627-673 / 321-325; reading 2,348-2,797 / 2,024-2,464 |
| Open, 26k-line note | 3 per mode | live about 445 / 128-147; reading 4,520-4,829 / 4,183-4,488 |
| Open, Mermaid note | 3 per mode | live 417-596; reading about 420 / 109 |
| Open, image-heavy note | 3 per mode | live 362-520; reading 485-937 |
| Explorer scroll and expand | 2 (one at 1440, one at 1728) | 118-120 fps, p95 frame 9.0-9.3 ms, max 25 ms; expand of a 3,746-child folder 15-16 ms |
| Editor (live and reading), search results and backlinks scroll | 1 run per surface, 7 surfaces | 118-120 fps, p95 8.6-9.2 ms; math-heavy live preview p95 13.9 ms, max 17.6 ms at 400 px steps (1 run) |
| Quick switcher | 2 queries (10 and 11 keys) | 15-27 ms per keystroke |
| Full-text search, last key to results | 3 per query, 3 queries | 521-538 ms (9 chars), 580-585 ms (18 chars), 527-558 ms (9 chars); includes 220 ms debounce |
| Graph | 1 open, 1 valid pan run, 2 zoom runs | 24,595 nodes, 40,740 links; first frame 371 ms; settles in 8.8 s (screenshot hash every 200 ms); pan 120 fps, p95 9.0 ms; zoom p95 8.4 ms, max frame 41.6 and 75 ms |
| Backlinks pane, first row | 1 | 51 ms on the most-linked note (100 notes, 349 links) |
| Outline | 1 | 814 headings on the 26k-line note |

Click and key counts for common actions in this build:

| Action | Count |
|---|---|
| Open a note by name | Cmd+O or Cmd+P, type, Enter |
| Open today's daily note | Cmd+K D or one ribbon click when Daily notes is enabled |
| Move file | Choose Move file to from the tab menu or Move current file to another folder from Cmd+Shift+P. Pick a folder and press Enter. |
| Rename a heading and its links | not possible |
| Search the vault | Cmd+Shift+F, type, wait about 0.55 s |

## Work packages

Five packages with no shared files, ordered by visible impact. Paths are under `src/`. Another agent holds `styles/tokens.css` and `features/bases/`; WP1 edits only the non-chip lines of `tokens.css` and starts that part after the Bases work lands. #68 (default hotkeys) belongs to whoever owns keybindings and sits in no package.

### WP1: tokens, chrome, canvas and the math clipping fix

Files: `styles/tokens.css` (non-chip lines), `styles/base.css`, `styles/shell.css`, `styles/primitives.css`, `styles/viewers.css`, `styles/workflow.css`, `ui/shell/Shell.tsx`, `features/canvas/*`.

Order: #1 (one scoped `.vlist` rule in `primitives.css`, ship first), #31, #32, #63, #33, #35, token changes, #66, #40, #36, #62, then #70-75 for these files.

### WP2: editor, math, diagrams, hover cards and properties

Files: `styles/editor.css`, `styles/markdown.css`, `editor/live/*`, `editor/render/*` (math, Mermaid, embeds, hover cards, renderer), `editor/view/MarkdownView.tsx`, `ui/mermaidTheme.ts`, `editor/properties/*`.

Order: #1 verification in both modes after WP1 lands, #2, #10, #13, #15, #16, #17, #3, #20, #4-8, #14, #18, #19, #50, #21, #22, #23, #28-30, #24, #25, #27, #11, #12, #26, then #70-74 for these files.

### WP3: sidebars, explorer and search

Files: `styles/panes.css`, `styles/explorer.css`, `features/panes/*` (search, backlinks, outline, tags, bookmarks, footnotes, outgoing, properties), `features/core/fileExplorer.tsx`, `features/core/fileActions.ts`, `features/core/stickyFolders.ts`.

Order: #44, #45, #46, #49, #51, #34 (its `panes.css` lines; the `markdown.css` lines go with #17 in WP2), #39, #47, #48, #37, #38, #9, #67, #41-43, #52, then #70-74 for these files.

### WP4: graph

Files: `features/graph/*`.

Order: #53, #54, #55, #56, #57.

### WP5: settings, themes and start screen

Files: `styles/settings.css`, `styles/customize.css`, `styles/start.css`, `features/customize/*`, `features/core/settings/*` except `hotkeysTab.tsx`.

Order: #58, #61, #59, #60, #64, #65, then #70-74 for these files.

## Second pass, 2026-12-04

The second pass toured the whole app on a copy of the same vault as the first pass (7,810 notes, 8,112 files, 562 MB) in four themes, at 1280 px, at 900 px, at phone width and in macOS fullscreen. Most first-pass fixes hold up; the problems left were small inconsistencies between views, plus one shell-wide layout shift.

### Fixed in this pass

| # | Area | Problem | Fix |
|---|---|---|---|
| S1 | Shell | Reading-view `scrollIntoView` scrolled `<html>` and shifted the whole shell up 6 px | `html, body` use `overflow: clip` (`styles/base.css`) |
| S2 | Embeds | A broken inline image (for example a formula image) rendered as a 160 px box that broke every line of its paragraph | Broken images inside running text render as an inline chip (`editor/render/images.ts`, `markdown.css`) |
| S3 | Live preview | Opening a note whose body starts with a callout, table, math block, fence or embed put the caret inside it and showed its source | `initialCursor` parks the caret on the blank line above such a block |
| S4 | Search | The match summary truncated (for example "1,234 match…") beside the text sort button | Short summary ("1,234 in 300 files", full text in the tooltip) and an icon-only sort button |
| S5 | Search, backlinks | The first hit in a snippet was a yellow mark; later hits were bold accent text | All hits use the mark style |
| S6 | Typed links | The type color hash put five common types on red and left purple and cyan unused | A mixing step after FNV, plus fixed slots for `supports`, `refutes`, `contradicts`, `extends` and `related` |
| S7 | Typed links | Reading view showed `key::` as plain text; live preview showed a colored label | Reading view wraps the key in the same `md-link-type` label |
| S8 | Backlinks | Context lines for typed links repeated the `type::` prefix next to the type chip | The prefix is stripped when the row already shows the type |
| S9 | Explorer | Sticky folder headers kept the previous theme's background after a theme switch | The observer also watches the theme style element and resamples after the transition |
| S10 | Explorer | "Reveal current file" used a footprints icon | `locate-fixed` |
| S11 | Explorer | "Reset manual order" existed for subfolders only | Also offered for the vault root from the empty-area menu (only with manual sort) |
| S12 | Tabs | At 96 px minimum width, overflowing tabs showed three characters | Minimum width 120 px |
| S13 | Chrome | On macOS the ribbon toggle sat 11 px above the explorer action row | Toggle centered on the action row |
| S14 | Chrome | Traffic lights at (14, 14) sat above the center of the 38 px header band | `trafficLightPosition` (16, 18), centered on y 26 by geometry; not checked against a real screen capture |
| S15 | Settings | A divider line sat above the first row of the Keyboard shortcuts page | No top border on the first row after a heading |
| S16 | Properties | The key column took 30% of the width, so wide editors left values far from their keys | Key column `minmax(80px, 160px)`; nested rows shrink it by depth |
| S17 | Bases | The base title was smaller than a note's inline title | Same size and weight as the note title |
| S18 | Bases | View tabs were hard-clipped at the edge | The scroll-driven edge fade used by workspace tabs |
| S19 | CSS | Literal sizes, weights, radii, durations and z-indexes in `bases.css`, `keybindings.css`, `markdown.css`, `editor.css` and `mobile.css` | Mapped to tokens; uppercase section headers use the section-header tokens. Values that changed: mobile drawer title 17 to 15 px, mobile radii 16 to 12 px, drawer and backdrop motion 260-280 ms to 200 ms, backdrop color `--bg-overlay`, base peek title 30 to 20 px with one extra shadow layer removed, base popovers on `--z-menu`, cheat sheet group headings drop the accent color |
| S20 | Dead code | `SettingsModal.tsx`, `mermaidThemeVariables`, `MermaidWidget`, `SORT_SHORT` and the footprints icon had no users | Removed |
| S21 | Mermaid | Moving the pointer off a flowchart node threw `transition is not a function`, because Mermaid imports d3 through a side-effect-free entry and the bundle dropped d3-transition's selection patch (present before this pass) | `d3-transition` is a direct dependency, loaded lazily with Mermaid |

### Measured numbers

Same machine, vault and method as the first pass. Times are wall clock from launch unless noted.

| Measure | First pass | Second pass |
|---|---|---|
| Usable shell | 0.43 to 0.86 s | 0.62 to 0.72 s fresh profile, 0.49 to 0.53 s warm |
| Index ready | 2.0 to 4.5 s | 2.87 s fresh, 1.77 to 2.84 s warm |
| Memory 60 s after launch (sum of working sets) | not measured | 1,346 MB fresh, 1,408 MB warm; the renderer is about 990 MB |
| Search, last key to results, warm | 521 to 585 ms including a 220 ms debounce | 176 to 218 ms including a 100 ms debounce |
| Graph, default filters | not measured | 5,820 nodes; first frame 106 ms; settled 0.48 s |
| Graph, all nodes (unresolved and orphans) | 24,595 nodes; first frame 371 ms; settled 8.8 s | 24,593 nodes; first frame 65 to 90 ms; settled 1.6 to 1.7 s by the graph's own settle flag (the first pass hashed screenshots) |
| Graph pan and zoom | 120 fps, p95 8.4 to 9.0 ms, max 41.6 and 75 ms | mean frame work 0.75 to 1.0 ms, max 7.7 ms (graph's own frame stats, a different measure from the first pass's frame timing) |

The first search after launch is slow because the search worker restores its persisted index from IndexedDB, which takes 1.6 to 2.1 s after the vault is listed. A query in that window returns partial rows and finishes once the restore does (about 0.9 s through the API, 3 to 3.8 s through the UI right after index ready). Making the first query fast needs either a smaller persisted index or answering early queries from the metadata cache while the restore runs.

### Still open

- The properties date field is a native date input, so it shows the OS locale format and a calendar glyph (#28).
- Text property values do not wrap in live preview, because the editor is a single-line input.
- Bare URLs are gray in live preview and accent-colored in reading view.
- The left fade on search snippets cuts the first characters.
- Search snippets keep raw `_` and `*` emphasis markers.
- List indents differ by about 6 px between live preview and reading view.
- At 900 px both sidebars stay open when the user opened them explicitly, leaving a narrow editor.
- On large vaults the explorer tree may leave no empty area to right-click, which hides the root "Reset manual order" item.
- A missing local image renders as a placeholder box (or an inline chip) in live preview and as a link with a "missing" badge in reading view.
- Memory 60 s after launch is about 1.35 GB in total, of which the renderer holds about 990 MB. Nothing in this pass reduced it.
- The first search after launch waits for the index restore (see above). Nothing in this pass shortened it.
