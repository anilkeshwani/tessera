# Table regression validation

The table fixes preserve palette focus, fit tables with natural height before paint and remove broad editor style invalidation during typing. Validation uses invented notes on macOS, dated 2026-12-05. The comparison baseline is main commit `a522b13`; the repaired worktree starts at `09c9593`.

## Causes and fixes

The palette tabs and shortcuts are unchanged. Cmd+P opens Notes in the default keymap, Cmd+Shift+P opens Commands and the Obsidian preset uses Cmd+P for Commands. A note finishing its asynchronous load can schedule editor focus while the lazy palette is loading. That focus transfer cancels the palette. The editor checks modal state before focusing and cancels its queued focus when the document or mode changes. A regression test holds both the note read and palette module load to exercise this order.

The table height jump comes from fallback column widths followed by deferred content fitting. In the diagnostic fixture, the first two frames measure 640 by 1,268.53125 pixels with 180-pixel columns. The next frame measures 640 by 551.90625 pixels with 174-pixel and 466-pixel columns. The font is identical across those frames. Tables with up to 60 body rows finish fitting before paint. The editor measures its gutter before this fit so its text width also stays fixed. Larger tables retain their fixed viewport and four-millisecond fitting batches.

The adaptive regression test opens each table from a blank note and requires identical width and height across the first eight visible frames. It also requires identical bounds after focus and hover, followed by eight more stable frames. All 24 combinations pass: default, Editorial, Instrument and Mosaic, each in light and dark mode, with live preview, visual editing and reading view.

Typing already freezes column widths during a cell edit. A Chromium trace instead identifies the `[style*='--lp-hang'] > *` selector as the cause of broad style invalidation when CodeMirror changes an inline height. List decorations now carry an explicit `lp-list-hanging` class, so those height writes do not invalidate the editor subtree through this selector.

Across 60 edits, the diagnostic profile records 409.743 ms of style recalculation near a table and 406.515 ms inside a cell. Layout accounts for 19.125 ms and 47.554 ms respectively. Removing the attribute selector in the diagnostic reduces style recalculation to 16.485 ms and 12.949 ms. These instrumented runs establish the cause; the paired benchmark uses production bundles without profiling or injected styles.

Both rebase resolutions preserve the intended behavior. `Menu.tsx` retains `menuitemcheckbox` and `aria-checked` alongside keyboard focus and submenu attributes. `htmlDocument.ts` includes both syntax CSS and table CSS. Menu, code-highlighting and table-export browser tests exercise these combinations.

## Measurement protocol

`scripts/perf/run_table_typing_pairs.mjs` runs ten pairs serially in this order: main, repaired worktree, main, repaired worktree. Each run starts a fresh desktop Chromium context, creates 10,000 synthetic notes and waits for the metadata index. A 500-row, 20-column table mounts 320 cells. The benchmark measures 60 edits near the table and 60 inside its nested cell editor, including a forced CodeMirror measurement and layout read. It verifies the edited source and mounted cell count. Builds and other test jobs do not run alongside these pairs.

The standalone comparison spec uses the existing `tables_perf.spec.ts` measurement protocol. It waits 1,200 ms after opening the table and 200 ms after focusing the cell. The reported median is sorted sample 30 and p90 is sample 54, both with zero-based indexing.

## Ten alternating pairs

All 20 trials pass their source-edit and virtualization assertions. Every pair improves both median and p90 typing cost in both locations. Each entry below is median / p90 in milliseconds, rounded to one decimal place.

| Pair | Main near | Repaired near | Main cell | Repaired cell |
| --- | ---: | ---: | ---: | ---: |
| 1 | 2.6 / 3.3 | 0.4 / 0.8 | 3.3 / 4.0 | 0.9 / 1.5 |
| 2 | 2.8 / 3.5 | 0.4 / 0.8 | 2.8 / 3.5 | 0.8 / 1.4 |
| 3 | 2.4 / 3.1 | 0.4 / 0.9 | 2.9 / 3.5 | 0.9 / 1.5 |
| 4 | 2.3 / 3.3 | 0.5 / 1.1 | 2.8 / 3.7 | 0.9 / 1.6 |
| 5 | 2.2 / 3.6 | 0.5 / 1.0 | 2.8 / 3.7 | 0.8 / 1.3 |
| 6 | 2.4 / 3.2 | 0.4 / 1.0 | 2.9 / 3.4 | 0.8 / 1.6 |
| 7 | 2.6 / 3.2 | 0.4 / 0.7 | 3.1 / 4.0 | 0.8 / 1.3 |
| 8 | 2.6 / 3.4 | 0.4 / 1.0 | 3.1 / 3.8 | 0.9 / 1.6 |
| 9 | 2.8 / 3.4 | 0.4 / 1.1 | 3.4 / 3.9 | 0.9 / 1.5 |
| 10 | 2.6 / 3.2 | 0.4 / 0.7 | 3.0 / 3.7 | 0.8 / 1.3 |

