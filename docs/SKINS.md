# Skins

A skin combines a `theme.css` stylesheet with a Tessera-only manifest block for layout options, bundled fonts and color modes. Tessera ships Editorial, Instrument and Mosaic as built-in themes. `docs/skins/` holds copyable folders for all three.

## The four appearances

Mosaic is the default theme. To choose Vanilla, Editorial or Instrument, open Settings > Appearance > Theme. All four have light and dark schemes and share the same editor modes, pane icons, recent-commit tiles and graph Web/Mosaic toggle.

| Appearance | Type and surfaces | Default layout |
| --- | --- | --- |
| Mosaic (default) | Local sans-serif and monospace fonts, cobalt accents and colored tiles separated by gaps | Folder colors across panes and tabs, square graph nodes, diff cards and a start screen with vault thumbnails |
| Vanilla | System sans-serif text, system monospace code and softly rounded workspace tiles | Inline properties and footnotes, snippet search, list palette, standard status bar and circular graph nodes |
| Editorial | Newsreader text and navigation, JetBrains Mono code and a paper-like sheet | Margin properties and footnotes in wide panes, aligned search matches, fading chrome while typing, index palette, ring graph nodes and a title-page start screen |
| Instrument | Instrument Sans interface, Commit Mono figures, fine borders and an amber signal accent | Focus squares, cursor and latency readouts, shortcut legends while Command is held, heading and character rulers, square graph nodes, local range rings and a console start screen |

Layout overrides apply to every theme. Graph mosaic groups notes into patches by folder. The Mosaic skin also colors those patches by folder. Recent-commit tiles run from newest on the left to oldest on the right, with matching date captions. Vanilla, Editorial and Instrument shade tiles by file count. Mosaic uses the dominant folder color.

The vault picker follows the system scheme and starts in Mosaic on first launch. Tessera uses Mosaic when a vault has no saved `appearance.themeName`. A stored empty string selects Vanilla, and `builtin:mosaic` selects Mosaic. Earlier versions wrote the full settings object on any settings change, so an older file can contain an empty theme key even when the user changed an unrelated setting.

The demo vault uses Mosaic. Importing Obsidian appearance settings selects Vanilla when Obsidian explicitly saves its plain theme. If Obsidian leaves the theme key absent, Tessera keeps the vault's current selection.

The web app caches optional palettes and fonts when first used. A palette must be loaded once online before it is available offline. The macOS app includes those assets locally.

## Folder format

A vault theme lives in `.tessera/themes/<Name>/`:

```
.tessera/themes/My skin/
  theme.css
  manifest.json
```

`theme.css` is required. `manifest.json` is optional; without it the folder is a plain theme. A single file `.tessera/themes/<Name>.css` also works, with no manifest. Pick it in Settings, Appearance, Theme; "Themes: reload themes" rereads the folders.

The picker uses the manifest's nonempty `name`, falling back to the folder name. The folder name remains the saved theme key, so changing the display name keeps the selected theme.

To start from a built-in skin, copy `docs/skins/editorial/` (or `instrument/`, `mosaic/`) into `.tessera/themes/` under a new name.

## The stylesheet

`theme.css` sets tokens: the CSS variables listed in `src/styles/tokens.css`, such as `--bg-primary`, `--text-normal`, `--accent`, `--chrome-bg`, `--grout`, `--tile-radius` and `--font-text`. Declare colors in `.theme-light { ... }` and `.theme-dark { ... }`, and scheme-independent values (fonts, sizes, radii) in `:root { ... }`.

A skin stylesheet sets variables only and never selects app class names, so it survives changes to the app's markup.

## Obsidian compatibility

The stylesheet is the part Tessera shares with Obsidian. Tessera aliases the common Obsidian variable names (`--background-primary`, `--text-normal`, `--interactive-accent`, the `--color-base-*` ramp and more) to its own tokens, and a stylesheet that declares an Obsidian name drives the Tessera token behind it. A variables-only Obsidian theme therefore works in Tessera. Themes in `.obsidian/themes/` appear in the picker as "From Obsidian config".

Everything in the manifest's `tessera` block is Tessera-only. Obsidian ignores it, and Tessera ignores it for themes in `.obsidian/themes/`.

## The manifest

```json
{
  "name": "Editorial",
  "version": "1.0.0",
  "author": "Tessera",
  "tessera": {
    "layout": { "margin": "notes", "recede": "on" },
    "fonts": ["Newsreader", "JetBrains Mono"],
    "modes": ["light", "dark"]
  }
}
```

- `layout` turns on layout options; the table below lists them.
- `fonts` names bundled families the stylesheet uses, so Tessera loads them with the theme: Inter, Source Serif 4, Fira Code, JetBrains Mono, Newsreader, Instrument Sans, Commit Mono, Figtree and Bricolage Grotesque.
- `modes` lists the color schemes the stylesheet defines. A theme with one mode forces that scheme; leave the key out for both.

## Layout options

The options and value order below match `LAYOUT_OPTIONS` in `src/core/skin/layout.ts`. The first value is the default for an omitted option. The last column lists explicit settings in `docs/skins/*/manifest.json`.

| Option | Values | Behavior | Built-in skin settings |
| --- | --- | --- | --- |
| `margin` | `off`, `notes` | `notes` places footnotes and properties beside the text when the pane is wide enough | Editorial: `notes` |
| `searchResults` | `snippets`, `concordance` | `concordance` aligns search matches in one column | Editorial: `concordance` |
| `recede` | `off`, `on` | Fades the surrounding interface while you type | Editorial: `on` |
| `palette` | `list`, `index` | `index` adds dotted leaders between commands and shortcuts | Editorial: `index` |
| `focusTile` | `off`, `on` | Marks keyboard focus with a filled square and inactive selections with a hollow square | Instrument: `on` |
| `statusBar` | `standard`, `readout` | `readout` shows cursor figures, counts, save age and key-to-paint latency | Instrument: `readout` |
| `keyLegends` | `off`, `on` | Shows shortcut keycaps while the Command key is held | Instrument: `on` |
| `rulers` | `off`, `on` | Adds a character scale above the note and a heading ruler at its right edge | Instrument: `on` |
| `folderColor` | `off`, `on` | Carries top-level folder colors into the explorer, tabs, lists, Git changes and graph; colors the source control commit strip by folder | Mosaic: `on` |
| `graphNodes` | `circle`, `square`, `ring` | Selects filled circles, squares or hollow rings sized by link count | Editorial: `ring`; Instrument and Mosaic: `square` |
| `graphMosaic` | `on`, `off` | `on` shows a Web/Mosaic toggle in the global graph that settles nodes into folder patches; `off` hides the toggle. This is the one option that starts on, so every theme has the toggle | None |
| `graphRings` | `off`, `on` | Draws range rings around the current note in the local graph | Instrument: `on` |
| `diffHunks` | `plain`, `cards` | `cards` groups hunks under the nearest Markdown heading and separates cards with unchanged-line counts | Mosaic: `cards` |
| `startScreen` | `standard`, `title-page`, `mosaic`, `console` | Selects the default screen, a book-like title page, vault thumbnails or a gridded brand panel with a readout and a vault/action column | Editorial: `title-page`; Mosaic: `mosaic`; Instrument: `console` |
| `vibrancy` | `off`, `sidebar` | Requests a translucent sidebar over the desktop in the macOS app; unverified | None |

