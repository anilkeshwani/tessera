# Integrated terminal

The macOS and Linux apps have a terminal in a panel under the note tabs. The web and mobile apps do not include it.

## Open and close

Press `` Ctrl+` ``, the VS Code shortcut, or run "Toggle terminal" (`terminal:toggle`) from the command palette or the View menu. When the panel is open but focus is elsewhere, the same key moves focus into the terminal. Pressed inside the terminal, it hides the panel and returns focus to the note. The shell keeps running while the panel is hidden.

Drag the panel's top edge to change its height, or double-click the edge to reset it. The vault remembers the height.

## Shell

The terminal runs the shell in `SHELL` as an interactive login shell, so your dotfiles, `PATH`, prompt and aliases load. It starts in the vault's folder, or in your home folder for a remote vault. Each window has one shell. It ends when you close the window, switch vaults or quit. After `exit`, the next toggle starts a fresh shell.

`TERM_PROGRAM` is `Tessera`, so a dotfile can tell where it runs.

## Keys

`Ctrl` and `Option` keys and the function keys go to the shell. On Linux the app's own `Ctrl` shortcuts therefore do not run while the terminal has focus. `` Ctrl+` ``, `Ctrl+Tab` and shortcuts with `Ctrl+Shift` still do, except `Ctrl+Shift+C` and `Ctrl+Shift+V`, which copy the selection and paste. The panel's buttons end the shell and hide the panel. On macOS `Cmd` shortcuts still run app commands, with these exceptions:

| Key | Action |
| --- | --- |
| `Cmd+K` | Clear the terminal (`terminal:clear`) |
| `Cmd+W` | End the shell and close the panel (`terminal:kill`) |
| `Cmd+Left`, `Cmd+Right` | Start and end of the line |
| `Cmd+Backspace` | Delete to the start of the line |
| `Option+Left`, `Option+Right` | Back and forward one word |

The three commands can be rebound in the shortcut editor. Use the `terminalFocus` context key for a key that applies only in the terminal.

## Appearance

The font, size and colors come from the active theme's variables: `--font-mono`, `--font-size-ui` and the `--color-*` palette. They follow theme, dark mode and snippet changes. Text colors that are too faint against the background are adjusted to a 4.5:1 contrast.
