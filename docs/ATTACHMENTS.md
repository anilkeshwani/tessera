# Attachment management

Settings, Files and links controls where Tessera saves pasted images, dropped files and audio recordings. The command palette command "Attachments: find unused attachments" opens the attachment manager.

## Location and names

Attachment location has five choices:

| Choice | Destination |
| --- | --- |
| Vault root | The root of the vault, which is the default |
| A fixed folder | Attachment folder, relative to the vault root |
| Same folder as the note | The folder containing the note or canvas |
| A subfolder beside the note | Attachment folder inside the note's folder, default `attachments` |
| A per-note folder | A pattern relative to the vault root, default `attachments/{{notename}}` |

`{{notename}}` in the folder pattern expands to the source file's name without its extension. For example, `Notes/Tide.md` with `attachments/{{notename}}` saves files in `attachments/Tide/`.

Pasted images use the name pattern `{{notename}} {{date:YYYYMMDD-HHmmss}}`. The variables are `{{notename}}`, `{{original}}` (the original name without its extension), `{{n}}` (a counter starting at 1) and `{{date:FORMAT}}` (a local date formatted by Day.js). The extension stays separate. Tessera strips invalid filename characters and adds a counter when a name already exists, including a name that differs only in case. Concurrent saves through the file manager run in order to avoid collisions.

Dropped files keep their names unless "Rename dropped files" is on. Dropping an attachment onto a folder in the file explorer uses that folder as the destination. Audio recordings keep the recorder's generated name. These save paths use the same attachment writer. Tessera preserves pasted PNG data because the app has no image encoder.

## Following a note

"Attachments follow their note" is off by default. When enabled, renaming or moving a note with a per-note folder or a folder pattern containing `{{notename}}` also moves the attachments in that folder which no other source references. References from other notes, canvases, databases and CSS keep a shared attachment in place. Unreferenced files in the note's attachment folder follow the note too.

Tessera checks destination collisions before changing files. Moving more than five files, including the note, opens a preview of the source and destination paths. The move uses the link-aware rename machinery even when automatic link updates are off. Plain frontmatter paths and attachment links inside code examples also follow the move.

Changing only a note's capitalization keeps the existing attachment folder. Later saves reuse that folder's capitalization, consistent with the app's case-insensitive link resolution.

The completion dialog offers "Undo move" for the entire job. Undo checks that the note text and file paths still match the completed job. If they changed, Undo refuses to overwrite them. Closing the completion dialog ends that job's undo control.

Files used by computed database formulas stay in place during note moves. Rewriting a formula could change its other results. These references still protect their files from cleanup.

## Unused attachments

The unused tab lists attachments with no detected reference. Attachments are files other than Markdown notes, `.base` databases and `.canvas` documents. It shows thumbnails for images, paths, sizes and modified dates, with a total reclaimable size. Type and folder filters narrow the list. Sorting supports path, largest first and recently modified.

An empty report distinguishes a vault with no unused attachments from a list hidden by filters. Clear filters restores the full list. Scan progress occupies a reserved row so the list stays in place during refresh.

The scan combines the metadata index with source text checks. The source checks protect references that ordinary Markdown rendering ignores, including examples inside inline code or fenced code blocks. The scan reads up to 16 sources ahead to overlap file access with reference parsing, which runs in a worker in the browser. The main thread yields between bounded slices and reports progress. Cancel stops the scan and discards its incomplete result.

The scan protects:

- Wikilinks, Markdown links and embeds, including reference definitions and URL-encoded paths.
- Every frontmatter string or list value that resolves to an attachment, including nested properties.
- JSON Canvas file nodes.
- String references in `.base`, `.database`, `.db`, `.json`, `.yaml` and `.yml` files and fenced `base` blocks.
- Local `url(...)` and `@import` references in CSS under `.tessera/`, including disabled snippets and themes.

Database formulas run through the app's expression engine in bounded slices for rows matching the database filters and at least one view's filters. A database without views uses its database filters alone. A formula result pointing to its own row does not protect that file. Results pointing to another file protect it. Filter expressions select rows without creating references. The scan conservatively includes rows beyond view limits and literal paths outside formulas and filters. Link targets use the app's case-insensitive resolver. A bare filename resolves to the same closest candidate as an ordinary note link. A second file with that name can still be unused. External URLs do not reference local files.

An unresolved link whose basename identifies exactly one vault file puts that attachment in "Possibly referenced by a broken link". The group shows the referencing notes. Its checkboxes start unchecked, Select all excludes it and deletion requires individual selection with an additional warning in the confirmation. A resolved reference always protects its target from deletion.

Files in hidden folders, the configured templates folder, excluded paths and the attachment keep list never appear. Keep entries support exact paths, folder prefixes and glob patterns: `*` matches within a name, `?` matches one character and `**` crosses folders. The list lives in `.tessera/settings.json` and is editable in Files and links settings.

Invalid note frontmatter produces a non-blocking notice naming the note. The scan checks its raw frontmatter for links, quoted strings, list values and plain paths. Unreadable sources, malformed canvases or database data, invalid database filters and formulas that cannot be evaluated prevent the scan from listing files as unused. A vault, theme or snippet change during the scan also requires a refresh. This conservative behavior can retain files whose names occur in examples or database strings.

## Cleanup actions

Select rows with their checkboxes. In the list, arrow keys navigate, Shift+arrows selects a range and Ctrl+Space or Cmd+Space toggles selection. Ctrl+A or Cmd+A selects the filtered list. Enter or Space opens the focused attachment in its existing file view. Keep excludes selected paths from later scans. Move to folder checks name collisions and uses link-aware file moves.

Delete asks once with the selected count and byte size. Tessera scans references again after confirmation. Before each removal it checks the file's size and modification time, references, open editor buffers, vault changes and CSS inventory. A new reference, changed file or failed check skips the file and appears in the result.

Attachment cleanup uses the explorer's vault deletion path. With system trash configured and available, the operating system owns restoration. Otherwise files move to `.trash/` in the vault, including when the global setting says permanent deletion. Cleanup never unlinks a file. "Undo delete" restores vault-recovery files and refuses to overwrite an occupied path. It remains available while the attachment view is open. External filesystem changes become visible through the app's filesystem watcher; filesystem operations and edits made by other applications do not share an atomic transaction.

## Missing attachments

The missing tab lists unresolved embeds from the metadata index. Enter, Space or a row's path opens its note at the embed and selects the source text. Links inside code blocks do not appear in the missing tab. Ordinary unresolved links also stay out of this tab.