Every option works with every theme, including Vanilla and Obsidian themes.

The ribbon is not a layout option. It follows the user's item order and visibility at the same size in every theme and skin; a skin can only recolor it (see [Ribbon](#ribbon)). A saved `ribbon` value from an earlier version is ignored, in the manifest, the user's overrides and the cached launch layout. The user can still hide it with the "Show ribbon" setting.

The sidebar mounts the vault name and note count while any layout option has a non-default value. A skin shows the title through `--vault-title-display`, for example `flex` or `block`.

Live preview numbers footnote references in first-reference order, including inline footnotes. Numbering is a general editor feature and does not require margin notes or a skin.

## Start screen and launch

The start screen uses the last effective layout and the last active built-in theme's colors and bundled fonts. Tessera stores a theme ID and validates it against the built-in catalog. Mosaic's styles are available at first paint. Other built-in themes load their styles from the app bundle. Vault themes and themes from `.obsidian/themes/` use Vanilla colors and fonts on the start screen.

The launch cache contains layout values and the built-in theme ID, with no CSS text. Themes do not paint from a CSS cache at launch. The opened vault's theme replaces the start-screen theme after loading.

## Token reference

Set these custom properties in `theme.css`. Defaults below are declarations or consumer fallbacks, before a theme or user override. References such as `var(--accent)` follow the active palette; literal light/dark differences are noted. General color, type and spacing scales remain in `src/styles/tokens.css`.

The tables cover skin hooks in `src/features/skin/**/*.css`, graph styling and both properties implementations. Runtime measurements and per-element state are internal, so they are excluded. Component-scoped values are labeled because root declarations cannot override them. A declared token with no consumer is labeled explicitly.

### Shell and tabs

These tokens control workspace surfaces, navigation type, the readout band and key legends. Recede tokens apply with `recede: on`.

The status bar hides save age and latency at 1100 px, then vault and link counts at 900 px. Cursor position and editing controls keep their place. Remaining text ellipsizes within its item.

| Token | Default | What it does |
| --- | --- | --- |
| `--font-heading` | `var(--font-text)` | Heading font |
| `--font-nav` | `var(--font-interface)` | File-tree, tab and index-palette font |
| `--nav-font-size` | `inherit` | File-tree and tab text size |
| `--chrome-bg` | `#efefec` | Window background; dark default is `#121315` |
| `--grout` | `6px` | Gap between workspace tiles |
| `--tile-bg` | `var(--bg-primary)` | Tile background |
| `--tile-radius` | `var(--radius-m)` | Tile corner radius |
| `--tile-border` | `#e1e1dd` | Tile edge color; dark default is `#27282d` |
| `--tile-border-width` | `var(--border-width)` | Tile edge width |
| `--tile-shadow` | `none` | Tile shadow |
| `--chrome-header-height` | `var(--tab-height)` | Workspace header height |
| `--tabstrip-bg` | `color-mix(in srgb, var(--chrome-bg) 40%, var(--tile-bg))` | Tab-strip background |
| `--tab-active-bg` | `#ececea` | Active tab background; dark default is `#26272b` |
| `--tab-icon-display` | `inline` | Tab icon visibility |
| `--tab-item-height` | `var(--hit-target)` | Individual tab height |
| `--tab-radius` | `var(--radius-row)` | Tab corner radius |
| `--tab-ring-color` | `var(--tile-border)` | Active tab outline color |
| `--tab-indicator` | `transparent` | Active tab bottom indicator color |
| `--tab-indicator-height` | `0px` | Active tab bottom indicator thickness |
| `--tab-indicator-inset` | `0px` | Declared token with no consumer; has no effect |
| `--divider` | `var(--tile-border)` | Divider color |
| `--row-hover` | `var(--bg-hover)` | Row hover background |
| `--row-selected` | `color-mix(in srgb, var(--accent) 12%, transparent)` | Selected row background; dark default mixes `--accent` at `20%` with transparent |
| `--row-active` | `color-mix(in srgb, var(--accent) 18%, transparent)` | Active row background; dark default mixes `--accent` at `26%` with transparent |
| `--section-header-transform` | `none` | Section heading text transform |
| `--section-header-tracking` | `0` | Section heading letter spacing |
| `--section-header-size` | `var(--font-size-ui-small)` | Section heading text size |
| `--section-header-weight` | `var(--font-weight-strong)` | Section heading font weight |
| `--section-header-color` | `var(--text-muted)` | Section heading color |
| `--section-header-rule` | `0 solid transparent` | Rule below section headings |
| `--section-header-pad` | `0px` | Padding below section headings |
| `--band` | `var(--chrome-bg)` | Readout band background |
| `--band-text` | `var(--text-muted)` | Readout labels |
| `--band-figure` | `var(--text-normal)` | Readout figures |
| `--band-rule` | `var(--divider)` | Readout cell dividers |
| `--band-accent` | `var(--signal)` | Latest readout sparkline bar |
| `--legend-bg` | `var(--text-normal)` | Shortcut legend background |
| `--legend-text` | `var(--bg-primary)` | Shortcut legend text |
| `--legend-font` | `var(--font-mono)` | Shortcut legend font |
| `--legend-radius` | `var(--radius-s)` | Shortcut legend corner radius |
| `--duration-recede` | `600ms` | Fade duration |
| `--recede-opacity` | `0` | Interface opacity while typing |
| `--recede-margin-opacity` | `0.4` | Margin-note opacity while typing |
| `--recede-opacity-reduced` | `0.5` | Interface opacity with reduced motion |
| `--recede-margin-opacity-reduced` | `0.7` | Margin-note opacity with reduced motion |

