# Tessera 0.6.2

Tessera 0.6.2 shows the selection inside code blocks and makes line start in a list item stop after the marker.

## Editor

- Text selected inside a code block shows the selection color in live preview and source mode. In 0.6.1 selected code looked unselected, because the block's background covered the selection.
- Home and Cmd-Left in a list item go to the start of its text, after `- `, `1. ` or `- [ ] `. With Shift they select the text without the marker. A second press goes on to the start of the line, and Ctrl-A on a Mac goes straight there.

## Known limits

- Inside a code block the selection color covers the text only. Outside it the color runs the full width of the line.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.6.1 release notes](RELEASE_NOTES_0.6.1.md) describe the quick switcher fix and the Phonon voice.
