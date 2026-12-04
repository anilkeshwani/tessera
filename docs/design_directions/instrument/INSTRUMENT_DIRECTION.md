# Instrument: a design direction for Tessera

Tessera becomes a measuring instrument for notes: graphite and aluminum surfaces, hairline structure, tabular figures and a dark readout band that reports counts and latency live. One amber square, the lit tessera, marks keyboard focus; amber also marks selection and search hits and never colors text.

Mockup: `mockup.html` (keys 1 to 7 switch screens, T switches scheme). Screenshots: `shots/`.

## The tile decision

The direction uses the name in one place only. A tessera is a single tile, so the focus marker is a 6 px amber square: filled for the element that has keyboard focus, hollow for the selection in a pane without focus. Graph nodes and the logo are squares; no mosaic pattern appears.

## Distinct from the field

Obsidian spreads a purple accent over links, rows and buttons; here the accent never colors text and links are ink with a hairline underline. Logseq is bullets on soft teal and Notion is rounded and friendly; this is square, numeric and keyboard-first. Bear and iA Writer hide the machinery to keep writing calm, while Instrument shows counts, cursor column and latency quietly at all times.

## System

**Type.** Instrument Sans (OFL 1.1, variable `wght` 400 to 700, `wdth` 75 to 100) for interface and notes; Commit Mono (OFL 1.1) for numerals, code and key legends only. The screenshots show the fallbacks, Helvetica Neue and SF Mono, because the mockup cannot load fonts. Interface scale is 11 (legends), 12 (secondary), 13 (body), 15 (dialog titles). Notes are 16/1.6 at 40rem; headings 32, 21 and 17 at weight 600. A margin tick of 24, 16 or 10 px marks heading level. Every number is tabular.

**Color roles.**

| Role | Light | Dark |
|---|---|---|
| Frame (chrome) | `#e4e5e7` | `#101113` |
| Pane (sidebars) | `#f3f4f5` | `#17181b` |
| Paper (editor) | `#fcfcfb` | `#1b1c1f` |
| Raised (menus, dialogs) | `#ffffff` | `#23252a` |
| Rule / strong rule | `#d3d5d9` / `#a9adb3` | `#2d2f34` / `#4a4d55` |
| Ink / ink 2 / ink 3 | `#17181b` / `#4b4e55` / `#5d6068` | `#ececea` / `#babdc3` / `#9b9ea6` |
| Signal (focus, search hits) | `#ffb000` | `#ffb81f` |
| Readout band | `#1f2023` | `#08090a` |
| Diff add / delete text | `#1c5a31` / `#8a2a20` | `#93d6a8` / `#f2a69d` |

A Playwright audit of every visible text node, all screens and both schemes, finds no text below WCAG AA. Amber is only ever a fill. The focus ring is 1 px ink inside 2 px amber, so it keeps 3:1 on light paper.

**Spacing, shape and elevation.** 4 px module; rows 26, sidebar headers 34, tab strip 36, readout 26. Panes are square with 1 px rules and no shadow. Controls take a 3 px radius; floating layers take 6 px plus a shadow.

**Icons.** 16 px inline SVG on a square grid, stroke 1.25, square caps and miter joins; search is a square lens, not a circle.

**Motion.** Hover 60 ms linear, reveals 90 ms, panels 140 ms, with at most 4 px of travel. Focus moves have no transition, so the tile jumps on keydown.

## Signature UX moves

1. **The lit tile.** One amber square shows where the next key goes, in every pane, so focus is never a guess.
2. **The readout band.** The status bar becomes a dark band showing branch, cursor position, selection, words, links, save age and key-to-paint latency with a sparkline. Search, palette and graph report their own timings too.
3. **Key legends on hold.** Holding Command for 500 ms covers every control with its shortcut as a keycap (live in the mockup). Tabs always show their Command-number.
4. **Rulers.** A character scale above the note marks the cursor column, and a heading ruler at the right edge shows heading ticks by level plus the viewport; clicking a tick jumps there.

## Graph, diff and dense panes

The graph is a local range-ring plot: the current note is the amber tile at the center, direct links sit on a dashed ring labeled "1 hop", second-degree notes on the outer ring near their parent, over a 48 px graticule. Node size has three steps by link count; settings are a spec sheet of ticked sliders with values.

The diff is unified, with two tabular line-number columns, hunk rulers named by section heading, quiet green and red rows and word-level emphasis. Source control shows status letters in square tiles, a 50-character meter on the commit subject and an empty state naming the key that fixes it.

Dense panes share one recipe: 26 px rows, right-aligned tabular counts and sentence-case heads over a 1 px ink rule.

## Risks and who would dislike it

- Writers wanting warmth will find it cold.
- Some will call the readout band noise, so it needs a one-click toggle.
- Callout types lose their colors and rely on glyphs and labels.
- In dark mode amber on graphite drifts toward "dark developer tool"; lead with light mode.
- The latency figure must be measured honestly or the premise collapses.

## Migration scope

**Tokens.** Values change and names stay, because `compat.ts` maps Obsidian variable names onto them and renames would break imported themes. Change values for `--bg-*`, `--chrome-bg`, `--border*`, `--text-*`, `--shadow-*`, the radii (`--radius-s` 3, `--radius-m` 6, `--radius-l` 6) and the durations. Add `--signal`, `--on-signal`, `--band`, `--band-text` and `--band-rule`. Set `--accent-h` to 41, and point `--text-accent` at ink in the default theme so links stop taking the hue.

**Restructure.** The ribbon (`.ws-ribbon`, `Chrome.tsx`) becomes the sidebar mode bar; the status bar becomes the readout band with latency measurement; a shared focused-surface signal drives the tile in every pane; the graph gets square nodes and range rings; the editor gets scale and ruler decorations.

**Restyle only.** Tabs, rows, properties, callouts, tables, tasks, code, palette, settings, start screen and Databases chips.

**Fonts and the bundle.** Fonts do not touch the 345 kB budget: `check_bundle_budget.mjs` measures JS chunks only, and `src/ui/fonts.ts` already loads each family's `@font-face` sheet by dynamic import, with woff2 files in `src/assets/fonts/`. Instrument Sans (latin plus latin-ext, upright and italic, two axes) is an estimated 150 to 200 kB on disk; Commit Mono about 60 to 80 kB. Both are scaled from the repo's Inter (277 kB, four files) and JetBrains Mono (115 kB).

**Performance.** Neutral at runtime; preload the default face to avoid a fallback flash. The latency probe adds one `requestAnimationFrame` hook per keystroke, off the input path.

**Themes.** 15 built-in themes in `themeCatalog.ts` (3 CSS strings, 12 palette files) plus the default light and dark. All keep working because names are unchanged; they keep their own accents. `--signal` and `--band` should fall back to `--accent` and `--chrome-bg`, so palette themes get the tile in their own accent.

**Effort.** About 8 agent-sessions: tokens and fonts 1; chrome restructure (mode bar, readout band, tabs) 2; focus tile 2; editor rulers and note styling 1; graph 1; diff, source control and settings polish 1. The riskiest part is the focus tile: one reliable focused-surface signal across CodeMirror, Solid lists and modals, without stale tiles after a pane closes or a modal returns focus.
