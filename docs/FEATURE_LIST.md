# Tessera feature list

This file lists what Tessera does, how each feature compares with Obsidian and what is queued to build. Update it in the same commit as any feature change.

Status values: **Built** (works and has tests), **Partial** (works with the gaps named), **Planned** (in the backlog below), **Not planned**.

## Features

### Vault and files

| Feature | Status | Notes |
|---|---|---|
| Obsidian-format vaults (Markdown, wikilinks, embeds, tags, frontmatter, block ids) | Built | Reads and writes the same files; Tessera's own config lives in `.tessera/` |
| File explorer: create, rename, move, delete, drag and drop, multi-select, sort | Built | Virtualized list |
| Manual order in the file explorer (R2) | Built | Sort mode "Manual": drag rows to reorder within a folder or into another one, with an insertion line; Alt+Up and Alt+Down move the selection; "Reset manual order" in a folder's menu. Stored in `.tessera/explorer-order.json`; new items go to the bottom or top (Settings, Files and links) |
| Sticky folders in the file explorer | Built | Open folder and its parents stay pinned while scrolling inside them, up to 7 levels; toggle in Settings, Files and links |
| Link updates on rename and move | Built | |
| File recovery (snapshots) | Built | |
| External edits merged into open notes | Built | Three-way merge; under review |
| Attachments: images, audio, video, PDF viewers | Built | PDFs open in Tessera's own reader with highlights, notes and text search; see `docs/PDF.md` |
| Attachment management | Built | Five attachment locations (vault root, a fixed folder, the note's folder, a subfolder beside the note, a per-note folder), name patterns for pasted and dropped files with collision handling, optional "attachments follow their note" moves with a preview and undo and an attachments view with unused files, possible references from broken links and missing files, plus previews and sorting. Cleanup re-checks references in notes, canvases, databases and CSS before moving anything to the trash and offers undo. See [ATTACHMENTS.md](ATTACHMENTS.md) |
| Folder notes and folder links | Built | A note attached to a folder opens from the folder row; create, detach and delete from the context menu; naming and visibility settings; links and embeds that point at folders, with previews of the folder note or a child listing; renaming a folder note offers to rename its folder. See [FOLDER_NOTES.md](FOLDER_NOTES.md) |
| Display titles | Built | Show a note's `title` property or first heading in place of its file name in the explorer, tabs, window title, note headers, quick switcher, autocomplete, backlinks, bookmarks, search and graph. F2 still renames the file; "Edit title" edits the property or heading. Off by default. See [DISPLAY_TITLES.md](DISPLAY_TITLES.md) |
| Import from an Obsidian vault's `.obsidian` (themes, snippets, hotkeys, settings) | Built | Asks once per vault |
| Import and export (Markdown, HTML, PDF print) | Partial | PDF export goes through the system print dialog |
| `tessera://` and `obsidian://` URI actions | Built | Links open, create, append to, prepend to and search notes and open the daily note, from inside a note and from other apps on macOS. The setting "Open Obsidian links in Tessera" makes Tessera the system handler for `obsidian://`, so the Obsidian Web Clipper saves into Tessera. Any link that writes asks first. See `docs/OBSIDIAN_URI.md` |

### Editor

| Feature | Status | Notes |
|---|---|---|
| Live preview, source mode and reading view | Built | CodeMirror 6 |
| Visual editing mode | Built | A fourth editing mode that keeps Markdown syntax hidden: formatting applies to the selection or the next typed text, a toolbar appears on selection, `Cmd+K` edits links, and code and other blocks edit in a popover. The file on disk stays plain Markdown and switching modes does not change it. Choose it per note from the header or status bar, or as the default under Settings, Editor. See [VISUAL_EDITING.md](VISUAL_EDITING.md) |
| Table editing | Built | Tables in live preview edit in place: only the active cell holds an editor and rows are virtualized. Columns fit their contents and the available width; drag an edge to resize or double-click to fit. Wide tables scroll horizontally with edge cues. Row and column handles, context menus and "Table:" commands add, remove, move, sort and align; cells take checkboxes, lists and line breaks; column widths are saved; a cell range can be selected, copied and pasted; pasted HTML, CSV or TSV tables convert; "Edit as Markdown" reveals a table's source and a setting turns table rendering off. Reading view renders the same tables with working checkboxes. See [TABLES.md](TABLES.md) |
| Tables, task lists, callouts, footnotes, math (KaTeX), Mermaid, code highlighting | Built | Live preview numbers footnote references in first-reference order, including inline footnotes; KaTeX and Mermaid load on demand |
| Code language detection and highlighting | Built | Tagged code uses its language grammar in live preview, visual mode, reading view and HTML export. Untagged blocks detect a language when the syntax is distinctive; ambiguous text stays plain. Detection defaults on, changes no file text and can be disabled in Settings, Editor. Grammars load on first use. See [CODE_HIGHLIGHTING.md](CODE_HIGHLIGHTING.md) |
| Note, heading and block embeds; image embeds with size | Built | Note, heading and block embeds can be edited in place (R1); image, PDF and other file embeds are read-only |
| Edit embedded notes in place (R1) | Built | In live preview, click an embed's content, press Enter with the embed selected, use its Edit button or run "Edit embed at cursor". The embed becomes a nested live-preview editor that saves through the source note's shared document, so splits, autosave, merges and conflict copies all apply. Escape, Done, a click outside or an arrow key past the first or last line closes it. A heading embed's heading line and a block's `^id` stay read-only inside the embed. Undo inside the embed undoes only its own edits; the host note's history is separate. Edit in reading view switches the tab to live preview and opens the same embed. An embed more than three levels deep, or an embed of a note inside itself, is read-only. Setting: Editor, "Edit embedded notes in place" (on by default). Limits: arrow keys do not enter an embed from the host; text typed at the very end of a heading section stays in that section; renaming the source closes the editor; a rendered embed of a note that is not open does not update when the file changes on disk |
| Properties editor with typed values | Built | Long values fade at the point where they are cut off. Properties collapse to a one-line summary in live preview and reading view, with a saved choice per note and an editor setting for untoggled notes; date and date-time properties show in a chosen format (system default, five presets or a custom pattern) with optional relative dates. See [PROPERTIES_DISPLAY.md](PROPERTIES_DISPLAY.md) |
| Link, tag, heading and block autocomplete | Built | |
| Slash commands and formatting toolbar (mobile) | Built | |
| Vim key bindings | Not planned | Decided by the owner on 2026-12-10 |
| Spellcheck | Built | Uses the system spellchecker in the macOS app |

### Navigation and panes

| Feature | Status | Notes |
|---|---|---|
| Tabs, splits, stacked panes, pinned tabs, workspaces | Built | Pop-out windows are not built |
| Ribbon as view switcher | Built | The strip at the window's left edge works like VS Code's activity bar: one button per left view (Files, Search, Bookmarks, Tags, Source control in the desktop app, then plugin views), Graph view, plugin ribbon actions, an optional sidebar toggle and a gear "Manage" menu (Settings, Keyboard shortcuts, Themes, Command palette, Manage workspace layouts, Switch vault). Clicking a view shows it in the left sidebar, clicking the shown view collapses the sidebar, and the shown view carries a bar at its leading edge. Source control shows the number of changed files. Tooltips name each view and its shortcut; arrow keys, Home and End move between the buttons, which form one tab stop. The left sidebar head names the shown view; with the ribbon hidden ("Toggle ribbon" in the palette and the View menu, or "Show ribbon" in General settings) the left tab strip returns. Views, Graph view and plugin actions form one list that the user reorders by dragging (touch needs a long press), with Alt+Up and Alt+Down or from the right-click menu, which also shows and hides each item, shows the sidebar toggle directly above the gear, resets the ribbon and hides it. Order and visibility are saved per vault, and the left tab strip follows the same order. The ribbon is 48 px wide with 20 px icons in every theme and skin; skins recolor it through `--ribbon-*` tokens. New note, quick switcher, command palette, today's daily note, random note, record audio, sync and workspace layouts live in the Files pane header, the tab bar, the native File, Go and View menus, the note's "More options" menu, the calendar's Today button, the status bar, the palette and their shortcuts; on phones the top bar's menu lists them |
| Link and tab behavior (R3) | Built | "Open links in" and "Open files from the explorer in": current tab, new tab or new tab in the background. "Reuse a tab that already shows the note" (on by default) focuses the open tab and scrolls to the heading or block. Cmd+click, middle click and the "Open in new tab" and "Open to the right" entries always open a new tab or split; pinned tabs are never replaced |
| Quick switcher and command palette | Built | Fuzzy matching that ignores case and accents and highlights the original characters; the switcher prefers prefix, word-start and contiguous matches, file names over paths, then aliases, lists recent files first for an empty query and keeps tied results in a fixed order while typing. The two share one window with five scopes: Commands, Notes, Headings (of the open note), Tags and Settings (jumps to a setting by name). A prefix typed first, Tab or a click switches scope, and Backspace on an empty query goes back. Commands are grouped under section heads with a "Recently used" section first, and a footer counts the matches. Skins style the window through `--palette-*` tokens |
| Full-text search with operators (`path:`, `tag:`, `file:`, `line:`, regex) | Built | Runs in a worker over an inverted index of folded words, kept in IndexedDB so a warm start reads only notes changed since; structured operators use the structure the metadata index already parsed. Relevance is the default sort: BM25 over the file name and aliases (highest), headings, tags and properties, then the body, with whole words over substrings, a proximity and phrase bonus, exact-accent and exact-case tie-breakers and a mild boost for recently modified and recently opened notes. Name, modified and created sorts stay available. Words ignore case and accents ("resume" finds "résumé", "strasse" finds "Straße"); quoted phrases, `match-accents:` and the pane's Match accents toggle match accents exactly, and regular expressions are never folded. Each file lists its best lines first and counts the rest; results stream in, a newer query cancels an older one, and results page past 500 files |
| Find and replace across notes | Built | In the search pane: the query picks the matches (one word, quoted phrase or regular expression, with `path:`, `tag:` and the other note operators), and the preview shows each match struck through beside its replacement. Replace one match, one note or everything; dismiss matches to leave them out. Options: match case, match accents, preserve case, skip code and skip link targets (both on by default). Regular expressions take `$1`, `$<name>` and `$&`. Every note is read again before it is written and skipped if it changed; open notes change through their editor; "Undo replace" restores the last run. Key: `Cmd+Option+Shift+F`. See [FIND_AND_REPLACE.md](FIND_AND_REPLACE.md) |
| Backlinks, outgoing links, unlinked mentions | Built | |
| Tags, outline, bookmarks, file properties, all properties, footnotes panes | Built | Explorer, graph, outline and properties use distinct pane icons across all themes |
| Bulk tag editing (R6) | Built | The tags pane menu renames, merges, nests, copies, searches and deletes a tag across the vault, and dragging one tag onto another nests or merges it. Renames cover nested tags (`#a/b` follows `#a`), inline tags and the frontmatter `tags` list, and skip code, URLs and links. A preview lists the notes and counts and warns when the new name exists already. The apply runs in 6 ms time slices with progress and a Stop button, open notes change through the editor so unsaved edits survive, and "Undo tag rename" restores every changed note in one step. Palette commands: "Tags: Rename tag...", "Tags: Merge tags...", "Tags: Delete tag..." |
| Bulk property editing | Built | The all-properties pane renames, deletes and changes the type of a property across the vault, with the same preview, progress and undo as tags. Paths such as `author.name` work too |
| Nested properties (R7) | Built | Mappings and lists of mappings show as collapsible groups in the properties block and the file properties pane, with add, rename, remove, reorder, convert a value to a group and back, and numbered list items. Collapsed groups are saved per note with the app settings; groups over 200 entries show in pages. The all-properties pane lists nested paths with counts under their parent. Databases show, filter, sort, group and edit nested paths such as `note.author.name`, and formulas read them. Files stay plain YAML |
| Surgical frontmatter writes | Built | Every property edit rewrites only the lines of the changed key: comments, quoting, flow lists, anchors, key order and line endings stay as they were. If the patch cannot be applied, the writer falls back to re-serializing the block |
| Hover preview | Built | |
| Hotkey editor | Built | The shortcut editor in the row on keyboard shortcuts below |

### Graph, canvas and databases

| Feature | Status | Notes |
|---|---|---|
| Global and local graph with filters, groups and depth | Built | Typed-array force layout in a worker; WebGL2 renderer with a Canvas fallback. Defaults show existing notes only and hide orphans. Hovering a node highlights its neighbors; clicking opens the note through the link-opening policy; dragged nodes stay pinned across sessions ("Unpin all" in the settings pane). Positions are cached per vault in IndexedDB, and edits to the vault nudge the existing layout. Measured in Electron on an Apple M5 (median of 3 runs, `scripts/perf/scenarios/graph_view_wp4.cjs`): at 2,000 / 10,000 / 25,000 nodes with 22k / 111k / 278k links the layout settles in 0.45 / 1.2 / 2.7 s and reopens from the cache in 33 / 54 / 102 ms; pan, zoom and hover hold 120 fps with no frame over 16 ms at all three sizes |
| Graph settings in the right sidebar | Built | A "Graph settings" pane edits the active graph tab (filters, groups with reorder, display, forces, local graph options, animate, restore defaults); sections remember their state; the pane opens by itself the first time a graph opens; the canvas keeps a settings button and zoom-to-fit; on phones the button opens the right drawer |
| Graph colors follow the theme | Built | Nodes, links, labels and the active node read the `--gr-*` tokens and recolor when the theme or color scheme changes |
| Graph mosaic layout | Built | Web/Mosaic toggle in every theme; Mosaic arranges notes into rectangular patches by top-level folder. Folder colors follow the layout settings. Local graphs keep the web layout |
| Graph presets | Built | Save the full set of graph options under a name, optionally with camera and pinned positions; switch, update, rename, duplicate and delete presets; separate defaults for the global and local graph; JSON import and export. See [GRAPH_PRESETS.md](GRAPH_PRESETS.md) |
| Canvas (JSON Canvas): text, file, link and group cards, edges | Built | |
| Diagram editor for `.drawio`, `.dio` and `.drawio.xml` files | Built | The draw.io 32.8.3 engine runs in a sandboxed frame with no network access, behind Tessera's own toolbar, shape library, style panel, pages and layers. Opens and saves every file variant, keeps each page's compression, autosaves and has undo. Against stock draw.io it opens 7 to 15 percent faster warm with about 40 percent less JS heap; panning and zooming 10,000 shapes are slower. See [DIAGRAMS.md](DIAGRAMS.md) |
| Diagrams in the vault | Built | Embeds of a diagram or one page in notes, shape links as backlinks that reveal the shape, link repair on rename, diagrams in the graph, page names and labels in search, explorer icon, a demo diagram. See [DIAGRAM_LINKS.md](DIAGRAM_LINKS.md) |
| Diagram diff and Mermaid export | Partial | Shape-level diff from Git or between two files, side by side with a change list; "Copy as Mermaid" for a page or selection. Not built: the diff's summary line and moved-shape line, and the Mermaid text panel that applies edits back |
| Databases: table, board, calendar, gallery and list views over note properties, saved as `.base` files or `base` code blocks | Built | The UI says "Database"; the file format is unchanged, so Obsidian Bases reads the same files. See [DATABASES.md](DATABASES.md). The board has manual card order, lane limits and quick filters, and the calendar layout has month, week, day and agenda modes. Board swimlanes are not built |
| Database editing: inline cell editors per property type, side peek, filter and sort pills, grouping, calculations, column resize, reorder and hide | Built | Edits write only the edited note's frontmatter. Keyboard navigation, copy and paste of cell ranges, row selection with bulk edit and delete. Undo and redo cover saved property edits. The toolbar and view switcher adapt to narrow panes |
| Database row opening | Built | A click opens a row in a side peek docked inside the database tab; the right sidebar describes the peeked note. The peek bar offers "Open as page", "Open in new tab" and close; rows, cards and list items have the same actions in a context menu; Cmd-click opens a new tab. Below 720 px the peek fills the tab |

### Workflow

| Feature | Status | Notes |
|---|---|---|
| Daily notes, templates, unique notes, note composer, random note | Built | Default templates apply to new notes by ordered folder rules, a vault fallback or a database view's chosen template. Creator and filter properties override the matching template properties; periodic templates keep their own settings. See [DEFAULT_TEMPLATES.md](DEFAULT_TEMPLATES.md) |
| Periodic notes | Built | Weekly, monthly, quarterly and yearly notes beside daily ones, each with its own switch, folder, name format and template. Week numbering follows the week start (Monday weeks are ISO 8601). The settings tab checks a name format before saving it and shows an example path. Templates take `{{start:F}}`, `{{end:F}}`, `{{monday:F}}` to `{{sunday:F}}`, `{{previous}}` and `{{next}}`. Commands open this, the previous and the next week, month, quarter and year. Changing a folder or format never renames files. See [PERIODIC_NOTES.md](PERIODIC_NOTES.md) |
| Calendar pane | Built | Right sidebar: a month grid with optional week numbers (off by default), today filled, the open note's day ringed and dots sized by word count on days that have notes. Clicking a day, week number, month title, quarter or year opens or creates that note, with Undo for 10 seconds after a create (or a confirm dialog, by setting). A day panel lists the day's note, its open tasks and the notes created or edited that day. Full keyboard control and screen-reader labels. In the web build a note shows only on its last edit day, because files there have no creation time |
| Slides | Built | |
| Audio recorder | Built | |
| Web viewer | Built | |

### Customization

| Feature | Status | Notes |
|---|---|---|
| Light and dark mode, accent color, font sizes | Built | Named accent swatches (eight stock colors, or the active theme's own presets), a theme-default swatch and a custom picker; a live sample page at the top of Settings, Appearance follows font, size, accent and theme |
| Theme cards and skinned settings window | Built | Each theme card draws that theme's colors, heading font, corner radius and, for a skin, a sketch of its layout, read from the theme's custom properties only. Themes style the settings window through `--settings-*` and `--swatch-*` tokens, and a manifest can name accent presets (`accentLabel`, `accents`). Under Mosaic with folder colors on, a row assigns a color to each top-level folder. See [SETTINGS_SKINNING.md](SETTINGS_SKINNING.md). Not built: counts beside the settings nav items, borderless fields |
| Built-in themes | Built | Warm paper, High contrast, Soft dusk, Flexoki, GitHub (Light, Dark, Dark Dimmed), Bearded Arc (five variants), Catppuccin (four flavors), Border and the skins Editorial, Instrument and Mosaic. Mosaic is the default theme and the plain theme is named Vanilla; see `docs/THIRD_PARTY_THEMES_AND_FONTS.md` |
| Bundled fonts | Built | Inter, Source Serif 4, Fira Code, JetBrains Mono, Newsreader, Instrument Sans, Commit Mono, Figtree and Bricolage Grotesque, with a ligatures toggle; loaded on first use, no network |
| Skins | Built | A theme folder's `manifest.json` can carry a Tessera-only `tessera` block with layout options (closed enums), bundled fonts and color modes; Settings, Appearance, Layout overrides each option and resets to the theme default; palette toggles; the last layout paints before the app loads. The start screen takes the last active built-in theme's colors and fonts from the app bundle through a validated theme ID; no CSS text is cached and vault themes supply no start-screen colors. A token controls the sidebar vault title while any layout option is on. Skins cannot hide or resize the ribbon; it looks the same in every skin. See `docs/SKINS.md` for tokens and known limits |
| Built-in skins | Built | Editorial (paper sheet, Newsreader, margin notes, concordance search, recede, index palette, ring graph nodes, title-page start screen), Instrument (hairlines, amber signal, focus tile, readout band, key legends, rulers, square graph nodes with range rings, console start screen) and Mosaic (tiles on grout, folder colors, square graph nodes, diff cards with unchanged-line separators, mosaic start screen); light and dark beside the default appearance; graph mosaic and recent-commit tiles work in all themes; copyable folders in `docs/skins/` |
| VS Code-style keyboard shortcuts and shortcut editor | Built | Defaults follow VS Code, with `Cmd+K` chords and `when` contexts; shortcut editor (`Cmd+K Cmd+S`) with key recording, conflict warnings, reset, JSON editing and a printable cheat sheet; rules in `.tessera/keybindings.json`; Obsidian keymap preset and `.obsidian/hotkeys.json` import; native menu shows the live keys. Canvas keys are rebindable commands. Not built: graph keys as commands, peek link; see `docs/KEYBOARD_SHORTCUTS.md` section 7 |
| User themes and CSS snippets | Built | CSS is sanitized: no remote loads |
| Plugins | Partial | Tessera's own plugin API with per-device trust and hash approval; Obsidian plugins do not run |

### Sync and platforms

| Feature | Status | Notes |
|---|---|---|
| Sync through any Git remote, with three-way merge | Built | Free and self-hostable; no hosted service |
| Native Git (macOS app) | Built | Recent-commit tiles in every theme, newest on the left; select a tile to open its diff. Source control pane, diff view with hunk and line staging, history with a commit graph, branches, tags, stashes, remotes, worktrees, gutter change markers and a Git menu, all through the system git binary. Diffs open from the status bar branch menu, a "Changes +N −M" indicator in the note header, "Open changes" and "Show history" in file menus and four palette commands; F7 and Shift+F7 step between changes; see `docs/GIT.md` |
| Integrated terminal (macOS and Linux apps) | Built | `` Ctrl+` `` toggles a panel under the tabs that runs your login shell with its dotfiles in the vault folder. It follows the theme and keeps its height; see `docs/TERMINAL.md` |
| Agent pane (macOS and Linux apps) | Built | A chat with Claude Code, Codex, Codex (API key) or Grok inside the vault, off by default. The agent searches, follows links and renames notes through the app's index, asks before changes under permissions saved per device, and keeps Claude Code out of excluded and locked folders (the other providers do not start while any exist). Every turn is checkpointed: review a diff, revert one hunk or restore files. Conversations reopen from history and are saved as notes that link what the agent read and changed. Not built: scheduled runs, remote vaults, mobile clients; see `docs/AGENT.md` |
| Remote vaults over SSH (macOS app) | Partial | "Open remote vault..." on the start screen, in the command palette and in the File menu: type a host (`user@host` or an alias from `~/.ssh/config`, which are suggested), browse the server's folders from its home folder and open one as a vault. The app uses your own `ssh` with keys or the agent and never asks for a password; the first connection installs a small Node server (Node 20 or later on the host; an optional path under Advanced) and each error kind explains what to fix, with the ssh output under Details. The vault list marks remote vaults "Remote" with `host:path` and removes them from the list without touching files. A status bar item shows the host with a dot for connecting, connected, offline or failed and the count of changes waiting; its panel shows the state, server Node and Git versions, round trip, a note when server-side changes can take up to 30 seconds to appear, and Reconnect and Rescan buttons. The window rescans on focus at most every 10 seconds. Note saves are conflict-checked: each write expects the server text the editor last read, a server change is merged into the note (or kept as a conflict copy when edits overlap) and never overwritten. Notes edited offline go to a journal on this computer and are saved when the connection returns, also after a restart; canvas and database edits are retried when the connection returns but not journaled, so they do not survive quitting while offline. When the vault folder is deleted, moved or on a disk that is not mounted, the app says "Folder not found": opening the vault offers its offline copy or removal from the list, and a vault that is open keeps its copy, holds changes on this computer and saves them when the folder is back; the folder is never made again. Caches of a remote vault are keyed by its id, so it never shares an index with a local vault of the same name. Reveal in Finder, system trash, built-in Sync and Git worktree changes are not offered; see [REMOTE_VAULTS.md](REMOTE_VAULTS.md) |
| macOS app (Electron, Apple silicon and Intel) | Built | Unsigned build |
| Linux app (Electron, x86-64) | Built | AppImage and tar.gz, tested on Arch Linux. Without the neural read aloud helpers and the translucent sidebar; `docs/INSTALL.md` lists what is missing and why |
| Web app (PWA) | Built | Paused while the macOS app is finished |
| iOS and Android (Capacitor) | Partial | Paused; Android APK builds in CI, iOS build is unverified |

## Not in Tessera

Obsidian Publish, hosted Obsidian Sync, the Obsidian community plugin directory and real-time collaboration.

## Roadmap: next features

These seven requests are committed. They are the most-voted open requests on the Obsidian forum (likes in brackets).

All seven are built. The backlog below holds what comes next.

| # | Feature | What it does | Backlog row | Status |
|---|---|---|---|---|
| R1 | Edit embedded notes in place (1.1k) | Edit an embedded note, heading or block where it appears, with the change saved to the source file | 16 | Built |
| R2 | Manual order in the file explorer (984) | Drag files and folders into a custom order that persists | 3 | Built |
| R3 | Open links in a new tab by default (918) | A setting for link clicks, plus switching to a note that is already open | 2 | Built |
| R4 | Accent-insensitive search with relevance ranking (840) | "resume" finds "résumé" in search, the quick switcher and link suggestions; best matches first | 1 | Built |
| R5 | Typed links (823) | `supports:: [[Note]]` fields and link properties type their links; types show as chips and filters in backlinks and outgoing links, as colors with a legend and show toggles in the graph, and as labels in live preview (see `docs/TYPED_LINKS.md`) | 20 | Built |
| R6 | Bulk tag editing (813) | Rename, merge and delete a tag across the vault | 4 | Built |
| R7 | Nested properties (800) | Multi-level YAML in the properties editor and Bases | 19 | Built |

### Website

| Task | Status |
|---|---|
| Re-record the tour videos on the website. They show Tessera 0.2.0, and the manual documents 0.6.0. | Planned |

### Open decisions

| Question | Status |
|---|---|
| Database calendar on a phone: the month grid shows one row of entries per week, so a multi-day entry can sit behind "+1 more" in its first week. Decide whether multi-day entries take the visible row, then add a phone test for the chosen layout. | Deferred by the owner on 2026-12-10 |

## Backlog from user research

Collected on 2026-12-03 from the Obsidian forum (likes counted as votes), r/ObsidianMD, Hacker News and blog posts from 2024 to 2026. X/Twitter gave little usable material. Each item names what users ask for and one source. The Status column says what is built. Planned items follow in the order listed.

### Tier 1: frequent requests that fit the current architecture

| # | Item | What users want | Source | Status |
|---|---|---|---|---|
| 1 | Search ranked by relevance | Best matches first, fuzzy and accent-insensitive matching | [forum](https://forum.obsidian.md/t/global-search-sort-search-results-by-relevance-and-what-relevance-is/5933?page=2), [forum](https://forum.obsidian.md/t/ignore-accents-diacritics-in-link-suggestion-quick-switcher-find-in-file/1655) | Built (R4) |
| 2 | Tab behavior settings | Open links in a new tab by default; switch to a note that is already open | [forum](https://forum.obsidian.md/t/click-links-files-to-open-in-new-tab-by-default/7347), [forum](https://forum.obsidian.md/t/ide-style-navigation-tab-reuse-on-link-opening-tab-management-switch-to-already-open-note/46671) | Built (R3) |
| 3 | Manual order in the file explorer | Drag files and folders into a custom order | [forum](https://forum.obsidian.md/t/file-explorer-custom-sort/1602) | Built (R2) |
| 4 | Bulk tag editing | Rename, merge and delete a tag across the vault | [forum](https://forum.obsidian.md/t/tag-mass-action-add-rename-and-delete-a-tag-in-multiple-files-tag-wrangler/567) | Built (R6) |
| 5 | Bulk property editing and date formats | Rename or remove a property everywhere; choose the date display format | [forum](https://forum.obsidian.md/t/properties-wrangler-add-a-way-to-insert-rename-and-remove-properties-and-values-in-all-files/63806), [forum](https://forum.obsidian.md/t/properties-let-the-user-customize-the-way-dates-times-are-displayed-independently-from-os/64139) | Built |
| 6 | Vault-wide find and replace | Replace across every note, with a preview | [forum](https://forum.obsidian.md/t/global-mass-vault-wise-search-replace/4395) | Built |
| 7 | Default templates | Apply a template to new notes by folder, and to notes created from a Base | [forum](https://forum.obsidian.md/t/default-template-for-new-note-cltr-n-click-to-non-existing-note/10332) | Built |
| 8 | Display titles | Show the H1 or a `title` property in place of the file name | [forum](https://forum.obsidian.md/t/use-h1-or-yaml-property-title-instead-of-or-in-addition-to-filename-as-display-name/687) | Built |
| 9 | Graph presets and pinned positions | Saved filter presets and node positions that persist | [forum](https://forum.obsidian.md/t/save-node-positions-in-graph-view/1423) | Built |
| 10 | Attachment management | Find unused attachments, per-note attachment folders, rename on paste | [forum](https://forum.obsidian.md/t/remove-unused-orphan-attachments/4856) | Built |
| 11 | Stable live preview | No text shift when the cursor reveals syntax; code blocks inside lists | [forum](https://forum.obsidian.md/t/live-preview-better-support-of-code-blocks-in-lists/31352) | Not planned: the owner discontinued the spike on 2026-12-10 (branch `spike/stable-live-preview` is kept for reference) |
| 12 | Collapsible properties in reading view | Properties that do not push content down | [reddit](https://www.reddit.com/r/ObsidianMD/comments/1unhgpe/what_regularly_annoys_you_about_obsidian/) | Built |
| 13 | Periodic notes and a calendar pane | Weekly, monthly and quarterly notes with a sidebar calendar | [reddit](https://www.reddit.com/r/ObsidianMD/comments/1i0orrr/whats_the_1_feature_you_want_to_see_on_obsidian/) | Built |
| 14 | Folder notes and folder links | A note attached to each folder; links to folders | [forum](https://forum.obsidian.md/t/allow-links-to-folders/874) | Built |
| 15 | Start page | A home view with recent notes and pinned items for new users | [reddit](https://www.reddit.com/r/ObsidianMD/comments/1hjdwqq/my_critique_of_the_app_as_an_obsidian_beginner/) | Built |

### Tier 2: larger features

| # | Item | What users want | Source | Status |
|---|---|---|---|---|
| 16 | Edit embeds in place | Edit an embedded note or block where it appears (top open request, 1.1k likes) | [forum](https://forum.obsidian.md/t/edit-transcluded-embedded-notes-blocks-in-place-likely-requires-wyswyg-first/15339) | Built (R1) |
| 17 | Better tables | Checkboxes, lists and line breaks in cells, column widths, a way to edit raw Markdown | [forum](https://forum.obsidian.md/t/support-checkboxes-in-tables/554) | Built |
| 18 | Tasks with due dates, recurrence and reminders | Built-in task queries and notifications | [forum](https://forum.obsidian.md/t/reminders-notifications-in-obsidian/8850) | Built: task fields, repeats, reminders and task queries; see `docs/TASKS.md` |
| 19 | Nested properties | Multi-level YAML in properties and Bases | [forum](https://forum.obsidian.md/t/properties-bases-support-multi-level-yaml-mapping-of-mappings-nested-attributes-nested-properties/63826) | Built (R7) |
| 20 | Typed links | Links that carry a type and show in the graph | [forum](https://forum.obsidian.md/t/add-support-for-link-types-link-info-link-metadata/6994) | Built (R5) |
| 21 | Bases calendar and Kanban views | Calendar view, manual card order, quick column filters | [forum](https://forum.obsidian.md/t/base-calendar-view/104383) | Built |
| 22 | Canvas completion | Card links counted as backlinks and in the graph, readable canvas embeds, hotkeys | [forum](https://forum.obsidian.md/t/canvas-links-in-cards-and-outgoing-arrows-in-graph-view/49697) | Partial: card links are indexed, follow renames and can show in the graph; card text does not appear in the backlinks pane |
| 23 | PDF annotation and PDF text search | Highlight and annotate PDFs; find text inside them | [forum](https://forum.obsidian.md/t/highlighting-annotation-of-pdfs-as-a-core-feature-of-obsidian-annotate/31015) | Built: highlight, underline, strike through and rectangle annotations with notes, and text search inside PDFs; see `docs/PDF.md` |
| 24 | Export | PDF export with working links, table of contents and page numbers; rich-text copy | [forum](https://forum.obsidian.md/t/pdf-export-make-links-within-same-document-functional/16384) | Partial: copy as rich text and HTML export with heading anchors and a table of contents; PDF export is unchanged |
| 25 | Shared settings and cross-vault search | One settings profile for all vaults; search across vaults | [forum](https://forum.obsidian.md/t/global-settings-same-settings-themes-and-plugins-across-multiple-vaults/41789) | Planned |
| 26 | Plugin permissions | Per-plugin file, network and shell permissions that the app enforces | [HN](https://news.ycombinator.com/item?id=47729694) | Planned |
| 27 | Full visual editing mode | An editing mode that never shows Markdown syntax (799 likes) | [forum](https://forum.obsidian.md/t/fully-visual-editor-mode-wysiwyg-wyswyg/41517) | Built |
| 28 | Encrypted notes and locked folders | See "Encryption for files and folders" below | [forum](https://forum.obsidian.md/t/password-protect-lock-folder-encryption-at-rest/1754) | Partial: built and labeled experimental in the app; `docs/ENCRYPTION.md` lists what is protected and the known gaps |
| 29 | Drawing and pen input | Stylus drawing in notes and Canvas | [forum](https://forum.obsidian.md/t/drawing-sketching-support-for-users-who-use-styluses-tablets-pen-pencil/3090) | Planned |
| 30 | Local semantic search | Find notes by meaning, on the device | [reddit](https://www.reddit.com/r/ObsidianMD/comments/1wuvhhk/what_features_do_you_wish_obsidian_had/) | Planned |
| 31 | Search by link type | A `linktype:` search operator that finds notes by the type of their links | Follows from typed links (R5) | Built |
| 32 | Read aloud | See "Read aloud with on-device speech" below and `docs/READ_ALOUD.md` | Requested by the project owner | Partial: the player, highlight, text preparation, system voices, model downloads and the helper process interface are built; Phonon, a small neural engine, runs inside the desktop app after a 72 MB download; NeuTTS Mini 1 runs in its own helper on Apple silicon after an 89 MB download; the other neural engines are in trial through the voice lab, and voice quality has not been judged |

### Tier 3: gaps in built features

The owner added these on 2026-12-07. Each one finishes a feature that is built or partial.

| # | Item | What it adds | Source | Status |
|---|---|---|---|---|
| 33 | Pop-out windows | Move a tab or pane into its own window | Gap in tabs and splits | Planned |
| 34 | `obsidian://` links | Open `obsidian://open` and related links in Tessera, from notes and from other apps | Gap in URI actions | Built. Not supported: the `heading`, `paneType` and `x-success` parameters and the `unique` action |
| 35 | Canvas and graph keys as commands | Canvas and graph shortcuts in the shortcut editor, plus peek link and shrink selection | Gap in keyboard shortcuts | Partial: canvas commands and shrink selection are built; peek link is not |
| 36 | Settings window polish | Counts beside the settings nav items and borderless fields in skinned settings | Gap in the skinned settings window | Built |
| 37 | Obsidian plugin compatibility | Run Obsidian community plugins; Tessera has its own plugin API today | Gap in plugins | Planned |
| 38 | iOS and Android apps | Resume the mobile builds; the Android APK builds in CI and the iOS build is unverified | Gap in platforms | Planned |
| 39 | Vim key bindings | Vim mode in the editor | Gap in the editor | Not planned: decided by the owner on 2026-12-10 |
| 40 | Remote vaults over SSH | Open a vault on another machine through SSH, with file access, search and Git running on the remote host | Requested by the project owner | Partial |

### Instant vault search

Status: Planned, requested by the owner on 2026-12-03. Not started.

- One central search window, opened by a single shortcut, that searches every file in the vault as the user types, in the style of ripgrep and television in a terminal.
- Results stream in while typing, with the first screen of matches in under 50 ms on a 10,000-note vault and no blocked keystrokes on a 100,000-note vault.
- Channels in the same window, switched by a prefix or a key: file names (fuzzy), file contents (literal, regex, case and whole-word toggles), headings, tags, properties and commands.
- A preview pane shows the match in context with highlighting; arrow keys move through results without opening tabs, Enter opens, a modifier opens in a split.
- Matching covers every text file in the vault, Markdown or otherwise, and honors the excluded-files setting. Accent-insensitive matching and relevance ranking come from roadmap item R4.
- The macOS app runs content search in native code (a ripgrep-class engine in the main process or a WebAssembly build); the web build uses the worker index. Both feed the same window.
- The existing search pane, quick switcher and in-file find keep working and share the engine.

### Read aloud with on-device speech

Partial. Tessera reads a whole note, a section or a selection aloud with a voice that runs on the device. No text leaves the machine. `docs/READ_ALOUD.md` describes the design, the engine interface and the text rules.

- Built: commands for the note, the cursor, the current section and the selection, play or pause (`Cmd+K A`), stop, next and previous sentence, speed and going back to the note being read. "Read aloud" is in the note's and file's menu; in the desktop app the context menu of note text has "Read Aloud from Here", "Read Section Aloud" and "Read Selection Aloud".
- Built: a small player at the bottom of the window while reading, with play and pause, previous and next sentence, progress and time left, speed from 0.75x to 3x with the pitch kept, the voice and engine picker and stop. It can shrink into its status bar item. Each skin styles it through tokens.
- Built: the sentence being read is highlighted in reading view and live preview, the view follows it until the user scrolls away, and clicking a sentence jumps to it. Editing the note while it is read keeps the position.
- Built: text preparation on the parsed Markdown with source offsets, shared by all engines: link text without URLs, cues for code, tables, math and embeds, footnote markers skipped, web clipper leftovers dropped, and number, date and abbreviation expansion that each engine can switch off.
- Built: the system voices through Web Speech (on-device voices only), with no download. Audio of other engines is synthesized up to two sentences ahead and played gaplessly through Web Audio.
- Built: the engine interface for engines in the page, in the Electron main process and in helper processes over a framed stdio protocol (helpers cannot open network sockets on macOS), a model download manager with consent, resume and checksum checks, and an engine trial with ratings exported as a note.
- Built: Phonon 31M, a neural engine with 25 English voices, in the desktop app on Apple silicon and Intel Macs. Choosing it downloads 72 MB of model files after one dialog that names the sources; it then runs inside the app on WebAssembly with no Python and no network access.
- Built: NeuTTS Mini 1, a neural engine with 13 voices in six languages and word timings, in the desktop app on Apple silicon. Its model is gated, so the 89 MB download uses the user's own Hugging Face login after one dialog that says so; it then runs in a sandboxed helper process with no Python and no network access.
- Planned: the other neural engines (Kokoro-82M and the others chosen in the trial), each as an adapter. Kokoro's speed, memory and phonemizer license are still to be checked.
- Planned: word-level highlight and a sleep timer.
- Audio and models stay out of the vault, the engines load on first use and stay out of the startup bundle, and audio is never cached to disk.

### Encryption for files and folders

Status: Partial. Encrypted notes and locked folders are built on the `age` format and labeled experimental in the app. `docs/ENCRYPTION.md` describes what is built and the known gaps, and `docs/ENCRYPTION_FORMAT.md` documents the file format. The list below is the original request.

- Encrypt a single file or a whole folder, chosen from the file explorer or the command palette.
- Each file or folder can have its own password, with an optional hint shown at the unlock prompt. The hint is stored unencrypted, and the prompt says so.
- Unlocking asks for the password once and keeps the item open until the vault closes, the app locks or a timeout set by the user passes. Unlock with Touch ID through the macOS keychain is optional.
- A standard, audited library does the cryptography; nothing is hand-written. The candidates are the `age` file format (through its maintained TypeScript implementation) and libsodium. Keys come from the password through a memory-hard function (scrypt or Argon2id), and content uses authenticated encryption, so a tampered file fails to open.
- Encrypted files stay ordinary files in the vault with their own extension, so sync and backup tools carry them unchanged, and a documented format lets the user decrypt them without Tessera.
- Decrypted text never touches the disk: no search index entry, no recovery snapshot, no cache. The search index that Tessera saves between launches (IndexedDB, `tessera-search:<vault>`) and the saved metadata cache must both skip encrypted notes, and encrypting a note must remove its existing entries from both. Search and the graph show locked items by name only, or hide them if the user chooses to encrypt file names too.
- There is no password recovery. The setup screen states this and offers a printable recovery key.

### Pain points to beat

These are complaints about Obsidian that Tessera should measurably avoid. Each needs a benchmark or test before it is claimed.

| Pain point | Reported behavior | Tessera target |
|---|---|---|
| Large vaults | Moving a folder with thousands of notes freezes the app for minutes (forum and Reddit reports) | Folder move of 5,000 notes without blocking input |
| Memory | About 500 MB for a notes app is a common complaint | Lower idle memory than Obsidian on the same vault |
| Graph view | Freezes on very large vaults; impractical above about 25k files | Interactive at 25k nodes |
| Search | Least relevant hits first, no relevance sort | Backlog item 1 |
| Live preview | Text jumps when syntax is revealed; long pages re-render while editing | Backlog item 11 |
| Table editor | Hides raw Markdown and cannot be turned off | "Edit as Markdown" on any table; "Render tables in live preview" setting |
| Sync with file services | `.obsidian` rewrites its files and causes conflicts | `.tessera/` files are written only when a setting changes |
| Plugin safety | Plugins have full file, network and shell access | Backlog item 26 |
| Mobile startup | 5 to 15 seconds on Android | Out of scope until mobile work resumes |
