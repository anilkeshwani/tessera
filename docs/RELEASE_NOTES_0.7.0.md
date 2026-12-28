# Tessera 0.7.0

Tessera 0.7.0 adds an integrated terminal to the desktop app, sets note text to the sidebar text size and writes italics with underscores.

## Terminal

- `` Ctrl+` `` opens a terminal panel under the tabs in the desktop app and focuses it. Pressed inside the terminal, the same key hides the panel and returns focus to the note.
- The terminal runs your login shell in the vault folder, so your dotfiles and `PATH` load as they do in any other terminal. A remote vault gets a shell in your home folder on this Mac.
- Each window has one shell. It keeps running while the panel is hidden, and after `exit` the next toggle starts a fresh one.
- Inside the terminal, `Ctrl`, `Option` and the function keys go to the shell. `Cmd+K` clears the screen and `Cmd+W` ends the shell.
- Colors and font follow the theme. Drag the top edge of the panel to resize it, and double-click the edge to reset the height. The height is saved with the vault.
- "Toggle terminal", "Clear terminal" and "Kill terminal" are in the command palette and can be rebound. "Toggle Terminal" is also in the View menu.

See [TERMINAL.md](TERMINAL.md).

## Appearance

- Note text in the reading view and the editor defaults to the sidebar text size, 13px on desktop. It was 16px. Phones and tablets keep 16px.
- The readable line width scales with the text size, so a line holds about the same number of characters at any size.
- The "Font size" setting under Settings > Appearance still sets any size you choose.

## Editor

- The italic command (`Cmd+I`, the command palette and the toolbars) writes `_text_`. It wrote `*text*` before. "Italic marker" under Settings > Editor switches back to asterisks.
- Inside a word the command uses asterisks whatever the setting, because Markdown ignores underscores next to a letter or digit.
- Turning italic off removes either marker.
- Italic on a selected `**bold**` gives bold italic. In 0.6.3 it turned the bold into italic.

## Settings

- Settings opens on General on desktop. In 0.6.3 it opened on Plugins, Sync or Feature toggles when one of them was present.

## Known limits

- A vault opened in an earlier version keeps 16px note text, because that size is already stored in `.tessera/settings.json`. Reset "Font size" under Settings > Appearance to get the sidebar size.
- A plugin runs in the same page as the terminal, so an enabled plugin can start a shell and send it commands without asking. Enable only plugins you trust.
- The terminal has one shell per window, with no split terminals, clickable links or search.
- `Cmd+W` and closing the window end a running job in the terminal without asking.
- Italics in pasted rich text are written with asterisks.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.6.3 release notes](RELEASE_NOTES_0.6.3.md) describe the inline code selection fix.
