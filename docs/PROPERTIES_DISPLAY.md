# Property display

Settings > Editor > Properties in documents controls the block above a note in reading view and live preview. Visible (expanded) opens the block. Collapsed by default shows one line with the property count, tags and up to three short values. Whole chips fit the available width; a +N label counts values that do not fit. Hidden hides the block. Source keeps the YAML display.

The disclosure button expands or collapses the block. Toggle properties in the command palette does the same. Its default shortcut is Cmd+K I on macOS and Ctrl+K I on Windows and Linux. In live preview, Up from the first body line enters and expands properties. Escape returns focus to the document. An open date picker consumes Escape first so its field regains focus.

Each note remembers its expanded or collapsed state in the per-vault `.tessera/settings.json` file, alongside nested-group view state. The `properties-document-state` entry keeps the 300 most recently toggled notes. An explicit choice overrides the default until that entry expires. The note's YAML contains no view state.

Editorial places properties in a margin when the document has enough width. Margin properties stay expanded. Returning to an inline layout restores the note's collapsed state. Inline expansion uses the theme's short transition and respects reduced motion. Toggling a block above the viewport preserves the visible text's position.

## Date formats

Settings > Editor contains Date format, Date and time format and Show relative dates. Presets include System default, 2026-12-04, 4 Dec 2026, Dec 4, 2026, 04/12/2026 and 12/04/2026. Date and time presets append hours and minutes. Explicit presets use English month names independently of the operating system.

Custom patterns use the existing dayjs formatter. Include `YYYY`, a month token (`M`, `MM`, `MMM` or `MMMM`) and a day token (`D` or `DD`). Date and time patterns also need hours and minutes. Use `HH:mm` for 24-hour time or `h:mm A` for 12-hour time. Put literal text in brackets, such as `D MMM YYYY [at] HH:mm`. The live example previews valid patterns. Invalid patterns leave the saved format unchanged.

Show relative dates uses today, yesterday, tomorrow and day counts within seven calendar days. Hover over a date to see its full formatted value. Labels refresh at local midnight and when the document regains visibility. Calendar-day arithmetic handles daylight saving changes.

Formats apply to document properties, collapsed chips, the file properties pane and database table, board, gallery and list values. The all-properties pane shows a date preview from the active note beside date properties. Database date groups and date summaries use the same preferences.

## Editing dates

Click a date or press Enter on its field to open the calendar. The text field accepts the configured pattern or ISO. Invalid dates stay in the picker with an error message. Down from the text field enters the calendar; arrows move by day or week, Home and End move within the week and Page Up or Page Down move by month. Hold Shift with Page Up or Page Down to move by year. Enter selects a day. Today selects the current date and Clear empties the property.

Date and time properties include a time field. Apply saves the text or an edited time. Calendar selection uses that time. Escape or another click on the date field cancels the picker and returns focus to the field. Database date cells close their picker on another click too. Tab stays inside the popover.

Long property values fade at the edge of their field. Hovering the row or focusing the field shows the full value in a delayed tooltip without moving the rows below it. Clicking the field edits the value.

Display preferences do not rewrite notes. An edited date is stored as `YYYY-MM-DD`; an edited date and time is stored as `YYYY-MM-DDTHH:mm`. Parsing rejects invalid days and times. The shared frontmatter writer preserves comments, quoting and unrelated YAML bytes.