### Ribbon

The ribbon is the view switcher at the window's left edge: one button per left sidebar view (Files, Search, Bookmarks, Tags, Source control in the desktop app, then plugin views), Graph view and plugin actions in one reorderable list. The Manage menu stays pinned at the bottom, with an optional sidebar toggle directly above it. The toggle is hidden by default. The ribbon's width (48 px), button height (40 px), icon size (20 px) and spacing are fixed in `src/styles/shell.css` on `.ws-root`, so no theme changes them. These tokens recolor it:

| Token | Default | What it does |
| --- | --- | --- |
| `--ribbon-icon` | `var(--text-muted)` | Icon color |
| `--ribbon-icon-active` | `var(--text-normal)` | Icon color of the shown view and of a hovered button |
| `--ribbon-indicator` | `var(--accent)` | The bar at the leading edge of the shown view |
| `--ribbon-badge-bg` | `var(--accent)` | Count badge background, such as Source control's changed files |
| `--ribbon-badge-text` | `var(--on-accent)` | Count badge text |

The ribbon sits on `--chrome-bg`. The built-in skins keep the defaults.

The per-vault `appearance.ribbonCustomization` setting stores `order`, `hidden` and `showSidebarToggle`. Right-clicking the ribbon opens its visibility and reset controls. Hidden views stay available through commands and the sidebar tabs when the ribbon is hidden. Settings for disabled plugins remain saved until the user resets the ribbon.

### Sidebar and vault title

Pane-tab tokens style the sidebar tabs, which show on the right and, with the ribbon hidden, on the left. With the ribbon shown, the left sidebar head names the shown view. The vault title requires a non-default layout option and a visible `--vault-title-display` value.

| Token | Default | What it does |
| --- | --- | --- |
| `--sidebar-bg` | `var(--tile-bg)` | Sidebar background |
| `--sidebar-border` | `var(--tile-border)` | Sidebar border color |
| `--sidebar-radius` | `var(--tile-radius)` | Sidebar corner radius |
| `--sidebar-pad` | `6px` | Inset around sidebar contents |
| `--tree-icon-display` | `inline` | File-tree icon visibility |
| `--tree-file-icon-display` | `var(--tree-icon-display)` | File icon visibility, independently of folders |
| `--tree-folder-style` | `normal` | Folder-name font style |
| `--tree-folder-weight` | `var(--font-weight-medium)` | Folder-name font weight |
| `--tree-folder-color` | `var(--text-normal)` | Folder-name color |
| `--sidebar-head-clear` | `1` | Multiplier for the left sidebar head's macOS traffic-light clearance; `0` means the vault title sits above the head, so the head and title start at the ribbon's edge instead |
| `--traffic-light-band` | `36px` | Height reserved above the vault title for macOS traffic lights |
| `--pane-tab-min-width` | `0px` | Minimum sidebar tab width |
| `--pane-tab-active-bg` | `var(--tile-bg)` | Active sidebar tab background |
| `--pane-tab-active-color` | `var(--text-normal)` | Active sidebar tab icon color |
| `--pane-tab-active-shadow` | `0 0 0 var(--border-width) var(--tile-border), var(--elevation-1)` | Active sidebar tab outline and shadow |
| `--vault-title-display` | `none` | Title visibility; use `flex` or `block` to show it |
| `--vault-title-flow` | `column` | Name and note-count flex direction |
| `--vault-title-style` | `italic` | Vault-name font style |
| `--vault-title-weight` | `var(--font-weight-normal)` | Vault-name font weight |
| `--vault-title-font` | `var(--font-text)` | Vault-name font |
| `--vault-title-size` | `var(--font-size-title)` | Vault-name text size |
| `--vault-title-color` | `var(--text-normal)` | Vault-name color |
| `--vault-title-pad` | `var(--space-2) var(--space-5) var(--space-3)` | Title padding |
| `--vault-title-rule` | `0 solid transparent` | Rule below the title |
| `--vault-title-pad-left` | `var(--space-5)` with the ribbon hidden; `var(--space-4)` with it shown | Left title padding on macOS |
| `--vault-title-clear` | `1` | Multiplier for macOS traffic-light clearance; `0` disables that clearance |
| `--vault-head-order` | `0` | Sidebar header order; `-1` places it above the vault title |
| `--vault-meta-margin` | `var(--space-1) 0 0` | Note-count margin |
| `--vault-meta-color` | `var(--text-faint)` | Note-count color |
| `--surface-glass` | `color-mix(in srgb, var(--bg-secondary) 72%, transparent)` | Translucent sidebar surface for vibrancy; unverified |

### Properties

The `--properties-*` tokens wrap the editable properties block. The `--md-properties-*` tokens wrap rendered Markdown properties. Shared `--props-*` tokens control the heading, rows and pills.

