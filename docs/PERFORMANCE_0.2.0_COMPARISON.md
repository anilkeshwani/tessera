# Performance comparison

Typing improves and both startup builds have more than 4,400 gzip bytes of headroom, but the measurements do not support zero-regression sign-off. First-note opening and quick-switcher keystrokes have higher medians than `c6231c6`. Ordinary word edits in oversized plain paragraphs reuse their syntax tree; structural edits still use the Markdown parser.

Measurements date: 2026-12-05. The reference build is `c6231c6`. This worktree starts at `fa25bf0`, so the reference comparison includes the intervening product changes as well as this patch. The reference source comes from `git archive`; git state stays unchanged.

## Startup bundles

The budget script counts the entry and its static imports. Each measured build has one startup JavaScript chunk. Source maps are separate files and do not load at startup.

| Build | Raw bytes | Gzip bytes | Gzip headroom below 115,000 |
| --- | ---: | ---: | ---: |
| `c6231c6`, browser | 333,422 | 111,157 | 3,843 |
| Incoming `fa25bf0`, browser | 343,484 | 114,420 | 580 |
| Result, browser with source maps | 329,473 | 109,995 | 5,005 |
| Result, Electron | 331,385 | 110,547 | 4,453 |

The vault picker and menus load on first use. The editor still starts loading while the vault settings and file listing load. The startup test also checks that the picker and menu implementations stay out of a restored vault's startup requests.

An intermediate note-open profile finds 7.4 ms of sampled time in the `document.fonts.ready` getter across six opens. Reading that property can force layout. Property overflow measurement uses its initial animation frame, resize observer and font-loading listener without reading `ready`. CodeMirror also reads that property during editor creation; a later profile still attributes 6.2 ms to the getter. Initial editor creation avoids reconfiguring the mode it already installed. Virtual lists skip reading viewport height when scrolling to an explicit row start.

## Typing profiles

The incoming build's 6 MB paragraph profile spends 2,641 ms of 2,779 ms of sampled busy time in parser work across 40 edits. Two table-detection passes scan ordinary lines. Markdown also searches backward through unchanged text for a reusable block boundary. The final profile has 48 ms of sampled busy time across the same 40 edits.

The parser shortcut accepts small ASCII word edits on an ordinary continuation line inside an oversized paragraph whose tree has no inline nodes. It checks the changed text and bounded line prefixes, then adjusts the paragraph and ancestor offsets. Both unchanged fragments must reach the old document's boundaries. It rejects structural edits, possible table headers, edits near an uncertain line boundary and paragraphs that shrink below the existing size threshold. Tests compare incremental trees with full parses and bound input reads to fewer than 1,024 characters in a 16 MB paragraph and a 6 MB single line. They cover both complete and viewport-limited CodeMirror parses. Regression cases cover a word edit combined with deleting a trailing heading and word edits that create a table by changing its column count.

Tagged-code token styles apply to embedded languages. Ordinary word edits in prose do not schedule language detection or a code repaint. Structural edits can invalidate fences. Existing decoration positions still map through edits before a code block. Detected blocks reuse Lezer tree fragments after edits and paint tokens only in visible ranges. The language label only triggers an inline-preview rebuild when its value changes. Parsing retains the six-millisecond yield budget and the existing 100,000-character detection limit.

In the 300-line detected-code profile, sampled grammar parsing falls from 50.4 ms to 22.7 ms across 40 edits. The complete asynchronous paint path falls from 86.5 ms to 48.4 ms. Detection still examines a bounded sample after the editing delay. The browser regression test records zero detection timers while inserting 20 characters into prose before an already highlighted fence.

The initial incoming-build profile measures 31.9 ms per edit at 6 MB and 92.5 ms at 16 MB. The final parser profile measures 0.8 ms and 0.6 ms respectively. These are single profiling runs, separate from the paired measurements below. The fixtures use decimal megabytes of repeated ordinary lines in one paragraph.

