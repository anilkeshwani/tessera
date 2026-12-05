# Databases

A database is a set of saved views over the properties of your notes. Tessera stores it in a `.base` file, or in a `base` code block inside a note, in the same YAML format that Obsidian Bases uses, so both apps open the same files. The UI calls it a database; command ids, the `.base` extension and the `base` code-block language keep the Bases names.

A database holds only configuration. The data stays in each note's frontmatter, and editing a cell rewrites the frontmatter of that one note through the app's file API.

## Creating and embedding

- "Databases: Create new database" (`bases:new`) creates `Untitled database.base` next to the active file, or in the folder for new notes when no file is open.
- "Databases: Insert database into note" (`bases:insert`) inserts a `base` code block at the cursor.
- `![[Projects.base]]` embeds the first view of a database in a note; `![[Projects.base#Open work]]` embeds the view named "Open work". Embeds use the same components in a compact frame, capped at about 460px of height, and the title links to the file.

## Views

Each database has one or more views, shown as tabs under the title. Click the active tab for its menu (rename, layout, duplicate, delete), double-click to rename in place and drag tabs to reorder them. The `+` after the tabs adds a view.

At normal pane widths, toolbar labels collapse to icons as views fill the strip. The strip keeps the active tab visible and puts additional views in the "More views" menu, which lists every view and checks the active one. The add button stays beside the tabs. Arrow keys move between views, including those in the menu; Home and End select the first and last views. Narrow panes use a menu with the current view's name, view options and an "Add a view" submenu.

| Layout | `type` in the file | What it shows |
|---|---|---|
| Table | `table` | One row per note and one column per property, with a calculations footer |
| Board | `kanban` | One lane per value of the group property; drag a card to another lane to change that property |
| Gallery | `cards` | Cards with an optional cover image |
| List | `list` | One line per note with its properties trailing on the right |

The toolbar holds Filter, Sort, Group, Properties, Search and New. In a narrow pane, the current view's name opens a view-switcher menu. Filter, Sort, Group and Properties move into the menu beside New. Search opens a field in a popover and narrows the visible rows without changing the file; it runs 120 ms after the last keystroke over the rows the view already has.

### Table

- Drag a header to reorder columns, drag its right edge to resize and double-click the edge to reset the width.
- Click a header for its menu: rename, change type, number format, edit formula, sort, filter, group by, wrap text, insert a property to the left or right and hide in this view.
- Click a cell to focus it. Double-click, press Enter or start typing to edit it.
- Click a page name, or the Peek button that shows when the pointer is over a row, to open the page in the side peek. Cmd-click (Ctrl-click on Windows and Linux) opens it in a new tab.
- A table without a name column shows a peek button at each row's leading edge. Formula links to the row's own file follow the same open rules as its name.
- The checkbox at the start of a row selects it. With rows selected, a bar at the bottom edits one property on all of them or deletes them.
- The footer shows one calculation per column; click it to choose. Grouped tables show the same calculations on each group header.
- The "New page" row creates a note with the values the view's filters imply, for example the folder and tags it filters on. If the new note still does not match, it opens in the side peek with a notice.

Rows and columns are virtualized: a table renders only the rows and columns in view, so 10,000 rows scroll at the display's frame rate.

### Opening pages

Every layout opens a page the same way: a click opens it in the side peek, Cmd-click (Ctrl-click on Windows and Linux) opens it in a new tab and Cmd-Option-click (Ctrl-Alt-click) opens it to the right. Right-click a row, card or list item, or press the context menu key or Shift-F10 on it, for a menu with all four actions: "Open in side peek", "Open as page", "Open in new tab" and "Open to the right". "Open as page" shows the note in the database's own tab; Back returns to the database.

### Side peek

The side peek shows one page beside the view: its title, its properties, which edit with the same editors as the table, and the rendered note. The row it shows is highlighted in the view, and a click on another row shows that page in the same peek.

Opening the peek scrolls the selected row or card into view beside it. When the note's first heading matches its title, a compact file path replaces the extra title above the properties. The note's heading stays in its body.

