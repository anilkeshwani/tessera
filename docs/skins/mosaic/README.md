# Mosaic skin

Mosaic is Tessera's default theme. It pairs porcelain tiles and celadon chrome with cobalt accents. Nine folder glazes connect notes across the explorer and graph. Mosaic uses bundled Figtree for the interface and notes, Bricolage Grotesque for headings and JetBrains Mono for code. System fallback fonts let text paint while the local files load.

To customize a copy, place this folder under `.tessera/themes/` inside a vault with a distinct folder and manifest name. Select the copy in Settings > Appearance > Theme.

The manifest sets these layout options:

| Option | Value |
| --- | --- |
| `folderColor` | `on` |
| `graphNodes` | `square` |
| `diffHunks` | `cards` |
| `startScreen` | `mosaic` |

Omitted options use the defaults in [Skins](../../SKINS.md#layout-options). User layout overrides take precedence over the manifest.

Edit the custom properties in `theme.css` to change colors, type, spacing or motion. The `.theme-light` and `.theme-dark` blocks control each mode. Text colors include AA contrast adjustments; decorative glazes retain the mockup palette.

Edit `tessera.layout` in `manifest.json` to change Tessera's layout options. The CSS contains only variables; layout behavior belongs to Tessera. Font settings can override the skin's defaults.
