# Third-party themes and fonts

Tessera bundles color palettes and fonts from the projects below. Palette values were read from each project's published source on 2026-12-03. The theme files are Tessera's own token files that use those values; no CSS from another application was copied.

## Palettes

| Theme | Source | License | Notes |
| --- | --- | --- | --- |
| Flexoki | Steph Ango, https://stephango.com/flexoki (repository https://github.com/kepano/flexoki) | MIT, Copyright (c) 2023 Steph Ango | Base ramp and the 400 (dark) and 600 (light) accent steps from the published tables. The syntax mapping is Tessera's. |
| GitHub Light, Dark, Dark Dimmed | `@primer/primitives` 11.10.0, https://github.com/primer/primitives | MIT, Copyright (c) 2018 GitHub Inc. | Values from `dist/css/functional/themes/{light,dark,dark-dimmed}.css`: `bgColor`, `fgColor`, `borderColor`, `display-*-fgColor` and `prettylights-syntax-*`. Code and tab backgrounds blend `bgColor-neutral-muted` over the canvas. |
| Catppuccin Latte, Frappé, Macchiato, Mocha | https://github.com/catppuccin/palette, `palette.json` 1.8.0 | MIT, Copyright (c) 2021 Catppuccin | All 26 colors per flavor. The syntax mapping is Tessera's. |
| Bearded Theme Arc (Arc, Eolstorm, Blueberry, Eggplant, Reversed) | BeardedBear, https://github.com/BeardedBear/bearded-theme, `src/variations/arc.ts` and `src/helper.ts` | GPL-3.0 | The accent colors and each variant's base and primary colors are copied. The derived shades (`border`, `default`, `defaultalt`, `primaryalt`, `uibackgroundalt` and so on) were computed by running the repository's `makeMainColorsDark` formulas with `colord` 2.14.1. The syntax mapping and the border, muted and faint shades are Tessera's. See the license note below. |
| Border | Original design. The community theme "Border" by Akifyss, https://github.com/Akifyss/obsidian-border, inspired the card layout. | MIT, Copyright (c) 2022 Akifyss | The repository exists and carries an MIT license. Tessera did not copy its CSS, whose selectors target another application. The layout (rounded cards with visible borders on a soft background, Inter font) follows its published screenshots; the color values are Tessera's own. |

### Contrast adjustments

Link and syntax colors that fell below 4.5:1 (links) or 3:1 (syntax) on their background were blended toward the text color until they passed. The adjusted values are Catppuccin Latte string, number, atom, regexp, property, type, attr, attrval, operator, special and link, plus the GitHub Dark Dimmed link (`#478be6` became `#4e8fe6`). Every other value is the published one.

### License note for Bearded Theme Arc

The Bearded Theme repository is licensed under GPL-3.0. Tessera keeps the five Arc themes and credits BeardedBear in the theme picker and in this file. The five `src/features/customize/themes/palettes/bearded-arc*.css` files are distributed under GPL-3.0, and their source ships with every build because they are plain CSS loaded as data. No other part of Tessera includes or links code from that repository. GPL-3.0 permits selling a product that contains GPL files, but it requires that those files stay under GPL-3.0 with their source available, and attribution alone does not meet it. Whether shipping the files inside a closed-source app makes the app a combined work is a legal question; get a lawyer's view or the author's written permission before a paid closed-source release. To drop the themes, remove the five `bearded-arc*` entries from `src/ui/themeCatalog.ts` and `src/features/customize/themes/builtin.ts` and delete the palette files.

## Fonts

All fonts are bundled as woff2 files from the `@fontsource-variable/*` npm packages (version in the table), which repackage the upstream fonts. License texts sit next to the files in `src/assets/fonts/`.

| Family | Package version | Upstream | License | Files |
| --- | --- | --- | --- | --- |
| Inter | `@fontsource-variable/inter` 5.3.0 | https://github.com/rsms/inter | SIL OFL 1.1, Copyright 2016 The Inter Project Authors | `inter-latin{,-ext}-wght-{normal,italic}.woff2`, `Inter-OFL.txt` |
| Source Serif 4 | `@fontsource-variable/source-serif-4` 5.3.1 | https://github.com/adobe-fonts/source-serif | SIL OFL 1.1, Copyright 2014 - 2023 Adobe, Reserved Font Name "Source" | `source-serif-4-latin{,-ext}-wght-{normal,italic}.woff2`, `SourceSerif4-OFL.txt` |
| Fira Code | `@fontsource-variable/fira-code` 5.3.0 | https://github.com/tonsky/FiraCode | SIL OFL 1.1, Copyright 2014-2020 The Fira Code Project Authors | `fira-code-latin{,-ext}-wght-normal.woff2`, `FiraCode-OFL.txt` |
| JetBrains Mono | `@fontsource-variable/jetbrains-mono` 5.3.0 | https://github.com/JetBrains/JetBrainsMono | SIL OFL 1.1, Copyright 2020 The JetBrains Mono Project Authors | `jetbrains-mono-latin{,-ext}-wght-{normal,italic}.woff2`, `JetBrainsMono-OFL.txt` |

The OFL allows bundling and redistribution with software as long as the fonts are not sold on their own and the copyright and license text stay with them. Tessera does not modify the fonts. The `@font-face` rules are in `src/styles/fonts/`.
