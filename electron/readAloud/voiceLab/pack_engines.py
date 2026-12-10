"""Engine adapters for the downloaded runtime packs: Kitten TTS, Kokoro, Supertonic and Pocket TTS.

Each adapter turns one prepared chunk of text into float32 mono audio blocks, from the model folder
the app passes in. Libraries come from the pack's wheel folders, which the helper puts on the path
before this module is imported. Nothing is fetched at run time, and voice files are read without
pickle: `.npz` through numpy's default (allow_pickle=False), raw `.bin` arrays, JSON and safetensors.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np


def _onnxruntime():
    import onnxruntime as ort

    # The sandbox denies networking anyway; this keeps the library from trying.
    try:
        ort.disable_telemetry_events()
    except Exception:  # noqa: BLE001
        pass
    return ort


class Engine:
    sample_rate = 24000
    default_voice = ""

    def __init__(self, model_dir: Path):
        self.root = Path(model_dir)
        self.model = None

    def voices(self) -> list[str]:
        return [self.default_voice]

    def _load_model(self):
        raise NotImplementedError

    def load(self):
        if self.model is None:
            self.model = self._load_model()

    def synth(self, text: str, voice: str, attempt: int = 0):
        raise NotImplementedError


class Kitten(Engine):
    """Kitten TTS 0.8 through KittenML's `kittenml` package on ONNX Runtime's CPU kernels.

    The text front end is phonemizer with the eSpeak NG library from `espeakng-loader`, both
    GPL-3.0-or-later, loaded into this helper process.
    """

    default_voice = "Jasper"
    VOICES = ("Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo")

    def voices(self):
        return list(self.VOICES)

    def _load_model(self):
        _onnxruntime()
        from kittenml.kittentts_legacy.onnx_model import KittenTTS_1_Onnx

        cfg = json.loads((self.root / "config.json").read_text())
        return KittenTTS_1_Onnx(
            model_path=str(self.root / Path(cfg["model_file"]).name),
            voices_path=str(self.root / Path(cfg["voices"]).name),
            speed_priors=cfg.get("speed_priors", {}),
            voice_aliases=cfg.get("voice_aliases", {}),
            backend="cpu",
        )

    def synth(self, text, voice, attempt=0):
        # clean_text expands numbers, currencies and abbreviations, the package default.
        for block in self.model.generate_stream(text, voice=voice, speed=1.0, clean_text=True):
            block = np.asarray(block, dtype=np.float32).reshape(-1)
            if block.size:
                yield block


class Kokoro(Engine):
    """Kokoro-82M (the onnx-community export) on ONNX Runtime's CPU kernels.

    Voices are raw float32 arrays of shape (510, 1, 256). The front end is misaki's English G2P with
    spaCy `en_core_web_sm` and no espeak fallback, so a word misaki cannot spell is dropped.
    """

    default_voice = "af_heart"
    MAX_TOKENS = 510

    def __init__(self, model_dir):
        super().__init__(model_dir)
        self.g2p = {}
        self.vocab = None
        self.styles = {}

    def voices(self):
        names = sorted(p.stem for p in (self.root / "voices").glob("*.bin"))
        return [n for n in names if n[:2] in ("af", "am", "bf", "bm") and "_" in n]

    def _load_model(self):
        ort = _onnxruntime()
        self.vocab = json.loads((self.root / "tokenizer.json").read_text())["model"]["vocab"]
        options = ort.SessionOptions()
        options.log_severity_level = 3
        return ort.InferenceSession(str(self.root / "onnx" / "model.onnx"), sess_options=options, providers=["CPUExecutionProvider"])

    def _g2p(self, voice):
        lang = "b" if voice.startswith("b") else "a"
        if lang not in self.g2p:
            from misaki import en

            self.g2p[lang] = en.G2P(trf=False, british=(lang == "b"), fallback=None)
        return self.g2p[lang]

    def _style(self, voice):
        if voice not in self.styles:
            self.styles[voice] = np.fromfile(self.root / "voices" / f"{voice}.bin", dtype="<f4").reshape(-1, 1, 256)
        return self.styles[voice]

    def _pieces(self, text, voice):
        """Phoneme token lists of at most MAX_TOKENS, split at a word boundary when a chunk is too long."""
        phonemes, _ = self._g2p(voice)(text)
        tokens = [self.vocab[c] for c in phonemes if c in self.vocab]
        if len(tokens) <= self.MAX_TOKENS:
            return [tokens]
        words = text.split()
        if len(words) < 2:
            return [tokens[: self.MAX_TOKENS]]
        mid = len(words) // 2
        return self._pieces(" ".join(words[:mid]), voice) + self._pieces(" ".join(words[mid:]), voice)

    def synth(self, text, voice, attempt=0):
        style = self._style(voice)
        for tokens in self._pieces(text, voice):
            if not tokens:
                continue
            ref = style[min(len(tokens), style.shape[0] - 1)]
            ids = np.array([[0, *tokens, 0]], dtype=np.int64)
            wav = self.model.run(None, {"input_ids": ids, "style": ref.astype(np.float32), "speed": np.array([1.0], dtype=np.float32)})[0]
            yield np.asarray(wav, dtype=np.float32).reshape(-1)


class Supertonic(Engine):
    """Supertonic 3 through Supertone's `supertonic` package on ONNX Runtime's CPU kernels.

    Voice styles are JSON. The package's own Unicode processor is the text front end.
    """

    sample_rate = 44100
    default_voice = "F1"
    STEPS = 8  # the package default
    SPEED = 1.05  # the package default

    def __init__(self, model_dir):
        super().__init__(model_dir)
        self.styles = {}

    def voices(self):
        return sorted(p.stem for p in (self.root / "voice_styles").glob("*.json"))

    def _load_model(self):
        _onnxruntime()
        from supertonic.loader import load_model

        model = load_model(self.root, auto_download=False)
        self.sample_rate = model.sample_rate
        return model

    def _style(self, voice):
        if voice not in self.styles:
            from supertonic.loader import load_voice_style_from_json_file

            self.styles[voice] = load_voice_style_from_json_file(self.root / "voice_styles" / f"{voice}.json")
        return self.styles[voice]

    def synth(self, text, voice, attempt=0):
        if attempt:
            np.random.seed(7919 * attempt + 17)
        wav, duration = self.model([text], self._style(voice), total_step=self.STEPS, speed=self.SPEED, lang="en")
        n = int(float(np.asarray(duration).reshape(-1)[0]) * self.sample_rate)
        yield np.asarray(wav, dtype=np.float32).reshape(-1)[:n]


class Pocket(Engine):
    """Pocket TTS through Kyutai's `pocket-tts` package on PyTorch's CPU kernels.

    Runs the weights Kyutai publishes without voice cloning. Each voice is a precomputed safetensors
    state from the model folder. The package's English config names remote paths, so a copy with
    local paths is written to the helper's temp folder.
    """

    default_voice = "alba"

    def __init__(self, model_dir):
        super().__init__(model_dir)
        self.lang_dir = self.root / "languages" / "english"
        self.states = {}

    def voices(self):
        return sorted(p.stem for p in (self.lang_dir / "embeddings").glob("*.safetensors"))

    def _load_model(self):
        import yaml
        from pocket_tts import TTSModel
        from pocket_tts.models.tts_model import CONFIGS_DIR

        weights = str(self.lang_dir / "model.safetensors")
        cfg = yaml.safe_load((CONFIGS_DIR / "english.yaml").read_text())
        cfg["weights_path"] = weights
        cfg["weights_path_without_voice_cloning"] = weights
        cfg["flow_lm"]["lookup_table"]["tokenizer_path"] = str(self.lang_dir / "tokenizer.json")
        local = Path(os.environ["TMPDIR"]) / "pocket_english_local.yaml"
        local.write_text(yaml.safe_dump(cfg))
        return TTSModel.load_model(config=str(local))

    def _state(self, voice):
        if voice not in self.states:
            self.states[voice] = self.model.get_state_for_audio_prompt(self.lang_dir / "embeddings" / f"{voice}.safetensors")
        return self.states[voice]

    def synth(self, text, voice, attempt=0):
        state = self._state(voice)
        if attempt:
            import torch

            torch.manual_seed(7919 * attempt + 17)
        for block in self.model.generate_audio_stream(state, text):
            block = block.detach().cpu().numpy().astype(np.float32).reshape(-1)
            if block.size:
                yield block


ENGINES = {"kitten": Kitten, "kokoro": Kokoro, "supertonic": Supertonic, "pocket": Pocket}
CHECKERS: dict = {}
