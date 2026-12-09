# Read aloud

Tessera reads a note, a section or a selection aloud with a voice that runs on the device. The note's text never leaves the machine, audio is never written to disk, and nothing touches the network except a model download the user starts and agrees to. This document covers how the feature works, the engine interface, how to add an engine, the text rules and privacy. Code lives in `src/features/readAloud/` and `electron/readAloud/`.

## Using it

| Action | How |
| --- | --- |
| Read the note from the top | Command palette "Read aloud: read note from the top", or "Read aloud" in a note's or file's menu |
| Play or pause, or start from the cursor | `Cmd+K A` (Windows and Linux: `Ctrl+K A`), or "Read aloud: play or pause" |
| Read from the cursor, the current section or the selection | "Read aloud: read from cursor", "read current section", "read selection" |
| Read from a point in the note | In the desktop app, right-click note text: "Read Aloud from Here", "Read Section Aloud" or, with a selection, "Read Selection Aloud" |
| Jump to a sentence | While reading, click a sentence in reading view, or Alt-click it in the editor |
| Next or previous sentence, speed | Player buttons, the media keys, or the commands "next sentence", "previous sentence", "speed up", "slow down" |
| Return to the note being read | Click the note title in the player, or "Read aloud: go to the note being read" |

A selection inside one sentence reads only the selected words. A selection across sentences reads every sentence it touches. In reading view, "Read Aloud from Here" starts at the block that was clicked.

## Design

### The player

The player appears only while something is read. It is a small bar centered at the bottom of the window, above the status bar, and it disappears when reading stops. From left to right it shows the note title (click to go back to the note, or to scroll back to the sentence), previous, play or pause, next, a progress line with the sentence count and the time left, the speed, the voice, then "Back to reading position" when the user has scrolled away, the rating star during an engine trial, a button that shrinks the player into the status bar, and stop.

The status bar item shows a small audio icon and the time left while reading. It toggles the player, so a listener who wants no chrome over the note can shrink the player and keep only that item. The choice is remembered.

Reasons for this placement over the alternatives:

- The status bar alone (the accepted baseline) has room for state and speed but not for previous, next, progress and the voice picker at a size that can be clicked. It stays as the compact form.
- A bar under the tab header belongs to one tab. Reading keeps going when the user switches tabs or notes, so the controls must not vanish with the tab.
- A floating bar is independent of tabs, takes no layout space and is gone when idle. Centered at the bottom it stays clear of the notices in the bottom-right corner.

Each skin draws the player through `--ra-*` tokens, set in `docs/skins/*/theme.css`:

| Skin | Player | Sentence highlight |
| --- | --- | --- |
| Vanilla | Popover surface, rounded, a thin progress line | Accent tint |
| Mosaic | A tile: tile background, tile border, the skin's corner radius and shadow | Accent tint, slightly stronger |
| Editorial | A ruled strip with square corners, the note title in italic serif, a hairline progress rule | A thin accent underline, no fill |
| Instrument | A readout band with square corners, monospace figures and the signal color | Signal tint |

The level glyph next to the title moves while audio plays and stands still when paused; with reduced motion it never moves and the player appears without its slide.

| Token | Default | What it does |
| --- | --- | --- |
| `--ra-bg`, `--ra-border`, `--ra-border-width`, `--ra-radius`, `--ra-shadow`, `--ra-height` | popover values | The bar |
| `--ra-text`, `--ra-text-strong`, `--ra-text-faint`, `--ra-hover` | muted, normal, faint text; hover fill | Text and buttons, for skins whose bar is dark in light mode |
| `--ra-title-font`, `--ra-title-style` | interface font, normal | Note title |
| `--ra-figure-font`, `--ra-figure-size` | interface font, extra small | Count, time left, speed |
| `--ra-track`, `--ra-fill`, `--ra-track-height` | tertiary background, accent, 3px | Progress line |
| `--ra-chip-bg`, `--ra-chip-radius` | secondary background, small radius | Speed and voice buttons |
| `--ra-glyph` | accent | Level glyph |
| `--ra-highlight-bg`, `--ra-highlight-line`, `--ra-highlight-line-width` | accent at 16%, none, 0 | Sentence highlight in the editor and reading view |

