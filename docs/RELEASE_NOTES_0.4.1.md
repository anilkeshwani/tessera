# Tessera 0.4.1

Tessera 0.4.1 fixes how a remote vault behaves when its folder is deleted, moved or on a disk that is not mounted. In 0.4.0 such a vault opened from its offline copy and looked as if it were still on the server.

## Remote vaults

- Opening a remote vault whose folder is not on the server shows "Folder not found". From there you open the offline copy, remove the vault from the list or cancel. Removing asks first, because it deletes the offline copy with any changes that were not saved to the server.
- A remote vault that loses its folder while it is open says so within about two seconds. The status bar reads "Folder missing". You keep the notes you have opened, your changes stay on this computer and they are saved to the server when the folder is back.
- Tessera never makes the vault folder again, and it never drops its copy of a note because the folder went away.
- When the folder returns, Tessera shows what changed meanwhile and saves the waiting changes. A vault that was open when its folder went away notices by itself within about two seconds. A vault opened from its offline copy finds the folder when you choose **Reconnect** in the status panel or return to the window.
- On a macOS server, a folder moved into the vault shows its contents at once. Before, they appeared with the next full scan, up to 30 seconds later.

See "A missing vault folder" in [REMOTE_VAULTS.md](REMOTE_VAULTS.md).

## Known limit

- A disk that is unmounted and leaves an empty mount point looks like an emptied vault, so every file is shown as deleted until the disk is mounted again.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.4.0 release notes](RELEASE_NOTES_0.4.0.md) describe remote vaults.
