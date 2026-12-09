# Tessera 0.5.0

Tessera 0.5.0 follows `obsidian://` links that other apps open, so the Obsidian Web Clipper, Shortcuts and launchers can save into a Tessera vault.

## Links from other apps

- The setting "Open Obsidian links in Tessera" (Settings, "Files and links", "Links from other apps") makes Tessera the macOS handler for `obsidian://` links. It is off until you turn it on, and turning it off hands the links back to Obsidian.
- The Obsidian Web Clipper works once the setting is on and the vault name in the clipper matches the vault's name in Tessera. Clips to a note and to the daily note both work.
- Every action works from outside the app: `open`, `new`, `search` and `daily`, under the `obsidian://` and `tessera://` schemes. Links can take their text from the clipboard, and they can append to, prepend to or overwrite a note.
- A link reaches the vault it names. A link without a vault goes to the window you used last, and a link for a vault Tessera does not have shows a message and writes nothing.
- A link that arrives while a vault is still opening waits and is followed once the vault is ready.

## Safety

- Tessera asks before a link creates or changes a note. The question names the note, the vault and the number of characters, and says when the text comes from the clipboard.
- The question opens with the focus on Cancel, so a key pressed as the window comes forward declines. Only one such question is open at a time.
- A link for a remote vault that has no open window asks before it connects to the server.

See [OBSIDIAN_URI.md](OBSIDIAN_URI.md) for every link form and rule.

## Known limits

- The `heading`, `spacing`, `paneType`, `x-success` and `x-error` parameters are ignored, and the `unique` action is not supported.
- Tessera does not know Obsidian's own vault ids, so a link has to name the vault by its name.
- When no other app declares `obsidian://`, macOS sends the links to Tessera even with the setting off. Tessera then shows a message that names the setting and does not follow the link.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files.
