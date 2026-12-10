"""Voice lab helper: one speech engine per process, speaking the framed protocol of electron/readAloud/protocol.ts.

Usage: python tessera_voice_helper.py --engine NAME --model-dir DIR [--id APP_ENGINE_ID] [--site DIR ...]

Frames are a 4-byte little-endian header length, a 4-byte payload length, a JSON header with a
string "t", then the payload (float32 little-endian samples for audio). The helper exits when stdin
closes, so it never outlives the app. It receives text only and reads no file outside DIR.
"""
import os

# Keep the real stdout for frames; anything a library prints goes to stderr.
_PROTO = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)

for _key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY"):
    os.environ[_key] = "1"
os.environ.pop("HF_TOKEN", None)

import argparse  # noqa: E402
import json  # noqa: E402
import queue  # noqa: E402
import re  # noqa: E402
import struct  # noqa: E402
import sys  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
# A downloaded runtime pack names its wheel folders with --site; they go on the path before any
# engine import, after the standard library. Plain path entries: no .pth file in them is ever run.
_SITES = [sys.argv[i + 1] for i, a in enumerate(sys.argv[:-1]) if a == "--site"]
sys.path.extend(_SITES)
import netguard  # noqa: E402  (refuses and counts any network attempt)

if _SITES:
    import pack_engines as engines  # noqa: E402
else:
    import voice_lab_engines as engines  # noqa: E402

PROTOCOL_VERSION = 1
_wlock = threading.Lock()


def send(header: dict, payload: bytes = b"") -> None:
    data = json.dumps(header, ensure_ascii=False).encode()
    with _wlock:
        _PROTO.write(struct.pack("<II", len(data), len(payload)) + data)
        if payload:
            _PROTO.write(payload)


def read_frames(stream):
    """Yields headers from stdin until it closes."""
    while True:
        prefix = stream.read(8)
        if len(prefix) < 8:
            return
        hlen, plen = struct.unpack("<II", prefix)
        if hlen > (1 << 20) or plen > (64 << 20):
            raise ValueError("frame too large")
        data = stream.read(hlen)
        payload = stream.read(plen) if plen else b""
        if len(data) < hlen or len(payload) < plen:
            return
        cmd = json.loads(data)
        if payload:
            cmd["_payload"] = payload
        yield cmd


def mlx_active_gb():
    try:
        import mlx.core as mx

        return round(mx.get_active_memory() / 1e9, 3)
    except Exception:  # noqa: BLE001
        return None


def _words(text: str) -> list[str]:
    return re.findall(r"[\w']+", text.lower().replace("_", " "))


def quotes(line: str, text: str) -> bool:
    """Same rule as quotesText in host.ts: three words in a row, or all of a text of one or two words."""
    said = _words(text)
    heard = f" {' '.join(_words(line))} "
    if 0 < len(said) < 3:
        return len("".join(said)) >= 4 and f" {' '.join(said)} " in heard
    return any(f" {' '.join(said[i:i + 3])} " in heard for i in range(len(said) - 2))


def scrub(detail: str, texts: list[str]) -> str:
    """Libraries quote their input in errors; the app must not show or log the note's text."""
    for part in texts:
        detail = detail.replace(part, "<text>")
    if any(quotes(detail, part) for part in texts):
        return "detail withheld because it quoted the text being read"
    return detail


