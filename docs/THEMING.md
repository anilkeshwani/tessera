# Theming

Tessera styles itself with CSS custom properties (variables). A theme overrides those variables, a snippet adds rules on top, and a note can add its own classes. Everything is plain CSS in files you can edit in any text editor.

## Layers

Later layers win over earlier ones.

1. Base styles in `src/styles/*.css`, with the tokens in `tokens.css`.
2. The compatibility layer, which defines Obsidian-style variable names as aliases of Tessera tokens (see below).
3. One theme, written into `<style id="tessera-theme">`.
4. CSS snippets, one `<style data-snippet="name">` each, in alphabetical order after the theme.
5. `cssclasses` classes on a note, which you target from a theme or snippet.

The theme and snippet elements sit in a container at the end of `<body>`, so they follow every other stylesheet, including those that load lazily when you first open a note or a pane.

## Themes

Choose a theme under Settings > Appearance > Theme. Hover over a theme to preview it and click to keep it. Mosaic is the default. The choice is stored in `appearance.themeName`, where an empty string selects Vanilla.

| Source | Location | Stored name | Label in the picker |
| --- | --- | --- | --- |
| Built-in | In the app | `builtin:<id>`, listed under "Built-in themes" below | Built-in |
| Vault | `.tessera/themes/<name>/theme.css` or `.tessera/themes/<name>.css` | `<name>` | Vault theme |
| Obsidian config | `.obsidian/themes/<name>/theme.css` | `obsidian:<name>` | From Obsidian config |

Tessera never writes to `.obsidian/`. An optional `manifest.json` next to `theme.css` supplies `name`, `version` and `author` for the picker:

```json
{ "name": "Ocean", "version": "1.0.0", "author": "Ada" }
```

Tessera re-reads theme files when the window regains focus and on the command "Themes: reload themes". Vault change events do not fire for dot folders, so edits to `.tessera/` appear after one of those two. "Themes: open themes folder" opens the folder on desktop.

### Built-in themes

Each theme is a small token file that sets the variables in `tokens.css` for the schemes it defines. The picker shows a preview swatch per theme (one mini window per scheme). Hovering applies the theme without saving it. A theme loads when first shown, so unused themes cost nothing at startup. Sources and licenses are in `docs/THIRD_PARTY_THEMES_AND_FONTS.md`.

| Id | Name | Schemes |
| --- | --- | --- |
| `paper`, `contrast`, `dusk` | Warm paper, High contrast, Soft dusk | light and dark |
| `flexoki` | Flexoki | light and dark |
| `github` | GitHub | light and dark |
| `github-dark-dimmed` | GitHub Dark Dimmed | dark only |
| `bearded-arc`, `bearded-arc-eolstorm`, `bearded-arc-blueberry`, `bearded-arc-eggplant`, `bearded-arc-reversed` | Bearded Arc and four variants | dark only |
| `catppuccin` | Catppuccin: Latte in light, Mocha in dark | light and dark |
| `catppuccin-frappe`, `catppuccin-macchiato` | Catppuccin Frappé, Macchiato | dark only |
| `border` | Border: rounded cards with visible borders, Inter font | light and dark |

A theme that defines both schemes follows the base color scheme setting. A dark-only theme forces dark, also while hovered, and the base color scheme control is disabled while it is selected.

### Writing a theme

Override the token variables for each color scheme. The root element carries `.theme-light` or `.theme-dark`, and the same class is mirrored onto `<body>`, so both `.theme-dark` and `body.theme-dark` selectors match.

```css
.theme-light {
  --bg-primary: #fbf6ec;
  --text-normal: #3a3128;
}
.theme-dark {
  --bg-primary: #211c16;
  --text-normal: #e8dfcf;
}
```

Rules for a theme:

- Override variables first and add selectors only where a variable does not exist.
- Set the chrome tokens (`--chrome-bg`, `--tile-border`, `--tab-active-bg`) together with the surfaces. The stock schemes give them literal colors in `tokens.css`, so changing `--bg-secondary` alone does not recolor the window background.
- Shape the layout with tokens. Sidebars and tab groups are cards on the chrome by default; `--sidebar-bg: transparent; --sidebar-border: transparent; --sidebar-radius: 0;` lays the sidebars flat on the chrome instead, and `--grout` and `--tile-radius` set the gap between cards and their corners.
- Override the base names (`--radius-s`, `--radius-m`, `--radius-l`, `--grout`, `--chrome-bg`, `--shadow-m`). Derived tokens such as `--radius-row`, `--elevation-2` and `--popover-radius` follow them.
- Keep text at 4.5:1 contrast against the surface it sits on. The built-in themes are tested for this in both schemes, against every accent hue.
- `--text-accent` should follow the user's accent: either derive it from the hue, as in `hsl(var(--accent-h) 60% 25%)`, or write `var(--accent-link, #hex)` so an explicit accent tints links and the theme's color applies otherwise.
- Do not load remote resources. Themes and snippets cannot: see "Remote resources" below.

### Accent and fonts: theme default, user override

A theme supplies its own accent and fonts by setting `--accent`, `--accent-hover`, `--accent-soft`, `--on-accent`, `--font-interface`, `--font-text` and `--font-mono`. Settings, Appearance writes these onto `<html>` and `<body>` as inline styles only when the user made a choice, and an inline value wins over any theme:

- Accent: `settings.appearance.accent` is `""` by default, which means the theme decides. A hex value sets `--accent-h`, `--accent-s`, `--accent-l`, `--accent`, `--accent-hover`, `--accent-soft`, `--accent-link` and `--on-accent`. The former default `#6c5ce7` also counts as unset, so existing settings files follow themes.
- Fonts: `interfaceFont`, `textFont` and `monoFont` are empty by default, which leaves the variable to the theme (and then to the system stack). A value sets the variable to `<value>, <system stack>`.
- `--font-size-text` is always set from the font size setting.

Theme files write the link color as `--text-accent: var(--accent-link, #hex)`, so an explicit accent still tints links while the theme's own link color applies otherwise.

The theme classes are mirrored onto `<body>`, so `.theme-dark { --accent: ... }` also matches `<body>`. That is why user choices are set on both elements.

## Syntax colors

Code in fenced blocks (live preview, source mode and reading view) takes its colors from these tokens, which default to the extended colors: `--syntax-keyword`, `--syntax-string`, `--syntax-number`, `--syntax-atom`, `--syntax-regexp`, `--syntax-comment`, `--syntax-function`, `--syntax-property`, `--syntax-type`, `--syntax-tag`, `--syntax-attr`, `--syntax-attrval`, `--syntax-variable`, `--syntax-operator` and `--syntax-special`. `--on-error` and `--toggle-knob` set the text on destructive buttons and the toggle and slider knob.

## Fonts

Settings, Appearance offers bundled fonts for the interface, text and monospace roles, plus a custom font-family list. The default for every role is "System default".

| Family | Roles | Notes |
| --- | --- | --- |
| Inter | interface, text | Variable weight 100 to 900, upright and italic |
| Source Serif 4 | text | Variable weight 200 to 900, upright and italic |
| Fira Code | monospace | Variable weight 300 to 700, programming ligatures |
| JetBrains Mono | monospace | Variable weight 100 to 800, upright and italic, ligatures |

The files are woff2 under `src/assets/fonts/` with their SIL Open Font License texts, latin and latin-ext subsets. Each family has a stylesheet in `src/styles/fonts/` that the app imports when the family is first selected (or a theme asks for it), and the browser fetches a font file only when text in that family renders. Nothing is requested from the network, and the Electron policy allows `font-src 'self'`. The "Font ligatures" setting (`appearance.monoLigatures`, on by default) turns programming ligatures off in code when cleared.