The median of the ten run medians falls from 2.60 to 0.40 ms near the table (84.6%) and from 2.95 to 0.85 ms inside a cell (71.2%). The maximum individual sample across the repaired trials is 4.0 ms near the table and 3.7 ms inside a cell. These results establish the improvement for this synthetic typing workload and measurement protocol.

## Bundle size

`scripts/check_bundle_budget.mjs` reports the following startup JavaScript sizes. Every build passes the 345,000-byte raw and 115,000-byte gzip limits.

| Build | Raw bytes | Gzip bytes |
| --- | ---: | ---: |
| Main `a522b13` | 343,361 | 114,341 |
| Rebased table commits before repair | 343,560 | 114,420 |
| Repaired worktree | 343,560 | 114,407 |

The repaired worktree adds 199 raw bytes and 66 gzip bytes over main, within the 250-byte gzip allowance. No dependency or contract change is required.

## Functional validation

`npx --no-install tsc --noEmit` passes. The focused unit run covers all six `editor_table*.test.ts` files plus `editor_live_preview.test.ts` and `editor_visual_editing.test.ts`: eight files and 255 tests pass. The four added list-decoration cases verify that only measured hanging indents carry the class used by CSS.

All 93 requested desktop checks pass across the main run and isolated reruns. The run covers `tables`, `tables_adaptive`, `table_ui_regressions`, `tables_perf`, `tables_open_perf`, `menu_trigger_toggle`, `database_ui_defects`, `code_highlighting` and `editor_live_preview`. Its first attempt records 82 passes, two failures and nine tests that do not run. The editor fixture exceeds its 120-second build hook before any browser assertion. The table menu test exceeds a five-second poll while one browser response takes 14 seconds. The unchanged menu test passes on an isolated rerun. A separate fixture build completes, followed by eight passing editor functional checks. The two editor performance checks pass after all builds and unit jobs finish.

`tests/e2e-electron/tables_resize.spec.ts` passes against an Electron-mode renderer and main-process build. It verifies dragging a column boundary from a body row and preserving the chosen width in reading view. The native app uses a fresh temporary vault and user-data directory.

The whole unit suite runs once with `TESSERA_SANDBOX=1` and `--maxWorkers=2`: 168 files pass and 16 fail, with 2,417 tests passing, 50 failing and three skipped. All table unit files pass. The failures comprise framework timeouts, timing thresholds and one transport assertion after a timed-out transport test. This run overlaps build preparation. The isolated rerun uses one worker, a 60-second test timeout and a 180-second hook timeout; explicit performance assertions keep their original limits. All 16 files pass in that rerun, with 250 passes and one skip. Across both runs, all 2,467 executed unit tests pass. The three sandbox watcher skips are two in `fs_electron_ops.test.ts` and one in `git_backend.test.ts`.

## Other performance checks

The requested table performance spec passes on the synthetic 10,000-note vault. Typing near the table has a 2.2 ms median and 3.2 ms p90; cell typing has a 5.8 ms median and 9.3 ms p90. The table mounts 320 cells. Wheel-to-frame latency measures 15.1 ms median and 22.8 ms p90. Split-pane cell typing measures 4.7 ms median and 6.8 ms p90 with zero image-resource requests.

The isolated editor performance checks record 1.5 ms median typing latency and 2.5 ms p90 in a 10,000-line note. Opening a 1.24 MB note takes 777 ms including the test's 600 ms settling delay; the next frame takes 9.8 ms.

The opening spec passes its virtualization assertion. These measurements record five openings per fixture on the same 10,000-note vault; they are separate from the paired typing comparison.

| Fixture | Median opening, ms | Maximum, ms | Mounted cells |
| --- | ---: | ---: | ---: |
| Fifty seven-row tables | 68.4 | 475.2 | 32 |
| One 2,000-row table | 144.4 | 175.9 | 32 |
| 30 rows | 54.5 | 58.1 | 62 |
| 60 rows | 71.8 | 80.7 | 122 |
| 100 rows | 50.9 | 56.9 | 32 |
| 200 rows | 56.5 | 68.8 | 32 |

## Unverified checks

- Three file-watcher unit tests are skipped under the sandbox: two in `fs_electron_ops.test.ts` and one in `git_backend.test.ts`.
- The mobile browser project is outside this desktop validation run.
