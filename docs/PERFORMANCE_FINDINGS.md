# Performance findings

Measured 2026-12-03 and 2026-12-04 on an Apple M5 (10 cores, 24 GB, macOS 26.6), Electron 45.6, on synthetic vaults only. Measurements are of a build of the source tree as it stood at 2026-12-03 23:33. Other agents kept editing the source while I measured; file and line references are to the working tree at 2026-12-04 01:45, and where a later change affects a finding (the graph layout, graph picking) the text says so.

Tessera finishes opening a 10,000-note vault about 11 times sooner than Obsidian (measured as the time until the process tree's CPU goes quiet), and after a few minutes it uses about as much memory as Obsidian, though not in every run. Launched the same way on the same synthetic vault with a fresh profile and no debugger, Tessera's process tree goes quiet 2.35 s after launch and Obsidian's after 26.8 s (5 runs each), and Tessera spends 5.5 s of CPU against Obsidian's 37 s. Both apps sit near zero CPU at idle.

Memory depends on when it is read. 15 s after the tree goes quiet, Tessera's summed physical footprint is 697 MB and Obsidian's is 387 MB (5 runs each), most of the gap being garbage from indexing in Tessera's renderer (481 MB against 263 MB). Tessera collects it within the next minute: in 2 longer runs per app, Tessera was at 334 MB and 487 MB five minutes after settling, and Obsidian at 358 MB and 345 MB. So in one Tessera run memory ended slightly below Obsidian's and in the other about 140 MB above it; two runs are too few to say which is typical. The earlier "1.09 GB" figure came from summing Electron's `workingSetSize` right after indexing; that method still gives 1,019 MB, but it counts shared framework pages once per process and includes the indexing garbage. Of the live memory, the metadata cache is the largest piece (69 MB of the renderer's 80 MB JS heap), followed by a full copy of every note's text in the search worker (33 MB, 75 MB after the first tag search) and 85 MB of unexplained growth in the main process.

Startup, typing and the graph's rendering are in good shape. The first note is on screen 378 ms after process launch, the metadata index is ready at 1.3 s cold and 0.9 s warm, typing in a normal note costs 9 ms per key, and the graph renders at the display's 120 Hz with 37,000 nodes. In the measured build the graph's layout was slow to settle (4.1 s for 3,000 nodes, 12.9 s for 37,000); a rewrite already in the working tree settles 8 to 30 times sooner in a Node benchmark. Obsidian with its graph open was still using one to one and a half cores after 2 minutes and held 1.76 GB. Two defects are cheap to fix: indexing takes 39 s instead of 1.3 s when the window is hidden during startup, and typing into a 10,000-line paragraph costs 100 ms per key because Lezer re-parses the whole paragraph.

## How the numbers were taken

Every Tessera number comes from a separate benchmark build (`scripts/perf/build_perf_app.mjs`) of the source tree as it stood at 2026-12-03 23:33 CET, launched from `node_modules/electron` with a fresh `--user-data-dir`. The build lives outside the repo; `dist/` and `dist-electron/` were not touched. A small main-process shim (`scripts/perf/perf_main_shim.cjs`) loads the unchanged main bundle and adds three things: it keeps the owner's `tessera://` handler untouched, it shows windows without taking focus, and when a scenario is given it drives the window over Electron's built-in CDP client (`webContents.debugger`). Before the app page loads, the shim navigates to `about:blank` once so a page observer can be registered; startup times below are measured from process spawn and include that step (about 2 ms).

- Cold means a fresh profile: empty IndexedDB, no V8 code cache. The OS file cache could not be purged without root, so the vault files were probably cached in RAM in every run.
- Warm means a second launch on the same profile and vault.
- Memory is the macOS physical footprint (`footprint -p`, the Activity Monitor "Memory" column) per process, summed, at idle after `HeapProfiler.collectGarbage` in the page and in every worker. JS heap sizes come from `Runtime.getHeapUsage` per target. Electron's `workingSetSize` is reported only to reproduce the old figure; on macOS it counts shared framework pages in every process.
- Keystroke latency is measured in the page: `event.timeStamp` at keydown, then the time when a message-channel task runs after the next animation frame. That is the main-thread cost to produce the frame; display latency comes on top. The Event Timing API's keydown `duration` (rounded to 8 ms, includes presentation) is listed beside it.
- The machine was not quiet: other agents were building and testing. Each launch waited until the 1-minute load average was at most 6 (at most 3 minutes) and records the load. Runs with a hidden window are excluded from medians and called out. Ranges are min to max.
- Interactive scenarios (typing, graph, vault operations) ran with `--disable-backgrounding-occluded-windows` and App Nap suppressed, so frames are produced even when the owner's windows cover the benchmark window. Idle and startup runs did not use those switches.

The synthetic vault is `scripts/synthetic_vault_lib.mjs` (seed 1) plus fixtures from `scripts/perf/make_perf_vault.mjs`: 10,000 generated notes (30.9 MiB, about 2.6 to 3.5 KB each, 85% with frontmatter, tags, tasks, code blocks, 127,700 links and embeds), a "Hub target" note linked from 500 notes, a 10,000-line note with ordinary structure, and one note that is a single 10,000-line paragraph (0.96 MB). The graph of the 10,000-note vault has 15,252 nodes (including unresolved link targets) and 117,165 links.

## Tessera versus Obsidian

Black-box method for both apps (`scripts/perf/blackbox_app_bench.mjs`): copy the 10,000-note vault, launch the app with a fresh `--user-data-dir` and the vault opened at startup (Tessera through `TESSERA_TEST_VAULT`, Obsidian through a pre-written `obsidian.json` in the temp profile), and observe the process tree only with `ps`, `footprint` and `top`. No debugger, no DevTools, no forced GC and no UI input in either app; the Tessera build ran with the passive shim, which attaches nothing. Settle is the first moment after which the tree's CPU stays under 10% of one core for 3 s, counted from launch. Footprint is summed over the tree 15 s after settle; idle CPU and wakeups are the mean of 30 one-second `top` samples after that. 5 runs each, the Tessera series first and then the Obsidian series, never two apps at once; medians with min to max. Load averages at launch were 3.3 to 6.0.

| Metric (10,000 notes, cold profile) | Tessera | Obsidian (installed app, version not recorded) | Like-for-like? |
| --- | --- | --- | --- |
| Launch to CPU settled | 2.35 s (2.02 to 2.41) | 26.8 s (23.1 to 36.5) | Same method and vault; each app builds its own index, so the work differs |
| CPU time, launch to settled, all processes | 5.5 s (5.2 to 5.7) | 37.3 s (33.7 to 52.1) | Yes |
| Peak RSS sum while opening | 1,024 MB (1,008 to 1,035) | 998 MB (865 to 1,086) | Roughly: RSS double-counts shared pages in both |
| Physical footprint, total, 15 s after settle | 697 MB (684 to 706) | 387 MB (381 to 456) | Yes |
| of which renderer | 481 MB (466 to 490) | 263 MB (259 to 326) | Yes |
| of which main process | 140 MB (136 to 142) | 74 MB (69 to 78) | Yes |
| of which GPU process | 69 MB | 42 MB | Yes |
| Footprint 60 s after settle (2 runs each, longer series) | 343 MB, 491 MB | 368 MB, 372 MB | Yes, but only 2 runs |
| Footprint 300 s after settle (same 2 runs) | 334 MB, 487 MB | 358 MB, 345 MB | Yes, but only 2 runs |
| Idle CPU, tree | 0.06% (0.01 to 1.02) | 0.06% (0.04 to 0.07) | Yes |
| Idle wakeups per s, tree | 37 (25 to 64) | 10 (0.7 to 50) | Yes, but noisy for both |
| Tessera footprint after a forced GC (scenario runs, not black box) | 469 MB (456 to 691) | not measurable without a debugger | No: Obsidian was not GC'd |

Not compared: first note on screen, typing latency, search, vault operations and the graph's frame rate in Obsidian, because each needs a debugger, DevTools or UI automation, which the brief rules out for Obsidian.

Obsidian with its graph open, 3 runs: I pre-wrote the vault's `.obsidian/workspace.json` with a single graph tab, and Obsidian kept it (the file still named the graph view when the app was stopped). The tree never settled within the 120 s limit: 135 s or more after launch it was still using 99% to 170% of one core (`top`), and its footprint was 1,759 MB (1,701 to 2,903), of which the renderer was 1,121 MB (1,106 to 2,158) and the GPU process 569 MB (533 to 686). The third run is disturbed: the load gate gave up waiting and launched at a load average of 14.5. I could not tell whether the graph was still animating or what else the CPU went to, because that needs DevTools. The closest Tessera number is not like-for-like: in the graph scenario (debugger attached, forced GC, old layout engine) the 10,000-note tree was 644 MB after the layout settled at 5.4 s and the scenario had panned and zoomed.

Memory is the only measured area where Tessera does not clearly beat Obsidian; opportunities 4, 5, 6 and 9 below address it.

## Tessera profile