Separate single-line profiles measure 16.4 ms at 6 MB and 40.6 ms at 16 MB on the incoming editor, then 3.5 ms and 4.3 ms on the result. The incoming 16 MB single-line profile spends 3,405 ms of 3,592 ms of sampled busy time in parser work across 40 edits. The reported 180-750 ms range is not reproduced by these browser fixtures. Structural edits and non-ASCII edits still use the full parser and can remain slow in oversized paragraphs.

## Comparison method

The paired runner executes one Chromium worker at a time. It alternates baseline/result and result/baseline order between pairs. Builds, unit tests and other benchmark jobs finish before the series starts. The machine is shared; other users' processes are neither inspected nor controlled.

The comparison uses completed runs of the corrected build. Diagnostic series before the suffix-deletion, table-header and long-line guards are excluded from the final measurements. The separate startup comparison runs the large-vault spec alone to check for carryover from earlier heavy-note tests.

The existing large-vault spec measures startup, first note open, subsequent note opens, search, quick-switcher input, explorer scrolling and typing. The existing table typing, table opening and live-preview specs also run against both distributions. The added large-note spec measures plain prose, prose beside detected code, editing inside detected code and 6 MB and 16 MB paragraphs. Each large size has both a repeated-line fixture and a single-line fixture. The large-vault and live-preview fixtures contain 10,000 synthetic notes; the table fixtures add 10,000 synthetic notes to their small synthetic notebooks. The large-paragraph fixture uses the small notebook.

Typing measurements include synchronous dispatch and layout. The large-vault spec separately measures real key events through the next frame. Source profiles use a 100-microsecond CPU sampling interval; paired timings run without profiling or Playwright tracing.

Tool versions: Playwright 1.65.2, Vite 7.3.8, TypeScript 5.9.3, CodeMirror language 6.13.1 and Lezer Markdown 1.8.3. Chromium uses the installed `chromium_headless_shell-1255` binary.

An initial series completed one pair before the shared dependency directory became unavailable. The remaining eight launches failed before running a test. That series also precedes the correction for viewport-limited parsing, so it is excluded from the final comparison. The dependencies returned locally; this task downloads no packages.

## Five-pair results

Each column reports the median of five per-run statistics, in milliseconds. A percentile row reports the median of the five per-run percentiles. Paired change is the median of each pair's result minus its reference; it can differ from subtracting the two column medians. Negative changes are faster.

| Typing, including layout | Reference | Result | Paired change |
| --- | ---: | ---: | ---: |
| Prose | 3.5 | 3.4 | -0.2 |
| Prose, p95 | 4.6 | 4.4 | -0.2 |
| Prose beside detected code | 4.5 | 3.6 | -0.9 |
| Prose beside detected code, p95 | 5.4 | 4.4 | -1.0 |
| Inside detected code | 4.3 | 3.1 | -1.2 |
| Inside detected code, p95 | 5.2 | 4.0 | -1.2 |
| 6 MB repeated-line paragraph | 23.1 | 3.4 | -19.7 |
| 6 MB repeated-line paragraph, p95 | 38.8 | 4.2 | -34.7 |
| 16 MB repeated-line paragraph | 58.7 | 3.4 | -55.3 |
| 16 MB repeated-line paragraph, p95 | 59.8 | 4.2 | -55.6 |
| 6 MB single line | 24.3 | 11.7 | -12.6 |
| 6 MB single line, p95 | 29.5 | 13.0 | -16.4 |
| 16 MB single line | 30.0 | 14.3 | -21.2 |
| 16 MB single line, p95 | 40.3 | 15.7 | -24.9 |
| Structured note, 10,000-note vault | 3.3 | 2.2 | -1.1 |
| Structured note, p95 | 5.3 | 4.2 | -1.2 |
| Structured note, key to next frame | 39.5 | 27.4 | -13.3 |
| Rich live-preview note | 3.8 | 2.1 | -1.8 |
| Rich live-preview note, p90 | 5.5 | 3.6 | -2.0 |

