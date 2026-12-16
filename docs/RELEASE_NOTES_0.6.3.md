# Tessera 0.6.3

Tessera 0.6.3 shows the selection inside inline code.

## Editor

- Text selected inside inline code shows the selection color in live preview. In 0.6.2 selected inline code looked unselected, because its background covered the selection. Source mode was already correct.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.6.2 release notes](RELEASE_NOTES_0.6.2.md) describe the code block selection fix and line start in list items.