### Startup (10,000 notes)

Times from process spawn, median of 4 cold runs (the fifth had a hidden window and is excluded) and 5 warm runs.

| Stage | Cold | Warm |
| --- | --- | --- |
| Main-process JS starts (shim loaded) | 82 ms (76 to 115) | 91 ms (73 to 125) |
| `app.whenReady` | 111 ms (105 to 162) | 125 ms (102 to 182) |
| `BrowserWindow` created | 173 ms (161 to 242) | 187 ms (152 to 256) |
| App page navigation starts | 196 ms (187 to 276) | 212 ms (175 to 288) |
| `main.tsx` starts executing | 239 ms (232 to 323) | 262 ms (218 to 351) |
| First paint (empty themed page) | 247 ms (228 to 349) | 269 ms (224 to 353) |
| Vault file list received (`tessera:vault-listed`) | 316 ms (304 to 423) | 336 ms (296 to 448) |
| Shell and file explorer in the DOM | 329 ms (316 to 436) | 349 ms (308 to 466) |
| First contentful paint | 367 ms (356 to 477) | 377 ms (332 to 493) |
| First note rendered (`.cm-line` present) | 378 ms (362 to 484) | 391 ms (351 to 533) |
| Largest contentful paint | 409 ms (388 to 641) | 421 ms (380 to 569) |
| Metadata index ready | 1,329 ms (1,266 to 1,436) | 912 ms (846 to 1,125) |
| Index ready with the window hidden at launch (3 runs) | 39,217 ms (38,833 to 41,480) | not measured |

The main process accounts for about 196 ms (Electron and Chromium start, then window creation); the renderer accounts for the next 180 ms. Inside the renderer, the largest single step on the critical path is the vault listing: `settings` to `vault-listed` takes 77 ms (median), which is the `fs:list-all` IPC round trip for 10,000 entries (`electron/fsOps.ts:70`, a `realpath` and `stat` per entry at concurrency 64). First contentful paint waits for the shell, and the shell does not mount until `settings.load()` and `vault.load()` have finished (`src/bootstrap.ts:81` and `:108`, `onShell` at `:181`). So what blocks first paint is the settings read plus the full vault listing; the first frame before that shows only the background color.

Script cost is small. Before the first note, the renderer fetches 1.57 MB of JS and CSS: the entry chunk (335 KB), the editor chunk `index-*.js` (937 KB: CodeMirror view 490 KB of source, markdown-it 168 KB, Lezer parsers including `@lezer/javascript` 79 KB, autocomplete, search), `frontmatter` with the YAML library (99 KB), DOMPurify (32 KB) and 87 KB of CSS. V8 compiles them on background threads (streaming compile: 0 ms of main-thread compile in the trace; 16 to 24 ms of background compile for the editor chunk), and module evaluation costs 31 to 38 ms of main-thread time. A second wave of 12 feature chunks (backlinks, bookmarks, mentions, recovery, plugins) loads after the index, 730 to 1,020 ms after navigation. The longest main-thread task before the first note was 37 ms. Another agent is splitting the entry chunk while this was measured, so chunk names and sizes will change.

### Memory

Physical footprint at idle after GC, 10,000 notes, after one search (which loads the search index), cold median of 4 runs and warm median of 5:

| Process | Cold | Warm | 2,000 notes (warm, 3 runs) | 40 notes (warm, 3 runs) |
| --- | --- | --- | --- | --- |
| Main (Browser) | 150 MB | 136 MB | 78 MB | 54 MB |
| Renderer | 244 MB | 234 MB | 104 MB | 67 MB |
| GPU | 68 MB | 67 MB | 65 MB | 55 MB |
| Network service | 7 MB | 7 MB | 7 MB | 7 MB |
| Total | 469 MB (456 to 691) | 443 MB (436 to 552) | 254 MB | 183 MB |
| Renderer JS heap | 80.3 MB | 80.9 MB | 23.3 MB | 9.6 MB |
| Search worker JS heap | 74.5 MB | 74.5 MB | 18.0 MB | 3.8 MB |
| Indexer worker JS heap | 0.9 MB | 0.4 MB | 0.4 MB | 0.4 MB |
| Main process JS heap (no forced GC) | 43.9 MB | 20.4 MB | 16.5 MB | 11.3 MB |

The old method reproduces the old figure: summed `workingSetSize` right after indexing, without GC, is 1,019 MB cold (1,003 to 1,021) with the renderer at 600 MB, against the earlier 1.09 GB and 665 MB. The footprint at that same moment is 837 MB; garbage left by indexing accounts for most of the difference between 837 MB and 469 MB, and double-counted shared pages account for the rest of the gap to 1,019 MB.

Fixed cost is about 180 MB (40 notes); each additional note costs about 26 KB of footprint (10,000 notes: 443 MB). Workers are threads inside the renderer process, so their heaps are part of the renderer's footprint.

Where the renderer's 80 MB JS heap goes (heap snapshot at idle, retained sizes computed as "freed if this object were dropped", `scripts/perf/heap_snapshot_summary.mjs`):

| Retainer | Retained |
| --- | --- |
| Metadata cache, total (`src/core/metadata/index.ts:250`, the `caches` map at `:261`) | 69.1 MB |
| of which `caches` (one `FileCache` per note) | 50.0 MB |
| of which `fileProps` | 3.6 MB |
| of which `backIndex`, `resolvedLinks`, `keySources`, `sourceKeys` | 2.6, 2.6, 2.4, 2.1 MB |
| of which `tagFiles`, `targets`, `fileTags`, other maps | 1.3, 1.2, 0.8, 1.9 MB |
| Vault file list (`vault.entries`, `lowerIndex`) | 2.8 MB |
| Workspace, commands, settings, open editor, UI | under 0.1 MB each |

The 10,000 `FileCache` objects hold 127,700 link records, 156,450 section records, 79,140 tags, 54,998 tasks (each with its line text) and 27,080 headings, each with a `{ start, end, line }` position object. Serialized, a note's cache averages 8,000 characters for a 3 KB note. Dropping the metadata cache in a live app (ablation, `scripts/perf/scenarios/heap_attribution.cjs`) cut the renderer JS heap from 80.3 MB to 11.9 MB and the renderer footprint from 187 MB to 113 MB (one run).

The search worker's 34.5 MB heap is 32.6 MB of strings: the full text of every note (`src/core/search/core.ts`). The first query that needs structure (`tag:`, properties, sections) parses every note again inside the worker with `parseMarkdown` and keeps the result (`core.ts:912` to `:916`), which takes that heap from 34 MB to 74.5 MB and makes that first query take 301 ms. That second parse duplicates what the indexer worker already produced.

Not found: no note text copies in the renderer heap (the largest renderer strings are parser tables of about 30 KB), no retained CodeMirror documents for closed tabs, and no large DOM (1,230 nodes, 374 listeners). The indexer worker holds nothing between batches (0.4 to 0.9 MB). IndexedDB is persisted to disk and not held in memory; `loadPersisted` builds a transient map of all 10,000 entries on warm start (`index.ts:406`), which is garbage after restore.

The main process grows with vault size (54 MB at 40 notes, 136 to 150 MB at 10,000) though its JS heap is only 18 to 44 MB. I did not take a main-process heap snapshot, so this is unattributed. The likely sources are buffers left from reading 31 MB of note text through `fs:read-text-many` twice per launch (once for the metadata index on a cold start, once for the search index on every start, `src/core/search/index.ts:150`) and the watcher's second full `listAll` and its `seen` set (`electron/watcher.ts:20`).

### Editing

Keystroke to next frame, 60 keys per case, 5 runs (median of run medians, then the range of run medians; p95 and max over all runs):

| Case | Median | p95 | Max | Event Timing keydown duration (median) |
| --- | --- | --- | --- | --- |
| Typical note (2.8 KB, 50 lines) | 8.8 ms (7.4 to 9.2) | 12.5 ms | 17.0 ms | 24 ms |
| 10,000-line note (328 KB) | 10.3 ms (8.9 to 12.2) | 16.0 ms | 17.8 ms | 24 ms |
| Single 10,000-line paragraph (959 KB) | 100.9 ms (99.7 to 101.1) | 103.1 ms | 109.9 ms | 112 ms |
| Typical note while a cold index runs (13 to 20 keys before index ready, 5 runs) | 9.8 ms (8.6 to 10.4) | 24.9 ms | 24.9 ms | not split |

A CPU profile of 20 keys in the long paragraph (`scripts/perf/scenarios/profile_typing.cjs`) spent 3,272 ms of 3,618 ms busy in `@codemirror/language`'s parse work, almost all in `@lezer/markdown` (`parseInline` 926 ms self, `finishLeaf` 705 ms, `parse` 521 ms). That is about 165 ms of CPU per key, half of it synchronous inside the transaction (`applyTransaction` 1,456 ms). Lezer's Markdown parser reuses work only at block boundaries, so every edit re-parses the inline content of the whole 10,000-line paragraph. The earlier figure of 55 ms per key for this case has roughly doubled. Word counting (`src/editor/view/MarkdownView.tsx:140` to `:152`) is debounced by 250 ms and did not show up in the profile.