### Accessibility

The player is a `toolbar` named "Read aloud". Left and right arrows move between its buttons, Space toggles play, `-` and `=` change speed and Escape returns focus to the editor. Every button has a label, the progress line is a `progressbar` whose value text reads "Sentence 4 of 9, 3:10 left", and a polite live region says "Paused" or "Reading" plus the title when the state changes, never per sentence.

### Highlight and following

The sentence being read is marked in live preview and source mode with a CodeMirror decoration, and in reading view with a CSS custom highlight (`::highlight(read-aloud)`) over the rendered text, so reading view's DOM is never changed. Reading view finds the sentence by its source lines (`.md-section[data-line-start]`) and its visible text; when the rendered text differs (footnote numbers, math), the range runs from the sentence's first words to its last.

The view scrolls to keep the sentence in sight. A wheel, touch or keyboard scroll in that view by the user stops following, and the player then shows "Back to reading position". Clicking it, jumping to a sentence or starting again follows again.

### Edits while reading

The note is read again 250 ms after each change (from the open editor when there is one, so unsaved text counts). The rule: compare the old and new text and find the one region that changed. Sentences wholly outside it keep their audio and highlight, shifted by the length difference. Sentences that touch it are prepared again, and synthesis not yet played for them is cancelled. If the sentence being read was edited, it finishes as it was synthesized and reading continues with the sentence after it in the new text. A sentence typed right after the current one is read next. `src/features/readAloud/player/reanchor.ts` holds the rule and `tests/unit/read_aloud_player.test.ts` and `tests/e2e/read_aloud.spec.ts` test it.

### Playback

Synthesis runs at most two chunks ahead of the chunk being heard, one at a time, in the order they will play. Audio of `pcm` engines plays through Web Audio: each chunk becomes an `AudioBufferSourceNode` started at the exact end time of the previous one, so there is no gap. Pause suspends the audio context and resumes mid-word. Pauses after headings, paragraphs and list items are silence added to the chunk and scale with the speed.

Speed runs from 0.75x to 3x with the pitch kept. The time stretch is WSOLA (waveform-similarity overlap-add, `player/stretch.ts`): 30 ms Hann-windowed frames overlapped by half, each shifted by up to 10 ms to line up with the waveform already written. Speech is mostly periodic, so this keeps voices clear at 1.25x to 2x without the phasiness of a phase vocoder, and it costs a few milliseconds per sentence. Chromium's `preservesPitch` uses the same family of algorithm, but only on media elements, which cannot play a gapless queue of PCM chunks. A rate change mid-sentence continues from the same sample at the new speed. A higher-quality stretcher is a candidate upgrade (see "Not built").

The system voices (Web Speech) play their own audio, so for them speed is the voice's own rate, which sounds natural, and pause and speed changes restart the current sentence.

Media Session handlers map play, pause, stop, next and previous track (next and previous sentence) and seek forward and back. The audio context also feeds a silent media element so macOS can show Now Playing; whether it does is unverified (see "Not verified").

Only one engine holds memory at a time: choosing another releases the first (a helper process is stopped). Switching engine or voice mid-note restarts the current sentence with the new one.

## Engines

### Built in

| Engine | Runs in | Notes |
| --- | --- | --- |
| System voices (`system`) | Renderer, Web Speech | The voices installed in macOS System Settings, Enhanced and Premium voices first. Only voices with `localService` are offered: browsers also list network voices, which would send text to a server. |
| Test tones (`test-tones`) | Renderer | A tone per word with exact durations and word timings. Hidden unless `localStorage['tessera:read-aloud-test-engine']` is `'1'`. |
| Test helper (`test-helper`) | Helper process | The fake helper of the Electron tests (`tests/fixtures/readAloud/fake_helper.mjs`). Offered only by an unpackaged build started with `TESSERA_READ_ALOUD_TEST_HELPER` set to the script. |