| Token | Default | What it does |
| --- | --- | --- |
| `--properties-bg` | `transparent` | Editable block background |
| `--properties-border` | `0 solid transparent` | Editable block border |
| `--properties-radius` | `0` | Editable block corner radius |
| `--properties-padding` | `0` | Editable block padding |
| `--md-properties-bg` | `transparent` | Rendered block background |
| `--md-properties-border` | `0 solid transparent` | Rendered block border |
| `--md-properties-radius` | `0` | Rendered block corner radius |
| `--md-properties-padding` | `0 0 var(--space-3)` | Rendered block padding |
| `--md-properties-rule` | `1px solid var(--border)` | Rendered block bottom border |
| `--props-heading-font` | `inherit` | Properties heading font |
| `--props-heading-style` | `normal` | Properties heading font style |
| `--props-heading-size` | `var(--font-size-ui-small)` | Properties heading size |
| `--props-heading-width` | `auto` | Editable heading width |
| `--props-heading-rule` | `0 solid transparent` | Rule below the heading |
| `--props-icon-display` | `inline-flex` | Property-type icon visibility |
| `--props-row-columns` | `28px minmax(80px, 160px) minmax(0, 1fr)` | Editable row grid columns |
| `--props-row-columns-margin` | `var(--icon-size-m) minmax(0, var(--margin-props-key, 72px)) minmax(0, 1fr)` | Editable row grid columns in margin notes |
| `--props-row-min-height` | `30px` | Editable row minimum height; mobile overrides it with `40px` |
| `--props-row-align` | `center` | Editable row vertical alignment |
| `--props-field-pad-y` | `var(--space-1)` | Vertical padding in editable fields |
| `--props-cell-pad-y` | `var(--space-1)` | Vertical padding around value cells |
| `--props-row-rule` | `0 solid transparent` | Rule below each property row |
| `--props-block-rule` | `0 solid transparent` | Rule above property rows |
| `--props-name-color` | `var(--text-muted)` | Property-name color |
| `--props-key-width` | `140px` | Rendered property-name column width |
| `--props-pill-border` | `0 solid transparent` | Property pill border |
| `--props-pill-radius` | `var(--radius-l)` | Property pill corner radius; rendered-only fallback is `var(--radius-pill)` |
| `--props-pill-color` | `var(--text-normal)` | Editable property pill text color |
| `--props-pill-padding` | `1px var(--space-2)` | Editable pill padding; rendered pills fall back to `0 var(--space-2)` |
| `--props-pill-bg` | `var(--bg-tertiary)` | Property pill background |
| `--props-pill-x-display` | Not set; button uses `inline-flex` | Set to `none` to overlay the remove button on hover or keyboard focus |
| `--pp-date-icon-opacity` | `1` | Date-picker icon opacity; hover and focus use `1`, modal backdrops use `0.6` |

### Tags

Property tag pills share the property pill size and radius. With `folderColor: on`, property tag dots cycle through colors by sibling position.

| Token | Default | What it does |
| --- | --- | --- |
| `--props-tag-border` | `0 solid transparent` | Property tag pill border |
| `--props-tag-color` | `var(--text-accent)` | Property tag pill text color |
| `--props-tag-bg` | `var(--accent-soft)` | Property tag pill background |
| `--props-tag-prefix` | `none` | Generated text before property tag names; a CSS string can add a prefix |
| `--tag-dot-display` | `none` | Dot visibility in property tag pills and rendered tags |
| `--tag-dot-size` | `7px` | Dot width and height |
| `--tag-dot-radius` | `2px` | Dot corner radius |
| `--tag-dot-gap` | `var(--space-1)` | Space after the dot |
| `--tag-dot-color` | `var(--glaze-3)` | Default dot color; folder colors replace the second and third positions with `--glaze-7` and `--glaze-2` |

### Search concordance

These tokens apply with `searchResults: concordance`. The app measures the match column within the minimum and maximum widths.

| Token | Default | What it does |
| --- | --- | --- |
| `--sr-concordance-left` | `1fr` | Share of the row for context before the match |
| `--sr-concordance-right` | `1.25fr` | Share of the row for context after the match |
| `--sr-concordance-hit-min` | `4ch` | Minimum match-column width |
| `--sr-concordance-hit-max` | `28ch` | Maximum match-column width |
| `--sr-concordance-num` | `3ch` | Line-number column width |
| `--sr-concordance-font` | `var(--font-text)` | Result text and query font |
| `--sr-concordance-size` | `var(--font-size-ui)` | Match and summary text size |
| `--sr-concordance-title-size` | `var(--font-size-ui-large)` | Result file-name size |
| `--sr-concordance-meta-font` | `var(--font-interface)` | Folder, count and line-number font |
| `--sr-concordance-marker` | `var(--accent)` | Selected match marker color |

### Command palette

The palette has five scopes, chosen by a first-character prefix or the scope tabs: Commands `>`, Notes `/`, Headings `#`, Tags `@` and Settings `,`. Commands lists a "Recently used" section above "Commands" for short queries. The footer shows the result count and, when `--palette-timing-display` allows it, the search time.

The `--palette-*` tokens are declared in `src/features/core/palette/palette.css` and apply to every palette layout. Only `--palette-leader-color` and `--palette-marker` need `palette: index` because the index layout in `src/features/skin/shell/paletteIndex.css` is their only consumer. The index uses `--font-nav`. The three `--keycap-row-*` tokens style ordinary shortcut keycaps; the index layout removes their boxes.

