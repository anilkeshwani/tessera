# Editorial skin

Editorial is a built-in alternative to Mosaic. It sets notes in Newsreader on warm paper, with ultramarine links and a margin for annotations. It includes light and dark palettes.

Copy this folder to `<vault>/.tessera/themes/Editorial/`, keeping `theme.css` and `manifest.json` together. Select Editorial in the appearance settings. The manifest requests Newsreader and enables the editorial layout options.

The manifest sets these layout options:

| Option | Value |
| --- | --- |
| `margin` | `notes` |
| `searchResults` | `concordance` |
| `recede` | `on` |
| `palette` | `index` |
| `startScreen` | `title-page` |
| `graphNodes` | `ring` |

Omitted options use the defaults in [Skins](../../SKINS.md#layout-options). User layout overrides take precedence over the manifest.

Edit the custom properties in `theme.css` to change colors, typography or spacing. Keep the light and dark blocks and recheck text contrast after color edits. Matching Obsidian variable aliases carry the palette into `<vault>/.obsidian/themes/Editorial/`; Tessera layout options apply only from its own themes folder.

The palette adjusts faint text and several syntax colors to meet 4.5:1 contrast on paper, selections, highlights and diff backgrounds. App behavior, font loading and user appearance overrides require integration verification.
