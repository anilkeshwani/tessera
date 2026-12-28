# Vault format reference for Tessera

This is an implementer's reference for the public, documented formats and behaviors of an Obsidian-compatible vault (a folder of Markdown files). It is compiled from public sources only: the `obsidianmd/obsidian-help` repository (help.obsidian.md), the `obsidianmd/obsidian-developer-docs` repository (docs.obsidian.md), the public `obsidianmd/obsidian-api` typings and changelog, and the JSON Canvas 1.0 spec (jsoncanvas.org). No application binaries were inspected.

Conventions in this file:

- "Confirmed" means a public doc states it. Unlabeled statements are confirmed.
- "Unconfirmed" means the public docs do not state it. These items are recalled conventions and need a test against real vaults before Tessera relies on them.
- Version context: the docs snapshot describes Obsidian 1.14 to 1.16 (the API changelog lists 1.16.0 as early access dated 2026-12-02).

## 1. Core plugins and parity checklist

Core plugins are built in and toggled under Settings, Core plugins. Some are off by default (the docs do not list which; unconfirmed per plugin).

### 1.1 Full list

| Plugin | One-line behavior |
| --- | --- |
| Audio recorder | Records audio, saves the file in the vault and embeds it at the end of the active note. |
| Backlinks | Lists linked and unlinked mentions of the active note. |
| Bases | Database-like views (table, list, cards, Kanban, map) over notes and their properties; `.base` files. |
| Bookmarks | Saves shortcuts to files, folders, graphs, searches, headings, blocks and URLs. |
| Canvas | Infinite 2D board stored as `.canvas` (JSON Canvas). |
| Command palette | Fuzzy-searchable list of all commands, with pinned and recent commands. |
| Daily notes | Opens or creates the note for today's date. |
| File explorer | Folder tree with create, rename, move, delete, sort and context menu. |
| File recovery | Automatic local snapshots of `.md` and `.canvas` files with diff and restore. |
| Footnotes view | Sidebar list of the active note's footnotes. |
| Format converter | Migrates deprecated frontmatter keys (`alias`, `tag`, `cssclass`) to current ones. Not on the Core plugins page, but it has its own help page. |
| Graph view | Global and local force-directed graph of notes and links. |
| Note composer | Merges two notes or extracts a selection into a note. |
| Outgoing links | Lists links in the active note and unlinked mentions of other notes. |
| Outline | Lists headings of the active note; click to jump, drag to reorder sections. |
| Page preview | Hover popover preview of linked notes. |
| Properties view | Sidebar views for the active note's properties and all properties in the vault. |
| Publish | Hosts notes as a website (service; out of scope for Tessera). |
| Quick switcher | Keyboard-driven open or create note by name or alias. |
| Random note | Opens a random note. |
| Search | Vault-wide search with operators. |
| Slash commands | `/` menu in the editor that runs commands. |
| Slides | Presents a note as slides split on `---`. |
| Sync | Paid sync service (out of scope). |
| Tags view | Sidebar list of tags with counts. |
| Templates | Inserts snippets with `{{title}}`, `{{date}}`, `{{time}}`. |
| Unique note creator | Creates a note named by a timestamp (Zettelkasten style). |
| Web viewer | Opens external links in an in-app browser tab (desktop only). |
| Word count | Word and character count of the active note. |
| Workspaces | Saves and restores window layouts. |

