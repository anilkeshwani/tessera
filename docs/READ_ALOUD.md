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
| `--ra-track`, `--ra-fill`, `--ra-track-height`, `--ra-progress-width` | tertiary background, accent, 3px, 240px | Progress line; its width stays fixed so status text never moves the buttons |
| `--ra-chip-bg`, `--ra-chip-radius` | secondary background, small radius | Speed and voice buttons |
| `--ra-glyph` | accent | Level glyph |
| `--ra-highlight-bg`, `--ra-highlight-line`, `--ra-highlight-line-width` | accent at 16%, none, 0 | Sentence highlight in the editor and reading view |

### Accessibility

The player is a `toolbar` named "Read aloud". Left and right arrows move between its buttons, Space toggles play, `-` and `=` change speed and Escape returns focus to the editor. Stopping or shrinking the player also returns focus to the note. Every button has a label, the progress line is a `progressbar` whose value text reads "Sentence 4 of 9, 3:10 left", and a polite live region says "Paused" or "Reading" plus the title when the state changes, never per sentence.

### Highlight and following

The sentence being read is marked in live preview and source mode with a CodeMirror decoration, and in reading view with a CSS custom highlight (`::highlight(read-aloud)`) over the rendered text, so reading view's DOM is never changed. Reading view finds the sentence by its source lines (`.md-section[data-line-start]`) and its visible text; when the rendered text differs (footnote numbers, math), the range runs from the sentence's first words to its last.

The view scrolls to keep the sentence in sight. A wheel, touch or keyboard scroll in that view by the user stops following, and the player then shows "Back to reading position". Clicking it, jumping to a sentence or starting again follows again.

### Edits while reading

The note is read again 250 ms after each change (from the open editor when there is one, so unsaved text counts). The rule: compare the old and new text and find the one region that changed. Sentences wholly outside it keep their audio and highlight, shifted by the length difference. Sentences that touch it are prepared again, and synthesis not yet played for them is cancelled. If the sentence being read was edited, it finishes as it was synthesized and reading continues with the sentence after it in the new text. A sentence typed right after the current one is read next. `src/features/readAloud/player/reanchor.ts` holds the rule and `tests/unit/read_aloud_player.test.ts` and `tests/e2e/read_aloud.spec.ts` test it.

### Playback

Synthesis runs one chunk at a time, in the order they will play. An engine at least 1.5 times faster than the playback speed stays two chunks ahead of the chunk being heard. A slower engine (`realTimeFactor` below 1.5 times the speed) synthesizes ahead until 90 s of output or 32 chunks are ready, and every engine keeps filling that buffer while the player is paused, so a pause lets a slow engine get ahead. Audio of `pcm` engines plays through Web Audio: each chunk becomes an `AudioBufferSourceNode` scheduled after the previous one. Pause suspends the audio context and resumes mid-word.

The first chunk after a start or a jump plays its audio blocks as they arrive: the player skips the leading silence, holds back the newest 0.3 s so the end can still be trimmed, and plays the rest once the chunk is complete. Leading and trailing silence of streamed blocks is judged against the engine's typical loudness (24 dB below it, at most -45 dBFS), so a quiet engine such as Voxtral keeps the soft ends of its words. If the player later runs dry because the engine fell behind, it waits until 5 s more audio is ready for each time it ran dry in this reading (at most 20 s) and then plays whole chunks, so a slow engine is heard in full sentences and not in pieces. While it waits, the player says "Preparing voice" before any audio has played and "Catching up" after.

The settings list shows how fast each voice lab engine keeps up: the highest playback speed at which it never ran dry after the first 20 s of the lab's two passages, replayed through this buffer from measured synthesis times (`runs/fixes_2026-12-09/` in the lab).

### Chunk cleanup

Every chunk of every `pcm` engine goes through the same steps (`player/polish.ts`, `player/renderChunk.ts`), so a trial compares voices and not levels or pauses:

| Step | Rule |
| --- | --- |
| Edges | Leading and trailing silence is cut to 20 ms before and 50 ms after the speech (frames within 40 dB of the chunk's loudest 10 ms frame and above -60 dBFS), with 5 ms fades. Engines left 10 to 650 ms of silence at sentence edges in the lab. |
| Pauses | The pause a listener hears after a chunk is 500 ms plus the unit's own pause (350 ms after a paragraph, 250 ms after a list item, 600 ms after a heading, 700 ms at a horizontal rule), divided by the speed. The player measures each chunk's quiet lead and tail (frames more than 30 dB below its speech level, the 90th percentile 10 ms frame) and inserts only the rest as silence, so every engine's pauses sound the same length. Without this compensation, listeners heard 0.23 to 0.41 s between sentences depending on the engine, while the engines paused 0.35 to 0.98 s inside multi-sentence chunks; with it, the lab's Qwen3, Voxtral and Breeze renders measure 0.49 to 0.50 s between sentences and 0.84 to 0.86 s between paragraphs, also when sound is defined as within 35 dB of the loudest frame. |
| Trailing fragment | A burst of at most 0.45 s that follows at least 0.3 s of silence and is 10 dB or more below the speech before it is cut. Some models add a stray syllable after a sentence end. A real last word is louder or closer, so it stays. |
| Loudness | One gain per reading brings the running K-weighted, gated loudness (ITU-R BS.1770, as pyloudnorm computes it) to -18 LUFS. One running gain keeps the natural level differences between sentences that a per-chunk gain would flatten. A reading starts from the engine's loudness in the previous reading, or from the catalog's typical level for the engine (`loudness`, measured in the lab: Voxtral speaks at about -34 LUFS, the others at -21.5 to -26), so a first sentence played while it is still being synthesized is already at the matched level. A limiter keeps peaks under 0.95 by lowering the gain for a few milliseconds around each one (5 ms attack, 80 ms release); Voxtral's chunks peak 19 to 24 dB above their level, and capping the whole chunk's gain instead left some of its sentences 8 to 10 dB quieter than the rest. |
| Time limit | One attempt may take 8 s plus three times the chunk's speech time at 15 characters per second (more for an engine slower than real time), and at most 12 s (half the limit for long chunks) between audio blocks. No normal chunk of the 1,084 rendered in the lab at load averages up to 18 exceeded it (the closest, a Breeze sentence, took 32.6 s of its 38 s). Qwen3, Voxtral and Breeze also get a token limit inside the model (`max_tokens`, three times the speech time plus 3 s at their frame rate), so a runaway take stops in the engine. Before the first block only the total limit applies, because Ming and Kokoro send a whole chunk as one block; at load averages of 24 to 50, five Ming sentences took longer than 12 s to arrive. A chunk that runs out of time is replaced by the chime without a retry, the player shows "Skipped a sentence" for 4 s, and a helper engine is restarted, because its single synthesis thread may still be stuck in the model. In the lab, a stalled Qwen3 spent 200 to 1,000 s on single sentences of normal length. |
| Runaway guard | A chunk whose speech runs longer than 3 times its length at 15 characters per second plus 1 s is synthesized again with `attempt: 1` (a different random draw); if it runs away again, a soft 0.35 s chime replaces it. Synthesis stops early once raw audio passes that limit plus 2 s. In the lab's 1,800 measured chunks, normal speech of 20 or more characters stayed under 2.9 times that rate, while laughter and invented speech ran 3.4 to 8 times. |

A streamed chunk is heard before it is complete, so the runaway guard can only stop it partway and play the chime. The guard judges length only. In the final lab samples it fired on none of 594 chunks, while Qwen3 laughed in place of 2 of its 99 sentences and Voxtral added a few seconds of invented speech after about 1 sentence in 100, all at believable lengths. The trailing-fragment cut did not catch Voxtral's additions either, because they run on without a pause. Catching those needs speech recognition on each chunk, which the app does not run.

Speed runs from 0.75x to 3x with the pitch kept. The time stretch is WSOLA (waveform-similarity overlap-add, `player/stretch.ts`): 30 ms Hann-windowed frames overlapped by half, each shifted by up to 10 ms to line up with the waveform already written. Speech is mostly periodic, so this keeps voices clear at 1.25x to 2x without the phasiness of a phase vocoder, and it costs a few milliseconds per sentence. Chromium's `preservesPitch` uses the same family of algorithm, but only on media elements, which cannot play a gapless queue of PCM chunks. A rate change mid-sentence continues from the same sample at the new speed. A higher-quality stretcher is a candidate upgrade (see "Not built").

The system voices (Web Speech) play their own audio, so for them speed is the voice's own rate, which sounds natural, and pause and speed changes restart the current sentence.

Media Session handlers map play, pause, stop, next and previous track (next and previous sentence) and seek forward and back. The audio context also feeds a silent media element so macOS can show Now Playing; whether it does is unverified (see "Not verified").

Only one engine holds memory at a time: choosing another releases the first (a helper process is stopped). Switching engine or voice mid-note restarts the current sentence with the new one, and a paused reading stays paused. The main process starts and stops helpers one at a time, so two helpers never run together, and a load that a later choice replaced ends quietly (it resolves `{ superseded: true }` and the renderer drops it); after any sequence of switches the player shows the last chosen engine loading, then playing.

## Engines

### Built in

| Engine | Runs in | Notes |
| --- | --- | --- |
| System voices (`system`) | Renderer, Web Speech | The voices installed in macOS System Settings, Enhanced and Premium voices first. Only voices with `localService` are offered: browsers also list network voices, which would send text to a server. |
| Test tones (`test-tones`) | Renderer | A tone per word with exact durations and word timings. Hidden unless `localStorage['tessera:read-aloud-test-engine']` is `'1'`. |
| Test helper (`test-helper`) | Helper process | The fake helper of the Electron tests (`tests/fixtures/readAloud/fake_helper.mjs`). Offered only by an unpackaged build started with `TESSERA_READ_ALOUD_TEST_HELPER` set to the script. |
| Phonon 31M (`phonon`) | Renderer, WebAssembly in a Web Worker | The recommended neural engine. The app downloads its model files when the user asks and runs them with the `phonon-tts` package that ships in the app. Desktop app only. See "Phonon in the app window". |
| Other downloadable engines (`kitten-nano`, `kitten-mini`, `pocket`, `kokoro`, `supertonic`) | Helper process | Neural engines whose model files the app downloads when the user asks, together with a Python runtime pack. Tessera ships none of their files and no runtime for them. See "Downloadable engines" and "Runtime packs". |
| Voice lab engines (`lab-ming`, `lab-breeze`, `lab-voxtral`, `lab-qwen3`, `lab-phonon`, `lab-kokoro`, and the engines a folder's `engines.json` describes) | Helper process | Neural engines for the listening trial, run from voice lab folders the user chooses. Tessera bundles none of them. See "Voice lab trial". |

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

A helper is any program that speaks the framed protocol of `electron/readAloud/protocol.ts` on stdin and stdout: each frame is a 4-byte little-endian header length, a 4-byte payload length, a JSON header with a string `t`, then the payload (Float32 little-endian samples for audio). The helper sends `ready` (protocol version, engine id, sample rate, voices; an empty voice list keeps the catalog's), answers `load` with `loaded` (which may carry `loadSeconds`, `mlxActiveGb` and `netAttempts`), streams `audio`, `words` and `done` for each `synth`, answers `cancel` with `cancelled` or `done` (both end the request), and exits on `shutdown` or when stdin closes. A `synth` may carry `attempt: 1` for the retry of a runaway chunk. The full message list is at the top of `electron/readAloud/protocol.ts`; it is the one protocol document for helpers. Its stderr goes to the log. The main process starts it with a minimal environment (no proxy variables) and, on macOS, under `sandbox-exec` with a profile that denies all networking, so a helper cannot open a socket even by mistake. `sandbox-exec` is deprecated by Apple but still ships with macOS.

`electron/readAloud/utilityHost.ts` is the same host over an Electron utility process message port, for JavaScript or WebAssembly engines that should not block the main process. It is tested with an in-memory channel; no engine uses it yet.

### Model files

Model files live in the app's data folder (`read-aloud/models/<engine id>/` under Electron's `userData` folder), never in the vault. `electron/readAloud/downloads.ts` downloads them only when the user chooses Download for the engine in settings and agrees in a dialog that names what is fetched, its size, its source and the license. It:

- takes an engine id from the renderer, never a URL, and downloads only the files declared for that engine: in `engines/catalog.ts`, or for a downloadable engine in `electron/readAloud/engineFiles.ts`;
- refuses non-HTTPS URLs, bad file names, malformed checksums and sizes before any network access. A name is a file or a file in folders (`voices/af_heart.bin`): at most eight parts of letters, digits, `.`, `-` and `_`, none starting with a dot, and no name may also be a folder of another. A folder on the way that is a link is refused, so no write leaves the engine's folder;
- follows up to five redirects, only to HTTPS, since model hosts redirect to CDNs;
- resumes a partial file with an HTTP range request, never writes past the declared size, and verifies the SHA-256 before the file counts as present;
- reports progress, can be cancelled (the partial file stays for a resume) and deletes an engine's folder on request;
- hands a renderer engine one file's bytes by engine id and declared name, and only once the file is verified;
- gives the path and size of a verified file to the route that streams model files to an engine in the app window (see "Phonon in the app window").

### Downloadable engines

Every neural engine stays an option without a hand-built lab folder for its model files: Settings > Read aloud > Neural voices lists each one with its state, and a Download button fetches its files. Phonon is the recommended one and is listed first. Picking an engine that could run on this Mac but is not installed opens the same dialog as its Download button; after the download the engine is the chosen one, so the first neural read is one dialog and then playback. A user who has never chosen an engine also gets Phonon once its files are installed. Nothing is fetched until the user agrees in the dialog, which names each source repository with its pinned revision, the number of files, the size and the license, and for an engine with a runtime pack every part of the pack with its size, license and source. Cancel leaves the choice where it was. The system voices stay the default, and a read with an engine that is not installed falls back to them and never starts a download.

| Engine | Download | Source (Hugging Face, pinned revision) | License | Notes |
| --- | --- | --- | --- | --- |
| Phonon 31M (`phonon`), recommended | 72 MB, 31 files | `gradium/phonon-31m-en`, `gradium/phonon-voices` | Apache-2.0 | The 8-bit GGUF weights (`model.q8.gguf`, 64.5 MB), tokenizer, config and the 25 English voices as safetensors. Runs in the app window on Apple silicon and Intel |
| Kitten TTS Nano 0.8 (`kitten-nano`) | 28 MB, 3 files | `KittenML/kitten-tts-nano-0.8-int8` | Apache-2.0; the front end is GPL-3.0-or-later | ONNX; voices in `voices.npz` (plain arrays, read without pickle) |
| Kitten TTS Mini 0.8 (`kitten-mini`) | 82 MB, 3 files | `KittenML/kitten-tts-mini-0.8` | as Nano | as Nano |
| Pocket TTS (`pocket`) | 350 MB, 23 files | `kyutai/pocket-tts-without-voice-cloning` | CC-BY-4.0 with Kyutai's prohibited-use policy | safetensors; only the 21 voices whose recordings are CC0 or CC-BY-4.0 |
| Kokoro 82M (`kokoro`) | 340 MB, 30 files | `onnx-community/Kokoro-82M-v1.0-ONNX` | Apache-2.0 | ONNX export by the ONNX community organization, not by the model's maker; voices are raw float32 `.bin` files |
| Supertonic 3 (`supertonic`) | 401 MB, 17 files | `Supertone/supertonic-3` | OpenRAIL-M | ONNX; voice styles are JSON; published audio must be labeled as machine generated |

`electron/readAloud/engineFiles.ts` holds each engine's files in the main process: the repository, the revision, and for every file its path, size and SHA-256. Only the files the engine reads are listed. The renderer's `engines/downloadable.ts` holds the descriptions and voices and no file list. Files land in `read-aloud/models/<engine id>/<folder>/<path>` in the app's data folder, where `<folder>` is the name the engine expects (`phonon-31m-en`, `phonon-voices`).

Settings show one of these states per engine (`downloadableState`):

| State | Meaning | Buttons |
| --- | --- | --- |
| Available, with the download size | The Mac can run it and the files are not there | Download, or Resume download after a cancelled or failed one |
| Installed, with the size on disk | Every model file is present and verified and every part of the runtime pack is unpacked; the engine can be chosen | Remove |
| Not for this Mac | The processor is not one the engine lists (`arch`), or macOS is older than its runtime pack needs. The line gives the reason: "it needs Apple silicon" or "it needs macOS 14 or later". On an Intel Mac this is every engine except Phonon | none |
| No chosen voice lab folder can run this engine | An engine with neither a runtime in the app nor a runtime pack, and no lab runtime resolves (see below). No engine in the catalog is in this state | Remove, when files are left |
| The model folder cannot be read | The engine's folder is a link or holds something unexpected | Remove |

The main process refuses a download for an engine that could not run afterwards, and offers an engine to the player only when its files are complete and a runtime resolves. Remove also cancels a download that is running and deletes what a stopped one left. Settings that are reopened during a download show its progress and Cancel again.

#### Phonon in the app window

Phonon needs no Python and no voice lab folder. Its maker, Gradium, publishes the runtime as the npm package `phonon-tts` (pinned at 0.8.4, MIT or Apache-2.0, no dependencies, no install scripts): a Rust inference engine compiled to WebAssembly that runs in a Web Worker and yields 80 ms frames of 24 kHz audio while it synthesizes. `docs/THIRD_PARTY_READ_ALOUD.md` records the package checks and what ships.

- The build copies the package's single-thread files unbundled into `assets/lazy/phonon-tts-<version>/` (`phononAssets` in `vite.config.ts`): its JavaScript modules and `wasm/phonon_tts_bg.wasm` (5.2 MB, 1.6 MB gzip) with the license files, 5.6 MB in all. No chunk holds them, the service worker does not precache them and nothing requests them before the engine is first used. The threaded build is not copied.
- `engines/phonon/engine.ts` is the adapter, in its own lazy chunk. It imports the package from the app's origin at run time and loads it with an explicit list of file URLs, one thread, the CPU backend and the package's own cache off. With those options the package fetches only the URLs it is given; it never asks the Hugging Face API.
- The worker reads the model from `app://tessera/read-aloud-model/phonon/<folder>/<file>`. The `app` protocol handler in `electron/main.ts` passes that path to `modelFile` in `electron/readAloud/ipc.ts`, which streams a file from disk only when it belongs to an engine marked `renderer` in `engineFiles.ts`, is declared there and is recorded as verified with the size it has on disk. Everything else is a 404. The 64.5 MB of weights go from disk to the worker and never enter the window's main thread. The route is on the app's own origin, so the content security policy needs no new source.
- The voice menu comes from the catalog. `voices.jsonl` from the download maps each voice name to its file, and the adapter accepts only file names of the form `voices/<name>.safetensors`. A voice is fetched (256 KB) the first time it is used.
- One sentence is one request. The adapter passes the first 0.48 s of frames through as they arrive and joins later ones into 0.32 s blocks, and the player starts the first sentence while it is still being made. Stop, skip and a voice or engine change abort the stream between frames. Pause is the player's: synthesis of the buffered sentences goes on.
- Speed is the player's time stretch, as for every PCM engine. The runtime has no speed control that keeps pitch.
- The highlight is per sentence. The runtime returns no word timings.
- Tessera expands numbers and abbreviations before synthesis, as for the other downloadable engines; the per-engine setting switches that off.
- A failed stream discards the worker and the next request starts a fresh one. Removing the files or choosing another engine ends the worker.

Measured on an Apple M5 on 2026-12-10 in headless Chromium from the built app's files, on one thread, while the Mac was busy with other work (load average 16): the model loads in 1 to 4 s; first audio of a sentence comes after 20 to 56 ms once the model is loaded and after 1.5 to 3.1 s on the first read after choosing the engine; a 60-character sentence and a 213-character one both synthesize at 4.5 to 7 times real time (5.9 times over six sentences, 5.4 times beside five spinning CPU threads). The window's process peaked at 377 MB while the model loaded and held about 200 MB afterwards. With the Mac far busier (load average 97) the same runtime measured 2.3 to 2.9 times real time.

The web build does not offer Phonon. The engine is listed only when the main process reports it, and a browser has no main process. Running it in the browser would need a second download path there (storage in the origin private file system, a checksum pass over 64.5 MB in the page, quota and eviction handling), and the hosted web app would start fetching from Hugging Face in the user's browser. The package files are in the web build's output all the same, unreferenced, with the plain SIMD fallback that Safari would need.

Threads are off. The threaded build measured 12 to 15 times real time on three threads, and it needs `SharedArrayBuffer`, which a page gets only when it is cross-origin isolated. In the desktop app that means sending `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy` with the app's page and with every worker script. Under `require-corp`, each cross-origin resource the page embeds must opt in: `vault:` responses would need a `Cross-Origin-Resource-Policy` header, the sandboxed diagram frame would need its own embedder policy, images and media loaded from `https:` (allowed by the content security policy) would fail unless their server sends the header or CORS, and `https:` pages in the web viewer and in canvas link cards would not load at all, since ordinary sites send neither header. Under `credentialless` the images and media load without cookies, and the frames load only as credentialless frames, which signs the user out of every embedded site. The PDF worker and the other workers run from the app's origin and would only need the same header. One thread already runs several times faster than playback, so isolation stays off. This list comes from reading the content security policy and the frame code; isolation was never switched on to test it.

#### The runtime seam

Phonon has its runtime in the app, and the other five have a runtime pack (see "Runtime packs"). A downloadable engine with neither would run with the Python environment and helper of a voice lab folder: `runsWith` in `engineFiles.ts` names the lab engines whose helper reads the same files, `labRuntime` in `voiceLab.ts` picks the first one a chosen folder offers with a working environment and helper, and `createLabHost` starts it with `modelDirs` pointing at the downloaded folders in place of the lab's own. The helper runs under the same sandbox profile, with the downloaded folders as its only model folders and networking denied; the app does the download, never the engine. `makeHost` in `ipc.ts` tries an engine's runtime pack first and uses a lab runtime only for an engine that has no pack.

To add a downloadable engine, add its files to `DOWNLOADABLE_ENGINES`, its `EngineInfo` with `downloadable: true` to `DOWNLOADABLE_CATALOG`, and check with a folder that holds only the listed files that the engine loads and speaks. An engine that runs in the app window also sets `renderer: true` in `DOWNLOADABLE_ENGINES` and `runtime: 'renderer'` in its `EngineInfo`, and registers its adapter in the `RENDERER` table.

#### Runtime packs

Kitten Nano and Mini, Kokoro, Supertonic and Pocket TTS run on Python libraries. Download fetches the engine's runtime pack together with its model files, so these engines need no lab folder. Phonon needs no pack: it runs in the app window. Packs are for Apple silicon Macs on macOS 14 or later: ONNX Runtime 1.32 and PyTorch 2.15 publish no Intel Mac wheel, and their Apple silicon wheels need macOS 14. On any other Mac the engine shows "Not for this Mac" with the reason and nothing is downloaded.

A pack is a list of parts in `electron/readAloud/runtimeCatalog.ts`. A part is one archive with its URL, size, SHA-256, unpacked size, file count and license:

- The interpreter: CPython 3.12.14 from the python-build-standalone release `20260814` (`install_only_stripped`, 25 MB), a relocatable build that runs from any folder.
- Wheels: the files PyPI publishes for CPython 3.12 on Apple silicon, or for any platform, at exact versions. spaCy's small English model comes from its GitHub release page. A pack lists the distributions its engine imports while it loads and speaks, and nothing else; no source distribution is accepted, because one would need a build step.
- The engine adapters (`electron/readAloud/voiceLab/pack_engines.py`) and the helper ship inside Tessera.

| Engine | Runtime parts | Download, first engine | Unpacked files | What a later engine adds |
| --- | --- | --- | --- | --- |
| Kitten Nano, Kitten Mini | Python and 17 wheels | 72 MB | 197 MB | The two Kitten engines share every part |
| Kokoro | Python and 40 wheels | 91 MB | 249 MB | 33 MB after Kitten |
| Supertonic | Python and 3 wheels | 58 MB | 165 MB | 52 KB after Kitten or Kokoro |
| Pocket TTS | Python and 24 wheels | 220 MB | 801 MB | 179 MB after the others; the PyTorch wheel is 139 MB of it |

`docs/THIRD_PARTY_READ_ALOUD.md` lists every part with its license.

Parts are stored one folder each, under `read-aloud/runtime/parts/<name>-<version>/` in the app's data folder, so engines share the interpreter and every wheel they have in common (NumPy, ONNX Runtime and others): a second engine fetches only the parts that are not there, and the dialog says how much that is. `RuntimePacks` in `electron/readAloud/runtimePacks.ts` does the work:

- Install. Each missing archive is downloaded by the model download manager (HTTPS, resumable, discarded on a SHA-256 mismatch) into `read-aloud/runtime/archives/`, unpacked into a temporary folder beside its target, given a `part.json` marker with the archive's SHA-256, and renamed into place. The archive is then deleted. Installing runs nothing from the archive: no `pip`, no dependency resolution, no build step and no install script. A wheel is a zip file, and its content is the importable package.
- Unpack. `electron/readAloud/archives.ts` reads zip and tar.gz with `node:zlib` alone. It refuses any entry name that is absolute, holds `..`, a backslash or a control character, or clashes with another entry on a case-insensitive disk. It never creates a symbolic link, hard link or device, strips every mode bit except "executable", writes only new files into a folder it created, and stops at the file count and byte count the catalog records; folders and skipped data are capped as well. It hashes the archive it has open and refuses one that does not match the pinned SHA-256, so an archive changed on disk after its download is not unpacked. Zip members are checked against their CRC-32 and declared size. pip, `ensurepip`, IDLE and Tk are left out of the interpreter, and a wheel's `.data` folder (scripts, headers) is left out too.
- Verify. A part counts as installed when its folder and `content` folder are real folders and its marker names the SHA-256 the catalog pins. The helper cannot change a part: its sandbox allows writes only in its own temp folder.
- Upgrade. A part's folder name holds its version. When an app update pins another version, the engine shows as not installed, Download fetches only the changed parts, and the old folders are deleted.
- Remove. Removing an engine deletes its model files and every part that no other installed engine uses.

`createPackHost` starts the helper as `python3.12 -I -S -B -u tessera_voice_helper.py --engine <adapter> --model-dir <folder> --id <engine id> --site <wheel folder> ...`. `-I` isolates Python from every `PYTHON*` variable and from the user's site folder, `-S` skips `site` so no `.pth` file is run, and `-B` stops it from writing bytecode. The helper appends the wheel folders to `sys.path` itself. The environment holds only `PATH=/usr/bin:/bin`, a private `HOME` and `TMPDIR`, a language setting and the offline switches of the Hugging Face libraries. The process runs under the lab helper's sandbox profile (`voiceLabProfile`): no network, no program except the pack's interpreter, reads limited to that engine's parts, its model folders, the helper code and system libraries, and writes limited to its temp folder. Unlike a lab helper it gets no GPU access, since every pack engine computes on the processor, and it cannot load code from the model folders. The adapters call `onnxruntime.disable_telemetry_events()`; ONNX Runtime 1.32 has a telemetry client, and the sandbox denies it the network in any case.

Measured on an Apple M5 on 2026-12-10 with other work running (load average 14 to 28), from a folder that held only the downloaded model and pack, under the sandbox, five sentences per engine:

| Engine | Times real time | First audio | Load, first run | Load, later runs |
| --- | --- | --- | --- | --- |
| Kitten Nano | 9.2 | 0.3 to 1.3 s | 6.2 s | not measured |
| Kitten Mini | 4.2 | 0.8 to 2.8 s | not measured | 4.4 s |
| Kokoro | 1.3 to 1.8 | 1.8 to 11.4 s | 34 s | 4.4 s |
| Supertonic | 3.7 | 1.0 to 3.6 s | not measured | 1.6 s |
| Pocket TTS | 2.3 to 2.5 | 0.05 to 0.17 s | 54 s | 16 s |

Kitten, Kokoro and Supertonic return a sentence whole, so their first audio is the time to make the sentence. The helper counted no network attempt from Python in any run.

To pin other versions, list the engine's distributions at exact versions, take each wheel's URL, size and SHA-256 from PyPI's JSON API (`https://pypi.org/pypi/<name>/<version>/json`), measure its unpacked size and file count, and check from a folder that holds only the downloaded parts that the engine loads and speaks a varied text under the sandbox. A distribution that an engine imports only for some texts shows up there as an import error.

### Adding an engine

1. Add its `EngineInfo` to `ENGINE_CATALOG` in `src/features/readAloud/engines/catalog.ts`. Pin model URLs to a revision and record each file's size and SHA-256. Write the license line the user will see.
2. Write the adapter:
   - Renderer engine: a module that returns a `PcmEngine`, registered in the `RENDERER` table of `engines/registry.ts` behind a dynamic `import()`. Read model files with `window.tesseraNative.readAloud.modelFile(engineId, name)`, which returns the bytes of a declared file only after its checksum was verified (the whole file is copied over IPC into the window), or let a worker fetch them from the `/read-aloud-model/` route as Phonon does, which keeps large files out of the window's main thread. Run inference in a worker, and abort promptly on `req.signal`.
   - Helper engine: a program that speaks the protocol, plus a `HostFactory` in the `hosts` table passed to `registerReadAloudIpc` that builds a `HelperHost` with its command and arguments. The factory receives the engine's model folder.
   - Main engine: a `HostFactory` that builds a `UtilityHost` around `utilityProcess.fork`.
3. Pick `chunking`, `usesContext` and `normalize` from how the model behaves, and give each voice a short description.
4. Test it the way `tests/unit/read_aloud_helper.test.ts` tests the fake helper: ready, load, a request with a known sample count, cancel, crash.

Everything else (queue, speed, highlight, settings rows, downloads, ratings) works without engine code.

## Voice lab trial

The voice lab is a trial. It loads speech engines from folders the user supplies in Settings > Read aloud > Voice lab trial, in the desktop app on macOS. Tessera bundles none of these engines: no model weights, no Python and no engine runtime ship with the app or sit in its repository. A folder supplies the Python environment, the model weights and, for a folder with `engines.json`, the helper program; for the built-in layout the app carries the helper code it runs. A lab folder's own models are never downloaded by the app; "Downloadable engines" covers the engines whose files the app fetches.

Two kinds of folder exist: the first lab, with six engines the app knows by name (the large Ming, Breeze, Voxtral and Qwen3, plus Phonon and Kokoro on MLX), and a light lab that describes its engines in `engines.json` (see "Lab manifests"). The light lab on the owner's Mac offers seven: Phonon 31M on MLX, Kitten TTS Nano and Mini, Pocket TTS, Supertonic 3, and Kokoro 82M on ONNX Runtime CPU and through Core ML.

### What blocks bundling each engine

Every engine also needs a runtime that Tessera does not ship: a bundled Python with MLX is about 590 MB, PyTorch for Pocket TTS about 600 MB, and a native ONNX Runtime or Core ML runner is not written. The license position on top of that, as the labs read each license file or model card:

| Engine | License | What blocks bundling |
| --- | --- | --- |
| Phonon 31M | Apache-2.0 (weights, tokenizer, voices) | Nothing in the license. Needs an MLX runtime. |
| Kokoro 82M | Apache-2.0 per model card; misaki Apache-2.0, spaCy MIT | Nothing in the license. The Core ML route needs a cache compiled outside the sandbox and peaks near 2.6 GB. |
| Pocket TTS | CC-BY-4.0 with Kyutai's prohibited-use policy; voices CC-BY-4.0 or CC0, four with no stated license | Attribution and the use policy must travel with the weights; the voices without a stated license cannot ship. Needs PyTorch. |
| Kitten TTS Nano and Mini | Weights and `kittenml` Apache-2.0 | The front end loads eSpeak NG and `phonemizer`, both GPL-3.0-or-later, into the helper process. Shipping them puts that helper under the GPL, so a bundle needs another phonemizer or a GPL-compatible helper distributed with source. |
| Supertonic 3 | Code MIT, weights OpenRAIL-M | The weights cannot ship under MIT: a redistributor must bind its users to the license's use restrictions, and published output must be labeled as machine generated. Trial only. |
| Ming 3.0 TTS 0.5B | MIT | Nothing in the license. About 3 GB of memory and near real time on the reference Mac. |
| Qwen3 TTS 1.7B | Apache-2.0 per model card | Nothing in the license. Near real time and about 2 GB. |
| Breeze TTS 2 | BreezeBlue Research and Non-Commercial License | Commercial use is forbidden. Trial only. |
| Voxtral TTS 4B | CC BY-NC 4.0 per model card | Commercial use is forbidden. Trial only. |

Settings show each engine's license id on its row and the license summary in the voice lab list, so the Supertonic labeling duty and Kitten's GPL front end are visible where the engine is chosen.

### Engines

| Engine | Maker | Voices (first is the default) | License | Normalization | Chunks |
| --- | --- | --- | --- | --- | --- |
| Ming 3.0 TTS 0.5B | inclusionAI | US_Emma, UK_George, US_James, UK_Charlotte, US_Stella | MIT | Tessera's (Ming has none and misreads raw numbers) | Sentence |
| Breeze TTS 2 | BreezeBlue | narrator_f, narrator_m (voices designed from a text description) | BreezeBlue Research and Non-Commercial License, trial only | Tessera's | Sentence |
| Voxtral TTS 4B | Mistral AI | neutral_female, neutral_male, casual_female, casual_male, cheerful_female | CC BY-NC 4.0 per model card, trial only | Tessera's (mlx-audio's own Voxtral cleanup then sees no digits) | Sentence |
| Qwen3 TTS 1.7B CustomVoice | Alibaba Cloud (Qwen) | Ryan, Aiden | Apache-2.0 per model card | Tessera's | Sentence |
| Phonon 31M English | Gradium | Hadley, Preston, Everly, Hugh | Apache-2.0 | Tessera's (the runtime has none in mlx-audio) | Sentence |
| Kokoro 82M (reference) | hexgrad | af_heart, bm_george, af_bella, am_michael | Apache-2.0 per model card | Tessera's (its G2P reads digits, but spelled-out text scored better in the lab) | Sentence |

Text is normalized exactly once, by `text/normalize.ts` in the renderer, for every engine; the helper never normalizes. The lab's `normalize_text.py` is not used: the TypeScript normalizer matches its spelled-out reference passages word for word apart from style (`tests/unit/read_aloud_normalize_reference.test.ts`) and covers more cases. The license lines in settings quote the lab's reading of each license file, or of the model card where the repository has none; Breeze and Voxtral carry a "Trial only" mark because their terms forbid commercial use, and a manifest sets the same mark with `trialOnly` (the light lab marks Supertonic and the Core ML variant of Kokoro).

Every engine gets one sentence per call by default (`chunking` in `engines/voiceLabCatalog.ts`), which keeps Ming within its prompt limit and Breeze within a paragraph. The choice rests on a measurement of five engines on two fictional lab passages (260 words each, 13 to 15 sentences) in three modes, through the app's own pipeline (`runs/app_chunking/` in the lab), scored with the lab's local Whisper for word errors and with its join analysis for pauses and pitch:

| Engine | WER sentence / pair / paragraph | First audio, sentence | Notes |
| --- | --- | --- | --- |
| Breeze | 4.0-5.0% / 4.0-5.8% / 4.7-5.0% | 0.45-0.51 s | Its own pause between sentences inside a chunk runs 0.7 to 1.5 s, much longer than the app's gap. |
| Voxtral | 2.0-5.4% / 2.3-4.0% / 1.3-5.0% | 0.33-0.34 s | Paragraph mode was best on one passage and worst on the other. |
| Qwen3 | 3.0-8.3% / 3.3-7.5% / 5.0-9.3% | 0.23-0.31 s | Pair mode triggered the only runaway retry; paragraph mode had the most errors. |
| Kokoro | 2.0-4.3% / 2.0-4.3% / 1.7-4.7% | 0.17-0.21 s | No difference. |
| Ming | 1.7-8.6% / 3.0-7.9% / 2.7-7.2% | 2.9-4.0 s | Ming splits long text into its own pieces of about 24 words, so modes differ little. |

The lab puts the noise floor of this Whisper measure at 1 to 2 points, and no mode won on both passages for any engine. Pitch reset across chunk joins showed no consistent gain from longer chunks either. Longer chunks cost buffer for Breeze, which runs near real time, and give the runaway guard and the cleanup less to work with, so sentences stay the default. Phonon was left out because its runtime splits text into sentences itself. The developer "Chunks" choice keeps the other modes available for listening.

Multi-sentence modes keep the first sentence alone. Breeze, Voxtral and Qwen3 stream, and their first block came 0.24 to 0.67 s after the request whatever the chunk length; Kokoro and Ming return a chunk whole, and their first audio grew with length (Kokoro's median 0.18 s under 80 characters, 0.99 s over 200).

### The folders

Settings > Read aloud > Voice lab trial keeps a list of lab folders: "Choose folder" adds the first, "Add folder" adds more (at most 8), and "Forget folder" removes one. The list is stored in the app's data folder (`read-aloud/voice-lab.json` under Electron's `userData`, `{ "folders": [...] }`; the one-folder `{ "folder": ... }` of earlier versions still reads), never in the vault. Each folder is checked on its own, and each engine runs from the first folder that has it in working order. Removing a folder stops a lab engine that is running and drops that folder's engines from the list.

A folder without `engines.json` must have the built-in lab layout, which `electron/readAloud/voiceLab.ts` checks before offering any engine:

- `helper/tts_helper.py` exists (the lab's own helper, as a sign that this is the lab folder);
- `env/notorch` (and `env/mlx` for Kokoro, which needs spaCy and misaki that only that environment has) has `bin/python` and a `pyvenv.cfg` whose `home` names the base interpreter;
- each engine's folder under `models/` exists and every file in `models/<folder>.manifest.json` is present with its recorded size (sizes only; hashing 12 GB on every check would take minutes).

An engine is listed when its folder passes. Problems show in settings under their folder in plain words, such as "Model folder missing: models/phonon-31m-en".

### Lab manifests

A folder with `engines.json` at its top describes its own engines and the helpers that run them; the built-in layout check does not apply. The light lab (`tessera-tts-lab-light`, with Kokoro, Phonon, Pocket TTS, Supertonic 3 and two Kitten TTS models) is meant to be one. The file comes from a folder the user picked, so `electron/readAloud/labManifest.ts` treats it as untrusted: the schema is closed (an unknown field refuses the engine, or the file at the top level), text is plain and short, and a broken engine is refused on its own while the others still count.

```json
{
  "schema": 1,
  "engines": [
    {
      "id": "light-kitten-mini",
      "name": "Kitten TTS Mini 0.8",
      "maker": "KittenML",
      "description": "Small ONNX model, 24 kHz.",
      "runtime": "ONNX Runtime",
      "languages": ["en-US"],
      "voices": [{ "id": "expr-voice-2-f", "name": "Voice 2", "lang": "en-US", "description": "warm" }],
      "sampleRate": 24000,
      "license": { "id": "Apache-2.0", "summary": "Apache-2.0 (license file in the model repository).", "url": "https://huggingface.co/KittenML/kitten-tts-mini-0.8" },
      "launch": { "env": "light", "script": "helper/tessera_voice_helper.py", "args": ["--engine", "kitten-mini"] },
      "models": ["kitten-tts-mini-0.8"],
      "measured": { "realTimeFactor": 40, "loadedRealTimeFactor": 22, "memoryMb": 310, "firstAudioMs": 90, "measuredOn": "Apple M5, 2026-12-10, load 5 CPU threads + GPU" }
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `id` | Lowercase letters, digits and dashes, 2 to 48 characters, starting with a letter. It may not be an id the app uses (`system`, `lab-kokoro`, `kitten-mini` and the rest of the built-in catalog, which includes the downloadable engines) or one an earlier engine or folder already offers. |
| `name`, `maker`, `description`, `runtime` | Plain text without `<`, `>` or control characters: at most 60, 60, 300 and 32 characters. `maker` and `runtime` may be left out. |
| `languages` | 1 to 16 BCP 47 tags. Without `latinOnly`, an engine whose languages all start with `en` reads only Latin script. |
| `voices` | 1 to 64 voices with distinct `id` (letters, digits, `_`, `.`, `-`), a `name`, a `lang` and an optional short `description`. The first is the default. |
| `sampleRate` | A whole number from 8000 to 192000. |
| `license` | `id` (60 characters), `summary` (400) and an optional `https` `url`. Settings show the id on the engine row and the summary in the voice lab list. |
| `launch` | Either `env` (a folder under `env/` with a `pyvenv.cfg`) and `script`, or `command` (a program inside the lab folder), plus up to 16 `args`. Paths are relative, without `..`, and must resolve inside the lab folder. The helper must sit in a folder of its own (not the lab's top folder), and that folder is all of its code the helper may read. |
| `models` | 1 to 8 folders under `models/`, each with `models/<folder>.manifest.json` as in the built-in layout. The first is passed as `--model-dir`. |
| `measured` | Optional budget: idle and loaded real-time factor, peak memory in MB, median first audio in ms and where it was measured. |
| `normalize`, `latinOnly`, `trialOnly` | Optional booleans. `normalize` defaults to true (Tessera's normalizer runs before the helper). |
| `loudness` | Optional typical loudness in LUFS, from -60 to 0. |
| `chunking` | Optional, and only `"sentence"`. |
| `sandbox` | Optional sandbox allowances by name. The app grants none yet (`SANDBOX_ALLOWANCES` is empty); a name is added only when a real helper run fails on a specific denial, with a probe in `tests/unit/read_aloud_voice_lab_sandbox.test.ts`. Networking is never an allowance. |

The app starts a manifest engine as `env/<env>/bin/python -u <script> <args> --model-dir <models/first> --id <id>`, or `<command> <args> --model-dir <models/first> --id <id>`, under the same profile as the built-in helper. A manifest cannot name a Mach service, an IOKit class or any path outside its folder.

### What a helper must implement

`HelperHost` and `ReadAloudHost` assume nothing about the language of a helper: they start a program, speak the framed protocol on its stdin and stdout and read its stderr as log lines. A Swift, Rust or C++ binary, or an ONNX Runtime or Core ML runner, works when it:

- reads frames from stdin and writes frames to stdout (a 4-byte little-endian header length, a 4-byte payload length, a UTF-8 JSON header with a string `t`, then the payload), with nothing else on stdout;
- sends `ready` first, within 30 s: `{ t: "ready", protocol: 1, engine, sampleRate, voices }` (an empty `voices` keeps the manifest's);
- answers `load` (`modelDir`, optional `voice`) with `loaded` once the model is ready, or `error`; the `modelDir` must equal the `--model-dir` it was started with;
- answers each `synth` (`id`, `text`, `voice`, optional `context`, `attempt`) with `audio` frames (`id`, `seq`, `sampleRate`, payload of mono float32 little-endian samples) and then `done`, or an `error` with the `id`;
- answers `cancel` with `cancelled` (`id`) and sends nothing more for that id;
- exits when stdin closes or on `shutdown`;
- writes no note text to stderr or into error messages: the host withholds lines that quote three words in a row of recent text, or all of a text of one or two words, but a helper should not rely on that;
- needs nothing outside its model folders, its own folder and its interpreter, opens no socket and writes only under `TMPDIR`.

The Python assumptions live in `createLabHost` in `electron/readAloud/voiceLab.ts`, not in the host: an `env` launch resolves `pyvenv.cfg`, runs `python -u` and sets the Hugging Face offline and `PYTHON*` variables. A `command` launch gets only `HOME`, `TMPDIR`, `HF_HOME` and `XDG_CACHE_HOME`, all pointing at its temporary folder. The `loaded` fields `loadSeconds`, `mlxActiveGb` and `netAttempts` are optional; a native helper may leave them out.

### Engine budgets

The owner's rule is that read aloud should offer engines that stay comfortably within the machine's budget. An engine is steady when it makes audio at least 4 times faster than real time beside a background load and peaks under 1 GB (`isComfortable` in `engines/types.ts`). Settings sort lab engines into three standings (`engineStanding`):

| Standing | Rule | Where it is listed |
| --- | --- | --- |
| Steady | Passes `isComfortable`; without figures, a catalog speed of at least 8 times real time (the first lab's Phonon and Kokoro) | Under "Light engines", first, fastest first, with "Steady" before its figures |
| Light | A measured small model that misses the mark | Under "Light engines" after the steady ones, with its figures and the reason ("under 4x beside a load", "over 1 GB"), and no steady claim |
| Heavy | Ming, Breeze, Voxtral and Qwen3 (marked `heavy` in the catalog), any engine measured under 1.5 times real time beside a load or at 2 GB or more, and a manifest engine without figures | The collapsed group "Experimental, may stutter" |

The player's voice menu offers the system voices, the light engines and the engine in use; a heavy engine is chosen in settings.

With the light lab's own figures (a busy Mac at load averages of 25 to 46, then the same with 4 more busy threads), the standings are:

| Engine | Busy Mac | Plus 4 busy threads | Peak memory | Standing |
| --- | --- | --- | --- | --- |
| Phonon 31M (MLX) | 11.2x | 10.7x | 300 MB | Steady |
| Kitten TTS Nano 0.8 | 15.0x | 5.3x | 438 MB | Steady |
| Pocket TTS | 5.0x | 5.6x | 1,064 MB | Light: over 1 GB |
| Kitten TTS Mini 0.8 | 11.2x | 3.7x | 715 MB | Light: under 4x |
| Kokoro 82M (ONNX CPU) | 2.0x | 2.4x | 856 MB | Light: under 4x |
| Supertonic 3 | 2.6x | 1.8x | 660 MB | Light: under 4x |
| Kokoro 82M (Core ML) | not measured | not measured | about 2.6 GB on a long passage | Heavy until measured |

A row shows a lab's figures as "11x real time, 11x beside a load (lab figures)", with where they were measured in its tooltip, and figures measured on this Mac as "16x real time idle, 9x under load". Each row also shows the license id.

A user who has never picked an engine starts with the fastest steady lab engine on offer (`trialDefaultEngine`): Phonon 31M with the light lab, Kokoro with only the first lab, the system voices with no lab. The choice is saved when it is first applied, in settings or at the first read.

"Read aloud: measure engines on this Mac" (the command, or "Measure" in the voice lab settings) measures every available lab engine, one at a time, with reading stopped (`electron/readAloud/measure.ts`). Each engine loads in its sandboxed helper and reads a fixed passage of eight sentences twice: once idle, once beside a load the app starts itself, made of busy Node worker threads on half the cores and, when a built-in lab has `env/mlx`, `gpu_load.py` running matrix products for half of every 100 ms under the helper's sandbox. The app stops the load after each engine, and on quit. The figures (idle and loaded real-time factor, peak memory as the larger of the helper's resident size and the MLX allocation after load, median first audio idle) go to `read-aloud/measured.json` in the app's data folder and replace the catalog's or the manifest's. The "Measure" button stays disabled until the run ends, and open settings then show the figures.

### The helper

`electron/readAloud/voiceLab/` holds the Python helper the app runs: `tessera_voice_helper.py` (the framed protocol), `voice_lab_engines.py` (adapters over mlx-audio, adapted from the lab's `engines.py`) and `netguard.py` (refuses and counts network connections inside the process). The build copies the folder to `dist-electron/voice-lab/`, which electron-builder unpacks from the asar because Python cannot read inside it. The helper:

- runs one engine per process, so switching engine ends the process and frees all of its memory; the lab found that an in-process unload leaves an unexplained footprint of two to three times the MLX memory;
- warms the model up during `load` with one short sentence, which moves 1 to 2 s of first-call cost out of the first sentence;
- sends `cancelled` from its reader thread as soon as it reads a cancel, so the reply never waits for the model; the main process reads stdout continuously, so audio writes never block it;
- exits at once when stdin closes, so it cannot outlive the app even if the app is killed;
- receives text, a voice id and the model folder it was started with, never a vault path.

The main process starts it as `<lab>/env/<env>/bin/python -u <helper>/tessera_voice_helper.py --engine NAME --model-dir DIR --id ENGINE_ID` under `sandbox-exec` with a profile that denies everything it does not list (`voiceLabProfile` in `electron/readAloud/voiceLab.ts`). It may run only the environment's `python` and the interpreter it resolves to, so it cannot start `open`, `defaults`, a shell or any other program. It may read the engine's own model folders (Phonon also reads `models/phonon-voices`), the real paths of the environment and the base interpreter (`uv` keeps it in `~/.local/share/uv/python`), the helper folder, its temporary folder and system folders (frameworks, libraries and the dyld cache, which the loader and Metal need), and it may look up the names of the folders above those. It writes only to its temporary folder. Networking is denied, and so are Apple events and every Mach service except the Metal shader compiler, which keeps preferences, the pasteboard and Launch Services out of reach; MLX also needs the GPU's user clients. Before it starts a helper, the app refuses an interpreter folder that lacks a Python standard library (`lib/python3.X/os.py`) and any folder the helper would read that is or holds the home folder or a vault, because a crafted `pyvenv.cfg` could name any folder. Where `sandbox-exec` is missing the helper does not start. `tests/unit/read_aloud_voice_lab_sandbox.test.ts` runs probes under the profile, and all six engines and the recognition check load and speak under it (`runs/sandbox_check_2026-12-09/` in the lab). On 2026-12-10 all thirteen engines of both labs loaded and read a short passage through `createLabHost` under this profile with no allowance added, no network attempt and no helper left behind; the Core ML variant of Kokoro read its prebuilt cache read only. The environment sets `HOME`, `TMPDIR`, `HF_HOME` and `XDG_CACHE_HOME` to the temporary folder, `HF_HUB_OFFLINE`, `TRANSFORMERS_OFFLINE`, `HF_DATASETS_OFFLINE` and `HF_HUB_DISABLE_TELEMETRY` to 1 and `PYTHONDONTWRITEBYTECODE` to 1, and drops proxy variables.

### Lifecycle

- Opening the voice menu, picking an engine in settings or starting to read loads the engine. After reading stops, the engine stays loaded for 5 minutes, then the renderer releases it and the helper exits.
- Closing the window that loaded the engine stops the helper; quitting the app stops it with `shutdown`, and after 2 s with SIGKILL.
- A helper must say `ready` within 30 s (60 s for the recognition helper), finish `load` within 180 s and answer a recognition check within 60 s; past a deadline the main process kills it and the load or check fails with the reason. The renderer bounds a recognition check at 75 s.
- When a load fails, or the player has waited 240 s at "Preparing voice" (longer than the main process's worst case, so its own message comes first), the player pauses at the sentence with "Press play to try again." and the reason; play starts the engine afresh from that sentence. Two failures say what will help instead: with no voice lab folder chosen, the player says "Choose the voice lab folder in settings." with a Settings link, and play tries again after a folder is chosen; when the engine keeps stopping, reading stops with an error notice and no retry prompt.
- If the helper dies, the request in flight ends with "Voice engine stopped; restarting", the player shows that text, loads the engine again and retries the chunk. The main process waits 0.5, 1, 2 then 4 s before successive restarts within two minutes; at the fifth crash in that window it gives up with "The voice engine keeps stopping".

### Trying chunk sizes

The command "Read aloud: toggle developer options" shows a "Chunks" choice per lab engine in settings: one sentence per call, up to two sentences (at most 320 characters), or a paragraph (at most 600 characters, 400 for Ming). Multi-sentence choices still send the first sentence of a reading alone, so the first audio comes as quickly as with sentences. A rating records the choice in effect.

### Recognition check

With developer options on, settings offer a "Recognition check" for voice lab engines, off by default. Before a chunk plays, the lab's Whisper (`models/whisper-medium.en-mlx`, run from `env/mlx` in its own sandboxed helper started on first use) transcribes it, and `player/recognitionCheck.ts` compares the words with the text: laughter, four or more extra words (and 30% more), fewer than half the words or mostly unrelated words make the take suspect, and a suspect take is synthesized once more. A second suspect take plays anyway. The first chunk of a reading streams while it is synthesized, so it is not checked. The thresholds leave room for numbers heard as words and for Whisper's own errors. In the lab (`runs/fixes_2026-12-09/`), the helper loaded in 1.5 s, transcribed 40 Qwen3 sentences at 13 times real time (median 0.5 s per sentence) and peaked at 2.0 GB resident, at a load average of 12. On 318 Qwen3 and Voxtral takes (120 repeated takes of four failure-prone texts and 198 sentences of the lab passages) labeled by the same Whisper, it flagged 8 of the 12 with laughter or invented words and none of the 299 clean ones (7 were unclear); the labels share its recognizer, so these figures check the thresholds and not recognition. Without the recognition check, Qwen3 and Voxtral takes longer than twice the expected length are synthesized once more (`durationCheck`): this caught 7 of the 12 failures and flagged 3 of 190 clean passage sentences, though 16 of 109 clean repeated takes of the short failure-prone texts. Spectral flatness, voicing, envelope modulation and speech after a late pause each caught 4 or fewer. A token count adds nothing to duration, because Qwen3 and Voxtral emit 12.5 frames per second.

### Listening samples

`scripts/voice_lab_samples.ts` renders passages through the same `HelperHost`, sandbox, text preparation and cleanup as the player and writes the joined audio as WAV files, with per-chunk timing and guard results in the lab's analysis format. It runs on the host with Node, without Electron:

```
npx vite-node scripts/voice_lab_samples.ts -- --lab <lab folder>[,<lab folder>] --out <folder> [--engines lab-ming,light-phonon] [--passages 01_news_feature] [--chunking sentence|pair|paragraph] [--words N] [--tag name]
```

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

Sentence splitting (`text/sentences.ts`) does not break after abbreviations and titles (after "a.m." and "p.m." it breaks only before a word that usually starts a sentence, such as "He" or "The"), inside decimals, versions, domains and email addresses, after initials, on an ellipsis followed by a lowercase word, or inside a quotation that continues the sentence.

The last step before an engine is `text/sanitize.ts`, applied to every unit after normalization: no engine receives list bullets, heading or quote marks, Markdown leftovers (emphasis, code, highlight and link marks, table pipes), emoji, invisible characters, or symbols outside letters, digits, the punctuation of each script and `. , ; : ! ? ' " ( ) - / & % $ € £ ¥ + = @ #`. The system voices receive letters of every script. Engines marked `latinOnly` in the catalog (all voice lab engines, which the helper runs with English front ends) receive no letters outside Latin-1: accented Latin keeps its base letter ("Nguyễn" becomes "Nguyen", "Łódź" becomes "Lodz"), other scripts are dropped, and a sentence with no Latin letters left is skipped, with one notice per reading. Curly quotes become straight, a dash between words becomes a comma, and a unit without an end mark ("Agenda:", a heading) gets a period. In the voice lab, Qwen3 laughed on bullet lines and garbled unpunctuated headings, Voxtral repeated "Agenda:" and Kokoro read characters outside its dictionary as "letter 1ec5".

Normalization (`text/normalize.ts`) is a pure function applied per sentence just before synthesis, with a per-engine switch. It expands numbers, currencies with scale suffixes ("$4.2M" as "four point two million dollars"), percentages and basis points, ordinals, ranges, dates, times, units, versions ("v0.5.0" as "version zero point five point zero"), fractions, symbols, file paths and common abbreviations and initialisms ("e.g.", "Inc.", "Q3", "FY25", "YoY", "M&A", "CEO" spelled as letters). It is English only.

## Settings

Settings > Read aloud lists each engine with its description, size ("Built in" or the download size), license and a Download, Resume download or Delete files button. Under "Neural voices" it lists the downloadable engines with their state and a Download or Remove button (see "Downloadable engines"). It also has the voice, the default speed, the volume, number and abbreviation expansion for the chosen engine, highlight and follow on or off, and what to read (tables, code, math, footnotes, section and task cues, the title property, web clipper leftovers). Preferences are stored per vault in `.tessera/settings.json` under `data["read-aloud"]`; a chosen engine that is not available on this device falls back to the system voices with a notice, and never starts a download.

### Engine trial

"Rate voices while listening" adds a star button to the player. It opens a small dialog for a rating from 1 to 5, an optional kind of content (article, briefing, meeting notes, profile, other) and an optional comment; the rating records the engine, voice, chunk size, playback speed and time. It never records the note's title or text; ratings saved by older builds lose their note title when next loaded. Ratings stay in this device's local storage, outside the vault, until "Export as note" (or the command "Read aloud: export engine trial notes") writes a note with a summary per engine sorted by average (ratings, voices, chunk sizes and speeds used), a section per engine with tables by voice and by kind of content, then every entry.

## Privacy

- Text is prepared and spoken on the device. The system voices list excludes network voices. Helper processes cannot open sockets on macOS, and voice lab helpers cannot read files under the home folder outside their engine's model folders, interpreter and helper code.
- Audio exists only in memory: synthesized chunks sit in a cache of at most 48 chunks for the current reading and are dropped when it stops.
- The only network access is a download the user starts after a dialog that names the files, sizes, source and license, and only to URLs declared in the catalogs: model files from Hugging Face, and runtime pack parts from PyPI and GitHub. Phonon's runtime ships with the app and reads the model from the app's own origin; `tests/e2e/read_aloud_phonon.spec.ts` fails on any request outside it.
- Ratings stay in local storage until the user exports them into the vault.

## Startup cost

The entry chunk holds only the feature's id, name and description, a `background` stub in `src/features/lazyFeatures.ts`, plus the `read-aloud:` prefix and the `Cmd+K A` default in the keymap. Commands, menus, the settings tab and the status item load after startup from a small chunk (`index.tsx`); the player, text preparation and engines load on first use (`runtime.tsx`).

## Not verified

- How the voice lab engines sound, and whether the cleanup sounds natural: the trailing-fragment cut, the 500 ms sentence pause and the loudness match were checked by measurement and speech recognition only.
- Passing the previous sentence as context: no engine in mlx-audio 0.6.10 takes text context (their `generate` functions accept no such argument), so `usesContext` stays false for all six.

- Phonon on an Intel Mac: the WebAssembly runtime does not depend on the processor, and the catalog and the main process allow it there, but no Intel Mac has run it.
- How Phonon's 8-bit weights sound next to the full-precision ones.
- How any voice sounds, including the stretch quality at 1.25x to 2x. Tests check sample counts, pitch by zero crossings and continuity, never sound.
- Whether macOS shows Now Playing and routes the media keys for Web Audio output through the silent media element, and for the system voices at all. A unit test checks the handlers, the play state and the metadata the controller gives the Media Session API; what macOS does with them needs a person at a Mac.
- How the native context menu entries look: the screenshot spec runs in the browser build, which has no native menu.
- Pause and rate behavior of `speechSynthesis` with Premium voices on macOS; the player restarts the sentence and does not call `pause()`.

## Not built

- Runtime packs for Intel Macs: ONNX Runtime 1.32 and PyTorch 2.15 have no Intel Mac wheel.
- A full re-check of unpacked runtime files at every start. A part is trusted by its marker, written after its archive matched the pinned SHA-256.
- Phonon in the web build, and Phonon on more than one thread (see "Phonon in the app window").
- Measuring a downloadable engine on this Mac: "Measure engines" covers voice lab engines only, so the list shows the lab's figures, and for Phonon the figures from the reference Mac.
- Word-level highlight. Engines may return word timings and the player uses them for sentence timing; the highlight stays per sentence.
- A higher-quality time stretch. Signalsmith Stretch (MIT, about 100 KB of WebAssembly) is the candidate if WSOLA sounds rough at 2x and above; it would be a new dependency.
- A sleep timer.
- Languages other than English in normalization.