The system voices are a `speaker` engine. Of the routes to macOS voices with no new dependency, `speechSynthesis` in the renderer is the only one that works: `AVSpeechSynthesizer` hands out buffers only to native code, and `say` writes audio only to a file (it refuses a pipe), which would put audio on disk. The trade-off: Tessera cannot time-stretch, mix or schedule that audio, so the system voices get the same controls but pause restarts the sentence, and Now Playing may not appear. A small Swift helper on `AVSpeechSynthesizer.write` would bring them into the PCM pipeline as a `helper` engine; it needs a Swift toolchain in the build.

The web build offers the system voices where the browser has Web Speech and hides engines that need the desktop app (helper and main-process engines, and any engine with model files, since only the desktop app can download them).

### The interface

`src/features/readAloud/engines/types.ts` is the contract. An engine receives one prepared chunk and returns mono Float32 PCM at its own sample rate, whole or as a stream of blocks, with optional word timings.

```ts
export type EngineRuntime = 'renderer' | 'main' | 'helper';
export type ChunkPolicy = { kind: 'sentence' } | { kind: 'paragraph'; maxChars: number } | { kind: 'chars'; maxChars: number };

export interface VoiceInfo { id: string; name: string; lang: string; description?: string }
export interface ModelFile { name: string; url: string; bytes: number; sha256: string }
export interface EngineLicense { id: string; summary: string; url?: string }

export interface EngineInfo {
  id: string;
  name: string;
  description: string;
  runtime: EngineRuntime;
  output: 'pcm' | 'speaker';
  voices: VoiceInfo[];
  files: ModelFile[];
  license: EngineLicense;
  chunking: ChunkPolicy;
  usesContext: boolean;
  normalize: boolean;
  sampleRate?: number;
  hidden?: boolean;
}

export interface SynthRequest { text: string; voice: string; context?: { before?: string; after?: string }; signal: AbortSignal }
export interface WordTiming { from: number; to: number; start: number; end: number }
export type SynthEvent = { type: 'audio'; samples: Float32Array; sampleRate: number } | { type: 'words'; words: WordTiming[] };

interface EngineBase {
  readonly info: EngineInfo;
  load(onProgress?: (p: LoadProgress) => void): Promise<void>;
  unload(): Promise<void>;
  voices(): Promise<VoiceInfo[]>;
}
export interface PcmEngine extends EngineBase { readonly kind: 'pcm'; synthesize(req: SynthRequest): AsyncIterable<SynthEvent> }
export interface SpeakerEngine extends EngineBase { readonly kind: 'speaker'; speak(req: SpeakRequest): Promise<void> }
export type Engine = PcmEngine | SpeakerEngine;
```

Fields that shape behavior:

- `chunking`: `sentence` sends one sentence per request. `paragraph` joins the sentences of one paragraph, list item or quote up to `maxChars`, for models whose prosody flattens on single sentences. `chars` may also cross block boundaries with short pauses. A sentence longer than the limit is still one chunk; text preparation splits sentences over 400 characters at a clause boundary.
- `usesContext`: the engine gets the neighboring text in `context` and must not speak it.
- `normalize`: whether Tessera expands numbers and abbreviations before synthesis. The user can override it per engine in settings.
- `runtime`: `renderer` engines run in the page, in a worker or on WebAssembly or WebGPU; `main` engines run in an Electron utility process; `helper` engines run in a separate process that the main process starts.

### Engines outside the renderer

The renderer reaches `main` and `helper` engines through `window.tesseraNative.readAloud` (`engines/native.ts`): `load`, `synthesize` with a request id, events back under that id, and `cancel`. The main process (`electron/readAloud/ipc.ts`) keeps one engine running at a time and takes only an engine id, text and a voice id from the renderer.

A helper is any program that speaks the framed protocol of `electron/readAloud/protocol.ts` on stdin and stdout: each frame is a 4-byte little-endian header length, a 4-byte payload length, a JSON header with a string `t`, then the payload (Float32 little-endian samples for audio). The helper sends `ready` (protocol version, sample rate, voices), answers `load` with `loaded`, streams `audio`, `words` and `done` for each `synth`, stops on `cancel` and exits on `shutdown`. Its stderr goes to the log. The main process starts it with a minimal environment (no proxy variables) and, on macOS, under `sandbox-exec` with a profile that denies all networking, so a helper cannot open a socket even by mistake. `sandbox-exec` is deprecated by Apple but still ships with macOS.