## Remote resources

Themes and snippets cannot load remote resources, because a vault can come from someone else. Tessera parses each stylesheet with the browser's CSS parser, removes what could trigger a fetch, and applies the serialized result. It removes:

- every `@import` and `@namespace` rule, however it is written (escapes and comments inside the rule do not help);
- every declaration whose value contains `url()`, `image-set()`, `src()`, `image()`, `cross-fade()` or `element()`. The one exception is a plain `url()` holding a `data:` URL. A value that mixes a backslash escape with a function call is removed too. This applies inside `@font-face`, `@media`, `@supports`, `@layer`, `@container` and `@keyframes`.

`data:` URLs for images and fonts work, so embed small assets that way. A notice names the theme or snippet and how many references were removed. If the browser cannot parse stylesheets this way, Tessera applies nothing and says so.

## Tokens

Every default is in `src/styles/tokens.css`: scheme-independent scales first, then the light and dark color blocks.

### Surfaces and borders

| Token | Use |
| --- | --- |
| `--bg-primary` | Note area and inputs |
| `--bg-secondary` | Sidebars and panels |
| `--bg-tertiary` | Buttons, table headers, code blocks |
| `--bg-elevated` | Menus, dialogs, popovers |
| `--bg-hover` | Hover fill |
| `--bg-active` | Pressed or selected fill |
| `--bg-overlay` | Dimmed backdrop behind dialogs |
| `--border` | Dividers and outlines |
| `--border-strong` | Emphasized borders and input outlines |
| `--chrome-bg` | Window background behind the cards (ribbon, status bar, the gaps between cards) |
| `--tile-bg` | Background of the cards that hold views. Defaults to `--bg-primary` |
| `--tile-border` | Outline of those cards |
| `--sidebar-bg`, `--sidebar-border` | Sidebar cards. Default to `--tile-bg` and `--tile-border` |
| `--tabstrip-bg` | Header band of every card: the tab strip and the sidebar header. A light mix of `--chrome-bg` into `--tile-bg` |
| `--divider` | Hairline under the header bands and between resting tabs. Defaults to `--tile-border` |
| `--tab-active-bg` | Fill of the active tab |
| `--row-hover`, `--row-selected`, `--row-active` | List rows (explorer, search results). Selected is the accent at 12% (light) or 20% (dark); active at 18% or 26% |
| `--code-bg` | Inline code and code block background |
| `--shadow-s`, `--shadow-m`, `--shadow-l` | Shadows per scheme |
| `--elevation-1`, `--elevation-2`, `--elevation-3` | Raised controls (active tab, buttons), floating layers (menus, popovers, notices, tooltips), modals. Default to the three shadows |
| `--popover-bg`, `--popover-border`, `--popover-radius`, `--popover-padding`, `--popover-shadow` | The shared spec for menus, popovers, notices and toolbars that float over content |
| `--modal-radius`, `--modal-padding`, `--modal-shadow` | Dialogs, the command palette and the quick switcher |
| `--tooltip-bg`, `--tooltip-text`, `--tooltip-border` | Tooltips: inverted in light, elevated in dark |
| `--scrollbar-thumb`, `--scrollbar-thumb-hover`, `--scrollbar-size` | Scrollbars, which show while the pointer is over the scroller |

### Text and accent

| Token | Use |
| --- | --- |
| `--text-normal` | Body text |
| `--text-muted` | Secondary text and icons |
| `--text-faint` | Placeholders and disabled labels |
| `--text-accent` | Links and the active item's text |
| `--text-error`, `--text-success`, `--text-warning` | Status text |
| `--text-selection` | Selected text background |
| `--text-highlight` | Background of `==highlighted==` text |
| `--accent`, `--accent-hover`, `--accent-soft` | Buttons, toggles and focus. Built from `--accent-h`, `--accent-s`, `--accent-l` |
| `--on-accent` | Text on an accent fill |
| `--focus-ring`, `--focus-ring-inset` | Box shadow for keyboard focus, outside or inside the element |