| Token | Default | What it does |
| --- | --- | --- |
| `--palette-query-size` | `var(--font-size-ui-large)` | Query text size |
| `--palette-query-height` | `52px` | Query field height |
| `--palette-query-font` | `inherit` | Query text font |
| `--palette-query-pad-start` | `var(--space-5)` | Left padding of the query text |
| `--palette-leader-color` | `var(--border)` | Dotted leader color in the index layout |
| `--palette-marker` | `var(--accent)` | Selected command marker color in the index layout |
| `--palette-tabs-display` | `flex` | Scope tab row visibility; `none` hides the tabs |
| `--palette-tabs-height` | `32px` | Scope tab row height |
| `--palette-tab-indicator` | `var(--accent)` | Active scope tab underline color |
| `--palette-tab-indicator-height` | `2px` | Active scope tab underline thickness |
| `--palette-tab-active-color` | `var(--text-normal)` | Active and hovered scope tab text color |
| `--palette-chip-display` | `none` | Scope chip visibility beside the query; `flex` shows it |
| `--palette-chip-order` | `0` | Chip position in the query row |
| `--palette-chip-margin` | `0` | Chip margin |
| `--palette-chip-bg` | `var(--accent-soft)` | Chip background |
| `--palette-chip-color` | `var(--text-accent)` | Chip text color |
| `--palette-chip-radius` | `var(--radius-s)` | Chip corner radius |
| `--palette-chip-weight` | `var(--font-weight-strong)` | Chip font weight |
| `--palette-chip-size` | `var(--font-size-ui-small)` | Chip text size |
| `--palette-chip-icon-display` | `none` | Chip icon visibility |
| `--palette-prompt-display` | `none` | Visibility of the prompt mark before the query |
| `--palette-prompt-pad` | `var(--space-4)` | Left padding of the prompt mark |
| `--palette-esc-display` | `none` | Visibility of the Esc keycap in the query row |
| `--palette-head-font` | `inherit` | Section head font |
| `--palette-head-style` | `normal` | Section head font style |
| `--palette-head-size` | `var(--font-size-ui-small)` | Section head text size |
| `--palette-head-weight` | `var(--font-weight-medium)` | Section head font weight |
| `--palette-head-color` | `var(--text-muted)` | Section head color |
| `--palette-head-inset` | `calc(var(--space-1-5) + var(--space-3))` | Section head left inset |
| `--palette-row-radius` | `var(--radius-row)` | Row corner radius |
| `--palette-icon-display` | `flex` | Row icon visibility |
| `--palette-title-display` | `block` | `block` shows the category as muted inline text; `contents` moves it to a column at the right |
| `--palette-category-color` | `inherit` | Category text color |
| `--palette-category-order` | `0` | Category position in the row |
| `--palette-category-margin` | `0` | Category margin |
| `--palette-category-pad` | `0` | Category padding |
| `--palette-category-size` | `inherit` | Category text size |
| `--palette-category-sep-display` | `inline` | Visibility of the separator after the category |
| `--palette-match-decoration` | `none` | Text decoration on matched characters |
| `--palette-match-thickness` | `2px` | Match decoration thickness |
| `--palette-match-offset` | `3px` | Match decoration offset from the text |
| `--palette-match-color` | `var(--text-accent)` | Matched character color |
| `--palette-match-weight` | `var(--font-weight-strong)` | Matched character font weight |
| `--palette-keycap-font` | `var(--font-interface)` | Keycap font in rows and the Esc keycap |
| `--palette-selected-bg` | `var(--row-selected)` | Selected row background |
| `--palette-selected-text` | `inherit` | Selected row text color |
| `--palette-selected-icon` | `var(--text-accent)` | Selected row icon color |
| `--palette-selected-note` | `var(--text-faint)` | Selected row note color |
| `--palette-selected-category` | `var(--palette-category-color)` | Selected row category color |
| `--palette-selected-hit` | `var(--palette-match-color)` | Selected row matched character color |
| `--palette-selected-badge-bg` | `var(--bg-tertiary)` | Selected row badge background |
| `--palette-selected-badge-text` | `var(--text-muted)` | Selected row badge text color |
| `--palette-selected-keycap-bg` | `var(--keycap-row-bg)` | Selected row keycap background |
| `--palette-selected-keycap-border` | `var(--keycap-row-border)` | Selected row keycap border color |
| `--palette-selected-keycap-text` | `var(--keycap-row-text)` | Selected row keycap text color |
| `--palette-count-order` | `0` | Footer count position |
| `--palette-count-margin` | `0 auto 0 0` | Footer count margin |
| `--palette-timing-display` | `none` | Footer timing readout visibility; `inline` or `block` shows it |
| `--keycap-row-bg` | `var(--bg-tertiary)` | Row keycap background |
| `--keycap-row-border` | `transparent` | Row keycap border color |
| `--keycap-row-text` | `var(--text-muted)` | Row keycap text color |

### Settings window

`src/styles/tokens.css` declares the `--settings-*` and `--swatch-*` tokens, and `docs/SETTINGS_SKINNING.md` lists each with its default and meaning. The manifest's `tessera` block can also set `accentLabel` (what the Appearance tab calls the accent row) and `accents` (named accent colors); see "Named accents" in that file. A manifest keeps at most 12 accents, each `#rrggbb` only, and cuts names and the label to 24 characters. The shared `--toggle-*` and `--field-focus-*` tokens below also apply to the settings window.

### Toggles and fields

These tokens control shared switch shapes and field focus treatments, including those in the settings window.

| Token | Default | What it does |
| --- | --- | --- |
| `--toggle-width` | `36px` | Switch track width |
| `--toggle-height` | `22px` | Switch track height |
| `--toggle-radius` | `var(--radius-pill)` | Switch track corner radius |
| `--toggle-knob` | `#fff` | Shared knob color |
| `--toggle-knob-size` | `16px` | Knob width and height |
| `--toggle-knob-radius` | `var(--radius-pill)` | Knob corner radius |
| `--toggle-pad` | `3px` | Knob inset |
| `--toggle-border-width` | `0px` | Track border width |
| `--toggle-off-bg` | `var(--border-strong)` | Off-state track background |
| `--toggle-off-border` | `transparent` | Off-state track border color |
| `--toggle-off-knob` | `var(--toggle-knob)` | Off-state knob color |
| `--toggle-on-bg` | `var(--accent)` | On-state track background |
| `--toggle-on-border` | `transparent` | On-state track border color |
| `--toggle-on-knob` | `var(--toggle-knob)` | On-state knob color |
| `--field-focus-border` | `var(--accent)` | Focused field border color |
| `--field-focus-ring` | `var(--focus-ring)` | Focused field shadow ring |
| `--field-focus-halo` | `0 0 0 3px var(--accent-soft)` | Focused settings search field shadow |

### Rulers

These tokens apply with `rulers: on`.

| Token | Default | What it does |
| --- | --- | --- |
| `--ruler-width` | `28px` | Heading ruler width |
| `--ruler-scale-height` | `10px` | Character scale height |
| `--ruler-scale-major` | `10` | Characters between major scale ticks |
| `--ruler-tick-h1` | `16px` | Level-one heading tick width |
| `--ruler-tick-h2` | `11px` | Level-two heading tick width |
| `--ruler-tick-h3` | `6px` | Tick width for deeper headings |
| `--ruler-mark-size` | `6px` | Caret position marker size |
| `--ruler-tick-current` | `20px` | Current heading tick width |
| `--ruler-heading-dash` | `10px` | Dash width beside live-preview headings |
| `--ruler-heading-dash-inset` | `34px` | Distance of heading dashes to the left of the text |

### Code syntax

Syntax colors need at least 4.5:1 contrast against `--code-bg`, including comments. Keywords, strings, numbers, functions and comments also need distinct colors. [Code highlighting](CODE_HIGHLIGHTING.md) describes detection and the palette tests.

