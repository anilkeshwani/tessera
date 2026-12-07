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
| Board | `kanban` | Cards in lanes, one lane per value of the group property |
| Calendar | `calendar` | Notes on a month grid, week or day timeline, or agenda |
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

A click opens a page in the side peek. In a table, calendar, gallery or list, Cmd-click (Ctrl-click on Windows and Linux) opens the page in a new tab. On a board, that shortcut selects a card. Cmd-Option-click (Ctrl-Alt-click) opens the page to the right in every layout. Right-click an entry or press Shift-F10 for the page menu. "Open as page" shows the note in the database's own tab. Back returns to the database.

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

Open the Board tab or change a view's layout to Board. Lanes come from the group values in the saved view, plus values added with **Add lane** or stored with a color. The **None** lane holds notes with no value. Lane headers show the card count and any calculations set for the view.

- Drag a card above or below another card to place it there. On a touch screen, drag the handle in the card title. The lane scrolls at its top and bottom edges and the board scrolls at its side edges. Press Escape to cancel.
- Cmd-click (Ctrl-click on Windows and Linux) selects individual cards. Shift-click selects a range. Drag a selected card to move the selection together in board order. On touch screens, use the selection buttons beside the titles.
- Moving across lanes writes the target value to each note. A board grouped by folder moves the files. Formula, list and tag groups allow reordering within a lane in Manual mode.
- **Board options** sets **Manual** order or **View sort**. Manual order starts with the view's sort. Cards follow the view sort where no move sets their position. View sort allows moves between lanes and puts the moved cards where the saved sort places them. The menu also sets the card size to comfortable or compact.
- Drag the lane grip or use **Move lane left** and **Move lane right** in the lane menu. Click the lane title to collapse it to a strip that still accepts drops. Use the lane menu to hide a lane and **Board options** to show it again.
- Use **Add lane** at the end of the board to add a text or select value. A lane's **New** button creates a note with the lane's value and applies the database template. **Rename lane** previews how many notes in the saved view change and applies the rename in one operation.
- Set a **Work-in-progress limit** from the lane menu. The lane header marks an exceeded limit. The limit includes cards hidden by a quick filter.
- **Quick filter** matches words in the card title and text in up to two chosen properties. These temporary filters leave the saved view and its calculations intact. Clear them with the button beside **Quick filter**.
- Cards use the configured display title and cover property. A card with an empty cover property uses the space for its title and fields. Use the edit button next to a field to open the table's property editor. Click the title to open the side peek.

The board groups cards into one set of lanes. Swimlanes are not available.

Press **Space** on a focused card to pick it up. Use **Up** and **Down** to choose a position in Manual mode, **Left** and **Right** to change lanes, **Enter** to drop and **Escape** to cancel. The board announces the target lane and position. **Shift-Space** extends the selection and **Cmd-Space** or **Ctrl-Space** toggles it when the operating system passes the shortcut to Tessera. With no card picked up, arrows move focus between cards. Focus the board and use **Left**, **Right**, **Home** or **End** to scroll to other lanes.

The board renders lanes near the horizontal viewport and cards near each lane's scroll position. In a `.base` file, `tessera.board.cardOrder` stores moved cards and their neighbors. Each view can record up to 512 path references or 64 KiB of move data. Existing full lane orders remain readable. Tabs and file embeds follow path changes during the vault session and save order cleanup on the next view edit. Opening a board leaves the database file untouched.

For an inline `base` code block, edit Board options in the source YAML. Cards and their note properties remain editable. Use a `.base` file or embed a `.base` file to reorder cards, move them across lanes or change lane settings from the board.

### Calendar

Add a Calendar view with the plus button beside the view tabs or choose Calendar in a view's Layout menu. Open **Calendar options** to set the date property, an optional end date, the properties shown on entries and the color property. You can use file creation and modification times or a formula that returns a date. Choose **New date property** when you need a property for an empty calendar. Week start and week numbers follow the sidebar calendar settings until you override them for the view. The options also let you hide weekends.

**Month** shows bars across the days a note spans. The bar continues on the following row when the span crosses a week. **+N more** opens that day's entries. **Week** and **Day** show date-only entries above the time grid and put overlapping timed entries in separate columns. They open at 8 a.m. **Agenda** lists the month's entries by day. The header counts each note once for the visible period and the footer shows its calculations. Quick filter narrows entries by title and up to two properties.

Use the arrows and **Today** to move through periods, or click the period title to pick a month and year. The view remembers its period and mode. When the calendar grid has focus, use arrow keys to move by day and Page Up or Page Down to change periods. T goes to today. M, W, D and A switch modes. Enter opens the focused entry, or the first entry on the focused day. Double-click a day or press N to create a note with the database's template and the selected date.

Drag an entry to reschedule it, or drag either edge of a multi-day bar to resize the span. Entries in **No date** gain a date when you drop them on a day. On the Week or Day time grid, vertical moves and bottom-edge resizes snap to 15 minutes. Resizing preserves date-only values and the format of timestamps. Moving a span shifts both ends by the same number of local days and minutes. A drop that would cross the other edge or land at a time skipped by a clock change leaves the dates unchanged. File times, formulas and lists of dates are read-only when dragging.

### Undo cell edits

Cmd-Z (Ctrl-Z on Windows and Linux) undoes a saved property edit while focus is in the database or its side peek. Cmd-Shift-Z or Ctrl-Shift-Z redoes it. The menu beside New also offers both actions. A paste, range clear, bulk property edit, group move, board move, lane rename or calendar drag is one undo step. While a text field has focus, its own text undo applies.

History belongs to the open database view session and retains up to 100 operations within an 8 MiB text budget. Undo restores the previous frontmatter spacing, comments and line endings. It refuses to overwrite a note that changed afterward or disappeared. Open notes retain their unsaved edits. The board records folder moves made by dropping cards. File operations elsewhere have their own behavior.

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

In a grouped Table, List or Gallery, drag the grip on a row or card onto a different group's header or contents. Collapsed headers accept drops. The view scrolls near its top and bottom edges. Escape cancels the drag.

Dropping changes the note's group property. The view's sort determines where the note appears in its destination group. Dropping on the source group leaves the property unchanged. Dropping on **None** clears an editable single-value property. Formula groups, file properties and groups based on tags or other lists refuse moves. Read-only databases and rows that cannot edit the group property also refuse moves.

In Table, select rows with their checkboxes and drag the grip on a selected row to move the selection together. Undo restores the move in one step. To choose a destination without dragging, click the grip or focus a row or card, press Shift-F10 and choose **Move to group**.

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
| `board` | map | Group property, sort mode, card size, card and lane order, hidden and collapsed lanes, added values and work-in-progress limits |
| `calendar` | map | Date and end-date properties, entry fields, color property, week settings, mode and visible period |

A Calendar view uses the custom `calendar` type. Tessera keeps other custom type identifiers and their settings when it saves the file. Keep a Table view in the same file to view and edit the notes in another app without a Calendar layout.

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
