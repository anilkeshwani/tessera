I've finished the report below. It draws on vote and view counts from the official forum (where a "like" counts as a vote), plus about 20 Reddit threads, 8 Hacker News threads, Obsidian's own changelog and roadmap, and blog posts.

# Obsidian user complaints and requests, 2024–2026

**How items are ranked:** Forum likes and views set the base order. Items move up when they also come up often on Reddit or Hacker News. Many top forum requests were first posted before 2024 but were still active in 2025–2026. The counts are as of December 2026.

**Already shipped or on the roadmap:**
- **Shipped:**
  - Bases, the built-in database views.[139]
  - A searchable Settings window and a full-screen image viewer in 1.13.[269]
  - A new plugin directory that scans every release automatically.[221]
- **Being built now:** background sync on mobile, Android quick capture, a date picker, a native mobile interface and MCP.[224]
- **Planned:** collaborative editing ("Multiplayer"), PDF annotation and a Bases calendar view.[224]

## 1. Top 30 requested features

| # | Feature | What people want | Sources |
|---|---|---|---|
| 1 | True visual (WYSIWYG) editing | An editing mode that never shows Markdown syntax, on top of Live Preview; 799 likes, plus 1.1k on an older "Typora-like" thread. | [Forum](https://forum.obsidian.md/t/fully-visual-editor-mode-wysiwyg-wyswyg/41517)[178], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1pyl9ra/obsidian_is_a_terrible_markdown_editor/)[245] |
| 2 | Edit embedded notes in place | Edit embedded notes and blocks directly where they appear and show them inline; 1.1k likes, the top open request. | [Forum](https://forum.obsidian.md/t/edit-transcluded-embedded-notes-blocks-in-place-likely-requires-wyswyg-first/15339), [Forum](https://forum.obsidian.md/t/a-proposal-for-rendering-block-embeds-inline/27093) |
| 3 | Web app | Use your vault from any browser; 960 likes and 268k views, the most-viewed request. | [Forum](https://forum.obsidian.md/t/obsidian-for-web/2049), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1i0orrr/whats_the_1_feature_you_want_to_see_on_obsidian/)[217] |
| 4 | Real-time collaboration and sharing | Live co-editing and easy sharing; today every collaborator needs their own Sync subscription. | [Forum](https://forum.obsidian.md/t/obsidian-sync-live-team-collaborative-editing/6058), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1lex6vi/what_are_your_gripes_with_obsidian/)[103] |
| 5 | Cheaper or self-hosted sync | A self-hosted Sync server (141k views) or cheaper first-party sync with higher storage limits. | [Forum](https://forum.obsidian.md/t/obsidian-sync-self-hosted-server-on-premise/20975), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1lex6vi/what_are_your_gripes_with_obsidian/)[103] |
| 6 | Custom sort in the file explorer | Drag-and-drop manual ordering of files and folders; 984 likes. | [Forum](https://forum.obsidian.md/t/file-explorer-custom-sort/1602), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1i0orrr/whats_the_1_feature_you_want_to_see_on_obsidian/)[217] |
| 7 | Better search | Results ranked by relevance, fuzzy matching, and accent-insensitive matching (840 likes). | [Forum](https://forum.obsidian.md/t/ignore-accents-diacritics-in-link-suggestion-quick-switcher-find-in-file/1655), [Forum](https://forum.obsidian.md/t/global-search-sort-search-results-by-relevance-and-what-relevance-is/5933?page=2)[47] |
| 8 | Saner tab behaviour | Open links in a new tab by default (918 likes) and switch to a note that is already open instead of duplicating it (674). | [Forum](https://forum.obsidian.md/t/click-links-files-to-open-in-new-tab-by-default/7347), [Forum](https://forum.obsidian.md/t/ide-style-navigation-tab-reuse-on-link-opening-tab-management-switch-to-already-open-note/46671) |
| 9 | Bulk tag editing | Add, rename or delete a tag across many files without a plugin; 813 likes. | [Forum](https://forum.obsidian.md/t/tag-mass-action-add-rename-and-delete-a-tag-in-multiple-files-tag-wrangler/567), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1ej09kf/which_community_plugins_should_be_natively/)[151] |
| 10 | Nested properties | Support nested (multi-level) metadata in Properties and Bases; 800 likes. | [Forum](https://forum.obsidian.md/t/properties-bases-support-multi-level-yaml-mapping-of-mappings-nested-attributes-nested-properties/63826) |
| 11 | Properties tools | Rename or remove a property across the whole vault (432 likes) and show dates in a format you choose rather than the system's (673). | [Forum](https://forum.obsidian.md/t/properties-wrangler-add-a-way-to-insert-rename-and-remove-properties-and-values-in-all-files/63806), [Forum](https://forum.obsidian.md/t/properties-let-the-user-customize-the-way-dates-times-are-displayed-independently-from-os/64139) |
| 12 | Typed links | Links that carry a type or metadata (e.g. "supports", "contradicts") and show up in the graph; 823 likes. | [Forum](https://forum.obsidian.md/t/add-support-for-link-types-link-info-link-metadata/6994), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1wuvhhk/what_features_do_you_wish_obsidian_had/)[216] |
| 13 | Display titles | Show the H1 or a "title" property as the note's name instead of the filename; 717 likes and 56k views. | [Forum](https://forum.obsidian.md/t/use-h1-or-yaml-property-title-instead-of-or-in-addition-to-filename-as-display-name/687) |
| 14 | Vault-wide find and replace | Search and replace across every note; 652 likes. | [Forum](https://forum.obsidian.md/t/global-mass-vault-wise-search-replace/4395) |
| 15 | Shared settings and multiple vaults | One set of settings and plugins for all vaults (605 likes), and several vaults in one window with search across them. | [Forum](https://forum.obsidian.md/t/global-settings-same-settings-themes-and-plugins-across-multiple-vaults/41789), [HN](https://news.ycombinator.com/item?id=47729694)[136] |
| 16 | PDFs as first-class files | Built-in highlighting and annotation (507 likes; the help page says it isn't supported) and search inside PDF text. | [Forum](https://forum.obsidian.md/t/highlighting-annotation-of-pdfs-as-a-core-feature-of-obsidian-annotate/31015), [Obsidian Help](https://obsidian.md/help/pdf)[351] |
| 17 | Drawing and pen support | Native stylus, handwriting and drawing, including in Canvas; 146k views. | [Forum](https://forum.obsidian.md/t/drawing-sketching-support-for-users-who-use-styluses-tablets-pen-pencil/3090), [Forum](https://forum.obsidian.md/t/canvas-drawing-and-pencil-or-pen-support/50245) |
| 18 | Reminders and built-in tasks | Notifications plus recurring tasks without plugins; 555 likes. | [Forum](https://forum.obsidian.md/t/reminders-notifications-in-obsidian/8850), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1unhgpe/what_regularly_annoys_you_about_obsidian/)[101] |
| 19 | Background sync on mobile | Sync that runs while the app is closed; 399 likes, now in progress on the roadmap. | [Forum](https://forum.obsidian.md/t/make-obsidian-sync-work-in-background-on-mobile/25906), [Roadmap](https://obsidian.md/roadmap/)[224] |
| 20 | Mobile quick capture | Widgets, a home-screen "new note" button and instant capture without waiting for the vault to load. | [Forum](https://forum.obsidian.md/t/widgets-for-android-app/38864), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1koioiw/what_frustrates_you_the_most_when_you_use_obsidian/)[106] |
| 21 | Built-in AI and search by meaning | Find and chat with notes by meaning without third-party plugins; Obsidian ships no AI of its own. | [Locul](https://locul.ai/blog/what-is-obsidian-ai)[413], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1wuvhhk/what_features_do_you_wish_obsidian_had/)[216] |
| 22 | Better tables | Checkboxes in tables (306 likes), lists and line breaks inside cells, merged cells and column widths. | [Forum](https://forum.obsidian.md/t/support-checkboxes-in-tables/554), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1koioiw/what_frustrates_you_the_most_when_you_use_obsidian/)[106] |
| 23 | Finish Canvas | Links in cards that count in the graph (470 likes), full previews when a canvas is embedded, canvas-level properties and hotkeys. | [Forum](https://forum.obsidian.md/t/canvas-links-in-cards-and-outgoing-arrows-in-graph-view/49697), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1amfe1x/canvas_is_an_unfinished_feature_and_it_needs_to/)[79] |
| 24 | More useful graph | Better filters (453 likes), saved presets (345) and node positions that persist (265). | [Forum](https://forum.obsidian.md/t/to-filter-the-graph-view/88), [Forum](https://forum.obsidian.md/t/save-node-positions-in-graph-view/1423) |
| 25 | Folder links and folder notes | Link to a folder (516 likes) and give each folder its own note. | [Forum](https://forum.obsidian.md/t/allow-links-to-folders/874), [Forum](https://forum.obsidian.md/t/have-each-folder-be-automatically-associated-with-a-note-like-the-folder-notes-plugin/108760)[181] |
| 26 | Default templates | Apply a template automatically to new notes (370 likes) and to notes created from a Base (302). | [Forum](https://forum.obsidian.md/t/default-template-for-new-note-cltr-n-click-to-non-existing-note/10332), [Forum](https://forum.obsidian.md/t/bases-new-with-template-for-new-button/102639) |
| 27 | More Bases features | Calendar view, notes that can appear in more than one group, quick column filters and manual Kanban card order. | [Forum](https://forum.obsidian.md/t/base-calendar-view/104383), [Forum](https://forum.obsidian.md/t/bases-group-by-sorting-improvement-make-a-note-fall-into-multiple-groups/107097) |
| 28 | Attachment management | Clean up unused attachments (242 likes), per-note attachment folders (317) and automatic renaming. | [Forum](https://forum.obsidian.md/t/remove-unused-orphan-attachments/4856), [Forum](https://forum.obsidian.md/t/use-the-current-note-name-in-the-attachment-subfolder-name/12049) |
| 29 | Encryption and locked folders | Password-protect folders or encrypt notes on disk; 81k views. | [Forum](https://forum.obsidian.md/t/password-protect-lock-folder-encryption-at-rest/1754) |
| 30 | Export and print | PDF export with working links, a table of contents and page numbers; direct printing; HTML export; rich-text copy. | [Forum](https://forum.obsidian.md/t/pdf-export-make-links-within-same-document-functional/16384), [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1jwchcg/whats_your_biggest_frustration_with_obsidian/)[212] |

## 2. Top 20 pain points

1. **Slow mobile startup.**
   - On Android, users report 5–15 seconds; one writer saw more than 30 seconds, 18 of them spent restoring open tabs.[13]
   - More than 10 commenters in one thread say they use a separate app just to capture notes.[219]
   - On iOS, the built-in timer reports 437 ms while startup actually takes about 2 seconds.[18]
2. **The mobile app feels like a desktop port.**
   - Navigation is confusing: two "Search" bars, and a "+" button that opens the switcher rather than creating a note.[218]
   - About 15 commenters in one thread call it awkward.[106]
   - On iPad, the editing toolbar disappears with a floating or external keyboard.[303]
3. **Obsidian Sync can corrupt notes.**
   - It duplicates sections of notes at random, often after syncing to an iPhone; one user logged 11 incidents.[222]
   - Other bug reports cover the iPhone overwriting newer data ([Forum](https://forum.obsidian.md/t/obsidian-sync-on-iphone-overwrites-newer-data-causing-data-loss/85214)) and deleted files coming back ([Forum](https://forum.obsidian.md/t/obsidian-sync-repeatedly-restoring-deleted-files/81711)).
4. **Third-party sync is fragile.**
   - The `.obsidian` settings folder keeps rewriting its files, which causes endless conflicts when you sync it yourself.[115]
   - iCloud produces "note 2.md" duplicates and "vault not detected" errors.[190][192]
5. **Sync price and limits.**
   - Price was the most common gripe in one thread, raised by about 15 commenters.[103]
   - They also object to per-file size caps, vault limits and every collaborator needing a subscription.
6. **Large vaults and memory use.**
   - Renaming or moving a folder with thousands of notes freezes the app for minutes and forces a full re-upload through Sync.[223][454]
   - A 10k-note import from Notion became "nearly unusable".[3]
   - About 500 MB of RAM for a notes app is a common Linux complaint.[257]
7. **The graph view doesn't scale and does little.**
   - At 130k notes it freezes on one CPU core even on a high-end PC; a forum regular says it isn't practical above about 25k files.[6]
   - Users call it a "tech demo" that did "absolutely NOTHING" for organisation.[136][115]
8. **Poor search.**
   - No sort by relevance, exact-match behaviour, and the least relevant hits first.[136]
   - About 10 commenters complain about operator syntax and missing OCR or PDF text search.[106]
   - One user got more than 150 undifferentiated results for "Linux add disk".[44]
9. **Live Preview jumps around.**
   - Clicking a line reveals its syntax and shifts the text; spacing differs from Reading mode.[245]
   - Long pages re-render and jump while you edit.[248]
   - Code blocks inside lists are the most-liked editor bug, with 502 likes ([Forum](https://forum.obsidian.md/t/live-preview-better-support-of-code-blocks-in-lists/31352)).
10. **Table editing.**
    - The 1.5 table editor hid the raw Markdown, broke Vim keys and the Advanced Tables plugin, and can't be turned off.[237]
    - Tables still shift around, can't hold lists, and lose content when pasted.[250][106]
11. **Properties panel.**
    - It clutters Reading mode and pushes content down.[228]
    - Nested properties aren't supported, and dates ignore the system format on Windows (marked "wontfix") ([Forum](https://forum.obsidian.md/t/properties-date-format-not-following-system-settings-on-windows-10/69327)).
12. **Plugin security.**
    - Plugins run with full access to files, network and shell, which Obsidian says it "cannot reliably restrict".[323]
    - Security researchers found code-execution holes in popular plugins such as Tasks and Excalidraw that could be triggered by opening a malicious `.md` file.[132][322]
    - Elastic documented attackers tricking users into enabling a Shell Commands plugin to install a remote-access trojan.[68]
13. **Plugins break or get abandoned.**
    - One user had 40+ "essential" plugins; an update turned "a 30-second note into a 20-minute debugging session".[113]
    - Dataview's original author hasn't committed since June 2024.[277]
    - One review estimates only about 1,000 of 2,500+ plugins are actively maintained.[325]
14. **Canvas feels unfinished.**
    - Embedded canvases show blurry shapes instead of text, card links don't count as backlinks, and there are no hotkeys, auto-layout, drawing or handwriting.[79]
    - Boards with many images lag when you zoom (there is a plugin to fix it).[75]
15. **PDF handling.**
    - There is no annotation.[351]
    - A rendered 122-page PDF makes typing in the same note lag badly.[294]
    - High-resolution PDFs render blurry.[292]
16. **Multiple windows and vaults.**
    - 1.15.1 stopped restoring pop-out windows on startup.[84]
    - Closing pop-outs is slow.[82]
    - Each vault forces its own window, with no search across vaults.[312]
17. **Onboarding and settings.**
    - New users face an empty vault, cryptic icons and jargon (vault, frontmatter, Dataview).[325]
    - XDA describes getting started as intimidating.[343]
    - Settings had no search until 1.13 in July 2026, and plugin settings are still scattered.[268][269]
18. **Bases are confusing to start with.**
    - Users can't tell what a Base is, every row must be its own Markdown file, CSV and JSON aren't supported, and larger datasets are a worry.[139]
    - Views reset when you switch to them, and card previews crash on mobile.[101][213]
19. **Images and attachments.**
    - Users can't crop, resize easily or place images beside text; pasted files pile up in one shared folder.
    - Attachments can't carry properties; one user left over image handling.[212]
20. **Getting content out.**
    - PDF export loses styling, list nesting and page numbers, and there's no direct print.[103]
    - Wikilinks and plugin query blocks don't work outside Obsidian, which some see as lock-in.[115]

## 3. Plugins people call essential

| Plugin | What it does | Built-in status | Sources |
|---|---|---|---|
| Dataview / Datacore | Query notes and metadata into live tables and lists | Bases covers part of this; Dataview is "stable but frozen" | [dsebastien](https://www.dsebastien.net/the-complete-guide-to-dataview-in-obsidian/)[277], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1mdxngw/if_you_could_choose_which_3_plugins_would_you/)[152] |
| Templater | Templates with scripting, variables and per-folder templates | Core templates are basic | [PracticalPKM](https://practicalpkm.com/my-essential-obsidian-plugins/)[147], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1ej09kf/which_community_plugins_should_be_natively/)[151] |
| Tasks | Due dates, recurring tasks, priorities and task queries | No native equivalent | [PracticalPKM](https://practicalpkm.com/my-essential-obsidian-plugins/)[147], [Obsidian Rocks](https://obsidian.rocks/fixing-slow-startup-on-obsidian-mobile/)[13] |
| Omnisearch | Fuzzy search ranked by relevance, including PDFs and OCR | Core search has neither | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1mdxngw/if_you_could_choose_which_3_plugins_would_you/)[152], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1msf4oy/little_things_that_bother_you_about_obsidian/)[105] |
| Calendar + Periodic Notes | Sidebar calendar plus weekly, monthly and quarterly notes | Core has daily notes only | [PracticalPKM](https://practicalpkm.com/my-essential-obsidian-plugins/)[147], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1i0orrr/whats_the_1_feature_you_want_to_see_on_obsidian/)[217] |
| QuickAdd | Capture macros and quick entry from anywhere | Mobile quick capture is on the roadmap | [PracticalPKM](https://practicalpkm.com/my-essential-obsidian-plugins/)[147] |
| Excalidraw | Drawing and diagram whiteboard | Users call it "disconnected" from the rest of the app | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1xmhl5z/what_features_are_you_hoping_get_implemented/)[214] |
| Kanban | Kanban boards stored in Markdown | Bases has added a Kanban view | [dsebastien](https://www.dsebastien.net/2022-10-19-the-must-have-obsidian-plugins/)[142] |
| Tag Wrangler | Rename and merge tags across the vault | Request has 813 likes | [Forum](https://forum.obsidian.md/t/tag-mass-action-add-rename-and-delete-a-tag-in-multiple-files-tag-wrangler/567) |
| Advanced Tables | Keyboard-driven table editing and formatting | Partly broken by the 1.5 table editor | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1abjak8/advanced_tables_no_longer_working_as_it_used_to/)[239] |
| Custom Sort / Folder Notes | Manual file order; a note attached to each folder | Top-voted requests | [Forum](https://forum.obsidian.md/t/new-plugin-obsidian-custom-sort/42706)[439], [Forum](https://forum.obsidian.md/t/have-each-folder-be-automatically-associated-with-a-note-like-the-folder-notes-plugin/108760)[181] |
| Homepage + Commander | Start page or dashboard; custom toolbar buttons | Beginners ask for a native home screen | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1mdxngw/if_you_could_choose_which_3_plugins_would_you/)[152], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1hjdwqq/my_critique_of_the_app_as_an_obsidian_beginner/)[218] |
| Linter | Automatic formatting and frontmatter clean-up | — | [dsebastien](https://www.dsebastien.net/2022-10-19-the-must-have-obsidian-plugins/)[142] |
| Janitor and similar | Find and remove unused attachments | Request has 242 likes | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1ej09kf/which_community_plugins_should_be_natively/)[151] |
| Smart Connections / Copilot | Semantic search, related notes and chat with your vault | No built-in AI | [dsebastien](https://www.dsebastien.net/2022-10-19-the-must-have-obsidian-plugins/)[142], [Unabyss](https://unabyss.com/blog/best-ai-plugins-for-obsidian)[412] |
| Git / Remotely Save / LiveSync | Version history and free or self-hosted sync | Alternatives to paid Sync | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1r3rhwt/the_musthave_obsidian_plugins_for_2026/)[156], [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1lex6vi/what_are_your_gripes_with_obsidian/)[103] |
| Relay | Real-time co-editing with live cursors (234k downloads) | Multiplayer is only planned | [Relay](https://community.obsidian.md/plugins/system3-relay)[162] |
| PDF++ / Annotator | PDF highlighting and annotation | PDF annotation is only planned | [UPDF](https://updf.com/annotate-pdf/obsidian-pdf-annotation/)[357], [Annotator](https://community.obsidian.md/plugins/obsidian-annotator)[354] |
| Outliner / Latex Suite | Drag-to-reorder lists; fast LaTeX entry | Users want both in core | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1xmhl5z/what_features_are_you_hoping_get_implemented/)[214] |
| Iconize / Style Settings | Folder icons; theme settings without writing CSS | — | [Reddit](https://www.reddit.com/r/ObsidianMD/comments/1i0orrr/whats_the_1_feature_you_want_to_see_on_obsidian/)[217] |

## 4. Where a new app could clearly beat Obsidian

1. **A native, instant mobile app.** Make capture available in under a second, with widgets and background sync from day one. This attacks Obsidian's most frequent complaint, and its native mobile interface and background sync are still only in progress.[219][224]
2. **Conflict-free sync with collaboration built in.** Use a merge approach that cannot duplicate or lose text (for example, CRDTs), make it free or self-hostable, and add live cursors and sharing links. The Sync bug threads and the 141k-view self-hosting request show the demand ([Forum](https://forum.obsidian.md/t/obsidian-sync-incorrectly-duplicates-sections-of-files/94732), [Forum](https://forum.obsidian.md/t/obsidian-sync-self-hosted-server-on-premise/20975)).[222]
3. **A real visual editor that still saves plain Markdown.** Support editing embeds in place, drag-and-drop blocks and Notion-grade tables that store as Markdown. This covers the top three or four forum requests by likes ([Forum](https://forum.obsidian.md/t/edit-transcluded-embedded-notes-blocks-in-place-likely-requires-wyswyg-first/15339), [Forum](https://forum.obsidian.md/t/fully-visual-editor-mode-wysiwyg-wyswyg/41517)).[178]
4. **Sandboxed extensions with permissions.** Give each extension explicit network, file and shell permissions, and enforce them. HN commenters are explicitly asking for this, and Obsidian admits it can't do it today.[324][323]
5. **Ship what people currently install plugins for.** Built-in tasks with reminders, templates, periodic notes, custom sort, folder notes, bulk tag and property editing, and attachment clean-up would remove the "40 plugins" burden.[151][113]
6. **Search that actually finds things.** Combine keyword and meaning-based search, ranked by relevance, accent-insensitive, with OCR and PDF text, running locally. Obsidian has no built-in AI.[413][136]
7. **Performance at 100k+ notes.** Move and rename folders without freezing, offer a usable large graph, and avoid Electron's memory cost.[6][223]
8. **Structured data that isn't one file per row.** Support nested properties, typed links, and tables backed by CSV or JSON. These are things Bases can't do ([HN](https://news.ycombinator.com/item?id=44945532), [Forum](https://forum.obsidian.md/t/add-support-for-link-types-link-info-link-metadata/6994)).[139]
9. **First-class PDFs and ink.** Offer annotation, handwriting and drawing on canvases and PDFs on both tablet and desktop. These are long-standing requests with up to 146k views, and Obsidian's PDF annotation is still only "planned" ([Forum](https://forum.obsidian.md/t/drawing-sketching-support-for-users-who-use-styluses-tablets-pen-pencil/3090), [Roadmap](https://obsidian.md/roadmap/)).[224]
10. **Guided onboarding and open source.** Start new users from opinionated templates instead of a blank vault, and release an open-source core. The 1.9k-like "Open Sourcing of Obsidian" thread and privacy-minded users show the appetite ([Forum](https://forum.obsidian.md/t/open-sourcing-of-obsidian/1515), [Reddit](https://www.reddit.com/r/privacy/comments/1rpylsf/do_you_guys_trust_obsidian_should_i_move_to_a/)).[401]

**Limits of the evidence:**
- X/Twitter contributed little that I could use; searches mostly returned unrelated posts (the game studio Obsidian Entertainment) or venting with no specifics.[220]
- Reddit counts are rough tallies of commenters per thread, not vote totals.
- Some forum requests may have been partly addressed in recent releases; for example, Bases now has a Kanban view.
