# Tessera 0.3.0

Tessera 0.3.0 adds a Home page, a Tasks pane with due dates, a database calendar and drag between database groups. Canvas cards now take part in links, and Mosaic is the default theme.

## Home

- Home opens in a vault with no tabs to restore and when you close the last tab. It lists recent notes, recently edited notes and bookmarks beside quick actions.
- A vault with five notes or fewer shows a three-step getting started checklist.
- Set **Settings > General > Empty workspace** to **Nothing** to keep a blank workspace. See [START_PAGE.md](START_PAGE.md).

## Tasks

- The Tasks pane lists every task in the vault, grouped by due date. Tick a task, change its due date or open its note from the pane. See [TASKS.md](TASKS.md).
- Live preview and visual editing render custom task statuses such as `[-]`, `[!]`, `[?]` and `[/]` as checkboxes.

## Databases

- The Calendar layout shows notes on a month grid, a week or day timeline, or an agenda. Drag an entry to reschedule it and drag the edge of a multi-day bar to resize it.
- Boards show dates on cards, move several selected cards together and collapse or hide lanes.
- In a grouped Table, List or Gallery, drag a row or card onto another group to change its group. **Move to group** in the row menu does the same from the keyboard.
- Cmd-Z undoes a saved property edit, group move or calendar drag. See [DATABASES.md](DATABASES.md).

## Canvas

- Links inside canvas cards appear in backlinks and the graph, and renaming a note rewrites them. See [CANVAS_LINKS.md](CANVAS_LINKS.md).
- Canvas keys are commands you can rebind in the shortcut editor (`Cmd+K Cmd+S`).

## Links, search and export

- `obsidian://` and `tessera://` links in notes open notes, searches and daily notes. Tessera asks before a link writes to the vault. See [OBSIDIAN_URI.md](OBSIDIAN_URI.md).
- The search operators `linktype:` and `backlinktype:` find notes by the type of their links.
- **Copy as rich text** pastes a note with its formatting into other apps. HTML export adds heading anchors and a table of contents. Neither fetches remote images. See [EXPORT.md](EXPORT.md).

## Editor and settings

- Heading text keeps its position when the cursor reveals the `#` marks in live preview.
- **Shrink selection** undoes one step of **Expand selection**.
- The settings sidebar shows a count beside sections that list items.

## Fixes

- A link card on a canvas no longer opens the browser when the embedded page redirects.
- A database card's side peek on a canvas closes with its button and with Escape.

## Upgrading from 0.2.2

- Mosaic is the default theme for new vaults and the plain theme is renamed Vanilla. A vault with saved settings keeps the theme it had.
- `Cmd+O` opens the quick switcher. Switch vault moves to `Cmd+K Cmd+O`.
- A vault with no open tabs shows Home.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew install --cask anilkeshwani/tap/tessera`, or `brew upgrade --cask tessera` if Homebrew installed your copy.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.2.0 release notes](RELEASE_NOTES_0.2.0.md) describe the other features and the known issues.
