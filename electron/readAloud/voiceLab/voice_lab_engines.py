"""Engine adapters over mlx-audio for the voice lab trial.

Adapted from the lab's helper/engines.py. Each adapter turns one prepared chunk of text into float32
mono audio blocks. The app owns chunking and normalization, so nothing here splits or rewrites text.
Model files are read from the folder the app passes in `load`; nothing is fetched at run time.
"""
from __future__ import annotations

import gc
import json
import math
from pathlib import Path

import numpy as np


class Engine:
    name = ""
    sample_rate = 24000
    default_voice = ""
    voice_ids: tuple[str, ...] = ()

    def __init__(self, model_dir: Path, streaming_interval: float = 0.5):
        self.model_dir = model_dir
        self.model = None
        self.streaming_interval = streaming_interval

    def voices(self) -> list[str]:
        return list(self.voice_ids)

    def load(self):
        if self.model is None:
            from mlx_audio.tts.utils import load_model

            self.model = load_model(str(self.model_dir))
            # Some models report their own rate; trust it over the class default.
            sr = getattr(self.model, "sample_rate", None)
            if isinstance(sr, int) and sr > 0:
                self.sample_rate = sr

    def unload(self):
        self.model = None
        gc.collect()
        try:
            import mlx.core as mx

            mx.clear_cache()
        except Exception:  # noqa: BLE001
            pass

    def gen_kwargs(self, voice: str, attempt: int) -> dict:
        return {}

    def frames_per_second(self):
        """Codec frames per second of audio, for engines whose generate takes max_tokens; None otherwise."""
        return None

    def max_tokens(self, text: str):
        """A token budget matching the app's stream limit (polish.ts streamLimitSeconds): 3 times the text
        at 15 characters per second, plus 3 s. A runaway then ends inside the model, not only by cancel."""
        fps = self.frames_per_second()
        if not fps:
            return None
        return max(40, math.ceil(fps * (3 * len(text) / 15 + 3)))

    def synth(self, text: str, voice: str, attempt: int = 0):
        if attempt > 0:
            # A retry after a runaway chunk draws different samples.
            import mlx.core as mx

            mx.random.seed(7919 * attempt + 17)
        kwargs = self.gen_kwargs(voice, attempt)
        cap = self.max_tokens(text)
        if cap is not None:
            kwargs["max_tokens"] = cap
        for r in self.model.generate(text=text, **kwargs):
            a = np.asarray(r.audio, dtype=np.float32).reshape(-1)
            sr = getattr(r, "sample_rate", None)
            if isinstance(sr, int) and sr > 0:
                self.sample_rate = sr
            if a.size:
                yield a


class Breeze(Engine):
    """Breeze has no voice list: each voice is a text description, drawn with a fixed seed per call."""

    name = "breeze"
    DESIGNS = {
        "narrator_f": "A calm, natural woman narrator with a warm, clear, steady voice, reading a long article aloud at an even, unhurried pace.",
        "narrator_m": "A calm, natural man narrator with a warm, clear, steady voice, reading a long article aloud at an even, unhurried pace.",
    }
    default_voice = "narrator_f"
    voice_ids = tuple(DESIGNS)

    def gen_kwargs(self, voice, attempt):
        return dict(voice="S0", instruct=self.DESIGNS[voice], cfg_scale=4, stream=True,
                    streaming_interval=self.streaming_interval, seed=1234 + attempt)

    def frames_per_second(self):
        tok = getattr(self.model, "audio_tokenizer", None)
        rate = getattr(tok, "decode_upsample_rate", None) or getattr(getattr(tok, "decoder", None), "decode_upsample_rate", None)
        return self.sample_rate / rate if rate else None


class Ming(Engine):
    name = "ming"
    sample_rate = 44100
    default_voice = "US_Emma"
    voice_ids = ("US_Emma", "UK_George", "US_James", "UK_Charlotte", "US_Stella")

    def gen_kwargs(self, voice, attempt):
        # The library cuts text into fragments of about 24 words to fit the 512-position prompt.
        kw = dict(voice=voice, stream=True, lang_code="en")
        if attempt > 0:
            kw["temperature"] = 0.3
        return kw


class Voxtral(Engine):
    name = "voxtral"
    default_voice = "neutral_female"
    voice_ids = ("neutral_female", "neutral_male", "casual_female", "casual_male", "cheerful_female")

    def gen_kwargs(self, voice, attempt):
        return dict(voice=voice, stream=True, streaming_interval=self.streaming_interval)

    def frames_per_second(self):
        return 12.5


class Qwen3(Engine):
    name = "qwen3"
    default_voice = "Ryan"
    voice_ids = ("Ryan", "Aiden")

    def gen_kwargs(self, voice, attempt):
        return dict(voice=voice, lang_code="english", stream=True, streaming_interval=self.streaming_interval)

    def frames_per_second(self):
        return 12.5


class Phonon(Engine):
    name = "phonon"
    default_voice = "Hadley"
    voice_ids = ("Hadley", "Preston", "Everly", "Hugh")

    def _voice_file(self, voice: str) -> Path:
        # Voices live next to the model folder, in the lab's models/phonon-voices.
        root = self.model_dir.parent / "phonon-voices"
        for line in (root / "voices.jsonl").read_text().splitlines():
            d = json.loads(line)
            if d.get("name") == voice and d.get("language") == "en":
                path = (root / d["filename"]).resolve()
                if root.resolve() not in path.parents:
                    raise ValueError(f"voice file outside the voices folder: {voice}")
                return path
        raise ValueError(f"unknown voice {voice!r}")

    def gen_kwargs(self, voice, attempt):
        return dict(voice=str(self._voice_file(voice)), stream=True)


class Kokoro(Engine):
    name = "kokoro"
    default_voice = "af_heart"
    voice_ids = ("af_heart", "bm_george", "af_bella", "am_michael")

    def gen_kwargs(self, voice, attempt):
        return dict(voice=voice, lang_code="a" if voice.startswith("a") else "b", speed=1.0)


class WhisperCheck:
    """Speech recognition for the optional per-chunk check: the lab's local Whisper, no network."""

    name = "whisper-check"
    sample_rate = 16000
    default_voice = ""

    def __init__(self, model_dir: Path, streaming_interval: float = 0.5):
        self.model_dir = model_dir
        self.model = None

    def voices(self) -> list[str]:
        return []

    def load(self):
        import mlx_whisper  # noqa: F401  (env/mlx only)

        self.model = str(self.model_dir)
        self.transcribe(np.zeros(16000, dtype=np.float32), 16000)

    def transcribe(self, audio: np.ndarray, sr: int) -> str:
        import mlx_whisper

        if sr != 16000:
            import soxr

            audio = soxr.resample(audio, sr, 16000).astype(np.float32)
        r = mlx_whisper.transcribe(audio, path_or_hf_repo=self.model, language="en", temperature=0.0,
                                   condition_on_previous_text=False, verbose=None)
        return r["text"].strip()


ENGINES = {c.name: c for c in (Breeze, Ming, Voxtral, Qwen3, Phonon, Kokoro)}
CHECKERS = {WhisperCheck.name: WhisperCheck}
