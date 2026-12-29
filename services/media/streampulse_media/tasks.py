"""Every kind of job. A job is a name and checked settings; it can never carry code or a command."""

import json
from collections.abc import Callable
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import highlight as highlights
from . import ops, otio_io, qc, quality, scenes, speech, vision
from .ff import SAFE_INPUT, Cancelled, MediaError, MediaInfo
from .files import Files
from .frames import Writer, read
from .jobs import job_key
from .project import Project, Rate
from .project import render as render_project
from .render import Layer, Lut, Renderer, read_cube
from .settings import Settings
from .store import Store

Preset = Literal["4k", "1080p", "720p", "480p", "360p"]
Shape = Literal["16:9", "9:16", "1:1", "4:5"]
ASSET = r"^[0-9a-f]{16}$"


@dataclass
class Context:
    folder: Path
    files: Files
    store: Store
    settings: Settings
    cancelled: Callable[[], bool]
    report: Callable[..., None]
    log: Callable[[str], None]

    def media(self, asset: str) -> tuple[Path, MediaInfo]:
        row = self.store.asset(asset)
        path = self.files.fetch(asset)
        if not row or not path.exists():
            raise MediaError(f"The media {asset} is not in the library any more.")
        return path, MediaInfo(**row["info"])

    def picture(self, asset: str) -> tuple[Path, MediaInfo]:
        path, info = self.media(asset)
        if not info.has_video:
            raise MediaError("This file has no picture.")
        return path, info

    def tool(self) -> ops.Tool:
        return ops.Tool(self.cancelled, self.log, self.settings.job_timeout_s)

    def part(self, a: float, b: float) -> Callable[[float], None]:
        """Progress of one step, as a share of the whole job."""
        return lambda p: self.report(a + (b - a) * p)

    def analysis(self, asset: str, a: float = 0, b: float = 1) -> dict[str, Any]:
        """Shots and motion. Reused from the upload's preparation when that has finished."""
        done = self.files.restore(job_key("prepare", {"asset": asset})) / "analysis.json"
        if done.exists():
            data: dict[str, Any] = json.loads(done.read_text())
            return data
        return analyse(self, asset, a, b)

    def lut(self, lut_id: str) -> Lut:
        return read_cube(self.files.lut(lut_id))


