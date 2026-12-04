# Graph presets

Graph presets save filters, ordered color groups, display settings, forces, hidden link types and local graph depth and directions. Open a graph, then use **Presets** at the top of the Graph settings pane. The graph’s preset menu also opens the picker and preset actions.

Choose a preset in the picker. The picker announces its name and adds “modified” when the graph differs from the saved preset. **Save as new** creates a preset from the live settings. **Update** replaces the selected preset with those settings. The preset actions menu contains Rename, Duplicate, Delete and Reset to defaults. Deleting a preset keeps open tabs’ settings.

Check **Include layout** before saving or updating to capture the camera and pinned nodes. Applying that preset moves pinned nodes toward their saved positions. The worker handles the movement and respects reduced motion. Other nodes retain their existing positions and settle through the graph’s incremental layout. A preset without layout uses the graph’s existing positions and camera behavior.

Everything, Notes only and Tags and notes are read-only presets. Everything includes tags, attachments, unresolved links and orphans. Notes only shows existing notes without attachments or orphans. Tags and notes adds tags to Notes only. Save as new or Duplicate makes an editable copy. The graph has no recency filter, so there is no Recent preset.

## Defaults and tabs

**Set as default for new global graph tabs** chooses the starting preset for global graphs. Local graphs have a separate default. Updating a default preset affects future tabs. Open tabs keep their own settings until a preset is applied to them.

Each graph tab saves its preset ID and a complete snapshot of its options in the workspace. The snapshot preserves unsaved changes even if the preset is edited or deleted. The tab also saves its camera and pins independently of the Include layout checkbox, which controls what a reusable preset captures. The Web/Mosaic toggle is a view state outside presets and saved tabs: every global graph opens in the web view, and a change to the graph's nodes returns it there.

Presets and default selections live in `.tessera/graph-presets.json` through the vault’s configuration filesystem. Reading or applying a preset does not rewrite that file. Save, update, rename, duplicate, import, delete and default changes write it. Presets are separate for each vault. Global and local presets appear in their respective pickers.

## Import and export

**Export preset...** opens the saved preset as JSON. Use Copy to clipboard or select the text and copy it with the keyboard. Export uses the saved version; update a modified preset first to export its live settings.

**Import preset...** accepts pasted JSON and creates a copy with its own ID. Import checks version, scope and value types, drops unknown keys and bounds numeric values. Queries remain text in the graph’s existing search language. Group colors must contain six hex digits. Limits are 100 presets per vault, 64 groups per preset, 256 hidden link types, 25,000 pins, 4,096 characters per query, 4,000,000 characters per imported JSON document and 8,000,000 characters per vault preset file. Invalid input stays in the dialog with an error message.

## Commands

- Graph: apply preset...
- Graph: save current settings as preset
- Graph: next preset
- Graph: previous preset

Commands act on the graph last selected in the Graph settings pane. The picker supports the keyboard and announces the active preset.