### Extended colors

`--color-red`, `--color-orange`, `--color-yellow`, `--color-green`, `--color-cyan`, `--color-blue`, `--color-purple`, `--color-pink`. Callouts, tags and the graph use them.

### Type

| Token | Default |
| --- | --- |
| `--font-interface`, `--font-text`, `--font-mono` | System stacks |
| `--font-size-text` | `16px`, set by the font size setting |
| `--font-size-ui-xs` | `11px`, badges and key hints only |
| `--font-size-ui-small` | `12px`, secondary text and section headers |
| `--font-size-ui` | `13px`, interface body text |
| `--font-size-ui-large` | `15px`, dialog titles |
| `--font-size-title` | `20px`, page titles in settings and the start screen |
| `--font-weight-normal`, `--font-weight-medium`, `--font-weight-strong`, `--font-weight-bold` | `400`, `500`, `600`, `700` |
| `--line-height-tight`, `--line-height-ui`, `--line-height-text` | `1.25`, `1.4`, `1.6` |
| `--line-width` | `40rem`, the readable line length |
| `--section-header-size`, `--section-header-weight`, `--section-header-transform`, `--section-header-tracking`, `--section-header-color` | Section headers in sidebars, menus and settings: `12px`, `600`, `none`, `0`, `--text-muted` |

### Shape and spacing

| Token | Default |
| --- | --- |
| `--space-0-5`, `--space-1`, `--space-1-5`, `--space-2`, `--space-3`, `--space-4`, `--space-5`, `--space-6`, `--space-8`, `--space-10`, `--space-12` | `2px`, `4px`, `6px`, `8px`, `12px`, `16px`, `20px`, `24px`, `32px`, `40px`, `48px` |
| `--radius-xs`, `--radius-s`, `--radius-m`, `--radius-l` | `2px` (small marks), `4px` (chips, inputs), `8px` (cards, menus), `12px` (modals) |
| `--radius-row` | Halfway between `--radius-s` and `--radius-m` (`6px` by default): rows, tabs, menu items, buttons |
| `--radius-pill` | `999px` |
| `--border-width`, `--border-width-strong`, `--focus-ring-width` | `1px`, `1.5px`, `2px` |
| `--icon-size-xs`, `--icon-size-s`, `--icon-size-m`, `--icon-size-l` | `12px`, `14px`, `16px`, `20px` |
| `--icon-stroke`, `--icon-stroke-s` | `1.5` for icons of 16 px and up, `1.75` below. Icons with an explicit stroke keep it |
| `--hit-target-s`, `--hit-target`, `--hit-target-l` | `24px`, `28px`, `32px` |
| `--control-height`, `--control-height-s` | `30px`, `24px`: buttons, inputs and selects |

### Layout

The ribbon's size and spacing are fixed, so it looks the same in every theme; `--ribbon-icon`, `--ribbon-icon-active`, `--ribbon-indicator`, `--ribbon-badge-bg` and `--ribbon-badge-text` recolor it (see [SKINS.md](SKINS.md#ribbon)).

| Token | Default |
| --- | --- |
| `--tab-height`, `--chrome-header-height` | `38px`: the tab strip and every sidebar header share this height, so their hairlines line up |
| `--header-height` | `40px`, the view header with the breadcrumb |
| `--status-height` | `24px` |
| `--row-height` | `28px` |
| `--grout` | `6px`, the gap between cards |
| `--tile-radius`, `--sidebar-radius` | `--radius-m`; the sidebar follows the tile |
| `--titlebar-inset`, `--sidebar-pad`, `--drawer-width`, `--keyboard-inset`, `--mobile-toolbar-height`, `--mobile-topbar-height`, `--mobile-navbar-height` | Phone and window insets |

### Layers and motion

