# Instrument skin

Instrument is a built-in alternative to Mosaic. It pairs graphite and aluminum surfaces with amber focus markers, square panes and a dark readout band. Instrument Sans carries interface and note text. Commit Mono carries code and measurements. It includes light and dark modes.

Copy this folder to `<vault>/.tessera/themes/instrument/`, keeping `theme.css` and `manifest.json` together. Select instrument in Tessera's theme settings.

The manifest sets these layout options:

| Option | Value |
| --- | --- |
| `focusTile` | `on` |
| `statusBar` | `readout` |
| `keyLegends` | `on` |
| `rulers` | `on` |
| `graphNodes` | `square` |
| `graphRings` | `on` |
| `startScreen` | `console` |

Omitted options use the defaults in [Skins](../../SKINS.md#layout-options). User layout overrides take precedence over the manifest.

Edit custom properties in `theme.css` to change colors, spacing or typography. Shared values apply to both modes; `.theme-light` and `.theme-dark` contain their palettes. Faint text and highlight opacity include contrast adjustments. Recheck text contrast after changing colors.

Edit `tessera.layout` in `manifest.json` to change the layout options. These options and bundled font requests are Tessera-specific. The CSS contains only variables and no app selectors. Reload the theme after editing.
