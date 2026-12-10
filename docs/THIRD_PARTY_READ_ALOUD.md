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

## Runtime packs downloaded when the user asks

Tessera ships none of the software in this section. The desktop app on an Apple silicon Mac downloads it only when the user chooses Download for a neural voice in Settings > Read aloud and agrees in a dialog that lists the same parts. Each archive comes from its publisher's own distribution point (PyPI, or a GitHub release page), is checked against the SHA-256 recorded in `electron/readAloud/runtimeCatalog.ts`, and is unpacked into the app's data folder. Tessera redistributes nothing: no archive passes through a Tessera server and none is part of the installer. `docs/READ_ALOUD.md`, "Runtime packs", describes the mechanism.

### Licenses that need attention

- **GPL-3.0-or-later, Kitten TTS only.** `phonemizer` and the eSpeak NG library inside `espeakng-loader` are under the GNU General Public License, version 3 or later. The Kitten engines load both into the helper process, which is separate from Tessera and talks to it over a pipe. They are a user-requested download and are never bundled with Tessera, which stays MIT. `espeakng-loader` states no license for its own loader code.
- **LGPL.** `num2words` (Kokoro) is LGPL-2.1. `soundfile` (Kitten) bundles libsndfile, LGPL-2.1-or-later, with its codec libraries; its wheel carries the notices in `licensing/license_notes.md`.
- **MPL-2.0.** `certifi` and `tqdm`.
- **Model licenses** are separate from the runtime and are shown per engine in settings: Kitten and Kokoro Apache-2.0; Pocket TTS CC-BY-4.0 with Kyutai's prohibited-use policy and per-voice recording licenses (only CC0 and CC-BY-4.0 voices are offered); Supertonic 3 under OpenRAIL-M, which restricts some uses, passes those limits on to anyone who receives the model or its output, and requires that published audio be labeled as machine generated. The Supertonic files come from Supertone's own Hugging Face repository.

### Parts

Sizes are the archive's download size. "Used by" names the engines whose pack holds the part; a part is downloaded once and shared.