Official plugins distributed through the community store (not core): Importer (converts other apps' files) and Maps (adds a map layout to Bases).

### 1.2 Feature checklist per plugin

Audio recorder
- Commands: "Audio recorder: Start recording audio" and "Stop recording audio".
- The recording stays in the vault if the embed is deleted from the note.

Backlinks
- Sections: Linked mentions and Unlinked mentions.
- Options: collapse results, show more context, sort order, search filter (uses Search syntax).
- Sidebar tab; "Open backlinks for the current note" opens a tab linked to one note; "Toggle backlinks in document" shows them at the bottom of a note; a setting "Backlink in document" does so by default.
- Excluded files do not appear in unlinked mentions.
- Unlinked mentions include aliases; linking one inserts `[[Target|alias]]`.

Bases (see section 7)
- Commands: "Bases: Create new base", "Bases: Insert new base", "Bases: Add view".
- Toolbar: view menu, results (limit, copy, export CSV), sort, group, filter, properties, search, new.
- Embeds: `![[File.base]]`, `![[File.base#View]]` and a fenced `base` code block.

Bookmarks
- Targets: files, folders, graphs (not local graphs), searches, headings, blocks, web URLs (needs Web viewer).
- Groups, drag to reorder, optional title per bookmark, multi-file bookmarking, "Bookmark N tabs" for a tab group.
- Commands: "Bookmarks: Show bookmarks", "Bookmark heading under cursor", "Bookmark block under cursor".

Canvas (see section 6)
- Cards: text, note, media, web page, base, folder (adds all files). Groups with optional background image.
- Edges with labels, color and direction (nondirectional, unidirectional, bidirectional).
- Snap to grid, snap to objects, read-only; align and distribute tools; zoom to fit (`Shift+1`) and to selection (`Shift+2`).
- Export as PNG (desktop); "Jump to group"; "Convert to file..."; "Narrow to heading..." or "block...".
- Embed with `![[My canvas.canvas]]` (shows shapes only, not card text).

Command palette
- Fuzzy matching ("scf" finds "Save current file"). Recent commands first (since 1.8.3), shorter matches win while filtering. Pinned commands set in plugin options.

Daily notes
- Command "Open today's daily note". Options: date format (Moment tokens, may contain `/` for subfolders), new file location, template file.
- With the plugin on, a Date property value renders as a link to that day's note in Live Preview.

File explorer
- New note, new folder, sort (name, modified, created, each ascending or descending), auto-reveal active file, expand and collapse all.
- Multi-select with `Alt` or `Shift` click; drag and drop to move.
- Context menu for files: open in new tab, open to the right, open in new window, duplicate, move, bookmark, merge, copy path (Obsidian URL, from vault folder, from system root), open in default app, reveal in file manager, rename, delete.
- Context menu for folders: new note, new folder, new canvas, new base, duplicate, move, search in folder, bookmark, copy path, reveal, rename, delete.

File recovery
- Snapshots are full copies. Defaults: at least 5 minutes apart, kept 7 days. Both configurable.
- Stored in the global settings folder (outside the vault) under the absolute note path; device-local; only `.md` and `.canvas`.
- UI: pick a file, pick a snapshot, Copy or Restore, "Show changes" diff, Clear history.

Footnotes view
- Lists footnotes of the active note; click edits, and navigates to the reference position.

Graph view
- Command "Graph view: Open graph view", "Open local graph" (with depth slider).
- Filters: search, tags, attachments, existing files only, orphans. Groups (search query plus color).
- Display: arrows, text fade threshold, node size, link thickness, animate (time-lapse by creation time).
- Forces: center, repel, link force, link distance. Node size grows with incoming references.
- Links inside Mermaid diagrams do not appear in the graph.

Note composer
- Merge: `Enter` appends source to destination, `Shift+Enter` prepends, `Ctrl/Cmd+Enter` creates a new note. All links update. Confirmation is configurable.
- Extract selection: same three modes. Leaves a link (default), an embed or nothing.
- Template variables: `{{content}}`, `{{fromTitle}}`, `{{newTitle}}`, `{{date:FORMAT}}`. Without `{{content}}` the content goes at the bottom.

Outgoing links
- Sections Links and Unlinked mentions (matches note names and aliases); click creates the link. Links in code blocks are not listed.

Outline
- Headings tree; click to navigate; drag to rearrange sections. Available as a linked view.

Page preview
- Hover preview on by default; option to require `Ctrl/Cmd` while hovering. In the editor, `Ctrl/Cmd` plus hover is always needed.

Properties view
- File properties (active note) and All properties (name, type, count). Sort by name or frequency. Click opens Search with `[prop]` prefilled. Right-click renames a property across the vault.

Quick switcher
- See section 8.

Random note
- Command "Random note: Open random note".

Search (see section 5)
- Sort options, collapse results, more context, explain search term, copy results, bookmark search, embedded `query` blocks.

Slash commands
- `/` at line start or after whitespace opens a fuzzy command list; `Esc` or `Space` cancels.

Slides
- "Start presentation" from tab menu or palette. Arrow keys or Space advance; `Esc` exits. Separator is `---` on its own line with blank lines around it.

Tags view
- Counts per tag; sort by name or frequency; nested display as tree or flat; expand and collapse all. `Ctrl/Cmd`-click toggles the tag in the search term.

Templates
- See section 8.

Unique note creator
- Command "Create new unique note". Name is a timestamp such as `202401010945`; on collision the next available timestamp is used. Optional template file.

Web viewer
- Tab-based browser. Reader view (Readability), save page to vault, ad blocking with filter lists, bookmarkable pages. Desktop only.

Word count
- Status bar on desktop; top of the right sidebar on mobile. Counts CJK text without spaces.

Workspaces
- Command "Manage workspace layouts": save (same name overwrites), load, delete. A workspace stores open files, tabs and sidebar width and visibility.

Non-plugin UI surfaces worth matching: sidebars with tab groups, pinned tabs, stacked tabs, linked views, pop-out windows, status bar, ribbon (hidden by default in new vaults), Settings, More options menu, find and replace (`Search current file`, `Search & replace in current file`), folding of headings and lists (commands "Fold all headings and lists", "Unfold all headings and lists", "Fold less", "Fold more"), reading view, Live Preview and Source mode, Vim key bindings, multiple cursors.

## 2. Internal links and embeds

### 2.1 Link syntax

| Form | Meaning |
| --- | --- |
| `[[Note]]` or `[[Note.md]]` | Link to a note. Extension optional for `.md`. |
| `[[Note\|alias]]` | Custom display text. Use `\|` inside Markdown tables. |
| `[[Note#Heading]]` | Heading link. |
| `[[Note#H1#H2]]` | Nested heading path (multiple `#`). |
| `[[Note#^blockid]]` | Block link. |
| `[[#Heading]]` | Heading in the current note. |
| `[[#^blockid]]` | Block in the current note (unconfirmed in text; follows from the `#^` form). |
| `[[Folder/Note]]` | Path from the vault root, forward slashes on every OS. |
| `[[Figure 1.png]]` | Non-Markdown files need the extension. |
| `[Text](Three%20laws%20of%20motion.md)` | Markdown link; destination must be percent-encoded. |
| `[Text](<Three laws of motion.md>)` | Angle brackets avoid encoding spaces. |
| `[Text](Note.md#Heading)` | Markdown link with heading. |

Rules and edge cases:

- Characters that may break a link target: `# | ^ : %% [[ ]]`. Avoid them in file names.
- Typing `[[` opens suggestions. Typing `[[#` lists headings of the current note. `[[##` and `[[## word]]` search headings across the vault. `[[^^` searches blocks across the vault.
- With Wikilinks disabled, `[[` autocomplete still works but inserts a Markdown link.
- A link to a missing note creates it at the link's folder path if one is given, otherwise in the "Default location for new notes".
- Renaming a file rewrites links in the vault when "Automatically update internal links" is on; otherwise the app prompts.
- Aliases: a note's `aliases` property supplies alternate names. Choosing an alias in the autocomplete inserts `[[Real Name|alias]]`, not `[[alias]]`. Tessera also resolves `[[alias]]` and `[[Folder/alias]]` (section 2.2); Obsidian leaves them unresolved.
- Block links to parts of quotes, callouts and tables are not supported (the docs say so). Link the whole block via an identifier on its own line.
- External links: `[text](https://...)`, `[text](obsidian://open?vault=V&file=Note.md)`. Spaces in URLs need `%20` or angle brackets.

### 2.2 Link resolution

The docs confirm three settings for "New link format" (what the app writes when it generates a link):

| Setting | Written form |
| --- | --- |
| Shortest path when possible | `[[Note]]`, adding folders only if the name is ambiguous. |
| Relative path to file | Path relative to the file containing the link. |
| Absolute path in vault | Path from the vault root. |

Resolution (reading) behavior is described only through the API doc of `getFirstLinkpathDest(linkpath, sourcePath)`: it returns "the best match for a linkpath" and `sourcePath` is "used to resolve relative links". Its example shows `foo/bar` from `baz/qux.md` resolving to either `baz/foo/bar.md` or `some/other/path/foo/bar.md`.

Unconfirmed but widely observed, so test before relying on it: (1) a link with no slash matches files by basename anywhere in the vault; (2) when several files share a basename, the one closest to the source file wins (unconfirmed tie-break); (3) a link with slashes matches as a suffix of the vault path (so `[[foo/bar]]` matches `x/y/foo/bar.md`); (4) matching is case-insensitive (unconfirmed); (5) `.md` is implied only for Markdown targets; (6) a leading `/` or a link starting `./` or `../` is treated as path-based (unconfirmed).

Tessera extension: when no file matches, Tessera looks for a note whose `aliases` property contains the link's last segment. `[[People/L. Rabiner]]` opens `People/Lawrence R. Rabiner.md` when that note lists the alias `L. Rabiner`. The note's folder must match the link's folder part, files always win over aliases and the closest note wins when several share an alias. Obsidian leaves such links unresolved and creates a new note when one is clicked.

The "Excluded files" setting deprioritizes matching files in link suggestions and the quick switcher, and hides them from Search, Graph and unlinked mentions.

### 2.3 Block identifiers

- Syntax: a space, then `^`, then the id at the end of a paragraph or list item. Allowed characters: A-Z, a-z, 0-9 and `-`.
- Simple paragraph: `Text of paragraph ^quote-of-the-day`.
- Structured blocks (lists, quotes, callouts, tables): put `^id` on its own line, with a blank line before and after.
- List item: the id may sit directly on a bullet line.
- Autogenerated ids look like `37066d` (6 hex-like characters; the exact generator is unconfirmed).

### 2.4 Embeds

Prefix a link with `!`. Embeds stay live when the source changes.

| Syntax | Result |
| --- | --- |
| `![[Note]]` | Whole note. |
| `![[Note#Heading]]` | Section under heading. |
| `![[Note#^id]]` | A block (a paragraph, or a list when the id sits on its own line after it). |
| `![[img.png]]` | Image. |
| `![[img.png\|640x480]]` | Width x height in pixels. |
| `![[img.png\|100]]` | Width only; aspect ratio kept. |
| `![alt\|100x145](https://host/img.jpg)` | External image with size. Width-only form is `![alt\|100](url)`. |
| `![250](url)` | Width as the alt text (docs example). |
| `![[audio.ogg]]` | Audio player. |
| `![[doc.pdf]]` | PDF viewer. |
| `![[doc.pdf#page=3]]` | Open at page 3. |
| `![[doc.pdf#height=400]]` | Viewer height in pixels. |
| `![[doc.pdf#page=3&height=400]]` | Both, joined with `&`. |
| `![[My canvas.canvas]]` | Canvas, shapes only (no card text). |
| `![[File.base]]`, `![[File.base#View]]` | Base, optionally a named view. |
| ```` ```query ```` block | Embedded search results. |
| `<iframe src="URL"></iframe>` | Web page (sanitized HTML). |

PDF deep links (generated by the viewer): `[[Gemmy.pdf#page=1&selection=32,0,32,14|Gemmy, page 1]]`. The `selection` value is four comma-separated numbers (start line, start offset, end line, end offset per the pattern shown; exact semantics unconfirmed). "Copy as quote" produces a `>` quote followed by that link. The viewer cannot annotate PDFs.

Whether `![[img.png|alt text]]` accepts alt text together with a size (`|alt|100`) is unconfirmed.

### 2.5 Accepted file formats

| Kind | Extensions |
| --- | --- |
| Markdown | `.md` |
| Bases | `.base` |
| JSON Canvas | `.canvas` |
| Images | `.avif` `.bmp` `.gif` `.jpeg` `.jpg` `.png` `.svg` `.webp` |
| Audio | `.flac` `.m4a` `.mp3` `.ogg` `.wav` `.webm` `.3gp` |
| Video | `.mkv` `.mov` `.mp4` `.ogv` `.webm` |
| PDF | `.pdf` |

Playback depends on codecs available on the device. The "Show all file types" setting lists other files in the explorer and switcher so they can be linked.

### 2.6 Attachments

"Default location for new attachments" has four modes: vault folder (root), a specified folder, same folder as the current file, and a subfolder under the current file's folder (created on demand). Pasted or dropped files are copied there and embedded. Dragging an external file in copies it into the attachment folder and inserts a link; holding `Ctrl` (Windows and Linux) or `Option` (macOS) creates a `file:///` link instead.

## 3. Obsidian-flavored Markdown

Base: CommonMark, GitHub Flavored Markdown and LaTeX. No Markdown is rendered inside HTML elements. HTML blocks must be self-contained: a blank line ends an HTML block. HTML is sanitized (no `<script>`).

### 3.1 Obsidian extensions

| Syntax | Feature |
| --- | --- |
| `[[Link]]`, `![[Link]]` | Links and embeds. |
| `^id` | Block identifier. |
| `[^id]` | Footnote reference. |
| `%%text%%` | Comment. |
| `~~text~~` | Strikethrough. |
| `==text==` | Highlight. |
| `- [ ]`, `- [x]` | Tasks. |
| `> [!type]` | Callout. |
| `#tag` | Tag. |
| `$..$`, `$$..$$` | Math. |

### 3.2 Inline formatting

| Style | Syntax |
| --- | --- |
| Bold | `**x**` or `__x__` |
| Italic | `*x*` or `_x_` |
| Bold and italic | `***x***` or `___x___` |
| Strikethrough | `~~x~~` |
| Highlight | `==x==` |
| Inline code | `` `x` ``; use double backticks to include a backtick |
| Escape | `\*`, `\_`, `\#`, `` \` ``, `\|`, `\~`; for lists escape the period (`1\.`) |

Highlight colors: add one color emoji right after the opening marker: red `==🔴x==`, orange 🟠, yellow 🟡, green 🟢, blue 🔵, purple 🟣. Without an emoji the theme default applies.

Line breaks: a single newline continues the paragraph in Reading view unless "Strict line breaks" is turned off. Two trailing spaces or `Shift+Enter` insert a break. Runs of spaces collapse in Reading view (use `&nbsp;` or `<br>`).

Headings: `#` to `######`. Lists: `-`, `*`, `+` for bullets; `1.` or `1)` for ordered. Rules: three or more of `***`, `---`, `___`, optionally spaced. Code blocks: three or more backticks or tildes (outer fence must be longer than the inner one, or a different character) or 4-space indent. Language tag drives Prism highlighting in Reading view.

### 3.3 Comments

- Inline: `text %%hidden%% text` (both markers on one line).
- Block: a line starting with `%%` begins the comment; the next `%%` ends it. It may contain blank lines, headings and lists.
- Text after the closing `%%` stays visible and is rendered as Markdown.
- An unclosed block comment hides the rest of the note in Reading view.
- Comments show only in the editor. To show `%%` literally, use a code span or backslash each marker.
- HTML comments `<!-- -->` also work and survive other tools.

### 3.4 Callouts

```md
> [!info] Optional title
> Body with **Markdown**, [[links]] and ![[embeds]].
```

- Type identifier is case-insensitive. An unknown type renders as `note`.
- Default title: the type identifier in title case. Title-only callouts (no body) are valid.
- Foldable: `[!faq]-` starts collapsed, `[!faq]+` starts expanded.
- Nesting: add `>` per level (`> > [!todo]`).
- The editor command "Insert callout" wraps the selection.

Types and aliases:

| Type | Aliases |
| --- | --- |
| `note` | (default for unknown types) |
| `abstract` | `summary`, `tldr` |
| `info` | |
| `todo` | |
| `tip` | `hint`, `important` |
| `success` | `check`, `done` |
| `question` | `help`, `faq` |
| `warning` | `caution`, `attention` |
| `failure` | `fail`, `missing` |
| `danger` | `error` |
| `bug` | |
| `example` | |
| `quote` | `cite` |

The CSS variable reference also lists `important` as its own color (`--callout-important`), so `important` is both an alias of `tip` in the Callouts page and a separately colored type in the theming reference. Treat as unconfirmed which one wins.

Custom callout: a stylesheet selector on `.callout[data-callout="my-type"]` sets `--callout-color` and `--callout-icon` (a Lucide icon id or an inline SVG string). Tessera can mirror this by reading the same attribute and variable names from theme and snippet files.

### 3.6 Tags

- Inline `#tag` and the `tags` property both count.
- Allowed characters: letters, digits, `_`, `-`, `/` (nesting) and "commonly accepted Unicode characters, including emojis".
- Must contain at least one non-numeric character (`#1984` is invalid, `#y1984` is valid).
- No spaces. Case-insensitive; the first-seen casing is displayed in Tags view.
- Nested tags: `#inbox/to-read`. Search `tag:inbox` matches `#inbox` and children. `file.hasTag("a")` matches `#a` and `#a/b`. `tag:#work` does not match `#myjob/work`.
- Hashtags in text-type properties do not create tags. `tag:` ignores code blocks and non-Markdown content.

### 3.5 Tasks

- `- [ ] todo` and `- [x] done`. Any other character inside the brackets is accepted and renders as a custom status (docs examples: `[?]`, `[-]`).
- Which characters count as "completed" for search (`task-done:`) and Bases is unconfirmed. Practical default: space is open, everything else is treated as done in Reading view toggling (unconfirmed).
- Toggling the checkbox in Reading view writes the change to the file. Nested tasks use indentation (tab or spaces).

### 3.7 Footnotes

```md
Text[^1] and named[^note].

[^1]: Definition.
[^2]: Continuation lines start with two spaces.
  More text.

Inline footnote.^[Text here, caret outside the brackets.]
```

Named footnotes still display as numbers. Inline footnotes work only in Reading view (not Live Preview). Footnotes view lists them.

### 3.8 Math

- Block: `$$ ... $$` on separate lines. Inline: `$e^{2i\pi} = 1$`. Engine: MathJax with LaTeX notation; the supported package list follows MathJax's TeX extensions.

### 3.9 Diagrams

- Fenced `mermaid` block. The API changelog says that since 1.15 Obsidian no longer bundles Mermaid and draws diagrams with a replacement renderer called Pele, with a smaller Mermaid-like API. Tessera should accept standard Mermaid syntax; exact compatibility with the new renderer is unconfirmed.
- Internal links in diagrams: `class NodeA,NodeB internal-link;`. Node text is the link target; wrap names with special characters in double quotes.

### 3.10 Tables

```md
| Left | Center | Right |
| :-- | :-: | --: |
| a | b | c |
```

- Outer pipes optional; header separator needs at least two hyphens per column; `:` sets alignment.
- Pipes inside cells (wikilink aliases, image sizes) must be escaped as `\|`.
- Inline Markdown works in cells; Live Preview offers a context menu to add, delete, sort and move rows and columns.

### 3.11 Other

- External images and links as in section 2. Quotes with `>`.
- Folding applies to headings and indented lists.
- `Ctrl/Cmd+Shift+V` pastes HTML without converting it to Markdown ("Convert pasted HTML to Markdown" setting).
- Embeds of YouTube and similar use the external-image syntax `![](https://youtube-url)`.

## 4. Properties and frontmatter

### 4.1 Format

YAML frontmatter at the very start of the file between `---` lines. JSON frontmatter (`{...}` between `---` lines) is read, then saved as YAML. Rules:

- Name and value separated by `: `. Names are unique per note. Order is irrelevant.
- Nested objects are not supported in the properties UI (visible only in Source mode); bulk edit and Markdown inside properties are not supported.
- Links in properties must be quoted: `link: "[[Episode IV]]"`. In lists too.
- Number properties must be literal numbers (`1977`, `3.14`), not expressions.
- Checkbox: `true` or `false`; an empty value is indeterminate and treated as false.

### 4.2 Property types

| Type | YAML example | Notes |
| --- | --- | --- |
| Text | `title: A New Hope` | Single line; no Markdown; may hold URLs and quoted wikilinks. |
| List | `cast:` then `  - Name` lines | Items are text, numbers or quoted links. |
| Number | `year: 1977` | Integers and decimals. |
| Checkbox | `favorite: true` | |
| Date | `date: 2020-08-21` | ISO date. Becomes a daily-note link when Daily notes is on. |
| Date and time | `time: 2020-08-21T10:30:00` | |
| Tags | `tags:` list | Only the `tags` property may have this type. |

Once a type is assigned to a property name, all properties with that name across the vault use that type (types are vault-wide by name, not per note).

### 4.3 Default properties

| Property | Type | Purpose |
| --- | --- | --- |
| `tags` | List (Tags) | Note tags. |
| `aliases` | List | Alternate names for links and the switcher. |
| `cssclasses` | List | CSS classes added to the note. |
| `publish`, `permalink`, `description`, `image`, `cover` | various | Obsidian Publish only. |

Deprecated singular forms `tag`, `alias`, `cssclass` were deprecated in 1.4, and support as default properties was dropped in 1.9. Format converter ("Frontmatter migration") rewrites them, for example `tag: project, important` to a `tags` list.

### 4.4 UI behavior

- Display mode "Properties in document": Visible (default), Hidden or Source (raw YAML).
- Add with the command "Add file property", `Cmd+;` on macOS, or by typing `---` at the start of a file.
- Properties view can rename a property across the vault and shows each name's type.
- Templates merge their properties into the target note's existing properties on insert.

### 4.5 `.obsidian/types.json`

The public docs do not document this file. What the public sources do say: the API changelog (1.16.0) states that the private `MetadataTypeManager.setType` "writes to the user's `types.json`", and that `Plugin#registerPropertyType(name, type)` assigns a type in memory only. Type ids named there include `text`, `number` and `date`; the Bases typings also use `multitext`. Property names are matched case-insensitively.

Unconfirmed recall of the shape, for Tessera to verify against a real vault:

```json
{
  "types": {
    "aliases": "aliases",
    "cssclasses": "multitext",
    "tags": "tags",
    "year": "number",
    "favorite": "checkbox",
    "date": "date",
    "time": "datetime",
    "title": "text"
  }
}
```

Tessera should read this file leniently, preserve unknown keys and unknown type ids, and never rewrite it unless the user changes a type.

## 5. Search

### 5.1 Terms

| Syntax | Meaning |
| --- | --- |
| `a b` | Both words in the file (each matched independently). |
| `a OR b` | Either. `OR` is uppercase. |
| `a b OR c d` | `OR` binds loosest: `(a b) OR (c d)`. |
| `a (b OR c) d` | Parentheses group. |
| `-word`, `-(a b)` | Negation of a term or group. |
| `"exact phrase"` | Phrase. Escape inner quotes with `\"`. |
| `/regex/` | JavaScript-flavor regular expression; usable inside operators (`path:/\d{4}/`). |
| `[prop]` | Files that have property `prop`. |
| `[prop:value]` | Property equals value. Sub-queries allowed in both parts (`[status:Draft OR Published]`). |
| `[prop:null]` | Property exists with no value (not `""` or `[]`). |
| `[duration:>5]`, `[duration:<5]` | Numeric comparison; wrap the comparison in brackets or quotes. |

Search is case-insensitive by default. The toggle "Match case" enables case sensitivity. Content search covers notes and canvases; by default only paths and file names (not content) of other file types match, and `file:` or `path:` search any file.

### 5.2 Operators

| Operator | Matches |
| --- | --- |
| `file:` | File name text. `file:.jpg`. |
| `path:` | Path text. `path:"Daily notes/2022-07"`. |
| `content:` | File content. |
| `match-case:` | Case-sensitive term. |
| `ignore-case:` | Case-insensitive term. |
| `tag:` | Tag, with or without `#`; includes nested children. `tag:#work`. |
| `line:` | At least one line matches all terms. `line:(mix flour)`. `-line:` negates. |
| `block:` | All terms in the same block. Slower (parses Markdown). |
| `section:` | All terms in the same section (between headings). |
| `task:` | Terms in a task block. |
| `task-todo:` | Terms in an uncompleted task. |
| `task-done:` | Terms in a completed task. |
| `linktype:` | Notes with at least one link of a type (see `docs/TYPED_LINKS.md`). `linktype:supports`, `linktype:"built on"`, `linktype:*` for any typed link. Add a target to narrow to links pointing at a note: `linktype:supports:[[Claim]]` or `linktype:supports:"Claim"`. Types and targets ignore case and accents. |
| `backlinktype:` | Notes that are the target of a link of a type. `backlinktype:refutes`, `backlinktype:*`. |

Operators accept a nested term in parentheses: `task:(call OR email)`.

### 5.3 UI

- Sort: file name A-Z or Z-A, modified new to old or old to new, created new to old or old to new (default A-Z).
- Toggles: collapse results, show more context, explain search term. "Copy search results" and "Bookmark" are in the results menu.
- Empty query lists recent searches. Selected editor text prefills the term. Open with `Cmd+Shift+F`.
- Embedded results: a fenced code block with language `query` and the search term as body.

## 6. JSON Canvas 1.0 (jsoncanvas.org)

File: `.canvas`, JSON with two optional top-level arrays: `nodes` and `edges`. Nodes are ordered by ascending z-index (first is lowest). The reference typings add that implementations should keep unknown keys for forward compatibility.

Generic node fields:

| Field | Required | Type | Notes |
| --- | --- | --- | --- |
| `id` | yes | string | Unique. |
| `type` | yes | string | `text`, `file`, `link` or `group`. |
| `x`, `y` | yes | integer | Pixels. |
| `width`, `height` | yes | integer | Pixels. |
| `color` | no | canvasColor | See below. |

Type-specific fields:

| Type | Field | Required | Notes |
| --- | --- | --- | --- |
| `text` | `text` | yes | Plain text with Markdown syntax. |
| `file` | `file` | yes | Path in the system (vault-relative in Obsidian). |
| `file` | `subpath` | no | Starts with `#`; heading or block. |
| `link` | `url` | yes | |
| `group` | `label` | no | |
| `group` | `background` | no | Path to background image. |
| `group` | `backgroundStyle` | no | `cover` (fill), `ratio` (keep aspect), `repeat` (tile). The typings note the default is `cover`. |

Edge fields:

| Field | Required | Values |
| --- | --- | --- |
| `id` | yes | unique string |
| `fromNode` | yes | node id |
| `fromSide` | no | `top`, `right`, `bottom`, `left` |
| `fromEnd` | no | `none` (default), `arrow` |
| `toNode` | yes | node id |
| `toSide` | no | `top`, `right`, `bottom`, `left` |
| `toEnd` | no | `arrow` (default), `none` |
| `color` | no | canvasColor |
| `label` | no | string |

Colors (`canvasColor` is a string): either a hex value such as `"#FF0000"` or a preset number `"1"` red, `"2"` orange, `"3"` yellow, `"4"` green, `"5"` cyan, `"6"` purple. Preset RGB values are intentionally unspecified, so Tessera picks its own palette.

Obsidian mapping: line direction menu is nondirectional (`fromEnd` and `toEnd` both `none`), unidirectional (default: `toEnd: arrow`) and bidirectional (both `arrow`). Text-only cards are not indexed as backlinks until converted to a file. Folder drops create one file node per file. Base cards (a `.base` file node) can pin a view; the key name used for the pinned view in the file is unconfirmed.

Example:

```json
{
  "nodes": [
    {"id": "g1", "type": "group", "x": -300, "y": -460, "width": 610, "height": 200, "label": "JSON Canvas"},
    {"id": "f1", "type": "file", "file": "readme.md", "x": -280, "y": -200, "width": 570, "height": 560, "color": "6"},
    {"id": "t1", "type": "text", "text": "Learn more:\n\n- [Spec](spec/1.0.md)", "x": 40, "y": -440, "width": 250, "height": 160},
    {"id": "l1", "type": "link", "url": "https://jsoncanvas.org", "x": 360, "y": -400, "width": 400, "height": 400}
  ],
  "edges": [
    {"id": "e1", "fromNode": "f1", "fromSide": "right", "toNode": "t1", "toSide": "left", "label": "see"}
  ]
}
```

## 7. Bases (`.base` files)

A base is a YAML document, saved as `.base` or embedded in a fenced `base` block. Introduced in 1.9 (table and cards), list layout 1.10, map layout via the Maps plugin (needs 1.10), Kanban in 1.14, and `groupOrder` with the Group menu in 1.14.3. The file must be valid YAML conforming to the schema below. Data lives in the notes' properties; a base stores only configuration.

### 7.1 Top-level keys

| Key | Type | Purpose |
| --- | --- | --- |
| `filters` | filter | Global filter, applied to every view. Default: no filter, so all files in the vault. There is no `from` or `source`. |
| `formulas` | map name to string | Formula properties. Referenced as `formula.name`. |
| `properties` | map property to config | Per-property config. Only `displayName` is documented. Used for column headers; not used in filters or formulas. |
| `summaries` | map name to string | Custom summary formulas; `values` is the list of the column's values and the formula returns one value. |
| `views` | list | One entry per view. |

Filter grammar: a filter is a string (a statement) or an object with exactly one of `and`, `or`, `not`, each holding a list of filters or strings. A statement evaluates truthy or falsy: a comparison (`status != "done"`, `price > 2.1`) or a function call (`file.hasTag("x")`). `not` negates the whole group (results are excluded if any listed condition is true). Global and view filters combine with AND.

View entry keys:

| Key | Type | Notes |
| --- | --- | --- |
| `type` | string | `table`, `list`, `cards`, `kanban`, `map` (plugin-defined types allowed). |
| `name` | string | Display name; also the target of `![[File.base#View]]`. |
| `filters` | filter | View-only filter. |
| `groupBy` | `{property, direction}` | `direction` is `ASC` or `DESC`. Property names carry a prefix, such as `note.age`. |
| `groupOrder` | list | Manual group order and visibility. Only listed groups are shown, in order. Empty list hides all. Absent key shows all in `groupBy` order. `null` includes entries with no value. |
| `order` | list of property ids | Displayed columns or properties, in order (for example `file.name`, `note.age`, `formula.ppu`). |
| `limit` | number | Result limit (shown in the docs example). |
| `summaries` | map property to summary name | For example `formula.ppu: Average`. Per view. |

View-specific settings (row height, card size, image property, image fit, image aspect ratio, column width, list markers, indent properties, separator, map center, zoom bounds, marker coordinates, icon and color properties, tile URL, embedded height) are stored as extra keys in the view entry, but their key names are unconfirmed. The docs state that views may add keys and that plugin authors must avoid core keys. The sort configuration key (`sort`) and column widths are also unconfirmed. Tessera should preserve unknown view keys on write.

### 7.2 Property references

| Prefix | Meaning |
| --- | --- |
| (none) or `note.` | Frontmatter property: `price`, `note.price`, `note["price"]`. |
| `file.` | File property (any file type). |
| `formula.` | Another formula in the same base. No circular references. |
| `this` | Context file. In the main area: the base file. Embedded: the embedding note or canvas. In a sidebar: the active file. |

File properties: `file.name`, `file.basename`, `file.path`, `file.folder`, `file.ext`, `file.size`, `file.ctime`, `file.mtime`, `file.tags`, `file.links`, `file.embeds`, `file.backlinks` (slow, does not auto-refresh), `file.properties` (does not auto-refresh), `file.file` (file object for specific functions).

### 7.3 Types and operators

- Values: string (quoted), number, boolean (`true`, `false`), date, duration, list (`[1, 2]`, 0-based `x[0]`), object (`{"a": 1}`, `x.a` or `x["a"]`), link, URL, file, regular expression (`/abc/`, flags such as `g`).
- Arithmetic: `+ - * / %` and parentheses. Comparison: `== != > < >= <=`. Boolean: `! && ||`.
- Date arithmetic: add or subtract a duration string. Units: `y year years`, `M month months`, `d day days`, `w week weeks`, `h hour hours`, `m minute minutes`, `s second seconds`. `now() + "1 day"`, `file.mtime > now() - "1 week"`. Date minus date gives a duration. For duration math, the duration must be on the left: `duration('5h') * 2`.
- Wikilinks and URLs in frontmatter are recognized as Link and URL values. Links compare equal when they resolve to the same file (or have identical text if unresolved), and compare equal to a file object.
- Formula result types follow the expression. Formulas are stored as YAML strings, so text literals need nested quotes (`'if(price, price.toFixed(2) + " dollars")'`).
- Function semantics follow JavaScript.

### 7.4 Functions

Global:

| Function | Signature and behavior |
| --- | --- |
| `if` | `if(condition, trueResult, falseResult?)`; default else is `null`. |
| `now`, `today` | Current datetime; today at midnight. |
| `date` | `date(string)`, format `YYYY-MM-DD HH:mm:ss`. |
| `duration` | `duration(string)`. |
| `number` | Coerces: dates to epoch milliseconds, booleans to 1 or 0, strings parsed (error if invalid). |
| `min`, `max` | Over numbers. |
| `random` | 0 to 1, refreshed on view load. |
| `link` | `link(path or file, display?)`; returns a URL value for URLs. |
| `file` | `file(path or link or file)`. |
| `image`, `icon` | Render an image or a Lucide icon. |
| `html`, `escapeHTML` | Render HTML from a string; escape HTML. |
| `list` | Wraps a non-list in a list. |

Any: `isTruthy()`, `isType("string")`, `toString()`.

Date: fields `year month day hour minute second millisecond`; `date()`, `format(momentFormat)`, `time()`, `relative()`, `isEmpty()`.

String: field `length`; `contains`, `containsAll`, `containsAny`, `startsWith`, `endsWith`, `isEmpty`, `lower`, `title`, `trim`, `repeat`, `reverse`, `slice(start, end?)`, `split(sep or regex, n?)`, `replace(pattern, replacement)` (string pattern replaces all; regex honors the `g` flag; `$1` captures).

Number: `abs`, `ceil`, `floor`, `round(digits?)`, `toFixed(precision)` (returns string), `isEmpty`.

List: field `length`; `contains`, `containsAll`, `containsAny`, `filter(expr)`, `map(expr)`, `reduce(expr, initial)`, `flat`, `join(sep)`, `reverse`, `slice`, `sort`, `unique`, `isEmpty`. Inside `filter` and `map`, `value` and `index` are bound; inside `reduce`, `acc` is also bound.

Link: `asFile()`, `linksTo(file)`. URL: String functions only.

File: fields `name basename path folder ext size properties tags links ctime mtime`; `asLink(display?)`, `hasLink(file or path)`, `hasProperty(name)`, `hasTag(...tags)` (any of; includes nested), `inFolder(folder)` (includes subfolders).

Object: `isEmpty()`, `keys()`, `values()`. Regexp: `matches(string)`.

Linked-note lookups: `project.asFile().properties.status`; rollups: `tasks.map(value.asFile().properties.hours).reduce(acc + value, 0)`.

### 7.5 Default summaries

| Name | Input | Meaning |
| --- | --- | --- |
| Average, Min, Max, Sum, Range, Median, Stddev | Number | Standard statistics (Range is max minus min). |
| Earliest, Latest, Range | Date | Oldest, newest, difference. |
| Checked, Unchecked | Boolean | Counts of true and false. |
| Empty, Filled, Unique | Any | Counts of empty, non-empty and distinct values. |

### 7.6 Layout notes

- Table: row height short, medium, tall or extra tall; per-column summaries (shown at the bottom, or atop each group); cell selection, copy and paste, undo.
- Cards: card size, optional cover image from a property (an attachment link, an external URL or a hex color), image fit (cover or contain), image aspect ratio (default 1:1).
- List: markers (bullets, numbers or none), indent properties, separator (default comma). The first property in order is the primary item.
- Kanban (1.14+): requires `groupBy`; empty values go to a "None" column; dragging a card rewrites the grouped property (Markdown notes only; grouping by `file.folder` moves the file); cannot move cards when grouped by a formula or file property other than `file.folder`. First property is the card title.
- Map: marker coordinates from a property holding `"lat, lng"` text or a two-item list (formula `[latitude, longitude]` works); marker icon (Lucide id) and color (CSS color or variable) properties; tile URL (raster, vector or TileJSON).
- Toolbar actions: copy to clipboard (pasteable as a table), export CSV, search, new file in the current view. Dragging to edit properties writes to frontmatter.

### 7.7 Full example

```yaml
filters:
  or:
    - file.hasTag("tag")
    - and:
        - file.hasTag("book")
        - file.hasLink("Textbook")
    - not:
        - file.hasTag("book")
        - file.inFolder("Required Reading")
formulas:
  formatted_price: 'if(price, price.toFixed(2) + " dollars")'
  ppu: "(price / age).toFixed(2)"
  overdue: 'if(due_date < now() && status != "Done", "Overdue", "")'
properties:
  status:
    displayName: Status
  formula.formatted_price:
    displayName: "Price"
  file.ext:
    displayName: Extension
summaries:
  customAverage: 'values.mean().round(3)'
views:
  - type: table
    name: "My table"
    limit: 10
    groupBy:
      property: note.age
      direction: DESC
    filters:
      and:
        - 'status != "done"'
        - or:
            - "formula.ppu > 5"
            - "price > 2.1"
    order:
      - file.name
      - file.ext
      - note.age
      - formula.ppu
      - formula.formatted_price
    summaries:
      formula.ppu: Average
  - type: kanban
    name: Projects
    groupBy:
      property: note.status
      direction: ASC
    groupOrder:
      - Planned
      - In progress
      - Done
```

Note that the docs' own `customAverage` example calls `values.mean()`, which is not in the documented list functions. Treat `mean()` as unconfirmed.

## 8. Feature behaviors

### 8.1 Daily notes

- Opens today's note or creates it. Default name `YYYY-MM-DD`, empty note, root folder.
- Options: date format (Moment tokens; slashes make subfolders, for example `YYYY/MMMM/YYYY-MMM-DD` gives `2023/January/2023-Jan-01`), new file location, template file.
- Template variables in the daily template: `{{date:YYYY-MM-DD}}` and the others from Templates.
- Related URI: `obsidian://daily?vault=V` plus `new`-style parameters (`content`, `append`, `heading`).
- Unconfirmed: "Open daily note on startup" option, and `.obsidian/daily-notes.json` keys (recalled as `format`, `folder`, `template`).

### 8.2 Templates

| Variable | Replaced with | Default format |
| --- | --- | --- |
| `{{title}}` | Title (file name) of the active note. | |
| `{{date}}` | Today's date. | `YYYY-MM-DD` |
| `{{time}}` | Current time. | `HH:mm` |
| `{{date:FORMAT}}` | Date with a Moment.js format string. | |
| `{{time:FORMAT}}` | Time with a Moment.js format string. | |

- Defaults for date and time are configurable in the plugin settings (Date format, Time format). Moment tokens: see momentjs.com display format.
- Settings: template folder location. Commands: "Templates: Insert template", "Insert current date", "Insert current time". Insertion goes at the cursor (or the last cursor position if the cursor is not in the body).
- Template properties merge into the note's existing frontmatter. Quote variables in YAML (`date: "{{date}}"`) so the Properties UI does not overwrite them; edit templates in Source mode.
- `{{date}}` and `{{time}}` also work in Daily notes and Unique note creator templates.
- Unconfirmed: `.obsidian/templates.json` keys (recalled as `folder`, `dateFormat`, `timeFormat`).

### 8.3 Unique note creator

- Command "Create new unique note"; default name is a timestamp, 12 digits in the docs example (`202401010945` for 2024-01-01 09:45). On collision the next available timestamp is used.
- Settings: new file location (unconfirmed), timestamp format (unconfirmed, the example implies `YYYYMMDDHHmm`), template file.
- URI action `unique`.

### 8.4 Bookmarks

The docs describe behavior only. Item kinds: file, folder, graph, search, heading, block, URL, and groups that nest items. Each item has an optional title. Removing a group removes everything in it.

Unconfirmed: the `.obsidian/bookmarks.json` shape. Recalled form:

```json
{
  "items": [
    {"type": "file", "path": "Note.md", "title": "optional"},
    {"type": "file", "path": "Note.md", "subpath": "#Heading"},
    {"type": "folder", "path": "Projects"},
    {"type": "search", "query": "tag:#work"},
    {"type": "url", "url": "https://example.com"},
    {"type": "group", "title": "Group name", "items": []}
  ]
}
```

Item kinds and the `ctime` field are unconfirmed here; preserve unknown fields.

### 8.5 Workspaces

Stores open files and tabs plus sidebar width and visibility; "Manage workspace layouts" saves (same name overwrites), loads or deletes. The files `.obsidian/workspace.json` (live layout, rewritten whenever a file opens), `.obsidian/workspaces.json` (saved layouts) and `.obsidian/workspace-mobile.json` are named in the docs. Their internal schema is not documented (unconfirmed). Ribbon layout also lives in `workspace.json` and `workspace-mobile.json`. The docs suggest ignoring the workspace files in Git.

### 8.6 Slides

Valid for any Markdown note. Slide separator: `---` on its own line with blank lines around it. Standard Markdown inside slides. Navigation: arrow keys, Space, on-screen arrows; `Esc` or the close button ends the presentation. Whether `---` inside code blocks or frontmatter is skipped is unconfirmed (frontmatter is a reasonable exclusion).

### 8.7 Note composer

See section 1.2. The default behavior replaces the extracted text with a link.

### 8.8 File recovery

See section 1.2. Snapshots live under the global settings folder: macOS `~/Library/Application Support/obsidian`, Windows `%APPDATA%\Obsidian\`, Linux `$XDG_CONFIG_HOME/obsidian/` or `~/.config/obsidian/`. Storage layout is undocumented (unconfirmed).

### 8.9 Page preview, outline, word count, random note

- Page preview: popover on hover; modifier key needed in the editor; works from the file explorer, search and backlinks.
- Outline: headings tree only (not a table-of-contents render).
- Word count: words and characters of the active note, CJK-aware. Exact tokenization is unconfirmed.
- Random note: command only.

### 8.10 Slash commands

`/` at start of line or after whitespace. Fuzzy filter, arrows and `Enter` to run, `Esc` or `Space` to dismiss.

### 8.11 Quick switcher

- Open: `Cmd+O` (macOS), "Open Quickly..." in the File menu, or the plus button in the mobile navigation bar when not editing.
- Search by file name or alias with fuzzy matching (letters in order, gaps allowed: `dn` matches "Daily notes").
- `Enter` opens; if nothing matches, `Enter` creates a note with that name; `Shift+Enter` forces creation of the exact name even when matches exist; `Cmd+Enter` opens in a new tab.
- Empty query lists recent notes. Down then `Enter` toggles between the last two notes.
- Excluded files rank lower.

### 8.12 Command palette

`Cmd+P`. Fuzzy search, recents first since 1.8.3, pinned commands, hotkeys shown beside commands.

### 8.13 URI scheme (useful for interop)

`obsidian://open|new|daily|unique|search|choose-vault` with parameters `vault` (name or 16-character id), `file`, `path` (absolute path), `paneType` (`tab`, `split`, `window`), `content`, `clipboard`, `silent`, `append`, `prepend`, `heading`, `spacing` (`auto`, `newline`, `inline`), `overwrite`, `x-success`, `x-error`. Shorthands: `obsidian://vault/<vault>/<note>` and `obsidian:///abs/path`. Values must be percent-encoded (`/` as `%2F`). Heading and block targets use `Note%23Heading` and `Note%23%5EBlock`.

## 9. Configuration folder

Default name `.obsidian`, in the vault root. "Override config folder" (Settings, Files and links) selects another name that starts with a dot; settings do not migrate, and the old folder stays. It is hidden by default in file managers.

### 9.1 Confirmed contents

| Path | Notes |
| --- | --- |
| `.obsidian/` | Per-vault settings: hotkeys, themes, community plugins and more. |
| `.obsidian/workspace.json` | Current layout; also holds ribbon layout. |
| `.obsidian/workspaces.json` | Saved workspace layouts. |
| `.obsidian/workspace-mobile.json` | Mobile layout and ribbon. |
| `.obsidian/snippets/*.css` | CSS snippets; enabled individually. |
| `.obsidian/themes/<Name>/manifest.json` and `theme.css` | Installed themes; the folder name must equal the manifest `name`. |
| `.obsidian/plugins/<id>/` | Community plugins; each has a `manifest.json` (`id`, `name`, `version`, `minAppVersion`, `description`, `author`, `isDesktopOnly`, optional `authorUrl`, `fundingUrl`). |
| `.trash/` (vault root) | Used when "Deleted files" is set to Obsidian trash. |

The global settings folder (outside the vault) holds app-wide settings and File recovery snapshots. IndexedDB holds the metadata cache; "Rebuild vault cache" regenerates it, so Tessera must not depend on that cache and should rebuild its own index from files.

### 9.2 Unconfirmed files and keys

The public docs name no other file in `.obsidian/` and define no JSON schema for these. Everything below is recalled convention and must be validated:

| File | Likely content |
| --- | --- |
| `app.json` | Editor and file settings (see key table). |
| `appearance.json` | Theme name (`cssTheme`), enabled snippets (`enabledCssSnippets`), `baseFontSize`, `accentColor`, color scheme. |
| `core-plugins.json` | Plugin id to enabled mapping (or an id list; shape varies by version). |
| `community-plugins.json` | List of enabled community plugin ids. |
| `hotkeys.json` | Command id to list of `{modifiers, key}`. |
| `daily-notes.json`, `templates.json`, `bookmarks.json`, `types.json` | See sections 8 and 4.5. |
| `graph.json` | Graph filters, groups, display and force settings. |

UI settings that exist per the docs, with unconfirmed key names:

| UI setting (confirmed) | Probable key (unconfirmed) | Values (unconfirmed) |
| --- | --- | --- |
| Default location for new notes | `newFileLocation` (+ `newFileFolderPath`) | `root`, `current`, `folder` |
| Default location for new attachments | `attachmentFolderPath` | `/`, `./`, `./sub`, or a folder path |
| New link format | `newLinkFormat` | `shortest`, `relative`, `absolute` |
| Use Wikilinks | `useMarkdownLinks` (inverse) | boolean |
| Automatically update internal links | `alwaysUpdateLinks` | boolean |
| Deleted files | `trashOption` | `system`, `local`, `none` |
| Show all file types | `showUnsupportedFiles` | boolean |
| Strict line breaks | `strictLineBreaks` | boolean |
| Default editing mode | `livePreview` | boolean |
| Default view for new tabs | `defaultViewMode` | `source`, `preview` |
| Properties in document | `propertiesInDocument` | `visible`, `hidden`, `source` |
| Readable line length | `readableLineLength` | boolean |
| Excluded files | `userIgnoreFilters` | list of path or regex strings |
| Indent using tabs | `useTab` | boolean |
| Vim key bindings | `vimMode` | boolean |

Tessera should treat these as hints only: read leniently, write only keys it owns, and keep all other keys untouched when saving.

## 10. Default hotkeys and mobile conventions

### 10.1 macOS hotkeys confirmed in the docs

| Action | Keys |
| --- | --- |
| Command palette | `Cmd+P` |
| Quick switcher | `Cmd+O` |
| New note | `Cmd+N` |
| Toggle Reading view and Editing view | `Cmd+E` |
| New tab | `Cmd+T` |
| Reopen closed tab | `Cmd+Shift+T` |
| Next, previous tab | `Ctrl+Tab`, `Ctrl+Shift+Tab` |
| Tab 1 to 8, last tab | `Cmd+1` to `Cmd+8`, `Cmd+9` |
| Search vault | `Cmd+Shift+F` |
| Find in note | `Cmd+F` |
| Find and replace in note | `Cmd+Option+F` |
| Add file property | `Cmd+;` |
| Bold, italic | `Cmd+B`, `Cmd+I` |
| Paste without formatting (and without HTML conversion) | `Cmd+Shift+V` |
| Rename active note | `F2` |
| Delete current line | `Cmd+Shift+K` (no selection) |
| Copy or cut current paragraph | `Cmd+C`, `Cmd+X` with no selection |
| Zoom editor font | `Cmd`+scroll or pinch |
| Open link in new tab, tab group, window | `Cmd`-click, `Cmd+Option`-click, `Cmd+Option+Shift`-click (add `Shift` for new tab in Source mode) |
| Canvas: zoom to fit, zoom to selection | `Shift+1`, `Shift+2` |
| Canvas: duplicate while dragging | `Option`+drag |

Text editing (OS-level, not customizable): `Option+Backspace` deletes a word, `Cmd+Backspace` deletes to line start, `Cmd+Arrows` move to line or note ends, `Fn+Up/Down` page.

Unconfirmed defaults, recalled and not in public docs: `Cmd+,` settings, `Cmd+W` close tab, `Cmd+K` insert external link, `Cmd+Enter` toggle checkbox, `Cmd+]` and `Cmd+[` indent and unindent, `Cmd+Option+Left/Right` navigate back and forward, `Cmd+\` split. Windows and Linux map `Cmd` to `Ctrl`; the docs state `Ctrl+H` for replace on those systems.

User-set hotkeys are stored per command, multiple per command are allowed, and displayed in US-layout notation but matched on physical keys.

### 10.2 Mobile conventions

- Navigation bar (when not editing): back, forward, a center plus button (equals Quick switcher: create or find a note), a tab counter box (switch tabs, open a new tab) and an Open menu button holding the ribbon actions. There is no ribbon on mobile.
- Mobile toolbar (when editing): a row of icons above the keyboard, scrollable by swipe. Configurable (reorder, remove, add; can include any command, such as "Change theme"). A "Toggle keyboard" option swaps toolbar for navigation bar.
- Quick Action: pull down from the top of the screen to run one configured command; defaults to Command palette.
- Sidebars are collapsed by default; swipe left or right, tap the left sidebar icon, or run "Toggle left" and "Toggle right".
- Settings open as a sheet. More options menu is a trimmed set (view switch, rename, move, merge, add property, find, copy path, version history, linked view, close, pin, share, delete).
- Word count appears at the top of the right sidebar. Context menus on press and hold. Canvas on mobile: drag to pan, pinch to zoom, touch and hold to add or select.
- Platform extras (iOS): widgets, Quick Capture (including voice capture) and Shortcuts; Siri integration. The Android page was not reviewed in detail.
- Settings: Full screen mode (phones), floating navigation, quick action, toolbar and ribbon-menu configuration, font scaling from system text size.
- PDF export works on mobile since 1.15; canvas image export and in-PDF search are desktop only.

## 11. Theming model

### 11.1 Layers

1. Base theme: built-in light and dark schemes, selected by "Base color scheme" (adapt to system, light or dark). The root element carries a theme class (`.theme-light` or `.theme-dark`) that themes target to set variables per scheme.
2. Community theme: a folder `.obsidian/themes/<Name>/` with `manifest.json` (`name`, `version`, `minAppVersion`, `author`, optional `authorUrl`, `fundingUrl`) and `theme.css`. Only one theme is active.
3. CSS snippets: any number of `.css` files in `.obsidian/snippets/`, each toggled on or off. Changes apply on save; "Reload snippets" refreshes the list.
4. Per-note classes: the `cssclasses` property adds classes to a note.

Tessera can mirror this layering and file layout, so a vault opened in either app keeps its snippet list. Use your own stylesheet; do not copy theirs.

### 11.2 Variable families (names confirmed, defaults shown where documented)

| Family | Variables |
| --- | --- |
| Base palette | `--color-base-00` to `--color-base-100` (steps 00, 05, 10, 20, 25, 30, 35, 40, 50, 60, 70, 100) |
| Accent | `--accent-h`, `--accent-s`, `--accent-l` (defaults 258, 88%, 66%) combine into `--color-accent`, `--color-accent-1`, `--color-accent-2` |
| Extended colors | `--color-red`, `-orange`, `-yellow`, `-green`, `-cyan`, `-blue`, `-purple`, `-pink` (RGB variants deprecated since 1.13; use `color-mix()`) |
| Surfaces | `--background-primary`, `-primary-alt`, `-secondary`, `-secondary-alt`, `--background-modifier-hover`, `-border`, `-border-hover`, `-border-focus`, `-error`, `-success`, `-message`, `-form-field` |
| Interactive | `--interactive-normal`, `-hover`, `-accent`, `-accent-hover` |
| Text | `--text-normal`, `-muted`, `-faint`, `-on-accent`, `-success`, `-warning`, `-error`, `-accent`, `--text-selection`, `--text-highlight-bg`, `--caret-color` |
| Fonts | `--font-interface-theme`, `--font-text-theme`, `--font-monospace-theme`; sizes `--font-text-size` (16px), `--font-smallest`, `--font-smaller`, `--font-small`, `--font-ui-smaller` (12px), `-small` (13px), `-medium` (15px), `-large` (20px); weights `--font-thin` to `--font-black` (100 to 900); `--bold-modifier`, `--bold-weight`, `--bold-color`, `--italic-color`; `--line-height-normal` (1.5), `--line-height-tight` (1.3); `--p-spacing`, `--heading-spacing` |
| Spacing | 4 px grid `--size-4-1` (4px) to `--size-4-18` (72px); 2 px grid `--size-2-1` to `--size-2-3` |
| Radii | `--radius-s` 4px, `-m` 8px, `-l` 12px, `-xl` 16px |
| Borders and layers | `--border-width` (1px); `--layer-cover` 5, `-sidedock` 10, `-status-bar` 15, `-popover` 30, `-slides` 45, `-modal` 50, `-notice` 60, `-menu` 65 |
| Editor groups | Block, blockquote, callout, code, embed, file, footnote, headings (`--h1-color` etc.), horizontal rule, inline title, link, list, properties, table, tag (`--tag-color`, `--tag-background`, `--tag-radius`, ...), Bases |
| Component groups | Button, checkbox, color input, dialog, dragging, indentation guides, modal, multi-select, navigation, popover, slider, tabs, text input, toggle |
| Window and plugin groups | Divider, ribbon, scrollbar, status bar, window frame, workspace, vault profile, sidebar; Canvas, file explorer, graph, search |
| Callouts | `--callout-color`, `-icon`, `-border-width`, `-border-opacity`, `-padding`, `-radius`, `-blend-mode`, `-title-color`, `-title-padding`, `-title-size`, `-title-weight`, `-content-padding`, `-content-background`; per-type `--callout-info`, `-tip`, `-warning`, `-bug` and others |

Design guidance from the docs: themes override variables on `.theme-light` and `.theme-dark` and avoid complex selectors; plugins reuse the variables for native look; use `--size-*` for spacing and `--font-ui-*` for chrome versus `--font-*` for content.

### 11.3 Suggested Tessera scope

- Ship light and dark schemes driven by a variable set with the same family names, so existing snippets partly work. Compatibility with exact variable semantics is unconfirmed beyond the names listed.
- Support loading `.obsidian/snippets/*.css`, `.obsidian/themes/*/theme.css`, the `cssclasses` property, and the `data-callout` hook for custom callouts.
- Settings to mirror: color scheme, accent color, interface, text and monospace fonts, font size (saved per device), translucent window (macOS only, optional), custom app icon.

## 12. Items needing verification against real vaults

- Exact link-resolution tie-breaks (section 2.2) and case sensitivity.
- Which task characters count as complete.
- `types.json`, `bookmarks.json`, `daily-notes.json`, `templates.json`, `hotkeys.json`, `app.json`, `appearance.json`, `core-plugins.json`, `workspace.json` schemas.
- Bases per-view setting key names, sort key and `mean()` support.
- `important` callout (tip alias or separate type).
- Mermaid versus Pele renderer differences.
- Default state (on or off) of each core plugin on a fresh vault.