| Startup and interaction, 10,000 notes | Reference | Result | Paired change |
| --- | ---: | ---: | ---: |
| Cold shell paint after scripts start | 425.0 | 426.0 | +1.0 |
| Warm shell paint after scripts start | 54.8 | 53.5 | -1.5 |
| First explicit note open | 25.5 | 27.0 | +0.7 |
| Subsequent note open | 12.3 | 14.9 | +0.3 |
| Quick switcher open | 35.4 | 35.3 | +1.5 |
| Quick switcher keystroke | 2.0 | 2.2 | +0.3 |
| Quick switcher slowest keystroke | 9.3 | 5.4 | -4.0 |
| Quick switcher filtering | 0.7 | 0.8 | +0.1 |
| Quick switcher slowest filtering | 6.9 | 3.6 | -3.4 |
| First search after warm start | 13.8 | 13.8 | -0.1 |
| Repeated common search | 7.3 | 9.5 | +0.1 |
| Rare search | 3.1 | 0.7 | -0.1 |
| Explorer scroll frame, p95 | 17.4 | 17.5 | +0.2 |
| Rename with 500 backlinks | 382.6 | 355.2 | -27.4 |

| Tables | Reference | Result | Paired change |
| --- | ---: | ---: | ---: |
| Open 50 small tables | 46.2 | 45.6 | -0.6 |
| Open 2,000-row table | 157.0 | 62.6 | -94.1 |
| Open 30-row table | 45.0 | 44.5 | -0.6 |
| Open 60-row table | 43.3 | 44.0 | +0.4 |
| Open 100-row table | 43.1 | 44.6 | +1.8 |
| Open 200-row table | 42.5 | 44.1 | +2.0 |
| Type near 500-row table | 41.7 | 1.0 | -40.7 |
| Type inside 500-row table | 54.3 | 0.9 | -53.4 |
| Wheel to frame | Unmeasured | 33.7 | Unmeasured |
| Type in table shared by two panes | Unmeasured | 1.0 | Unmeasured |

All 25 result-side tests pass. The reference passes 15 tests and fails ten: each run fails the large-table cell-count check (4,002 rendered cells against a limit below 100) and the near-table typing check (a 16.7 ms limit). The latter failure prevents reference wheel and split-pane measurements. The runner exits with status 1 because it retains these failures.

These are the per-run medians for the main remaining concerns, ordered by pair number:

| Metric | Reference runs | Result runs |
| --- | --- | --- |
| First note open | 24.1, 26.3, 23.8, 25.6, 25.5 | 24.7, 27.0, 29.3, 22.8, 28.9 |
| Subsequent note open | 12.8, 10.2, 12.3, 17.4, 11.5 | 14.9, 15.2, 9.9, 16.5, 11.8 |
| Quick switcher open | 35.4, 31.7, 32.9, 37.0, 39.2 | 34.1, 34.7, 35.3, 38.5, 36.4 |
| Quick switcher keystroke | 2.0, 2.1, 2.3, 1.8, 1.8 | 2.2, 2.4, 2.2, 2.4, 2.1 |
| Repeated common search | 7.2, 7.2, 9.9, 10.3, 7.3 | 7.3, 9.5, 7.6, 9.8, 9.6 |

The positive opening, filtering and scrolling differences remain unresolved. Passing the existing budgets does not establish the owner's stricter requirement of no regression. The table gains also include table work between the reference commit and the incoming checkout.

## Isolated large-vault comparison

Five additional alternating pairs run only `tests/e2e/perf_large_vault.spec.ts` against the same builds. All ten tests pass. First-note and subsequent-note opening are slower in every pair, so the full-series opening result cannot be dismissed as carryover from the large-note fixture. Quick-switcher median keystrokes are also higher in both series.

