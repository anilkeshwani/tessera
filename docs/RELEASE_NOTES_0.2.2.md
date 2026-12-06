# Tessera 0.2.2

Tessera 0.2.2 makes the ribbon, the strip of icons at the window's left edge, customizable.

## Ribbon

- Drag any view, the graph button or a plugin action to a new position. They form one list. On a touch screen, press and hold before dragging.
- Press `Alt+Up` or `Alt+Down` to move the focused item from the keyboard.
- Right-click the ribbon to show or hide each item, move it, reset the ribbon or hide it.
- The sidebar toggle is hidden by default. Turn it on from the right-click menu and it sits directly above the gear. Clicking the selected view still collapses the sidebar.
- "Toggle ribbon" in the command palette and the View menu shows a hidden ribbon again.

Order and visibility are saved per vault. With the ribbon hidden, the left tab strip follows the same order.

## Upgrading from 0.2.1

The sidebar toggle no longer shows at the top of the ribbon. Collapse the sidebar with `Cmd+B` or by clicking the selected view, or turn the toggle back on from the ribbon's right-click menu.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew install --cask anilkeshwani/tap/tessera`, or `brew upgrade --cask tessera` if Homebrew installed your copy.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.2.0 release notes](RELEASE_NOTES_0.2.0.md) describe the other features and the known issues.