| Token | Default light / dark | Use |
| --- | --- | --- |
| `--code-bg` | `#f3f3f1` / `#232428` | Code block background |
| `--syntax-keyword` | `#7c5cc0` / `var(--color-purple)` | Keywords |
| `--syntax-string` | `#1c7d4c` / `var(--color-green)` | Strings |
| `--syntax-number` | `#a95920` / `var(--color-orange)` | Numbers |
| `--syntax-atom` | `var(--syntax-number)` | Booleans and null values |
| `--syntax-regexp` | `#00798c` / `var(--color-cyan)` | Regular expressions and escapes |
| `--syntax-comment` | `var(--text-muted)` | Comments and processing instructions |
| `--syntax-function` | `#256ccf` / `var(--color-blue)` | Functions and definitions |
| `--syntax-property` | `var(--syntax-regexp)` | Properties |
| `--syntax-type` | `#936500` / `var(--color-yellow)` | Types and namespaces |
| `--syntax-tag` | `#c53d42` / `var(--color-red)` | Markup tags and deletions |
| `--syntax-attr` | `var(--syntax-number)` | Markup attributes |
| `--syntax-attrval` | `var(--syntax-string)` | Attribute values |
| `--syntax-variable` | `var(--text-normal)` | Variables |
| `--syntax-operator` | `var(--text-muted)` | Operators and punctuation |
| `--syntax-special` | `#bb3e85` / `var(--color-pink)` | Special values |
| `--syntax-keyword-weight` | `normal` | Keyword weight |

### Editor and suggestion sizing

These values are declared on components in `src/styles/editor.css` and `src/styles/primitives.css`. Setting them on `:root` has no effect because the component declarations take precedence over inheritance.

| Token | Default | What it does |
| --- | --- | --- |
| `--cm-inset` | `calc(var(--space-6) + var(--space-2))` | Editor content inset; `.is-mobile` uses `var(--space-4)` |
| `--suggest-row` | `40px` | Rounds suggestion-list height to whole rows; viewports at most `700px` wide use `52px`; row rendering uses matching sizes in `Suggest.tsx` |

### Focus tile

These tokens apply with `focusTile: on`. The readout band and current heading tick also use `--signal`.

| Token | Default | What it does |
| --- | --- | --- |
| `--signal` | `var(--accent)` | Focus square and signal color |
| `--on-signal` | `var(--on-accent)` | Declared foreground token with no consumer; has no effect |
| `--focus-tile-size` | `6px` | Focus square width and height |
| `--focus-tile-inset` | `var(--space-1)` | Square inset in rows and pane tabs |
| `--focus-tile-text-inset` | `calc(var(--space-6) + var(--space-2) + var(--space-0-5))` | Editor text inset used to position the caret-line square |
| `--focus-tile-gap` | `var(--space-4)` | Gap between the caret-line square and text |

### Graph

Graph ground and geometry tokens live in `src/features/graph/graph.css`. Font and caption fallbacks also come from `src/features/graph/render/theme.ts`. Numeric node sizes use graph world units; the label threshold uses screen pixels.

The global graph has a Web/Mosaic toggle in every theme (layout option `graphMosaic`). In the mosaic view the nodes settle into one rectangular patch of tiles per top-level folder, and the tiles are square whatever `graphNodes` says. A theme without folder colors tells the patches apart by the gap between them and a caption under each, set in the `--gr-caption-*` tokens. Tile color follows the node tokens, user color groups and the active or hovered node as in the web view; with `folderColor` on, tiles take the folder glazes. The toggle uses the surface, text, hover, active and focus tokens, so it follows the theme's other graph controls, and the transition runs for `--duration-settle` and finishes at once under `prefers-reduced-motion`. The view is not part of a graph preset: presets save filters, groups, display settings and forces, and each tab starts in the web view.

| Token | Default | What it does |
| --- | --- | --- |
| `--gr-grid-color` | `transparent` | Background grid color |
| `--gr-grid-size` | `48px` | Background grid spacing |
| `--gr-dot-color` | `transparent` | Background dot color |
| `--gr-dot-size` | `24px` | Background dot spacing |
| `--gr-node-radius` | `0px` | Square-node corner radius in CSS pixels |
| `--gr-captions` | `0` | Set to `1` to show top-level folder captions in the web view of the global graph; the mosaic view always shows them |
| `--gr-caption-spacing` | `0px` | Folder caption letter spacing in pixels |
| `--gr-caption-font` | `500 12px` plus the resolved `--gr-font` family | Folder caption CSS font shorthand; the family falls back to `sans-serif` |
| `--gr-caption-color` | `var(--text-muted)` | Folder caption color |
| `--gr-label-font` | `var(--gr-font)` | Node-label font family |
| `--gr-label-threshold` | `4.2` | Base zoomed-radius threshold for labels; text-fade settings and node importance adjust visibility |
| `--gr-node-base` | `3` | Base node radius |
| `--gr-node-spread` | `1.9` | Multiplier in `base + spread * ln(1 + links)` |
| `--gr-node-rank` | `0` | Set to `1` to size nodes by rank in link count |
| `--duration-settle` | `var(--duration)` | Graph mosaic transition duration |
| `--ease-settle` | `var(--ease)` | Declared easing token with no consumer; has no effect |

The renderer also reads the following component-scoped tokens. `graph.css` declares them on `.gr-view`, so a root override has no effect; their referenced palette and font tokens still apply. The renderer accepts an optional `-opacity` companion for each color token, including `--gr-caption-color`, and multiplies the color's alpha by that value. An absent companion leaves alpha unchanged.

| Token | Default | What it does |
| --- | --- | --- |
| `--gr-bg` | `var(--bg-primary)` | Renderer background color; the compact graph uses `var(--bg-secondary)` |
| `--gr-node` | `var(--text-muted)` | Note-node color |
| `--gr-node-unresolved` | `var(--text-faint)` | Unresolved-node color |
| `--gr-node-unresolved-opacity` | `0.55` | Unresolved-node alpha multiplier |
| `--gr-node-attachment` | `var(--color-yellow)` | Attachment-node color |
| `--gr-node-tag` | `var(--color-green)` | Tag-node color |
| `--gr-line` | `var(--text-faint)` | Link color |
| `--gr-line-opacity` | `0.42` | Link alpha multiplier |
| `--gr-line-highlight` | `var(--accent)` | Highlighted-link color |
| `--gr-accent` | `var(--accent)` | Active-node color |
| `--gr-text` | `var(--text-normal)` | Label text color |
| `--gr-font` | `var(--font-interface)` | Graph font family and fallback for label and caption fonts |