class Params(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OneAsset(Params):
    asset: str = Field(pattern=ASSET)


class Span(OneAsset):
    start: float = Field(ge=0)
    end: float = Field(gt=0)

    @model_validator(mode="after")
    def _order(self) -> "Span":
        if self.end <= self.start:
            raise ValueError("the end must come after the start")
        return self


@dataclass(frozen=True)
class Task:
    title: str
    params: type[Params]
    run: Callable[[Context, Any], dict[str, Any]]


TASKS: dict[str, Task] = {}


def task(name: str, title: str, params: type[Params]) -> Callable[..., Any]:
    def keep(run: Callable[[Context, Any], dict[str, Any]]) -> Callable[..., Any]:
        TASKS[name] = Task(title, params, run)
        return run

    return keep


# ---- getting a file ready ----------------------------------------------------------------------------


def content_box(inside: tuple[int, int, int, int] | None, info: MediaInfo) -> list[float]:
    if not inside:
        return [0.0, 0.0, 1.0, 1.0]
    w, h, x, y = inside
    # The edge of a bar blends into the picture, so stay two pixels inside it.
    left, top = (v + 2 if v else 0 for v in (x, y))
    right = x + w - 2 if x + w < info.width else info.width
    bottom = y + h - 2 if y + h < info.height else info.height
    return [left / info.width, top / info.height, right / info.width, bottom / info.height]


def analyse(ctx: Context, asset: str, a: float, b: float) -> dict[str, Any]:
    path, info = ctx.picture(asset)
    middle = a + (b - a) * 0.6
    ctx.report(a, "Finding shots")
    shots = [s.as_dict() for s in scenes.detect(path, info, ctx.part(a, middle))]
    ctx.report(middle, "Measuring motion")
    inside = qc.bars(path, info)
    return {
        "shots": shots,
        "motion": vision.motion(path, info, shots, ctx.part(middle, b)),
        # Left, top, right and bottom of the picture without black bars, as shares of the frame.
        "picture": content_box(inside, info),
    }


@task("prepare", "Prepare for editing", OneAsset)
def prepare(ctx: Context, p: OneAsset) -> dict[str, Any]:
    path, info = ctx.media(p.asset)
    out: dict[str, Any] = {}
    if info.has_audio:
        ctx.report(0.01, "Reading sound")
        ops.waveform(path, ctx.folder / "waveform.json")
    if info.has_video and info.frames > 1:
        ctx.report(0.05, "Making a proxy")
        ops.proxy(ctx.tool(), path, info, ctx.folder / "proxy.mp4", ctx.part(0.05, 0.45))
        out["strip"] = ops.filmstrip(ctx.tool(), path, info, ctx.folder / "strip.jpg")
        data = analyse(ctx, p.asset, 0.5, 0.95)
        (ctx.folder / "analysis.json").write_text(json.dumps(data))
        out["shots"] = len(data["shots"])
        for s in data["shots"][:200]:
            middle = (s["start_frame"] + s["end_frame"]) // 2
            ops.still(path, info, ctx.folder / f"shot-{s['index']}.jpg", middle, 320)
    if info.has_video:
        ops.still(
            path, info, ctx.folder / "poster.jpg", info.frames // 10, min(640, info.width // 2 * 2)
        )
    return out


# ---- simple conversions --------------------------------------------------------------------------------


class Transcode(OneAsset):
    preset: Preset = "1080p"
    shape: Shape | None = None
    fit: Literal["crop", "pad"] = "pad"
    quality: Literal["high", "standard", "small"] = "standard"
    fps: Rate | None = None


@task("transcode", "Convert", Transcode)
def transcode(ctx: Context, p: Transcode) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    ops.transcode(ctx.tool(), path, info, ctx.folder / "video.mp4", p.preset, p.shape, p.fit,
                  p.quality, p.fps.value if p.fps else None, ctx.report)  # fmt: skip
    size = (ctx.folder / "video.mp4").stat().st_size
    return {"size": size, "source_size": info.size}


@task("trim", "Trim", Span)
def trim(ctx: Context, p: Span) -> dict[str, Any]:
    path, info = ctx.media(p.asset)
    ops.trim(ctx.tool(), path, info, ctx.folder / "video.mp4", p.start, p.end, ctx.report)
    return {}


class Concat(Params):
    assets: list[str] = Field(min_length=2, max_length=50)


@task("concat", "Join", Concat)
def concat(ctx: Context, p: Concat) -> dict[str, Any]:
    ops.concat(ctx.tool(), [ctx.picture(a) for a in p.assets], ctx.folder / "video.mp4", ctx.report)
    return {}


class Watermark(OneAsset):
    text: str = Field(min_length=1, max_length=80)
    corner: Literal["top-left", "top-right", "bottom-left", "bottom-right"] = "bottom-right"
    opacity: float = Field(default=0.6, ge=0.05, le=1)


@task("watermark", "Watermark", Watermark)
def watermark(ctx: Context, p: Watermark) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    ops.watermark(path, info, ctx.folder / "video.mp4", p.text, p.corner, p.opacity, ctx.cancelled,
                  ctx.report)  # fmt: skip
    return {}


class Timecode(OneAsset):
    first: int = Field(default=0, ge=0, le=10_000_000)


@task("timecode", "Burn in timecode", Timecode)
def timecode(ctx: Context, p: Timecode) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    ops.burn_timecode(path, info, ctx.folder / "video.mp4", p.first, ctx.cancelled, ctx.report)
    return {}


class Audio(OneAsset):
    format: Literal["wav", "mp3", "m4a"] = "wav"


@task("audio", "Extract audio", Audio)
def audio(ctx: Context, p: Audio) -> dict[str, Any]:
    path, info = ctx.media(p.asset)
    if not info.has_audio:
        raise MediaError("This file has no sound.")
    codec = {"wav": ["-c:a", "pcm_s16le"], "mp3": ["-c:a", "libmp3lame", "-q:a", "2"],
             "m4a": ["-c:a", "aac", "-b:a", "192k"]}[p.format]  # fmt: skip
    ctx.tool().run([*SAFE_INPUT, "-i", str(path), "-map", "0:a:0", "-vn", *codec,
                    str(ctx.folder / f"audio.{p.format}")], info.duration, ctx.report)  # fmt: skip
    return {}


@task("hls", "Package for streaming", OneAsset)
def hls(ctx: Context, p: OneAsset) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    return {"heights": ops.hls(ctx.tool(), path, info, ctx.folder, ctx.report)}


class Sheet(OneAsset):
    count: int = Field(default=20, ge=1, le=100)
    by: Literal["time", "shot"] = "time"


@task("contact_sheet", "Contact sheet", Sheet)
def contact_sheet(ctx: Context, p: Sheet) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    if p.by == "shot":
        shots = ctx.analysis(p.asset, 0, 0.7)["shots"][: p.count]
        times = [(s["start"] + s["end"]) / 2 for s in shots]
    else:
        times = [(i + 0.5) * info.video_duration / p.count for i in range(p.count)]
    ops.contact_sheet(path, info, ctx.folder / "sheet.jpg", times)
    return {"pictures": len(times)}


class FrameParams(OneAsset):
    frames: list[int] = Field(min_length=1, max_length=100)
    format: Literal["png", "jpg"] = "png"


@task("frames", "Extract frames", FrameParams)
def frames(ctx: Context, p: FrameParams) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    for i, n in enumerate(sorted(set(p.frames))):
        if not 0 <= n < info.frames:
            raise MediaError(f"There is no frame {n}. The last is {info.frames - 1}.")
        ops.still(path, info, ctx.folder / f"frame-{n:07}.{p.format}", n)
        ctx.report((i + 1) / len(p.frames))
    return {}


# ---- looking at pictures ---------------------------------------------------------------------------------


class Track(Span):
    # Left, top, width and height, as shares of the picture.
    box: tuple[float, float, float, float]


@task("track", "Track an object", Track)
def track(ctx: Context, p: Track) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    height = min(540, info.height) // 2 * 2
    size = (ops.even(height * info.width / info.height), height)
    x, y, w, h = p.box
    if w * size[0] < 12 or h * size[1] < 12 or x < 0 or y < 0 or x + w > 1 or y + h > 1:
        raise MediaError("The box must be inside the picture and not too small.")
    scale = np.array([size[0], size[1], size[0], size[1]])
    fps = float(info.fps)
    first = round(p.start * fps)
    tracker: vision.Tracker | None = None
    path_out: list[list[float] | None] = []
    lead = max(0.0, (first - 0.5) / fps)
    for n, frame in enumerate(read(path, info, start=lead, end=p.end, size=size)):
        if ctx.cancelled():
            raise Cancelled
        if tracker is None:
            tracker = vision.Tracker(frame, tuple((np.array(p.box) * scale).tolist()))
            path_out.append([float(v) for v in p.box])
            continue
        found = tracker.step(frame)
        path_out.append([round(float(v), 4) for v in np.array(found) / scale] if found else None)
        ctx.report(n / max(1.0, (p.end - p.start) * fps))
    data = {"first_frame": first, "boxes": path_out}
    (ctx.folder / "track.json").write_text(json.dumps(data))
    return {"frames": len(path_out), "lost": sum(b is None for b in path_out)}


@task("flow", "Optical flow", Span)
def flow(ctx: Context, p: Span) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    if p.end - p.start > 30:
        raise MediaError("Optical flow is limited to 30 seconds at a time.")
    height = min(480, info.height) // 2 * 2
    size = (ops.even(height * info.width / info.height), height)
    before = None
    with Writer(ctx.folder / "video.mp4", size, info.fps, cancelled=ctx.cancelled) as w:
        for frame in read(path, info, start=p.start, end=p.end, size=size, fps=info.fps):
            if before is not None:
                w.write(vision.flow_picture(before, frame))
                ctx.report(w.count / ((p.end - p.start) * float(info.fps)))
            before = frame
    return {}


# ---- quality ------------------------------------------------------------------------------------------------


class QC(OneAsset):
    width: int | None = Field(default=None, ge=16, le=8192)
    height: int | None = Field(default=None, ge=16, le=8192)
    fps: Rate | None = None
    audio: bool = True
    loudness: float | None = Field(default=None, ge=-40, le=0)
    subtitles: str | None = Field(default=None, max_length=1_000_000)


@task("qc", "Quality control", QC)
def quality_control(ctx: Context, p: QC) -> dict[str, Any]:
    path, info = ctx.media(p.asset)
    expect = qc.Expect(p.width, p.height, p.fps.value if p.fps else None, p.audio, p.loudness)
    report = qc.inspect(path, ctx.folder, expect, p.subtitles, ctx.part(0, 0.95), ctx.cancelled)
    data = report.as_dict()
    if info.has_video:
        for issue in data["issues"][:60]:
            if issue["start"] is None:
                continue
            a, b = issue["frame"], issue.get("end_frame", issue["frame"])
            name = f"issue-{issue['id']}.jpg"
            try:
                ops.still(
                    path, info, ctx.folder / name, min(max(0, info.frames - 1), (a + b) // 2), 320
                )
                issue["thumbnail"] = name
            except MediaError:
                pass  # damaged there, which is probably the issue
    (ctx.folder / "qc.json").write_text(json.dumps(data))
    count = {
        s: sum(i["severity"] == s for i in data["issues"]) for s in ("error", "warning", "info")
    }
    return {"score": data["score"], **count}


class Compare(Params):
    source: str = Field(pattern=ASSET)
    encode: str = Field(pattern=ASSET)


@task("compare", "Compare quality", Compare)
def compare(ctx: Context, p: Compare) -> dict[str, Any]:
    return quality.compare(ctx.picture(p.source)[0], ctx.picture(p.encode)[0], ctx.folder, ctx.report,
                           ctx.cancelled)  # fmt: skip


# ---- effects, timelines and highlights ------------------------------------------------------------------------


class Render(Params):
    project: Project
    height: int | None = Field(default=None, ge=90, le=2160)
    first: int = Field(default=0, ge=0)
    last: int | None = Field(default=None, gt=0)
    quality: Literal["high", "standard", "small"] = "high"


def _luts(ctx: Context, project: Project) -> dict[str, Lut]:
    ids = {c.effects["lut"] for t in project.tracks for c in t.clips if c.effects.get("lut")}
    return {i: ctx.lut(i) for i in ids}


@task("render", "Render timeline", Render)
def render(ctx: Context, p: Render) -> dict[str, Any]:
    project = p.project
    media = {a: ctx.media(a) for a in project.assets()}
    seconds = float(Fraction(project.length) / project.fps.value)
    if seconds > ctx.settings.max_duration_s:
        raise MediaError(f"The timeline is longer than {ctx.settings.max_duration_s} seconds.")
    size = None
    if p.height:
        size = (ops.even(p.height * project.width / project.height), ops.even(p.height))
    out = render_project(project, media, ctx.folder / "video.mp4", size=size, first=p.first,
                         last=p.last, luts=_luts(ctx, project), crf=ops.QUALITY[p.quality],
                         progress=ctx.report, cancelled=ctx.cancelled)  # fmt: skip
    write_otio(ctx, project, ctx.folder / "timeline.otio")
    return out


def write_otio(ctx: Context, project: Project, path: Path) -> None:
    otio_io.write(otio_io.to_otio(project, asset_facts(ctx.store, project)), path)


def asset_facts(store: Store, project: Project) -> dict[str, dict[str, Any]]:
    out = {}
    for a in project.assets():
        if row := store.asset(a):
            i = row["info"]
            out[a] = {"name": row["name"], "url": f"streampulse:{a}/{row['name']}",
                      "fps": (i["fps_num"], i["fps_den"]), "frames": i["frames"]}  # fmt: skip
    return out


class CueParams(Params):
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    text: str = Field(max_length=300)


class Highlight(Span):
    shapes: list[Shape] = Field(default=["16:9", "9:16", "1:1"], min_length=1, max_length=4)
    preset: Preset = "720p"
    captions: Literal["none", "given", "speech"] = "none"
    cues: list[CueParams] = Field(default_factory=list, max_length=500)
    follow: bool = True
    effects: dict[str, float] = Field(default_factory=dict)
    name: str = Field(default="Highlight", max_length=120)


@task("highlight", "Smart highlight", Highlight)
def highlight(ctx: Context, p: Highlight) -> dict[str, Any]:
    path, info = ctx.picture(p.asset)
    if p.start >= info.video_duration:
        raise MediaError("The highlight starts after the end of the video.")
    end = min(p.end, info.video_duration)
    data = ctx.analysis(p.asset, 0, 0.2)
    cues = [qc.Cue(c.start, c.end, c.text) for c in p.cues]
    if p.captions == "speech":
        ctx.report(0.2, "Listening for speech")
        words = (
            speech.transcribe(path, p.start, end, cancelled=ctx.cancelled) if info.has_audio else []
        )
        cues = speech.cues(words)
        (ctx.folder / "words.json").write_text(json.dumps(words))
    elif p.captions == "none":
        cues = []
    versions = []
    for i, shape in enumerate(p.shapes):
        slug = shape.replace(":", "x")
        ctx.report(0.3 + 0.65 * i / len(p.shapes), f"Rendering {shape}")
        made = highlights.export(
            path, info, ctx.folder / f"{slug}.mp4", start=p.start, end=end, shape=shape,
            preset=p.preset, motion=data["motion"] if p.follow else None,
            cuts=[s["start"] for s in data["shots"]], cues=cues, effects=p.effects, picture=data["picture"],
            progress=ctx.part(0.3 + 0.65 * i / len(p.shapes), 0.3 + 0.65 * (i + 1) / len(p.shapes)),
            cancelled=ctx.cancelled,
        )  # fmt: skip
        versions.append({"shape": shape, "file": f"{slug}.mp4", **made})
    third = (end - p.start) / 3
    for i in range(3):
        ops.best_still(path, info, ctx.folder / f"thumbnail-{i}.jpg", p.start + i * third,
                       p.start + (i + 1) * third, min(1280, ops.even(info.width)))  # fmt: skip
    local = [qc.Cue(max(0, c.start - p.start), min(end, c.end) - p.start, c.text)
             for c in cues if c.end > p.start and c.start < end]  # fmt: skip
    if local:
        (ctx.folder / "captions.srt").write_text(qc.to_srt(local))
    w, h = ops.frame_size(p.preset, p.shapes[0])
    first, last = round(p.start * info.fps), min(info.frames, round(end * info.fps))
    write_otio(ctx, highlights.as_project(p.name, p.asset, info, first, last, w, h, cues),
               ctx.folder / "timeline.otio")  # fmt: skip
    return {"versions": versions, "cues": [c.__dict__ for c in cues], "start": p.start, "end": end}


class Listen(OneAsset):
    pass


@task("captions", "Write captions", Listen)
def write_captions(ctx: Context, p: Listen) -> dict[str, Any]:
    path, info = ctx.media(p.asset)
    if not info.has_audio:
        raise MediaError("This file has no sound.")
    words = speech.transcribe(path, progress=ctx.report, cancelled=ctx.cancelled)
    cues = speech.cues(words)
    (ctx.folder / "words.json").write_text(json.dumps(words))
    (ctx.folder / "captions.srt").write_text(qc.to_srt(cues))
    return {"cues": [c.__dict__ for c in cues]}


# ---- scene light -------------------------------------------------------------------------------------------------


class Exr(Params):
    assets: list[str] = Field(min_length=1, max_length=500)  # in order; more than one makes a video
    source: str = Field(default="ACEScg", max_length=80)
    display: str | None = Field(default=None, max_length=80)
    look: str | None = Field(default=None, max_length=80)
    exposure: float = Field(default=0, ge=-10, le=10)
    fps: Rate = Rate(num=24, den=1)
    effects: dict[str, float] = Field(default_factory=dict)


@task("exr", "Develop EXR", Exr)
def exr(ctx: Context, p: Exr) -> dict[str, Any]:
    from PIL import Image

    from . import color

    facts: dict[str, Any] = {}
    writer = renderer = None
    try:
        for i, asset in enumerate(p.assets):
            light, info = color.read_exr(ctx.media(asset)[0])
            picture = color.view(light, p.source, p.display, p.look, p.exposure)
            if i == 0:
                facts = info
                Image.fromarray(picture).save(ctx.folder / "picture.png")
                h, w = (v // 2 * 2 for v in picture.shape[:2])
                if len(p.assets) > 1:
                    writer = Writer(
                        ctx.folder / "video.mp4", (w, h), p.fps.value, cancelled=ctx.cancelled
                    )
                    writer.__enter__()
                if p.effects:
                    renderer = Renderer(w, h)
            if picture.shape[0] // 2 * 2 != h or picture.shape[1] // 2 * 2 != w:
                raise MediaError("Every frame of a sequence must have the same size.")
            if writer:
                frame = picture[:h, :w]
                if renderer:
                    frame = renderer.draw([Layer(frame, p.effects)], i, float(i / p.fps.value))
                writer.write(frame)
            ctx.report((i + 1) / len(p.assets))
    except BaseException as exc:
        if writer:
            writer.__exit__(type(exc), exc, None)
        raise
    finally:
        if renderer:
            renderer.close()
    if writer:
        writer.__exit__(None, None, None)
    return {**facts, "frames": len(p.assets)}


# ---- 3D ----------------------------------------------------------------------------------------------------------


class Title3D(Params):
    text: str = Field(min_length=1, max_length=40, pattern=r"^[^\x00-\x1f]*\S[^\x00-\x1f]*$")
    metal: Literal["gold", "steel", "copper"] = "gold"
    background: str = Field(
        default="#00b140", pattern=r"^#[0-9a-fA-F]{6}$"
    )  # keyed out in the Studio
    seconds: float = Field(default=2, ge=0.5, le=6)
    fps: Rate = Rate(num=24, den=1)
    height: Literal[360, 540, 720, 1080] = 720


@task("title3d", "Draw 3D title", Title3D)
def title3d(ctx: Context, p: Title3D) -> dict[str, Any]:
    from . import blender

    frames = max(2, round(p.seconds * p.fps.value))
    return blender.title(
        ctx.folder, ctx.folder / "video.mp4", p.text, p.metal, p.background,
        (ops.even(p.height * 16 / 9), p.height), p.fps.value, frames, ctx.report, ctx.cancelled,
        ctx.settings.job_timeout_s,
    )  # fmt: skip
