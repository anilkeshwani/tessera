# Keyboard shortcuts

Tessera's default shortcuts follow VS Code on macOS first, with the Windows and Linux column following VS Code's Windows keys. Developer shortcuts are the base: `Cmd+O` and `Cmd+P` quick open, `Cmd+Shift+P` command palette, `Cmd+K` chords, `Cmd+\` split, `Cmd+Shift+E` explorer, `Cmd+Shift+F` search. Four rules settle the cases where VS Code and writing tools disagree. (1) Where a key means different things in different places, a `when` context decides: `Cmd+B` is bold while the editor has focus and toggles the left sidebar elsewhere, and `Cmd+K Cmd+B` toggles it outside visual text. (2) Universal writing conventions stay when VS Code has no equivalent: `Cmd+B` bold, `Cmd+I` italic, `Cmd+Shift+X` strikethrough, `Cmd+Shift+7`/`8`/`9` for numbered list, bullet list and checklist, `Cmd+Option+1` to `6` for headings. (3) Notes-app commands go under the `Cmd+K` chord prefix so they never take a single-key slot from VS Code (`Cmd+K D` daily note, `Cmd+K T` insert template, `Cmd+K G` local graph, `Cmd+K B` bookmark). (4) No default collides with a macOS system shortcut, an Electron menu role or a text-input basic, and no two defaults share a key in the same context (a unit test checks this on macOS, Windows and Linux). Every binding is user-editable in the shortcut editor (`Cmd+K Cmd+S`), and the "Obsidian" keymap preset restores Obsidian's keys.

Sources (fetched 2026-12-03):

- https://code.visualstudio.com/docs/getstarted/keybindings (rule format, `-command` removal, chord syntax, shortcut editor)
- https://code.visualstudio.com/docs/reference/default-keybindings (macOS and Windows/Linux defaults)
- https://code.visualstudio.com/shortcuts/keyboard-shortcuts-macos.pdf (macOS reference card, linked from the keybindings page as https://go.microsoft.com/fwlink/?linkid=832143)
- https://code.visualstudio.com/docs/configure/custom-layout (secondary sidebar `Cmd+Option+B`, Zen mode)
- https://code.visualstudio.com/docs/getstarted/userinterface (tab switching, Go to Line, Go to Symbol, editor group focus)

The default-keybindings page and the PDF disagree in two places: the PDF lists `Ctrl+Shift+Tab` for editor history and `Cmd+G` for find next, and the page lists `Ctrl+Tab`. This scheme uses the page. Bindings marked † are VS Code defaults that none of the fetched pages state (`Cmd+J`, `Ctrl+1` to open the first tab, `Cmd+Option+T` close others, `Cmd+K Shift+Enter` pin, `Cmd+K Cmd+\` split orthogonal). They come from memory of VS Code's default keybindings file and have not been checked against VS Code's "Open Default Keyboard Shortcuts (JSON)".

## 1. How bindings resolve

A binding is a rule `{ key, command, when?, args? }`. The registry (`CommandRegistry` in `src/core/commands.ts`) resolves four layers in order, and within the result the last matching rule wins:

1. Defaults: the table in `src/core/keybindings/defaults.ts`, which section 2 lists. Built-in commands get their keys only from this table; the `hotkeys` field on a built-in registration is ignored.
2. Preset: the rules of the chosen keymap preset (`settings.keymapPreset`), empty for the Tessera preset.
3. Extensions: plugin commands that pass `hotkeys` when they register.
4. User: the rules in `.tessera/keybindings.json` (section 5).

A rule's `key` is lowercase modifiers and a key name joined by `+`, with the two steps of a chord separated by a space (`mod+k mod+s`). `mod` is `Cmd` on macOS and `Ctrl` elsewhere. A rule may give `mac`, `win` and `linux` keys instead of, or in addition to, `key`; Linux falls back to `win`, then to `key`. A `command` that starts with `-` removes earlier bindings of that command: all of them, only those on `key` when a key is given, and only those with the same `when` when that is given too. An empty `command` disables the key, so nothing runs and the event reaches the focused element.

`when` is VS Code's expression subset: `!`, `&&`, `||`, `==`, `!=`, parentheses, `true` and `false`. The shell computes these context keys from the DOM when a key is pressed (`src/core/keybindings/context.ts`):

| Key | True when |
| --- | --- |
| `editorTextFocus` | a CodeMirror editor's text has focus |
| `visualEditorTextFocus` | text in a CodeMirror visual editor has focus; `Cmd+K` opens the link popover here and default `Cmd+K` chords wait until focus leaves visual text |
| `searchPanelFocus` | the in-file find panel has focus |
| `editorFocus` | either of the two above |
| `inputFocus` | any other input, textarea or contenteditable has focus |
| `explorerFocus`, `graphFocus`, `canvasFocus`, `basesFocus` | focus is in the file explorer, a graph, a canvas or a base view |
| `terminalFocus` | focus is in the integrated terminal |
| `editorHasSelection` | the active editor has a non-empty selection |
| `modalOpen` | a modal dialog is open |
| `leftSidebarVisible`, `rightSidebarVisible` | the sidebar is open |
| `zenMode` | zen mode is on |
| `activeViewType` | the active tab's view type (`markdown`, `graph`, `canvas`, `base`, `keybindings` and so on), compared with `==` |
| `isMac`, `isWindows`, `isLinux` | the platform |

The primary focus keys are mutually exclusive. `visualEditorTextFocus` refines `editorTextFocus` and can be true alongside it.

Dispatch runs in a capture-phase `keydown` listener in `src/bootstrap.ts`, so commands win over focused widgets. It skips events during IME composition, events another handler already cancelled and keys pressed while a menu is open. For each key press the registry:

- Reads the key from `KeyboardEvent.code` for digits and punctuation and from `KeyboardEvent.key` for letters (falling back to `code` when `key` is not a Latin letter). `Cmd+Option+[`, `Ctrl+Shift+-` and `Cmd+Shift+\` therefore record and match the same way on every layout, and AZERTY users still get `Cmd+A` for the key labeled A. Keys with AltGraph are never treated as shortcuts, so characters typed with AltGraph or `Option` dead keys reach the text.
- In an editable field, ignores a key that has no `Cmd`, `Ctrl` or `Option` (F-keys excepted), so plain typing never runs a command. The second step of a pending chord is the exception: `Cmd+K` then `Z` works inside the editor.
- In the integrated terminal on macOS, considers only single-step `Cmd` bindings, `Ctrl+Tab` and `terminal:` commands, so every other key reaches the shell. On Windows and Linux, `Ctrl+Shift` bindings take the place of the `Cmd` ones.
- While a modal is open, considers only bindings whose `when` mentions `modalOpen`, so dialogs keep their own keys.
- Takes the last binding on the key whose `when` holds. If that command's `check` declines (a command that does nothing in the current state), it tries the earlier bindings on the same key. A command marked `allowDefault` runs without cancelling the event (`editor:paste-plain` arms plain paste and lets the browser paste).
- Treats a key that starts a chord as a chord prefix even when a single-key binding exists on it. The status bar then shows "(⌘K) was pressed. Waiting for the second key of the chord...". `Escape` cancels, and the chord times out after 5 seconds. A second key that completes no chord shows "The key combination (⌘K Q) is not a command." for 2.5 seconds and is swallowed.

CodeMirror keeps its own keymaps for cursor motion, history, brackets, completion and list handling. Every CodeMirror action that is also a Tessera command is removed from those keymaps (by function identity, in `src/editor/cm/setup.ts`), and each remaining CodeMirror key steps aside when the registry has an applicable binding on it, so the two never both handle one key.

The native macOS menu (`electron/menu.ts`) shows the accelerator of each item's command from the resolved keymap. The renderer sends the keymap over IPC (`tessera:menu-keymap`) at startup, after every change and when its window gains focus, and the main process rebuilds the menu. Menu accelerators are labels only (`registerAccelerator: false`); the web keymap runs the command, so a user rebinding shows in the menu and nothing fires twice. Chords get no accelerator because a native menu cannot show one.

## 2. Command tables

Conventions for all tables:

- Keys are written for the platform column they appear in. `Mod` is not used here: macOS shows `Cmd`, Windows and Linux show `Ctrl`. A chord is two keystrokes separated by a space (`Cmd+K Cmd+S`).
- "When" uses VS Code's context-key syntax. A dash means the binding is global. The contexts are defined in section 1.
- "VS Code equivalent" names the VS Code command with its macOS key as published. "Tessera" means VS Code has no equivalent. † marks keys not found in the fetched pages.
- A command with no binding in either column is deliberately unbound: it runs from the command palette and can be bound in the shortcut editor.
- Windows and Linux match VS Code's Windows keys. Differences on Linux: Back is `Ctrl+Alt+-` and Forward is `Ctrl+Shift+-`; Copy Line Down/Up is `Ctrl+Shift+Alt+Down`/`Up`; Insert Cursor Above/Below is `Shift+Alt+Up`/`Down`.

### General

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `command-palette:open` | Open command palette | `Cmd+Shift+P`, `F1` | `Ctrl+Shift+P`, `F1` | - | Show All Commands (⇧⌘P, F1) |
| `app:open-settings` | Open settings | `Cmd+,` | `Ctrl+,` | - | Open Settings (⌘,) |
| `app:open-hotkeys` | Open keyboard shortcuts | `Cmd+K Cmd+S` | `Ctrl+K Ctrl+S` | - | Open Keyboard Shortcuts (⌘K ⌘S) |
| `app:open-hotkeys-json` | Open keyboard shortcuts (JSON) | unbound | unbound | - | Open Keyboard Shortcuts (JSON), unbound |
| `app:print-keyboard-cheat-sheet` | Print keyboard shortcuts cheat sheet | unbound | unbound | - | Tessera (VS Code links a PDF) |
| `app:select-keymap-preset` | Select keymap preset | unbound | unbound | - | Tessera |
| `app:import-obsidian-hotkeys` | Import Obsidian hotkeys | unbound | unbound | - | Tessera |
| `theme:toggle` | Toggle light and dark theme | `Cmd+K Cmd+T` | `Ctrl+K Ctrl+T` | - | Select Color Theme (⌘K ⌘T) |
| `theme:use-system` | Use system theme | unbound | unbound | - | Tessera |
| `themes:reload` | Themes: reload themes | unbound | unbound | - | Tessera |
| `themes:open-folder` | Themes: open themes folder | unbound | unbound | - | Tessera |
| `snippets:reload` | CSS snippets: reload snippets | unbound | unbound | - | Tessera |
| `snippets:new` | CSS snippets: new snippet | unbound | unbound | - | Tessera |
| `snippets:open-folder` | CSS snippets: open snippets folder | unbound | unbound | - | Tessera |
| `plugins:reload` | Plugins: reload all plugins | unbound | unbound | - | Developer: Reload Window, unbound |
| `plugins:open-folder` | Plugins: open plugins folder | unbound | unbound | - | Tessera |
| `obsidian-import:run` | Import settings from Obsidian | unbound | unbound | - | Tessera |
| `sync:now` | Sync: Sync now | `Cmd+K S` | `Ctrl+K S` | - | Tessera (Windows `Ctrl+K S` is Save All, which Tessera lacks) |
| `sync:setup` | Sync: Set up or edit connection | unbound | unbound | - | Tessera |
| `sync:activity` | Sync: Show activity | unbound | unbound | - | Tessera |
| `sync:file-history` | Sync: Show history of the current note | unbound | unbound | - | Timeline (unbound) |

### Navigation

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `home:open` | Open home | unbound | unbound | - | Tessera |
| `switcher:open` | Open quick switcher | `Cmd+O`, `Cmd+P` | `Ctrl+O`, `Ctrl+P` | - | Open File, Go to File |
| `editor:go-to-heading` | Go to heading | `Cmd+Shift+O` | `Ctrl+Shift+O` | `activeViewType == 'markdown'` | Go to Symbol (⇧⌘O) |
| `editor:go-to-line` | Go to line | `Ctrl+G` | `Ctrl+G` | `activeViewType == 'markdown'` | Go to Line (⌃G) |
| `app:go-back` | Navigate back | `Ctrl+-` | `Alt+Left` | - | Go Back (⌃-) |
| `app:go-forward` | Navigate forward | `Ctrl+Shift+-` | `Alt+Right` | - | Go Forward (⌃⇧-) |
| `editor:follow-link` | Follow link under cursor | `F12` | `F12` | `editorTextFocus` | Go to Definition (F12) |
| `editor:follow-link-new-tab` | Open link under cursor in new tab | `Cmd+Option+Enter` | `Ctrl+Alt+Enter` | `editorTextFocus` | Tessera |
| `editor:follow-link-split` | Open link under cursor to the right | `Cmd+K F12` | `Ctrl+K F12` | `editorTextFocus` | Open Definition to the Side (⌘K F12) |
| `git:next-change` | Git: Next change in diff | `F7` | `F7` | A diff view is active | Go to Next Change (F7) |
| `git:previous-change` | Git: Previous change in diff | `Shift+F7` | `Shift+F7` | A diff view is active | Go to Previous Change (⇧F7) |
| `random-note:open` | Random note: Open random note | unbound | unbound | - | Tessera |

### Tabs and panes

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `workspace:new-tab` | New tab | `Cmd+T` | `Ctrl+T` | - | Tessera (VS Code `Cmd+T` is Show All Symbols) |
| `workspace:close` | Close current tab | `Cmd+W` | `Ctrl+W` | `!terminalFocus` | Close Editor (⌘W) |
| `workspace:close-others` | Close all other tabs | `Cmd+Option+T` | `Ctrl+Alt+T` | - | Close Other Editors (⌥⌘T †) |
| `workspace:close-all` | Close all tabs | `Cmd+K Cmd+W` | `Ctrl+K Ctrl+W` | - | Close All (⌘K ⌘W) |
| `workspace:close-group` | Close tab group | `Cmd+K W` | `Ctrl+K W` | - | Close Group (⌘K W) |
| `workspace:undo-close-pane` | Reopen closed tab | `Cmd+Shift+T` | `Ctrl+Shift+T` | - | Reopen Closed Editor (⇧⌘T) |
| `workspace:next-tab` | Go to next tab | `Ctrl+Tab`, `Cmd+Option+Right` | `Ctrl+Tab`, `Ctrl+PageDown` | - | Navigate Editor Group History (⌃Tab); Next Editor (⌥⌘→) |
| `workspace:previous-tab` | Go to previous tab | `Ctrl+Shift+Tab`, `Cmd+Option+Left` | `Ctrl+Shift+Tab`, `Ctrl+PageUp` | - | Navigate Editor Group History (⌃⇧Tab); Previous Editor (⌥⌘←) |
| `workspace:goto-tab-1` to `workspace:goto-tab-8` (8 hidden commands) | Go to tab #1 to #8 | `Ctrl+1` to `Ctrl+8` | `Alt+1` to `Alt+8` | - | Open Editor at Index (⌃1 to ⌃8 †) |
| `workspace:goto-last-tab` | Go to last tab | `Ctrl+9` | `Alt+9` | - | Open Last Editor in Group (⌃0 †) |
| `workspace:focus-group-1` to `workspace:focus-group-3` (hidden) | Focus tab group 1 to 3 | `Cmd+1` to `Cmd+3` | `Ctrl+1` to `Ctrl+3` | - | Focus into First, Second, Third Editor Group (⌘1 to ⌘3) |
| `workspace:split-right` | Split right | `Cmd+\` | `Ctrl+\` | - | Split Editor (⌘\) |
| `workspace:split-down` | Split down | `Cmd+K Cmd+\` | `Ctrl+K Ctrl+\` | - | Split Editor Orthogonal (⌘K ⌘\ †) |
| `workspace:focus-left` | Focus on tab group to the left | `Cmd+K Cmd+Left` | `Ctrl+K Ctrl+Left` | - | Focus into Editor Group on the Left (⌘K ⌘←) |
| `workspace:focus-right` | Focus on tab group to the right | `Cmd+K Cmd+Right` | `Ctrl+K Ctrl+Right` | - | Focus into Editor Group on the Right (⌘K ⌘→) |
| `workspace:focus-up` | Focus on tab group above | `Cmd+K Cmd+Up` | `Ctrl+K Ctrl+Up` | - | Focus Above Editor Group (⌘K ⌘↑ †) |
| `workspace:focus-down` | Focus on tab group below | `Cmd+K Cmd+Down` | `Ctrl+K Ctrl+Down` | - | Focus Below Editor Group (⌘K ⌘↓ †) |
| `workspace:move-tab-next-group` | Move tab into next group | `Ctrl+Cmd+Right` | `Ctrl+Alt+Right` | - | Move Editor into Next Group (⌃⌘→) |
| `workspace:move-tab-previous-group` | Move tab into previous group | `Ctrl+Cmd+Left` | `Ctrl+Alt+Left` | - | Move Editor into Previous Group (⌃⌘←) |
| `workspace:toggle-pin` | Toggle pin | `Cmd+K Shift+Enter` | `Ctrl+K Shift+Enter` | - | Pin Editor (⌘K ⇧Enter †) |
| `workspaces:save` | Workspaces: Save workspace layout | unbound | unbound | - | Tessera |
| `workspaces:load` | Workspaces: Load workspace layout | unbound | unbound | - | Tessera |
| `workspaces:manage` | Workspaces: Manage workspace layouts | unbound | unbound | - | Tessera |
| `app:manage-workspaces` | Manage workspace layouts | unbound | unbound | - | Tessera; hidden from the palette. The native View menu and the ribbon's Manage menu run it: it runs `workspaces:manage`, or says how to turn Workspaces on |

### Sidebars and panes

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `app:toggle-left-sidebar` | Toggle left sidebar | `Cmd+B`; `Cmd+K Cmd+B` | `Ctrl+B`; `Ctrl+K Ctrl+B` | `!editorTextFocus` for `Cmd+B`; the chord is global | Toggle Primary Side Bar (⌘B) |
| `app:toggle-right-sidebar` | Toggle right sidebar | `Cmd+Option+B` | `Ctrl+Alt+B` | - | Toggle Secondary Side Bar (⌥⌘B) |
| `app:toggle-ribbon` | Toggle ribbon | unbound | unbound | - | Toggle Activity Bar Visibility |
| `terminal:toggle` | Toggle terminal (desktop app) | `` Ctrl+` `` | `` Ctrl+` `` | - | View: Toggle Terminal (⌃`) |
| `terminal:clear` | Clear terminal | `Cmd+K` | unbound | `terminalFocus` | Terminal: Clear (⌘K) |
| `terminal:kill` | Kill terminal | `Cmd+W` | unbound | `terminalFocus` | Terminal: Kill the Active Terminal Instance |
| `backlinks:open` | Backlinks: show backlinks pane | `Cmd+Shift+B` | `Ctrl+Shift+B` | - | Tessera (VS Code `⇧⌘B` is Run Build Task, which Tessera lacks) |
| `outgoing-links:open` | Outgoing links: show outgoing links pane | unbound | unbound | - | Tessera |
| `tags-view:open` | Tags view: show tags | unbound | unbound | - | Tessera |
| `outline:open` | Outline: show outline | unbound | unbound | - | Outline view, unbound |
| `properties:open` | Properties view: show file properties | unbound | unbound | - | Tessera |
| `properties:open-vault` | Properties view: show all properties | unbound | unbound | - | Tessera |
| `footnotes:open` | Footnotes view: show footnotes | unbound | unbound | - | Tessera |
| `bookmarks:show` | Bookmarks: show bookmarks pane | unbound | unbound | - | Tessera |

