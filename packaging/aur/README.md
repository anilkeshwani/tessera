# AUR package

`tessera-notes-bin` repackages the release's `Tessera-<version>-linux-x64.tar.gz` for Arch Linux. It installs the app in `/opt/tessera-notes`, the command `tessera-notes`, a desktop entry that handles `tessera://` links, the icon and the license.

The name `tessera-bin` and the command `tessera` belong to another AUR package, so this one uses `tessera-notes`.

## Publish a version

The AUR holds each package in its own Git repository, `ssh://aur@aur.archlinux.org/tessera-notes-bin.git`. Pushing needs an AUR account with an SSH key.

1. Set `pkgver` in `PKGBUILD`, reset `pkgrel` to 1 and replace the four checksums: the tar.gz from the release's `SHA256SUMS-linux.txt`, then `build/icon.png`, `LICENSE` and `tessera-notes.desktop` from `sha256sum`.
2. On Arch Linux, run `makepkg -f` and `namcap PKGBUILD *.pkg.tar.zst`, install the package with `pacman -U` and start `tessera-notes`.
3. Run `makepkg --printsrcinfo > .SRCINFO`.
4. Copy `PKGBUILD`, `.SRCINFO` and `tessera-notes.desktop` into a clone of the AUR repository, commit and push to its `master` branch.

namcap reports Python modules from the voice lab helper files. Those helpers run only on macOS, so the package does not depend on Python.
