# Editorial direction for Tessera

Tessera sets every note as a printed page: a text serif on one sheet of paper, with a margin column beside the text for footnotes, captions, properties and citations. The tessera, a single square tile in ultramarine ink, is the only ornament: it marks the end of a note, the open file and the selected row.

## What makes it distinct

- **Obsidian and Logseq** are tool windows: gray tiles, an icon ribbon, sans everywhere and backlinks in a third column. Here the window is one sheet divided by hairline rules, with no ribbon or tiles, and backlinks sit in the margin next to the paragraph they cite.
- **Notion** is a block canvas with emoji and covers; Tessera has neither.
- **Bear and iA Writer** are focus editors with one centered column and nothing beside it. Tessera's identity is the margin column, which a knowledge base needs and a focus editor lacks: structure (properties, links, footnotes, hunk actions) lives there without interrupting the text. Navigation is set in the serif too, so the explorer reads like a table of contents.

## The system

**Faces.** Content, titles and navigation: Newsreader (Production Type), variable, optical sizes 6 to 72; its SIL OFL 1.1 license and script coverage are from memory, so confirm against the upstream OFL.txt before bundling. Chrome: the macOS system face, never bundled. Code: JetBrains Mono, already bundled. The mockup cannot load fonts, so its stacks name Newsreader first and fall back to Charter, the closest installed serif.

**Scale (px).** Content: 13.5 margin notes, 16 table cells, 18 body at line height 1.65, 20 deck and italic h3, 27 h2, 46 title at weight 400. Chrome: 11.5, 12.5, 13.5. Explorer and tabs: 15 serif. Measure 640 (about 68 characters), gutter 48, margin column 228.

**Color roles.**

| Role | Light | Dark |
|---|---|---|
| Paper (every surface) | `#fcfcfa` | `#1a1b1f` |
| Raised sheet (palette, modal) | `#ffffff` | `#222328` |
| Paper 2 (code, hunk headers) | `#f3f2ee` | `#24252a` |
| Ink | `#1e1d1b` | `#ebe8e1` |
| Ink 2 (secondary) | `#4f4c46` | `#bdb9b0` |
| Ink 3 (faint, still AA) | `#6b675f` | `#a29e95` |
| Rule / strong rule | `#e3e0d8` / `#c9c4b9` | `#2e2f35` / `#45464d` |
| Accent ink (links, focus, tile) | `#2a3ca6` | `#a3b0ff` |
| Red / green / ochre | `#a3332a` / `#2b6a3d` / `#8a5800` | `#f0958b` / `#8fcb9e` / `#e0b660` |

Primary buttons and active segments are filled with ink, which keeps the accent for links, selection, focus and the tile. Settings offer five named inks in place of a hue picker. Every full-opacity HTML text node in the 20 shots passes WCAG AA, checked by a script that composites translucent backgrounds. Two exceptions: SVG graph labels were not measured (they use ink, ink 2 and ink 3), and the 40% margin notes in the typing state fail on purpose.

**Spacing, radii, elevation.** 4 px grid. Radii 2 (tiles, chips), 4 (fields, buttons), 6 (floating sheets). Panes have no fill or shadow, only a 1 px rule. The palette and modals alone float, with one shadow and a scrim.

**Icons.** Inline SVG, 16 px, stroke 1.25, for actions only; navigation uses words. Toggle knobs and checkboxes are square tiles.

**Motion.** 90 ms hover, 160 ms press and toggle, 240 ms sheets (fade and a 6 px drop), 600 ms for chrome fading while typing; entrances use `cubic-bezier(.2,.7,.2,1)`. Reduced motion sets all of it to 0.

## Signature moves

1. **The margin column.** Footnotes, properties, captions and citations sit beside the line they belong to, and the diff puts per-hunk Stage and Revert there too.
2. **Concordance search.** Results align the matched term in one column, left context right-aligned, so 30 hits scan as a list. The search pane widens to 470 px for it; at the default 280 px it falls back to wrapped snippets.
3. **The page recedes while you type.** After a second of typing, everything but the page and its tab fades out; moving the pointer brings it back.
4. **An index for commands.** The palette sets commands like a book index, with dot leaders to the shortcut. The start screen is a title page.

## Graph, diff and dense panes

The graph is an atlas plate: faint graticule, region names in spaced italic, open circles sized by link count, the open note as an accent tile, unwritten notes dashed and a key in the corner. The diff stays a true unified diff (two line-number gutters, `+` and `−` signs, a 2 px bar per changed line, word-level tints) whose hunk headers name the Markdown section in italic. Rows stay 27 to 30 px, so the explorer shows 26 rows at 900 px.

## Risks and who would dislike it

- People who want a dense, code-editor feel will scan serif navigation more slowly; a compact option sets it in the system sans.
- The margin column needs about 960 px of pane width. In splits and narrow windows, margin notes fold inline under their paragraph; that fallback is hard to get right.
- Newsreader covers Latin and Vietnamese only, so Greek, Cyrillic and CJK fall back to system faces.

## Migration scope

**Tokens.** Names in `tokens.css` stay. Values change for `--font-text`, `--font-interface`, `--font-size-text` (18), `--line-height-text` (1.65), every `--bg-*`, `--text-*` and `--border*`, accent, shadows, radii (2/4/6) and durations (90/160/240); `--chrome-bg` equals `--bg-primary`, `--grout` and `--tile-radius` go to 0. New: `--margin-col`, `--gutter`, `--font-nav`, `--duration-recede`.

**Restyle only.** Tabs, explorer, palette, settings, status bar, Markdown blocks, start screen and the `--gr-*` graph colors.

**Restructure.** Remove the ribbon (`.ws-ribbon` in `shell.css`; its actions move to the sidebar header and palette). Build the margin column for live preview (a CodeMirror layer positioned against line blocks) and reading view. Emit concordance rows from the search worker, which needs per-line match offsets (not yet checked whether it has them). Add hunk actions to the diff view another agent is building.

**Bundle.** Fonts stay out of the 345 kB JS budget: they are `.woff2` assets loaded through `@font-face`, like the four families in `src/assets/fonts/`. Newsreader roman and italic, latin and latin-ext, should be roughly 200 to 240 kB (estimate; Source Serif 4's four files total 189 kB). Because it becomes the default, its `@font-face` rules move into startup CSS with a `<link rel="preload">` for the latin roman file. A preload alone does not guarantee the face is ready, so the editor mount awaits `document.fonts.load()` for it (a local file, a few milliseconds) or accepts one remeasure.

**Performance.** Sidenotes add one positioning pass per viewport change, which must read CodeMirror's line geometry without forcing layout.

**Themes.** The 15 built-in theme ids (22 light and dark variants) override colors and keep working. The one-sheet layout ignores `--grout` and tile tokens, so Border loses its cards unless a `layout: tiles` flag lets themes restore them.

**Effort.** About 8 to 10 agent-sessions, three of them for the margin column. The riskiest part is the margin column in live preview, which must track CodeMirror's virtualized viewport and fold correctly in narrow splits.