`electron/readAloud/utilityHost.ts` is the same host over an Electron utility process message port, for JavaScript or WebAssembly engines that should not block the main process. It is tested with an in-memory channel; no engine uses it yet.

### Model files

Model files live in the app's data folder (`read-aloud/models/<engine id>/` under Electron's `userData` folder), never in the vault. `electron/readAloud/downloads.ts` downloads them only when the user picks the engine in settings and agrees in a dialog that names every file, its size, its source host and the license. It:

- takes an engine id from the renderer, never a URL, and downloads only the files declared for that engine in `engines/catalog.ts`;
- refuses non-HTTPS URLs, bad file names (no paths), malformed checksums and sizes before any network access;
- follows up to five redirects, only to HTTPS, since model hosts redirect to CDNs;
- resumes a partial file with an HTTP range request, never writes past the declared size, and verifies the SHA-256 before the file counts as present;
- reports progress, can be cancelled (the partial file stays for a resume) and deletes an engine's folder on request;
- hands a renderer engine one file's bytes by engine id and declared name, and only once the file is verified.

### Adding an engine

1. Add its `EngineInfo` to `ENGINE_CATALOG` in `src/features/readAloud/engines/catalog.ts`. Pin model URLs to a revision and record each file's size and SHA-256. Write the license line the user will see.
2. Write the adapter:
   - Renderer engine: a module that returns a `PcmEngine`, registered in the `RENDERER` table of `engines/registry.ts` behind a dynamic `import()`. Read model files with `window.tesseraNative.readAloud.modelFile(engineId, name)`, which returns the bytes of a declared file only after its checksum was verified (the whole file is copied over IPC, which suits files up to a few hundred megabytes), run inference in a worker, and abort promptly on `req.signal`.
   - Helper engine: a program that speaks the protocol, plus a `HostFactory` in the `hosts` table passed to `registerReadAloudIpc` that builds a `HelperHost` with its command and arguments. The factory receives the engine's model folder.
   - Main engine: a `HostFactory` that builds a `UtilityHost` around `utilityProcess.fork`.
3. Pick `chunking`, `usesContext` and `normalize` from how the model behaves, and give each voice a short description.
4. Test it the way `tests/unit/read_aloud_helper.test.ts` tests the fake helper: ready, load, a request with a known sample count, cancel, crash.

Everything else (queue, speed, highlight, settings rows, downloads, ratings) works without engine code.

## Text preparation

Every engine gets the same text, so a trial compares voices and not preprocessing. `text/prepare.ts` parses the note with the editor's Lezer grammar (`@lezer/markdown` with GFM and Tessera's Obsidian extensions), because it gives exact source offsets for every node; reading view's markdown-it parser gives only line ranges. Each spoken unit is one sentence with its source range, its visible text (for highlight) and its speech text.

| Markdown | Spoken as |
| --- | --- |
| Frontmatter | Skipped; optionally the `title` property first |
| Heading | Its text, then a pause; optional "Section:" cue (off) |
| Paragraph | Sentence by sentence, pause at the end |
| List item | Its text, then a short pause; numbered items start "First,", "Second," up to "Tenth," then "Number 11," |
| Task | Its text; optional "Done:" or "To do:" cue (off) |
| Block quote | Its text |
| Callout | "Warning: Title." then the body |
| Table | Automatic (default): row by row as "Header: cell; Header: cell." up to 8 rows and 5 columns, else "Table with N rows and M columns, skipped."; or always rows; or skip |
| Code block | "Code block, Python, 12 lines." (Mermaid "Diagram.", database "Database view.", queries "Query."); optionally read |
| Inline code | Its text |
| Math | "equation"; optionally the source |
| Link, wikilink | The link text or alias, never the URL; a wikilink without alias speaks the note name; a bare URL speaks its domain |
| Embed, image | "Embedded note: Name.", "Image: alt text." or "Image." |
| Footnote | Markers never; definitions optionally, as "Footnote 1: ..." |
| HTML | Tags stripped; comments skipped |
| `%%comment%%`, block id | Skipped |
| Tag | `#project/alpha` speaks "project alpha" |
| Bold, italic, highlight, strikethrough | The text without marks |
| Horizontal rule | A longer pause |
| Emoji | Skipped |
| Web clipper leftovers | Lines that are only "Share", "Tweet", "Advertisement", "Subscribe", "Image credit: ..." and similar, short link-only navigation lists before or after the article, and photo credits; skipped when the setting is on (default) |

