# Markdown tables

Tables in live preview keep cell contents in Markdown. Click a cell to edit its source. Only the focused cell mounts a CodeMirror editor; other cells render HTML. This shares Markdown highlighting and completion with the editor while limiting the number of editor instances.

Type `table` in the command palette and run **Insert table** to choose a row and column count. On macOS, Cmd+Shift+P opens commands with the default keymap; Cmd+P opens notes. The Obsidian keymap uses Cmd+P for commands. The palette's **Commands** tab also switches to commands. Insertion is available in live preview and source mode, including notes without a table.

Paste TSV, CSV or an HTML table into a note to create a table. Paste into a cell to fill a range and expand the table when needed. CSV accepts quoted commas, doubled quotes and multiline fields. HTML row and column spans become empty covered cells.

Automatic CSV detection requires at least two rows so ordinary prose containing commas remains text.

## Cell editing

Cells render emphasis, inline code, links, wikilinks, tags, math, highlights, footnote references and images. Wikilink and tag suggestions use the editor's completion sources. Pipes in cell text become `\|`, including pipes in inline code and wikilink aliases.

A cell can contain several `[ ]` or `[x]` task boxes. Clicking a box updates its status in the note. Reading view uses the same cell renderer and writes task changes through the shared document when the note is open.

Shift+Enter inserts `<br>`. After a break, `- ` and `1. ` start list items. Enter continues a list item. These conventions remain ordinary text and HTML breaks in other Markdown readers; list presentation inside table cells varies by reader.

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Next / previous cell |
| Enter | Cell below, or continue a list |
| Shift+Enter | Insert a break |
| Arrow at a text edge | Adjacent cell |
| Shift+arrow | Extend the cell selection |
| Alt+up / down | Move the row |
| Alt+left / right | Move the column |
| Escape / Cmd+Enter | Leave the table |
| Shift+F10 | Cell context menu |

Tab from the last cell and Enter from the bottom row add a row. Shift+Tab from the first cell leaves the table. Undo and redo use the main editor's history. Cell edits reach the document as the user types. Source padding happens when the cell closes. Each structure action has its own history boundary.

## Structure and selection

Row and column handles appear on hover and keyboard focus. Each handle menu contains actions for its own axis, grouped by purpose with dividers. Drag a handle to another row or column to move it. Column menus include submenus for sorting, alignment and widths. Sorting compares signed decimal numbers numerically and ISO or month/day/year dates chronologically. Empty cells stay last.

Shift+arrows and pointer dragging select a cell range. Copy writes TSV and a `text/markdown` representation to the clipboard. The context menu also offers explicit copy actions. Every table menu action has a command whose name begins with “Table:”. These commands appear when the editor has a rendered table. Focus a cell to target that table. **Table: edit as markdown** also appears when the source caret is inside a table.

## Widths and source

Wide tables span the text column in live preview and reading view. An edge fade marks each side with hidden content. Scroll horizontally with a trackpad or Shift+wheel, or focus a cell and use the arrow keys. The fades follow the scroll position through CSS and remain static between scrolls, including with reduced motion enabled. Printed and exported tables have no fades.

Drag a column edge to resize it. Double-click the edge to fit its content. A focused resize control accepts Left and Right; Home fits the column. **Reset widths** restores the default widths. **Keep first column visible** pins the first column during horizontal scrolling. Long cell text wraps.

Widths and the sticky-column choice live in the vault's `.tessera/settings.json` under `data.tableViews`. Entries use the note path, table position and header text. Matching header text lets widths follow edits above a table. Rename and delete events move or remove the entries. Identical headers use the nearest saved position.

**Edit as Markdown** reveals the table source in place. **Render table** restores the widget. Settings, Editor contains **Render tables in live preview** and **Align table source**. Both default to on.

The widget rewrites only the edited table. It preserves delimiter styles, quote and list prefixes and the note's line endings. Padding measures wide characters and emoji. Parsing an untouched table and serializing it returns the original bytes, including ragged rows and the final newline. Editing normalizes cell counts to the header width.

A callout containing a table keeps its surrounding Markdown editable in live preview. Reading view retains the callout presentation.

## Integration

`new TableWidget(tableSource)` remains the live-preview entry point. Pass complete source lines, including container prefixes, and replace from the first line's start through the table node's end. The widget locates its source through `EditorView.posAtDOM()` and dispatches document changes. The host does not supply mutable state. `table.ts` documents this seam at its top.

`TableController` also accepts a `TableHost` for reading view. That host supplies the note path, source position and write callback. The reading renderer creates table placeholders from Markdown parser ranges before mounting the controller.

Tables over 60 body rows mount enough rows for the viewport plus four buffer rows and their header. Row spacers reserve the remaining height inside a scroll container. The focused cell uses one nested editor. Table code belongs to the lazy editor chunk and adds no eager feature registration.

Each editor caches unchanged row syntax, bounded by 2,048 rows or 2,000,000 source characters. The cache retains inline syntax nodes for highlighting and links.

External changes use the shared document's merge rules. Changes to different lines merge while a cell stays open. Conflicting edits to the same source line follow the document's conflict-copy behavior.