### Search

10,000 notes, queries issued right after the index is ready, 5 runs (cold and warm agree within 10%; cold figures):

| Query | First | Steady state |
| --- | --- | --- |
| `lorem` (matches every note) | 44.5 ms (38.8 to 48.0) | 32.3 ms (31.9 to 37.1) |
| rare word | 6.5 ms | 6.1 ms (5.4 to 6.3) |
| `"dolor sit"` | 22.6 ms | 21.6 ms (20.8 to 22.2) |
| `tag:#project` | 300.7 ms (293.3 to 308.9) | 9.6 ms |

The earlier 439 ms first-query figure did not reproduce for plain text; the first structured query (300 ms) is the slow one now. Steady-state cost is a linear scan that lowercases each note's text inside every query (`core.ts:268`), so it scales with vault bytes: 32 ms for 31 MB. Index memory is the search worker heap above (34.5 MB before a structured query, 74.5 MB after).

### Vault operations

10,000-note vault with 5,000 notes in one folder, 5 runs:

| Operation | Duration | Worst frame gap | Typing during it (median / max) |
| --- | --- | --- | --- |
| Rename a note with 500 backlinks (500 files rewritten) | 162 ms (153 to 223) | 10 ms | 9.3 ms / 15 ms |
| Move a 5,000-note folder (753 files rewritten) | 487 ms (484 to 537), then indexing catches up | 108 ms (100 to 150), 3 gaps over 50 ms per run | 9.4 ms / 119 ms (114 to 159) |
| External change to 1,000 notes, until all are re-indexed | 2,172 ms (2,149 to 2,234) | 17 ms | 8.8 ms / 14 ms |

Input stays responsive during a rename and an external change. During a folder move, three frames per run take 100 to 150 ms, so a keystroke can wait up to 159 ms. I did not profile which handler runs in those frames; the candidates are the 5,000 synchronous `rename` events reaching the metadata cache, search, file explorer and any open graph.

### Graph view

Global graph with default filters, real GPU (WebGL renderer string "ANGLE (Apple, ANGLE Metal Renderer: Apple M5)", renderer `webgl2`, layout in a worker), canvas 1,368 by 1,420 device pixels:

| Vault | Nodes / links | First frame | Layout settled | FPS during layout | Pan / zoom FPS (worst gap) | Main-thread frame cost (zoom, mean / max) | Footprint before → after interaction | Runs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2,000 notes | 3,076 / 23,877 | 75 ms (44 to 281) | 4,097 ms (4,067 to 4,559) | 120 | 120 / 120 (9.4 ms) | 0.5 / 2.1 ms | 262 → 463 MB | 5 |
| 10,000 notes | 15,252 / 117,165 | 67 ms (62 to 89) | 5,354 ms (5,343 to 6,132) | 120 | 120 / 120 (9.4 ms; one 50 ms gap in 5 runs) | 1.9 / 5.0 ms | 422 → 644 MB | 5 |
| 25,000 notes | 37,297 / 292,368 | 111 ms | 12,930 ms | 120 | 120 / 120 (9.4 ms) | 2.0 / 12.9 ms | 731 → 872 MB | 1 |

Hover with hit testing on every pointer move also held 120 FPS at 37,297 nodes. Opening the graph and interacting with it grew the GPU process from 72 MB to 227 MB at 2,000 notes, 73 to 278 MB at 10,000 and 181 to 379 MB at 25,000; the renderer grew 22 to 59 MB and the layout worker heap is 2.5, 10.8 and 26.5 MB.

The renderer was not the limit in the measured build. Positions live in a float texture updated with `texSubImage2D`, links and nodes are each drawn with one instanced draw call, and pan and zoom only change uniforms. Labels are a Canvas 2D overlay with a cap per frame and a grid for overlap culling. Positions came from the worker as a transferred `Float32Array` once per tick, so there was no copy beyond one allocation per tick. Hit testing was a linear scan over nodes and hover highlighting scanned every link; both held 120 FPS at 37,000 nodes and 292,000 links. In the current working tree the same design remains (`src/features/graph/render/webgl.ts:392` for the texture upload, `:441` to `:460` for the draws), the label cap is 320 (`render/labels.ts:3`), position buffers are recycled between worker and view, and picking uses a spatial grid (`src/features/graph/spatial.ts`, `controller.ts:570`).

The layout was the limit in the build I measured in the app (2026-12-03 23:33). That build used d3-force with a Barnes-Hut many-body force and ran one tick per `setTimeout(16 ms)` once a graph had 2,000 nodes or more. While I was measuring, another agent replaced it in the working tree (`src/features/graph/sim.ts` and `layoutCore.ts`, 2026-12-04 01:05): a typed-array force simulation, ticks run back to back in 10 ms batches with a position post every 15 ms, a stop rule that ends the layout once nodes move less than 0.012 px per tick for 8 ticks, and a per-vault layout cache. I benchmarked both in plain Node (`scripts/perf/graph_layout_bench.mjs`, random graphs with about 4.5 links per node). The old engine has one run under a load of 11; the new one has 5 runs under loads of 4.2 to 7.0:

| Nodes | Old: ms per tick | Old: ticks | Old: settle, back to back / as paced | New: ms per tick | New: ticks | New: settle, back to back / as paced |
| --- | --- | --- | --- | --- | --- | --- |
| 2,000 | 3.66 | 227 | 870 / 3,927 ms | 0.82 (0.80 to 0.83) | 135 | 122 (118 to 143) / 120 (114 to 137) ms |
| 10,000 | 17.6 (charge force 17.1) | 151 | 2,696 / 2,955 ms | 4.28 (4.06 to 6.21) | 89 | 407 (362 to 566) / 413 (364 to 696) ms |
| 25,000 | 53 | 151 | 8,202 / 8,743 ms | 12.35 (10.97 to 14.06) | 89 | 1,134 (1,064 to 1,451) / 1,099 (979 to 1,198) ms |

The new engine is 4 to 4.5 times cheaper per tick and stops after fewer ticks, so a 2,000-node layout settles about 30 times sooner and a 25,000-node layout about 8 times sooner. The old engine's two problems were pacing (at 2,000 nodes, 0.9 s of computation took 3.9 s) and the many-body force (95% of each 17.6 ms tick at 10,000 nodes). The in-app graph numbers in the table above are for the old engine. I rebuilt the working tree at 2026-12-04 02:10 and ran the graph scenario once on the 10,000-note vault; that run is disturbed (the load gate gave up at a load average of 14.4) and the graph is different (10,001 nodes and 111,681 links, so unresolved link targets are no longer shown by default). The layout settled 1,330 ms after opening (old build: 5,354 ms), the first frame took 318 ms (old: 67 ms), frame rate was 113 FPS during layout with one gap of 42 ms and 120 FPS while panning and zooming, and the tree's footprint went from 439 MB to 653 MB, with the GPU process from 71 MB to 268 MB. The new stop rule settles earlier, so part of the gain comes from doing fewer ticks; whether the layouts look as good is not something this benchmark checks.

The graph is also rebuilt from scratch whenever the metadata cache emits `resolved`, which happens after every edit batch (`src/features/graph/GraphView.tsx:189` and `:192` in the current tree, 400 ms debounce): a full `buildGraph` on the main thread, a new 15,000-string `ids` array cloned to the worker, and a reheat.

### Idle cost

10,000-note vault, one note open, 20 s after the index is ready, 30 s window, 5 runs, window visible but not focused, CDP debugger attached:

| Process | CPU time per 30 s | Idle wakeups per s (`top`) | Energy impact (`top`) |
| --- | --- | --- | --- |
| Renderer | 0.395 s (0.302 to 0.435) | 4 (0 to 34) | 0.67 |
| Main | 0.057 s | 4.6 | 0.07 |
| GPU | 0.001 s | 3.8 | 0 |
| Total | 0.463 s (0.349 to 0.500), 1.5% of one core | 14 (1 to 56) | |

A 30 s trace of an idle renderer showed 6 timer firings, all from one interval: the 5 s poll of `.tessera/keybindings.json` (`src/core/keybindings/file.ts:197`), which does a `stat` over IPC. The outline pane, when open, samples the editor every 300 ms with a forced layout (`src/features/panes/outline/OutlinePane.tsx:61`); it was closed in these runs. The attached debugger probably accounts for part of the renderer's 0.4 s; the black-box runs without a debugger (below) give 0.06% of one core for the whole tree (0.01 to 1.02, 5 runs) with 37 wakeups per second.

## Optimization opportunities, ranked by gain per effort

Expected gains are estimates derived from the measurements cited; apart from one disturbed graph run (opportunity 2), I measured no changed build. Effort: S is under a day, M is a few days, L is a week or more.

### 1. Index at full speed when the window is hidden