### Start screen

These tokens style the selected start-screen layout. Mosaic thumbnail tiles use the same `--glaze-1` to `--glaze-9` tokens as the explorer. Root notes use `--mosaic-root-tile`. An empty vault shows a single muted tile.

Each thumbnail computes `--mosaic-columns` and `--mosaic-rows` from its tile count and writes them inline. Their root defaults of `20` and `12` are placeholders. CSS computes `--mosaic-tile` on the thumbnail to fit its frame, capped by `--mosaic-tile-max`. Use the frame dimensions and tile cap to size thumbnails.

| Token | Default | What it does |
| --- | --- | --- |
| `--start-title-page-size` | `clamp(4rem, 8vw, 7rem)` | Title-page wordmark size |
| `--start-title-page-top` | `clamp(48px, 18vh, 192px)` | Title-page top padding before safe-area padding |
| `--start-title-page-tracking` | `-0.03em` | Title-page wordmark letter spacing |
| `--start-title-page-radius` | `0` | Recent-vault list corner radius |
| `--start-title-page-width` | `75rem` | Title-page maximum width |
| `--start-title-page-gap` | `var(--space-12)` | Gap between title-page columns |
| `--start-title-page-name-size` | `calc(var(--font-size-title) * 1.15)` | Title-page vault-name size |
| `--start-console-pad` | `var(--space-12)` | Console column padding |
| `--start-console-cell` | `var(--space-12)` | Console grid cell size |
| `--start-console-mark` | `calc(var(--space-12) * 2.5)` | Console brand mark size |
| `--start-console-wordmark` | `clamp(4rem, 8vw, 6.5rem)` | Console wordmark size |
| `--start-console-grid` | `color-mix(in srgb, var(--border) 60%, transparent)` | Console grid color |
| `--start-console-row-height` | `3.5rem` | Minimum console vault-row height |
| `--mosaic-tile-max` | `var(--space-8)` | Maximum thumbnail tile size |
| `--mosaic-gap` | `var(--space-0-5)` | Gap between thumbnail tiles |
| `--mosaic-frame-width` | `11rem` | Thumbnail frame width |
| `--mosaic-frame-height` | `6.6rem` | Thumbnail frame height |
| `--mosaic-well` | `var(--bg-tertiary)` | Thumbnail background |
| `--start-mosaic-side-width` | `21rem` | Mosaic side-panel width |
| `--start-mosaic-height` | `36rem` | Mosaic panel target minimum height, capped by available height |
| `--start-mosaic-side` | `var(--chrome-bg)` | Mosaic side-panel background |

### Folder colors

These tokens apply with `folderColor: on`. Each top-level folder receives a glaze color that follows its notes across panes.

| Token | Default | What it does |
| --- | --- | --- |
| `--glaze-1` | `color-mix(in srgb, var(--color-blue) 82%, var(--text-normal))` | First folder color |
| `--glaze-2` | `color-mix(in srgb, var(--color-green) 78%, var(--text-normal))` | Second folder color |
| `--glaze-3` | `color-mix(in srgb, var(--color-cyan) 74%, var(--text-normal))` | Third folder color |
| `--glaze-4` | `color-mix(in srgb, var(--color-yellow) 70%, var(--text-normal))` | Fourth folder color |
| `--glaze-5` | `color-mix(in srgb, var(--color-red) 82%, var(--text-normal))` | Fifth folder color |
| `--glaze-6` | `color-mix(in srgb, var(--color-purple) 82%, var(--text-normal))` | Sixth folder color |
| `--glaze-7` | `color-mix(in srgb, var(--color-blue) 22%, var(--text-muted))` | Seventh folder color |
| `--glaze-8` | `color-mix(in srgb, var(--color-pink) 78%, var(--text-normal))` | Eighth folder color |
| `--glaze-9` | `color-mix(in srgb, var(--color-orange) 78%, var(--text-normal))` | Ninth folder color |
| `--glaze-tint` | `9%` | Folder tile fill strength |
| `--glaze-tint-edge` | `16%` | Folder tile edge and row hover tint strength |
| `--glaze-square` | `9px` | Folder and note color-square size |
| `--glaze-tile-gap` | `3px` | Gap above and below folder tiles |
| `--glaze-tile-radius` | `var(--radius-m)` | Folder tile corner radius |
| `--glaze-underline` | `2px` | Active tab underline thickness |
| `--glaze-edge-height` | `3px` | Note tile top-edge thickness |
| `--glaze-edge-dash` | `22px` | Colored dash length on the note tile edge |
| `--glaze-edge-gap` | `3px` | Gap between edge dashes |

### Commit strip

Every theme shows up to 30 recent commits at the bottom of native Git source control, newest on the left and oldest on the right. The date captions follow the same order. A click or Enter opens the commit's diff with a title such as "abc1234: Subject". The tooltip names the subject, the number of files and the age.

Without `folderColor`, each square is shaded by commit size: one changed path, 2 to 3, 4 to 8 and 9 or more give levels 1 to 4 (`data-level`), from faint to full strength of `--commit-tile-color`. The caption reads "by files changed". Every square carries a 1px edge in `--commit-tile-edge` so the faintest level stays visible. With `folderColor: on`, each square uses the color of the top-level folder with the most changed paths in that commit and the caption reads "by folder touched".

Vanilla uses the accent color with softly rounded squares. Editorial uses ink (`--text-normal`) with square corners and an italic caption. Instrument uses `--signal` with square corners and an uppercase mono caption, like a bank of indicators.

| Token | Default | What it does |
| --- | --- | --- |
| `--commit-tile-size` | `10px` | Commit square size; mobile buttons retain a `40px` minimum touch target |
| `--commit-tile-gap` | `var(--space-0-5)` | Space between squares |
| `--commit-tile-color` | `var(--accent)` | Hue of the size levels; unused with `folderColor: on` |
| `--commit-tile-radius` | `var(--radius-xs)` | Square corner radius |
| `--commit-tile-edge` | `var(--border-strong)` | 1px edge of each square outside `folderColor: on` |
| `--commit-level-1` to `--commit-level-4` | `--commit-tile-color` mixed into `--sidebar-bg` at 24%, 46%, 72% and 100% | Fill of each size level; set one to replace a step |
| `--commit-caption-font` | `inherit` | Font family of the caption and date row |
| `--commit-caption-style` | `normal` | Font style of the caption and date row |
| `--commit-caption-transform` | `none` | Text transform of the caption and date row |
| `--commit-caption-tracking` | `0` | Letter spacing of the caption and date row |

