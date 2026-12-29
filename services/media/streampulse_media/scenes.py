"""Finds where shots begin and end.

PySceneDetect finds hard cuts by how fast the picture changes compared with the frames around it, so
one fast camera move is not a cut. A second pass finds fades through black.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .ff import MediaInfo, Progress
from .frames import read

MIN_SHOT_S = 0.4


@dataclass(frozen=True)
class Shot:
    index: int
    start: float
    end: float
    start_frame: int
    end_frame: int  # not included
    kind: str  # how it begins: "start", "cut" or "fade"

    def as_dict(self) -> dict[str, Any]:
        return self.__dict__.copy()


def detect(path: Path, info: MediaInfo, progress: Progress | None = None) -> list[Shot]:
    from scenedetect import AdaptiveDetector, FrameTimecode  # slow to import

    fps, total = float(info.fps), max(1, info.frames)
    gap = max(1, round(MIN_SHOT_S * fps))
    detector = AdaptiveDetector(adaptive_threshold=3.0, min_content_val=15.0, min_scene_len=gap)
    height = min(360, info.height)
    size = (max(2, round(info.width * height / info.height / 2) * 2), height // 2 * 2)
    cuts: set[int] = set()
    light: list[float] = []
    n = 0
    rate = info.fps if info.variable_rate else None
    for n, frame in enumerate(read(path, info, size=size, fps=rate), start=1):
        found = detector.process_frame(FrameTimecode(n - 1, fps), frame[:, :, ::-1])
        cuts.update(getattr(c, "frame_num", c) for c in found)
        # So high that a small title on black counts as a picture, not as part of the fade.
        light.append(float(np.percentile(frame, 99.7)))
        if progress and n % 25 == 0:
            progress(n / total)
    cuts.update(getattr(c, "frame_num", c) for c in detector.post_process(FrameTimecode(n, fps)))
    fades = _fades(np.array(light), gap)
    # A cut next to a fade is the same change seen twice.
    marks = {f: "fade" for f in fades}
    for c in sorted(cuts):
        if all(abs(c - f) > gap for f in fades):
            marks[c] = "cut"
    edges = [0]
    kinds = ["start"]
    for at in sorted(marks):
        if at - edges[-1] >= gap and n - at >= gap:
            edges.append(at)
            kinds.append(marks[at])
    return [
        Shot(i, float(a / info.fps), float(b / info.fps), a, b, kinds[i])
        for i, (a, b) in enumerate(zip(edges, [*edges[1:], n], strict=True))
    ]


def _fades(light: np.ndarray[Any, Any], gap: int, dark: float = 14) -> list[int]:
    """The middle of each dark stretch between two bright ones."""
    out, start = [], None
    for i, v in enumerate(light):
        if v < dark and start is None:
            start = i
        elif v >= dark and start is not None:
            if start > gap:
                out.append((start + i) // 2)
            start = None
    return out