The ribbon has one tab stop. Up and Down move focus through visible buttons; Home and End focus the first and last. Enter or Space activates a button. Alt+Up and Alt+Down move a focused view, graph or action one position and keep focus on it. Shift+F10 or the ContextMenu key opens the ribbon menu, which also offers Move up and Move down. The optional sidebar toggle and Manage button stay pinned at the bottom.

Tessera has no bottom panel, so `Cmd+J` (Toggle Panel †) stays free.

### File explorer

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `file-explorer:open` | Show file explorer | `Cmd+Shift+E` | `Ctrl+Shift+E` | - | Show Explorer / Toggle Focus (⇧⌘E) |
| `file-explorer:reveal-active-file` | Reveal current file in navigation | `Cmd+K E` | `Ctrl+K E` | - | Reveal Active File in Explorer, unbound |
| `file-explorer:new-folder` | Create new folder | unbound | unbound | - | New Folder, unbound |
| `app:reveal-in-explorer` | Reveal file in file explorer | unbound | unbound | - | Tessera; hidden from the palette because `file-explorer:reveal-active-file` does the same |
| `app:new-note` | Create new note | `Cmd+N` | `Ctrl+N` | - | New File (⌘N) |
| `app:new-note-tab` | Create new note in new tab | unbound | unbound | - | Tessera |
| `app:rename-file` | Rename file | `F2` | `F2` | `!explorerFocus` (the explorer renames inline) | Rename Symbol (F2); Explorer rename (Enter on macOS) |
| `app:delete-file` | Delete current file | unbound | unbound | - | Explorer: Delete (⌘Backspace); the explorer handles `Delete` and `Cmd+Backspace` on its selected rows itself |
| `app:move-file` | Move current file to another folder | unbound | unbound | - | Tessera |
| `app:duplicate-file` | Duplicate current file | unbound | unbound | - | Tessera |
| `app:copy-path` | Copy file path | `Cmd+K P` | `Ctrl+K P` | - | Copy Path of Active File (⌘K P) |
| `app:reveal-in-finder` | Show file in the system file manager | `Cmd+K R` | `Ctrl+K R` | - | Reveal Active File in Finder (⌘K R) |