Evidence: with the window hidden during a cold start, the index took 39.2 s (38.8 to 41.5, 3 runs) against 1.33 s visible. `yieldAfterSlice` yields with `setTimeout(0)` between slices (`src/core/metadata/index.ts:24` to `:28`), and Chromium throttles timers in hidden pages to about one per second. Change: yield with a `MessageChannel` post or `scheduler.postTask`/`scheduler.yield`, which are not throttled; the same applies to any other timer-paced background loop. Expected gain: index ready in about 1.3 s whether the window is visible or not (about 30 times faster when the app starts minimized, behind a full-screen app or on another Space). Risk: low; the slice size still bounds main-thread blocking. Effort: S.

### 2. Finish and verify the graph layout rewrite

Evidence: the old engine settled the app's 3,076-node graph in 4.1 s and its 37,297-node graph in 12.9 s; in Node the new typed-array engine in the working tree settles 2,000 nodes in 0.12 s (old: 3.9 s) and 25,000 in 1.1 s (old: 8.7 s). Change: land the rewrite, then measure it in the app with `scripts/perf/scenarios/graph_view.cjs` (the scenario reads `getStats()` from the controller, which may need updating) and check that the earlier stop rule still gives readable layouts. Expected gain: one disturbed in-app run of the working tree already settles the 10,000-note graph in 1.33 s against 5.35 s; check why its first frame now takes 318 ms against 67 ms before. Risk: low for speed, medium for layout quality. Effort: S, since the work is already written.

### 3. Stop re-parsing a long paragraph on every key

Evidence: 100.9 ms per key in a 10,000-line paragraph; 90% of CPU is `@lezer/markdown` inline parsing, which cannot reuse work inside one block. Change: add a `@lezer/markdown` extension that skips inline parsing for a paragraph above a size threshold (for example 50 KB), or splits such a paragraph into smaller leaf blocks for parsing, so an edit re-parses one piece; the editor can then highlight inline syntax in the visible part only. Expected gain: typing in a giant paragraph from about 100 ms to the 9 to 10 ms of a normal note. Risk: medium; highlighting of the far part of a huge paragraph becomes lazy. Effort: M.

### 4. Shrink the metadata cache

Evidence: it retains 69 MB of the renderer's 80 MB heap at 10,000 notes, 50 MB of which is per-note `FileCache` objects; dropping it saves 74 MB of renderer footprint (ablation). Change: store sections, list items and positions as typed arrays or offsets instead of objects with `{ start, end, line }` objects; drop `task.text` and other fields the UI can recompute from the file; keep full caches only for open or recently used notes and rebuild others on demand from IndexedDB. Expected gain: 30 to 50 MB of renderer footprint at 10,000 notes (about 2.5 to 4 KB per note), plus faster GC. Risk: medium to high; `getFileCache` is synchronous in the plugin API, so cold entries need a compact form that can still answer synchronously. Effort: M to L.

### 5. Collect indexing garbage sooner and allocate less of it

Evidence: 15 s after settling, the black-box renderer holds 481 MB (5 runs); 60 s after settling it holds 208 MB in one run and 313 MB in the other, and it stays near those values for five minutes. A forced GC in the scenario runs brings the renderer to 244 MB and the tree from 837 MB to 469 MB. So indexing leaves roughly 200 to 250 MB of dead objects (an estimate; the scenario runs also include one search query) that V8 collects within a minute, and in some runs part of the footprint is not returned. Change: allocate less during indexing. Candidates are the 31 MB of note text read through `fs:read-text-many` into the renderer twice per launch (once for the metadata index, once for the search index, `src/core/search/index.ts:150`) when the workers could read it themselves, the structured clones of each batch's `FileCache` results from the indexer worker, and the transient map of all persisted entries in `loadPersisted` (`index.ts:406`). Measure with the black-box footprint at 15 s and 60 s after settle, since a forced GC hides this problem. Expected gain: a lower peak and a steadier idle footprint, closer to the 334 MB of the better run (estimate); the first minute after launch would no longer show 700 MB in Activity Monitor. Risk: low to medium. Effort: M.

### 6. Make search share the indexer's work and avoid per-query lowercasing

Evidence: the first structured query takes 301 ms and adds 40 MB to the search worker because it re-parses all notes (`src/core/search/core.ts:912`); steady text queries take 32 ms because each query lowercases 31 MB of text (`core.ts:268`); the search index re-reads all note text over IPC on every launch (`src/core/search/index.ts:150`). Change: keep a lowercased copy only (or an ASCII-folded copy with a non-ASCII fallback); feed structural fields from the metadata cache instead of re-parsing; add a trigram or token index for prefilter. Expected gain: first `tag:` query from 300 ms to under 20 ms, worker heap at 10,000 notes from 75 MB to about 35 MB, steady text query from 32 ms to under 10 ms with a token index. Risk: low to medium; Unicode case folding must match current behavior. Effort: S for sharing the parse, M for an index.

### 7. Graph: rebuild less and watch GPU memory

Evidence: every metadata `resolved` event still schedules a full rebuild 400 ms later (`src/features/graph/GraphView.tsx:189` and `:192`): `buildGraph` on the main thread, a new `ids` array of 15,000 strings cloned to the worker, and a reheat. With the graph open, the GPU process grew by 155 to 205 MB in the old build. Change: update the model incrementally for edits that change a few links, and send only changed ids to the worker; check whether the position texture and instance buffers are sized to the graph or to a fixed maximum. Expected gain: no main-thread rebuild per edit while the graph is open (unmeasured), and possibly 100 MB or more of GPU memory. Risk: medium. Effort: M.

### 8. Mount the shell before the vault listing finishes

Evidence: first contentful paint (367 ms) waits for `settings.load()` and `vault.load()` (`src/bootstrap.ts:81`, `:108`, `:181`); the listing IPC costs 77 ms at 10,000 notes and grows with the vault; the watcher lists the vault again (`electron/watcher.ts:20`). Change: paint the shell and the last open note from a cached file list, then reconcile; let the watcher reuse the first listing. Expected gain: first contentful paint 60 to 80 ms earlier at 10,000 notes (estimate), more on slower disks and bigger vaults, plus one fewer full `stat` pass. Risk: low to medium; the explorer must handle a stale list briefly. Effort: M.

### 9. Find the main process's 85 MB of vault-size growth

Evidence: main-process footprint is 54 MB at 40 notes and 136 to 150 MB at 10,000, while its JS heap is 18 to 44 MB. Obsidian's main process is 74 MB on the same vault. Change: take a main-process heap snapshot and a `vmmap` of the main process after load to find the retainer (likely IPC buffers from `fs:read-text-many` or malloc fragmentation); then read text in smaller batches or in a utility process. Expected gain: up to 80 MB (unknown until attributed). Risk: low. Effort: S to investigate.

### 10. Spread the work after a large folder move

Evidence: moving 5,000 notes causes 3 frames of 100 to 150 ms; a keystroke can wait 159 ms. Change: profile the move, then batch rename events into one update per consumer. Expected gain: no frame over 50 ms (estimate). Risk: low. Effort: S to M.

### 11. Remove idle polling

Evidence: the keybindings file is polled every 5 s over IPC (`src/core/keybindings/file.ts:197`) and the open outline pane samples the editor every 300 ms (`OutlinePane.tsx:61`). Change: watch the keybindings file with the existing vault watcher; drive the outline from editor update events. Expected gain: small (idle is already 1.5% of a core). Risk: low. Effort: S.

## Proposed performance budgets for CI

CI runners are slower and noisier than this M5, so each budget is about 1.5 to 2 times today's median, and CI should fail only after two consecutive breaches. All use the 10,000-note synthetic vault unless noted and run through `scripts/perf/` with a fixed seed.

| Metric | Today (median) | Budget |
| --- | --- | --- |
| First note rendered, cold, from spawn | 378 ms | 700 ms |
| Metadata index ready, cold | 1.33 s | 2.5 s |
| Metadata index ready, window hidden | 39.2 s | 2.5 s (fails today; see opportunity 1) |
| Total footprint 15 s after settle, no forced GC (black box) | 697 MB | 750 MB, target under 450 MB after opportunity 5 |
| Total footprint at idle after GC | 469 MB | 550 MB, then lower as opportunities 4, 5 and 6 land |
| Renderer JS heap at idle after GC | 80 MB | 95 MB |
| Search worker JS heap after a `tag:` query | 75 MB | 85 MB |
| Keystroke to next frame, typical note, p95 | 12.5 ms | 20 ms |
| Keystroke to next frame, 10,000-line paragraph, median | 101 ms | 120 ms (target 20 ms after opportunity 3) |
| Plain search query, steady state | 32 ms | 50 ms |
| First `tag:` query | 301 ms | 450 ms (target 50 ms after opportunity 6) |
| Rename with 500 backlinks | 162 ms | 300 ms |
| Worst frame gap during a 5,000-note folder move | 108 ms | 200 ms (target 50 ms) |
| Graph settle, 2,000-note vault | 4.1 s | 5 s (target 1.5 s after opportunity 2) |
| Graph frame rate during pan and zoom, 10,000-note vault | 120 FPS | at least 55 FPS |
| Idle CPU, 30 s, total | 0.46 s | 1.0 s |

