# Tessera 0.2.0

Tessera 0.2.0 adds visual editing, editable tables, three skins and more ways to organize a vault. Notes stay plain Markdown and databases stay compatible with the `.base` format.

## Writing and reading

- Visual mode keeps Markdown syntax hidden while you write. Format a selection or the next words you type, edit links with Command+K and edit code or other blocks in a popover. Choose Visual in the note header or status bar, or set it as the default in Settings > Editor.
- Tables edit in place. Add, move, sort or remove rows and columns, select cell ranges and paste tables from HTML, CSV or TSV. Columns fit their contents; drag an edge to resize or double-click to fit. Wide tables scroll horizontally. Edit as Markdown exposes the source.
- Untagged code blocks can detect their language and show syntax colors. Explicit language tags take precedence. Detection leaves the file unchanged and can be disabled in Settings > Editor.
- Properties collapse to a one-line summary in live preview and reading view. Each note remembers your choice. Date and date-time properties offer display formats and relative dates.

## Finding and organizing notes

- Find and replace across notes previews every change. Replace a match, a note or the full result set, then undo the run if needed. Options preserve case and skip code or link targets.
- The command palette and quick switcher share Commands, Notes, Headings, Tags and Settings scopes. Switch scopes with Tab or the scope buttons.
- Display titles use a frontmatter property or the first heading across the explorer, tabs, window title, search and other note lists. File names remain unchanged. Enable titles in Settings > Files and links.
- Folder notes attach a note to a folder. Open it from the folder row, link to the folder or embed its note. The folder menu creates, detaches or deletes its note.
- Attachment settings choose locations and naming patterns. The attachment manager lists unused and missing files, previews moves and offers undo. Optional attachment moves keep files beside their note when it moves.

## Templates and calendar

- Folder rules apply default templates to new notes. A database view can choose its own template. Template content combines with properties required by the view's filters.
- Periodic notes cover weeks, months, quarters and years as well as days. Each period has a folder, file name format and template.
- The calendar opens or creates periodic notes and shows note dots, tasks and daily activity. Creating a note offers undo. Week numbers are optional and start off.

## Databases and graph

- Database pages open in a side peek inside their tab. The right sidebar follows the peeked note. Open the page in its own tab or close the peek to return to the database.
- Database toolbars adapt to narrow panes. Undo and redo cover saved property edits, including pasted ranges and bulk changes.
- Graph presets save filters, groups, display settings and forces, with optional camera positions and pinned nodes. Import or export presets and choose separate defaults for global and local graphs.
- Every theme offers Web and Mosaic graph layouts. Mosaic arranges notes into folder patches; folder colors follow the selected skin and layout settings.

## Appearance and navigation

- Editorial pairs serif text with margin notes and aligned search results. Instrument adds focus squares, rulers and a status readout. Mosaic uses folder colors and separated tiles. All three have light and dark schemes, bundled fonts and matching start screens.
- Settings > Appearance includes theme cards, accent choices, a sample page and layout overrides. Individual layout options work with every theme.
- The left ribbon switches between sidebar views. Explorer, graph, outline and properties icons are easier to distinguish.
- Native Git source control shows recent commits as clickable tiles in every theme. Select a tile to inspect its diff; Mosaic colors tiles by the folder most affected.

## Reliability and distribution

Open-note title edits use the shared editor buffer, so unsaved edits survive. Attachment-move undo preserves later edits. Replace operations check for changes before writing, and quitting the macOS app waits for pending note saves.

macOS release downloads include checksums and build attestations. The project uses the MIT license.

## Performance

Measured against the last 0.1.x development build (`c6231c6`) in five alternating pairs on synthetic vaults; medians in milliseconds. The method and full results are in [PERFORMANCE_0.2.0_COMPARISON.md](PERFORMANCE_0.2.0_COMPARISON.md).

| Measurement | Before | 0.2.0 |
| --- | ---: | ---: |
| Prose typing | 3.5 | 3.4 |
| Typing beside a code block | 4.5 | 3.6 |
| Typing inside a code block | 4.3 | 3.1 |
| Typing in a 6 MB paragraph | 23.1 | 3.4 |
| Typing in a 16 MB paragraph | 58.7 | 3.4 |
| Cold shell paint | 425.0 | 426.0 |
| First search | 13.8 | 13.8 |
| Quick switcher keystroke | 2.0 | 2.2 |
| First note open | 25.5 | 27.0 |
| Subsequent note open | 12.3 | 14.9 |
| Repeated search | 7.3 | 9.5 |

Known regressions: opening a note is 1.5 to 2.6 ms slower and a repeated search is 2.2 ms slower. Both are the first items for 0.2.1.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

or `brew install --cask anilkeshwani/tap/tessera`. Disk images and zips for Apple silicon and Intel are attached to the release with `SHA256SUMS.txt`.

