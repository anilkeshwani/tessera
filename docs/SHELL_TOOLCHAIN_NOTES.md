# Shell toolchain notes

Research date: 2026-12-03. Sources are the official docs, changelogs, npm registry metadata and runner-image readmes fetched on that day. Items marked "unconfirmed" could not be verified from a primary source and rest on general knowledge or inference.

## Recommended pins

| Package | Pin | Reason |
| --- | --- | --- |
| electron | 45.x (latest stable, 45.6.1 at time of writing) | Current major, released 2026-10-21, Chromium 156, Node 24.22 |
| electron-builder | 26.18.0 | `app-builder-lib` is pinned to the same version |
| @capacitor/core, cli, ios, android | 9.0.0 | Requires Xcode 27 and Node 24 (see below) |
| vite | 8.4.1 | Rolldown based; works with every tool below per peer ranges |
| vite-plugin-solid | 2.11.17 with solid-js 1.9.x | Peer range includes Vite 8; peer `solid-js ^1.7.2` |
| @solidjs/vite-plugin | 3.0.1 only with solid-js 2.x | Replaces vite-plugin-solid for Solid 2 |
| vitest | 5.1.2 | Peer `vite ^6.4 \|\| ^7 \|\| ^8`; Node `^22.12 \|\| ^24 \|\| >=26` |
| vite-plugin-pwa | 2.0.0 | Peer `vite` up to `^8`; Node >=20.19 |
| typescript | 6.0.x for tooling, 7.0.2 for `tsc` only | 7.0 ships no programmatic API (see section 6) |

## 1. Capacitor 9

### Requirements

| Item | Requirement | Source |
| --- | --- | --- |
| Node.js | 24 or higher | Environment setup page |
| Xcode | 27.0 or later | Environment setup and iOS pages |
| iOS deployment target | 16.0 or later | Capacitor 9 update guide |
| Android Studio | 2026.1.4 or later | Environment setup page |
| Android Gradle Plugin | 9.4.1 | Update guide |
| Gradle wrapper | 9.8.2 | Update guide |
| compileSdk | 37 | Update guide |
| minSdk | 26 | Update guide |
| Kotlin | Bundled by AGP 9 (Kotlin 2.2.10); remove standalone `kotlin-android` | Update guide |

The docs do not state a JDK version for Capacitor 9 ("Android Studio installs the appropriate JDK"). AGP 9.5 documents a minimum JDK of 17 (Android Gradle plugin release notes). For CI, JDK 21 satisfies that minimum. Treat JDK 21 as a recommendation, not a documented Capacitor requirement (unconfirmed for AGP 9.4.1 specifically).

The Xcode 27 requirement matters for CI: only the `xcode-27` runner (section 4) carries it. The default `macos-latest` image has Xcode 26.6 and cannot build a Capacitor 9 iOS project.

### SPM or CocoaPods

New iOS projects use Swift Package Manager unless you pass `--packagemanager cocoapods`. Evidence: the CLI source (`cli/src/index.ts`) falls back to `'SPM'` for any value other than `cocoapods`. The docs page `capacitorjs.com/docs/ios` still mentions CocoaPods and `App.xcworkspace`; that page looks stale (unconfirmed which wording is authoritative, so check `ls ios/App` after `cap add ios`).

Capacitor 9 SPM specifics from the update guide:

- The iOS runtime builds from `node_modules/@capacitor/ios` instead of the prebuilt `capacitor-swift-pm` package. Run `pnpm install` and `npx cap sync ios` before Xcode resolves packages. The first build is slower.
- The base package is `ios/App/CapApp-SPM`. The CLI rewrites it on sync; do not edit it.
- `debug.xcconfig` and the `CAPACITOR_DEBUG` Info.plist key are gone. Check the `DEBUG` compilation condition instead.
- CocoaPods trunk is expected to become read-only on 2026-12-02. Stay on SPM.
- The app boots from a SwiftUI `App` struct (`App.swift`, `CapacitorView.swift`); `Main.storyboard` is removed.

### CLI commands

```sh
pnpm add @capacitor/core @capacitor/app @capacitor/filesystem @capacitor/keyboard \
  @capacitor/status-bar @capacitor/share @capacitor/haptics
pnpm add -D @capacitor/cli
pnpm add @capacitor/ios @capacitor/android

pnpm build                       # produces webDir (dist)
npx cap add ios                  # SPM by default; --packagemanager SPM makes it explicit
npx cap add android
npx cap sync                     # copies webDir and updates native plugin lists; or `cap sync ios`
npx cap migrate                  # only when upgrading from 7 or 8
```

