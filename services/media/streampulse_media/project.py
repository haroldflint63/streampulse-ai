"""The studio's timeline, and rendering it.

A project never changes its media. It says which part of which file plays when, and with what effects.
The export reads the originals; the preview uses proxies. Times are whole frames of the timeline.
"""

import itertools
from collections.abc import Iterator
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, Field, field_validator, model_validator

from . import text as captions
from .ff import SAFE_INPUT, MediaError, MediaInfo, Progress
from .frames import Frame, Writer, read
from .render import Layer, Lut, Placement, Renderer, spec


class Rate(BaseModel):
    num: int = Field(gt=0, le=240_000)
    den: int = Field(gt=0, le=1_001)

    @property
    def value(self) -> Fraction:
        return Fraction(self.num, self.den)


class Place(BaseModel):
    crop: tuple[float, float, float, float] = (0, 0, 1, 1)
    position: tuple[float, float] = (0.5, 0.5)
    scale: float = Field(default=1, ge=0.05, le=8)
    angle: float = Field(default=0, ge=-6.3, le=6.3)
    cover: bool = False

    @model_validator(mode="after")
    def _crop(self) -> "Place":
        a, b, c, d = self.crop
        if not (0 <= a < c <= 1 and 0 <= b < d <= 1):
            raise ValueError("crop must be left, top, right, bottom, from 0 to 1")
        return self