| Token | Default |
| --- | --- |
| `--z-raised`, `--z-sticky`, `--z-pane-overlay` | `1`, `10`, `20`: inside a view |
| `--z-popover`, `--z-modal`, `--z-menu`, `--z-notice`, `--z-tooltip`, `--z-fullscreen` | `50`, `60`, `65`, `70`, `80`, `90`. Menus sit above modals because dialogs open menus |
| `--duration-fast`, `--duration` | `120ms` for hover, press and small reveals; `200ms` for panels and dialogs. Both are `0ms` under `prefers-reduced-motion` |
| `--duration-flash` | `1.2s`, the highlight on a heading you jump to |
| `--ease`, `--ease-in`, `--ease-in-out` | Easing curves; `--ease` is the default for every transition |

## Stable class names

These class names are stable and safe to target. Prefixes: `ws-` workspace shell, `fx-` file explorer, `md-` rendered Markdown, `cm-` CodeMirror's own, `cz-` customize settings, `plug-` plugin-provided DOM.

| Selector | Element |
| --- | --- |
| `html.theme-light`, `html.theme-dark` | Color scheme (also on `body`) |
| `body.is-mobile` | Phone layout |
| `body.is-electron`, `body.is-capacitor`, `body.is-apple`, `body.is-touch` | Platform |
| `html.readable-line-length`, `.hide-inline-title`, `.hide-ribbon`, `.hide-status-bar`, `.hide-view-header` | Appearance toggles |
| `.ws-root` | The whole workspace |
| `.ws-ribbon`, `.ws-sidebar`, `.ws-status` | Ribbon, sidebars, status bar |
| `.ws-group`, `.ws-tab`, `.ws-leaf-content` | Tab groups, tabs, the area inside a tab |
| `.md-view` | Container of a Markdown note. `data-mode` is `live`, `source` or `reading` |
| `.md-rendered`, `.md-section`, `.md-reading` | Rendered Markdown and its sections |
| `.md-heading`, `.md-code-block`, `.md-code-lang` | Headings and code blocks |
| `.callout`, `.callout[data-callout-type="note"]` | Callouts, with the type in `data-callout-type` |
| `.cm-editor`, `.cm-content`, `.cm-line` | Editing surface |
| `.fx-row`, `.fx-tree` | File explorer |
| `.modal`, `.modal-layer`, `.menu`, `.notice` | Dialogs, menus, toasts |
| `.setting-row`, `.btn`, `.toggle`, `.text-input` | Settings and form controls |

Class names that are not listed can change between versions.

## CSS snippets

Snippets are `.css` files. Turn them on under Settings, CSS snippets.

| Source | Location | Stored name |
| --- | --- | --- |
| Vault | `.tessera/snippets/<name>.css` | `<name>` |
| Obsidian config (read-only) | `.obsidian/snippets/<name>.css` | `obsidian:<name>` |

The enabled names are in `settings.appearance.snippets`. "New snippet" creates a file with a commented template and enables it. Enabled snippets load in alphabetical order, Tessera ones first. They reload when the window regains focus and on "CSS snippets: reload snippets". Snippet changes follow the same `@import` rule as themes.

## Per-note classes

The `cssclasses` property of a note adds classes to that note's view container (`.md-view`), so you can restyle one note or one kind of note:

```yaml
---
cssclasses: [wide, cards]
---
```

```css
.wide { --line-width: 70rem; }
.cards .md-section { padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-m); }
```

## Obsidian compatibility layer

Community themes and snippets often use Obsidian's variable names. Tessera maps the common ones so these stylesheets work at least partly. The mapping has two directions.

**Forward.** The compatibility layer defines each Obsidian name on `:root` as an alias of a Tessera token. A snippet that reads `var(--background-primary)` follows the active Tessera theme.

