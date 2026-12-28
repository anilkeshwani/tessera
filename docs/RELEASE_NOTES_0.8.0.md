# Tessera 0.8.0

Tessera 0.8.0 resolves links through a note's `aliases` property.

## Links

- A link can use any name listed under `aliases` in a note's properties. If `People/Lawrence R. Rabiner.md` has the alias `L. Rabiner`, then `[[L. Rabiner]]` and `[[People/L. Rabiner]]` both open it, and both count among its backlinks. In 0.7.0 such links were unresolved, and clicking one created a new note.
- A file with the linked name always wins over an alias, so no link that resolved to a file changes its target.
- A link with a folder matches only notes in that folder. `[[People/L. Rabiner]]` needs the note to be in a folder named `People`. Links that start with `/`, `./` or `../` need the exact folder.
- Headings and blocks work through an alias: `[[L. Rabiner#Early work]]` opens that heading in the canonical note.
- Adding or removing an alias updates the links that use it without a restart. A new file with the alias's name takes the links over, and deleting it gives them back.
- When two notes list the same alias, the link opens the one closest to the note that contains the link.
- Renaming or moving a note leaves alias links as written.
- The graph, the outgoing links pane and the unresolved link counts follow the resolved note.

Obsidian does not resolve links through aliases. A vault that relies on this shows those links as unresolved in Obsidian. For links that work in both apps, write `[[Lawrence R. Rabiner|L. Rabiner]]`, which is what Tessera inserts when you pick an alias from the link suggestions.

## Fixes

- Links in a note open in reading view update their unresolved styling when the vault's index changes. In 0.7.0 a link kept the styling it had when the note was rendered.

## Known limits

- A link without a folder that opened a folder, such as `[[Projects]]`, opens a note with the alias `Projects` when one exists.
- After a note moves to another folder, a link that names the old folder with an alias, such as `[[People/L. Rabiner]]`, is unresolved.
- An alias that contains a slash, such as `TCP/IP`, does not resolve.
- Aliases in encrypted notes do not resolve.
- Two notes with the same alias produce no warning.
- Links inside an embedded note keep their unresolved styling until the note is rendered again.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.7.0 release notes](RELEASE_NOTES_0.7.0.md) describe the integrated terminal, note text at the sidebar size and underscore italics.
