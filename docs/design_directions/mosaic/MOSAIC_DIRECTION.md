# Mosaic: a design direction for Tessera

A vault is a mosaic, so every top-level folder gets a glaze color that travels with its notes into the explorer, tabs, links, search, Git and the graph. Everything else stays quiet: porcelain tiles in a celadon mortar, one cobalt accent and macOS translucency only where something floats.

Open `mockup.html` (yellow bar at top, or hashes like `#graph/dark/mosaic`). `shots/` holds 18 PNGs: seven screens in both schemes, the note's lower half and the graph's mosaic state.

## What makes it distinct

Obsidian and Logseq are gray plus one purple accent. Mosaic makes color the map: a tab, backlink or search hit shows its folder before you read it. Notion colors content for decoration; Mosaic colors only provenance. Bear is monochrome, and iA Writer removes chrome; Mosaic makes chrome carry information.

## The system

**Type.** Figtree (SIL OFL) for interface and note text, Bricolage Grotesque (SIL OFL, with an optical-size axis) for headings and the wordmark, and JetBrains Mono (already bundled) for code. UI sizes are 11, 12, 13 and 15 px. Text is 16 px at line height 1.65 in a 640 px column. Headings are 17.5, 22 and 32 px at weight 650, all in sentence case. The mockup falls back to Avenir Next; the screenshots inject the real faces through Playwright.

**Color roles.**

| Role | Light | Dark |
|---|---|---|
| Mortar (chrome) | `#dfe4df` | `#0f1416` |
| Tile | `#fcfcfa` | `#192023` |
| Sunken tile | `#f2f4f1` | `#1f272a` |
| Sidebar, translucent | `rgb(236 240 236 / .84)` | `rgb(20 26 28 / .84)` |
| Line | `#d3dad4` | `#2b3538` |
| Ink, ink 2, ink 3 | `#1b2325` `#4b5759` `#5f6b6c` | `#e4e8e3` `#aab4b1` `#97a29f` |
| Accent (cobalt) | `#2d4fa3` | `#8ca6f0` |
| Selected row | `#e3e9f3` | `#24314a` |
| Diff add, remove | `#e3f1e8` `#f7e6e5` | `#17312a` `#3a1f22` |

Nine glazes (light/dark): cobalt `#2f55b4`/`#86a2ee`, celadon `#4f8a6d`/`#86c0a2`, verdigris `#1c7e79`/`#59c0b7`, ochre `#a26f12`/`#d9ac4c`, oxblood `#a2393f`/`#e2807f`, aubergine `#6f4c8f`/`#b697dc`, slate `#56677a`/`#9aabbf`, rose `#b0506f`/`#e597b0` and sienna `#a85a25`/`#e39a63`. They replace `--color-*`, so tags, Database chips, Mermaid and charts inherit them.

A scripted WCAG check passes AA for every text element in all 18 shots. It composites translucent surfaces over the worst wallpaper color. Ink 4 (`#8d9897`, `#5d6866`) is for strokes only, never text.

**Shape and depth.** 4 px grid with 8 px grout. Radii nest at 3 for tesserae, 5 for chips, 7 for rows and tabs, 10 for cards, 14 for tiles and 16 for modals. Each of three elevation levels is a hairline ring, a soft drop and a 1 px inner top highlight that reads as glaze without bevels.

**Icons.** Inline SVG on a 16 px grid with 1.5 strokes. The one filled shape is the tessera square: folder glazes, status and the app mark, a T set in nine tiles with one ochre.

**Motion.** 90 ms hover, 140 ms press, 220 ms panels; layout changes take 520 ms with a 12 ms stagger per tile. Reduced motion swaps instantly.

## Signature moves

