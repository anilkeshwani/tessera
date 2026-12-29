# Tessera

A fast, local-first Markdown knowledge base for macOS, Linux, iOS and Android. Tessera reads and writes a plain folder of Markdown files (a vault) and is compatible with the Obsidian vault format: wikilinks, embeds, callouts, properties, canvases and Obsidian Bases, which Tessera shows as databases.

Tessera is an independent project. It shares no code with Obsidian and is not affiliated with it.

## Layout

One TypeScript web core runs in three shells.

| Path | Contents |
| --- | --- |
| `src/core` | Vault model, storage contract, metadata index, search, commands, settings |
| `src/editor` | CodeMirror 6 Markdown editor: live preview, source mode and reading view |
| `src/ui` | Workspace shell: tabs, splits, sidebars, dialogs, mobile layout |
| `src/features` | Features built on the core: graph, canvas, databases, daily notes and others |
| `electron` | macOS and Linux desktop shell |
| `ios`, `android` | Capacitor mobile shells, built in GitHub Actions |
| `docs` | Format reference and toolchain notes |

## Development

```sh
npm install
npm run dev        # web build with an in-browser vault
npm test           # unit tests
npm run typecheck
```

## License

Tessera is released under the [MIT License](LICENSE). Documentation is at [keshwani.io/projects/tessera](https://keshwani.io/projects/tessera/).