Bundle size is a cheaper budget that does not need a display: the bytes of JS and CSS requested before the first note (1.57 MB today, measured by `startup_trace_summary.mjs`), with a budget of 1.6 MB that tightens as the entry split lands.

## Benchmark protocol

The scripts never run as part of `npm test` or the build; each one is started by hand. Electron launches need to run outside the agent sandbox. Run one benchmark at a time and keep the 1-minute load average under 6 (the runner waits for that and records it).

```sh
P=/tmp/tperf                                  # any directory outside the repo
node scripts/perf/build_perf_app.mjs $P/app   # separate build; does not touch dist/
node scripts/perf/make_perf_vault.mjs $P/vaults/master-10k 10000
node scripts/perf/make_perf_vault.mjs $P/vaults/master-10k-bulk 10000 --bulk 5000
node scripts/perf/make_perf_vault.mjs $P/vaults/master-2k 2000

# Startup and memory: cold then warm launch per run, 5 runs
node scripts/perf/run_startup_series.mjs --app $P/app --master $P/vaults/master-10k --work $P/startup --runs 5 --label 10k
node scripts/perf/summarize_startup_runs.mjs $P/startup/10k-cold-*.json
node scripts/perf/summarize_startup_runs.mjs $P/startup/10k-warm-*.json

# Scenarios, 5 runs each on a fresh APFS clone of the vault
node scripts/perf/run_scenario_series.mjs --app $P/app --master $P/vaults/master-10k --work $P/edit --runs 5 --label edit \
  --scenario scripts/perf/scenarios/editing_latency.cjs --foreground
node scripts/perf/run_scenario_series.mjs ... --scenario scripts/perf/scenarios/graph_view.cjs --foreground
node scripts/perf/run_scenario_series.mjs ... --master $P/vaults/master-10k-bulk --scenario scripts/perf/scenarios/vault_ops.cjs --foreground
node scripts/perf/run_scenario_series.mjs ... --scenario scripts/perf/scenarios/idle_cost.cjs
node scripts/perf/run_scenario_series.mjs ... --scenario scripts/perf/scenarios/hidden_window_index.cjs --env TESSERA_PERF_HIDDEN=1

# Attribution (single runs)
node scripts/perf/run_perf_scenario.mjs --app $P/app --vault <clone> --scenario scripts/perf/scenarios/heap_attribution.cjs \
  --env PERF_SNAPSHOT_DIR=$P/snap --out $P/heap.json
node scripts/perf/heap_snapshot_summary.mjs $P/snap/renderer.heapsnapshot
node scripts/perf/run_perf_scenario.mjs ... --scenario scripts/perf/scenarios/profile_typing.cjs --foreground --env PERF_PROFILE_OUT=$P/typing.cpuprofile
node scripts/perf/cpuprofile_summary.mjs $P/typing.cpuprofile $P/app/dist/assets
node scripts/perf/run_perf_scenario.mjs ... --scenario scripts/perf/scenarios/startup_memory.cjs --trace $P/startup.json
node scripts/perf/startup_trace_summary.mjs $P/startup.json

# Graph layout in plain Node, no Electron
node scripts/perf/graph_layout_bench.mjs 2000 10000 25000

# Black-box comparison (no debugger in either app)
node scripts/perf/blackbox_app_bench.mjs --target tessera --perf-app $P/app --master $P/vaults/master-10k --work $P/bb --runs 5
node scripts/perf/blackbox_app_bench.mjs --target obsidian --master $P/vaults/master-10k --work $P/bbo --runs 5
```

The header comment of each script lists its flags; `...` stands for the `--app`, `--master`, `--work`, `--runs` and `--label` arguments of the first scenario line, or for `--app` and `--vault` in a single `run_perf_scenario.mjs` run. Each run uses a fresh `--user-data-dir`, has a hard timeout, stops only the process tree it started and deletes its profile. Results are JSON files with the gate (load, free memory) recorded per run.

## What I could not measure

- A truly cold disk. Purging the OS file cache needs root, so "cold" means a fresh profile with no IndexedDB and no V8 code cache; the vault files were probably in the page cache.
- Keystroke to photons. The in-page measurement stops when the main thread has produced the next frame; compositor, GPU and display latency are not included. Event Timing adds presentation but rounds to 8 ms.
- What the main process's 85 MB of vault-size growth is. I did not snapshot or `vmmap` the main process.
- Paint and raster cost during startup. The CDP trace categories I used did not include paint events reliably.
- A quiet machine. Other agents were building and testing in parallel; every run waited for a 1-minute load of 6 or less, but CPU contention still widens ranges (for example the 691 MB cold footprint outlier and the 4.5 s graph settle outlier).
- The 25,000-note graph has one run, as the brief allowed; its numbers have no spread.
- Idle cost of Tessera was measured with a CDP debugger attached in the scenario runs; the black-box runs give the debugger-free figure.
- Memory deltas in the ablation are single runs, and footprint does not always fall when objects are freed because the allocator keeps pages.
- The effect of the entry-chunk split being made by another agent. All startup numbers are for the build of 2026-12-03 23:33.
- Expected gains in the ranked list are estimates. Product code was off limits, so I measured no build with a proposed change; the one current-tree graph run is the exception and contains other agents' changes.
- Obsidian's startup timeline, typing latency, search speed, vault operations and graph frame rate. Each needs DevTools, a debugger or UI automation, which the brief rules out. Obsidian's footprint after a forced GC is unknown for the same reason, so only the no-GC footprint is compared.
- Obsidian's version. An `mdls` lookup on the app failed inside the sandbox, and I did not read the bundle's files.
- A warm second launch of Obsidian, and a Tessera black-box run with the graph open; I ran neither.
- The new graph layout engine inside the app beyond one disturbed run. The old engine's Node figures are a single run under heavy load that cannot be repeated now that the engine is replaced.

## Typing, folder move and idle changes on 2026-12-04

Opportunities 4, 10 and 11 are implemented. Typing in a 1 MB paragraph went from 110 ms to 8.9 ms per key, a 5,000-note folder move no longer produces a frame over 50 ms, and two polling loops are gone.

### Long paragraph (opportunity 4)

`src/editor/syntax/large_paragraph.ts` adds a leaf block parser that runs after the other leaf parsers (setext headings, tables, tasks, link references keep priority). A paragraph over 50,000 characters becomes a plain `Paragraph` node without inline children, so it shows as unstyled text and Lezer skips its inline parse on every edit. Normal notes parse as before. Setting: `LARGE_PARAGRAPH_CHARS`.

Method: `scripts/perf/scenarios/editing_latency.cjs`, 60 keys per case, 3 runs each on a fresh clone of a 10,000-note vault, before and after builds of the same working tree (the before build only leaves `largeParagraph` out of `src/editor/cm/language.ts`). Median key-to-frame latency, per run:

| Case | Before (3 runs) | After (3 runs) |
| --- | --- | --- |
| Single 10,000-line paragraph (959 KB) | 104.5, 129.5, 110.3 ms (p95 112 to 153, max up to 179) | 9.0, 8.9, 8.6 ms (p95 11.8 to 12.3, max 13.0) |
| 10,000-line note (328 KB) | 9.3, 9.4, 9.2 ms | 9.3, 9.2, 8.8 ms |

In this vault the restored "typical note" and the final "typical note again" case opened the long paragraph (the generator wrote it last, so it is the most recent file), so those cases repeat the paragraph numbers (100 to 117 ms before, 8.7 to 9.6 ms after). In Node, an edit in the same paragraph costs 120 to 170 ms (parse alone, 240 ms with the transaction) before and 4 to 7 ms after. Unit test: `tests/unit/editor_large_paragraph.test.ts`.

### Folder move (opportunity 10)

A CPU profile of the move (`scripts/perf/scenarios/profile_folder_move.cjs`, new) showed three long tasks, all in the metadata cache and the file manager, none in the explorer, search or workspace:

| Gap | Cause |
| --- | --- |
| About 85 ms at the start | `FileManager.rename` scans the backlinks and resolves every link of 5,000 moved notes before moving |
| About 100 ms after the move | the 5,000 synchronous `rename` events: the metadata cache handled 82 ms of the 108 ms, search 16 ms |
| About 108 ms at the end | `flushResolve` re-resolved all 5,000 dirty sources in one task |

Changes: the metadata cache applies a burst of vault events in 12 ms slices and queues the rest in order (`enqueue` and `drainBacklog` in `src/core/metadata/index.ts`); `flushResolve` resolves dirty sources in slices; `FileManager.rename` yields during its scan and waits for the queued events (`metadataEventsApplied`) before it rewrites links; search coalesces a burst of renames into one `renames` message to its worker. The graph was not the cause, so `src/features/graph/**` is untouched. Unit test: "folder move" in `tests/unit/metadata_cache.test.ts`.