class Clip(BaseModel):
    id: str = Field(pattern=r"^[\w-]{1,40}$")
    kind: Literal["media", "text", "color"] = "media"
    asset: str | None = Field(default=None, pattern=r"^[\w-]{1,40}$")
    start: int = Field(ge=0)
    length: int = Field(gt=0)
    source_in: int = Field(default=0, ge=0)  # frame of the source
    speed: float = Field(default=1, ge=0.1, le=8)
    volume: float = Field(default=1, ge=0, le=4)
    opacity: float = Field(default=1, ge=0, le=1)
    effects: dict[str, Any] = Field(default_factory=dict)
    placement: Place = Field(default_factory=Place)
    text: captions.TextSpec | None = None
    color: str = Field(default="#000000", pattern=r"^#[0-9a-fA-F]{6}$")

    @field_validator("effects")
    @classmethod
    def _effects(cls, given: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for k, v in given.items():
            if k == "key_color":
                out[k] = tuple(min(1.0, max(0.0, float(x))) for x in v)[:3]
            elif k == "lut":
                out[k] = str(v)[:64]
            elif k in spec():
                out[k] = min(spec()[k]["max"], max(spec()[k]["min"], float(v)))
            else:
                raise ValueError(f"there is no effect called {k!r}")
        return out


class Track(BaseModel):
    id: str = Field(pattern=r"^[\w-]{1,40}$")
    kind: Literal["video", "audio"]
    name: str = Field(default="", max_length=60)
    muted: bool = False
    clips: list[Clip] = Field(default_factory=list, max_length=500)

    @field_validator("clips")
    @classmethod
    def _in_order(cls, clips: list[Clip]) -> list[Clip]:
        clips = sorted(clips, key=lambda c: c.start)
        for a, b in itertools.pairwise(clips):
            if a.start + a.length > b.start:
                raise ValueError(f"clips {a.id} and {b.id} overlap")
        return clips


class Marker(BaseModel):
    frame: int = Field(ge=0)
    name: str = Field(default="", max_length=120)
    color: str = Field(default="#7c6cff", pattern=r"^#[0-9a-fA-F]{6}$")


class Project(BaseModel):
    version: Literal[1] = 1
    name: str = Field(default="Untitled", max_length=200)
    fps: Rate
    width: int = Field(ge=16, le=4096)
    height: int = Field(ge=16, le=4096)
    tracks: list[Track] = Field(max_length=20)  # the first is at the back
    markers: list[Marker] = Field(default_factory=list, max_length=500)

    @property
    def length(self) -> int:
        return max((c.start + c.length for t in self.tracks for c in t.clips), default=0)

    def assets(self) -> set[str]:
        return {c.asset for t in self.tracks for c in t.clips if c.asset}


def source_frame(clip: Clip, at: int, source: Fraction, timeline: Fraction) -> int:
    """Which frame of the source shows at timeline frame `at`. The preview uses the same sum."""
    moved = Fraction(at - clip.start) / timeline * Fraction(clip.speed).limit_denominator(1000)
    return clip.source_in + int(moved * source + Fraction(1, 1000))


class _Source:
    """Reads one clip forward, repeating or skipping frames to match the timeline."""

    def __init__(self, path: Path, info: MediaInfo, first: int) -> None:
        fps = float(info.fps)
        if info.variable_rate:
            self._frames: Iterator[Frame] = read(path, info, start=first / fps, fps=info.fps)
        else:
            self._frames = read(path, info, start=max(0.0, (first - 0.5) / fps))
        self._at = first - 1
        self._last: Frame | None = None

    def frame(self, n: int) -> Frame | None:
        while self._at < n:
            following = next(self._frames, None)
            if following is None:
                break  # hold the last frame if the file is a little shorter than it says
            self._last, self._at = following, self._at + 1
        return self._last

    def close(self) -> None:
        self._frames.close()  # type: ignore[attr-defined]


def render(
    project: Project,
    media: dict[str, tuple[Path, MediaInfo]],
    out: Path,
    *,
    size: tuple[int, int] | None = None,
    first: int = 0,
    last: int | None = None,
    luts: dict[str, Lut] | None = None,
    crf: int = 18,
    progress: Progress | None = None,
    cancelled: Any = None,
) -> dict[str, Any]:
    """Renders timeline frames `first` up to, not including, `last`."""
    last = min(project.length, last if last is not None else project.length)
    if last <= first:
        raise MediaError("There is nothing on the timeline to render.")
    for asset in project.assets():
        if asset not in media:
            raise MediaError(f"The media {asset} is missing.")
    fps = project.fps.value
    width, height = size or (project.width // 2 * 2, project.height // 2 * 2)
    renderer = Renderer(width, height)
    for name, lut in (luts or {}).items():
        renderer.add_lut(name, lut)
    video = [t for t in project.tracks if t.kind == "video" and not t.muted]
    open_: dict[str, _Source] = {}
    try:
        audio = audio_inputs(project, media, first, last)
        with Writer(out, (width, height), fps, audio=audio, crf=crf, cancelled=cancelled) as writer:
            for n in range(first, last):
                layers = []
                for track in video:
                    clip = next((c for c in track.clips if c.start <= n < c.start + c.length), None)
                    if clip and (layer := _layer(clip, n, fps, media, open_, (width, height))):
                        layers.append(layer)
                for key in [k for k in open_ if not _playing(video, k, n)]:
                    open_.pop(key).close()
                writer.write(renderer.draw(layers, n, float(n / fps)))
                if progress and n % 5 == 0:
                    progress((n - first) / (last - first))
        return {"frames": last - first, "renderer": renderer.name}
    finally:
        for s in open_.values():
            s.close()
        renderer.close()


def _playing(tracks: list[Track], clip_id: str, n: int) -> bool:
    return any(c.id == clip_id and n < c.start + c.length for t in tracks for c in t.clips)


def _layer(clip: Clip, n: int, fps: Fraction, media: dict[str, tuple[Path, MediaInfo]],
           open_: dict[str, _Source], size: tuple[int, int]) -> Layer | None:  # fmt: skip
    p = clip.placement
    placement = Placement(p.crop, p.position, p.scale, p.angle, p.cover)
    opacity = clip.opacity
    image: Any
    if clip.kind == "text":
        if not clip.text:
            return None
        seen, shift = captions.motion(
            clip.text.animate, float((n - clip.start) / fps), float(clip.length / fps)
        )
        opacity *= seen
        placement.position = (p.position[0] + shift, p.position[1])
        image = captions.draw(clip.text, *size)
    elif clip.kind == "color":
        rgb = tuple(int(clip.color[i : i + 2], 16) for i in (1, 3, 5))
        image = np.full((2, 2, 3), rgb, np.uint8)
        placement.cover = True
    else:
        assert clip.asset
        path, info = media[clip.asset]
        if not info.has_video:
            return None
        wanted = source_frame(clip, n, info.fps, fps)
        if clip.id not in open_:
            open_[clip.id] = _Source(path, info, wanted)
        image = open_[clip.id].frame(wanted)
        if image is None:
            return None
    return Layer(image, clip.effects, placement, opacity)


def audio_inputs(
    project: Project, media: dict[str, tuple[Path, MediaInfo]], first: int, last: int
) -> list[str]:
    """FFmpeg arguments that mix the sound of every clip at its place."""
    fps = project.fps.value
    total = float(Fraction(last - first) / fps)
    inputs: list[str] = []
    parts: list[str] = []
    for track in project.tracks:
        for clip in track.clips:
            if track.muted or clip.kind != "media" or not clip.asset or clip.volume == 0:
                continue
            path, info = media[clip.asset]
            begin, end = max(clip.start, first), min(clip.start + clip.length, last)
            if not info.has_audio or begin >= end:
                continue
            speed = clip.speed
            into = float(Fraction(begin - clip.start) / fps) * speed
            start = float(clip.source_in / info.fps) + into
            length = float(Fraction(end - begin) / fps) * speed
            n = len(parts) + 1
            inputs += ["-ss", f"{start:.6f}", "-t", f"{length:.6f}", *SAFE_INPUT, "-i", str(path)]
            delay = round(float(Fraction(begin - first) / fps) * 1000)
            chain = ["aresample=48000", "aformat=channel_layouts=stereo", "asetpts=PTS-STARTPTS"]
            # atempo takes 0.5 to 2 at a time.
            while speed > 2:
                chain.append("atempo=2")
                speed /= 2
            while speed < 0.5:
                chain.append("atempo=0.5")
                speed /= 0.5
            if speed != 1:
                chain.append(f"atempo={speed:.6f}")
            chain += [f"volume={clip.volume:.4f}", f"adelay={delay}:all=1"]
            parts.append(f"[{n}:a:0]{','.join(chain)}[a{n}]")
    if not parts:
        return ["-map", "0:v"]
    mixed = "".join(f"[a{i + 1}]" for i in range(len(parts)))
    graph = ";".join(
        [*parts, f"{mixed}amix=inputs={len(parts)}:normalize=0:duration=longest,apad,"
                 f"atrim=0:{total:.6f},alimiter=limit=0.95:level=disabled[mix]"]
    )  # fmt: skip
    return [*inputs, "-filter_complex", graph, "-map", "0:v", "-map", "[mix]", "-c:a", "aac",
            "-b:a", "192k"]  # fmt: skip
