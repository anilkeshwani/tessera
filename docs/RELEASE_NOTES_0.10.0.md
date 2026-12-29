# Tessera 0.10.0

Tessera 0.10.0 adds a Linux desktop app for x86-64, as an AppImage and a tar.gz.

## Linux

- Each release carries `Tessera-0.10.0-linux-x86_64.AppImage`, `Tessera-0.10.0-linux-x64.tar.gz` and `SHA256SUMS-linux.txt`. Make the AppImage executable and run it, or unpack the tar.gz and run `tessera` inside it. `docs/INSTALL.md` has the commands.
- Both files are built on Ubuntu 22.04 and tested on Arch Linux before they are published.
- The app is the same as on macOS, with the window manager's own title bar and the menu behind `Alt`. Shortcuts use `Ctrl` where macOS uses `Cmd`.
- The integrated terminal runs your login shell. `Ctrl` keys go to the shell, and `Ctrl+Shift+C` and `Ctrl+Shift+V` copy and paste.
- Sync tokens are encrypted with the desktop's keyring (GNOME Keyring or KWallet). When no keyring is running, the sync setup dialog says so and offers to store the token unencrypted.
- A shell, Git or `ssh` started from the AppImage does not inherit the AppImage's library and program paths.
- When Git is missing or too old, the Git pane names your package manager.

## Known limits on Linux

- The neural read aloud voices that run in a helper process (NeuTTS Mini 1 and the voice lab engines) are macOS only, because helpers run inside the macOS sandbox. Settings lists them as "Not for this Mac".
- The translucent sidebar, buttons on notifications and following `obsidian://` links are macOS only.
- There is no ARM build, install script or distribution package, and updates are manual.
- An AppImage needs FUSE 2 (`fuse2` on Arch Linux). Without it, run the file with `--appimage-extract-and-run` or use the tar.gz.
- Where user namespaces are restricted, as on Ubuntu 24.04, the tar.gz stops at start with a sandbox error and the AppImage starts without Chromium's sandbox. `docs/INSTALL.md` says how to allow them.
- Not checked on Linux: system voices and Phonon in read aloud, spellcheck, the task bar icon and Wayland without XWayland.
- Some default shortcuts with `Ctrl+Alt` are commonly taken by the desktop first; rebind them in the shortcut editor.

## Install

On macOS:

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

On Linux, download a file from this release and check it with `sha256sum -c SHA256SUMS-linux.txt`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.9.0 release notes](RELEASE_NOTES_0.9.0.md) describe NeuTTS Mini 1.
