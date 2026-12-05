# Plugin API

Tessera has its own plugin API, version 1. It is not compatible with the Obsidian plugin API. A plugin written for Obsidian does not run in Tessera, and a Tessera plugin does not run in Obsidian. Both apps can still open the same vault, because plugin folders live in different config folders (`.tessera/plugins/` and `.obsidian/plugins/`).

The types are in `src/core/pluginApi.ts`. Read that file for exact signatures.

## Safety

A plugin is JavaScript that runs inside Tessera with the same access as Tessera itself: every note and attachment in the vault, the network, and the page. Tessera does not sandbox plugins. Install only plugins you wrote or have read.

- Plugins are off by default (safe mode). Settings, Plugins, "Enable plugins" turns them on after a confirmation that repeats this warning.
- Each plugin has its own toggle. With plugins enabled, only the plugins you turned on and approved run.
- A plugin that throws while loading is marked "Failed" with the message, its partial registrations are removed, and the other plugins and the app keep running.
- A plugin whose `onload` has not finished after 10 seconds counts as failed.

## Trust model

A vault can come from someone else (a shared folder, git sync, a zip), so nothing stored in the vault counts as your consent. Tessera keeps every trust decision on the device, in `localStorage` under the keys `tessera:plugin-trust:<vault identity>`. The vault identity is the storage adapter, the vault name and, on desktop, the absolute path. The same plugin folder opened as a different vault has no approval.

The device store holds three things per vault:

- The "Enable plugins" switch.
- The ids of the plugins you turned on.
- For each plugin, the SHA-256 hashes of the `main.js` and `manifest.json` text you approved.

A plugin loads only when the switch is on, you turned the plugin on, and both current hashes equal the approved ones. Anything in `.tessera/settings.json` or elsewhere in the vault about plugins is ignored.

- Turning a plugin on for the first time, or after its files changed, asks for approval and shows its name, version and code size. Approving records the hashes.
- Installing from files or installing a sample plugin counts as approval of those files. The plugin still stays off until you turn it on.
- If the files change after approval, for example because a sync brought a new version, Tessera skips the plugin. Its row shows "Changed, needs review" with an "Approve and enable" button. Editing your own plugin during development therefore needs a re-approval after each change.
- If the device has no usable storage, plugins stay off and cannot be enabled.

Plugin code loads from a Blob URL through a dynamic `import()`. A content security policy that omits `blob:` from `script-src` blocks it, and the plugin then fails with a message that names the policy.

## Layout of a plugin

```
.tessera/plugins/<id>/
  manifest.json   required
  main.js         required
  data.json       written by api.saveData
  settings.json   written by the settings tab
```

`manifest.json`:

```json
{
  "id": "word-goal",
  "name": "Word goal",
  "version": "1.0.0",
  "minAppVersion": "0.1.0",
  "description": "Shows the open note's word count against a goal.",
  "author": "You"
}
```

`id` starts with a lowercase letter or digit and otherwise allows only `-` and `_`. It must equal the folder name. `minAppVersion` is compared with the running Tessera version, and a newer requirement fails the load. `isDesktopOnly` is optional and informational.

`main.js` is an ES module or a CommonJS-style script. Its default export is one of:

- an object `{ onload(api), onunload?() }`
- a class with those methods (constructed with `new Cls(api)`)
- a function that takes `api` and returns such an object

```js
// CommonJS style. Source that has no top-level import or export is wrapped as a module.
module.exports = {
  onload(api) {},
  onunload() {},
};
```

```js
// ES module style.
export default class MyPlugin {
  onload(api) {}
}
```

Everything registered through `api` is removed when the plugin is disabled, reloaded or Tessera closes. `onunload` runs first for your own teardown, then Tessera runs every cleanup in reverse order. If `onunload` throws, the cleanup still runs.

## Tutorial: a word goal in the status bar

1. Open Settings, then Plugins. Under "Sample plugins", install "Word goal". Or create `.tessera/plugins/word-goal/` yourself and add the two files below.
2. Turn on "Enable plugins", confirm the warning, then turn on the plugin.
3. Open a note. The status bar shows `250 / 500 words (50%)`.

`manifest.json` is the example above. `main.js`:

```js
module.exports = {
  onload(api) {
    // A settings tab built from a schema. No UI framework needed.
    api.addSettingTab([
      { key: 'goal', type: 'number', name: 'Word goal', default: 500, min: 1 },
    ]);

    const item = api.workspace.addStatusBarItem();

    const update = () => {
      const path = api.workspace.activeFile();
      const cache = path ? api.metadata.getCache(path) : undefined;
      if (!cache) return item.setText('Word goal: open a note');
      const goal = Number(api.settings.get('goal')) || 500;
      item.setText(`${cache.wordCount} / ${goal} words`);
    };

    // Subscriptions end automatically when the plugin unloads.
    api.on('workspace:active-file', update);
    api.on('metadata:changed', (path) => path === api.workspace.activeFile() && update());
    api.settings.onChange(update);

    api.addCommand({ id: 'show', name: 'Show progress', run: () => api.notice(item.el.textContent) });
    update();
  },
};
```

The command appears in the palette as "Word goal: Show progress" with the id `word-goal:show`.

The second sample, "Kanban-lite code block", shows `api.registerCodeBlockProcessor('board', ...)`. It renders a fenced block like this one:

````
```board
Todo: write docs | fix bug
Done: plan
```
````

Edit a plugin's files, then use the reload button next to it, or the command "Plugins: reload all plugins".

## Reference

### `api`

| Member | Description |
| --- | --- |
| `apiVersion` | Number, `1` for this document |
| `appVersion` | Tessera version string |
| `manifest` | The parsed manifest |
| `dir` | `.tessera/plugins/<id>` |
| `isMobile` | True on the phone layout |
| `app` | The whole `App` object. Unversioned: it can change in any release. Prefer the facades below |

### Commands

`addCommand({ id, name, icon?, hotkeys?, run?, check? })` registers the command `<plugin id>:<id>` named `<plugin name>: <name>`. `icon` is a Lucide icon name. `hotkeys` are defaults that users can override in Settings, Hotkeys. `check(checking)` makes the command conditional: return true or false when `checking` is true and run the action when it is false.

### Data and settings

- `loadData<T>()` resolves to the parsed `data.json`, or `null` when the file does not exist or is not valid JSON.
- `saveData(data)` writes `data.json` as JSON. The data belongs to the plugin and is never merged.
- `addSettingTab(fields, { title? })` adds a tab under "Features" in Settings. Call it once. `fields` is an array of:

| `type` | Extra properties | Value |
| --- | --- | --- |
| `toggle` | `default: boolean` | boolean |
| `text` | `default: string`, `placeholder?` | string |
| `number` | `default: number`, `min?`, `max?`, `step?` | number, clamped to `min` and `max` |
| `select` | `default: string`, `options: { value, label }[]` | string |

Every field has `key`, `name` and `description?`.

- `settings.get(key)` returns the stored value, else the field default, else `undefined`.
- `settings.set(key, value)` stores the value in `settings.json` and updates the tab.
- `settings.onChange((key, value) => ...)` runs after a change from the tab or from `set`.

### Vault

| Method | Description |
| --- | --- |
| `vault.read(path)` | Text of a file |
| `vault.write(path, text)` | Create or overwrite. Creates folders |
| `vault.create(path, text?)` | Create. Rejects when the file exists |
| `vault.exists(path)` | Sync check against the vault index |
| `vault.delete(path)` | Trash per the user's setting. Asks for confirmation when that setting is on. Resolves to whether it deleted |
| `vault.rename(path, newPath)` | Rename or move and rewrite links |
| `vault.markdownFiles()` | Paths of all `.md` notes |
| `vault.files()` | Paths of all files |
| `vault.createNote({ name?, folder?, content? })` | Create in the configured new-note folder. Resolves to the path |

Paths are vault-relative with `/` separators. Dot folders (`.tessera`, `.obsidian`) are outside the vault index: use `api.app.fs` to read them.

### Metadata

| Method | Description |
| --- | --- |
| `metadata.getCache(path)` | Headings, links, embeds, tags, tasks, sections, frontmatter, `wordCount`, `charCount` (type `FileCache`) |
| `metadata.tags(path)` | Frontmatter and inline tags, each with a leading `#` |
| `metadata.resolve(linkText, sourcePath)` | Vault path for link text such as `Note`, or `null` |
| `metadata.backlinks(path)` | Paths of notes that link to `path` |
| `metadata.tagCounts()` | Map of tag to note count |
| `metadata.ready` | Promise that resolves after the first index pass. `getCache` returns `undefined` before then |

### Workspace

