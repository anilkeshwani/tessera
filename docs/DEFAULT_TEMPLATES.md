# Default templates

Settings > Templates assigns starting text and properties to empty notes. Choose a template folder, then add folder rules or choose a vault default. Template pickers list Markdown files inside the template folder and its subfolders. Folder pickers also accept the name of a folder that does not exist yet.

Each rule has a folder, a template and an enabled switch. The rule covers the folder and its descendants. The most specific folder wins. When enabled rules name the same folder, the first rule wins; the arrow buttons change their order. Disabled rules and rules without a template are skipped. The example path field shows the winning rule or vault default.

A database view chooses its template through Properties > New notes > Template. Choose **Use default rules** to return to the folder rules. The setting applies to notes created in that view, including table rows and board cards.

## Precedence

1. Content supplied by a creator skips automatic templates, including explicitly supplied empty content.
2. Periodic notes use their own template or start empty. A unique note with its own template uses that template. Composer extractions and imports keep their supplied content.
3. A database view template wins over a folder rule.
4. The most specific enabled folder rule wins over the vault default.
5. Without a match or vault default, the note starts empty.

The new-note command, new-note buttons, explorer folder menu, quick switcher and unresolved link creation share these rules. Unique notes without their own template also use the rules. Moving or renaming an existing note never applies a template.

## Text and properties

Templates use the existing variables: `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}` and `{{time:FORMAT}}`. Date and time formats come from Settings > Templates. The title is the final file name without its extension, including any suffix needed to avoid a collision.

In automatic templates, `{{cursor}}` marks the cursor position in the body when the note first opens. All body markers are removed and the first marker determines the position. Reopening the note keeps the editor's usual cursor behavior.

Template properties and creator properties share one frontmatter block. Creator values win conflicts, including empty strings, `false`, `null` and arrays. Nested mappings merge by key, so a database filter that sets `author.name` keeps the template's `author.role`. The surgical frontmatter writer preserves unaffected comments, quoting and property order. Variables in frontmatter strings expand before creator properties are merged.

A missing or unreadable selected template produces one informational notice naming the rule. The note starts without template content; database filter properties are still written. A missing winning template does not fall through to another rule. Invalid frontmatter that cannot accept creator properties prevents creation and reports the error, preserving the template file.

## Storage and renames

Vault settings store `templates.rules` as an ordered array of `{ id, folder, template, enabled }` and `templates.defaultTemplate` as an optional vault-relative file path. Missing fields mean no rules and no default. Turning off the Templates feature disables automatic templates.

Vault rename events update rule folders, rule template paths, the vault default and the template folder location. Folder moves update descendant paths too. This tracking starts before the Templates settings tab or commands load. Filesystem changes reported only as deletion and creation cannot be identified as renames.

Database view options use the existing Tessera extension map:

```yaml
views:
  - type: table
    name: Tasks
    tessera:
      template: Templates/Task.md
```

The `.base` file keeps its standard view fields, comments and unrelated options. The template path belongs to that view. Obsidian Bases can read the standard fields and ignore the Tessera extension.

## Cost and lifecycle

`FileManager.createNote` loads creation and rule matching on demand. Matching visits the configured rules and reads only the selected template. It does not list the vault or scan note contents. Creation writes the completed note once. Concurrent requests use a per-vault queue so they receive distinct names before title expansion.

The settings pickers take an in-memory path snapshot when opened. Suggestion rows use the shared virtual list; long searches yield between slices. The rename listener is removed when the feature stops. Cursor state lives on the created vault entry and is consumed when the note opens.
