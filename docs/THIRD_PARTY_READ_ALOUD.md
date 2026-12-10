# Third-party code and models for read aloud

Read aloud ships one third-party runtime with the app and downloads model files only when the user asks. This page lists both, with licenses and the checks made before the dependency was added. `docs/READ_ALOUD.md` describes how they are used.

## Shipped with the app

| Package | Version | License | Maker | What ships |
| --- | --- | --- | --- | --- |
| [`phonon-tts`](https://www.npmjs.com/package/phonon-tts) | 0.8.4 (exact pin) | MIT OR Apache-2.0 | Gradium | The package's JavaScript modules, `wasm/phonon_tts.js` and the single-thread `wasm/phonon_tts_bg.wasm` (5.2 MB), copied unbundled to `assets/lazy/phonon-tts-0.8.4/` (5.6 MB in the desktop app). The web build's output also holds the fallback `wasm/phonon_tts_simd_bg.wasm`. The threaded build is not shipped. |

The package's `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD_PARTY_LICENSES.md` (the licenses of the Rust crates compiled into the WebAssembly file) are copied into the same folder, so every build carries them.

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

## Downloaded when the user asks

Nothing in this table is in the repository or the installer. `electron/readAloud/engineFiles.ts` pins each repository to a revision and lists every file with its size and SHA-256. The files are safetensors, GGUF, ONNX, JSON and plain arrays; none is a pickle.

| Engine | Source on Hugging Face | Revision | License |
| --- | --- | --- | --- |
| Phonon 31M | `gradium/phonon-31m-en` (5 files, 65.1 MB) | `0a1604157a6c659480e779361a61f809451d0d49` | Apache-2.0 |
| Phonon 31M voices | `gradium/phonon-voices` (26 files, 6.4 MB) | `0ee17205f254b5abc43b266c8a0f215565c352f7` | Apache-2.0 |
| Kitten TTS Nano 0.8 | `KittenML/kitten-tts-nano-0.8-int8` | in `engineFiles.ts` | Apache-2.0 |
| Kitten TTS Mini 0.8 | `KittenML/kitten-tts-mini-0.8` | in `engineFiles.ts` | Apache-2.0 |
| Pocket TTS | `kyutai/pocket-tts-without-voice-cloning` | in `engineFiles.ts` | CC-BY-4.0 with Kyutai's prohibited-use policy |
| Kokoro 82M | `onnx-community/Kokoro-82M-v1.0-ONNX` | in `engineFiles.ts` | Apache-2.0 |
| Supertonic 3 | `Supertone/supertonic-3` | in `engineFiles.ts` | OpenRAIL-M |

Phonon's largest file is `model.q8.gguf`: 64,512,352 bytes, SHA-256 `a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae`.
