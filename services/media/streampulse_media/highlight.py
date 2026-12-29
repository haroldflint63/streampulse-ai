"""Smart Highlights: one moment, exported in several shapes, with captions and an editable timeline."""

from pathlib import Path
from typing import Any

import numpy as np

from .ff import MediaError, MediaInfo, Progress
from .frames import Writer, read
from .ops import FONTS, frame_size  # noqa: F401  FONTS is used by tests
from .project import Clip, Place, Project, Rate, Track, audio_inputs
from .qc import Cue
from .render import Layer, Placement, Renderer
from .text import TextSpec, draw
from .vision import follow


def crop_path(motion: dict[str, Any], cuts: list[float], start: float, end: float, info: MediaInfo,
              seen: float, times: np.ndarray[Any, Any]) -> np.ndarray[Any, Any] | None:  # fmt: skip
    """Where the middle of the crop is at each time, or None if the whole width fits."""
    share = seen
    if share >= 0.999:
        return None
    rate = motion["rate"]
    a, b = int(start * rate), int(np.ceil(end * rate)) + 1
    local = [c - start for c in cuts if start < c < end]
    centre = follow(motion["subject"][a:b], rate, local, share)
    if not centre:
        return np.full(len(times), 0.5)
    # Hold the value until the next sample across a cut, so the crop never slides through one.
    index = np.clip((times * rate).astype(int), 0, len(centre) - 1)
    out: np.ndarray[Any, Any] = np.interp(times * rate, np.arange(len(centre)), centre)
    for c in local:
        near = np.abs(times - c) < 1 / rate
        out[near] = np.array(centre)[
            np.where(times[near] < c, index[near], np.minimum(index[near] + 1, len(centre) - 1))
        ]
    return out


def export(
    src: Path,
    info: MediaInfo,
    out: Path,
    *,
    start: float,
    end: float,
    shape: str,
    preset: str = "720p",
    motion: dict[str, Any] | None = None,
    cuts: list[float] | None = None,
    cues: list[Cue] | None = None,
    effects: dict[str, Any] | None = None,
    picture: list[float] | None = None,
    progress: Progress | None = None,
    cancelled: Any = None,
) -> dict[str, Any]:
    """One version of the highlight. Captions are timed in the source, not from the cut."""
    if not info.has_video:
        raise MediaError("The video has no picture.")
    width, height = frame_size(preset, shape)
    fps = info.fps
    first, last = round(start * fps), min(info.frames, round(end * fps))
    if last <= first:
        raise MediaError("The highlight is empty.")
    times = np.arange(last - first) / float(fps)
    project = as_project("highlight", "source", info, first, last, width, height)
    audio = audio_inputs(project, {"source": (src, info)}, 0, last - first)
    renderer = Renderer(width, height)
    x0, y0, x1, y1 = picture or (0.0, 0.0, 1.0, 1.0)  # leaves out black bars
    fit = max(width / (info.width * (x1 - x0)), height / (info.height * (y1 - y0)))
    seen = min(x1 - x0, width / (info.width * fit))  # share of the width that is visible
    path = (
        crop_path(motion, cuts or [], first / float(fps), last / float(fps), info, seen, times)
        if motion
        else None
    )  # fmt: skip
    n = 0
    try:
        with Writer(out, (width, height), fps, audio=audio, cancelled=cancelled) as writer:
            frames = (
                read(src, info, start=first / float(fps), fps=fps)
                if info.variable_rate
                else read(src, info, start=max(0.0, (first - 0.5) / float(fps)))
            )
            for n, image in enumerate(frames):
                if n >= last - first:
                    break
                x = 0.5 if path is None else float(path[n])
                left = min(max(x0, x - seen / 2), x1 - seen)
                place = Placement(crop=(left, y0, left + seen, y1), cover=True)
                layers = [Layer(image, effects or {}, place)]
                t = (first + n) / float(fps)
                cue = next((c for c in cues or [] if c.start <= t < c.end), None)
                if cue:
                    # Phones cover the bottom of a tall video with buttons.
                    spec = TextSpec(style="caption", text=cue.text, y=0.72 if height > width else 0.86,
                                    size=1.5 if height > width else 1.25)  # fmt: skip
                    layers.append(Layer(draw(spec, width, height)))
                writer.write(renderer.draw(layers, n, n / float(fps)))
                if progress and n % 5 == 0:
                    progress(n / (last - first))
    finally:
        renderer.close()
    return {
        "width": width,
        "height": height,
        "frames": last - first,
        "follows_subject": path is not None,
        "crop_centre": [round(float(v), 3) for v in path[:: max(1, len(path) // 100)]] if path is not None else None,
    }  # fmt: skip


def as_project(name: str, asset: str, info: MediaInfo, first: int, last: int, width: int, height: int,
               cues: list[Cue] | None = None) -> Project:  # fmt: skip
    """The highlight as an editable timeline."""
    length = last - first
    fps = info.fps
    tracks = [
        Track(id="v1", kind="video", name="Video",
              clips=[Clip(id="main", asset=asset, start=0, length=length, source_in=first,
                          placement=Place(cover=True))])
    ]  # fmt: skip
    texts = []
    for i, c in enumerate(cues or []):
        a, b = max(0, round(c.start * fps) - first), min(length, round(c.end * fps) - first)
        if b > a:
            texts.append(Clip(id=f"cue-{i}", kind="text", start=a, length=b - a,
                              text=TextSpec(style="caption", text=c.text[:300], animate="none")))  # fmt: skip
    if texts:
        tracks.append(Track(id="v2", kind="video", name="Captions", clips=texts))
    return Project(name=name, fps=Rate(num=fps.numerator, den=fps.denominator), width=width,
                   height=height, tracks=tracks)  # fmt: skip
