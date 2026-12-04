# Folder notes

A folder note is a Markdown file inside its folder. With the default naming convention, `Projects/Projects.md` belongs to `Projects`. Settings > Files and links offers `index.md` as the alternative. The vault root has no folder note.

Folder notes and hiding their file rows are on by default. Changing the naming choice changes which files Tessera recognizes. It does not move or rename existing files. Turning folder notes off makes those files ordinary notes again.

## Explorer

A folder with a note has an underlined name. Click the name to open the note. Cmd+click opens another tab on macOS; Ctrl+click does the same on Windows. The folder row highlights when its note is active. A folder icon in the note header identifies the attachment.

The chevron expands or collapses the folder. Enter on the selected folder opens its note. Right and Left expand and collapse. A folder without a note keeps its ordinary row behavior. The chevron is also a keyboard button with an accessible label and visible focus.

The folder context menu offers Create folder note when no note exists. An attached note has Open folder note, Detach folder note and Delete folder note. Detaching renames the file to an available name such as `Projects note.md`, preserves its content and updates direct note links. Links to the folder keep pointing to the folder.

Creation calls `app.files.createNote`, the same path as ordinary note creation. This keeps folder notes compatible with any template behavior attached to that path.

## Renaming and moving

Renaming `Projects` to `Research` also renames `Projects.md` to `Research.md`. An `index.md` note keeps its name. Moving a folder carries its files and nested folders. Deleting a folder includes its note and follows the configured trash mode.

The file manager checks for a conflicting note name before moving the folder. If the note rename fails, it restores the folder's original path. Link updates use the existing rename machinery and honor Update links when files move. A folder rename rewrites each affected source note once. The explorer has no file-operation undo stack.

Renaming an attached note offers to rename its folder and preserve the attachment. The confirmation explains that Cancel renames only the note. Detach folder note skips that confirmation.

## Links and previews

`[[Projects/]]` targets a folder even when `Projects.md` exists. Without the trailing slash, ordinary file resolution wins: `[[Projects]]` opens a matching note before it considers a folder. Folder paths are vault-relative unless they begin with `./` or `../`, which makes them relative to the source note. A leading `/` anchors the path at the vault root.

A folder link opens the attached note. When no note exists, the link reveals and expands the folder in the explorer. Folder links use resolved-link styling. Link autocomplete lists matching folders after notes, marks them with a folder icon and inserts an explicit trailing slash. Generated Markdown links also preserve that slash.

A folder name can find a nested folder through the vault's folder-name index. If several folders match, resolution prefers the folder closest to the source note, then the shallowest path and alphabetical order. A matching note still takes precedence unless the link ends in `/`.

A hover preview renders the attached note or lists up to 12 direct children. The listing uses the in-memory tree and reads no child files. Folder links appear in the attached note's backlinks alongside direct links to that note. The folder note remains an ordinary Markdown node in the graph.

## Performance and storage

Folder-note recognition uses indexed path lookups. The explorer checks the hidden note once per expanded folder when rebuilding its rows and reuses unchanged row objects. Scrolling retains the existing virtual list. Folder link resolution reads the in-memory vault index and never opens a file.

Large autocomplete searches yield between batches. Folder context actions, folder navigation and link-aware renaming load through dynamic imports. The settings live under `files.folderNotes`, `files.folderNoteName` and `files.hideFolderNote` in `.tessera/settings.json`. The note itself needs no frontmatter, hidden file or extra metadata.
