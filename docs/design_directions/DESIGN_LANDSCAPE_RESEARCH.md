# Design landscape research for Tessera

Tessera can own a "quiet printed page" position: warm paper, a real serif for reading, native macOS materials and almost no chrome. No major note app holds it. Most of the category converges on gray panels, Inter and a purple or blue accent.

Sourcing: only a few facts were fetched (listed under Sources). Everything else is from memory of the products and is marked "(memory)" where a reader should verify before relying on it.

## Per-app notes

Entries are terse: palette and mood, type, chrome, signature idea, weak spots. All (memory) unless cited.

- **Obsidian.** Dark default, dark gray with a purple accent. System UI font, content in the same sans, monospace for code. Icon ribbon on the left, file explorer, tabs with panes, status bar. Signature: graph view, backlinks, plugin ecosystem. Dated or cluttered: ribbon icons, dense settings, a default look that most users override with themes or CSS snippets, and Electron weight. Forum threads show users still patching the default theme with snippets ([forum](https://forum.obsidian.md/t/default-theme-enjoyers-thread-1-x-edition/50682.md)).
- **Logseq.** Light and dark, flat and utilitarian, blue accent. Inter-like sans. Left sidebar plus right sidebar for pinned blocks, journal-first home. Signature: block outliner, daily journal. Weak: dense bullets, uneven spacing, instability and sync complaints ([forum](https://discuss.logseq.com/t/logseq-is-not-a-reliable-note-taking-app/28770)).
- **Notion.** Light, white and warm gray, restrained accent colors. Custom UI sans with a serif option for pages, 16px body. Left sidebar tree, top breadcrumb, block handles. Signature: slash menu, databases. Weak: heavy, slow, web-app feel, generic.
- **Roam.** Light, white with blue links. Plain sans. Sidebar plus a main outline. Signature: bidirectional links, linked references. Dated: web-1.0 density, default styling has barely changed.
- **Bear.** Light and dark themes, warm and soft, red-orange accent. Avenir Next-like body in older versions, customizable themes. Three-column layout (tags, list, editor). Signature: inline tags, themes, tasteful editor. Weak: Apple-only and tag-centric, so limited structure.
- **Craft.** Light, white, fluid, bright accent. Custom sans (memory). Document-as-card, page-in-page. Signature: native feel, cards, smooth transitions. Weak: leans on Notion-like blocks.
- **iA Writer.** Light paper with a blue cursor, minimal. Own typefaces, Quattro and Duo, at about 16 to 18px. No chrome, focus mode dims all but the current sentence. Signature: type as brand, syntax highlighting of parts of speech. Weak: not a knowledge base.
- **Ulysses.** Light and dark, calm. Serif or sans choice, library sidebar. Signature: groups, goals, themes. Weak: subscription, Mac-only writing focus.
- **Apple Notes.** Light, white or yellow-tinted, yellow accent. SF. Sidebar, list, editor. Native vibrancy. Signature: speed and native text system. Weak: little structure, generic.
- **Reflect.** Dark-leaning with a soft gradient mood, violet accent (memory). Sans. Daily-note-first, left rail. Signature: AI, calendar. Weak: web-app feel.
- **Capacities.** Light and dark, soft colors, objects with icons. Sans. Object types as a sidebar. Signature: typed objects. Weak: many colors and icons.
- **Anytype.** Dark and light, gray with a bright accent. Sans. Type-driven sidebar and sets. Signature: local-first, P2P. Weak: heavy, generic.
- **Tana.** Light, dense, supertags with colored chips. Sans. Outliner with command bar. Signature: command line, supertags. Weak: dense and complex.
- **Heptabase.** Light, whiteboard canvas with colored cards. Sans. Whiteboard and card sidebar. Signature: spatial canvas. Weak: canvas is the only mental model.
- **Zettlr.** Light, academic, plain. System sans with serif choice. Sidebar and tabs. Signature: citations, Pandoc. Weak: a utilitarian Electron look.

## Reference products for craft (memory)

Linear: dark LCH-derived theme, Inter, tight 13px density, command menu. Things 3: soft white, hand-tuned type, spring animations, magic plus. Arc: color-tinted window, big radii. Raycast: vibrancy, keyboard-first, subtle sound-free polish. Zed: GPU-fast, 120fps, restrained theming. Nova: native AppKit, Panic's hand-drawn icons. Figma UI3: floating panels, 4px grid.

## 1. Category cliches to avoid

- Dark gray with a purple or blue accent as the first impression.
- Inter or system sans for everything, including long-form text.
- A thin icon ribbon down the left edge.
- Three equal-weight panes always open (tree, editor, backlinks).
- Rounded gray cards with 1px borders, gradient "AI" badges.
- Graph view as the hero image.
- Settings dialogs as the answer to taste.

## 2. Unoccupied positions

1. **Printed page.** Warm off-white default, a real text serif for reading, wide margins, near-zero chrome, ink-black text with one rust or ink-blue accent. iA Writer owns focus but not knowledge-base structure. Proof: Things 3 and iA Writer show a light-first, type-led app can feel premium.
2. **Native instrument.** Vibrancy sidebar, system materials, small radii, hairlines, SF-adjacent control sizing, no custom window chrome. Obsidian and Notion feel like web pages. Proof: Nova and Apple Notes (native feel), Raycast (material use).
3. **Command-first, panel-light.** One window, a command palette as primary navigation, panels that appear on demand and vanish. Tana has a command bar but is dense. Proof: Linear, Raycast.
4. **Monospace-forward editor.** Markdown shown as source with calm syntax color and a mono or duo-space face, rendered view as a toggle. Proof: Zed and Nova show code-editor craft; iA Duo shows duospace works for prose.
5. **Instant and tactile.** Speed as identity: sub-100ms open, no spinners, visible latency budget. Proof: Zed, Linear.

## 3. What "premium" consists of

Checkable practices (memory unless noted):

- **Alignment.** Text baselines align across sidebar and editor. Icons optically centered with their label, not just geometrically. Check by overlaying a 4px grid.
- **Type scale.** A fixed modular scale (for example 11, 12, 13, 15, 17, 22, 28px), at most two weights per face in UI, tabular figures in lists, line length 60 to 72 characters, line height 1.5 to 1.65 for prose.
- **Motion.** Durations 120 to 200ms for UI state changes, up to 300ms for layout shifts. Ease-out for entrances, ease-in-out for moves, springs for drag release. No animation on keyboard-driven actions that repeat.
- **Materials.** `NSVisualEffectView` vibrancy for the sidebar, a solid editor surface, honor reduce-transparency and accent color settings, correct light and dark and increased-contrast variants.
- **Focus rings and selection.** A consistent 2px ring offset from the control, selection color derived from the accent at about 25 to 30% opacity, caret color tuned to the accent.
- **Icon weight.** One family, one stroke (1.5px at 16px), matched to text weight. SF Symbols weights are the native example.
- **Empty states.** A single line plus the shortcut, never an illustration gallery.
- **Density.** One default density chosen deliberately (Linear at 13px is the dense reference), with row height a multiple of 4.
- **Details.** Hit targets of at least 24px, hover and pressed states for every control, no layout shift on load.

## 4. Typefaces free to ship

All below are SIL OFL 1.1 (GPL-compatible for bundling as separate font files; OFL fonts must not be sold alone). OFL confirmed for Inter ([license](https://github.com/rsms/inter/blob/master/LICENSE.txt)) and JetBrains Mono ([repo](https://github.com/JetBrains/JetBrainsMono)). The rest are from memory: verify each license file before shipping.

| Role | Option | Why |
|---|---|---|
| UI | System font (SF Pro) | Free on macOS, not redistributable, so reference it rather than bundle it. |
| UI | Inter | The default everyone uses, so avoid it as a headline choice. |
| UI | Geist, Hanken Grotesk, Figtree | Cleaner and less ubiquitous than Inter. |
| Reading | Source Serif 4 | Optical sizes, neutral, strong for long text. |
| Reading | Literata | Made for e-reading, warm. |
| Reading | Newsreader | Elegant, variable optical size, distinct from the category. |
| Reading | Spectral | Light and refined, fewer weights. |
| Display | Fraunces, Instrument Serif | Personality for titles and empty states. |
| Prose, mono feel | iA Writer Duo and Quattro | Free under OFL, designed for writing. |
| Code | JetBrains Mono | Tall x-height, ligatures. |
| Code | Commit Mono, IBM Plex Mono, Monaspace | Calmer or more distinctive. |

File sizes (memory, rough): a variable Inter TTF is around 800 KB and about 300 KB as WOFF2; JetBrains Mono variable is around 300 KB TTF; Source Serif 4 roman variable is several hundred KB. Subsetting to Latin plus punctuation with `pyftsubset` typically cuts 60 to 80%. Ship one variable roman and one variable italic per face only if italics are used, and budget roughly 1 to 2 MB total. A native app can bundle TTF or OTF directly; WOFF2 only helps if the UI uses a web view.

## 5. UX differentiators from public complaints

Evidence is thin; the searches returned scattered threads, not systematic data.

- **Default look needs patching.** Obsidian users write CSS snippets for basic readability, and theme settings can wipe appearance settings ([forum](https://forum.obsidian.md/t/default-theme-enjoyers-thread-1-x-edition/50682.md)). Opportunity: excellent typography out of the box, one or two curated themes, no snippet needed.
- **Performance and battery.** Logseq users report slowdowns as graphs grow, re-indexing delays and high battery use ([forum](https://discuss.logseq.com/t/performance-and-battery-issues/27652)). Opportunity: speed as visible identity, native engine, incremental indexing.
- **Trust and data loss.** Logseq threads cite sync overwrites and data loss ([forum](https://discuss.logseq.com/t/data-loss-happened-twice-i-cant-trust-logseq-anymore/6896/31)). Opportunity: plain files, atomic writes, visible save state, safe conflict handling.
- **Less configuration.** Plugin-dependent setups and settings sprawl (memory, widely repeated). Opportunity: opinionated defaults, a short settings page, features built in rather than plugins.
- **Calmer chrome.** Obsidian users ask to hide distracting elements ([forum](https://forum.obsidian.md/t/please-black-out-distracting-elements/45400)). Opportunity: chrome hidden by default, shown on intent.
- **Command-first navigation.** Tana and Linear show it works (memory). Opportunity: a single palette for files, commands and search, with every action reachable by keyboard.
- **Built-in fonts.** A request thread for fonts built into Obsidian ([forum](https://forum.obsidian.md/t/alternative-fonts-built-in/24655)). Opportunity: ship the type system as part of the product.

## Sources

- https://github.com/rsms/inter/blob/master/LICENSE.txt (Inter, OFL 1.1)
- https://github.com/JetBrains/JetBrainsMono (JetBrains Mono, OFL 1.1)
- https://forum.obsidian.md/t/default-theme-enjoyers-thread-1-x-edition/50682.md
- https://forum.obsidian.md/t/alternative-fonts-built-in/24655
- https://forum.obsidian.md/t/please-black-out-distracting-elements/45400
- https://discuss.logseq.com/t/performance-and-battery-issues/27652
- https://discuss.logseq.com/t/data-loss-happened-twice-i-cant-trust-logseq-anymore/6896/31
- https://discuss.logseq.com/t/logseq-is-not-a-reliable-note-taking-app/28770