Sentence splitting (`text/sentences.ts`) does not break after abbreviations and titles, inside decimals, versions, domains and email addresses, after initials, on an ellipsis followed by a lowercase word, or inside a quotation that continues the sentence.

Normalization (`text/normalize.ts`) is a pure function applied per sentence just before synthesis, with a per-engine switch. It expands numbers, currencies with scale suffixes ("$4.2M" as "four point two million dollars"), percentages and basis points, ordinals, ranges, dates, times, units, versions ("v0.5.0" as "version zero point five point zero"), fractions, symbols, file paths and common abbreviations and initialisms ("e.g.", "Inc.", "Q3", "FY25", "YoY", "M&A", "CEO" spelled as letters). It is English only.

## Settings

Settings > Read aloud lists each engine with its description, size ("Built in" or the download size), license and a Download, Resume download or Delete files button. It also has the voice, the default speed, the volume, number and abbreviation expansion for the chosen engine, highlight and follow on or off, and what to read (tables, code, math, footnotes, section and task cues, the title property, web clipper leftovers). Preferences are stored per vault in `.tessera/settings.json` under `data["read-aloud"]`; a chosen engine that is not available on this device falls back to the system voices with a notice, and never starts a download.

### Engine trial

"Rate voices while listening" adds a star button to the player. It opens a small dialog for a rating from 1 to 5 and an optional comment; the rating records the engine, voice, the title of the note being read and the time. Ratings stay in this device's local storage, outside the vault, until "Export as note" (or the command "Read aloud: export engine trial notes") writes a note with a summary table per engine and voice, sorted by average, followed by every entry.

## Privacy

- Text is prepared and spoken on the device. The system voices list excludes network voices. Helper processes cannot open sockets on macOS.
- Audio exists only in memory: synthesized chunks sit in a cache of at most 48 chunks for the current reading and are dropped when it stops.
- The only network access is a model download the user starts after a dialog that names the files, sizes, source and license, and only to URLs declared in the catalog.
- Ratings stay in local storage until the user exports them into the vault.

## Startup cost

The entry chunk holds only the feature's id, name and description, a `background` stub in `src/features/lazyFeatures.ts`, plus the `read-aloud:` prefix and the `Cmd+K A` default in the keymap. Commands, menus, the settings tab and the status item load after startup from a small chunk (`index.tsx`); the player, text preparation and engines load on first use (`runtime.tsx`).

## Not verified

- How any voice sounds, including the stretch quality at 1.25x to 2x. Tests check sample counts, pitch by zero crossings and continuity, never sound.
- Whether macOS shows Now Playing and routes the media keys for Web Audio output through the silent media element, and for the system voices at all.
- Pause and rate behavior of `speechSynthesis` with Premium voices on macOS; the player restarts the sentence and does not call `pause()`.

## Not built

- Neural engines. A separate trial picks five; each is an adapter as described above.
- Word-level highlight. Engines may return word timings and the player uses them for sentence timing; the highlight stays per sentence.
- A higher-quality time stretch. Signalsmith Stretch (MIT, about 100 KB of WebAssembly) is the candidate if WSOLA sounds rough at 2x and above; it would be a new dependency.
- Starting playback of the first chunk while it is still being synthesized. The interface allows streamed blocks; the player waits for the whole chunk.
- A sleep timer.
- Languages other than English in normalization.
