# Tessera 0.6.1

Tessera 0.6.1 fixes the order of results in the quick switcher and adds a neural read aloud voice that the desktop app downloads on request.

## Quick switcher

- Every note on disk is listed before a link to a note that does not exist. In 0.6.0 a query with a folder, such as `people/ada`, listed every matching "Not created yet" link above the real notes in that folder.

## Read aloud

- Settings, Read aloud, Neural voices lists the Phonon voice. Choosing it opens a dialog that names the source, the size (72 MB) and the license, then downloads the files and reads with them inside the app. It needs no Python and no voice lab folder.
- The system voices stay the default, and Tessera never downloads a voice unless you ask.
- The other five neural engines are listed with their files. They still need a voice lab folder to run.

See [READ_ALOUD.md](READ_ALOUD.md).

## Fixes

- The notes inside a folder that is moved or renamed into a vault from outside Tessera show at once. Before, they appeared at the next launch.
- A database keeps a cell editor open when it re-evaluates. Before, an editor opened just after another cell was edited could close and lose what was typed.
- In the web app, a setting changed less than a second before a reload or close is kept, for example a folder that was just expanded.
- Views that load on first use no longer stay empty when two open at once and one is closed: the backlinks footer, date pickers, canvas, diagram, graph and diff views.

## Known limits

- Phonon is in the desktop app only, and it has not been run on an Intel Mac.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.6.0 release notes](RELEASE_NOTES_0.6.0.md) describe tasks, the PDF reader, diagrams, read aloud and encrypted notes.