class Helper:
    def __init__(self, engine_name: str, model_dir: Path, app_id: str):
        self.app_id = app_id
        self.engine = (engines.ENGINES.get(engine_name) or engines.CHECKERS[engine_name])(model_dir)
        self.model_dir = model_dir
        self.cmds: queue.Queue = queue.Queue()
        self.lock = threading.Lock()
        self.cancelled: set[str] = set()
        self.live: set[str] = set()

    def reader(self):
        try:
            for cmd in read_frames(sys.stdin.buffer):
                t = cmd.get("t")
                if t == "cancel":
                    self.cancel(cmd.get("id"))
                elif t == "shutdown":
                    os._exit(0)
                else:
                    if t in ("synth", "check") and isinstance(cmd.get("id"), str):
                        with self.lock:
                            self.live.add(cmd["id"])
                    self.cmds.put(cmd)
        except Exception as e:  # noqa: BLE001
            send({"t": "log", "message": f"bad frame: {type(e).__name__}"})
        # stdin closed: the app is gone. Leave at once, even inside the model.
        os._exit(0)

    def cancel(self, id_):
        if not isinstance(id_, str):
            return
        with self.lock:
            found = id_ in self.live
            if found:
                self.cancelled.add(id_)
                self.live.discard(id_)
        # Terminal for the id. Sent from the reader thread so it never waits for the model.
        send({"t": "cancelled", "id": id_, "found": found})

    def is_cancelled(self, id_):
        with self.lock:
            return id_ in self.cancelled

    def run(self):
        threading.Thread(target=self.reader, daemon=True).start()
        # Voices are listed by the app's catalog; the helper only checks ids.
        send({"t": "ready", "protocol": PROTOCOL_VERSION, "engine": self.app_id,
              "sampleRate": self.engine.sample_rate, "voices": []})
        while True:
            cmd = self.cmds.get()
            t = cmd.get("t")
            try:
                if t == "load":
                    self.do_load(cmd)
                elif t == "synth":
                    self.do_synth(cmd)
                elif t == "check":
                    self.do_check(cmd)
                else:
                    send({"t": "log", "message": f"unknown message {t!r}"})
            except Exception as e:  # noqa: BLE001
                parts = [p for p in (cmd.get("text"), *(cmd.get("context") or {}).values()) if isinstance(p, str) and p]
                msg = f"{type(e).__name__}: {scrub(str(e), parts)}"[:300]
                if t == "synth" and isinstance(cmd.get("id"), str):
                    if not self.is_cancelled(cmd["id"]):
                        send({"t": "error", "id": cmd["id"], "message": msg})
                    self.forget(cmd["id"])
                else:
                    send({"t": "error", "message": msg})

    def forget(self, id_):
        with self.lock:
            self.live.discard(id_)
            self.cancelled.discard(id_)

    def do_load(self, cmd):
        requested = Path(str(cmd.get("modelDir") or "")).resolve()
        if requested != self.model_dir.resolve():
            raise ValueError("model folder does not match the one this helper was started with")
        if not self.model_dir.is_dir():
            raise FileNotFoundError("Model folder missing")
        t0 = time.perf_counter()
        self.engine.load()
        # The first synthesis compiles kernels and reads voice files; do it now so the first sentence starts fast.
        if hasattr(self.engine, "synth"):
            voice = cmd.get("voice") if cmd.get("voice") in self.engine.voices() else self.engine.default_voice
            for _ in self.engine.synth("Ready.", voice):
                pass
        send({"t": "loaded", "loadSeconds": round(time.perf_counter() - t0, 3), "mlxActiveGb": mlx_active_gb(),
              "netAttempts": len(netguard.ATTEMPTS)})

    def do_check(self, cmd):
        """Transcribes one chunk for the optional recognition check; the app compares it with the text."""
        import numpy as np

        if not hasattr(self.engine, "transcribe") or self.engine.model is None:
            raise RuntimeError("not a recognition helper")
        audio = np.frombuffer(cmd.get("_payload") or b"", dtype="<f4")
        t0 = time.perf_counter()
        text = self.engine.transcribe(audio.astype("float32"), int(cmd.get("sampleRate") or 16000))
        send({"t": "checked", "id": cmd["id"], "text": text, "seconds": round(time.perf_counter() - t0, 3)})
        self.forget(cmd["id"])

    def do_synth(self, cmd):
        id_ = cmd["id"]
        if self.is_cancelled(id_):
            self.forget(id_)
            return
        if self.engine.model is None:
            raise RuntimeError("no model loaded")
        voice = cmd.get("voice") or self.engine.default_voice
        if voice not in self.engine.voices():
            raise ValueError(f"unknown voice {voice!r}")
        text = str(cmd.get("text") or "")
        attempt = int(cmd.get("attempt") or 0)
        t0 = time.perf_counter()
        first, total, seq = None, 0, 0
        gen = self.engine.synth(text, voice, attempt)
        try:
            for arr in gen:
                if self.is_cancelled(id_):
                    break
                if first is None:
                    first = time.perf_counter() - t0
                pcm = arr.astype("<f4").tobytes()
                send({"t": "audio", "id": id_, "seq": seq, "sampleRate": self.engine.sample_rate}, pcm)
                seq += 1
                total += arr.size
        finally:
            gen.close()
        if not self.is_cancelled(id_):
            send({"t": "done", "id": id_, "audioSeconds": round(total / self.engine.sample_rate, 3),
                  "firstAudioSeconds": None if first is None else round(first, 3),
                  "wallSeconds": round(time.perf_counter() - t0, 3), "netAttempts": len(netguard.ATTEMPTS)})
        self.forget(id_)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", required=True, choices=sorted([*engines.ENGINES, *engines.CHECKERS]))
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--id", help="engine id the app uses, echoed in ready")
    ap.add_argument("--site", action="append", default=[], help="wheel folder of a runtime pack")
    args = ap.parse_args()
    Helper(args.engine, Path(args.model_dir), args.id or args.engine).run()


if __name__ == "__main__":
    main()
