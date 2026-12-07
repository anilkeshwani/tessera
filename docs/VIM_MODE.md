# Vim mode

Vim key bindings are not active in the editor. No CodeMirror 6 Vim package is installed (`@replit/codemirror-vim` is absent from `node_modules`), and this build adds no dependencies. The setting, the lazy loader and the surface rules exist and are tested; the editor wiring below waits for the package.

## What exists

- Setting `editor.vimMode` (default `false`), shown as "Vim key bindings" under Settings > Editor. The Obsidian importer maps Obsidian's `vimMode` onto it. Turning it on adds no modal editing; its only effect is that `Escape` stops moving focus to the tab strip (see step 4).
- `src/editor/vim/vimLoader.ts`:
  - `createVimLoader(importer)` imports the backend on the first `load()` call, caches the result and returns `{ status: 'ready', backend }` or `{ status: 'unavailable', reason }`. A failed import never throws into the editor.
  - `vimAppliesTo(surface)` is true for `live`, `source` and `embed` editors and false for `visual`, `table-cell` and `single-line`.
  - `formatVimStatus(change, pendingKeys)` turns the package's mode change event into status bar text: `NORMAL`, `INSERT`, `VISUAL`, `VISUAL LINE`, `VISUAL BLOCK`, `REPLACE`, followed by pending keys such as `NORMAL d2`.
- `src/editor/vim/vimBackend.ts` is the only module that will import the package. It throws `VimUnavailableError` until then.
- `tests/unit/editor_vim_loader.test.ts` covers the default, single lazy import, the unavailable backend, surface rules and status text.

Nothing on the startup path imports `src/editor/vim/`.

## Integration plan

### 1. Add the package

Add `@replit/codemirror-vim` to `dependencies` (it peers on `@codemirror/state`, `view`, `language`, `search` and `commands`, all present). Replace the body of `createVimBackend()` with:

```ts
import { vim, Vim, getCM } from '@replit/codemirror-vim';
export function createVimBackend(): VimBackend {
  defineExCommands(Vim);
  return { extension: () => vim({ status: false }), Vim, getCM };
}
```

Extend `VimBackend` with the `Vim` API object and `getCM` so the status bar and Ex commands can reach them. Vite splits the dynamic import into its own chunk, so the startup bundle grows only by the loader call.

### 2. Wire the setting into editors

Use one `Compartment` per editor, created in `src/editor/cm/setup.ts` next to the `lineNumbers` compartment. In `MarkdownView.tsx`, add `s.editor.vimMode` to the effect at line 461 that reconfigures compartments:

- Setting on: `await loader.load()`; if `ready`, reconfigure the compartment with `Prec.highest(backend.extension())`. If `unavailable`, show one notice with the reason and leave the editor unchanged.
- Setting off: reconfigure with `[]`. The package stays in memory but no longer handles keys.

Embedded editors (`src/editor/embed/session.ts`) get the same compartment. The table cell editor (`src/editor/live/table.ts`) never receives it, because a cell is a single-line input where `Escape` and `Enter` already leave the cell. Visual mode (`src/editor/visual/`) is a contenteditable surface without CodeMirror, so the package cannot run there; it stays excluded and the status item hides while visual mode is showing. Callers check `vimAppliesTo(surface)` before adding the compartment.

### 3. Key precedence with the app's keybinding engine

The package's keymap runs at `Prec.highest`, so in normal and visual mode it sees keys before CodeMirror's default keymap. App chords reach the app first: `src/bootstrap.ts` registers the keybinding engine's `keydown` listener on `window` in the capture phase, so bound chords such as `mod+k`, `mod+w` and `mod+p` run before any editor keymap. Check that the engine binds no unmodified key that fires while the editor has focus. The rule to keep:

- Keys with Cmd or Ctrl (on macOS, Cmd) go to the app engine. Vim's Ctrl bindings on macOS (`Ctrl+v`, `Ctrl+r`, `Ctrl+o`) keep working because the app binds `mod` to Cmd there.
- Unmodified keys and Shift keys go to Vim when the editor has focus.
- `commandAwareKeymap` in `setup.ts` already skips CodeMirror bindings the app claims; Vim's keymap must be added outside it so Vim's own keys are not filtered.

### 4. Escape

`MarkdownView.tsx` (line 307) binds `Escape` at `Prec.lowest` to move focus to the tab strip, and returns `false` when `vimMode` is on. Change that check to "the Vim compartment is active", so `Escape` keeps leaving the editor when the package failed to load. With Vim active, `Escape` leaves insert or visual mode, and in normal mode it falls through to popovers and menus, which handle `Escape` on their own elements before the editor sees it. Leaving the editor from normal mode uses the existing focus commands.

### 5. Status bar mode indicator

Register a status bar item `vim-mode` from `MarkdownView` (`ws.registerStatusBarItem`) only while the setting is on and the focused editor has Vim. Listen to `getCM(view).on('vim-mode-change', ...)` for the mode and `on('vim-keypress')` plus `on('vim-command-done')` for pending keys, store them in a signal and render `formatVimStatus(...)`. Remove listeners when the view is destroyed. The item uses an `aria-live="polite"` region.

### 6. Ex commands and links

In `defineExCommands(Vim)`:

- `:w` and `:write` call the note model's `flush()` (the same path as autosave) and then run the save command if one is registered.
- `:q` and `:quit` run `workspace:close`; `:wq` and `:x` do both.
- `gd` in normal mode follows the link under the cursor through the existing follow link command; `Vim.mapCommand('gd', 'action', 'followLink', ...)`. Enter keeps its Vim meaning (move down a line).

### 7. Clipboard

`Vim.defineRegister('+', ...)` and `'*'` with a register object whose `setText` calls `navigator.clipboard.writeText` and whose `toString` returns the last text read. Reads use `navigator.clipboard.readText()` before a paste command (`"+p`); in Electron the main process clipboard is available through the existing bridge if the renderer permission is denied. The unnamed register stays internal, matching Vim's default.

### 8. Tests

- Unit: loader caching, surface rules, status text (done); Ex command table maps `w`, `q`, `wq` to the right app commands.
- e2e in `tests/e2e/vim_mode.spec.ts` on the demo vault: turn the setting on in Settings, Editor; `dd` deletes a line; `ciw` changes a word; `v` + `y` + `p` yanks and pastes; `u` undoes; the status bar shows `NORMAL`, then `INSERT` after `i`, then `VISUAL` after `v`, and `NORMAL d` while `d` is pending; `:w` flushes the note to disk; `Cmd+K` chords still run; turning the setting off restores plain typing. A startup test confirms no Vim chunk loads while the setting is off.
