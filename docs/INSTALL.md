# Installing Tessera

Tessera runs as a macOS app, a Linux app, an Android app, an iOS app and a web app. Tagged versions (`v*`) are published on the [Releases](https://github.com/anilkeshwani/tessera/releases) page of `anilkeshwani/tessera`. Builds of other commits come from GitHub Actions: open the **Actions** tab, pick a run and download its artifact.

## macOS

The quickest install is one command. It downloads the latest release, checks its SHA-256 checksum and puts Tessera in Applications:

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

Homebrew works too: `brew install --cask anilkeshwani/tap/tessera`. Both routes open without a Gatekeeper warning. To install from a disk image by hand:

1. Download `Tessera-<version>-arm64.dmg` (Apple Silicon) or `Tessera-<version>-x64.dmg` (Intel) from the `tessera-macos` artifact of the "macOS" workflow, or from a release. A `.zip` with the same app is published next to each dmg.
2. Open the dmg and drag Tessera to Applications.
3. The app is ad-hoc signed and not notarized, so Gatekeeper refuses it on first launch ("Tessera is damaged"). Remove the quarantine flag once:

   ```sh
   xattr -cr /Applications/Tessera.app
   ```

   Alternatively right-click the app and choose Open, or use System Settings, Privacy & Security, Open Anyway.
4. Updates are manual: download the new dmg and replace the app.

### Build it yourself

```sh
npm ci
node node_modules/electron/install.js   # when node_modules/electron/dist is missing (install scripts were skipped)
npm run electron:dist                   # dmg and zip for arm64 and x64 in release/
npm run electron:pack                   # or: an unpacked .app only, no dmg or zip
```


`electron:dist` builds the web bundle in `electron` mode, bundles the main process with esbuild, then runs electron-builder. Both downloads (the Electron binary and electron-builder's helper tools) need network access to github.com. The output is `release/Tessera-<version>-<arch>.dmg` and `.zip` (about 115 MB and 113 MB for arm64) and the unpacked apps in `release/mac-arm64/` and `release/mac/`. The app code is a single 10 MB `app.asar` holding `dist/` and `dist-electron/` with no `node_modules`. `codesign -dv release/mac-arm64/Tessera.app` reports `Signature=adhoc`. Apps built on the same Mac carry no quarantine flag, so they open without the `xattr` step.

To run from source without packaging: `npm run electron:dev`. To test the built app: `npm run test:electron`, or point `TESSERA_APP_BINARY` at `release/mac-arm64/Tessera.app/Contents/MacOS/Tessera` and run `npm run test:electron -- -g packaged`. Setting `TESSERA_TEST_VAULT=<folder>` when launching the app opens that folder as the vault without dialogs.

## Linux

Each release has two files for 64-bit Intel and AMD processors (x86-64), built by the "Linux" workflow. Both hold the same app. `SHA256SUMS-linux.txt` lists their checksums.

| File | Use |
| --- | --- |
| `Tessera-<version>-linux-x86_64.AppImage` | One file that runs as it is |
| `Tessera-<version>-linux-x64.tar.gz` | A folder to unpack anywhere; run `tessera` inside it |

```sh
chmod +x Tessera-<version>-linux-x86_64.AppImage
./Tessera-<version>-linux-x86_64.AppImage
```

or

```sh
tar xzf Tessera-<version>-linux-x64.tar.gz
./Tessera-<version>-linux-x64/tessera
```

The workflow tests both files on Arch Linux. Notes for specific systems:

- An AppImage mounts itself with FUSE 2. On Arch Linux install `fuse2`; on Debian and Ubuntu install `libfuse2t64` (or `libfuse2`) and `zlib1g-dev`, which provides the `libz.so` name the AppImage loader asks for. Without FUSE, run it with `--appimage-extract-and-run`, or use the tar.gz.
- Chromium's sandbox needs user namespaces, which Ubuntu 24.04 and later and some hardened kernels restrict. There the tar.gz stops at start with a sandbox error, and the AppImage's launcher starts the app without the sandbox and says nothing. Allow user namespaces with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` to keep the sandbox. Arch Linux allows them by default.
- Tokens for sync are encrypted with the desktop's keyring (GNOME Keyring or KWallet through libsecret). Without a keyring the sync setup dialog says so and offers to store the token unencrypted, with file permissions as its only protection.
- To make `tessera://` links open the app, the desktop needs an entry for it. An AppImage launcher such as AppImageLauncher or Gear Lever adds one; the tar.gz has none.
- Updates are manual: download the new file.

The Linux app has the same notes, editor, Git, sync, remote vaults and integrated terminal as the macOS app. These parts are missing:

| Missing on Linux | Why |
| --- | --- |
| Neural read aloud voices that run in a helper process (NeuTTS Mini 1 and the voice lab engines, such as Kokoro, Pocket and Supertonic) | Helpers run only inside the macOS sandbox (`sandbox-exec`), and the NeuTTS library is downloaded for Apple silicon only. A Linux sandbox for helpers is a project of its own. Settings still lists these engines, as "Not for this Mac", and the voice lab section, whose folder button reports an error |
| The translucent sidebar | It is a macOS window effect |
| Opening `obsidian://` links in Tessera | The setting that makes Tessera follow such links registers the app with macOS and is offered there only. The Linux packages do not claim the scheme |
| Buttons on task notifications | Electron supports notification buttons on macOS only |
| An ARM build, an install script and a package for a package manager | Only x86-64 files are built. Arch users can run the AppImage or tar.gz directly; no `PKGBUILD` exists yet |

Not checked on Linux: system voices (Chromium may need speech-dispatcher and a switch the app does not pass) and Phonon in read aloud, spellcheck, the window's icon in the task bar and behavior under Wayland without XWayland. The tests run under X11. Some default shortcuts with `Ctrl+Alt` (`T`, `L`, the arrow keys) are commonly taken by the desktop first; rebind them in the shortcut editor.

To build it yourself on Linux: `npm ci && npm run electron:dist:linux`. `npm ci` compiles the terminal's native module, which needs Python, `make` and a C++ compiler.

## Android

1. Download `Tessera-<version>-debug.apk` from the `tessera-debug-apk` artifact of the "Android" workflow, or from a release.
2. Copy it to the phone and open it. Android asks to allow installs from that source (Files, Chrome or whichever app opened it). Allow it for this install.
3. The APK is a debug build signed with a throwaway key. Installing a build signed with a different key over it fails; uninstall first, which deletes app-managed vaults (see below).

## iPhone

iOS has no sideload channel for a private app, so there are two routes.

### Build and install with Xcode and a free Apple ID

You need a Mac with Xcode 27, the repository checked out and Node 24.

1. Run `npm ci && npm run cap:sync`. This builds the web bundle in Capacitor mode, applies the native customizations and copies everything into `ios/`.
2. Run `npx cap open ios`. Xcode opens `ios/App/App.xcodeproj`.
3. In Xcode, open Settings, Accounts and add your Apple ID. Xcode creates a Personal Team for it.
4. Select the App target, open Signing & Capabilities, tick "Automatically manage signing" and choose the Personal Team. Change the bundle identifier from `io.keshwani.tessera` to something unique such as `io.<yourname>.tessera`, because bundle IDs are global.
5. On the iPhone, enable Settings, Privacy & Security, Developer Mode, then restart the phone.
6. Connect the iPhone by cable and unlock it. Choose it as the run destination in Xcode and press Run.
7. On first launch iOS blocks the app. Open Settings, General, VPN & Device Management, tap your Apple ID and choose Trust.

A free profile expires after about 7 days. Run from Xcode again to renew it. Free accounts cannot use iCloud, push notifications or TestFlight.

The "iOS" workflow produces a simulator build (`tessera-ios-simulator-app`) that runs in the Xcode simulator only. It cannot be installed on a device.

### Web app on the home screen

1. Open the hosted Tessera URL in Safari.
2. Tap Share, then Add to Home Screen.
3. Open Tessera from the home screen icon. Installed web apps get more durable storage than Safari tabs.

The web app stores vaults inside the browser (see below), so export anything you cannot lose.

## Where vaults live and how to sync them

A vault is a folder of Markdown files plus attachments. Tessera reads and writes the Obsidian layout, so `.obsidian/` settings stay compatible.

| Platform | Storage | Visible to other apps | Sync options |
| --- | --- | --- | --- |
| macOS | Any folder you pick. Demo and new vaults default to `~/Documents/Tessera/<name>` | Yes, it is a normal folder | iCloud Drive, Syncthing, git or any file sync tool |
| iOS (app) | `Documents/Tessera/<name>` inside the app | Yes: Files app, On My iPhone, Tessera | Move the folder in Files, or use a Files provider that mirrors it |
| Android (app) | `Documents/Tessera/<name>` by default, or a shared folder you choose | Yes for shared folders | Syncthing or any tool that watches the folder |
| Web or PWA | Origin Private File System in the browser | No | Export and import only |

### macOS

Open an existing folder with Open Vault, or create a new one. Tessera watches the folder, so edits made by another editor or a sync tool appear within about a second. Put the vault in iCloud Drive or a Syncthing share and the app picks up remote changes as they arrive. For git, keep the `.git` folder in the vault root; Tessera ignores dot folders when it lists notes. Avoid syncing `.obsidian/workspace*.json` between machines to prevent layout conflicts.

### iOS

New vaults and the demo vault live under Documents/Tessera and show up in the Files app under On My iPhone, Tessera. You can copy a vault folder in from iCloud Drive and Tessera lists it the next time the vault picker opens. iOS has no folder watcher for apps, so Tessera compares file times when you return to the app and reports what changed. Edits made in another app while Tessera runs appear after you switch back.

### Android

By default vaults live in `Documents/Tessera/<name>`. On Android 11 and later an app sees only the files it created there, so notes copied in by hand or by another app stay invisible, and a reinstall loses access to the old files. Use the shared-folder mode when you need a plain folder that Syncthing or a file manager can reach:

1. Choose Open Folder in the vault picker. The first time, Android opens the "All files access" settings page for Tessera. Switch it on and return to the app.
2. Choose Open Folder again and enter the folder path, for example `/storage/emulated/0/Documents/Notes`.

This mode relies on the `MANAGE_EXTERNAL_STORAGE` permission, declared in `android/app/src/main/AndroidManifest.xml`. Google Play restricts that permission, which does not matter for a sideloaded APK. As on iOS, changes made by other apps are detected when Tessera comes back to the foreground.

### Web

The browser keeps each vault in its private file system. Clearing site data deletes it, and Safari may evict storage for sites you have not opened in a while unless the app is on the home screen. Tessera asks the browser to mark the storage persistent. Keep a copy of important notes elsewhere.

## Building and debugging the native shells

- `scripts/setup_native_projects.mjs` creates `ios/` and `android/` with `cap add` when they are missing and re-applies the customizations (file sharing keys, URL scheme, permissions, icons). It changes nothing on a second run.
- `npm run icons` regenerates every icon from the mosaic mark in `scripts/build_icons.mjs`. It needs macOS (`sips`, `iconutil`).
- macOS and iOS workflows run only on tags and manual dispatch because macOS runner minutes cost about ten times Linux minutes.
