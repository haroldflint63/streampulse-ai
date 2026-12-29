"""Speech to text on this computer with faster-whisper. Optional: `pip install .[speech]`."""

import os
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

from .ff import SAFE_INPUT, Cancelled, MediaError, Progress
from .qc import Cue


def available() -> bool:
    from importlib.util import find_spec

    return find_spec("faster_whisper") is not None


@lru_cache(maxsize=1)
def _model() -> Any:
    from faster_whisper import WhisperModel

    return WhisperModel(
        os.environ.get("WHISPER_MODEL") or "base.en", device="cpu", compute_type="int8"
    )


def transcribe(path: Path, start: float = 0, end: float | None = None, progress: Progress | None = None,
               cancelled: Any = None) -> list[dict[str, Any]]:  # fmt: skip
    """Words with their times and how sure the model is."""
    if not available():
        raise MediaError("Captions need the speech extra: pip install '.[speech]'")
    part = ["-ss", f"{start:.3f}", *([] if end is None else ["-t", f"{end - start:.3f}"])]
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin", *part, *SAFE_INPUT, "-i", str(path), "-map", "0:a:0",
         "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"],
        capture_output=True, check=False, timeout=600,
    ).stdout  # fmt: skip
    sound = np.frombuffer(raw[: len(raw) // 4 * 4], np.float32)
    segments, info = _model().transcribe(
        sound, word_timestamps=True, vad_filter=end is None, beam_size=5,
        condition_on_previous_text=False,
    )  # fmt: skip
    words = []
    for s in segments:
        if cancelled and cancelled():
            raise Cancelled
        # Whisper invents words over music. It reports low speech probability when it does.
        if s.no_speech_prob > 0.6 and s.avg_logprob < -0.8:
            continue
        words += [
            {"text": w.word.strip(), "start": round(start + w.start, 3), "end": round(start + w.end, 3),
             "sure": round(w.probability, 3)}
            for w in s.words or []
        ]  # fmt: skip
        if progress:
            progress(min(1.0, s.end / max(0.1, info.duration)))
    return words


def cues(words: list[dict[str, Any]], width: int = 34, longest: float = 3.5) -> list[Cue]:
    """Words into short captions, broken at pauses and the ends of sentences."""
    out: list[Cue] = []
    line: list[dict[str, Any]] = []

    def close() -> None:
        if line:
            out.append(Cue(line[0]["start"], max(line[-1]["end"], line[0]["start"] + 0.4),
                           " ".join(w["text"] for w in line)))  # fmt: skip
            line.clear()

    for w in words:
        if line:
            text = " ".join(x["text"] for x in line)
            if (
                len(text) + 1 + len(w["text"]) > width
                or w["start"] - line[-1]["end"] > 0.6
                or w["end"] - line[0]["start"] > longest
                or text[-1] in ".?!"
            ):
                close()
        line.append(w)
    close()
    for i, c in enumerate(out[:-1]):
        if c.end > out[i + 1].start:
            out[i] = Cue(c.start, out[i + 1].start, c.text)
    return out