| Part | Version | License | Used by | Size | Source |
| --- | --- | --- | --- | --- | --- |
| CPython (python-build-standalone) | 3.12.14+20260814 | PSF-2.0, with the licenses of the libraries the build bundles (OpenSSL, SQLite, zlib and others) | Kitten, Kokoro, Supertonic, Pocket | 24,991,356 | GitHub release |
| cffi | 2.1.1 | MIT-0 | Kitten | 184,719 | PyPI |
| cloudpickle | 3.1.3 | BSD-3-Clause | Kitten | 22,399 | PyPI |
| dlinfo | 2.0.0 | MIT | Kitten | 3,654 | PyPI |
| espeakng-loader | 0.2.4 | No license stated for the loader; bundles the eSpeak NG library and data, GPL-3.0-or-later | Kitten | 9,892,565 | PyPI |
| filelock | 4.4.1 | MIT | Kitten, Pocket | 245,478 | PyPI |
| httpx2 | 2.18.1 | BSD-3-Clause | Kitten, Pocket | 99,428 | PyPI |
| huggingface-hub | 2.6.0 | Apache-2.0 | Kitten, Pocket | 867,114 | PyPI |
| idna | 3.21 | BSD-3-Clause | Kitten, Kokoro, Pocket | 69,750 | PyPI |
| joblib | 1.6.0 | BSD-3-Clause | Kitten | 306,115 | PyPI |
| kittenml | 0.9.9 | Apache-2.0 | Kitten | 260,439 | PyPI |
| numpy | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | Kitten, Kokoro, Supertonic, Pocket | 10,749,920 | PyPI |
| onnxruntime | 1.32.0 | MIT | Kitten, Kokoro, Supertonic | 22,519,308 | PyPI |
| phonemizer | 3.6.0 | GPL-3.0-or-later | Kitten | 125,087 | PyPI |
| PyYAML | 6.0.4 | MIT | Kitten, Pocket | 179,510 | PyPI |
| soundfile | 0.14.0 | BSD-3-Clause; bundles libsndfile, LGPL-2.1-or-later, with its codec libraries | Kitten | 1,103,726 | PyPI |
| tqdm | 4.70.1 | MPL-2.0 AND MIT | Kitten, Kokoro, Pocket | 80,199 | PyPI |
| typing-extensions | 4.16.0 | PSF-2.0 | Kitten, Kokoro, Pocket | 45,571 | PyPI |
| addict | 2.4.0 | MIT | Kokoro | 3,832 | PyPI |
| annotated-doc | 0.0.7 | MIT | Kokoro | 5,286 | PyPI |
| annotated-types | 0.8.0 | MIT | Kokoro, Pocket | 13,427 | PyPI |
| blis | 1.3.4 | BSD-3-Clause | Kokoro | 1,310,872 | PyPI |
| catalogue | 2.0.10 | MIT | Kokoro | 17,325 | PyPI |
| certifi | 2026.11.20 | MPL-2.0 | Kokoro, Pocket | 127,913 | PyPI |
| charset-normalizer | 3.5.3 | MIT | Kokoro, Pocket | 388,675 | PyPI |
| click | 8.5.1 | BSD-3-Clause | Kokoro | 126,163 | PyPI |
| confection | 1.3.4 | MIT | Kokoro | 35,961 | PyPI |
| cymem | 2.0.16 | MIT | Kokoro | 49,185 | PyPI |
| en_core_web_sm | 3.8.0 | MIT | Kokoro | 12,806,118 | GitHub release |
| httpx | 0.29.0 | BSD-3-Clause | Kokoro | 73,532 | PyPI |
| Jinja2 | 3.1.6 | BSD-3-Clause | Kokoro | 134,899 | PyPI |
| MarkupSafe | 3.0.4 | BSD-3-Clause | Kokoro | 12,050 | PyPI |
| misaki | 0.9.4 | Apache-2.0 | Kokoro | 3,617,774 | PyPI |
| murmurhash | 1.0.16 | MIT | Kokoro | 30,890 | PyPI |
| num2words | 0.5.14 | LGPL-2.1 | Kokoro | 163,525 | PyPI |
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause | Kokoro | 140,049 | PyPI |
| preshed | 3.0.16 | MIT | Kokoro | 169,578 | PyPI |
| protobuf | 7.37.0 | BSD-3-Clause | Kokoro | 486,514 | PyPI |
| pydantic | 2.14.4 | MIT | Kokoro, Pocket | 494,865 | PyPI |
| pydantic_core | 2.50.5 | MIT | Kokoro, Pocket | 2,111,013 | PyPI |
| Pygments | 2.21.0 | BSD-2-Clause | Kokoro | 1,250,147 | PyPI |
| regex | 2026.12.8 | Apache-2.0 AND CNRI-Python | Kokoro | 504,691 | PyPI |
| requests | 2.34.2 | Apache-2.0 | Kokoro, Pocket | 73,075 | PyPI |
| rich | 15.0.0 | MIT | Kokoro | 310,654 | PyPI |
| shellingham | 1.5.4 | ISC | Kokoro | 9,755 | PyPI |
| spacy | 3.8.18 | MIT | Kokoro | 6,464,884 | PyPI |
| srsly | 2.5.6 | MIT | Kokoro | 690,411 | PyPI |
| thinc | 8.3.14 | MIT | Kokoro | 833,814 | PyPI |
| typer | 0.29.3 | MIT | Kokoro | 121,082 | PyPI |
| typing-inspection | 0.4.5 | MIT | Kokoro, Pocket | 14,874 | PyPI |
| urllib3 | 2.8.0 | MIT | Kokoro, Pocket | 135,717 | PyPI |
| wasabi | 1.1.3 | MIT | Kokoro | 27,880 | PyPI |
| weasel | 1.0.1 | MIT | Kokoro | 51,002 | PyPI |
| supertonic | 1.3.1 | MIT | Supertonic | 51,871 | PyPI |
| mpmath | 1.3.0 | BSD-3-Clause | Pocket | 536,198 | PyPI |
| pocket-tts | 4.0.1 | MIT | Pocket | 100,708 | PyPI |
| safetensors | 0.8.0 | Apache-2.0 | Pocket | 484,562 | PyPI |
| scipy | 1.18.1 | BSD-3-Clause, with the licenses of the libraries it bundles | Pocket | 28,733,332 | PyPI |
| sentencepiece | 0.2.3 | Apache-2.0 | Pocket | 1,426,879 | PyPI |
| sympy | 1.14.0 | BSD-3-Clause | Pocket | 6,299,353 | PyPI |
| tokenizers | 0.23.3 | Apache-2.0 | Pocket | 3,101,381 | PyPI |
| torch | 2.15.0 | Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND ISC AND MIT AND Zlib | Pocket | 138,558,517 | PyPI |

### What is left out on purpose

A pack holds the distributions its engine imports, which is fewer than the packages name as requirements. `kittenml` also lists PyTorch, torchaudio, transformers, librosa, diffusers and others for models Tessera does not offer; the ONNX models import none of them. `onnxruntime` lists `flatbuffers`, `protobuf` and `packaging`, which the Kitten and Supertonic engines never import. `phonemizer` lists `attrs`, `supertonic` lists `soundfile` and `huggingface-hub`, and `pocket-tts` lists `einops`, `fastapi`, `uvicorn`, `typer` and `python-multipart`; speech from local files imports none of these. Each pack was checked by speaking a varied text from a folder that held only its parts. pip, `ensurepip`, IDLE and Tk are not unpacked from the CPython archive.