- In a database tab the peek sits inside the tab, to the right of the view, and the view narrows to make room. Once the tab is narrower than 720 px the peek fills the whole tab, so a narrow window shows either the view or the page and never two cramped columns. It never covers the tab strip or the sidebars.
- An embedded database opens its peek over the right part of the note that embeds it.
- The bar at the top holds "Open as page", "Open in new tab" and "Close side peek". Escape also closes it when focus is in the peek or the view, and focus returns to the table, card or list row that opened it.
- While the peek is open, the right sidebar panes (backlinks, outgoing links, outline, footnotes and file properties) describe the peeked note; they return to the database when the peek closes. An outline or footnote click on the peeked note opens it in a new tab, so the database stays where it is.
- The peek belongs to its tab: switch to another tab and back and it is still open. Opening another file in that tab closes it.

### Gallery

The cover of each card comes from the property chosen under Properties, then "Card cover". Without one, a card uses the first image the note embeds from the vault. Covers load lazily and only from vault files or `https` addresses that the app's request rules allow. Properties also sets the card size (small, medium or large) and whether the image fills the cover or shows whole.

A card without an image has a short cover with a muted file icon. A gallery with no cover property or embedded images omits covers.

### Board

A board needs a group property. Suggestions prefer select, tags and checkbox properties with shared values. A suggestion has at most 30 distinct values and no more than half as many distinct values as rows. Other properties are available in the Group menu.

Lanes come from the values in the notes, plus empty lanes for values that have a stored color. The board renders lanes near the horizontal viewport. Focus the board and use Left, Right, Home or End to reach other groups. Dragging a card to another lane writes the lane's value to the note; for `file.folder` it moves the file. Formula, list and tag groups cannot be changed by dragging. Each lane shows 50 cards and loads more on request.

### Undo cell edits

Cmd-Z (Ctrl-Z on Windows and Linux) undoes a saved property edit while focus is in the database or its side peek. Cmd-Shift-Z or Ctrl-Shift-Z redoes it. The menu beside New also offers both actions. A paste, range clear or bulk property edit is one undo step. While a text field has focus, its own text undo applies.

History belongs to the open database view session and retains up to 100 operations within an 8 MiB text budget. Undo restores the previous frontmatter spacing, comments and line endings. It refuses to overwrite a note that changed afterward or disappeared. Open notes retain their unsaved edits. File renames and moves are outside this property history.

## Keyboard

| Keys | Action |
|---|---|
| Arrow keys | Move the focused cell |
| Cmd or Ctrl with an arrow key | Jump to the first or last row or column |
| Shift with an arrow key | Extend the selected range |
| Tab and Shift-Tab | Move right and left |
| Enter | Edit the focused cell; in an editor, save and move down |
| Escape | Cancel the edit, then clear the range or row selection, then close the side peek |
| Any character | Start editing with that character |
| Space | Toggle a checkbox cell |
| Shift-Space or Shift-Enter | Open the row in the side peek |
| Cmd-Enter or Ctrl-Enter | Open the row in a new tab |
| Cmd-Option-Enter or Ctrl-Alt-Enter | Open the row to the right |
| Shift-F10 or the context menu key | Show the row's open menu |
| Delete or Backspace | Clear the focused cell or range |
| Cmd-C and Cmd-V | Copy the range as tab-separated text; paste tab-separated text into a range |

Popovers move through their items with the arrow keys, cycle focus with Tab and close with Escape, innermost first.

## Property types

Note properties take their type from the shared property type store, the same one the properties editor in a note writes, so a type change in a database applies across the vault. Two display types are per view instead, because they store plain text: Select (a single colored chip) and URL (a link). Columns named status, state, stage, priority, category, kind, type, level or phase show as Select until another type is chosen.

| Type | Stored as | Editor |
|---|---|---|
| Text | string | In place |
| Number | number | In place; accepts `1,250` and `$3.50`. Number formats: plain, with commas, two decimals, percent and currency |
| Checkbox | boolean | Click or Space |
| Date, Date and time | `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm` | Date picker with a text field, month grid, time field, Today and Clear |
| Select | string | Option picker: search, create an option, pick a color |
| Multi-select, Tags | list | Option picker with several values |
| URL | string | In place; only `http` and `https` links open |
| Formula | not stored | Read-only; edit the formula from the header menu or Properties |
| File properties (`file.name`, `file.mtime` and others) | not stored | Read-only, except the name, which renames the file |

