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

Choose a theme under Settings, Themes. Hovering a theme previews it, and "Use" keeps it. The choice is stored in `settings.appearance.themeName`.

| Source | Location | Stored name | Label in the picker |
| --- | --- | --- | --- |
| Built-in | In the app | `builtin:paper`, `builtin:contrast`, `builtin:dusk` | Built-in |
| Vault | `.tessera/themes/<name>/theme.css` or `.tessera/themes/<name>.css` | `<name>` | Vault theme |
| Obsidian config | `.obsidian/themes/<name>/theme.css` | `obsidian:<name>` | From Obsidian config |

Tessera never writes to `.obsidian/`. An optional `manifest.json` next to `theme.css` supplies `name`, `version` and `author` for the picker:

```json
{ "name": "Ocean", "version": "1.0.0", "author": "Ada" }
```

Tessera re-reads theme files when the window regains focus and on the command "Themes: reload themes". Vault change events do not fire for dot folders, so edits to `.tessera/` appear after one of those two. "Themes: open themes folder" opens the folder on desktop.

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
- Set the chrome tokens (`--chrome-bg`, `--tile-border`, `--tab-active-bg`) together with the surfaces. The stock schemes give them literal colors, so changing `--bg-secondary` alone does not recolor the sidebar.
- Keep text at 4.5:1 contrast against the surface it sits on. The built-in themes are tested for this in both schemes, against every accent hue.
- `--text-accent` should derive from the user's accent hue, as in `hsl(var(--accent-h) 60% 25%)`, so the accent setting still tints links.
- Do not load remote resources. Themes and snippets cannot: see "Remote resources" below.

### Variables set inline by the appearance settings

Settings, Appearance writes these onto `<html>` as inline styles, which a stylesheet cannot override: `--accent-h`, `--accent-s`, `--accent-l`, `--font-size-text`, and `--font-interface`, `--font-text` and `--font-mono` when the matching font field is filled in. Use the settings for those. Themes can still set `--accent` itself, and the font variables when the font fields are empty.

## Remote resources

Themes and snippets cannot load remote resources, because a vault can come from someone else. Tessera parses each stylesheet with the browser's CSS parser, removes what could trigger a fetch, and applies the serialized result. It removes:

- every `@import` and `@namespace` rule, however it is written (escapes and comments inside the rule do not help);
- every declaration whose value contains `url()`, `image-set()`, `src()`, `image()`, `cross-fade()` or `element()`. The one exception is a plain `url()` holding a `data:` URL. A value that mixes a backslash escape with a function call is removed too. This applies inside `@font-face`, `@media`, `@supports`, `@layer`, `@container` and `@keyframes`.

`data:` URLs for images and fonts work, so embed small assets that way. A notice names the theme or snippet and how many references were removed. If the browser cannot parse stylesheets this way, Tessera applies nothing and says so.

## Tokens

Defaults are in `src/styles/tokens.css` and `src/styles/base.css`.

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
| `--chrome-bg` | Window background behind the tiles (ribbon, tab strip, status bar) |
| `--tile-bg` | Background of the tiles that hold views. Defaults to `--bg-primary` |
| `--tile-border` | Outline of those tiles |
| `--tab-active-bg` | Fill of the active tab |
| `--row-hover`, `--row-selected`, `--row-active` | List rows (explorer, search results) |
| `--code-bg` | Inline code and code block background |
| `--shadow-s`, `--shadow-m`, `--shadow-l` | Elevation shadows |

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
| `--focus-ring` | Box shadow for keyboard focus |

### Extended colors

`--color-red`, `--color-orange`, `--color-yellow`, `--color-green`, `--color-cyan`, `--color-blue`, `--color-purple`, `--color-pink`. Callouts, tags and the graph use them.

### Type, shape and spacing

| Token | Default |
| --- | --- |
| `--font-interface`, `--font-text`, `--font-mono` | System stacks |
| `--font-size-text` | `16px`, set by the font size setting |
| `--font-size-ui`, `--font-size-ui-small`, `--font-size-ui-large` | `13px`, `12px`, `15px` |
| `--line-height-text` | `1.6` |
| `--line-width` | `44rem`, the readable line length |
| `--radius-s`, `--radius-m`, `--radius-l` | `4px`, `8px`, `12px` |
| `--space-1` to `--space-4`, `--space-6` | `4px`, `8px`, `12px`, `16px`, `24px` |
| `--ribbon-width`, `--tab-height`, `--status-height`, `--row-height`, `--header-height` | Layout sizes |
| `--ease`, `--duration-fast`, `--duration` | Motion |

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