`cap add ios` and `cap sync ios` run on Linux but the iOS project is only buildable on macOS. Both platform folders can be created and committed from the dev machine (no Xcode needed to scaffold; `cap add ios` with SPM does not call CocoaPods). Unconfirmed: whether `cap add ios` on a machine without Xcode prints a warning but succeeds. If it fails, run the add step once in a macOS CI job and commit the result.

`cap run` lost `--live-reload`, `--host`, `--port` and `--https` in 9; it takes a single `--url` flag. Cordova support is optional and only included when a Cordova plugin is installed.

### capacitor.config.ts

```ts
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'dev.example.tessera',
  appName: 'Tessera',
  webDir: 'dist',
  server: { androidScheme: 'https' },   // iosScheme defaults to 'capacitor'
  ios: { scheme: 'App', contentInset: 'never' },
  android: { allowMixedContent: false },
  plugins: {
    SystemBars: { insetsHandling: 'css', style: 'DEFAULT' },
    Keyboard: { resize: 'native' },
  },
};

export default config;
```

`ios.scheme` defaults to `App` and names the Xcode build scheme. Leave `server.url` unset for production builds; it is for live reload only.

### Plugin changes that matter

The Capacitor 9 update guide lists no changes for Filesystem, App, Keyboard, Status Bar, Share or Haptics. The API pages for these plugins are marked v9. Plugin package versions were not verified (unconfirmed; run `pnpm add @capacitor/<name>@^9` and let the resolver choose).

**Filesystem** (from the v9 API page):

- Methods: `readFile`, `readFileInChunks` (native only, since 7.1.0), `writeFile`, `appendFile`, `deleteFile`, `mkdir`, `rmdir`, `readdir`, `stat`, `rename`, `copy`, `getUri`, `checkPermissions`, `requestPermissions`. `downloadFile` is deprecated (use `@capacitor/file-transfer`).
- Paths: pass `{ path, directory, encoding }`. Omit `directory` to use a full `file://` or Android `content://` URI.
- `readFile` returns base64 when `encoding` is omitted. `offset` and `length` allow partial reads (native only). `Blob` results exist only on web.
- `writeFile` takes a base64 string for binary data (no `encoding`). `recursive: true` creates parent directories.
- `mkdir` and `rmdir` accept `recursive`. `rmdir` on a non-empty directory throws unless `recursive` is true.
- `readdir` is not recursive. You must walk the tree yourself.
- `stat` returns `name`, `type`, `size`, `ctime`, `mtime`, `uri`.
- `rename` and `copy` move or duplicate files and directories, and can cross directories.
- `Encoding.UTF8` is the right choice for notes. `ASCII` and `UTF16` work on Android only.
- Large files: use `readFileInChunks` or `offset`/`length` to avoid loading everything as base64. The docs note large files may need `android:largeHeap="true"`.
- Native errors carry codes OS-PLUG-FILE-0004 to 0013 (for example 0008 missing file, 0012 non-empty directory removed without `recursive`).
- iOS needs a `PrivacyInfo.xcprivacy` entry with file timestamp reason C617.1.

Directory enum mapping:

| Value | iOS | Android |
| --- | --- | --- |
| `Documents` | App Documents directory | Public Documents folder (on Android 11+ limited to files the app created) |
| `Data` | Documents directory | App files dir (deleted on uninstall) |
| `Library` | Library directory | App files dir |
| `LibraryNoCloud` | Library excluded from cloud backup | App files dir |
| `Cache` | Cache directory | Cache dir |
| `Temporary` | tmp directory | App cache dir |
| `External` | Documents directory | App-owned external storage (`getExternalFilesDir`) |
| `ExternalCache` | Documents directory | External cache |
| `ExternalStorage` | Documents directory | Primary shared storage; unavailable on Android 11+ without legacy access |

Android permissions: `checkPermissions` and `requestPermissions` matter only for `Documents` and `ExternalStorage`. On Android 10 and older those need read and write storage permissions in the manifest. On Android 11+ they do not grant broader access (see section 3).

