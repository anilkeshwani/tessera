# Skinning the settings window

A theme restyles the settings window through tokens, with no selectors. Every token below has a default that reproduces the stock look, so a theme sets only what it wants to change. The three built-in skins set them under a `/* settings */` comment in `docs/skins/*/theme.css`.

## Tokens

| Token | Default | What it does |
| --- | --- | --- |
| `--settings-title-font`, `-size`, `-weight`, `-style`, `-tracking` | `inherit`, `var(--font-size-title)`, `var(--font-weight-strong)`, `normal`, `-0.01em` | Tab heading type |
| `--settings-head-rule` | `1px solid var(--border)` | Rule under the heading block |
| `--settings-close-align` | `center` | Vertical alignment of the close button in the heading block |
| `--settings-deck-display` | `none` | Shows the one-line description under the heading (`block` to show) |
| `--settings-deck-font`, `-size`, `-style`, `-color` | `inherit`, `var(--font-size-ui)`, `normal`, `var(--text-muted)` | Deck type |
| `--settings-section-font`, `-style`, `-size`, `-weight`, `-color` | `inherit`, `normal`, `var(--section-header-size)`, `var(--section-header-weight)`, `var(--section-header-color)` | Headings that group rows |
| `--section-header-rule`, `--section-header-pad` | `0 solid transparent`, `0px` | Rule under a section heading and the space above it |
| `--settings-nav-font`, `-size` | `inherit`, `var(--font-size-ui)` | Section list type |
| `--settings-nav-label-font`, `-style` | `inherit`, `normal` | Group labels in the section list |
| `--settings-nav-icon-display` | `block` | `none` hides the section icons |
| `--settings-nav-indent` | `0px` | Extra left padding of section items, for a mark or hidden icons |
| `--settings-nav-mark`, `-mark-size`, `-mark-radius` | `transparent`, `7px`, `1px` | A square before the open section |
| `--settings-value-font` | `inherit` | Figures in controls, such as slider values |
| `--settings-field-font`, `--settings-field-height` | `inherit`, `var(--control-height)` | Selects and text fields |
| `--settings-field-border-width`, `-underline-width` | `var(--border-width)`, `var(--border-width)` | Box border and bottom border of selects and text fields; `0` and `1px` give an underline, `0` and `0` a plain fill |
| `--settings-field-radius`, `-bg` | `var(--radius-row)`, `var(--bg-primary)` | Field corners and fill |
| `--settings-field-focus-outline` | `var(--focus-ring-width) solid transparent` | An outline on keyboard focus; the transparent default paints nothing except in forced-colors mode. A theme that sets both field widths to `0` sets this to a visible outline, since the field has no border to recolor |
| `--settings-count-font`, `-size`, `-color`, `-bg`, `-radius`, `-pad`, `-min-width` | `inherit`, `var(--font-size-ui-xs)`, `var(--text-muted)`, `transparent`, `var(--radius-pill)`, `var(--space-1)`, `0px` | The count beside a section |
| `--settings-seg-bg`, `-border`, `-radius`, `-active-bg`, `-active-text` | `var(--bg-tertiary)`, `0 solid transparent`, `var(--radius-m)`, `var(--bg-primary)`, `var(--text-normal)` | Segmented controls such as the color scheme |
| `--settings-preview-display` | `block` | `none` hides the sample page in Appearance |
| `--swatch-size`, `-radius`, `-gap` | `22px`, `var(--radius-pill)`, `var(--space-2)` | Accent swatches |
| `--swatch-label-display`, `-font`, `-size` | `none`, `inherit`, `var(--font-size-ui-xs)` | `block` shows each accent's name under its swatch |

Switches use the existing `--toggle-*` tokens and field focus uses `--field-focus-*`.

Editorial draws fields as an underline on the page and Instrument as a tinted fill with an underline; Mosaic and the stock theme keep the boxed field.

## Counts beside sections

A settings tab can pass `count`, a reactive function that returns a number and its spoken unit, or nothing. The section list then shows the number beside the item and names the item "CSS snippets, 2 installed" for screen readers. A count of zero shows nothing. CSS snippets and plugins count what is installed; other tabs show no count. A tab registered through a lazy feature stub (`src/features/lazyFeature.tsx`) shows the real tab's count once its feature loads, and before that the manifest's own `count`, if it has one.

## Named accents

The manifest's `tessera` block can name the accents the Appearance tab offers and what it calls the row:

```json
{
  "tessera": {
    "accentLabel": "Ink",
    "accents": [
      { "name": "Plum", "color": "#7a3b8c" },
      { "name": "Oxblood", "color": "#962c3a" }
    ]
  }
}
```

An entry has a name and a `#rrggbb` color and nothing else. A manifest keeps at most 12 accents, names and labels are cut to 24 characters, and entries with a bad color, a duplicate name or a duplicate color are dropped. Themes from the Obsidian config folder cannot set them. Without accents the row offers eight stock colors with names. Tessera clamps the lightness of a chosen accent to keep text readable, and the swatch shows the clamped color.

## Theme cards

Each card in the theme picker draws its theme from the theme's own stylesheet: its window, sidebar and page colors, text and accent colors, heading font, corner radius and pane gap, for each color scheme the theme defines. The stylesheet is untrusted, so the card reads only custom properties and keeps a value only when it is a plain color (hex, `rgb()` or `hsl()`), a short pixel length or a font stack rebuilt from bundled and common system family names. Anything else falls back to the stock value. A skin's card also sketches the layout options it turns on: margin notes, the readout band, folder dots and the focus tile.

## Colors by folder

With the folder colors layout option on, the Layout section lists each top-level folder with its color and a select to change it. A change pins the folder; the reset button returns it to an automatic color.