Method: `profile_folder_move.cjs` (no typing, frame gaps over 50 ms from a rAF loop), 3 runs per build, alternating builds. Before: 3 to 4 gaps per run of 65 to 150 ms (one run had a 124 ms long task). After: 0 gaps in 3 runs. The move itself takes 450 to 640 ms before and 580 to 630 ms after.

`vault_ops.cjs` after, 3 runs: move 521, 685 and 562 ms, worst frame gap 33, 42 and 33 ms, 0 gaps over 50 ms, typing median 8.7 to 9.1 ms (max 28 to 35 ms). The before build gave 50 to 62 gaps over 50 ms and typing medians of 80 to 87 ms in the same scenario, but that is not a clean comparison: the scenario types into the active note, which was the long paragraph here, so it measured opportunity 4 as well. The earlier table in "Vault operations" (108 ms worst gap, typing max 119 ms) used a typical active note.

### Idle polling (opportunity 11)

- `KeybindingsFile.watch` subscribes to the vault watcher instead of polling every 5 s. The Electron watcher (`electron/watcher.ts`) now also reports `.tessera/keybindings.json` (the vault ignores every other dot path), and `ElectronFS` reference-counts `watch` so a second subscriber does not stop the watcher of the first. `VaultFS` gains the optional flag `watchesKeybindings`; file systems without it (OPFS, Capacitor) keep the 5 s poll. Tests: `tests/unit/keybindings_file_watch.test.ts` and the keybindings case in `tests/unit/fs_electron_ops.test.ts`.
- `OutlinePane` follows the editor through its scroll, focus and selection events (and an `IntersectionObserver` for tab switches), at most once per frame, instead of a 300 ms interval.

Not measured: idle CPU and wakeups after this change. The 30 s trace in "Idle cost" attributed all 6 timer firings to the keybindings poll, so the expectation is zero timer firings with the outline pane closed.

### Remaining

- Text in a paragraph over 50 KB is unstyled (no emphasis, links or wikilinks); live-preview decorations for the visible part were not attempted.
- The hot path of a keystroke in a long paragraph is now block parsing (line scan and string concatenation), which is under 10 ms at 1 MB. A 10 MB paragraph would still scale linearly.
- The file explorer, workspace tab updates and the editor document registry still handle 5,000 rename events synchronously; together they cost under 10 ms and stay inside one frame.

## Changes made on 2026-12-04: memory and hidden-window indexing

Tessera's black-box footprint on the 10,000-note vault fell from 618 MB (603 to 622) to 382 MB (352 to 387), 3 runs each, without a forced GC. That meets the 450 MB target but is level with Obsidian's 387 MB (measured earlier the same way, not rerun), not clearly below it. The renderer went from 416 MB (401 to 431) to 214 MB (209 to 217). Indexing with the window hidden at launch takes 4.2 s (4.1 to 4.8, 3 runs of `hidden_window_index.cjs` on the "after" build, page time origin to index ready) instead of 39.2 s.

### How it was measured

Both builds came from `scripts/perf/build_perf_app.mjs` into a scratch directory outside the repo and ran through `blackbox_app_bench.mjs --target tessera --runs 3` on the synthetic 10,000-note vault (seed 1). The "before" build is the working tree at 02:07 with none of these changes. I did not investigate why it measured 618 MB against the 697 MB recorded above. The "after" build is the tree at 02:49 and includes other agents' edits made in between (search, folder move, editor), so the difference is not purely from this work. The load gate gave up waiting in two of the three "before" runs (load 22.7 and 10.1 at launch); every "after" run started under load 6.

In every run of both series the script never saw its `.tessera` marker, because Tessera does not create that folder at launch on this vault. Without the marker the script waits until 15 s after launch before looking for settle, so the footprint was read about 30 s after launch, not 15 s after settle as the method describes. Before and after were read at the same point, so the comparison holds.

| Black box, 10,000 notes, cold profile | Before (3 runs) | After (3 runs) |
| --- | --- | --- |
| Footprint, total | 618 MB (603 to 622) | 382 MB (352 to 387) |
| of which renderer | 416 MB (401 to 431) | 214 MB (209 to 217) |
| of which main process | 116 MB (114 to 142) | 94 MB (68 to 97) |
| of which GPU process | 68 MB | 67 MB |
| Launch to CPU settled | 2.86 s (2.42 to 3.23) | 2.68 s (2.66 to 3.88) |
| CPU time to settle | 7.1 s | 6.9 s |
| Peak RSS sum while opening | 1,089 MB | 1,093 MB |

Peak RSS is unchanged: indexing allocates as much as before, and the gain comes from giving the garbage back sooner. Attribution used a scratch scenario run through `run_perf_scenario.mjs` (CDP attached, single runs): `Runtime.getHeapUsage` per isolate 15 s after index ready, first without GC and then after one, plus `vmmap --summary` of the main process.

### What changed

`src/core/yieldTask.ts` yields through a `MessageChannel` task, which Chromium does not throttle in hidden windows (opportunity 2). `yieldAfterSlice` and the loop that re-arms `flushParse` in `src/core/metadata/index.ts` use it, and another agent's folder-move slicing in the same file calls it too. I did not use `scheduler.yield` because its continuations may run ahead of queued IPC replies; that risk was not measured. Under Node (unit tests only) the helper uses `setImmediate`, because Node drains port messages without running timers in between, which made a folder-move test fail. The other timers in `src/core` are one-shot debounces, the keybindings poll and the OPFS read retry in `src/core/fs/opfs.ts:390`, which backs off with `setTimeout` for at most four attempts; I left that one alone because it runs only after a failed read on the web build.

The metadata parse pool starts its worker on the first parse, ends it once the initial pass is done and ends it again after 60 s without work (opportunity 1). Before, the idle indexer worker held 67.8 MB of committed heap for 13.8 MB used. Now no indexer isolate exists after indexing, and a warm start with nothing to parse never starts one. Its separate contribution to the black-box figure was not measured.

The preload exposes `releaseMemory()`, which calls `webFrame.clearCache()`, and `src/platform/electronBridge.ts` calls it once after the metadata index is ready, its persist flush has finished and the search index has loaded (opportunity 1). In single scenario runs the renderer's no-GC footprint was 572 MB without the call and 267 MB with it, and the search worker's committed heap fell from 127 MB to 50 MB, so the call reaches worker isolates too. No `--expose-gc` or other flag is involved.

`fs:list-all` keeps the paths of its last listing for 10 s, and `fs:watch-start` seeds the watcher with them instead of listing and stat-ing the vault a second time (opportunity 9).

`shareCacheStrings` points repeated `section.type`, `task.status`, `tag.tag`, `link.path` and `link.subpath` strings at one copy as each cache is stored (opportunity 5, conservative part). Values and shape do not change and `getFileCache` stays synchronous. Renderer JS heap after GC went from 81.5 MB to 73.1 MB (one scenario run each).

### What the attribution showed

Before the changes, the renderer's three isolates had 392 MB of committed V8 heap 15 s after index ready, against 124 MB after a forced GC: page 209.8 MB committed (164.6 MB used, 81.4 MB live), search worker 114.4 MB (60.2 used, 37.7 live), indexer worker 67.8 MB (13.8 used, 0.9 live). That garbage is the renderer's gap to the forced-GC figure. After the changes the page still holds about 38 MB of uncollected garbage (144 MB committed, 120 MB used, 82 MB live), and delaying the release call by 3 s did not change that, so `clearCache` does not reclaim all of it.

The main process's growth with vault size is only partly attributed, and this work did not reduce it measurably: its 116 MB to 94 MB change is inside the run-to-run spread. Its V8 heap held 36 to 40 MB used against 10.4 MB live in a heap snapshot, so about 26 to 30 MB is uncollected garbage. Its PartitionAlloc pages (vmmap tag 255) held 93 to 98 MB at 10,000 notes against 17 MB at 40 notes. Two scratch builds, never shipped, split the PartitionAlloc part: disabling IndexedDB persistence changed nothing (139 MB against 142 MB), while replacing note text in `fs:read-text-many` replies with empty strings brought the main process to 102 MB and PartitionAlloc to 64 MB. So about 35 MB comes from moving note text over IPC, and about 45 MB is unattributed; it is not IndexedDB. Reading files into reused buffers instead of `readFile` made no measurable difference and was reverted. Smaller IPC batches were not tried. Without a debugger the main process ranged from 68 to 145 MB between runs across both "after" series.

### Not done

Flattening the `{ start, end, line }` position objects or dropping `task.text` would save roughly 10 MB at 10,000 notes (about 445,000 position objects), but both change the declared `FileCache` shape in `src/core/metadata/types.ts`. Its readers include `src/editor/**`, `src/core/search/core.ts`, several panes and the plugin API (`PluginMetadata.getCache`), so either change needs a decision on the plugin API first.

Keeping note text out of the renderer (workers reading files themselves, or text passed as transferred `ArrayBuffer`s) needs a new `VaultFS` method in a contract file, a main-process channel and changes inside the search worker (`host.ts`, `core.ts`), which another agent owns. With the release call in place, most of the renderer garbage it would avoid is collected anyway; the remaining benefit would be the roughly 35 MB of main-process PartitionAlloc pages.

