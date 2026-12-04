# Skins

A skin is a theme folder that changes how Tessera looks and how it is laid out: its stylesheet sets CSS variables, and its manifest can switch on layout options such as margin notes or folder colors. Tessera ships three skins (Editorial, Instrument and Mosaic) as built-in themes, and `docs/skins/` holds each one as a folder you can copy and edit.

## Folder format

A vault theme lives in `.tessera/themes/<Name>/`:

```
.tessera/themes/My skin/
  theme.css
  manifest.json
```

`theme.css` is required. `manifest.json` is optional; without it the folder is a plain theme. A single file `.tessera/themes/<Name>.css` also works, with no manifest. Pick it in Settings, Appearance, Theme; "Themes: reload themes" rereads the folders.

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
    "layout": { "ribbon": "hidden", "margin": "notes", "recede": "on" },
    "fonts": ["Newsreader", "JetBrains Mono"],
    "modes": ["light", "dark"]
  }
}
```

- `layout` turns on layout options; the table below lists them.
- `fonts` names bundled families the stylesheet uses, so Tessera loads them with the theme: Inter, Source Serif 4, Fira Code, JetBrains Mono, Newsreader, Instrument Sans, Commit Mono, Figtree and Bricolage Grotesque.
- `modes` lists the color schemes the stylesheet defines. A theme with one mode forces that scheme; leave the key out for both.

## Layout options

The first value of each option is the app without it, and the value of any option a manifest leaves out.

| Option | Values | What the second value does |
| --- | --- | --- |
| `ribbon` | `show`, `hidden` | Moves the ribbon's actions into the sidebar header |
| `margin` | `off`, `notes` | Sets footnotes, properties and citations in a column beside the text |
| `searchResults` | `snippets`, `concordance` | Aligns the matched term of every search hit in one column |
| `recede` | `off`, `on` | Fades everything but the page while you type |
| `palette` | `list`, `index` | Sets the command palette like a book index, with leaders to the shortcut |
| `focusTile` | `off`, `on` | Marks keyboard focus with a small square, and the selection of unfocused panes with a hollow one |
| `statusBar` | `standard`, `readout` | Turns the status bar into a band of live figures |
| `keyLegends` | `off`, `on` | Shows shortcuts as keycaps while the Command key is held |
| `rulers` | `off`, `on` | Adds a character scale above the note and a heading ruler at its right edge |
| `folderColor` | `off`, `on` | Gives each top-level folder a color that follows its notes |
| `graphNodes` | `circle`, `square` | Draws graph nodes as squares |
| `graphMosaic` | `off`, `on` | Adds the graph's mosaic layout, which settles notes into folder patches |
| `graphRings` | `off`, `on` | Draws range rings around the current note in the local graph |
| `diffHunks` | `plain`, `cards` | Groups diff hunks into cards titled by the nearest heading |
| `startScreen` | `standard`, `title-page`, `mosaic` | Restyles the screen shown when no vault is open |
| `vibrancy` | `off`, `sidebar` | Makes the sidebar translucent over the desktop (macOS app only) |

Every option works with every theme, including the default theme and Obsidian themes.

## Your overrides

Settings, Appearance, Layout has one row per option. "Theme default" follows the active theme and shows its current value; any other choice is your override and wins over every theme. "Reset layout to theme default" clears all overrides. The command palette has toggles for the main options, such as "Appearance: toggle margin notes". Overrides are stored in `.tessera/settings.json` under `appearance.layout` and also apply to Obsidian themes.

## Safety

A vault theme comes from files anyone could have written, so Tessera limits what it can do:

- The stylesheet passes through a CSS parser that removes `@import` and every reference to a remote or external resource before it is applied.
- Layout values come from closed lists. Unknown keys and values are dropped, and nothing from the manifest reaches an attribute, a stylesheet or a module import as free text.
- Fonts are limited to the bundled families. A theme cannot load a font from the network or from the vault.
- Manifests larger than 64 KiB are ignored, and keys such as `__proto__` are dropped while parsing.