**App**: v9 adds an `edgeGesture` listener, `toggleEdgeGestureHandler()` and the `enableEdgeGestureHandler` config option (default false). Existing `backButton`, `appStateChange`, `pause`, `resume`, `appUrlOpen`, `exitApp`, `getInfo` and `minimizeApp` stay. Android predictive back needs API 34+ and `android:enableOnBackInvokedCallback="true"` (default on Android 15+).

**Keyboard**: unchanged API. `resize` (iOS only, default `native`), `style` (iOS), `resizeOnFullScreen` (Android), `autoBackdropColor` (iOS, since 8.0.4). Events `keyboardWillShow`, `keyboardDidShow`, `keyboardWillHide`, `keyboardDidHide`; on Android the will/did pairs fire together.

**Status Bar**: with Android 16 (target API 36), `overlaysWebView` and `backgroundColor` have no effect, and edge-to-edge is enforced. On Android 15+ `setBackgroundColor` and `setOverlaysWebView` are unavailable. iOS needs `UIViewControllerBasedStatusBarAppearance` set to YES. The newer System Bars plugin offers `setStyle`, `show`, `hide` and `setAnimation` (iOS only); it lacks overlay and background color APIs.

**Share**: `share({ title, text, url, files, dialogTitle })` and `canShare()`. `files` takes `file://` URLs (iOS and Android, since 4.1.0). On Android only the caches folder is shareable by default; other folders need entries in `android/app/src/main/res/xml/file_paths.xml`.

**Haptics**: unchanged. `impact({ style })` with `ImpactStyle.Heavy|Medium|Light`, `notification({ type })`, `vibrate({ duration })`, `selectionStart/Changed/End`.

**Safe area**:

- Android default `insetsHandling` changed from `css` to `native` in 9. `native` no longer injects `--safe-area-inset-*` variables. Either use `env(safe-area-inset-*)` or set `SystemBars.insetsHandling: 'css'`.
- Add `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`. WebView 140+ then reports correct `env()` values; older WebViews get native padding and `0px` insets.
- `MainActivity` must enable edge-to-edge (the migrator does this).
- iOS: use `env(safe-area-inset-*)`; `ios.contentInset: 'never'` keeps the WebView edge to edge.

Other Capacitor 9 Android changes: R8 runs in release builds by default, remove `targetSdkVersion` from `app/build.gradle`, delete `android.builtInKotlin=false` and `android.sdk.defaultTargetSdkToCompileSdkIfUnset=false` from `gradle.properties` (they break the build), and API 37 apps talking to LAN devices need `ACCESS_LOCAL_NETWORK`.

## 2. iOS

### Files app visibility

Add to `ios/App/App/Info.plist`:

```xml
<key>UIFileSharingEnabled</key>
<true/>
<key>LSSupportsOpeningDocumentsInPlace</key>
<true/>
```

The Capacitor Filesystem page names both keys for showing files in the Files app. With them set, the app's Documents folder appears under "On My iPhone" in Files. Write the vault under `Directory.Documents` (on iOS this equals `Data`, `External` and `ExternalStorage`). Users can then edit files in place from other apps. Apple's own key pages could not be fetched in full, so key semantics beyond the Capacitor page are unconfirmed.

The Capacitor 9 SwiftUI migration may move Info.plist handling; confirm the file path after `cap add ios`.

### iCloud Drive container

Unconfirmed from primary docs (Apple pages did not load), based on general knowledge:

- Needs the iCloud capability with "iCloud Documents" in the App target, which writes `com.apple.developer.icloud-container-identifiers` and `com.apple.developer.icloud-services` entitlements.
- Needs `NSUbiquitousContainers` in Info.plist for the container to show in the Files app, with `NSUbiquitousContainerIsDocumentScopePublic` true.
- Requires a paid Apple Developer Program account. A free Personal Team cannot provision iCloud. Capacitor has no first-party iCloud plugin; the app needs a custom native plugin to resolve the ubiquity container URL.
- Plan the vault abstraction so the root folder is swappable: Documents now, iCloud later.

### Simulator build in CI without signing

With SPM (the default) there is no workspace; build the project:

```sh
pnpm build && npx cap sync ios
xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  build
```

The `.app` lands in `build/Build/Products/Debug-iphonesimulator/App.app`. For a CocoaPods project, replace `-project ios/App/App.xcodeproj` with `-workspace ios/App/App.xcworkspace`. The scheme name `App` matches the `ios.scheme` default in the config docs. This exact command is composed from the Capacitor config docs and general xcodebuild practice; it was not run against a Capacitor 9 project (unconfirmed). If Xcode complains about script sandboxing, the update guide says `ENABLE_USER_SCRIPT_SANDBOXING` applies to SPM projects and can break custom Run Script phases.