| Method | Description |
| --- | --- |
| `workspace.activeFile()` | Path shown by the focused tab, or `null` |
| `workspace.activeEditor()` | `EditorHandle` of the focused Markdown tab in an editing mode, or `null` (see `src/editor/api.ts`) |
| `workspace.openFile(path, { target? })` | `target` is `current`, `tab`, `split-right` or `split-down` |
| `workspace.openView(type)` | Open a registered view by its full type, `plugin:<id>:<type>` |
| `workspace.registerView({ type, title, icon, extensions?, mount })` | A tab view. Registered as `plugin:<id>:<type>` |
| `workspace.registerPane({ id, title, icon, side, order?, mount })` | A sidebar pane. `side` is `left` or `right`. Registered as `plugin:<id>:<id>` |
| `workspace.revealPane(id)` | Show a pane registered by this plugin, by its local id |
| `workspace.addRibbonAction({ id, title, icon, order?, onClick })` | A ribbon button |
| `workspace.addStatusBarItem({ order? })` | Returns `{ el, setText, setTitle, remove }` |

Users can drag left ribbon views and actions into any order. The ribbon menu offers movement and visibility controls. Pane and ribbon action `order` values set the default position. Saved positions take priority; previously unseen items follow in default order (left panes followed by graph and actions). Disabled plugins retain their saved positions and visibility. Hiding a ribbon view leaves its commands and sidebar tab available.

Views and panes use a DOM callback instead of a UI framework. `mount(el, ctx)` fills `el`, which Tessera adds to the page. For views, `ctx` has `file`, `state` and `addCleanup(fn)`. `mount` may return a cleanup function, which runs when the tab or pane closes.

```js
api.workspace.registerView({
  type: 'dashboard', title: 'Dashboard', icon: 'layout-dashboard',
  mount(el) { el.textContent = 'Hello'; return () => {}; },
});
api.addCommand({ id: 'open', name: 'Open dashboard', run: () => api.workspace.openView('plugin:my-plugin:dashboard') });
```

The phone layout has no status bar, so status bar items are registered but not shown there.

### Markdown rendering

- `registerCodeBlockProcessor(lang, (source, el, ctx) => ...)` renders fenced blocks of `lang` (case-insensitive) into `el`. It wins over built-in languages. The function may be async. If it throws, the block shows the error and the note still renders.
- `registerPostProcessor((el, ctx) => ...)` runs on every rendered section after built-in rendering.
- `ctx` has `sourcePath`, `addCleanup(fn)` (runs when that render is disposed) and `getSectionInfo(el)`.

The live preview editor renders the same blocks, so a processor runs there too.

### Events

`api.on(name, handler)` returns an unsubscribe function and is also removed on unload. A throwing handler is logged and does not stop other handlers.

| Event | Arguments |
| --- | --- |
| `vault:create`, `vault:modify`, `vault:delete` | `path` |
| `vault:rename` | `path`, `oldPath` |
| `metadata:changed` | `path`, after one note is re-indexed |
| `metadata:resolved` | none, when the link graph is up to date |
| `workspace:active-file` | `path` or `null` |

Vault events do not fire for dot folders.

### Timers and DOM events

- `registerInterval(fn, ms)` is `setInterval` and stops on unload.
- `registerDomEvent(target, type, handler, options?)` is `addEventListener` and is removed on unload.
- `addCleanup(fn)` runs `fn` on unload, in reverse order of registration. Called after unload, it runs `fn` at once.

### Notices

`notice(message, { timeout?, kind? })` shows a toast. `kind` is `info` or `error`.

## Lifecycle and errors

1. Tessera reads `manifest.json` for each folder in `.tessera/plugins/`. A missing or invalid manifest marks the plugin "Failed" and it cannot be turned on.
2. When a plugin loads, Tessera reads `main.js`, evaluates it, creates the `api` object and calls `onload(api)`.
3. After unload, calls to `register*`, `addCommand`, `on` and similar methods on a kept `api` reference log a warning and do nothing.
4. Errors thrown in `onload`, commands, event handlers, intervals, DOM handlers, view mounts and processors are caught and logged. A load error appears on the plugin's row. Other errors appear in the developer console and do not stop the plugin.

## Limits of version 1

- No access to the settings of other plugins or to the plugin list.
- No custom file-explorer menus, editor extensions or CodeMirror configuration beyond what `workspace.activeEditor().cm` gives you.
- No remote install or update mechanism. Install from files or copy the folder.
- Plugins cannot be isolated from each other or from the app.
