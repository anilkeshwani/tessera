# Keyboard shortcuts

Tessera's default shortcuts follow VS Code on macOS first, with the Windows and Linux column following VS Code's Windows keys. Developer shortcuts are the base: `Cmd+P` quick open, `Cmd+Shift+P` command palette, `Cmd+K` chords, `Cmd+\` split, `Cmd+Shift+E` explorer, `Cmd+Shift+F` search. Four rules settle the cases where VS Code and writing tools disagree. (1) Where a key means different things in different places, a `when` context decides: `Cmd+B` is bold while the editor has focus and toggles the left sidebar elsewhere, and `Cmd+K Cmd+B` toggles it from anywhere. (2) Universal writing conventions stay when VS Code has no equivalent: `Cmd+B` bold, `Cmd+I` italic, `Cmd+Shift+X` strikethrough, `Cmd+Shift+7`/`8`/`9` for numbered list, bullet list and checklist, `Cmd+Option+1` to `6` for headings. (3) Notes-app commands go under the `Cmd+K` chord prefix so they never take a single-key slot from VS Code (`Cmd+K D` daily note, `Cmd+K T` insert template, `Cmd+K G` local graph, `Cmd+K B` bookmark). (4) No default may collide with a macOS system shortcut, an Electron menu role or a text-input basic, and no two defaults may share a key in the same context. Everything is user-editable, and a bundled "Obsidian keymap" preset restores the previous defaults.

Status: this document is the design. It changes no source. Section 8 lists the files to change.

Sources (fetched 2026-12-03):

- https://code.visualstudio.com/docs/getstarted/keybindings (rule format, `-command` removal, chord syntax, shortcut editor)
- https://code.visualstudio.com/docs/reference/default-keybindings (macOS and Windows/Linux defaults)
- https://code.visualstudio.com/shortcuts/keyboard-shortcuts-macos.pdf (macOS reference card, linked from the keybindings page as https://go.microsoft.com/fwlink/?linkid=832143)
- https://code.visualstudio.com/docs/configure/custom-layout (secondary sidebar `Cmd+Option+B`, Zen mode)
- https://code.visualstudio.com/docs/getstarted/userinterface (tab switching, Go to Line, Go to Symbol, editor group focus)

The default-keybindings page and the PDF disagree in two places: the PDF lists `Ctrl+Shift+Tab` for editor history and `Cmd+G` for find next, and the page lists `Ctrl+Tab`. This scheme uses the page. Bindings marked † are VS Code defaults that none of the fetched pages state (`Cmd+J`, `Ctrl+1` to open the first tab, `Cmd+Option+T` close others, `Cmd+K Shift+Enter` pin, `Cmd+K Cmd+\` split orthogonal). They come from memory of VS Code's default keybindings file and should be checked in VS Code's "Open Default Keyboard Shortcuts (JSON)" before implementation.

## 1. Inventory

The registry holds 157 static commands (`id` values below), plus whatever plugins register at runtime through `src/features/customize/plugins/api.ts`. Counts by origin:

| Origin | File | Commands |
| --- | --- | --- |
| Core commands | `src/features/core/coreCommands.ts` | 41 |
| Palette, switcher, explorer, search, graph | `commandPalette.tsx`, `quickSwitcher.tsx`, `fileExplorer.tsx`, `panes/search/index.tsx`, `graph/index.tsx` | 8 |
| Editor | `src/editor/commands.ts` | 47 |
| Canvas, Bases | `features/canvas/index.ts`, `features/bases/register.tsx` | 5 |
| Workflow features (daily, templates, unique, composer, random, recovery, workspaces, slides, audio, web viewer, import and export, URI) | `features/workflow/*/index.tsx`, manifests in `features/lazyFeatures.ts` | 30 |
| Sidebar panes and bookmarks | `features/panes/*/index.tsx` | 14 |
| Sync | `features/sync/feature.tsx` | 4 |
| Customize (themes, snippets, plugins, Obsidian import) | `features/customize/*/index.tsx` | 8 |
| Native menu accelerators | `electron/menu.ts` | 17 menu entries that send a command id; none is a command |

Current bindings live in three places that overlap:

- `hotkeys` on a `Command` (registry, runs from a capture-phase `keydown` handler in `src/bootstrap.ts`). Lazy features repeat the hotkeys in `src/features/lazyFeatures.ts` manifests, and `tests/unit/lazy_features_manifest.test.ts` keeps both copies equal.
- Accelerators in `electron/menu.ts`. They are labels only (`registerAccelerator: false`) and are written by hand, so user overrides never reach them.
- CodeMirror keymaps in `src/editor/cm/setup.ts` (`defaultKeymap`, `historyKeymap`, `searchKeymap`, `foldKeymap`, `closeBracketsKeymap`, `completionKeymap`), filtered through a hand-kept `COMMAND_KEYS` set that drops CodeMirror's own binding when a command owns the key.

Findings from the inventory that the scheme fixes:

- Dead keys. `COMMAND_KEYS` drops `Mod-Enter`, `Mod-Alt-[`, `Mod-Alt-]`, `Shift-Alt-ArrowUp`, `Mod-Shift-\` and `Mod-h` from CodeMirror, but no command binds them (insert blank line, fold, unfold, copy line up and jump to bracket therefore have no shortcut at all).
- Shadowed key. `graph:open` on `Mod+G` wins in the capture phase, so CodeMirror's Find Next (`Mod-g`, `Mod-Shift-g`) never fires in the editor.
- macOS-reserved key. `workspace:next-tab` and `workspace:previous-tab` bind `Cmd+Tab` and `Cmd+Shift+Tab`, which macOS never delivers to an app.
- Duplicate commands. `app:reveal-in-explorer` and `file-explorer:reveal-active-file` do the same thing. `app:new-note` and `workspace:new-tab` overlap with `app:new-note-tab`.
- Keymap-only actions (not commands, so they cannot be rebound, listed in the palette or searched in the editor): CodeMirror cursor movement, selection, `Mod-d` select next occurrence, `Mod-Shift-l` select all occurrences, `Mod-Alt-ArrowUp`/`ArrowDown` add cursor, `Mod-u` undo selection, `Mod-z` and `Mod-Shift-z` history, `Mod-g` find next, `Mod-Alt-g` go to line, `Mod-Shift-v` plain paste (`src/editor/cm/paste.ts`), Enter, Tab and Backspace list handling, and the find panel keys in `src/editor/cm/searchPanel.ts`. The canvas handles `Delete`, `Backspace`, `Escape`, `Enter`, `Mod+Z`, `Mod+Shift+Z`, `Mod+Y`, `Mod+A`, `Mod+D`, `Mod+G`, `Shift+1`, `Shift+2`, `+`, `-` and arrows in `CanvasView.tsx`. The file explorer handles arrows, `Home`, `End`, `Enter`, `F2`, `Delete`, `Backspace` and `Mod+A` in `fileExplorer.tsx`.
- Mouse gestures with shortcut semantics: CodeMirror adds a cursor on `Cmd+click` (macOS) while Tessera uses `Cmd+click` to follow links; `Alt+drag` is a rectangular selection.

## 2. Command tables

Conventions for all tables:

- Keys are written for the platform column they appear in. `Mod` is not used here: macOS shows `Cmd`, Windows and Linux show `Ctrl`. A chord is two keystrokes separated by a space (`Cmd+K Cmd+S`).
- "When" uses VS Code's context-key syntax. A dash means the binding is global. The contexts are defined in section 4.
- "VS Code equivalent" names the VS Code command with its macOS key as published. "Tessera" means VS Code has no equivalent. † marks keys not found in the fetched pages.
- "Change" compares with the current default. "None" means the same key as today. A command with no binding in both columns is deliberately unbound: reachable from the command palette and the shortcut editor.
- Windows and Linux match VS Code's Windows keys. Differences on Linux: Back is `Ctrl+Alt+-` and Forward is `Ctrl+Shift+-`; Copy Line Down/Up is `Ctrl+Shift+Alt+Down`/`Up`; Insert Cursor Above/Below is `Shift+Alt+Up`/`Down`.
- Ids marked **new** do not exist yet (section 5).

### General

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `command-palette:open` | Open command palette | `Cmd+Shift+P`, `F1` | `Ctrl+Shift+P`, `F1` | - | Show All Commands (⇧⌘P, F1) | Changed (was `Cmd+P`) |
| `app:open-settings` | Open settings | `Cmd+,` | `Ctrl+,` | - | Open Settings (⌘,) | None |
| `app:open-hotkeys` **new** | Open keyboard shortcuts | `Cmd+K Cmd+S` | `Ctrl+K Ctrl+S` | - | Open Keyboard Shortcuts (⌘K ⌘S) | New command |
| `app:open-hotkeys-json` **new** | Open keyboard shortcuts (JSON) | unbound | unbound | - | Open Keyboard Shortcuts (JSON), unbound | New command |
| `theme:toggle` | Toggle light and dark theme | `Cmd+K Cmd+T` | `Ctrl+K Ctrl+T` | - | Select Color Theme (⌘K ⌘T) | New binding |
| `theme:use-system` | Use system theme | unbound | unbound | - | Tessera | None |
| `themes:reload` | Themes: reload themes | unbound | unbound | - | Tessera | None |
| `themes:open-folder` | Themes: open themes folder | unbound | unbound | - | Tessera | None |
| `snippets:reload` | CSS snippets: reload snippets | unbound | unbound | - | Tessera | None |
| `snippets:new` | CSS snippets: new snippet | unbound | unbound | - | Tessera | None |
| `snippets:open-folder` | CSS snippets: open snippets folder | unbound | unbound | - | Tessera | None |
| `plugins:reload` | Plugins: reload all plugins | unbound | unbound | - | Developer: Reload Window, unbound | None |
| `plugins:open-folder` | Plugins: open plugins folder | unbound | unbound | - | Tessera | None |
| `obsidian-import:run` | Import settings from Obsidian | unbound | unbound | - | Tessera | None |
| `sync:now` | Sync: Sync now | `Cmd+K S` | `Ctrl+K S` | - | Tessera (Windows `Ctrl+K S` is Save All, which Tessera lacks) | New binding |
| `sync:setup` | Sync: Set up or edit connection | unbound | unbound | - | Tessera | None |
| `sync:activity` | Sync: Show activity | unbound | unbound | - | Tessera | None |
| `sync:file-history` | Sync: Show history of the current note | unbound | unbound | - | Timeline (unbound) | None |

### Navigation

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `switcher:open` | Open quick switcher | `Cmd+P` | `Ctrl+P` | - | Go to File (⌘P) | Changed (was `Cmd+O`) |
| `editor:go-to-heading` **new** | Go to heading | `Cmd+Shift+O` | `Ctrl+Shift+O` | markdown leaf | Go to Symbol (⇧⌘O) | New command |
| `editor:go-to-line` **new** | Go to line | `Ctrl+G` | `Ctrl+G` | markdown leaf | Go to Line (⌃G) | New command (CodeMirror `Mod-Alt-g` is unreachable today) |
| `app:go-back` | Navigate back | `Ctrl+-` | `Alt+Left` | - | Go Back (⌃-) | Changed (was `Cmd+Alt+Left`) |
| `app:go-forward` | Navigate forward | `Ctrl+Shift+-` | `Alt+Right` | - | Go Forward (⌃⇧-) | Changed (was `Cmd+Alt+Right`) |
| `editor:follow-link` | Follow link under cursor | `F12` | `F12` | `editorTextFocus` | Go to Definition (F12) | Changed (was `Alt+Enter`) |
| `editor:follow-link-new-tab` | Open link under cursor in new tab | `Cmd+Alt+Enter` | `Ctrl+Alt+Enter` | `editorTextFocus` | Tessera | None |
| `editor:follow-link-split` | Open link under cursor to the right | `Cmd+K F12` | `Ctrl+K F12` | `editorTextFocus` | Open Definition to the Side (⌘K F12) | New binding |
| `editor:peek-link` **new** | Preview link under cursor (hover) | `Option+F12` | `Alt+F12` | `editorTextFocus` | Peek Definition (⌥F12) | New command |
| `random-note:open` | Random note: Open random note | unbound | unbound | - | Tessera | None |

### Tabs and panes

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `workspace:new-tab` | New tab | `Cmd+T` | `Ctrl+T` | - | Tessera (VS Code `Cmd+T` is Show All Symbols) | None |
| `workspace:close` | Close current tab | `Cmd+W` | `Ctrl+W` | - | Close Editor (⌘W) | None |
| `workspace:close-others` | Close all other tabs | `Cmd+Option+T` | `Ctrl+Alt+T` | - | Close Other Editors (⌥⌘T †) | New binding |
| `workspace:close-all` **new** | Close all tabs | `Cmd+K Cmd+W` | `Ctrl+K Ctrl+W` | - | Close All (⌘K ⌘W) | New command |
| `workspace:close-group` **new** | Close tab group | `Cmd+K W` | `Ctrl+K W` | - | Close Group (⌘K W) | New command |
| `workspace:undo-close-pane` | Reopen closed tab | `Cmd+Shift+T` | `Ctrl+Shift+T` | - | Reopen Closed Editor (⇧⌘T) | None |
| `workspace:next-tab` | Go to next tab | `Ctrl+Tab`, `Cmd+Option+Right` | `Ctrl+Tab`, `Ctrl+PageDown` | - | Navigate Editor Group History (⌃Tab); Next Editor (⌥⌘→) | Changed (was `Ctrl+Tab`, `Cmd+Tab`, `Cmd+PageDown`) |
| `workspace:previous-tab` | Go to previous tab | `Ctrl+Shift+Tab`, `Cmd+Option+Left` | `Ctrl+Shift+Tab`, `Ctrl+PageUp` | - | Navigate Editor Group History (⌃⇧Tab); Previous Editor (⌥⌘←) | Changed (was `Ctrl+Shift+Tab`, `Cmd+Shift+Tab`, `Cmd+PageUp`) |
| `workspace:goto-tab-1` to `workspace:goto-tab-8` (8 hidden commands) | Go to tab #1 to #8 | `Ctrl+1` to `Ctrl+8` | `Alt+1` to `Alt+8` | - | Open Editor at Index (⌃1 to ⌃8 †) | Changed (was `Cmd+1` to `Cmd+8`) |
| `workspace:goto-last-tab` | Go to last tab | `Ctrl+9` | `Alt+9` | - | Open Last Editor in Group (⌃0 †) | Changed (was `Cmd+9`) |
| `workspace:focus-group-1` to `workspace:focus-group-3` **new** (hidden) | Focus tab group 1 to 3 | `Cmd+1` to `Cmd+3` | `Ctrl+1` to `Ctrl+3` | - | Focus into First, Second, Third Editor Group (⌘1 to ⌘3) | New command |
| `workspace:split-right` | Split right | `Cmd+\` | `Ctrl+\` | - | Split Editor (⌘\) | None |
| `workspace:split-down` | Split down | `Cmd+K Cmd+\` | `Ctrl+K Ctrl+\` | - | Split Editor Orthogonal (⌘K ⌘\ †) | Changed (was `Cmd+Shift+\|`) |
| `workspace:focus-left` | Focus on tab group to the left | `Cmd+K Cmd+Left` | `Ctrl+K Ctrl+Left` | - | Focus into Editor Group on the Left (⌘K ⌘←) | Changed (was `Cmd+Ctrl+Left`) |
| `workspace:focus-right` | Focus on tab group to the right | `Cmd+K Cmd+Right` | `Ctrl+K Ctrl+Right` | - | Focus into Editor Group on the Right (⌘K ⌘→) | Changed (was `Cmd+Ctrl+Right`) |
| `workspace:focus-up` | Focus on tab group above | `Cmd+K Cmd+Up` | `Ctrl+K Ctrl+Up` | - | Focus Above Editor Group (⌘K ⌘↑ †) | Changed (was `Cmd+Ctrl+Up`) |
| `workspace:focus-down` | Focus on tab group below | `Cmd+K Cmd+Down` | `Ctrl+K Ctrl+Down` | - | Focus Below Editor Group (⌘K ⌘↓ †) | Changed (was `Cmd+Ctrl+Down`) |
| `workspace:move-tab-next-group` **new** | Move tab into next group | `Ctrl+Cmd+Right` | `Ctrl+Alt+Right` | - | Move Editor into Next Group (⌃⌘→) | New command |
| `workspace:move-tab-previous-group` **new** | Move tab into previous group | `Ctrl+Cmd+Left` | `Ctrl+Alt+Left` | - | Move Editor into Previous Group (⌃⌘←) | New command |
| `workspace:toggle-pin` | Toggle pin | `Cmd+K Shift+Enter` | `Ctrl+K Shift+Enter` | - | Pin Editor (⌘K ⇧Enter †) | New binding |
| `workspaces:save` | Workspaces: Save workspace layout | unbound | unbound | - | Tessera | None |
| `workspaces:load` | Workspaces: Load workspace layout | unbound | unbound | - | Tessera | None |
| `workspaces:manage` | Workspaces: Manage workspace layouts | unbound | unbound | - | Tessera | None |

### Sidebars and panes

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `app:toggle-left-sidebar` | Toggle left sidebar | `Cmd+B`; `Cmd+K Cmd+B` | `Ctrl+B`; `Ctrl+K Ctrl+B` | `!editorTextFocus` for `Cmd+B`; the chord is global | Toggle Primary Side Bar (⌘B) | Changed (was `Cmd+Shift+{`) |
| `app:toggle-right-sidebar` | Toggle right sidebar | `Cmd+Option+B` | `Ctrl+Alt+B` | - | Toggle Secondary Side Bar (⌥⌘B) | Changed (was `Cmd+Shift+}`) |
| `backlinks:open` | Backlinks: show backlinks pane | `Cmd+Shift+B` | `Ctrl+Shift+B` | - | Tessera (VS Code `⇧⌘B` is Run Build Task, which Tessera lacks) | New binding |
| `outgoing-links:open` | Outgoing links: show outgoing links pane | unbound | unbound | - | Tessera | None |
| `tags-view:open` | Tags view: show tags | unbound | unbound | - | Tessera | None |
| `outline:open` | Outline: show outline | unbound | unbound | - | Outline view, unbound | None |
| `properties:open` | Properties view: show file properties | unbound | unbound | - | Tessera | None |
| `properties:open-vault` | Properties view: show all properties | unbound | unbound | - | Tessera | None |
| `footnotes:open` | Footnotes view: show footnotes | unbound | unbound | - | Tessera | None |
| `bookmarks:show` | Bookmarks: show bookmarks pane | unbound | unbound | - | Tessera | None |

There is no bottom panel today, so `Cmd+J` (Toggle Panel †) stays free. If a bottom panel arrives, bind `app:toggle-bottom-panel` to it.

### File explorer

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `file-explorer:open` | Show file explorer | `Cmd+Shift+E` | `Ctrl+Shift+E` | - | Show Explorer / Toggle Focus (⇧⌘E) | New binding |
| `file-explorer:reveal-active-file` | Reveal current file in navigation | `Cmd+K E` | `Ctrl+K E` | - | Reveal Active File in Explorer, unbound | New binding |
| `file-explorer:new-folder` | Create new folder | unbound | unbound | - | New Folder, unbound | None |
| `app:reveal-in-explorer` | Reveal file in file explorer | unbound | unbound | - | duplicate of `file-explorer:reveal-active-file`; remove in step 9 | None |
| `app:new-note` | Create new note | `Cmd+N` | `Ctrl+N` | - | New File (⌘N) | None |
| `app:new-note-tab` | Create new note in new tab | unbound | unbound | - | Tessera | None |
| `app:rename-file` | Rename file | `F2` | `F2` | not `explorerFocus` (the explorer renames inline) | Rename Symbol (F2); Explorer rename (Enter on macOS) | None |
| `app:delete-file` | Delete current file | `Cmd+Backspace` | `Delete` | `explorerFocus` | Explorer: Delete (⌘Backspace) | New binding |
| `app:move-file` | Move current file to another folder | unbound | unbound | - | Tessera | None |
| `app:duplicate-file` | Duplicate current file | unbound | unbound | - | Tessera | None |
| `app:copy-path` | Copy file path | `Cmd+K P` | `Ctrl+K P` | - | Copy Path of Active File (⌘K P) | New binding |
| `app:reveal-in-finder` **new** | Show file in the system file manager | `Cmd+K R` | `Ctrl+K R` | - | Reveal Active File in Finder (⌘K R) | New command (Electron `shell.showItemInFolder`) |

Local explorer keys (arrows, `Home`, `End`, `Enter` opens, `Cmd+Enter` opens in a new tab, `Cmd+A`) stay as list navigation in `fileExplorer.tsx` and are not commands. `Enter` opens a file (Obsidian behavior) where VS Code renames; `F2` renames in both.

### Editor: editing

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `editor:toggle-reading` | Toggle reading view | `Cmd+Shift+V` | `Ctrl+Shift+V` | markdown leaf | Toggle Markdown Preview (⇧⌘V) | Changed (was `Cmd+E`) |
| `editor:toggle-reading-side` **new** | Open reading view to the side | `Cmd+K V` | `Ctrl+K V` | markdown leaf | Open Preview to the Side (⌘K V) | New command |
| `editor:toggle-source` | Toggle live preview and source mode | `Cmd+K M` | `Ctrl+K M` | markdown leaf | Change Language Mode (⌘K M), closest analog | New binding |
| `editor:set-mode-live` (hidden) | Switch to live preview | unbound | unbound | - | Tessera | None |
| `editor:toggle-comment` | Toggle comment | `Cmd+/` | `Ctrl+/` | `editorTextFocus` | Toggle Line Comment (⌘/) | None |
| `editor:indent` | Indent list | `Cmd+]` | `Ctrl+]` | `editorTextFocus` | Indent Line (⌘]) | None |
| `editor:outdent` | Unindent list | `Cmd+[` | `Ctrl+[` | `editorTextFocus` | Outdent Line (⌘[) | None |
| `editor:move-line-up` | Move line up | `Option+Up` | `Alt+Up` | `editorTextFocus` | Move Line Up (⌥↑) | None |
| `editor:move-line-down` | Move line down | `Option+Down` | `Alt+Down` | `editorTextFocus` | Move Line Down (⌥↓) | None |
| `editor:duplicate-line` (rename to "Copy line down") | Copy line down | `Shift+Option+Down` | `Shift+Alt+Down` | `editorTextFocus` | Copy Line Down (⇧⌥↓) | None |
| `editor:copy-line-up` **new** | Copy line up | `Shift+Option+Up` | `Shift+Alt+Up` | `editorTextFocus` | Copy Line Up (⇧⌥↑) | New command (CodeMirror `copyLineUp`, dead today) |
| `editor:delete-line` | Delete line | `Cmd+Shift+K` | `Ctrl+Shift+K` | `editorTextFocus` | Delete Line (⇧⌘K) | None |
| `editor:insert-line-below` **new** | Insert line below | `Cmd+Enter` | `Ctrl+Enter` | `editorTextFocus` | Insert Line Below (⌘Enter) | New command (CodeMirror `insertBlankLine`, dead today) |
| `editor:insert-line-above` **new** | Insert line above | `Cmd+Shift+Enter` | `Ctrl+Shift+Enter` | `editorTextFocus` | Insert Line Above (⇧⌘Enter) | New command |
| `editor:fold` **new** | Fold at cursor | `Cmd+Option+[` | `Ctrl+Shift+[` | `editorTextFocus` | Fold (⌥⌘[) | New command (CodeMirror `foldCode`, dead today) |
| `editor:unfold` **new** | Unfold at cursor | `Cmd+Option+]` | `Ctrl+Shift+]` | `editorTextFocus` | Unfold (⌥⌘]) | New command |
| `editor:toggle-fold` | Toggle fold at cursor | `Cmd+K Cmd+L` | `Ctrl+K Ctrl+L` | `editorTextFocus` | Toggle Fold (⌘K ⌘L) | New binding |
| `editor:fold-all` | Fold all headings and lists | `Cmd+K Cmd+0` | `Ctrl+K Ctrl+0` | `editorTextFocus` | Fold All (⌘K ⌘0) | New binding |
| `editor:unfold-all` | Unfold all headings and lists | `Cmd+K Cmd+J` | `Ctrl+K Ctrl+J` | `editorTextFocus` | Unfold All (⌘K ⌘J) | New binding |
| `editor:add-property` | Add file property | `Cmd+;` | `Ctrl+;` | markdown leaf | Tessera | None |
| `editor:paste-plain` **new** | Paste without formatting | `Cmd+Option+Shift+V` | `Ctrl+Alt+Shift+V` | `editorTextFocus` | Tessera (macOS "Paste and Match Style") | Changed (was `Cmd+Shift+V`, a keymap in `paste.ts`) |
| `editor:export-pdf` | Export to PDF | unbound | unbound | - | Tessera | None |
| `editor:copy-html` | Copy note as HTML | unbound | unbound | - | Tessera | None |

### Editor: formatting

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `editor:toggle-bold` | Toggle bold | `Cmd+B` | `Ctrl+B` | `editorTextFocus` | Tessera (writing convention) | Adds `when` |
| `editor:toggle-italic` | Toggle italic | `Cmd+I` | `Ctrl+I` | `editorTextFocus` | Tessera (VS Code `⌘I` is Trigger Suggest, which Tessera does not bind) | None |
| `editor:toggle-strikethrough` | Toggle strikethrough | `Cmd+Shift+X` | `Ctrl+Shift+X` | `editorTextFocus` | Tessera (VS Code `⇧⌘X` is Show Extensions, which Tessera lacks) | None |
| `editor:toggle-highlight` | Toggle highlight | `Cmd+Shift+H` | `Ctrl+Shift+H` | `editorTextFocus` | Tessera (VS Code `⇧⌘H` is Replace in Files, see decision D6) | None |
| `editor:toggle-code` | Toggle inline code | `Cmd+E` | `Ctrl+E` | `editorTextFocus` | Tessera (Notion-style inline code) | Changed (was `Cmd+Shift+E`) |
| `editor:toggle-math` | Toggle inline math | `Cmd+Shift+M` | `Ctrl+Shift+M` | `editorTextFocus` | Tessera (VS Code `⇧⌘M` is Show Problems, which Tessera lacks) | New binding |
| `editor:insert-codeblock` | Insert code block | `Cmd+Shift+C` | `Ctrl+Shift+C` | `editorTextFocus` | Tessera | New binding |
| `editor:insert-link` | Insert Markdown link | `Cmd+Option+K` | `Ctrl+Alt+K` | `editorTextFocus` | Tessera (`Cmd+K` is the chord prefix, see D1) | Changed (was `Cmd+K`) |
| `editor:insert-wikilink` | Insert internal link | `Cmd+Option+L` | `Ctrl+Alt+L` | `editorTextFocus` | Tessera | New binding |
| `editor:toggle-bullet-list` | Toggle bullet list | `Cmd+Shift+8` | `Ctrl+Shift+8` | `editorTextFocus` | Tessera (Google Docs convention) | New binding |
| `editor:toggle-numbered-list` | Toggle numbered list | `Cmd+Shift+7` | `Ctrl+Shift+7` | `editorTextFocus` | Tessera (Google Docs convention) | New binding |
| `editor:toggle-checklist` | Toggle checklist | `Cmd+Shift+9` | `Ctrl+Shift+9` | `editorTextFocus` | Tessera (Google Docs convention) | New binding |
| `editor:toggle-checklist-status` | Toggle checkbox status | `Cmd+Option+X` | `Ctrl+Alt+X` | `editorTextFocus` | Tessera (the `x` in `[x]`) | Changed (was `Cmd+L`) |
| `editor:cycle-heading` | Cycle heading level | unbound | unbound | - | Tessera | None |
| `editor:set-heading-1` to `editor:set-heading-6` (6 commands) | Set heading 1 to 6 | `Cmd+Option+1` to `Cmd+Option+6` | `Ctrl+Alt+1` to `Ctrl+Alt+6` | `editorTextFocus` | Tessera (Google Docs convention) | New binding |
| `editor:set-paragraph` | Remove heading | `Cmd+Option+0` | `Ctrl+Alt+0` | `editorTextFocus` | Tessera (VS Code `⌥⌘0` is Toggle Editor Layout, which Tessera lacks) | New binding |
| `editor:toggle-blockquote` | Toggle blockquote | `Cmd+Shift+.` | `Ctrl+Shift+.` | `editorTextFocus` | Tessera (the `>` character) | New binding |
| `editor:insert-callout` | Insert callout | unbound | unbound | - | Tessera | None |
| `editor:insert-table` | Insert table | unbound | unbound | - | Tessera | None |
| `editor:insert-hr` | Insert horizontal rule | unbound | unbound | - | Tessera | None |
| `editor:insert-footnote` | Insert footnote | unbound | unbound | - | Tessera | None |

### Editor: selection and multi-cursor

All of these are new commands wrapping CodeMirror functions that exist today as keymap entries or not at all.

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `editor:select-next-occurrence` **new** | Add selection to next match | `Cmd+D` | `Ctrl+D` | `editorTextFocus` | Add Selection To Next Find Match (⌘D) | New command (`Mod-d` keymap entry today) |
| `editor:select-all-occurrences` **new** | Select all occurrences of selection | `Cmd+Shift+L` | `Ctrl+Shift+L` | `editorTextFocus` | Select All Occurrences of Current Selection (⇧⌘L) | New command (`Mod-Shift-l` today) |
| `editor:select-all-occurrences-word` **new** | Select all occurrences of current word | `Cmd+F2` | `Ctrl+F2` | `editorTextFocus` | Select All Occurrences of Current Word (⌘F2) | New command |
| `editor:add-cursor-above` **new** | Add cursor above | `Cmd+Option+Up` | `Ctrl+Alt+Up` | `editorTextFocus` | Insert Cursor Above (⌥⌘↑) | New command (`Mod-Alt-ArrowUp` today) |
| `editor:add-cursor-below` **new** | Add cursor below | `Cmd+Option+Down` | `Ctrl+Alt+Down` | `editorTextFocus` | Insert Cursor Below (⌥⌘↓) | New command |
| `editor:add-cursors-line-ends` **new** | Add cursor at end of each selected line | `Shift+Option+I` | `Shift+Alt+I` | `editorHasSelection` | Insert Cursor at End of Each Line Selected (⇧⌥I) | New command |
| `editor:select-line` **new** | Select current line | `Cmd+L` | `Ctrl+L` | `editorTextFocus` | Select Current Line (⌘L) | New command (CodeMirror binds `Ctrl-l` on macOS) |
| `editor:undo-selection` **new** | Undo last cursor operation | `Cmd+U` | `Ctrl+U` | `editorTextFocus` | Undo Last Cursor Operation (⌘U) | New command (`Mod-u` today) |
| `editor:expand-selection` **new** | Expand selection | `Ctrl+Shift+Cmd+Right` | `Shift+Alt+Right` | `editorTextFocus` | Expand Selection (⌃⇧⌘→) | New command (CodeMirror `selectParentSyntax`, dropped today) |
| `editor:shrink-selection` **new** | Shrink selection | `Ctrl+Shift+Cmd+Left` | `Shift+Alt+Left` | `editorTextFocus` | Shrink Selection (⌃⇧⌘←) | New command (needs a selection history; CodeMirror has none) |
| `editor:jump-to-bracket` **new** | Jump to matching bracket | `Cmd+Shift+\` | `Ctrl+Shift+\` | `editorTextFocus` | Jump to Matching Bracket (⇧⌘\) | New command (`cursorMatchingBracket`, dead today) |

Column selection stays on mouse gestures: `Shift+Option+drag` (VS Code) and `Option+click` adds a cursor. CodeMirror's defaults differ (`Alt+drag` for rectangles, `Cmd+click` for cursors), so `EditorView.clickAddsSelectionRange` and `rectangularSelection({ eventFilter })` need overriding. This frees `Cmd+click` to follow links.

### Search

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `global-search:open` | Search: search in all files | `Cmd+Shift+F` | `Ctrl+Shift+F` | - | Show Search (⇧⌘F) | None |
| `editor:find` | Search current file | `Cmd+F` | `Ctrl+F` | - | Find (⌘F) | None |
| `editor:replace` | Search and replace in current file | `Cmd+Option+F` | `Ctrl+H`, `Ctrl+Alt+F` | - | Replace (⌥⌘F; Windows `Ctrl+H`) | None |
| `editor:find-next` **new** | Find next | `Cmd+G` | `F3` | `editorTextFocus` or `searchPanelFocus` | Find Next (⌘G in the PDF; Enter in the page) | New command (`Mod-g` is shadowed by Graph today) |
| `editor:find-previous` **new** | Find previous | `Cmd+Shift+G` | `Shift+F3` | `editorTextFocus` or `searchPanelFocus` | Find Previous (⇧⌘G) | New command |
| `editor:find-toggle-case` **new** | Toggle match case | `Cmd+Option+C` | `Alt+C` | `searchPanelFocus` | Toggle Find Case Sensitive (⌥⌘C) | New command |
| `editor:find-toggle-regex` **new** | Toggle regular expression | `Cmd+Option+R` | `Alt+R` | `searchPanelFocus` | Toggle Find Regex (⌥⌘R) | New command |
| `editor:find-toggle-word` **new** | Toggle whole word | `Cmd+Option+W` | `Alt+W` | `searchPanelFocus` | Toggle Find Whole Word (⌥⌘W) | New command |
| `editor:find-select-all` **new** | Select all matches of the search | `Option+Enter` | `Alt+Enter` | `searchPanelFocus` | Select All Occurrences of Find Match (⌥Enter) | New command |
| `search:replace-in-files` **new** | Replace in all files | unbound | unbound | - | Replace in Files (⇧⌘H), see D6 | New command (the search pane has no replace today) |

### Graph

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `graph:open` | Graph view: Open graph view | `Ctrl+Shift+G` | `Ctrl+Shift+G` | - | Show Source Control (⌃⇧G), same view-opening slot | Changed (was `Cmd+G`) |
| `graph:open-local` | Graph view: Open local graph | `Cmd+K G` | `Ctrl+K G` | - | Tessera | New binding |
| `graph:zoom-to-fit` **new** | Zoom graph to fit | unbound | unbound | `graphFocus` | Tessera | New command |

### Canvas

The canvas keys below exist in `CanvasView.tsx` as a private `keydown` handler. They become commands with `when: canvasFocus` so they appear in the editor, can be rebound and do not collide with `editorTextFocus` bindings on the same keys.

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `canvas:new` | Create new canvas | `Cmd+K C` | `Ctrl+K C` | - | Tessera | New binding |
| `canvas:convert-to-file` | Convert card to file | unbound | unbound | `canvasFocus` | Tessera | None |
| `canvas:zoom-to-fit` | Zoom canvas to fit | `Shift+1` | `Shift+1` | `canvasFocus` | Tessera (Figma-style) | Existing local key becomes a binding |
| `canvas:zoom-to-selection` **new** | Zoom canvas to selection | `Shift+2` | `Shift+2` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:zoom-in` **new** | Zoom canvas in | `=` | `=` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:zoom-out` **new** | Zoom canvas out | `-` | `-` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:select-all` **new** | Select all cards | `Cmd+A` | `Ctrl+A` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:duplicate` **new** | Duplicate selection | `Cmd+D` | `Ctrl+D` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:group` **new** | Group selection | `Cmd+G` | `Ctrl+G` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:delete-selection` **new** | Delete selection | `Backspace`, `Delete` | `Backspace`, `Delete` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:undo` **new** | Undo canvas edit | `Cmd+Z` | `Ctrl+Z` | `canvasFocus` | Undo (⌘Z) | New command (local key today) |
| `canvas:redo` **new** | Redo canvas edit | `Cmd+Shift+Z` | `Ctrl+Y`, `Ctrl+Shift+Z` | `canvasFocus` | Redo (⇧⌘Z) | New command (local key today; macOS also has `Cmd+Y`) |
| `canvas:edit-card` **new** | Edit selected card | `Enter` | `Enter` | `canvasFocus` | Tessera | New command (local key today) |
| `canvas:clear-selection` **new** | Clear selection | `Escape` | `Escape` | `canvasFocus` | Tessera | New command (local key today) |

Arrow keys (nudge the selection) and `Space` (hold to pan) stay as local gestures.

### Bases

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `bases:new` | Bases: Create new base | unbound | unbound | - | Tessera | None |
| `bases:insert` | Bases: Insert new base | unbound | unbound | `editorTextFocus` | Tessera | None |

### Notes workflow

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `daily-notes:open-today` | Daily notes: Open today's daily note | `Cmd+K D` | `Ctrl+K D` | - | Tessera | New binding |
| `daily-notes:open-yesterday` | Daily notes: Open yesterday's daily note | unbound | unbound | - | Tessera | None |
| `daily-notes:open-tomorrow` | Daily notes: Open tomorrow's daily note | unbound | unbound | - | Tessera | None |
| `daily-notes:open-previous` | Daily notes: Open previous daily note | unbound | unbound | - | Tessera | None |
| `daily-notes:open-next` | Daily notes: Open next daily note | unbound | unbound | - | Tessera | None |
| `templates:insert` | Templates: Insert template | `Cmd+K T` | `Ctrl+K T` | `editorTextFocus` | Insert Snippet, unbound | New binding |
| `templates:insert-date` | Templates: Insert current date | unbound | unbound | `editorTextFocus` | Tessera | None |
| `templates:insert-time` | Templates: Insert current time | unbound | unbound | `editorTextFocus` | Tessera | None |
| `unique-note:create` | Unique note creator: Create new unique note | unbound | unbound | - | Tessera | None |
| `note-composer:merge` | Note composer: Merge current note into another file | unbound | unbound | - | Tessera | None |
| `note-composer:extract-selection` | Note composer: Extract current selection | unbound | unbound | `editorHasSelection` | Tessera | None |
| `note-composer:extract-heading` | Note composer: Extract current heading | unbound | unbound | `editorTextFocus` | Tessera | None |
| `bookmarks:bookmark-current-file` | Bookmarks: bookmark current file | `Cmd+K B` | `Ctrl+K B` | - | Tessera | New binding |
| `bookmarks:bookmark-current-search` | Bookmarks: bookmark current search | unbound | unbound | - | Tessera | None |
| `bookmarks:bookmark-heading` | Bookmarks: bookmark heading under cursor | unbound | unbound | `editorTextFocus` | Tessera | None |
| `bookmarks:bookmark-block` | Bookmarks: bookmark block under cursor | unbound | unbound | `editorTextFocus` | Tessera | None |
| `bookmarks:bookmark-all-tabs` | Bookmarks: bookmark all tabs | unbound | unbound | - | Tessera | None |
| `bookmarks:open` | Bookmarks: open bookmark | unbound | unbound | - | Tessera | None |
| `file-recovery:open` | File recovery: Open snapshots | unbound | unbound | - | Timeline, unbound | None |
| `slides:start` | Slides: Start presentation | unbound | unbound | - | Tessera | None |
| `audio-recorder:start` | Audio recorder: Start recording | unbound | unbound | - | Tessera | None |
| `audio-recorder:stop` | Audio recorder: Stop recording | unbound | unbound | - | Tessera | None |
| `web-viewer:open` | Web viewer: Open web page | unbound | unbound | - | Simple Browser: Show, unbound | None |
| `import:markdown-folder` | Importer: Import a folder of Markdown files | unbound | unbound | - | Tessera | None |
| `import:convert-links` | Importer: Convert links between Markdown and wikilink styles | unbound | unbound | - | Tessera | None |
| `import:convert-links-to-wikilinks` | Importer: Convert Markdown links to wikilinks in this note | unbound | unbound | - | Tessera | None |
| `import:convert-links-to-markdown` | Importer: Convert wikilinks to Markdown links in this note | unbound | unbound | - | Tessera | None |
| `import:convert-vault-links-to-wikilinks` | Importer: Convert Markdown links to wikilinks in the whole vault | unbound | unbound | - | Tessera | None |
| `import:convert-vault-links-to-markdown` | Importer: Convert wikilinks to Markdown links in the whole vault | unbound | unbound | - | Tessera | None |
| `export:vault-zip` | Export: Download the vault as a ZIP file | unbound | unbound | - | Tessera | None |
| `export:note-html` | Export: Download this note as HTML | unbound | unbound | - | Tessera | None |
| `uri:copy-link` | URI: Copy link to this note | unbound | unbound | - | Tessera | None |

### Window

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent | Change |
| --- | --- | --- | --- | --- | --- | --- |
| `window:zoom-in` | Zoom in | `Cmd+=`, `Cmd+Shift+=` | `Ctrl+=`, `Ctrl+Shift+=` | - | Zoom In (⌘=) | None |
| `window:zoom-out` | Zoom out | `Cmd+-` | `Ctrl+-` | - | Zoom Out (⌘-) | None |
| `window:reset-zoom` | Reset zoom | `Cmd+0` | `Ctrl+0` | - | Reset Zoom (⌘Numpad0) | None |
| `app:switch-vault` | Switch vault | `Cmd+O` | `Ctrl+O` | - | Open Folder (⌘O) | New binding |
| `app:open-vault-new-window` **new** | Open vault in new window | `Cmd+Shift+N` | `Ctrl+Shift+N` | - | New Window (⇧⌘N) | New command (menu item only today) |
| `app:close-window` **new** | Close window | `Cmd+Shift+W` | `Ctrl+Shift+W` | - | Close Window (⇧⌘W) | New command (`role: close` in the menu today) |
| `app:toggle-zen-mode` **new** | Toggle zen mode | `Cmd+K Z` | `Ctrl+K Z` | - | Toggle Zen Mode (⌘K Z; leave with Escape Escape) | New command |
| (menu role) | Toggle full screen | `Ctrl+Cmd+F` | `F11` | - | Toggle Full Screen (⌃⌘F) | Electron role, not a command |

Baseline keys that no table row owns and that Tessera never rebinds: `Cmd+Z`, `Cmd+Shift+Z` (`Ctrl+Y` on Windows), `Cmd+X`, `Cmd+C`, `Cmd+V`, `Cmd+A`, `Cmd+Q`, `Cmd+H`, `Cmd+Option+H`, `Cmd+M`, arrows, `Home`, `End`, `Cmd+Left`/`Right`/`Up`/`Down`, `Option+Left`/`Right` word motion, `Backspace`/`Delete` variants. Cut and Copy with an empty selection should act on the current line, as in VS Code (see section 5).

Tally: 157 existing commands (all rows above without **new**, counting `goto-tab-1` to `-8` as 8 and `set-heading-1` to `-6` as 6) plus 53 new commands. 64 existing commands change or gain a default (28 move to a different key, 36 gain a binding or a `when`; section 7 breaks this down). The other 93 keep their key or stay deliberately unbound.

## 3. macOS collision review

Checked against the system shortcuts and Electron menu roles that Tessera's menu (`electron/menu.ts`) uses. A binding that collides is either moved or kept with an explicit reason.

| System or role shortcut | Owner | Result |
| --- | --- | --- |
| `Cmd+Tab`, `Cmd+Shift+Tab`, `Cmd+backtick` | macOS app and window switcher | Removed from `workspace:next-tab` and `workspace:previous-tab`. No default uses them. |
| `Cmd+H`, `Cmd+Option+H` | App menu `hide`, `hideOthers` | Unbound. Replace on macOS is `Cmd+Option+F` only (as in `replaceHotkeys.ts` today). Highlight is `Cmd+Shift+H`, which no role owns. |
| `Cmd+M`, `Cmd+Q`, `Cmd+,` | `windowMenu` minimize, `quit`, Settings | `Cmd+M` and `Cmd+Q` unused. `Cmd+,` is the Settings menu item. |
| `Cmd+Space`, `Ctrl+Space`, `Cmd+Option+Space` | Spotlight, input source, Finder search | Unused. VS Code's Trigger Suggest `Ctrl+Space` is deliberately not bound. |
| `Ctrl+Left`, `Ctrl+Right`, `Ctrl+Up`, `Ctrl+Down` | Mission Control spaces and views | Unused. The old `Cmd+Ctrl+Arrow` focus bindings move to chords. |
| `Ctrl+1` to `Ctrl+9` | Switch to Desktop N | Off by default in System Settings. `workspace:goto-tab-N` uses them (VS Code does too); document the System Settings checkbox in the shortcut editor's conflict hint. |
| `Cmd+Option+D` | Dock hide | Unused. |
| `Cmd+Shift+3`, `Cmd+Shift+4`, `Cmd+Shift+5`, `Cmd+Shift+6` | Screenshots | Unused. List shortcuts use `Cmd+Shift+7`, `8`, `9`. |
| `Cmd+Option+Esc`, `Cmd+Option+Eject` | Force quit, sleep | Unused. |
| `Cmd+Shift+Q`, `Cmd+Option+Q` | Log out | Unused. Chosen because the blockquote shortcut avoids letter `Q`. |
| `Cmd+Shift+C` | System Colors panel in apps with a Fonts menu | Tessera has no Fonts menu, so `editor:insert-codeblock` can use it. |
| `Cmd+Option+C`, `Cmd+Option+I` | DevTools inspect and open (Chromium) | `Cmd+Option+I` stays the dev-only `toggleDevTools` role. `Cmd+Option+C` is bound only in the find panel (`searchPanelFocus`). |
| `Cmd+Option+W` | Close all windows (many apps) | Bound only in the find panel. Tessera's menu has no Close All Windows item. |
| `Cmd+Ctrl+F` | `togglefullscreen` role | Stays a role. |
| `Cmd+W`, `Cmd+Shift+W` | `close` role | Menu `Close Tab` owns `Cmd+W`; the `close` role's accelerator is already `Shift+CmdOrCtrl+W`. |
| `Cmd+Shift+V`, `Cmd+Option+Shift+V` | `editMenu` role: `Cmd+Option+Shift+V` is "Paste and Match Style" | Reading view takes `Cmd+Shift+V`; plain paste takes the system `Cmd+Option+Shift+V`. |
| `Cmd+Z`, `Cmd+Shift+Z`, `Cmd+X`, `Cmd+C`, `Cmd+V`, `Cmd+A` | `editMenu` role | Not bindable in the editor. The canvas rebinds `Cmd+A`, `Cmd+Z` and `Cmd+Shift+Z` under `canvasFocus`, which already works because focus is outside text inputs there. |
| `F1`, `F2`, `F3`, `F12` | Media keys on laptops that do not use F-keys as standard | `F1` has `Cmd+Shift+P` as the primary binding. `F2`, `F12` and `Option+F12` need `Fn` when the Mac uses media keys; the shortcut editor shows the bound key without the note, and the doc `docs/INSTALL.md` should mention the setting. |
| `Cmd+Enter`, `Cmd+Shift+Enter` | Text-input basics: none on macOS | Used for line insertion as in VS Code. |
| Emacs-style `Ctrl+A`, `Ctrl+E`, `Ctrl+K`, `Ctrl+L`, `Ctrl+B`, `Ctrl+F`, `Ctrl+N`, `Ctrl+P`, `Ctrl+D`, `Ctrl+H`, `Ctrl+O`, `Ctrl+T`, `Ctrl+V`, `Ctrl+Y` | macOS text-input basics (CodeMirror's `emacsStyleKeymap` mirrors them) | No default binds a bare `Ctrl+letter` on macOS, except `Ctrl+G` (`editor:go-to-line`, which VS Code also binds; macOS text fields do not use `Ctrl+G`) and `Ctrl+Shift+G` (graph). |

Windows and Linux notes: `Alt+Left`/`Alt+Right` for Back and Forward shadows CodeMirror's syntax-tree cursor movement (rarely used), and `Ctrl+Alt+Up`/`Down` for multi-cursor collides with workspace switching on some Linux desktops (VS Code's Linux defaults use `Shift+Alt+Up`/`Down`, noted above). `Ctrl+G` as Find Next in CodeMirror's `searchKeymap` must be dropped on those platforms so Go to Line (`Ctrl+G`) and Graph (`Ctrl+Shift+G`) win. `Ctrl+Shift+V` is Reading view, so plain paste is `Ctrl+Alt+Shift+V` there.

### Same key, different context

| Key | Context A | Context B |
| --- | --- | --- |
| `Cmd+B` | `editorTextFocus`: bold | `!editorTextFocus`: toggle left sidebar |
| `Cmd+D` | `editorTextFocus`: add selection to next match | `canvasFocus`: duplicate selection |
| `Cmd+G` (`Ctrl+G` on Windows and Linux for the canvas) | `editorTextFocus` or `searchPanelFocus`: find next on macOS; Go to Line uses `Ctrl+G` on every platform | `canvasFocus`: group selection |
| `Cmd+A`, `Cmd+Z`, `Cmd+Shift+Z` | text editing (system or CodeMirror) | `canvasFocus`: canvas select all and history |
| `Cmd+Backspace` | `editorTextFocus`: delete to line start (CodeMirror) | `explorerFocus`: delete file |
| `Cmd+Option+C`, `Cmd+Option+R`, `Cmd+Option+W` | `searchPanelFocus`: find toggles | no other owner |
| `Option+Enter` | `searchPanelFocus`: select all matches | no other owner (follow link moved to `F12`) |
| `Enter`, `Escape`, `Delete` | `canvasFocus` commands | local keys in lists, menus and modals, which win because the global handler skips editable fields and open modals |
| `Shift+1`, `Shift+2`, `=`, `-` | `canvasFocus` only | typing in editable fields (skipped by the global handler, which only runs modifier chords there) |

The focus contexts (`editorTextFocus`, `explorerFocus`, `canvasFocus`, `graphFocus`, `searchPanelFocus`, `inputFocus`) are mutually exclusive, so a conflict check treats two bindings on the same key as compatible when their `when` clauses name different focus contexts or one is the negation of the other.

### Collision decisions

- **D1. `Cmd+K` is the chord prefix, so Insert link leaves it.** Link insertion moves to `Cmd+Option+K` (`Ctrl+Alt+K`). The alternative is to keep `Cmd+K` for links and use another prefix for the VS Code chords, which breaks every VS Code muscle-memory chord (`Cmd+K Cmd+S`, `Cmd+K Z`, `Cmd+K V`). The Obsidian preset restores `Cmd+K` for links and drops chords that start with it.
- **D2. Cmd+B resolves by context.** Bold wins in the editor (the universal writing key), the sidebar wins elsewhere, and `Cmd+K Cmd+B` toggles the sidebar from anywhere. The right sidebar takes VS Code's secondary sidebar key, `Cmd+Option+B`.
- **D3. `Cmd+Shift+V` is Reading view.** VS Code binds it to Markdown preview, and the owner asked for it. Plain paste moves to the macOS system key `Cmd+Option+Shift+V`.
- **D4. `Cmd+L` is Select line (VS Code).** The old checkbox toggle moves to `Cmd+Option+X`. The Obsidian preset restores `Cmd+L` for the checkbox.
- **D5. `Cmd+E` is inline code, not reading view.** `Cmd+Shift+E` has to go to the explorer (VS Code), and `Cmd+E` is the common inline-code key in Notion and Slack.
- **D6. `Cmd+Shift+H` stays Highlight.** VS Code uses it for Replace in Files, a command Tessera lacks. When `search:replace-in-files` ships, either Highlight moves (candidate: `Cmd+K Cmd+H`) or Replace in Files takes `Cmd+Option+Shift+F`.
- **D7. Graph moves from `Cmd+G` to `Ctrl+Shift+G`.** `Cmd+G` is Find Next (VS Code and every macOS app), and the current binding hides it. `Ctrl+Shift+G` is VS Code's slot for a sidebar view (Source Control).
- **D8. Tab cycling drops `Cmd+Tab`.** `Ctrl+Tab` cycles positionally today; VS Code's `Ctrl+Tab` walks most-recently-used order. Keep positional cycling until `workspace:recent-tabs` exists (section 5), then move `Ctrl+Tab` to it and leave `Cmd+Option+Right`/`Left` for positional cycling.
- **D9. `Cmd+1` to `Cmd+3` focus tab groups, `Ctrl+1` to `Ctrl+9` pick a tab.** This swaps the current Obsidian-style `Cmd+N` tab picking. On Windows and Linux `Alt+1` to `Alt+9` pick tabs. It is the largest muscle-memory change for Obsidian users and is in the preset.
- **D10. Back and Forward use `Ctrl+-` and `Ctrl+Shift+-` on macOS.** This follows VS Code and frees `Cmd+Option+Left`/`Right` for tab cycling, where VS Code also uses them.
- **D11. `Cmd+Option+0` is Remove heading.** VS Code uses it for Toggle Editor Layout, which Tessera does not have. If that command arrives, give it a chord such as `Cmd+K Cmd+9` and leave Remove heading where it is.
- **D12. Notes-app commands live under the `Cmd+K` prefix** (`D`, `T`, `G`, `B`, `C`, `S`, `E`). They are free in VS Code's defaults. A single letter after `Cmd+K` is distinct from a `Cmd+K Cmd+letter` VS Code chord, so `Cmd+K T` (insert template) and `Cmd+K Cmd+T` (theme) can coexist.

## 4. Command system gaps

What `src/core/commands.ts` and its callers support today:

| Capability | Today | Needed |
| --- | --- | --- |
| Multiple bindings per command | Yes. `Command.hotkeys` is an array and overrides are `string[]` per command. | Per-binding `when`, and removal of a single default binding. |
| Two-step chords | No. `Hotkey` is one key plus modifiers, `handleKeydown` handles one event, and `src/bootstrap.ts` skips modifier-less keys in editable fields, so the second key of `Cmd+K Z` would be ignored. | Pending-chord state with a timeout, `Escape` to cancel, a status-bar hint, exact modifiers on each step, and the second step allowed in editable fields. |
| `when` context condition | No. A command's `check()` decides availability but not binding scope, and `handleKeydown` tries commands bound to one key in registration order and stops at the first that runs. That order works as a crude `when` (it is how `app:rename-file` yields to the explorer) but it is invisible, cannot express `Cmd+B` bold versus sidebar, and the conflict checker ignores it. | A context-key service plus an expression evaluator, below. |
| Per-platform defaults | Partly. `Mod` maps to `Cmd` or `Ctrl`, and `src/editor/replaceHotkeys.ts` hand-codes one platform difference. | `{ key, mac?, win?, linux? }` per binding, so `Ctrl+Tab` on macOS and `Alt+1` on Windows are data. |
| Removing a default (`-command`) | Only by writing an empty override list, which removes all bindings of the command. | VS Code semantics: a rule `{ key, command: "-id" }` removes the matching default binding. |
| User file | Overrides live in `settings.hotkeys` (`.tessera/settings.json`), one `Record<id, string[]>`. | `.tessera/keybindings.json`, section 6. |
| Conflict detection | `CommandRegistry.conflicts()` maps a key to command ids, ignoring context and chords. `hotkeysTab.tsx` recomputes it itself. | Context-aware, chord-aware, one implementation shared by the editor and the registry. |
| Key capture | `eventToHotkeyString` uses `e.code` for letters and digits under `Alt`, otherwise `e.key`. | Use `e.code` for all punctuation and digits so `Cmd+Option+[`, `Ctrl+Shift+-`, `Cmd+Shift+.` and `Cmd+Shift+\` record the same string on every layout and `Shift+Option+[` no longer arrives as `“`. Store keys layout-independently (`Mod+Shift+Period`) and render the layout's glyph. |
| Plugin commands | `pluginApi.ts` accepts `hotkeys?: Hotkey[]`. | Keep it (plugins may supply `{ key, when }` later); user rules override it like any default. |
| Categories | None. | `category` on `Command` (or derive from the id prefix), for the cheat sheet and the editor's grouping. |

The context keys the scheme needs: `editorTextFocus` (a CodeMirror view has focus), `editorHasSelection`, `explorerFocus`, `canvasFocus` (canvas focused and no card in edit mode), `graphFocus`, `searchPanelFocus` (the in-file find panel input), `inputFocus` (any other input, textarea or contenteditable), `modalOpen`, `isMac`, `isWindows`, `isLinux`, and `activeViewType` (compare with `==`). Expression grammar is VS Code's subset: `!`, `&&`, `||`, `==`, `!=`, parentheses.

## 5. Commands and editor actions that should exist and do not

Each item is a new command id (listed in section 2 with its default).

- Shortcut editor and layout: `app:open-hotkeys`, `app:open-hotkeys-json`, `app:toggle-zen-mode`, `app:open-vault-new-window`, `app:close-window`, `app:reveal-in-finder`, `workspace:close-all`, `workspace:close-group`, `workspace:focus-group-1` to `-3`, `workspace:move-tab-next-group`, `workspace:move-tab-previous-group`.
- Navigation: `editor:go-to-heading`, `editor:go-to-line`, `editor:peek-link`, `editor:toggle-reading-side`.
- Editing: `editor:copy-line-up`, `editor:insert-line-below`, `editor:insert-line-above`, `editor:fold`, `editor:unfold`, `editor:paste-plain`.
- Selection: `editor:select-next-occurrence`, `editor:select-all-occurrences`, `editor:select-all-occurrences-word`, `editor:add-cursor-above`, `editor:add-cursor-below`, `editor:add-cursors-line-ends`, `editor:select-line`, `editor:undo-selection`, `editor:expand-selection`, `editor:shrink-selection`, `editor:jump-to-bracket`.
- Search: `editor:find-next`, `editor:find-previous`, `editor:find-toggle-case`, `editor:find-toggle-regex`, `editor:find-toggle-word`, `editor:find-select-all`, `search:replace-in-files`.
- Graph and canvas: `graph:zoom-to-fit`, plus the 11 canvas commands promoted from local keys in the Canvas table.
- Not in the tables, worth adding: `workspace:recent-tabs` (most-recently-used order for `Ctrl+Tab`, see D8), `editor:cut-line` and `editor:copy-line` (act on the line when the selection is empty, VS Code's `Cmd+X` and `Cmd+C`), `editor:toggle-line-wrap` (`Option+Z`), `app:print-keyboard-cheat-sheet`, `app:import-obsidian-hotkeys`, `app:select-keymap-preset`. `app:toggle-bottom-panel` (`Cmd+J` †) waits for a bottom panel.

Existing commands to clean up: merge `app:reveal-in-explorer` into `file-explorer:reveal-active-file`; rename `editor:duplicate-line` to "Copy line down" (keep the id); retire `workspace:next-tab` and `previous-tab`'s `Cmd+Tab` bindings.

## 6. Shortcut editor spec

### What exists today

`src/features/core/settings/hotkeysTab.tsx` is one tab of the settings modal (registered in `src/features/core/settings/index.tsx`). It lists every registered command sorted by name, with a fuzzy filter on the command name and a "Customized only" checkbox. Each row shows the bindings as removable chips, a plus button that records one key press and appends it, a restore-default button (shown when the command has an override), and a pin-to-palette toggle. A shared-key note appears inline after the fact. Overrides are saved in `settings.hotkeys`. The Obsidian import (`src/features/customize/obsidianImport/map.ts`, `HOTKEY_COMMAND_MAP`) copies `.obsidian/hotkeys.json` once into `settings.hotkeys`.

### Gap to this spec

| Spec item | Today |
| --- | --- |
| Full-page view opened by `Cmd+K Cmd+S` | Settings modal tab only; no command, no chord |
| Columns Command, Keybinding, When, Source | Name and chips only |
| Search by key press ("record keys") | Name filter only |
| Filters for user-modified and conflicting bindings | "Customized only" checkbox; no conflict filter |
| Double-click or Enter to record, with live conflict list | Plus button appends on the first key press, no preview, no chords |
| Right-click menu | None |
| Reset all | None (per-command restore only) |
| `.tessera/keybindings.json` with `when` and `-command` | `settings.hotkeys` map, no `when`, no removal rule |
| Open keybindings JSON | None |
| Printable cheat sheet | None |
| Obsidian import and preset | One-time import prompt only, no preset |
| Pin to command palette | Present; keep it as a column action |

### View

A workspace view of type `keybindings`, opened as a tab by `app:open-hotkeys` (`Cmd+K Cmd+S`) and by a "Open keyboard shortcuts" button in the Hotkeys settings tab (the tab shrinks to that button plus the preset picker). A tab keeps it beside the notes being edited, as VS Code does.

Toolbar, left to right: a search box ("Type to search in keybindings"), a record-keys toggle button inside the box (keyboard icon, `Alt+K` while the box has focus), a filter menu, and on the right "Open keybindings JSON" (`app:open-hotkeys-json`), "Cheat sheet", "Import Obsidian hotkeys", a keymap preset picker (Tessera default, Obsidian) and "Reset all".

Table: virtualized (500 rows is fine without, plugins can add more), sticky header, sortable by each column, with the columns:

| Column | Content |
| --- | --- |
| Command | Display name and, in muted text, the command id; category prefix in the filter, not here |
| Keybinding | Chips in platform glyphs (`⇧⌘P`), chords as two chips with a gap; empty for unbound; a warning icon when the binding conflicts |
| When | The `when` expression in monospace, empty for global |
| Source | `Default`, `Preset` or `User` |

Search grammar, as in VS Code: free text matches the command name and id with the existing `fuzzy` helper; `@source:user`, `@source:default`, `@command:editor:`, `@keybinding:cmd+b` as filter tokens. Record-keys mode replaces the text query with the captured key sequence (chords included) and lists every command bound to it, including commands bound to a prefix of the chord.

Filter menu: "Show user keybindings" (`@source:user`), "Show conflicts" (rows whose key and `when` overlap another row), "Show unbound", and a category selector (the table headings in section 2).

Recording: double-click a row, press `Enter` on the focused row, or use "Change keybinding" in the context menu. A modal input captures keystrokes with the same normalizer the registry uses, shows the sequence as chips (`Cmd+K` then waits for the second step), commits on `Enter`, cancels on `Escape`. While recording, a live warning lists every command already bound to the sequence in a compatible context ("Also bound to: Toggle bold [editorTextFocus], Close current tab") with a "Replace" choice (removes the other binding with a `-command` rule) and a "Keep both" choice. The panel never commits a macOS-reserved key (`Cmd+Tab`, `Cmd+H`, `Cmd+M`, `Cmd+Q`, `Cmd+Space`) and says why.

Context menu (right-click or `Shift+F10`): Change keybinding, Add another keybinding, Change `when` expression, Remove keybinding, Reset keybinding (to the default or preset value), Copy command id, Show same keybindings (sets a `@keybinding:` filter), Pin to command palette or Unpin. "Remove" on a default writes a `-command` rule; on a user rule it deletes the rule.

Reset all: confirms, then replaces `.tessera/keybindings.json` with `[]`. The confirmation shows the number of user rules and offers to save a copy as `.tessera/keybindings.backup.json`.

Cheat sheet: a second view (`app:print-keyboard-cheat-sheet`) grouped by the category headings in section 2, one column block per category with name and effective binding for the current platform. It lists only bound commands, shows a platform switch (macOS, Windows/Linux) for printing a card for another machine, and prints through the same `window.print` path as `editor:export-pdf` (`.md-print`). Section order is fixed: General, Navigation, Tabs and panes, Sidebars and panes, File explorer, Editor, Search, Graph, Canvas, Bases, Notes workflow, Window.

### Storage: `.tessera/keybindings.json`

An array of rules, evaluated top to bottom with later rules winning, and user rules appended after defaults (the preset, if any, sits between them), as in VS Code:

```json
[
  { "key": "mod+shift+p", "command": "command-palette:open" },
  { "key": "mod+k mod+k", "command": "editor:insert-link", "when": "editorTextFocus" },
  { "key": "mod+p", "command": "-command-palette:open" },
  { "key": "ctrl+tab", "command": "", "when": "isMac" }
]
```

- `key`: lowercase modifiers and key name joined by `+`, chords separated by a space. `mod` is Cmd on macOS and Ctrl elsewhere, so the file works on any machine that syncs the vault. `cmd`, `meta`, `ctrl`, `alt`, `shift` are also accepted; `cmd` means Meta on every platform.
- `command`: a command id. A leading `-` removes a default or preset binding with the same `key` (and `when`, if given). An empty string disables the key.
- `when`: optional context expression.
- The file accepts comments and trailing commas (JSONC), because users hand-edit it. A parse error keeps the last good rules, shows a notice with the line, and leaves the file untouched.
- The registry watches the file, so edits in another editor apply without a restart. Migration: on first run, `settings.hotkeys` entries become rules and `settings.hotkeys` is cleared.
- The preset choice is stored as `settings.keymapPreset` (`"tessera"` or `"obsidian"`), not in this file.

### Obsidian preset and import

- Preset: `src/features/core/keybindings/presets/obsidianKeymap.ts` is the set of previous Tessera defaults. It consists of the "was" values from the Change column of section 2: `Cmd+P` palette, `Cmd+O` switcher, `Cmd+G` graph, `Cmd+E` reading view, `Cmd+Shift+E` inline code, `Cmd+K` insert link, `Cmd+L` toggle checkbox, `Cmd+Alt+Left`/`Right` back and forward, `Cmd+1` to `Cmd+9` tab picking, `Cmd+Shift+{`/`}` sidebars, `Cmd+Shift+|` split down, `Cmd+Ctrl+Arrow` group focus, `Alt+Enter` follow link, `Cmd+Shift+V` plain paste, `Cmd+Tab` removed. The preset removes the chords that start with `Cmd+K` while it holds `Cmd+K` for links.
- Import: "Import Obsidian hotkeys" reads `.obsidian/hotkeys.json` (shape `{ "<obsidian-id>": [{ "modifiers": ["Mod", "Shift"], "key": "P" }] }`), maps ids through the existing `HOTKEY_COMMAND_MAP`, and writes rules into `.tessera/keybindings.json`. An Obsidian id with an empty list writes a `-command` rule for the default. Unmapped ids are listed in a result dialog with the reason, as the current one-time import does. The `obsidian-import` feature's hotkey step calls the same function.

## 7. Change counts

Of the 157 existing commands, 64 change or gain a default: 28 move to a different key ("Changed") and 36 gain a binding, a `when` clause or a command binding for a key the canvas handles locally. The other 93 keep their key or stay unbound. 53 commands are new, 50 of them with a default binding. The counts come from the tables in section 2:

| Category | Existing | New | Existing with changed or added default |
| --- | --- | --- | --- |
| General | 16 | 2 | 3 |
| Navigation | 7 | 3 | 5 |
| Tabs and panes | 25 | 7 | 18 |
| Sidebars and panes | 10 | 0 | 3 |
| File explorer | 11 | 1 | 4 |
| Editor: editing | 16 | 7 | 5 |
| Editor: formatting | 26 | 0 | 18 |
| Editor: selection and multi-cursor | 0 | 11 | 0 |
| Search | 3 | 7 | 0 |
| Graph | 2 | 1 | 2 |
| Canvas | 3 | 11 | 2 |
| Bases | 2 | 0 | 0 |
| Notes workflow | 32 | 0 | 3 |
| Window | 4 | 3 | 1 |

## 8. Implementation plan

1. Registry model (`src/core/commands.ts`, new `src/core/contextKeys.ts`). Add `KeyBinding { key: string; mac?, win?, linux?: string; when?: string }`, parse chords, add `ContextKeyService` with `set`, `get`, `evaluate(expr)`. Add `category?: string` to `Command` (additive contract change; keep `hotkeys` for plugins and convert it). Replace `overrides` with a rule list: `setRules(defaults, preset, user)`, `resolved()` returning `{ commandId, key, when, source }`, `-command` removal, context-aware `conflicts()`. Add chord state to `handleKeydown`. Fix `eventToHotkeyString` to use `e.code` for punctuation. Unit tests in `tests/unit/` for chords, `when`, removal, conflicts and key normalization.
2. Default table (new `src/core/defaultKeybindings.ts`). One table keyed by command id with the values in section 2. Remove `hotkeys:` from every registration in `coreCommands.ts`, `commandPalette.tsx`, `quickSwitcher.tsx`, `graph/index.tsx`, `panes/search/index.tsx`, `editor/commands.ts` and the manifests in `features/lazyFeatures.ts`; update `tests/unit/lazy_features_manifest.test.ts` to check ids and names only. Delete `src/editor/replaceHotkeys.ts`.
3. Keybindings file (new `src/core/keybindingsFile.ts`, `src/bootstrap.ts`). Load and watch `.tessera/keybindings.json` through `VaultFS` with JSONC parsing, migrate `settings.hotkeys`, add `settings.keymapPreset` in `src/core/settings.ts`. Replace the `setOverrides` effect in `bootstrap.ts`. Populate context keys from focus events and let the global `keydown` handler pass chord second steps in editable fields.
4. Editor commands (`src/editor/commands.ts`, `src/editor/cm/setup.ts`, `src/editor/cm/paste.ts`, `src/editor/cm/searchPanel.ts`). Add the new editing, selection and search commands. Replace the hand-kept `COMMAND_KEYS` set: derive it from the resolved bindings, so CodeMirror keymaps drop only keys a command owns. Override `clickAddsSelectionRange` and `rectangularSelection` for the mouse gestures. Move the paste-plain key into `editor:paste-plain`. Add the find panel toggles scoped to `searchPanelFocus`. Add `editor:go-to-heading` (new `src/features/core/headingSwitcher.tsx`, modeled on `quickSwitcher.tsx`) and `editor:peek-link`.
5. Workspace commands (`src/features/core/coreCommands.ts`, `src/ui/workspace/workspace.ts`, `src/ui/shell/Layout.tsx`). Add close-all, close-group, focus-group-N, move-tab-to-group, zen mode, open-vault-in-new-window, close-window and reveal-in-finder (needs an IPC call in `electron/main.ts` and `electron/preload.ts`). Drop `Cmd+Tab`. Remove `app:reveal-in-explorer`. Rename the `editor:duplicate-line` label.
6. Palette, switcher, graph, search (`commandPalette.tsx`, `quickSwitcher.tsx`, `graph/index.tsx`, `panes/search/index.tsx`). Only the defaults change (done through the table in step 2); add `graph:zoom-to-fit` and the search replace-in-files stub.
7. Canvas (`src/features/canvas/CanvasView.tsx`, `src/features/canvas/index.ts`). Promote the private `keydown` handler to commands bound with `when: canvasFocus`, and keep arrows and `Space` as local gestures.
8. Native menu (`electron/menu.ts`, `electron/main.ts`, `electron/preload.ts`). Replace the static accelerator strings with accelerators the renderer sends over a new `tessera:keymap` IPC message after each rule change, and rebuild the menu. Show no accelerator for chords. Add menu items for Go to File, Zen Mode, Find Next and Keyboard Shortcuts.
9. Shortcut editor (new `src/features/core/keybindings/` with `KeybindingsView.tsx`, `KeyRecorder.tsx`, `CheatSheet.tsx`, `obsidianHotkeys.ts`, `presets/obsidianKeymap.ts`; new `src/styles/keybindings.css`; edit `src/features/core/settings/hotkeysTab.tsx`, `src/features/core/index.tsx`, `src/features/customize/obsidianImport/map.ts`, `run.tsx`). Register the `keybindings` view, the `app:open-hotkeys`, `app:open-hotkeys-json` and cheat-sheet commands, and shrink `hotkeysTab.tsx` to the summary and preset picker. Remove the `hk-*` rules from `src/styles/settings.css`.
10. Docs and tests. Update `docs/FEATURE_LIST.md` (row "VS Code-style keyboard shortcuts and shortcut editor") and `docs/PLUGIN_API.md` (plugin default keys and `when`). Add `tests/e2e/keybindings.spec.ts` for `Cmd+K Cmd+S`, recording, conflict warning, reset all and preset switching, using the Playwright setup in `tests/e2e/`.

Steps 1 to 3 are the prerequisite for everything else. Steps 4 to 8 are independent of one another once step 2 exists. Step 9 needs steps 1 to 3.

## 9. Decisions to confirm

1. Insert link on `Cmd+Option+K` instead of `Cmd+K` (D1). This is the one place the VS Code chord prefix displaces a universal writing key.
2. `Cmd+B` contextual (bold in the editor, sidebar elsewhere) with `Cmd+K Cmd+B` as the unconditional sidebar key (D2).
3. `Cmd+Shift+V` for Reading view and `Cmd+Option+Shift+V` for plain paste (D3).
4. Graph on `Ctrl+Shift+G` (D7) and quick switcher on `Cmd+P` with the palette on `Cmd+Shift+P` (the Obsidian users' two most used keys both change).
5. `Ctrl+1` to `Ctrl+9` for tab picking and `Cmd+1` to `Cmd+3` for group focus (D9).
6. Whether to ship `Cmd+Shift+H` as Highlight now (D6) or reserve it for Replace in Files.
7. The † bindings, which need a check against VS Code's default keybindings JSON.