Run it on the `xcode-27` runner (see section 4). Upload the `.app` zipped (`ditto -c -k --keepParent`) to keep the bundle intact.

### Free Apple ID install on a personal iPhone

1. Open the project with `npx cap open ios` (or `ios/App/App.xcodeproj`).
2. Xcode Settings, Accounts: add the Apple ID. Xcode creates a Personal Team.
3. App target, Signing & Capabilities: tick "Automatically manage signing", pick the Personal Team, and change the bundle ID to something unique.
4. On the iPhone enable Settings, Privacy & Security, Developer Mode, and restart.
5. Connect by cable, select the iPhone as destination, Run.
6. First launch: Settings, General, VPN & Device Management, trust the developer profile.

Limits (general knowledge, unconfirmed against current Apple docs): profiles expire after about 7 days and need re-signing; no iCloud, push or TestFlight; a small cap on App IDs per week. Xcode 27 is required, so the user's Mac must run a macOS version that supports it.

## 3. Android

### Storage options for a user-visible vault

| Option | Visible to user | Permission | Fit |
| --- | --- | --- | --- |
| App-specific external (`Directory.External`) | Only via `Android/data/<pkg>`, which Android 11+ file pickers and Files hide | None | Poor for a visible vault; deleted on uninstall |
| `Directory.Documents` (public Documents folder) | Yes, in `Documents/` | None on 11+ for files the app created | Visible, but on Android 11+ the plugin can only access files it created. Other apps and a reinstall lose access to existing files |
| MediaStore Documents collection | Yes | None for own files | Same ownership limit; file-path I/O is awkward for a folder tree |
| `MANAGE_EXTERNAL_STORAGE` | Yes, any folder | Special "all files access" grant via settings page | Works for a plain folder tree, but Google Play restricts it to core use cases (file managers, document management apps); a notes app is a borderline case. Fine for sideloaded APKs |
| SAF tree picker (`ACTION_OPEN_DOCUMENT_TREE`) | Yes, user chooses folder | None; persistable URI grant | Play-compliant and survives reinstalls if the user re-picks. Needs a custom plugin or a community plugin; `@capacitor/filesystem` does not wrap tree URIs for a whole folder (unconfirmed) |

Source facts: Android docs state scoped storage applies to apps targeting Android 10+, `WRITE_EXTERNAL_STORAGE` has no effect when targeting 11+, and all-files access is granted through `ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION` after declaring `MANAGE_EXTERNAL_STORAGE`. I did not find Android 13 to 16 storage changes in the Android 16 behavior-changes page; the model is unchanged across those versions (the Android 16 page covers other topics). Capacitor mapping per its docs: `Directory.Documents` is the public Documents folder limited to app-created files on 11+; `Directory.ExternalStorage` is unavailable on 11+ without legacy access (so it is effectively dead for new apps).

Recommendation: for a sideloaded APK, `MANAGE_EXTERNAL_STORAGE` with direct paths gives the simplest vault (a normal folder that other editors and sync tools can use). Keep the storage layer behind an interface so a SAF-based backend can replace it if the app ever targets Google Play. Using `MANAGE_EXTERNAL_STORAGE` through `@capacitor/filesystem` is unconfirmed; the plugin maps `Documents` to the public folder, so absolute paths may need `file://` URIs with the directory omitted.

Android 17 (API 37) adds an `ACCESS_LOCAL_NETWORK` runtime permission; it does not affect storage.

### Debug APK in GitHub Actions

```yaml
android:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v7
    - uses: pnpm/action-setup@v6
    - uses: actions/setup-node@v7
      with: { node-version: 24, cache: pnpm }
    - uses: actions/setup-java@v6
      with: { distribution: temurin, java-version: '21' }
    - run: pnpm install --frozen-lockfile
    - run: pnpm build
    - run: npx cap sync android
    - run: ./gradlew assembleDebug
      working-directory: android
    - uses: actions/upload-artifact@v7
      with:
        name: tessera-debug-apk
        path: android/app/build/outputs/apk/debug/app-debug.apk
```