**Reverse.** When a theme or snippet declares an Obsidian name, Tessera appends a rule to that stylesheet that points the matching Tessera token at it. A theme that sets `--background-primary: #111` therefore recolors Tessera's surfaces. The bridge rule only mentions names the stylesheet declares, because defining both directions unconditionally would make the two variables reference each other and both become invalid. The rule sits on `body.theme-light, body.theme-dark`.

| Obsidian name | Tessera token | Reverse |
| --- | --- | --- |
| `--background-primary` | `--bg-primary`, `--tile-bg` | yes |
| `--background-primary-alt`, `--background-secondary` | `--bg-secondary` (the latter also `--chrome-bg`) | yes |
| `--background-secondary-alt` | `--bg-tertiary` | yes |
| `--background-modifier-hover` | `--bg-hover` | yes |
| `--background-modifier-active-hover` | `--bg-active` | yes |
| `--background-modifier-border` | `--border`, `--tile-border` | yes |
| `--background-modifier-border-hover` | `--border-strong` | yes |
| `--background-modifier-cover` | `--bg-overlay` | yes |
| `--background-modifier-border-focus`, `--background-modifier-form-field`, `--background-modifier-message` | `--accent`, `--bg-primary`, `--bg-elevated` | forward only |
| `--interactive-normal`, `--interactive-hover` | `--bg-tertiary`, `--bg-active` | forward only |
| `--interactive-accent`, `--color-accent` | `--accent` | yes |
| `--interactive-accent-hover`, `--color-accent-1` | `--accent-hover` | yes |
| `--text-normal`, `--text-muted`, `--text-faint`, `--text-accent`, `--text-error`, `--text-success`, `--text-warning`, `--text-selection` | Same names | shared |
| `--text-on-accent` | `--on-accent` | yes |
| `--text-highlight-bg` | `--text-highlight` | yes |
| `--code-background` | `--code-bg` | yes |
| `--link-color` | `--text-accent` | yes |
| `--font-text-size` | `--font-size-text` | forward only (set inline) |
| `--font-ui-smaller`, `--font-ui-small`, `--font-ui-medium` | `--font-size-ui-small`, `--font-size-ui`, `--font-size-ui-large` | yes |
| `--font-text-theme`, `--font-interface-theme`, `--font-monospace-theme` | `--font-text`, `--font-interface`, `--font-mono` | forward only |
| `--font-monospace` | `--font-mono` | yes |
| `--line-height-normal` | `--line-height-text` | yes |
| `--file-line-width` | `--line-width` | yes |
| `--color-red` to `--color-pink` | Same names | shared |
| `--radius-s`, `--radius-m`, `--radius-l` | Same names | shared |
| `--color-base-00` to `--color-base-100` | Neutral ramp built from the surface and text tokens | yes, for the steps listed below |
| `--size-4-1` to `--size-4-18`, `--size-2-1` to `--size-2-3` | Fixed 4px and 2px multiples | no |
| `--radius-xl`, `--border-width`, `--font-ui-large`, `--line-height-tight`, `--bold-weight` | Fixed values | no |

The base ramp maps to Tessera tokens as follows. Steps that are not listed (05, 25, 35, 60) are blends of their neighbors and only map forward.

| Step | Token |
| --- | --- |
| `--color-base-00` | `--bg-primary` |
| `--color-base-10` | `--bg-secondary` |
| `--color-base-20` | `--bg-tertiary` |
| `--color-base-30` | `--border` |
| `--color-base-40` | `--border-strong` |
| `--color-base-50` | `--text-faint` |
| `--color-base-70` | `--text-muted` |
| `--color-base-100` | `--text-normal` |

Limits of the layer:

- It maps variable names only. Selectors written for Obsidian's markup (`.markdown-preview-view`, `.workspace-leaf` and so on) match nothing in Tessera.
- Obsidian variables that Tessera has no equivalent for, such as per-heading and per-component families, have no effect.
- Inline-set variables (see above) take only the forward direction.
