# Working in this repo

Tessera is a local-first Markdown knowledge base with one TypeScript web core and three shells (Electron for macOS, Capacitor for iOS and Android, PWA). It reads and writes Obsidian-format vaults.

## Rules

- Clean room. Never read, unpack or copy code, CSS or assets from the Obsidian app. Public documentation is the only source; `docs/VAULT_FORMAT_REFERENCE.md` summarizes it.
- Never read the user's real vault (`~/journal`) or any personal notes. Tests use synthetic content.
- The contract files define the seams between modules: `src/core/app.ts`, `src/core/fs/VaultFS.ts`, `src/core/vault.ts`, `src/core/metadata/types.ts`, `src/core/search/types.ts`, `src/core/files.ts`, `src/core/commands.ts`, `src/core/settings.ts`, `src/ui/api.ts`, `src/editor/api.ts`. Read them before writing code. Extend them only when needed, additively, and say so in your report.
- Features reach everything through the `App` object. No module-level singletons except `platform`.
- Stay inside the directories your task names. Do not edit `package.json`; list any dependency you need in your report.
- Do not run `git commit`, `git push` or `git stash`. The lead integrates and commits.

## Stack

Solid 1.9 (JSX, `jsxImportSource: solid-js`), Vite 7, TypeScript 5.9 strict, CodeMirror 6, markdown-it 14, Vitest 3, Playwright. Import alias `@/` maps to `src/`. Icons come from the `lucide` package through `src/ui/Icon.tsx`.

## Styling

Plain CSS with the variables in `src/styles/tokens.css`. Use the variables for every color, radius, font and spacing value so themes and dark mode work. Class names are kebab-case with a short module prefix (`fx-` file explorer, `ws-` workspace, `md-` rendered Markdown, `cm-` is CodeMirror's). Touch targets are at least 40px on mobile (`.is-mobile` on `<body>`).

## Performance

Target a 10,000-note vault. Never do work proportional to vault size on the main thread in response to a keystroke. Virtualize long lists. Debounce index-driven recomputation. Lazy-load heavy dependencies (KaTeX, Mermaid, PDF, graph) with dynamic `import()`.

## Checks

- `npx tsc --noEmit` must pass.
- `npx vitest run <your test files>` for unit tests. Put them in `tests/unit/`.
- The sandbox blocks binding local ports, so `vite dev` and `vite preview` do not work here. Browser tests load the built `dist/` through Playwright request interception: see `tests/e2e/harness.ts`. Build first, then run `PLAYWRIGHT_BROWSERS_PATH=$PWD/.cache/ms-playwright npx playwright test <file> --workers=2` outside the Bash sandbox. `TESSERA_SANDBOX=1` lets Playwright start inside the sandbox by forcing single-process Chromium, but that browser crashes between tests, so use it only for a single test.
- When several agents work at once, build into your own directory (`npx vite build --outDir dist-<name>`) and point the tests at it with `TESSERA_DIST=$PWD/dist-<name>`. `dist/` belongs to the Electron build.
- npm needs a writable cache: `export npm_config_cache=$TMPDIR/npm-cache`.

## Writing

American English. No em-dashes or en-dashes. No serial comma. Comments say why, in one to three lines; most code needs none. Sentence-case headings in docs.
