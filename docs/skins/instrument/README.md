# Instrument skin

Instrument pairs graphite and aluminum surfaces with amber focus markers, square panes and a dark readout band. Instrument Sans carries interface and note text; Commit Mono carries code and measurements. Both light and dark modes are included.

Copy this folder to `<vault>/.tessera/themes/instrument/`, keeping `theme.css` and `manifest.json` together. Select instrument in Tessera's theme settings.

Edit custom properties in `theme.css` to change colors, spacing or typography. Shared values apply to both modes; `.theme-light` and `.theme-dark` contain their palettes. Faint text and highlight opacity include contrast adjustments. Recheck text contrast after changing colors.

Edit `tessera.layout` in `manifest.json` to change the layout options. These options and bundled font requests are Tessera-specific. The CSS contains only variables and no app selectors. Reload the theme after editing.
