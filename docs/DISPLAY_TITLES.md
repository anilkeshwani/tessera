# Display titles

Settings > Files and links > Show note titles from controls note labels across Tessera. File name is the default. The other choices read a frontmatter property, the first H1 or the property followed by the first H1 when the property is empty.

The property name defaults to `title`. A property title must be a nonempty string. Lists, mappings and other values count as missing properties. Property then heading tries the H1 when the property is missing or empty. Aliases do not supply display titles. H1 titles remove inline Markdown formatting and keep code contents and link text. A missing or empty source falls back to the file name.

Titles appear in explorer note rows, tabs, the window title, note headers, the quick switcher, the palette's Notes scope, link autocomplete, backlinks, outgoing links, search results, bookmarks, graph labels and hover previews. Backlink snippets resolve unaliased wikilinks through the title index, including links in properties. Explicit link aliases keep their wording. Custom bookmark titles keep their wording. Explorer tooltips show the file name. Name sorting uses display titles, with the file name breaking ties; folders keep their existing order.

The switcher and link autocomplete match both the title and the file name. Their rows show the file name as secondary text when the title differs. File paths remain the identity of each note, so duplicate titles remain separate notes.

Show titles for links is on by default. With titles enabled, reading view and live preview display the target title on wikilinks without an explicit alias. Heading and block targets keep their suffix. The source text stays unchanged. Insert title as link text is off by default; enabling it makes autocomplete save the title as a link alias. Titles containing square brackets use an escaped Markdown link because brackets delimit wikilinks.

F2 and Rename rename the file. The input starts with the file name. The explorer menu offers Edit title when the selected note has a property or H1 title. Property edits use the surgical frontmatter writer, preserving other properties and comments. H1 edits replace the first H1 text and preserve the surrounding note. Open notes use their shared editor buffer so unsaved edits survive.

## Implementation

`src/core/displayTitles.ts` owns the resolver for one `App`. `displayTitle(path)` synchronously reads the title cache and falls back to the indexed file name. Rows never read note files. The resolver loads on demand when a title source is enabled and releases its listeners and timers when disabled or when the vault closes.

The cache fills from the metadata index with a 4 ms budget between files. Metadata changes update one file's title and prepared fuzzy text. An 80 ms notification batches changes for reactive views. Unchanged titles keep their prepared fuzzy text and emit no notification. The initial fill waits for metadata readiness, including indexes restored from disk.

The Notes provider reuses prepared titles and narrows matching candidates as a query grows. Link autocomplete also prepares file names once per candidate snapshot and narrows subsequent queries. Neither provider reads note files while matching. Rendered links update their labels in place when a title changes.

`App` adds the optional `titles` state with a reactive getter and a lifecycle setter. `Settings.files` adds `displayTitleSource`, `displayTitleProperty`, `showTitlesForLinks` and `insertTitleAsLinkText`. Omitted settings keep the defaults described above. The metadata storage format stays unchanged.

## Verification

`tests/unit/display_titles.test.ts` covers resolution, fallback, Markdown stripping, invalidation, sorting, matching and edits. `tests/e2e/display_titles.spec.ts` exercises the note surfaces, settings, file rename, title edits and visible updates. Its skin check captures the default theme and the three built-in skins in light and dark.

`tests/e2e/display_titles_perf.spec.ts` seeds 10,000 invented notes and records startup marks, explorer scroll frames, switcher input and autocomplete input with titles off and on. Keystroke measurements include dispatch and synchronous layout. The autocomplete suggestion measurement includes its 50 ms typing delay. Startup measurements verify that all 10,000 metadata records come from the persisted cache. The benchmark uses local request interception and blocks external requests.
