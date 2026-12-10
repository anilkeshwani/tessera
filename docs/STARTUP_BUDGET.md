# Startup budget

The entry chunk is the JavaScript every launch parses before the first frame. Two checks hold it:

| Build | Limit | Check |
| --- | --- | --- |
| Web | 113,500 bytes gzip | `tests/e2e/startup_lazy_features.spec.ts` |
| Electron | 345,000 bytes raw, 115,000 gzip | `node scripts/check_bundle_budget.mjs <dist>` |
| Web precache | fewer than 250 files | `tests/e2e/pwa_service_worker.spec.ts` |

On 2026-12-10 the entry was 103,170 bytes gzip on the web and 104,018 in Electron, and the service worker precached 218 files. Do not raise a limit; make room instead.

## What may be eager

Code belongs in the entry only when the first frame or the first keystroke needs it:

- the shell, the file explorer, tab headers, the status bar and the mobile toolbar;
- vault loading, the metadata cache and layout restore;
- the keymap engine and each command's id and hotkeys, so a shortcut works on the first key press;
- one lazy manifest record per feature (see below);
- icons the shell shows without interaction, in `src/ui/icons.ts`.

Everything else loads on demand: views, panes, dialogs, menus, settings tabs, the palette, parsers and feature logic. Code that only runs after a click or a key press is never eager, even when it is small.

## Adding a lazy feature

A lazy feature is a manifest record in `src/features/lazyFeatures.ts` plus the real feature behind `import()`. `lazyFeature()` in `src/features/lazyFeature.tsx` does the registration; the real `setup` runs on first use and its registrations replace the stubs.

1. Write the real feature in its own folder and export it, for example `src/features/readAloud/index.ts` exporting `readAloudFeature`.
2. Add the record and list it in `FEATURES` (`src/features/index.ts`):

   ```ts
   export const readAloudLazyFeature = lazyFeature(
     { id: 'read-aloud', name: 'Read aloud' },
     () => import('./readAloud').then((m) => m.readAloudFeature),
     {
       commands: [
         { id: 'read-aloud:start', icon: 'play', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: 'r' }] },
         { id: 'read-aloud:stop', icon: 'square' },
       ],
       views: [{ type: 'read-aloud', icon: 'audio-lines', title: () => 'Read aloud' }],
       tabs: [{ id: 'read-aloud', icon: 'audio-lines', section: 'features', order: 60 }],
     },
   );
   ```

3. Put the text the first frame does not show in `src/features/featureText.ts`: the Features tab description in `FEATURE_DESCRIPTIONS`, each command's palette name in `COMMAND_NAMES` and each settings tab title in `TAB_TITLES`. The table loads right after the first frame; the palette, the shortcut editor and the settings window wait for it. Pane titles, ribbon titles and view titles stay in the record, because the first frame shows them.
4. Keep closures out of the record unless they must run before the feature loads: `run` for a command that only reveals a pane, `available` for a command whose palette entry depends on the active note, `eager` for an event listener. Each closure is code in the entry.
5. Give the real feature the same ids, names, icons and hotkeys, and add it to `REAL` in `tests/unit/lazy_features_manifest.test.ts`. The test compares the stub with the real feature and checks the text table.
6. Put every pane, view and ribbon icon in `src/ui/icons.ts` and every other icon (commands, menus, dialogs, the inside of your view) in `src/ui/iconsMore.ts`. The manifest test fails when a declared pane, view or ribbon icon is not in the startup set.
7. Options: `background: true` loads the feature once the layout is restored and the browser is idle (for work that must happen without a trigger); `fileMenu: true` when the feature adds file menu items; `afterPaint` on a view that may wait one frame.

Measured on the web build (gzip bytes in the entry):

| Addition | Cost |
| --- | --- |
| Record with no commands, loading an existing chunk | about 40 |
| Record with 4 commands (one hotkey, one `available`), a view and a settings tab, names in `featureText.ts` | about 135 |
| Each new lazy chunk (its name in the preload map) | about 12 |
| Each icon added to `src/ui/icons.ts` | about 45 |

A feature that needs more than about 300 bytes is doing eager work it should defer.

## Keeping the precache small

The web service worker precaches every file under `assets/` except `assets/lazy/`, the KaTeX fonts and the optional UI fonts. Each lazy chunk and each CSS file a chunk carries counts as one entry.

- A file belongs in the precache when the app must work offline without having used the feature first: the shell, the editor and every built-in feature.
- Chunks made only of third-party packages outside `CORE_PACKAGES` in `vite.config.ts`, and optional theme palettes, go to `assets/lazy/` and are cached on first use.
- Modules that load on the same trigger share one chunk through `CHUNK_GROUPS` in `vite.config.ts` (settings tabs, sync dialogs, remote vault dialogs, the small workflow tools, the code main.tsx fetches after the first frame). A group may hold only modules the entry does not import statically; `onlyExplicitManualChunks` leaves their imports where Rollup puts them. Do not group a module whose rename or load timing other code relies on (the template rules that track renames stay separate for that reason).
- A feature keeps its count small by having one dynamic import for its code, importing its CSS from that code (one CSS file per chunk), and adding small helpers it shares with another feature to an existing group instead of letting Rollup split them out.
- Code for another shell (Electron, Capacitor) checks the build-time constant `SHELL` from `src/platform/platform.ts` around its dynamic import, so the web build drops it. `platform.shell` is a run-time value and keeps both branches.

## Measuring

```sh
npx vite build --outDir dist-a && node scripts/check_bundle_budget.mjs dist-a
npx vite build --mode electron --outDir dist-a-electron && node scripts/check_bundle_budget.mjs dist-a-electron
grep -o 'url:"[^"]*"' dist-a/sw.js | wc -l      # precache entries
npx vite build --sourcemap --outDir dist-a-map && node scripts/entry_chunk_report.mjs dist-a-map --group
```

Measure before and after a change from full builds of both modes and put the gzip delta in the commit message. `entry_chunk_report.mjs` ranks sources by their share of the entry; its per-source gzip figures overstate costs, so confirm a saving with `check_bundle_budget.mjs`. Delete the `dist-*` folders afterwards.