| Metric | Reference | Result | Paired change |
| --- | ---: | ---: | ---: |
| Cold shell paint after scripts start | 431.9 | 436.6 | +4.7 |
| Warm shell paint after scripts start | 53.8 | 54.1 | +0.1 |
| First explicit note open | 26.5 | 27.8 | +1.2 |
| Subsequent note open | 10.1 | 12.4 | +2.6 |
| Quick switcher open | 35.7 | 36.5 | +0.6 |
| Quick switcher keystroke | 1.9 | 2.1 | +0.3 |
| Quick switcher slowest keystroke | 9.2 | 4.9 | -4.0 |
| Quick switcher filtering | 0.7 | 0.9 | +0.1 |
| Quick switcher slowest filtering | 6.9 | 2.8 | -3.9 |
| First search after warm start | 14.0 | 13.8 | -0.4 |
| Repeated common search | 9.3 | 7.6 | -1.4 |
| Rare search | 0.8 | 3.1 | +2.1 |
| Explorer scroll frame, p95 | 17.3 | 17.2 | -0.1 |
| Structured-note typing | 3.5 | 2.4 | -1.2 |
| Structured-note typing, p95 | 5.2 | 4.3 | -1.0 |
| Structured-note key to next frame | 40.8 | 38.1 | -3.3 |
| Rename with 500 backlinks | 356.4 | 368.8 | +12.4 |

| Metric | Reference runs | Result runs |
| --- | --- | --- |
| First note open | 26.5, 26.8, 26.5, 26.5, 27.3 | 27.9, 28.9, 27.3, 27.7, 27.8 |
| Subsequent note open | 11.2, 10.0, 10.3, 10.1, 8.6 | 13.8, 11.1, 12.4, 14.1, 12.0 |
| Quick switcher open | 38.4, 31.4, 36.1, 35.1, 35.7 | 36.5, 41.0, 31.5, 35.7, 37.6 |
| Quick switcher keystroke | 2.0, 2.0, 1.8, 1.9, 1.9 | 1.9, 2.4, 2.1, 2.1, 2.4 |
| Repeated common search | 7.6, 7.2, 9.3, 10.0, 10.2 | 7.9, 7.6, 7.9, 7.6, 7.6 |

Search, scrolling and rename differences change direction between series. These measurements establish the observed ranges and remaining concerns; they do not prove that this patch alone causes the differences from the older reference commit.

## Search results

The incoming checkout already reports skipped regex-search notes through `SearchOptions.onSkipped` and the search pane's accessible status message. The added browser test verifies the count with Replace closed, expands the skipped-note list with the keyboard and checks that a literal search clears the warning and returns both notes. The existing skipped-note test verifies virtualization, keyboard access and contrast across the default theme and all three skins in light and dark modes.

## Verification

`tsc --noEmit` passes. The final full unit run passes all 194 files: 4,924 tests pass and three are skipped. The targeted run of `code_preview_updates`, `editor_incremental_paragraphs` and `editor_table_syntax` passes all 33 tests. The strengthened fourteen-case paragraph test also passes in isolation. An earlier full run times out in the Capacitor 2 MB binary round-trip test; that file passes in isolation and subsequent full runs pass.

After the final parser guards and rebuild, all 63 desktop tests in these specs pass:

- `tests/e2e/code_highlighting.spec.ts`
- `tests/e2e/search_skipped_notes.spec.ts`
- `tests/e2e/startup_lazy_features.spec.ts`
- `tests/e2e/menu_trigger_toggle.spec.ts`
- `tests/e2e/replace_defects.spec.ts`

The seven-fixture `large_note_typing_perf` profiling run passes. Separate two-fixture single-line profiling runs pass against both the incoming editor and the result.

After the note-open refinements, an earlier browser run passes 110 of 112 tests across `code_highlighting`, `search_skipped_notes`, `startup_lazy_features`, `command_palette_scopes`, `properties_overflow_fade`, `properties_display` and `visual_editing`. Two visual-editor boundary checks fail: typing next to a rendered fence and clicking the bottom edge of a rendered code block. Both failures reproduce in an isolated run against the untouched incoming `fa25bf0` build and again against that intermediate result build. They remain unresolved. The full 112-test set is not repeated after the final large-paragraph guards.

No public contract changes, dependencies or stylesheet changes are required. The macOS Electron renderer builds and passes its bundle budget. A packaged Electron application is not launched during this task. The native scenario runner uses `ps -A` for process discovery, which conflicts with this task's restriction on inspecting other processes. Native Electron latency remains unverified.

The following limits remain:

