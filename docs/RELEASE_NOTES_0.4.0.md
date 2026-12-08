# Tessera 0.4.0

Tessera 0.4.0 opens a vault that lives on another machine, over SSH. The macOS app edits the files in place on the server and keeps no copy of the vault on your computer.

## Remote vaults

- **Open remote vault...** on the start screen, in the command palette and in the File menu takes a host (`user@host` or an alias from `~/.ssh/config`), lets you browse the server's folders and opens one as a vault.
- Tessera runs your own `ssh` and never asks for a password. Keys come from the agent, the keychain or a key file, and the host must already be in `known_hosts`.
- The server needs Node 20 or later. Git features need Git 2.31 or later. The first connection installs a small server program under `~/.local/state/tessera-server`. It runs only while a vault is open, and it opens no port.
- Notes, links, search, the graph, canvases, databases and Source Control work as they do in a local vault. Commits, pulls and pushes run on the server with the server's Git credentials.
- A change made on the server appears in the app within about a second. When the server cannot watch every folder, a status bar note says that changes can take up to 30 seconds.
- The status bar shows the host and the connection state. Its panel lists the server's Node and Git versions and the round trip time, and has **Reconnect** and **Rescan** buttons.

See [REMOTE_VAULTS.md](REMOTE_VAULTS.md) for the design and the protocol.

## Saving and working offline

- A save never overwrites a change made on the server. Tessera merges the server's change into the note. When both sides changed the same lines, the server's version is kept beside the note as a conflict copy.
- Notes you have opened stay readable when the connection drops. Edits to notes go to a journal on your computer and are saved when the connection returns, also after you restart the app.
- The status bar counts the changes that are waiting.

## Limits of remote vaults

- Canvas and database edits made offline are retried when the connection returns, but they are lost if you quit the app while still offline.
- Built-in sync, the system trash, **Reveal in Finder** and Git worktree changes are off for remote vaults. A deleted file moves to the vault's `.trash` folder on the server, unless deletion is set to permanent.
- For a file whose name the server stores in decomposed Unicode form (NFD), the editor's gutter diff, blame and file history fail. The Source Control pane works for such files.
- Remote vaults are in the macOS app only.

## Fixes

- An open task in reading view can be ticked.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew install --cask anilkeshwani/tap/tessera`, or `brew upgrade --cask tessera` if Homebrew installed your copy.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.2.0 release notes](RELEASE_NOTES_0.2.0.md) describe the other features and the known issues.