Hidden-window indexing is still slower than visible indexing (1.2 to 2.1 s cold in the scenario runs). I did not trace what else waits in a hidden window; one candidate is the one-shot `setTimeout(0)` in `src/bootstrap.ts` that starts indexing, which can wait up to 1 s there.

### Could not verify

- What `webFrame.clearCache()` does inside Electron 45. The effect on each isolate is measured above; I did not read Electron's source.
- How long the release call blocks the renderer's main thread. It runs once, after indexing, and I did not trace it.
- Whether the gain holds on a warm start or after hours of use. Only cold launches were measured.
- Run-to-run spread with more than 3 runs, and a quiet machine: other agents were building and testing throughout.

## Search changes on 2026-12-04

Opportunity 6 is implemented, and the search index persists between launches. On the 10,000-note vault the first `tag:` query went from 283 to 335 ms to 6 to 16 ms, the search worker heap after structured queries from 75.1 MB to 38.8 MB, and the complete result list after a warm start from 458 to 861 ms to 29 to 33 ms (medians per run, 3 runs each). Steady `lorem` queries were already near target: 7.3 to 9.1 ms before and 7.0 to 8.2 ms after.

### What changed

- Structured operators (`tag:`, `[property]`, `block:`, `section:`, `task:`) read the structure the metadata indexer already parsed. `src/core/search/structureFeed.ts` sends each note's tags, frontmatter and section, heading and task positions to the worker once the metadata index is ready, then each re-parsed note. Each note's positions travel as one `Int32Array` (`src/core/search/structure.ts`), and the worker interns tag names. A structure applies only when stamped with the mtime of the text the worker holds; otherwise the worker parses that one note and keeps the same compact form, never a full `FileCache`.
- The worker persists its index in IndexedDB (`tessera-search:<vault>`, one record: texts, fold patches, per-note mtime and size, the postings and a `SNAPSHOT_VERSION`). On launch the engine sends the listing, the worker takes every note whose mtime and size match, and the engine reads only the rest. Notes that changed, were deleted or renamed keep nothing from the snapshot. The index is written 100 ms after loading finishes (later if a query is running), and again only once 2% of notes (at least 20) have changed; fewer changes are cheaper to re-read at launch than to rewrite 40 MB. Snapshot, clone and restore cost 14, 8 and 18 ms in Node; in the app the whole restore round trip (IndexedDB read, merge, reply) takes 115 to 141 ms. I did not measure how long a save holds up the worker in the app.
- Nested property paths also match with folded keys, so `[auteur.prenom]` still finds `auteur: {prénom: …}` now that the structure comes from the original text, and `[auteur.prénom]` finds it too (it did not before).
- Words seen in four or fewer notes keep their postings in a plain array (about half the 18,000 words in the synthetic vault occur once), line starts are no longer kept per note, and the folded path is computed only for `path:` queries.
- Ranking picks the 150 notes to re-rank and the 500 to return with a threshold on a typed array of scores instead of sorting every match twice, and re-scores only the re-ranked notes. Order and ties are unchanged.
- The worker already held one folded copy of each note (the original is rebuilt from the fold patch) and answered word queries from postings, so the per-query lowercasing in the Search section above was gone before this work.

Result equivalence: 24 queries on the synthetic vault with length-changing folds (ß, …, decomposed accents, ligatures) placed before tags, tasks, headings and sections return deep-equal results, matches and scores to the previous core, with structure fed and with the in-worker fallback. Regular expressions against property values still see the folded value, as before.

### How it was measured

`tests/e2e/search_relevance_timing.spec.ts` (PWA build, OPFS vault of 10,000 synthetic notes, Chromium through Playwright, `SEARCH_TIMING_ENFORCE=0`), 3 runs of the before build (the tree at 02:05 with no search changes) alternated with 3 runs of the after build. The spec now waits up to 10 s for the search index to be written before its warm runs, logs a heap reading before the first structured query and the first time of each query. The 1-minute load average was 5.9 to 8.5 during these runs (other agents were building and testing); an earlier baseline at a load of 21 gave the same picture with wider spread.

| Metric (median per run) | Before | After | Target |
| --- | --- | --- | --- |
| First `tag:#project` query | 282.8, 334.6, 285.4 ms | 6.5, 13.0, 16.1 ms | under 30 ms |
| Worker heap before structured queries | 36.8 MB (all runs) | 38.6 MB (all runs) | |
| Worker heap after structured queries | 75.1 MB (all runs) | 38.8 MB (all runs) | under 40 MB |
| `lorem`, steady | 7.3, 9.1, 8.2 ms | 7.0, 7.0, 8.2 ms | under 12 ms |
| Complete results, first query after a warm start | 464.7, 861.4, 457.6 ms | 32.5, 29.0, 30.7 ms | under 300 ms |
| All steady queries, median | 9.9, 11.0, 9.5 ms | 9.5, 8.7, 10.9 ms | |

The worker heap is V8's used size after two forced collections; typed-array contents are outside it. The table's heap figures are for a restored index; after a cold build with no snapshot, one run read 38.3 MB after a `lorem` and a `tag:#project` query. The structures cost 1.8 MB before any structured query. The warm-start figure assumes the previous session wrote the index; one that closes before the write finishes leaves nothing, and the next launch builds again. In `tests/e2e/perf_large_vault.spec.ts` (one run each), which reloads right after the cold index is persisted, the first `lorem` after the warm start went from 542 ms to 16 ms.

The persisted index holds a folded copy of every note's text in IndexedDB. The encryption plan in `docs/FEATURE_LIST.md` ("no search index entry" for decrypted text) has to exclude encrypted notes from it.

### Bulk tag rename

`src/features/panes/shared/bulk/engine.ts` applies 8 notes per batch: closed notes are read from disk in one `readTextMany` call right before their writes, and the 8 writes overlap. Each note is still read from disk before it is written, open notes still change through their editor document, and a cancel still stops between batches of 8. Slices now yield with `yieldTask` instead of `setTimeout`, which nested timeouts clamp to 4 ms.

`tests/e2e/tags_bulk_perf.spec.ts`, 10,000 notes and 20,000 tags, 3 alternated runs each, load 6.2 to 11.0:

| Step | Before | After |
| --- | --- | --- |
| Apply | 16.7, 16.7, 17.2 s | 8.7, 8.1, 8.6 s |
| Scan (preview) | 2.2, 2.1, 2.2 s | 2.3, 2.0, 2.0 s |
| Worst timer gap during apply | 88 to 128 ms | 73 to 86 ms |

Overlapping 32 writes instead of 8 gave 7.6 s, and reading the next batch while writing the current one gave nothing measurable. I did not profile the apply, so the claim that OPFS writes (`createWritable`, write, close, then a `stat` per file) set the remaining floor is an inference from those two experiments. An earlier run of the search-only build (no bulk changes) took 17.6 s, so the gain comes from the bulk change. The Electron build was not measured.

### Remaining

- Phrase and multi-word queries that match every note still scan all text: `"dolor sit"` costs 20 to 27 ms. A positional index would fix that at the cost of memory.
- The bulk undo still restores one note at a time.
- The metadata cache re-reads every file the bulk apply writes; handing it the written text would save that second read, but that change belongs in `src/core/metadata/index.ts`.

## Memory round two, 2026-12-04

On the 25,000-note synthetic vault the renderer's footprint 60 s after settle fell by about 90 MB, from 392 to 399 MB to 300 to 316 MB, with no forced GC. The whole tree fell by 20 to 23% depending on the baseline series (545 MB median to 422 MB in the main comparison), short of the 25% target. Part of the median gap is the main process, which read 52 to 93 MB in the before runs and 48 to 51 MB in the after runs; it swings between runs in both builds. Index-ready time and steady search timings did not regress. Typing in the 10,000-line note may have regressed by about 3 ms (see below). A warm launch shows the first results of its first query in 24 to 66 ms instead of 80 to 82 ms, but the complete result list takes 150 to 153 ms instead of 125 to 144 ms.

### How it was measured

The vault came from `scripts/perf/make_perf_vault.mjs` (25,003 files, 75.5 MiB, every note one-byte text). The "before" build is a `git archive` of 7c5d07d; both builds came from `scripts/perf/build_perf_app.mjs` into a scratch directory outside the repo. The black box is `blackbox_app_bench.mjs --target tessera --footprint-at 60,180` on a fresh profile per run, at a 1-minute load of 1.7 to 5.8. The before runs alternated with an intermediate build that differs from the final one only in search restore and bundling (60 s: 457, 420 and 420 MB); the 3 "after" runs came about an hour later and predate two last changes (the burst trigger waiting for the search write, and the shared postings buffer limited to short lists). Two runs of the final tree, alternated with two more before runs, gave 457 and 451 MB against 543 and 514 MB (renderer 311 to 316 against 392 to 399 MB); the third pair was cut short at the deadline. A series of the before build earlier the same day gave 519, 562 and 526 MB at 60 s (median 526), so the gain against that series is 20%.