Local explorer keys (arrows, `Home`, `End`, `Enter` opens, `Cmd+Enter` opens in a new tab, `Cmd+A`) stay as list navigation in `fileExplorer.tsx` and are not commands. `Enter` opens a file (Obsidian behavior) where VS Code renames; `F2` renames in both.

### Editor: editing

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `editor:toggle-reading` | Toggle reading view | `Cmd+Shift+V` | `Ctrl+Shift+V` | `activeViewType == 'markdown'` | Toggle Markdown Preview (⇧⌘V) |
| `editor:toggle-reading-side` | Open reading view to the side | `Cmd+K V` | `Ctrl+K V` | `activeViewType == 'markdown'` | Open Preview to the Side (⌘K V) |
| `editor:toggle-source` | Toggle live preview and source mode | `Cmd+K M` | `Ctrl+K M` | `activeViewType == 'markdown'` | Change Language Mode (⌘K M), closest analog |
| `editor:set-mode-live` (hidden) | Switch to live preview | unbound | unbound | - | Tessera |
| `editor:toggle-comment` | Toggle comment | `Cmd+/` | `Ctrl+/` | `editorTextFocus` | Toggle Line Comment (⌘/) |
| `editor:indent` | Indent list | `Cmd+]` | `Ctrl+]` | `editorTextFocus` | Indent Line (⌘]) |
| `editor:outdent` | Unindent list | `Cmd+[` | `Ctrl+[` | `editorTextFocus` | Outdent Line (⌘[) |
| `editor:move-line-up` | Move line up | `Option+Up` | `Alt+Up` | `editorTextFocus` | Move Line Up (⌥↑) |
| `editor:move-line-down` | Move line down | `Option+Down` | `Alt+Down` | `editorTextFocus` | Move Line Down (⌥↓) |
| `editor:duplicate-line` | Copy line down | `Shift+Option+Down` | `Shift+Alt+Down` | `editorTextFocus` | Copy Line Down (⇧⌥↓) |
| `editor:copy-line-up` | Copy line up | `Shift+Option+Up` | `Shift+Alt+Up` | `editorTextFocus` | Copy Line Up (⇧⌥↑) |
| `editor:delete-line` | Delete line | `Cmd+Shift+K` | `Ctrl+Shift+K` | `editorTextFocus` | Delete Line (⇧⌘K) |
| `editor:insert-line-below` | Insert line below | `Cmd+Enter` | `Ctrl+Enter` | `editorTextFocus` | Insert Line Below (⌘Enter) |
| `editor:insert-line-above` | Insert line above | `Cmd+Shift+Enter` | `Ctrl+Shift+Enter` | `editorTextFocus` | Insert Line Above (⇧⌘Enter) |
| `editor:fold` | Fold at cursor | `Cmd+Option+[` | `Ctrl+Shift+[` | `editorTextFocus` | Fold (⌥⌘[) |
| `editor:unfold` | Unfold at cursor | `Cmd+Option+]` | `Ctrl+Shift+]` | `editorTextFocus` | Unfold (⌥⌘]) |
| `editor:toggle-fold` | Toggle fold at cursor | `Cmd+K Cmd+L` | `Ctrl+K Ctrl+L` | `editorTextFocus` | Toggle Fold (⌘K ⌘L) |
| `editor:fold-all` | Fold all headings and lists | `Cmd+K Cmd+0` | `Ctrl+K Ctrl+0` | `editorTextFocus` | Fold All (⌘K ⌘0) |
| `editor:unfold-all` | Unfold all headings and lists | `Cmd+K Cmd+J` | `Ctrl+K Ctrl+J` | `editorTextFocus` | Unfold All (⌘K ⌘J) |
| `editor:add-property` | Add file property | `Cmd+;` | `Ctrl+;` | `activeViewType == 'markdown'` | Tessera |
| `editor:paste-plain` | Paste without formatting | `Cmd+Option+Shift+V` | `Ctrl+Alt+Shift+V` | `editorTextFocus` | Tessera (macOS "Paste and Match Style") |
| `editor:export-pdf` | Export to PDF | unbound | unbound | - | Tessera |
| `editor:copy-html` | Copy note as HTML | unbound | unbound | - | Tessera |

### Editor: formatting

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `editor:toggle-bold` | Toggle bold | `Cmd+B` | `Ctrl+B` | `editorTextFocus` | Tessera (writing convention) |
| `editor:toggle-italic` | Toggle italic | `Cmd+I` | `Ctrl+I` | `editorTextFocus` | Tessera (VS Code `⌘I` is Trigger Suggest, which Tessera does not bind) |
| `editor:toggle-strikethrough` | Toggle strikethrough | `Cmd+Shift+X` | `Ctrl+Shift+X` | `editorTextFocus` | Tessera (VS Code `⇧⌘X` is Show Extensions, which Tessera lacks) |
| `editor:toggle-highlight` | Toggle highlight | `Cmd+Shift+H` | `Ctrl+Shift+H` | `editorTextFocus` | Tessera (VS Code `⇧⌘H` is Replace in Files, see decision D6) |
| `editor:toggle-code` | Toggle inline code | `Cmd+E` | `Ctrl+E` | `editorTextFocus` | Tessera (Notion-style inline code) |
| `editor:toggle-math` | Toggle inline math | `Cmd+Shift+M` | `Ctrl+Shift+M` | `editorTextFocus` | Tessera (VS Code `⇧⌘M` is Show Problems, which Tessera lacks) |
| `editor:insert-codeblock` | Insert code block | `Cmd+Shift+C` | `Ctrl+Shift+C` | `editorTextFocus` | Tessera |
| `editor:insert-link` | Insert Markdown link | `Cmd+Option+K`, `Cmd+K` in visual text | `Ctrl+Alt+K`, `Ctrl+K` in visual text | `editorTextFocus`; the shorter key uses `visualEditorTextFocus` | Tessera (chords remain outside visual text, see D1) |
| `editor:insert-wikilink` | Insert internal link | `Cmd+Option+L` | `Ctrl+Alt+L` | `editorTextFocus` | Tessera |
| `editor:toggle-bullet-list` | Toggle bullet list | `Cmd+Shift+8` | `Ctrl+Shift+8` | `editorTextFocus` | Tessera (Google Docs convention) |
| `editor:toggle-numbered-list` | Toggle numbered list | `Cmd+Shift+7` | `Ctrl+Shift+7` | `editorTextFocus` | Tessera (Google Docs convention) |
| `editor:toggle-checklist` | Toggle checklist | `Cmd+Shift+9` | `Ctrl+Shift+9` | `editorTextFocus` | Tessera (Google Docs convention) |
| `editor:toggle-checklist-status` | Toggle checkbox status | `Cmd+Option+X` | `Ctrl+Alt+X` | `editorTextFocus` | Tessera (the `x` in `[x]`) |
| `editor:cycle-heading` | Cycle heading level | unbound | unbound | - | Tessera |
| `editor:set-heading-1` to `editor:set-heading-6` (6 commands) | Set heading 1 to 6 | `Cmd+Option+1` to `Cmd+Option+6` | `Ctrl+Alt+1` to `Ctrl+Alt+6` | `editorTextFocus` | Tessera (Google Docs convention) |
| `editor:set-paragraph` | Remove heading | `Cmd+Option+0` | `Ctrl+Alt+0` | `editorTextFocus` | Tessera (VS Code `⌥⌘0` is Toggle Editor Layout, which Tessera lacks) |
| `editor:toggle-blockquote` | Toggle blockquote | `Cmd+Shift+.` | `Ctrl+Shift+.` | `editorTextFocus` | Tessera (the `>` character) |
| `editor:insert-callout` | Insert callout | unbound | unbound | - | Tessera |
| `editor:insert-table` | Insert table | unbound | unbound | - | Tessera |
| `editor:insert-hr` | Insert horizontal rule | unbound | unbound | - | Tessera |
| `editor:insert-footnote` | Insert footnote | unbound | unbound | - | Tessera |

### Editor: selection and multi-cursor

These commands wrap CodeMirror functions, so they appear in the palette and the shortcut editor and can be rebound.

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `editor:select-next-occurrence` | Add selection to next match | `Cmd+D` | `Ctrl+D` | `editorTextFocus` | Add Selection To Next Find Match (⌘D) |
| `editor:select-all-occurrences` | Select all occurrences of selection | `Cmd+Shift+L` | `Ctrl+Shift+L` | `editorTextFocus` | Select All Occurrences of Current Selection (⇧⌘L) |
| `editor:select-all-occurrences-word` | Select all occurrences of current word | `Cmd+F2` | `Ctrl+F2` | `editorTextFocus` | Select All Occurrences of Current Word (⌘F2) |
| `editor:add-cursor-above` | Add cursor above | `Cmd+Option+Up` | `Ctrl+Alt+Up` | `editorTextFocus` | Insert Cursor Above (⌥⌘↑) |
| `editor:add-cursor-below` | Add cursor below | `Cmd+Option+Down` | `Ctrl+Alt+Down` | `editorTextFocus` | Insert Cursor Below (⌥⌘↓) |
| `editor:add-cursors-line-ends` | Add cursor at end of each selected line | `Shift+Option+I` | `Shift+Alt+I` | `editorTextFocus && editorHasSelection` | Insert Cursor at End of Each Line Selected (⇧⌥I) |
| `editor:select-line` | Select current line | `Cmd+L` | `Ctrl+L` | `editorTextFocus` | Select Current Line (⌘L) |
| `editor:undo-selection` | Undo last cursor operation | `Cmd+U` | `Ctrl+U` | `editorTextFocus` | Undo Last Cursor Operation (⌘U) |
| `editor:expand-selection` | Expand selection | `Ctrl+Shift+Cmd+Right` | `Shift+Alt+Right` | `editorTextFocus` | Expand Selection (⌃⇧⌘→) |
| `editor:shrink-selection` | Shrink selection | `Ctrl+Shift+Cmd+Left` | `Shift+Alt+Left` | `editorTextFocus` | Shrink Selection (⌃⇧⌘←) |
| `editor:jump-to-bracket` | Jump to matching bracket | `Cmd+Shift+\` | `Ctrl+Shift+\` | `editorTextFocus` | Jump to Matching Bracket (⇧⌘\) |

Mouse gestures keep CodeMirror's defaults: `Option+drag` selects a rectangle and `Cmd+click` adds a cursor. VS Code's gestures (`Shift+Option+drag`, `Option+click`) are a gap (section 7).

### Search

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `global-search:open` | Search: search in all files | `Cmd+Shift+F` | `Ctrl+Shift+F` | - | Show Search (⇧⌘F) |
| `global-search:replace` | Search: replace in all notes | `Cmd+Option+Shift+F` | `Ctrl+Alt+Shift+F` | - | Replace in Files (⇧⌘H, see decision D6) |
| `editor:find` | Search current file | `Cmd+F` | `Ctrl+F` | - | Find (⌘F) |
| `editor:replace` | Search and replace in current file | `Cmd+Option+F` | `Ctrl+H`, `Ctrl+Alt+F` | - | Replace (⌥⌘F; Windows `Ctrl+H`) |
| `editor:find-next` | Find next | `Cmd+G` | `F3` | `editorFocus` (editor text or its find panel) | Find Next (⌘G in the PDF; Enter in the page) |
| `editor:find-previous` | Find previous | `Cmd+Shift+G` | `Shift+F3` | `editorFocus` (editor text or its find panel) | Find Previous (⇧⌘G) |
| `editor:find-toggle-case` | Toggle match case | `Cmd+Option+C` | `Alt+C` | `searchPanelFocus` | Toggle Find Case Sensitive (⌥⌘C) |
| `editor:find-toggle-regex` | Toggle regular expression | `Cmd+Option+R` | `Alt+R` | `searchPanelFocus` | Toggle Find Regex (⌥⌘R) |
| `editor:find-toggle-word` | Toggle whole word | `Cmd+Option+W` | `Alt+W` | `searchPanelFocus` | Toggle Find Whole Word (⌥⌘W) |
| `editor:find-select-all` | Select all matches of the search | `Option+Enter` | `Alt+Enter` | `searchPanelFocus` | Select All Occurrences of Find Match (⌥Enter) |

### Graph

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `graph:open` | Graph view: Open graph view | `Ctrl+Shift+G` | `Ctrl+Shift+G` | - | Show Source Control (⌃⇧G), same view-opening slot |
| `graph:open-local` | Graph view: Open local graph | `Cmd+K G` | `Ctrl+K G` | - | Tessera |

### Canvas

Most canvas editing keys (undo, redo, select all, duplicate, group, delete, clear selection and zoom) are commands with `canvasFocus` rules, so the command palette and the shortcut editor list them and they can be rebound. A key runs on the canvas that has focus. `canvasFocus` is false while a card's text is being edited, so text keys keep their usual meaning there. The canvas still handles `Enter` (edit the selected card), the arrow keys (nudge) and `Space` (hold to pan) in its own `keydown` handler in `CanvasView.tsx`, because they depend on pointer and gesture state. It also zooms on a typed `+` or `-` that no command handled, which covers non-US layouts and the numpad. `Cmd+X`, `Cmd+C` and `Cmd+V` stay in its clipboard handler and cannot be rebound. In the Obsidian preset, `Cmd+G` opens the graph everywhere except in a canvas, where it groups the selection.

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `canvas:new` | Create new canvas | `Cmd+K C` | `Ctrl+K C` | - | Tessera |
| `canvas:convert-to-file` | Convert card to file | unbound | unbound | `canvasFocus` | Tessera |
| `canvas:zoom-to-fit` | Zoom canvas to fit | `Shift+1` | `Shift+1` | `canvasFocus` | Tessera |
| `canvas:zoom-to-selection` | Zoom canvas to selection | `Shift+2` | `Shift+2` | `canvasFocus` | Tessera |
| `canvas:zoom-in` | Zoom canvas in | `=`, `Shift+=` | `=`, `Shift+=` | `canvasFocus` | Tessera |
| `canvas:zoom-out` | Zoom canvas out | `-` | `-` | `canvasFocus` | Tessera |
| `canvas:undo` | Undo canvas change | `Cmd+Z` | `Ctrl+Z` | `canvasFocus` | Tessera |
| `canvas:redo` | Redo canvas change | `Cmd+Shift+Z`, `Cmd+Y` | `Ctrl+Shift+Z`, `Ctrl+Y` | `canvasFocus` | Tessera |
| `canvas:select-all` | Select all canvas cards | `Cmd+A` | `Ctrl+A` | `canvasFocus` | Tessera |
| `canvas:duplicate` | Duplicate canvas selection | `Cmd+D` | `Ctrl+D` | `canvasFocus` | Tessera |
| `canvas:group` | Group canvas selection | `Cmd+G` | `Ctrl+G` | `canvasFocus && activeViewType != 'markdown'` | Tessera |
| `canvas:delete` | Delete canvas selection | `Delete`, `Backspace` | `Delete`, `Backspace` | `canvasFocus` | Tessera |
| `canvas:clear-selection` | Clear canvas selection | `Escape` | `Escape` | `canvasFocus` | Tessera |

### Bases

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `bases:new` | Databases: Create new database | unbound | unbound | - | Tessera |
| `bases:insert` | Databases: Insert database into note | unbound | unbound | `editorTextFocus` | Tessera |

### Notes workflow

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `daily-notes:open-today` | Daily notes: Open today's daily note | `Cmd+K D` | `Ctrl+K D` | - | Tessera |
| `daily-notes:open-yesterday` | Daily notes: Open yesterday's daily note | unbound | unbound | - | Tessera |
| `daily-notes:open-tomorrow` | Daily notes: Open tomorrow's daily note | unbound | unbound | - | Tessera |
| `daily-notes:open-previous` | Daily notes: Open previous daily note | unbound | unbound | - | Tessera |
| `daily-notes:open-next` | Daily notes: Open next daily note | unbound | unbound | - | Tessera |
| `templates:insert` | Templates: Insert template | `Cmd+K T` | `Ctrl+K T` | `editorTextFocus` | Insert Snippet, unbound |
| `templates:insert-date` | Templates: Insert current date | unbound | unbound | `editorTextFocus` | Tessera |
| `templates:insert-time` | Templates: Insert current time | unbound | unbound | `editorTextFocus` | Tessera |
| `unique-note:create` | Unique note creator: Create new unique note | unbound | unbound | - | Tessera |
| `note-composer:merge` | Note composer: Merge current note into another file | unbound | unbound | - | Tessera |
| `note-composer:extract-selection` | Note composer: Extract current selection | unbound | unbound | `editorHasSelection` | Tessera |
| `note-composer:extract-heading` | Note composer: Extract current heading | unbound | unbound | `editorTextFocus` | Tessera |
| `bookmarks:bookmark-current-file` | Bookmarks: bookmark current file | `Cmd+K B` | `Ctrl+K B` | - | Tessera |
| `bookmarks:bookmark-current-search` | Bookmarks: bookmark current search | unbound | unbound | - | Tessera |
| `bookmarks:bookmark-heading` | Bookmarks: bookmark heading under cursor | unbound | unbound | `editorTextFocus` | Tessera |
| `bookmarks:bookmark-block` | Bookmarks: bookmark block under cursor | unbound | unbound | `editorTextFocus` | Tessera |
| `bookmarks:bookmark-all-tabs` | Bookmarks: bookmark all tabs | unbound | unbound | - | Tessera |
| `bookmarks:open` | Bookmarks: open bookmark | unbound | unbound | - | Tessera |
| `file-recovery:open` | File recovery: Open snapshots | unbound | unbound | - | Timeline, unbound |
| `slides:start` | Slides: Start presentation | unbound | unbound | - | Tessera |
| `audio-recorder:start` | Audio recorder: Start recording | unbound | unbound | - | Tessera |
| `audio-recorder:stop` | Audio recorder: Stop recording | unbound | unbound | - | Tessera |
| `web-viewer:open` | Web viewer: Open web page | unbound | unbound | - | Simple Browser: Show, unbound |
| `import:markdown-folder` | Importer: Import a folder of Markdown files | unbound | unbound | - | Tessera |
| `import:convert-links` | Importer: Convert links between Markdown and wikilink styles | unbound | unbound | - | Tessera |
| `import:convert-links-to-wikilinks` | Importer: Convert Markdown links to wikilinks in this note | unbound | unbound | - | Tessera |
| `import:convert-links-to-markdown` | Importer: Convert wikilinks to Markdown links in this note | unbound | unbound | - | Tessera |
| `import:convert-vault-links-to-wikilinks` | Importer: Convert Markdown links to wikilinks in the whole vault | unbound | unbound | - | Tessera |
| `import:convert-vault-links-to-markdown` | Importer: Convert wikilinks to Markdown links in the whole vault | unbound | unbound | - | Tessera |
| `export:vault-zip` | Export: Download the vault as a ZIP file | unbound | unbound | - | Tessera |
| `export:note-html` | Export: Download this note as HTML | unbound | unbound | - | Tessera |
| `uri:copy-link` | URI: Copy link to this note | unbound | unbound | - | Tessera |
| `read-aloud:toggle` | Read aloud: play or pause | `Cmd+K A` | `Ctrl+K A` | - | Tessera |
| `read-aloud:read-note` | Read aloud: read note from the top | unbound | unbound | - | Tessera |
| `read-aloud:read-from-cursor` | Read aloud: read from cursor | unbound | unbound | - | Tessera |
| `read-aloud:read-section` | Read aloud: read current section | unbound | unbound | - | Tessera |
| `read-aloud:read-selection` | Read aloud: read selection | unbound | unbound | - | Tessera |
| `read-aloud:stop` | Read aloud: stop | unbound | unbound | - | Tessera |
| `read-aloud:next-sentence` | Read aloud: next sentence | unbound | unbound | - | Tessera |
| `read-aloud:previous-sentence` | Read aloud: previous sentence | unbound | unbound | - | Tessera |
| `read-aloud:faster` | Read aloud: speed up | unbound | unbound | - | Tessera |
| `read-aloud:slower` | Read aloud: slow down | unbound | unbound | - | Tessera |
| `read-aloud:go-to-note` | Read aloud: go to the note being read | unbound | unbound | - | Tessera |
| `read-aloud:choose-voice` | Read aloud: choose voice | unbound | unbound | - | Tessera |
| `read-aloud:rate-voice` | Read aloud: rate this voice | unbound | unbound | - | Tessera |
| `read-aloud:export-ratings` | Read aloud: export engine trial notes | unbound | unbound | - | Tessera |

### Window

| Command id | Command | macOS default | Windows/Linux default | When | VS Code equivalent |
| --- | --- | --- | --- | --- | --- |
| `window:zoom-in` | Zoom in | `Cmd+=`, `Cmd+Shift+=` | `Ctrl+=`, `Ctrl+Shift+=` | - | Zoom In (⌘=) |
| `window:zoom-out` | Zoom out | `Cmd+-` | `Ctrl+-` | - | Zoom Out (⌘-) |
| `window:reset-zoom` | Reset zoom | `Cmd+0` | `Ctrl+0` | - | Reset Zoom (⌘Numpad0) |
| `app:switch-vault` | Switch vault | `Cmd+K Cmd+O` | `Ctrl+K Ctrl+O` | `!visualEditorTextFocus` | Open Folder |

The title-page and console start screens use `Cmd+O` (`Ctrl+O` on Windows and Linux) for **Open folder** when the host can pick a folder. That shortcut applies while the vault picker is on screen.
| `app:toggle-zen-mode` | Toggle zen mode | `Cmd+K Z` | `Ctrl+K Z` | - | Toggle Zen Mode (⌘K Z; leave with Escape Escape) |
| (menu role) | Toggle full screen | `Ctrl+Cmd+F` | `F11` | - | Toggle Full Screen (⌃⌘F) |

Baseline keys that no table row owns and that the defaults never bind: `Cmd+Z`, `Cmd+Shift+Z` (`Ctrl+Y` on Windows), `Cmd+X`, `Cmd+C`, `Cmd+V`, `Cmd+A`, `Cmd+Q`, `Cmd+H`, `Cmd+Option+H`, `Cmd+M`, arrows, `Home`, `End`, `Cmd+Left`/`Right`/`Up`/`Down`, `Option+Left`/`Right` word motion, `Backspace`/`Delete` variants.

Tally: 157 existing commands (all rows above without, counting `goto-tab-1` to `-8` as 8 and `set-heading-1` to `-6` as 6) plus 53 new commands. 64 existing commands change or gain a default (28 move to a different key, 36 gain a binding or a `when`; section 7 breaks this down). The other 93 keep their key or stay deliberately unbound.

## 3. macOS collision review

Checked against the system shortcuts and Electron menu roles that Tessera's menu (`electron/menu.ts`) uses. A binding that collides is either moved or kept with an explicit reason.

| System or role shortcut | Owner | Result |
| --- | --- | --- |
| `Cmd+Tab`, `Cmd+Shift+Tab`, `Cmd+backtick` | macOS app and window switcher | Removed from `workspace:next-tab` and `workspace:previous-tab`. No default uses them. |
| `Cmd+H`, `Cmd+Option+H` | App menu `hide`, `hideOthers` | Unbound. Replace on macOS is `Cmd+Option+F` only. Highlight is `Cmd+Shift+H`, which no role owns. |
| `Cmd+M`, `Cmd+Q`, `Cmd+,` | `windowMenu` minimize, `quit`, Settings | `Cmd+M` and `Cmd+Q` unused. `Cmd+,` is the Settings menu item. |
| `Cmd+Space`, `Ctrl+Space`, `Cmd+Option+Space` | Spotlight, input source, Finder search | Unused. VS Code's Trigger Suggest `Ctrl+Space` is deliberately not bound. |
| `Ctrl+Left`, `Ctrl+Right`, `Ctrl+Up`, `Ctrl+Down` | Mission Control spaces and views | Unused. Group focus uses `Cmd+K Cmd+Arrow` chords. |
| `Ctrl+1` to `Ctrl+9` | Switch to Desktop N | Off by default in System Settings. `workspace:goto-tab-N` uses them, as VS Code does. When the System Settings option is on, macOS takes the key first. |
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
| `Cmd+Z`, `Cmd+Shift+Z`, `Cmd+X`, `Cmd+C`, `Cmd+V`, `Cmd+A` | `editMenu` role | Not bound by any default. The canvas binds `Cmd+A`, `Cmd+Z` and `Cmd+Shift+Z` under `canvasFocus`. |
| `F1`, `F2`, `F3`, `F12` | Media keys on laptops that do not use F-keys as standard | `F1` has `Cmd+Shift+P` as the primary binding. `F2`, `F12` and `Option+F12` need `Fn` when the Mac uses media keys; the shortcut editor shows the bound key without that note. |
| `Cmd+Enter`, `Cmd+Shift+Enter` | Text-input basics: none on macOS | Used for line insertion as in VS Code. |
| Emacs-style `Ctrl+A`, `Ctrl+E`, `Ctrl+K`, `Ctrl+L`, `Ctrl+B`, `Ctrl+F`, `Ctrl+N`, `Ctrl+P`, `Ctrl+D`, `Ctrl+H`, `Ctrl+O`, `Ctrl+T`, `Ctrl+V`, `Ctrl+Y` | macOS text-input basics (CodeMirror's `emacsStyleKeymap` mirrors them) | No default binds a bare `Ctrl+letter` on macOS, except `Ctrl+G` (`editor:go-to-line`, which VS Code also binds; macOS text fields do not use `Ctrl+G`) and `Ctrl+Shift+G` (graph). |

Windows and Linux notes: `Alt+Left`/`Alt+Right` for Back and Forward shadows CodeMirror's syntax-tree cursor movement (rarely used), and `Ctrl+Alt+Up`/`Down` for multi-cursor collides with workspace switching on some Linux desktops (VS Code's Linux defaults use `Shift+Alt+Up`/`Down`, noted above). CodeMirror's own `Mod-g` find-next entry is dropped, so Go to Line (`Ctrl+G`) and Graph (`Ctrl+Shift+G`) win there; Find Next is `F3`. `Ctrl+Shift+V` is Reading view, so plain paste is `Ctrl+Alt+Shift+V` there.

### Same key, different context

| Key | Context A | Context B |
| --- | --- | --- |
| `Cmd+B` | `editorTextFocus`: bold | `!editorTextFocus`: toggle left sidebar |
| `Cmd+D` | `editorTextFocus`: add selection to next match | `canvasFocus`: duplicate selection |
| `Cmd+G` | `editorFocus`: find next on macOS (Go to Line uses `Ctrl+G` on every platform) | `canvasFocus`: group selection |
| `Cmd+A`, `Cmd+Z`, `Cmd+Shift+Z` | text editing (system or CodeMirror) | `canvasFocus`: select all and history |
| `Cmd+Backspace` | editor: delete to line start (CodeMirror) | file explorer handler: delete the selected rows |
| `Cmd+Option+C`, `Cmd+Option+R`, `Cmd+Option+W` | `searchPanelFocus`: find toggles | no other owner |
| `Option+Enter` | `searchPanelFocus`: select all matches | no other owner (follow link moved to `F12`) |
| `Escape`, `Delete` | `canvasFocus`: clear or delete the selection | local keys in lists, menus and modals; no default binds them |
| `Shift+1`, `Shift+2`, `=`, `-` | `canvasFocus`: zoom | typing in editable fields (the registry ignores keys without `Cmd`, `Ctrl` or `Option` there) |

The focus contexts (`editorTextFocus`, `searchPanelFocus`, `inputFocus`, `explorerFocus`, `graphFocus`, `canvasFocus`, `basesFocus`, `diagramFocus`, `terminalFocus`) are mutually exclusive, and `editorFocus` is true for the first two. The conflict check enumerates every assignment of the context keys two `when` clauses mention and reports a conflict only when both clauses can hold at once.

### Collision decisions

- **D1. `Cmd+K` opens the link popover in visual editor text and starts chords elsewhere.** The `visualEditorTextFocus` context separates those defaults. Insert link also uses `Cmd+Option+K` (`Ctrl+Alt+K`) in editor text. The Obsidian preset puts links on `Cmd+K` in every editing mode and removes the chords that start with it.
- **D2. Cmd+B resolves by context.** Bold wins in the editor (the universal writing key), the sidebar wins elsewhere, and `Cmd+K Cmd+B` toggles the sidebar from anywhere. The right sidebar takes VS Code's secondary sidebar key, `Cmd+Option+B`.
- **D3. `Cmd+Shift+V` is Reading view.** VS Code binds it to Markdown preview. Plain paste uses the macOS system key `Cmd+Option+Shift+V`.
- **D4. `Cmd+L` is Select line (VS Code).** The checkbox toggle is `Cmd+Option+X`; the Obsidian preset puts it back on `Cmd+L`.
- **D5. `Cmd+E` is inline code.** `Cmd+Shift+E` shows the explorer (VS Code), and `Cmd+E` is the inline-code key in Notion and Slack.
- **D6. `Cmd+Shift+H` is Highlight.** VS Code uses it for Replace in Files. Tessera binds that command (`global-search:replace`) to `Cmd+Option+Shift+F` (`Ctrl+Alt+Shift+F`) and keeps Highlight on `Cmd+Shift+H`.
- **D7. Graph is `Ctrl+Shift+G`.** `Cmd+G` is Find Next in VS Code and every macOS app. `Ctrl+Shift+G` is VS Code's slot for a sidebar view (Source Control).
- **D8. Tab cycling never uses `Cmd+Tab`,** which macOS keeps. `Ctrl+Tab` cycles in tab order, while VS Code's `Ctrl+Tab` walks most-recently-used order; `workspace:recent-tabs` does not exist (section 7).
- **D9. `Cmd+1` to `Cmd+3` focus tab groups, `Ctrl+1` to `Ctrl+9` pick a tab.** On Windows and Linux `Alt+1` to `Alt+9` pick tabs. Obsidian picks tabs with `Cmd+1` to `Cmd+9`, which the Obsidian preset restores.
- **D10. Back and Forward use `Ctrl+-` and `Ctrl+Shift+-` on macOS,** as in VS Code, which leaves `Cmd+Option+Left`/`Right` for tab cycling.
- **D11. `Cmd+Option+0` is Remove heading.** VS Code uses it for Toggle Editor Layout, which Tessera does not have. If that command arrives, give it a chord such as `Cmd+K Cmd+9` and leave Remove heading where it is.
- **D12. Notes-app commands live under the `Cmd+K` prefix** (`D`, `T`, `G`, `B`, `C`, `S`, `E`). They are free in VS Code's defaults. A single letter after `Cmd+K` is distinct from a `Cmd+K Cmd+letter` VS Code chord, so `Cmd+K T` (insert template) and `Cmd+K Cmd+T` (theme) can coexist.

## 4. Shortcut editor

The shortcut editor is a workspace view of type `keybindings` (`src/features/core/keybindings/`). `app:open-hotkeys` (`Cmd+K Cmd+S`) opens it as a tab, as do the command palette and the "Open keyboard shortcuts" button in Settings > Hotkeys. That settings tab also holds the keymap preset picker and a count of custom rules with an "Edit JSON" button.

The header shows the number of bindings, commands and custom rules, the keymap preset picker ("Tessera (VS Code style)" or "Obsidian") and four buttons: "Edit JSON", "Cheat sheet", "Import Obsidian hotkeys" (shown when the vault has `.obsidian/hotkeys.json`) and "Reset all". A banner appears when `keybindings.json` does not parse or has invalid rules, and clicking it opens the JSON editor.

Below the header sit the search box ("Type to search in keybindings"), a record-keys toggle inside the box (also `Alt+K`), filter chips for Custom, Conflicts and Unbound with counts, and a category picker. Free text matches command names and ids. Filter tokens narrow further: `@source:user`, `@source:default`, `@command:editor:`, `@keybinding:mod+b`, `@when:editorTextFocus` and `@category:Editor`. In record-keys mode, key presses go to the search instead of running commands, and the table lists every binding on the recorded sequence, on a chord that starts with it, or on a prefix of it. `Escape` leaves record-keys mode.

The table is virtualized and sortable by each column:

| Column | Content |
| --- | --- |
| Command | Display name with the command id in muted text |
| Keybinding | Keycaps in platform glyphs (⌘ ⌥ ⌃ ⇧ on macOS), chord steps with a gap between them, "Unbound" in italics, a warning icon when the binding conflicts |
| When | The `when` expression in monospace, empty for global bindings |
| Source | Default, Preset, Plugin or User |

A command with several bindings has one row per binding. Unbound commands have one row each.

Recording starts with a double-click on a row, `Enter` on the focused row or "Change keybinding" in the context menu. The recorder dialog captures keys through the registry's capture mode, so `Cmd+W` or `Cmd+Q` are recorded instead of acting. It accepts up to two steps (a third key press starts over), commits on a plain `Enter` and cancels on a plain `Escape`. While recording it lists every binding the new key would conflict with ("Also bound to:") and offers "Keep both" or "Replace", where Replace removes the other binding with a `-command` rule. It refuses keys macOS keeps for itself (`Cmd+Tab`, `Cmd+H`, `Cmd+M`, `Cmd+Q`, `Cmd+Space` and the others in `MAC_RESERVED` in `src/core/keybindings/edits.ts`) and says why.

The context menu (right-click, the `ContextMenu` key or `Shift+F10`) has Change keybinding, Add another keybinding, Change when expression, Remove keybinding, Reset keybinding, Copy command id, Show same keybindings and Pin to command palette (or Unpin). `Delete` on a row removes its binding. Editing a default binding writes a `-command` rule followed by the new rule; editing a user rule changes it in place. Reset keybinding removes the user rules for that command.

Reset all asks for confirmation, copies `keybindings.json` to `.tessera/keybindings.backup.json` and then empties the rule list.

"Edit JSON" (`app:open-hotkeys-json`) shows the file in a plain text editor with Save (`Cmd+S`), Revert and a list of parse errors and invalid rules.

The cheat sheet (`app:print-keyboard-cheat-sheet`) lists every bound command with its primary key, grouped by category in a fixed order (General, Navigation, Tabs and panes, Sidebars and panes, File explorer, Editor, Search, Graph, Canvas, Bases, Notes workflow, Window, Plugins). A switch shows the keys for macOS or for Windows and Linux, so a card can be printed for another machine. Print uses the same `window.print` path as PDF export.

The command palette shows each command's primary binding as keycaps, chords included.

## 5. `.tessera/keybindings.json`

The file holds the user's rules as a JSON array, evaluated after the defaults, the preset and plugin keys:

```json
[
  { "key": "mod+shift+p", "command": "command-palette:open" },
  { "key": "mod+k mod+k", "command": "editor:insert-link", "when": "editorTextFocus" },
  { "key": "mod+p", "command": "-command-palette:open" },
  { "key": "ctrl+tab", "command": "", "when": "isMac" }
]
```

- `key`, `mac`, `win`, `linux`: as in section 1. `cmd`, `meta`, `ctrl`, `alt`, `option` and `shift` are accepted as modifiers; `cmd` and `meta` mean the Meta key on every platform, so portable files use `mod`. The app writes `mod` for whichever of Cmd or Ctrl is the platform's primary modifier.
- `command`: a command id, `-id` to remove bindings, or `""` to disable the key. A removal with a key affects only that key. A removal without a key also covers shortcuts added to the command's defaults.
- `when`: optional context expression.
- `args`: optional value passed to the command's `run`.

The file accepts comments and trailing commas (JSONC). Tessera writes it with a short comment header and one rule per line. A rule with a missing command, an unknown key name or a `when` that does not parse is skipped and reported in the shortcut editor; the other rules apply. A file that does not parse at all keeps the last good rules in effect, shows a notice with the line number and is left untouched.

Edits made outside the app apply without a restart: the registry checks the file's modification time when the window gains focus, when the page becomes visible and every 5 seconds. Older vaults kept overrides in `settings.hotkeys`; on the first start with this file, those entries become rules here and `settings.hotkeys` is cleared.

The preset choice is stored as `settings.keymapPreset` (`"tessera"` or `"obsidian"`), outside this file.

## 6. Obsidian preset and import

The Obsidian preset (`src/core/keybindings/presets.ts`) moves these commands back to Obsidian's keys: `Cmd+P` palette, `Cmd+O` switcher, `Cmd+G` graph, `Cmd+E` reading view, `Cmd+Shift+E` inline code, `Cmd+K` insert link, `Cmd+L` toggle checkbox, `Option+Enter` follow link, `Cmd+Shift+V` plain paste, `Cmd+Option+Left`/`Right` back and forward, `Cmd+Shift+[`/`]` sidebars, `Cmd+Shift+\` split down, `Ctrl+Tab` and `Cmd+PageDown`/`PageUp` tab cycling, `Cmd+1` to `Cmd+9` tab picking and `Cmd+Ctrl+Arrow` group focus. To leave no conflicts it removes every default chord that starts with `Cmd+K`, plus the defaults that would clash with the restored keys (for example `Cmd+L` select line and `Cmd+1` to `Cmd+3` group focus). A unit test checks that the preset has no conflicts on macOS or Windows.

"Import Obsidian hotkeys" (`app:import-obsidian-hotkeys`) reads `.obsidian/hotkeys.json` (shape `{ "<obsidian-id>": [{ "modifiers": ["Mod", "Shift"], "key": "P" }] }`), maps the ids through `HOTKEY_COMMAND_MAP` in `src/features/customize/obsidianImport/map.ts` and appends rules to `keybindings.json`: a `-command` rule for each mapped command, then one rule per Obsidian key. An Obsidian id with an empty list therefore leaves the command unbound. A notice reports the count and lists unmapped ids with the reason. The one-time Obsidian settings import uses the same rules.

## 7. Gaps

Commands from the design that do not exist:

- `editor:peek-link` (`Option+F12`): Tessera has no inline link preview to open.
- `graph:zoom-to-fit`: the graph view has no keyboard handler of its own, so there is no key to move.
- `canvas:edit-card`: `Enter` stays in the canvas's own handler (section 2, Canvas).
- `app:open-vault-new-window` and `app:close-window`: the Electron menu items do these. The `close` role owns `Cmd+Shift+W` natively.
- `workspace:recent-tabs` (most-recently-used order for `Ctrl+Tab`), `editor:cut-line` and `editor:copy-line`, `editor:toggle-line-wrap` and `app:toggle-bottom-panel`.

Other gaps:

- `app:delete-file` has no default key. The file explorer deletes its selected rows with `Delete` and `Cmd+Backspace` itself, and the command acts on the active file, which may differ from the selection.
- `app:reveal-in-explorer` still exists (hidden) beside `file-explorer:reveal-active-file`.
- Mouse gestures keep CodeMirror's defaults (`Cmd+click` adds a cursor, `Option+drag` selects a rectangle).
- Dead-key and non-US layout handling is covered by unit tests with synthetic events; it has not been tried on a physical AZERTY or German keyboard.

## 8. Source files

| File | Role |
| --- | --- |
| `src/core/commands.ts` | `CommandRegistry`: layers, resolution, dispatch, chords, capture mode, user rules |
| `src/core/keybindings/keys.ts` | Chord parsing, normalization, event capture, keycap labels |
| `src/core/keybindings/when.ts` | `when` parser and evaluator |
| `src/core/keybindings/engine.ts` | Rule resolution and dispatch decisions |
| `src/core/keybindings/conflicts.ts` | Conflict detection (satisfiability of two `when` clauses) |
| `src/core/keybindings/context.ts` | Context keys from the DOM |
| `src/core/keybindings/defaults.ts` | Default table, categories |
| `src/core/keybindings/presets.ts`, `presetInfo.ts` | Keymap presets |
| `src/core/keybindings/file.ts` | JSONC parsing, serialization, file watching, `settings.hotkeys` migration |
| `src/core/keybindings/edits.ts` | Rule edits behind the shortcut editor, macOS-reserved keys |
| `src/core/keybindings/keyFormats.ts` | Electron accelerator and CodeMirror key name conversion |
| `src/core/keybindings/startup.ts` | What boot loads in a separate chunk (defaults, file, presets) |
| `src/features/core/keybindings/` | Shortcut editor view, recorder, cheat sheet, Obsidian hotkey import, chord status item |
| `src/ui/KeyCombo.tsx` | Keycap rendering |
| `src/editor/cm/setup.ts` | CodeMirror keymaps that step aside for commands |
| `src/platform/menuCommands.ts`, `src/platform/menuKeymap.ts`, `electron/menu.ts` | Native menu items and their accelerators |
| `tests/unit/keybindings_engine.test.ts`, `tests/e2e/keybindings.spec.ts` | Tests |