The Changes list stops growing at its content height, so the strip follows a short list and a long list scrolls above it.

### Margin notes

These tokens apply with `margin: notes`. Narrow panes keep footnotes and properties inline. Set `--margin-breakpoint` in pixels because the layout code reads it as a number.

| Token | Default | What it does |
| --- | --- | --- |
| `--margin-col` | `228px` | Margin-column width |
| `--margin-gutter` | `48px` | Gap between text and margin column |
| `--margin-breakpoint` | `960px` | Minimum pane width for the margin column |
| `--margin-note-gap` | `12px` | Minimum vertical gap between margin notes |
| `--margin-font-size` | `calc(var(--font-size-text) * 0.85)` | Margin-note text size |
| `--margin-line-height` | `1.5` | Margin-note line height |
| `--margin-props-key` | `72px` | Property-name column width in the margin |

### Diff cards

These tokens apply with `diffHunks: cards`. Cards show hunk actions and use dashed separators with counts of skipped unchanged lines. Shared diff colors come from `src/features/git/git.css`.

| Token | Default | What it does |
| --- | --- | --- |
| `--diff-card-inset` | `var(--space-3)` | Horizontal card inset |
| `--diff-card-radius` | `var(--radius-m)` | Card corner radius |
| `--diff-card-border` | `var(--border)` | Card edge and separator color |
| `--diff-card-head-bg` | `var(--bg-secondary)` | Card heading background |

### Find and replace

The replace preview in the search pane (`src/features/panes/replace/replace.css`) tints the text a replace removes and the text it inserts. The dark scheme has its own defaults.

| Token | Default | What it does |
| --- | --- | --- |
| `--replace-old-bg` | `color-mix(in srgb, var(--color-red) 15%, transparent)` | Background of text to be replaced; dark default mixes `--color-red` at `24%` |
| `--replace-new-bg` | `color-mix(in srgb, var(--color-green) 18%, transparent)` | Background of the inserted text; dark default mixes `--color-green` at `24%` |
| `--replace-old-line` | `color-mix(in srgb, var(--color-red) 75%, var(--text-normal))` | Strike-through color on text to be replaced; dark default mixes `--color-red` at `70%` |

### Calendar pane

The calendar pane uses local `--cal-*` tokens declared in `src/features/panes/calendar/calendar.css`. The first group sits on `:where(:root)`, with no specificity, and a theme can override it. The second group is declared on `.cal`, so a root override has no effect. On phones, `.is-mobile .cal` sets `--cal-num-size` to `var(--hit-target-s)` and makes `--cal-cell-height` at least `var(--hit-target-l)`. When the pane is narrower than 220 px, a container query sets `--cal-num-size` to `18px`, `--cal-week-col` to `18px` and shows one-letter weekday names.

Every mark on a day or week number (hover, selection, keyboard focus, today and the open note's ring) sits on the number and takes the shape `--cal-cell-radius`. Rings are inset, so they stay inside the number and clear of the dot below it.

| Token | Default | What it does |
| --- | --- | --- |
| `--cal-num-size` | `22px` | Day and week number size |
| `--cal-cell-radius` | `var(--radius-pill)` | Shape of every mark on a day or week number |
| `--cal-dot-radius` | `var(--radius-pill)` | Shape of the note dots |
| `--cal-chip-radius` | `var(--radius-pill)` | Shape of the year and quarter chips and the word-count badge |
| `--cal-figure-font` | `var(--font-nav, var(--font-interface))` | Font of the day and week numbers |
| `--cal-cell-pad` | `var(--space-0-5)` | Space above and below a day's number and dot |
| `--cal-week-col` | `26px` | Week-number column width |
| `--cal-dot-1` | `3px` | Dot size for a note under 100 words |
| `--cal-dot-2` | `4px` | Dot size for a note of 100 to 499 words |
| `--cal-dot-3` | `5px` | Dot size for a note of 500 words or more |
| `--cal-dot-gap` | `3px` | Gap between a number and its dot |
| `--cal-head-height` | `28px` | Month heading height |
| `--cal-picker-cell` | `28px` | Month and year picker cell size |
| `--cal-cell-height` | `calc(var(--cal-cell-pad) * 2 + var(--cal-num-size) + var(--cal-dot-gap) + var(--cal-dot-3))` | Day cell height; component-scoped on `.cal` |
| `--cal-dot-color` | `var(--text-accent)` | Dot color; component-scoped on `.cal` |
| `--cal-today-bg` | `var(--accent)` | Today marker background; component-scoped on `.cal` |
| `--cal-today-text` | `var(--on-accent)` | Today marker text color; component-scoped on `.cal` |

## Your overrides

Settings, Appearance, Layout has one row per option. "Theme setting" follows the active theme and shows its value in parentheses. Choosing a value overrides the setting for every theme. "Reset layout to theme settings" clears all overrides. The command palette has toggles for the main options, such as "Appearance: toggle margin notes". Overrides are stored in `.tessera/settings.json` under `appearance.layout` and also apply to Obsidian themes.

## Known limits

Navigation and tab tokens in `src/features/skin/shell/navChrome.css` work without a layout option because `src/styles/shell.css` loads that stylesheet through `skin_shell.css` and `paletteIndex.css` at startup. The vault-title element mounts only while a layout option has a non-default value, so a variables-only theme that turns no layout option on gets no effect from vault-title tokens.

Property tag dot colors cycle by position, so a tag has no stable color identity. Sidebar vibrancy is unverified. Margin backlinks and citations are not built.

## Safety

A vault theme comes from files anyone could have written, so Tessera limits what it can do:

- The stylesheet passes through a CSS parser that removes `@import` and every reference to a remote or external resource before it is applied.
- Layout values come from closed lists. Unknown keys and values are dropped, and nothing from the manifest reaches an attribute, a stylesheet or a module import as free text.
- Fonts are limited to the bundled families. A theme cannot load a font from the network or from the vault.
- Manifests larger than 64 KiB are ignored, and keys such as `__proto__` are dropped while parsing.