The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk` (standard AGP output path; unconfirmed for Capacitor 9 but it has not changed in the update guide). It is signed with the auto-generated debug keystore and installs by sideloading. The `ubuntu-latest` image ships the Android SDK, but compileSdk 37 availability on the image was not verified (unconfirmed); if Gradle cannot find platform 37, add `sdkmanager "platforms;android-37"` or use `android-actions/setup-android`. `gradlew` must be executable (`chmod +x android/gradlew` once and commit).

## 4. GitHub Actions

### Runner labels

| Purpose | Label | Notes |
| --- | --- | --- |
| Ubuntu | `ubuntu-latest` (Ubuntu 26.04), `ubuntu-24.04` | Pin `ubuntu-24.04` if the SDK on 26.04 causes trouble |
| macOS with Xcode 27 | `xcode-27` (arm64) | GA since 2026-11-23. Xcode 27.2, 27.1 (default) and 27.0 installed; iOS 27.0 and 27.2 simulators |
| macOS stable | `macos-latest` = `macos-26` (arm64) | Default Xcode 26.6; too old for Capacitor 9 |
| macOS Intel | `macos-26-intel` | Xcode 27 availability not confirmed |

The `xcode-27` image reports macOS 27.0.1, Node 24.22.3 and Java 21 default (17 and 25 also present). The `xcode-27-xlarge` label exists but bills at a larger-runner rate.

### Action major versions

| Action | Latest release seen | Use |
| --- | --- | --- |
| actions/checkout | v7.0.1 | `@v7` |
| actions/setup-node | v7.2.0 | `@v7` |
| pnpm/action-setup | v6.1.1 | `@v6` (bootstraps pnpm 11.x; reads the `packageManager` field, behavior inferred from release notes, unconfirmed) |
| actions/setup-java | v6.3.0 | `@v6` |
| actions/upload-artifact | v7.0.2 | `@v7` |
| softprops/action-gh-release | v3.0.5 | `@v3` |

Pin to a full SHA for third-party actions (`pnpm/action-setup`, `softprops/action-gh-release`) if supply-chain risk matters.

### Cost on private repos

GitHub Actions bills per minute, rounded up per job. Standard rates: Linux 2-core x64 $0.006, Windows 2-core $0.010, macOS 3 or 4-core $0.062 (macOS M2 Pro 5-core $0.102, 12-core x64 $0.077). That makes a macOS minute about 10x a Linux minute. The old "10x multiplier" wording is gone from the docs; GitHub now states dollar rates.

The Free plan includes $12 per month of compute (about 2,000 Linux or about 193 macOS minutes, by my arithmetic). Public repos run standard runners free. Larger runners (including `xcode-27-xlarge`) bill even for public repos and need a Team or Enterprise Cloud plan.

Cost tip: run the iOS simulator build only on tags or manual dispatch, and keep the Android and web jobs on Ubuntu.

## 5. Electron 45

### Secure setup

Defaults since Electron 12 and 20: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Keep them. Expose a narrow API from the preload script:

```ts
// main.ts
const win = new BrowserWindow({
  webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
  },
});
```

```ts
// preload.ts
import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('vault', {
  list: (dir: string) => ipcRenderer.invoke('vault:list', dir),
  onChange: (cb: (e: unknown) => void) => ipcRenderer.on('vault:change', (_e, v) => cb(v)),
});
```

Sandboxed preloads cannot `require` arbitrary Node modules, and Electron 45 removed the `events`, `timers` and `url` shims and `Buffer` globals from sandboxed preloads. Keep preload code to `electron` imports plus plain JS. Validate every IPC argument in the main process, and add a CSP.

Electron 44 removed the `clipboard` module from renderers (use `navigator.clipboard`) and dropped macOS 12. Electron 45 deprecates synchronous `safeStorage` methods, slated for removal in 46.

### Custom protocol for the app and attachments

Register the scheme before `ready`, once:

```ts
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    if (url.host === 'vault') {
      const abs = path.join(vaultRoot, decodeURIComponent(url.pathname));
      if (!abs.startsWith(vaultRoot + path.sep)) return new Response('forbidden', { status: 403 });
      return net.fetch(pathToFileURL(abs).toString());
    }
    const abs = path.join(distDir, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!abs.startsWith(distDir + path.sep)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(abs).toString());
  });
});
```

Notes from the protocol docs:

- `standard: true` makes relative URLs resolve and enables web storage APIs (IndexedDB and cookies are disabled on non-standard schemes). It also permits service worker registration and V8 code cache.
- `stream: true` is needed for audio and video attachments.
- Use `request.initiatorOrigin` for access decisions; `referrer` is page-controlled.
- Handlers are per session. If you use a custom `partition`, register on that session's `protocol`.
- `corsEnabled` exists in the API but the docs page did not describe it (unconfirmed).
- Always resolve and check paths to stay inside the root (the docs example does this), or attachment URLs become a path traversal hole.

### fs.watch recursive on macOS

Node's docs describe `fs.watch(dir, { recursive: true })`; macOS and Windows have supported it natively for a long time, and Linux support arrived in Node 19.1 and 18.16 (general knowledge; the fetched Node page truncated before the `fs.watch` section, so unconfirmed from the doc text). Electron 45 bundles Node 24.22, so recursive watching works on macOS (FSEvents backed). Treat events as hints: `filename` can be missing, rename and change events coalesce, and editors that write via temp-file rename produce rename events. Debounce and re-stat the path. Consider `chokidar` only if you need reliable add/unlink semantics.

### electron-builder 26 for unsigned macOS arm64 and x64

```yaml
# electron-builder.yml
appId: dev.example.tessera
productName: Tessera
directories: { output: release }
files: [dist/**, dist-electron/**, package.json]
mac:
  category: public.app-category.productivity
  identity: null          # skip signing; use '-' for ad-hoc signing
  hardenedRuntime: false
  gatekeeperAssess: false
  target:
    - { target: dmg, arch: [arm64, x64] }
    - { target: zip, arch: [arm64, x64] }
```

Per the electron-builder `mac` options page, `identity: null` skips signing and `"-"` means ad-hoc signing. The page lists `hardenedRuntime`, `gatekeeperAssess`, `notarize` and the targets without describing them (the rest is from general knowledge). Practical differences:

- Unsigned arm64 binaries: Apple Silicon requires at least an ad-hoc signature for native code to run. electron-builder's behavior with `identity: null` on arm64 was not confirmed (unconfirmed). Prefer `identity: '-'` for arm64 builds; the local ad-hoc signature satisfies the kernel but not Gatekeeper.
- Gatekeeper: Electron's code-signing guide says macOS prevents running unsigned apps unless users take manual steps, and shows the "app is damaged" dialog. Downloaded unsigned or ad-hoc apps carry the quarantine attribute.
- Workaround for the owner: right-click, Open (macOS 15 and later route this through System Settings, Privacy & Security, "Open Anyway"), or run `xattr -cr /Applications/Tessera.app` to strip quarantine. Files copied locally or built on the same machine do not get quarantined.
- No notarization, no auto-update: Squirrel.Mac auto-update needs a signed app, and `safeStorage` can prompt for Keychain access repeatedly when the signature changes. Plan manual updates.
- Build both architectures with `pnpm exec electron-builder --mac --arm64 --x64`. Run on `macos-26` (arm64); cross-arch x64 builds work from arm64 (unconfirmed for DMG creation).

### vite-plugin-electron vs hand-rolled build

- `vite-plugin-electron` 1.2.0 declares `vite >=6`; it appears to allow Vite 8 but I found no Vite 8 statement (unconfirmed).
- `electron-vite` 5.0.0 documents "Vite 5.0+" and says nothing about Vite 8 (unconfirmed). Its config has three keys (`main`, `preload`, `renderer`).
- Recommendation: a hand-rolled build is simpler and safer on Vite 8. Main and preload are two small entries: run `vite build --config vite.main.config.ts` with `build.lib` and `rolldownOptions.external: ['electron', /^node:/]`, format `cjs` for preload and `es` or `cjs` for main, target `node24`. Alternatively use `esbuild` directly (an optional dependency in Vite 8). Run Electron against the Vite dev server in development with a short `pnpm dev:electron` script that starts Vite, waits for the port, then launches `electron .`. Do not carry a plugin dependency for about 30 lines of config.

## 6. Vite 8, Solid, vitest 5, TypeScript 7, vite-plugin-pwa 2

### Vite 8

- Rolldown replaces Rollup and Oxc replaces esbuild for transforms and minification; Lightning CSS minifies CSS.
- `build.rollupOptions` is renamed `build.rolldownOptions`; the old name still works with a deprecation. `esbuild` option becomes `oxc`; `optimizeDeps.esbuildOptions` becomes `optimizeDeps.rolldownOptions`.
- Default browser targets move up (Chrome 107 to 111, Safari 16.0 to 16.4). Fine for iOS 16+ and current Android WebView.
- Oxc does not lower native decorators yet.
- CommonJS default-import interop changed; `legacy.inconsistentCjsInterop: true` restores the old behavior.
- Plugins using `transformWithEsbuild` need `esbuild` installed as a dev dependency.

### vite-plugin-solid and Solid 2

- `vite-plugin-solid` 2.11.17 lists `vite` up to `^9` and `solid-js ^1.7.2`. It is the right plugin for Solid 1.9 with Vite 8. Release notes mention Vite 8 fixes in the 2.11.x line (for example a dependency scan failure on `.tsx` in 2.11.15).
- `@solidjs/vite-plugin` 3.0.1 replaces it for Solid 2. Peers: `vite ^8 || ^9`, `solid-js ^2`, `@solidjs/web ^2`; Node >=22.12; ESM only; native compiler by default, Babel optional.
- Solid 2.0.4 exists and docs say "Solid 2.0 is live". The docs do not state whether 2.x is the default `latest` for new projects, and Solid 1.9.x has no statement in the fetched pages (unconfirmed). Pinning 1.9.x is the lower-risk path for a notes app.
- Solid 2 breaking changes (migration guide): imports from `@solidjs/web` and `solid-js` (the `solid-js/web` and `solid-js/store` entry points are gone); `jsxImportSource` becomes `@solidjs/web`; writes are staged and commit on the next microtask, `batch` is removed and `flush()` exists for tests; `createEffect` splits into a tracked compute function and an untracked effect; `onMount` becomes `onSettled`; store setters take a draft and `produce`, `createMutable` are removed; `createResource` becomes async computations; `Suspense` becomes `Loading`, `ErrorBoundary` becomes `Errored`; `classList`, `use:` and `on:` are compile errors on native elements and `onclick` must be `onClick`; Vitest needs `environment: 'jsdom'` set explicitly.
- Solid 2 is an ecosystem-wide rewrite (router, meta, start). Check every Solid library you plan to use before choosing 2.

### vitest 5

- Node `^22.12 || ^24 || >=26`; Vite `^6.4 || ^7 || ^8` (peer).
- `clearMocks` now defaults to true; `vi.mock`, `vi.hoisted` inside functions now throw; config files are not searched in parent directories (pass `--config`); inline projects inherit root config unless `extends: false`; `json` and `junit` reporters write files under `.vitest/` by default; `test.sequential` is removed; unawaited `resolves`/`rejects` assertions fail the test.
- Coverage `include` and `exclude` are relative to the project root.
- Minimal config for a Solid 1.9 app:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: [solid()],
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
```

- Use `@playwright/test` for end-to-end tests and keep it out of the vitest `include` glob.
- Vitest's migration page says nothing about Rolldown-specific changes; Vite 8 compatibility is established only through the peer range.

### TypeScript 7

- TypeScript 7.0 is the native (Go) compiler. `npm install -D typescript` provides `tsc`. It is a drop-in only for code that compiles cleanly on 6.0 with `stableTypeOrdering` on and no `ignoreDeprecations`.
- New defaults: `strict: true`, `module: esnext`, `noUncheckedSideEffectImports: true`, `libReplacement: false`. `types` defaults to `[]` (list `node`, `vitest/globals` and so on, or use `["*"]`). `rootDir` defaults to `./`.
- Hard errors for options deprecated in 6.0: `target: es5`, `downlevelIteration`, `moduleResolution: node|node10|classic`, `baseUrl`, `module: amd|umd|systemjs|none`.
- 7.0 ships no programmatic API; a new one is planned for 7.1. Tools that import `typescript` (typescript-eslint, some bundler plugins) need the 6.0 API via the `@typescript/typescript6` compatibility package (alias it as `typescript`, and install 7.0 under an alias such as `@typescript/native` for the `tsc` binary).
- The announcement does not mention Vite or Vitest. Both transform TypeScript with Oxc (Vite 8) and do not call `tsc`, so type checking is the only place 7.0 matters. Recommended setup: `"typecheck": "tsc --noEmit"` using TS 7, with tooling that needs the JS API kept on 6.0 (unconfirmed that Vite 8 plugins never import `typescript`).
- Use `moduleResolution: bundler`, `module: esnext`, `jsx: preserve`, `jsxImportSource: solid-js`, `types: ["vite/client"]`.

### vite-plugin-pwa 2

- Version 2.0.0: Node >=20.19, peer `vite` up to `^8`, `workbox-build` and `workbox-window` `^7.4.1` as peers, optional `@vite-pwa/assets-generator` `^1 || ^2`. The release notes list no config-breaking changes beyond the Node requirement and assets-generator peer (the README "breaking change note" text was not retrievable; unconfirmed).
- Offline-first SPA config (generateSW strategy):

```ts
VitePWA({
  registerType: 'autoUpdate',
  injectRegister: 'auto',
  manifest: {
    name: 'Tessera', short_name: 'Tessera',
    display: 'standalone', start_url: '/', scope: '/',
    theme_color: '#111111', background_color: '#ffffff',
    icons: [
      { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
      { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  },
  workbox: {
    globPatterns: ['**/*.{js,css,html,svg,png,woff2,wasm}'],
    navigateFallback: '/index.html',
    cleanupOutdatedCaches: true,
  },
  devOptions: { enabled: false },
});
```

`globPatterns`, `navigateFallback` and `cleanupOutdatedCaches` are Workbox `generateSW` options (the plugin docs point there; not re-verified in v2). For prompting users before an update (safer when edits are unsaved) use `registerType: 'prompt'`. Do not register the service worker inside the Capacitor or Electron builds; guard registration behind a build flag.

## 7. Web storage for the PWA

| Capability | iOS Safari / Home Screen | Chrome Android |
| --- | --- | --- |
| `navigator.storage.getDirectory()` (OPFS) | Safari 15.2+ | Chrome 109+ |
| `createWritable()` on OPFS file handles | Safari 26+ (iOS 26+) | Chrome 109+ |
| `createSyncAccessHandle()` | Safari 15.2+, workers only | Chrome 109+, workers only |
| `StorageManager.persist()` / `persisted()` | Safari 15.2+ | Chrome 55+ |
| `showDirectoryPicker()` | Not supported (unconfirmed; MDN marks it "limited availability") | Not supported on Android Chrome (unconfirmed; MDN compat table did not load) |

From MDN browser-compat-data (`FileSystemFileHandle.json`, `StorageManager.json`). Consequences:

- For a PWA vault, OPFS is the storage backend. Use `createSyncAccessHandle()` in a dedicated worker for fast file writes; it is the only write path on Safari before 26. Its methods (`read`, `write`, `flush`, `close`) are synchronous in the worker, and only one open handle per file is allowed at a time.
- On the main thread `createWritable()` needs Safari 26. On older iOS, write through a worker.
- OPFS files are not visible in the Files app or any file manager, and clearing site data deletes them. Offer an export (zip download or Web Share with files) and an import path. Plan for the PWA vault to be separate from the Electron and Capacitor vaults.
- `showDirectoryPicker()` cannot be the primary path on iOS or Android. If you offer it, feature-detect `'showDirectoryPicker' in window` and treat it as a desktop Chromium bonus.
- Safari persistence (WebKit storage policy post, 2023): origin quota is up to 60% of disk in Safari 17+ browser apps, and a Home Screen web app gets the same quota as the same site in the browser. By default data is "best-effort" and the OS can evict it, usually by origin and least recently used, under storage pressure or after a long period without interaction (Intelligent Tracking Prevention). `persist()` is granted by heuristics, such as the site being a Home Screen Web App. Call `persist()` after install, check `persisted()`, and handle `QuotaExceededError`. The exact ITP eviction window for Home Screen apps is not stated in the post (unconfirmed; do not rely on a fixed number of days).
- Chrome Android grants `persist()` based on engagement signals (general knowledge, unconfirmed from docs); installing the PWA improves the odds.

## Open questions to verify before building

1. Does `npx cap add ios` succeed on a machine without Xcode, and does it produce `App.xcodeproj` with no workspace?
2. Does the `xcodebuild` command in section 2 build cleanly on the `xcode-27` runner?
3. Does `@capacitor/filesystem` read an absolute path under `MANAGE_EXTERNAL_STORAGE`, or does the app need a small custom plugin?
4. Does electron-builder 26 sign arm64 ad-hoc by default with `identity: null`?
5. Are `electron-vite` 5 or `vite-plugin-electron` 1.2 tested on Vite 8, if a plugin is preferred over the hand-rolled build?
6. Does the `ubuntu-latest` image carry Android platform 37, and which `sdkmanager` call does it need?