The bench's marker fallback is fixed: it now waits for the profile's `IndexedDB` folder, which appears about 5.1 s after launch once a vault is open, so `markerSeen` is true in every run. The bench's first reading is taken 15 s after its settle check succeeds. It runs before the app's own memory release, so it shows the peak of indexing; the later readings are taken relative to settle and come after the release.

| Black box, 25,000 notes, cold profile | Before (3 runs) | After (3 runs) |
| --- | --- | --- |
| Footprint 60 s after settle | 545 MB (518, 555, 545) | 422 MB (436, 421, 422) |
| of which renderer | 392 to 398 MB | 300 to 314 MB |
| Footprint 180 s after settle | 530, 569, 542 MB | 433, 435, 435 MB |
| First reading (before the release) | 710 to 725 MB | 717 to 727 MB |
| Launch to CPU settled | 4.8 to 5.1 s | 4.1 to 4.2 s |
| CPU time to settle | 16.4 to 16.6 s | 14.5 to 14.8 s |
| Peak RSS sum | 1,526 to 1,599 MB | 1,516 to 1,533 MB |

In two of three after runs the renderer grew by 14 and 15 MB between 60 s and 180 s; the before build grew by up to 16 MB in the same interval. I did not investigate either.

Typing (`editing_latency.cjs`, 3 runs each, median of 60 keystrokes per case): the typical note 11.7, 11.8 and 12.1 ms before against 11.8, 12.1 and 12.2 ms after; the 10,000-line paragraph 13.4 to 13.7 ms against 13.5 to 13.8 ms; p95 15.9 to 18.5 ms against 15.6 to 18.2 ms. The 10,000-line note read 10.4, 12.5 and 14.5 ms before and 14.8, 15.4 and 15.9 ms after: every after median is above every before median, and the before runs were hours older. Treat this as a possible 3 ms regression; an alternated rerun was cut short at the deadline and nothing was profiled.

First search (`scripts/perf/scenarios/first_search.cjs`, which queries `lorem` the moment the note renders, 3 cold and 3 warm launches each): index ready 2,621 to 2,791 ms cold and 1,467 to 1,529 ms warm before, against 2,544 to 2,571 ms and 1,022 to 1,047 ms after. Cold first results took 36 to 41 ms before and 38 to 46 ms after, and the complete list 2.0 to 2.2 s in both builds, because a cold launch is still indexing. Warm: first results 80 to 82 ms against 24 to 66 ms, complete list 125 to 144 ms against 150 to 153 ms, restore round trip 139 to 141 ms against 208 to 217 ms. The warm figures are under the 300 ms target; the cold complete list (2.0 s) is not, because the index is still being built. The faster-restore goal was not met on this vault: the chunked restore is about 70 ms slower than the single record it replaces, and only the first results arrive sooner.

Search timings (`tests/e2e/search_relevance_timing.spec.ts`, PWA build, 10,000 notes, `--workers=1`, 3 alternated runs each): first query complete after a warm start 44.2, 44.2 and 42.6 ms before against 42.1, 40.7 and 42.2 ms after; steady `lorem` 6.3 to 6.9 ms against 6.0 to 6.7 ms; `"dolor sit"` 18.3 to 18.4 ms against 18.1 to 18.3 ms; `tag:#project` 10.4 to 10.6 ms against 10.0 to 10.1 ms. Worker heap 38.8 MB against 38.0 MB.

### What changed

The metadata cache stores each note as a packed record (`src/core/metadata/packed.ts`): every number in one `Uint8Array` of LEB128 varints, with positions written as zigzag deltas from the previous record, plus one string holding all the note's strings, plus the frontmatter object. A wikilink's `original` is not stored when it can be rebuilt from its other fields. `getCache` stays synchronous and returns a lazy view: an object literal with a getter per field that decodes that field on first read. The keys are own and enumerable, so JSON, `structuredClone` and `toEqual` see the same object as before, and the last 64 views are kept in an LRU so open notes decode once. Every field round-trips to the parser's output, key order included (`tests/unit/metadata_packed.test.ts`). The indexer worker packs before replying and transfers the byte arrays. Persisted records carry the layout version in their first byte (`PACK_FORMAT` 2), so records from older builds are parsed again. The per-note maps the cache kept to undo a note's contributions (`fileProps`, `filePaths`, `fileTags`, `sourceKeys`, `targets`) are gone; removal recomputes the contributions from the packed record instead.

The packing code (`packWrite.ts`) and the readers only the search feed needs (`packedScan.ts`) load lazily, which keeps the startup bundle inside its budget (344,683 bytes raw, 114,861 gzip).

The search worker keeps short postings lists (up to 256 entries) in one shared buffer after each compaction; a list that grows later moves to its own array. A first version that shared every list took 12 MB off the renderer in one attached run, but in Node one edited note then copied the common words' lists out and added 11 MB, so long lists keep their own arrays. With the limit, editing 1 to 100 notes after compaction adds at most 0.5 MB in Node. The limited version's own saving in the app was not measured separately.

The search index is saved as pieces of 6,000 notes under a `meta` record (`SNAPSHOT_VERSION` 2; the old single `snapshot` record is deleted on the first save). A launch reads the first piece as soon as the vault opens and restores the pieces one at a time. A query sent during the restore waits for the first piece and then streams results from the restored part. A restore that appended each piece with exact-size copies was quadratic and took 460 ms; growing the lists by half, as indexing does, brought it to 210 ms.

`webFrame.clearCache()` (the `releaseMemory` call) runs again after a burst of external changes. The trigger is at least 500 re-parsed notes, then 5 s without further changes and the search index's next write, which is waited for at most 20 s (`src/platform/memoryRelease.ts`). The launch's release now also waits for the search index's first write, with the same 20 s limit.

### Release cost and the burst trigger

`scripts/perf/scenarios/release_memory.cjs` times the call. The call itself returns in under 0.1 ms. The next task runs 3.6 to 9.2 ms later, and no long task (over 50 ms) follows in the next 2 s, in 8 runs at idle and 8 after a burst. That is well under the 50 ms limit, so the trigger needs nothing cheaper. After appending a line to 2,000 notes on disk, a manual release 10 s later took the footprint from 491 to 446 MB and from 500 to 441 MB in builds without the burst trigger. With the trigger, a manual release 30 s after the burst still reclaimed 12 to 16 MB (462 to 446, 452 to 440). Builds with and without the trigger read 452 to 462 MB against 547 to 563 MB at that point, but their footprint before the burst also differed by 36 to 89 MB, so that comparison does not isolate the trigger, and nothing shows the trigger firing in the app. The scenario now records a footprint timeline after the burst for that check; it was not run. At idle after launch a manual release changed the footprint by +5 to -10 MB, so one release at launch is enough when nothing changes.

### What was tried and reverted

Note text sent to the renderer as transferred `ArrayBuffer`s instead of strings (step 2 of the plan) lowered the first reading by about 120 MB. It raised the 60 s reading by 15 to 25 MB, though (3 runs: 476, 488 and 473 MB with it against 469, 457 and 457 MB without), because the decoded buffers stayed alive outside the V8 heap. Decoding them to one-byte strings did not help. The change was reverted, along with its additions to `VaultFS` and the preload. No contract file changed in the final tree.

### What the attribution showed

These are single CDP-attached runs, 60 s after index ready. The page's V8 heap holds 65 MB, of which the metadata cache retains 57 MB:

- packed records: 29 MB
- `backIndex`: 6.4 MB
- `resolvedLinks`: 6.3 MB
- `keySources`: 6.2 MB
- the vault's path maps: 6.8 MB
- `tagFiles`: 2.8 MB

The search worker's heap holds 94 MB, of which 75.5 MB is the note text itself, kept for phrase, regex and snippet matching. On a 40-note vault the renderer process is 55 MB; on 25,000 notes it is 294 to 306 MB.

### Could not verify

- A long-note vault where the restore took 1.6 to 2.1 s in an earlier review. On this vault the restore round trip was already 140 ms, so the chunked restore's benefit for that case is unmeasured.
- Which `vmmap` memory tag is PartitionAlloc and which is V8 inside Electron 45. The 1.4 TB virtual size of tag 255 suggests the V8 sandbox, the opposite of what the earlier section assumed. I did not attribute anything by tag.
- Warm-start footprint and behavior after hours of use. Only cold launches and one burst were measured.

### Remaining

- The 25% target needs about 13 MB more. The largest pool left is the search worker's copy of the note text (75.5 MB). Compressing or evicting it trades directly against phrase and regex search time.
- `keySources` (6.2 MB) could be derived from `nameIndex`, `backIndex` and an index of unresolved links. `fileKey` and `linkKey` disagree on Unicode normalization (`linkKey` applies NFC), so this needs tests for create and rename re-resolution first.
- The warm first query's complete list is 10 to 25 ms slower than before (150 against 125 to 144 ms); compacting the postings into one buffer at the end of the restore is the likely cost, but it was not profiled.
