# Tessera 0.9.0

Tessera 0.9.0 adds NeuTTS Mini 1, a neural voice in six languages, to read aloud on Apple silicon Macs.

## Read aloud

- Settings > Read aloud > Neural voices lists NeuTTS Mini 1 (Neuphonic, 37M parameters). It has 13 voices in English, German, Spanish, French, Italian and Portuguese, and each voice speaks its own language.
- It needs no voice lab folder and no Python. A Download button fetches 89 MB after one dialog that names both sources: the model from `neuphonic/neutts-mini-1` on Hugging Face and the maker's engine library from its `neutts` 2.1.0 package on PyPI. Every file is checked against a pinned size and SHA-256.
- The model is gated. Accept its terms at https://huggingface.co/neuphonic/neutts-mini-1 and run `hf auth login` in a terminal before the download. Tessera reads the saved login (or `HF_TOKEN`), sends it to huggingface.co only and does not store it. Without a login the download stops with a notice that says what to do.
- The engine runs in a sandboxed helper process with no network access. It can read its own files and the model, and cannot read a vault or the Hugging Face login.
- The library returns the time of each word, and reads numbers, dates and symbols itself in each language.
- In a virtual machine on an Apple M5 it made speech 14 to 21 times faster than real time on the CPU, with a peak of 320 MB of memory and the first audio of a sentence after about 40 ms.
- The model and its library are under the NeuTTS Open License 1.1, which allows commercial use only by organizations under 1 million US dollars of annual revenue. Neither ships with Tessera: each user downloads both.

## Fixes

- A sentence with many digits, such as a phone number or a large amount, is no longer replaced by the skip chime with an engine that reads numbers itself.

## Known limits

- NeuTTS Mini 1 runs on Apple silicon only. Intel Macs list it as "Not for this Mac".
- Its Korean, Chinese and Japanese voices, voice cloning and Neural Engine support are left out.
- There is no field in the app for a Hugging Face token: the login comes from `hf auth login` or `HF_TOKEN`.
- Nobody has judged how the voices sound, and the speed is not measured outside a virtual machine.
- A sentence the library refuses, such as one that would take more than 30 s to speak, is skipped without a sound.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files. The [0.8.0 release notes](RELEASE_NOTES_0.8.0.md) describe links through a note's aliases.
