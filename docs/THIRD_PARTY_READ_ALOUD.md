# Third-party code and models for read aloud

Read aloud ships one third-party speech runtime and one FFI module with the app, and downloads model files and the NeuTTS engine library only when the user asks. This page lists both, with licenses and the checks made before the dependency was added. `docs/READ_ALOUD.md` describes how they are used.

## Shipped with the app

| Package | Version | License | Maker | What ships |
| --- | --- | --- | --- | --- |
| [`phonon-tts`](https://www.npmjs.com/package/phonon-tts) | 0.8.4 (exact pin) | MIT OR Apache-2.0 | Gradium | The package's JavaScript modules, `wasm/phonon_tts.js` and the single-thread `wasm/phonon_tts_bg.wasm` (5.2 MB), copied unbundled to `assets/lazy/phonon-tts-0.8.4/` (5.6 MB in the desktop app). The web build's output also holds the fallback `wasm/phonon_tts_simd_bg.wasm`. The threaded build is not shipped. |
| [`koffi`](https://www.npmjs.com/package/koffi) | 3.6.0 (exact pin) | MIT | Niels Martignène | Only the native module for Apple silicon, `koffi.node` (1.8 MB, from the package's optional dependency `@koromix/koffi-darwin-arm64`), with `LICENSE.txt`, in `dist-electron/neutts/`. The NeuTTS helper loads it to call the engine library; nothing else uses it. |

The `phonon-tts` package's `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD_PARTY_LICENSES.md` (the licenses of the Rust crates compiled into the WebAssembly file) are copied into the same folder, so every build carries them.

Checks made on 2026-12-10 before adding it:

| Check | Result |
| --- | --- |
| Publisher | npm lists Gradium as author. Version 0.8.4 was published by GitHub Actions with a provenance attestation that names the repository `gradium-ai/xn-ptts`, tag `v0.8.4`, commit `c1a88c1a00ca6c8ab4bbf9fd103c179a60d1748b` |
| Official | The model card of `gradium/phonon-31m-en` on Hugging Face, at the revision the app pins, links to that repository and to this npm package |
| Integrity | The tarball's SHA-512 matches the registry entry, the attestation subject and `package-lock.json`; `npm audit signatures` verifies the registry signature and the attestation |
| Dependencies | None |
| Install scripts | None; it was installed with `--ignore-scripts` |
| Files | 35: JavaScript, type declarations, three WebAssembly builds with their glue, license files and a README |
| Network at run time | The code calls `fetch` only for the URLs it is given, for the Hugging Face API when the model is named by repository, and for the browser Cache API when its cache is on. Tessera passes explicit URLs on the app's origin and turns the cache off; `tests/e2e/read_aloud_phonon.spec.ts` fails on any request outside the app's origin |

Checks made on 2026-12-29 before adding `koffi`:

| Check | Result |
| --- | --- |
| Publisher | npm lists one maintainer, koromix, the author named in the package and in its repository `Koromix/koffi`. The release has no provenance attestation |
| Integrity | Both tarballs' SHA-512 match the registry entries and `package-lock.json`; `npm audit signatures` verifies the registry signatures. The copied `koffi.node` has SHA-256 `4bf4b4065698a7345046ecd8f77b1b8b5cbed5c1104b8ed02cd4c97511adaddd` |
| Dependencies | None besides one optional package per platform, each holding a prebuilt native module |
| Install scripts | `koffi` has one, which builds the module from source where no prebuilt one fits. It did not run here; the module comes from the optional package |
| Network at run time | None in the helper: it runs under a sandbox profile that denies all networking |

## Downloaded when the user asks

Nothing in this table is in the repository or the installer. `electron/readAloud/engineFiles.ts` pins each repository to a revision and lists every file with its size and SHA-256. The files are safetensors, GGUF, ONNX, JSON and plain arrays; none is a pickle. The one exception in kind is the NeuTTS package, an archive that holds native code.

| Engine | Source on Hugging Face | Revision | License |
| --- | --- | --- | --- |
| Phonon 31M | `gradium/phonon-31m-en` (5 files, 65.1 MB) | `0a1604157a6c659480e779361a61f809451d0d49` | Apache-2.0 |
| Phonon 31M voices | `gradium/phonon-voices` (26 files, 6.4 MB) | `0ee17205f254b5abc43b266c8a0f215565c352f7` | Apache-2.0 |
| NeuTTS Mini 1 | `neuphonic/neutts-mini-1` (3 files, 78.5 MB), gated | `63e0677cc343cc022d7ed74c61530c768868de39` | NeuTTS Open License 1.1 |
| Kitten TTS Nano 0.8 | `KittenML/kitten-tts-nano-0.8-int8` | in `engineFiles.ts` | Apache-2.0 |
| Kitten TTS Mini 0.8 | `KittenML/kitten-tts-mini-0.8` | in `engineFiles.ts` | Apache-2.0 |
| Pocket TTS | `kyutai/pocket-tts-without-voice-cloning` | in `engineFiles.ts` | CC-BY-4.0 with Kyutai's prohibited-use policy |
| Kokoro 82M | `onnx-community/Kokoro-82M-v1.0-ONNX` | in `engineFiles.ts` | Apache-2.0 |
| Supertonic 3 | `Supertone/supertonic-3` | in `engineFiles.ts` | OpenRAIL-M |

Phonon's largest file is `model.q8.gguf`: 64,512,352 bytes, SHA-256 `a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae`.

### NeuTTS Mini 1

The engine library is not on Hugging Face. It comes from the maker's package `neutts` 2.1.0 on PyPI, file `neutts-2.1.0-py3-none-macosx_11_0_arm64.whl`: 10,864,596 bytes, SHA-256 `db99aa1ba974dfe898a57bd8793dee80a1e4dd4c4c0a1d87296bb3bff03327ff`, at a URL that PyPI derives from the file's hash. The model card links to the package, and the package's metadata names the repository `neuphonic/neutts`, whose `runtime/` folder holds the library's source. The app unpacks `libneutts.dylib` (7.9 MB, ad-hoc signed), the text data and the voices from it and runs none of its Python code.

| Part | License |
| --- | --- |
| Model files and `libneutts` | NeuTTS Open License 1.1 (Neuphonic): use, changes and redistribution are allowed with the license attached; commercial use is licensed only to organizations under 1 million US dollars of annual revenue. The model files include parts of Qwen3-TTS, Apache-2.0 |
| Libraries compiled into `libneutts` | ggml and code adapted from llama.cpp (MIT), a trimmed ICU 78.3 (Unicode License v3), a tokenizer adapted from SentencePiece (Apache-2.0), jieba and pypinyin with their data (MIT), Open JTalk and MeCab (BSD 3-Clause) and two functions from Arm's Optimized Routines (MIT), as the package's `THIRD_PARTY_NOTICES.md` records |
| Built-in voices | Encoded from recordings of FLEURS and the VCTK Corpus, both CC BY 4.0 |

Tessera is GPL-3.0 and the NeuTTS license restricts commercial use, so neither the model nor the library is in the repository or the installer: each user downloads both, after accepting the maker's terms on the model page, and the library runs in a separate process. The model card asks that voices be cloned only with the speaker's permission; Tessera does not offer cloning.