1. **Folder glazes as structure.** An open folder is a tinted tile holding its notes. The editor tile wears its folder's glaze along its top edge, and the active tab carries it underneath. Backlinks, search hits, Git changes and graph nodes carry the same square. A setting turns glazes off.
2. **The graph settles into a mosaic.** A Web/Mosaic toggle (`⌘⇧M`) animates the force layout into folder patches on an 18 px lattice near their clusters. Notes with six or more links take 2 × 2 tiles. The web shows how ideas connect; the mosaic shows where the work is and how big each part is.
3. **Vaults and history as mosaics.** The start screen draws each vault as a grid of its notes colored by folder, recent edits bright. The Git pane shows the last 30 commits as tiles colored by the folder each touched most.
4. **Glass only where something floats.** The sidebar uses native vibrancy; the palette, hover cards and graph controls blur. Tiles holding text stay opaque.

## Graph, diff and dense panes

Graph nodes are rounded squares sized by links; hovering dims all but the neighborhood. The diff groups hunks into cards titled by the nearest Markdown heading, with word-level highlights and a Stage hunk button. Dense panes keep 28 px rows; glaze squares replace extension badges.

## Risks and who would dislike it

- Color carries meaning, so color-blind users need more: every glazed element keeps its text label, and the glazes differ in lightness as well as hue.
- More than nine top-level folders repeat glazes.
- People who organize by tag gain little until glazes can follow a tag or property.
- Minimalists will find it too colorful; glazes off plus a plain theme covers them.
- A busy wallpaper cheapens translucency, hence the 0.84 sidebar alpha.
- Figtree and Bricolage cover Latin only, so Greek, Cyrillic and CJK fall back to system faces.

## Migration scope

**Tokens.** `--chrome-bg` (the mockup's `--mortar`), `--tile-bg`, `--bg-*`, `--text-*`, `--border`, `--accent-*` and `--color-*` take the values above. `--grout` goes from 6 to 8 px. Radii gain 3, 7, 10 and 14. `--shadow-s/m/l` become the three levels. New tokens: `--sheen`, `--font-heading`, `--glaze-1` to `--glaze-9` (derived from `--color-*`), `--duration-settle` and `--surface-glass`.

**Restyle only.** Tabs, palette, search, backlinks, properties, callouts, code, tables and settings.

**Restructure.**
- Explorer: folder groups inside the virtualized list. Rows need first, middle and last classes so the tinted tile draws row by row.
- Diff: hunk cards titled by heading.
- Graph: a mosaic layout pass in the layout worker and square nodes in the WebGL renderer.
- Start screen: vault thumbnails from the metadata cache.

**Fonts.** Measured latin-subset woff2:
- Figtree: 20.8 kB upright, 21.5 kB italic.
- Bricolage: 63 kB (weights 500 to 700) or 90 kB (all weights).

They load as file assets like the present Inter (`src/ui/fonts.ts`). `scripts/check_bundle_budget.mjs` counts only JS chunks, so the 345 kB budget is untouched; the `@font-face` rules add about 1 kB of CSS.

**Performance.** These figures are estimates, not measurements. Native vibrancy needs `vibrancy: 'sidebar'` and a transparent window in `electron/main.ts`, which is opaque today. WindowServer composites it, so the frame cost is near zero, though repaints beneath it use slightly more battery. A 24 px `backdrop-filter` blur over the 640 × 480 palette likely costs 1 to 3 ms per frame on Apple silicon while animating, and more on Intel. A "Translucent sidebar" setting and a `no-vibrancy` class fall back to opaque surfaces, which the PWA, mobile and Linux need anyway.

**Themes.** The 20-odd built-in themes keep working if the new tokens derive from existing ones. Folder glazes follow each theme's palette. Vibrancy stays on only for the Mosaic themes, because an opaque Catppuccin sidebar in a transparent window looks broken.

**Effort.** About 8 to 10 agent-sessions:
- tokens, fonts and shell: 2
- explorer tiles: 1 to 2
- editor and panes: 2
- diff cards: 1
- graph mosaic: 1 to 2
- start screen and settings: 1

The riskiest part is native vibrancy, which touches `electron/`. A transparent window affects resize redraws, switching between translucent and opaque themes and the traffic-light inset.
