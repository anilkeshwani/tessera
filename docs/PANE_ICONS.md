# Pane icons

Pane registrations supply icons to the ribbon, sidebar tabs, overflow menus and mobile drawers. Related commands, file menus and empty states also use the registry in `src/ui/icons.ts`.

| Pane | Icon name | Shape |
| --- | --- | --- |
| File explorer | `files` | Lucide's two overlapping document sheets |
| Local graph | `local-graph` | Four surrounding nodes joined to a filled center by straight edges |
| Outline | `document-outline` | Four heading lines that shorten as they indent |
| File properties | `file-properties` | A folded sheet containing two key/value rows |
| All properties | `properties` | Three key/value rows without the sheet |

The global graph uses `waypoints`. Its hollow nodes distinguish it from the local graph's filled center. Branch icons belong to source control; Sync uses `refresh-cw`.

The custom glyphs use the shared `Icon` component, a 24 px grid and a 2 px stroke. They inherit `currentColor`, round caps and round joins. The SVG is hidden from assistive technology because the surrounding control supplies its accessible label. The icon registry caches the markup by name.

## Visual checks

`tests/e2e/pane_icons.spec.ts` renders candidates in the actual sidebar strips at 16, 18 and 24 px. It compares the custom heading and property glyphs with Lucide's `table-of-contents`, `file-sliders` and `info`. Screenshots cover the default theme, Editorial, Instrument and Mosaic in light and dark modes.

The web fixture supplies the source-control pane registration so ribbon comparisons include the desktop branch icon.

Each theme produces `*-candidates.png`, `*-workspace.png` and `*-ribbon-16.png` in the Playwright output directory. The functional test checks the palette, file menu, sidebar overflow and mobile drawers. The unit tests in `lazy_features_manifest.test.ts` check pane mappings, lazy registration parity and the source-control restriction on branch icons.