- Zero-regression sign-off is withheld because some measured medians and paired changes are positive.
- Structural edits, non-ASCII edits and edits near an uncertain line prefix retain the full-parser fallback in oversized paragraphs.
- Two existing visual-editor fence-boundary tests fail on the incoming checkout and an intermediate result build; their final-build status is unverified.
- Native Electron interaction latency and mobile behavior are unverified.
- Separate attachment, database, display-title, graph, bulk-tagging and search-replace performance specs are not run. The paired search timings measure backend search calls; they do not measure the search pane's debounce-to-paint delay.

## Changed files

| File | Change |
| --- | --- |
| `src/main.tsx` | Load the vault picker on demand. |
| `src/ui/primitives/ui.tsx` | Load desktop and mobile menus on demand. |
| `src/ui/primitives/VirtualList.tsx` | Avoid a height read when scrolling to a row start. |
| `src/editor/cm/highlight.ts` | Scope code token styles to embedded languages. |
| `src/editor/cm/language.ts` | Install one table parser and the outer incremental paragraph wrapper. |
| `src/editor/code/preview.ts` | Gate prose edits, reuse code trees and paint visible code. |
| `src/editor/live/tableSyntax.ts` | Own table node definitions and reject lines without pipes cheaply. |
| `src/editor/syntax/incrementalParagraphs.ts` | Add bounded reuse of oversized plain paragraphs. |
| `src/editor/properties/overflowFade.ts` | Remove one font-readiness getter during property mounting. |
| `src/editor/view/MarkdownView.tsx` | Avoid reinstalling the initial editor mode. |
| `tests/unit/code_preview_updates.test.ts` | Add five cases for code invalidation. |
| `tests/unit/editor_incremental_paragraphs.test.ts` | Add fourteen parse-equivalence and bounded-read cases. |
| `tests/unit/editor_table_syntax.test.ts` | Exercise the production table-parser configuration. |
| `tests/e2e/code_highlighting.spec.ts` | Check that prose edits keep detection idle and colors intact. |
| `tests/e2e/large_note_typing_perf.spec.ts` | Add seven typing fixtures and optional CPU profiles. |
| `tests/e2e/search_skipped_notes.spec.ts` | Check skipped-note counts in ordinary search. |
| `tests/e2e/perf_large_vault.spec.ts` | Record first note open and save optional startup, switcher and opening profiles. |
| `tests/e2e/startup_lazy_features.spec.ts` | Enforce gzip headroom and deferred picker/menu code. |
| `scripts/perf/run_interaction_performance_pairs.mjs` | Run alternating distributions serially and retain per-run logs. |
| `docs/PERFORMANCE_0.2.0_COMPARISON.md` | Record the implementation, measurements and verification limits. |

## Reproduction

The Vite runner loader avoids writing temporary configuration files into the shared `node_modules` directory. Benchmark requests use Playwright interception and synthetic OPFS vaults.

```sh
export npm_config_cache=$TMPDIR/npm-cache
npx vite build --configLoader runner --sourcemap --outDir dist-perf-after
node scripts/check_bundle_budget.mjs dist-perf-after
npm run build -- --configLoader runner --mode electron --outDir dist-perf-electron
node scripts/check_bundle_budget.mjs dist-perf-electron
npx tsc --noEmit
TESSERA_SANDBOX=1 npx vitest run --configLoader runner
PLAYWRIGHT_BROWSERS_PATH=/Users/anilkeshwani/projects/tessera/.cache/ms-playwright \
  node scripts/perf/run_interaction_performance_pairs.mjs BASELINE_DIST dist-perf-after "$TMPDIR/tessera-regression-pairs" 5
PLAYWRIGHT_BROWSERS_PATH=/Users/anilkeshwani/projects/tessera/.cache/ms-playwright \
  node scripts/perf/run_interaction_performance_pairs.mjs BASELINE_DIST dist-perf-after "$TMPDIR/tessera-opening-pairs" 5 tests/e2e/perf_large_vault.spec.ts
```

Build directories, exported reference source and scratch outputs are removed after the report is complete.