Option colors come from nine named colors (gray, brown, orange, yellow, green, blue, purple, pink and red) defined in `tokens.css` as `--chip-<color>-bg` and `--chip-<color>-text`, so every theme sets them. A value without a stored color gets one derived from its text, so the same value has the same color in every database.

## Nested properties

Columns, filters, sorts, groups and formulas reach into nested YAML with a dot path. `note.author.name` reads `name` inside the `author` mapping, and `note.steps.0.title` reads the first list item. A key that contains a dot or a backslash escapes it with a backslash in a property path: `note.release.v1\.2` reads the key `v1.2` inside the `release` mapping. A literal top-level key wins over a nested path with the same spelling, so a note with an `a.b` key and an `a: {b: ...}` mapping shows the `a.b` value.

The property picker lists nested paths indented under their top-level property, and a search shows the full path. Nested columns take their type from the path's own entry in the property type store, then from the values in the vault. A cell edit writes only that value's line in the note, and a path that does not exist yet creates the mappings it needs.

## Filters, sorts and groups

Active filters and sorts show as pills under the tabs. Click a pill to edit it in a popover. Filters that apply to every view (the top-level `filters` key) show with a dashed outline; the rest belong to the current view. An expression that does not parse, or that fails at run time, marks its pill in red and shows the error in the pill and in the editor.

The filter editor offers a property, an operator and a value for common conditions, and switches to a raw expression with the `<>` button. Expressions use the Bases expression language, for example `effort > 4 && status != "Done"` or `file.inFolder("Projects")`.

Sorts apply in order; drag them in the sort panel to change the order. Grouping takes one property and a direction. Click a group header to collapse it; the collapsed state is saved with the view.

## Calculations

| Calculation | Applies to | Stored as |
|---|---|---|
| Count all | every column | custom summary `Count: values.length` |
| Count values, Count unique, Count empty | every column | built-in `Filled`, `Unique`, `Empty` |
| Sum, Average, Median | numbers and formulas | built-in |
| Min, Max, Range | numbers, formulas and dates | built-in |
| Earliest, Latest | dates | built-in |
| Checked, Unchecked | checkboxes | built-in |
| Percent checked | checkboxes | custom summary; a row without the property counts as unchecked |

The view's `summaries` map names the calculation per column. Custom ones also add their formula to the top-level `summaries` map once, so other apps that read the format compute the same value.

## File format

Tessera reads and writes the Bases format without changes. A save patches the previous text: comments, key order and keys Tessera does not know stay as they were, at the top level and inside each view.

Options that only Tessera reads live under a `tessera` key in each view:

| Key | Value | Meaning |
|---|---|---|
| `columnTypes` | map of column id to `select`, `url` or `text` | Display type for text properties in this view |
| `wrap` | list of column ids | Columns whose cells wrap |
| `numberFormat` | map of column id to `plain`, `commas`, `decimal2`, `percent` or `currency` | Number display |
| `optionColors` | map of column id to a map of value to color | Chip colors chosen by hand; written to every view |
| `collapsed` | list of group labels | Groups shown collapsed |

Keys Tessera shares with Obsidian stay on the view itself: `order`, `sort`, `filters`, `groupBy`, `summaries`, `columnSize` (map of column id to width in pixels), `rowHeight`, `cardSize` (pixels), `image`, `imageFit` and `markers`.

```yaml
filters:
  and:
    - file.inFolder("Projects")
    - file.ext == "md"
formulas:
  points: "effort * 10"
views:
  - type: table
    name: All projects
    order:
      - file.name
      - status
      - effort
      - formula.points
    columnSize:
      status: 160
    summaries:
      effort: Sum
    tessera:
      columnTypes:
        status: select
      optionColors:
        status:
          Blocked: red
  - type: kanban
    name: Board
    groupBy:
      property: status
      direction: ASC
```

## Limits and safety

- The expression engine's existing limits apply to every view and embed.
- HTML from formulas passes through DOMPurify before it renders, and links open only when `isSafeExternalUrl` accepts them.
- Typing in the search field or an editor does no work proportional to the vault size: search filters the rows the view already has, and an edit writes one note.
