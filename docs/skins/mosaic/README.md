# Mosaic skin

Mosaic pairs porcelain tiles and celadon chrome with cobalt accents. Nine folder glazes connect notes across the explorer and graph. Figtree carries interface and note text; Bricolage Grotesque supplies headings and JetBrains Mono supplies code.

Copy this folder to `.tessera/themes/Mosaic/` inside a vault, keeping `theme.css` and `manifest.json` together. Select Mosaic in Settings > Appearance > Themes.

The manifest sets these layout options:

| Option | Value |
| --- | --- |
| `folderColor` | `on` |
| `graphNodes` | `square` |
| `graphMosaic` | `on` |
| `diffHunks` | `cards` |
| `startScreen` | `mosaic` |

Omitted options use the defaults in [Skins](../../SKINS.md#layout-options). User layout overrides take precedence over the manifest.

Edit the custom properties in `theme.css` to change colors, type, spacing or motion. The `.theme-light` and `.theme-dark` blocks control each mode. Text colors include AA contrast adjustments; decorative glazes retain the mockup palette.

Edit `tessera.layout` in `manifest.json` to change Tessera's layout options. The CSS contains only variables; layout behavior belongs to Tessera. Font settings can override the skin's defaults.
