"""Single-file operations. Each writes into the job's folder and leaves the source alone."""

import json
import math
from fractions import Fraction
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from . import ff
from .ff import SAFE_INPUT, MediaError, MediaInfo, Progress
from .frames import Writer, read
from .timecode import frame_at, to_timecode

FONTS = Path(__file__).parent / "fonts"
# Longest side. The other side follows from the shape.
HEIGHTS = {"4k": 2160, "1080p": 1080, "720p": 720, "480p": 480, "360p": 360}
SHAPES = {
    "16:9": Fraction(16, 9),
    "9:16": Fraction(9, 16),
    "1:1": Fraction(1),
    "4:5": Fraction(4, 5),
}
QUALITY = {"high": 17, "standard": 21, "small": 27}


def font(size: float, name: str = "IBMPlexSans-SemiBold") -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / f"{name}.ttf"), max(6, round(size)))


def even(v: float | Fraction) -> int:
    return max(2, round(float(v) / 2) * 2)


def frame_size(preset: str, shape: str | None, info: MediaInfo | None = None) -> tuple[int, int]:
    """Output size. 1080p is 1920×1080 wide, 1080×1920 tall, and 1080×1080 square."""
    short = HEIGHTS[preset]
    ratio = (
        SHAPES[shape] if shape else Fraction(info.width, info.height) if info else Fraction(16, 9)
    )
    if ratio >= 1:
        return even(short * ratio), short
    return short, even(short / ratio)


def h264(quality: str = "standard", speed: str = "veryfast") -> list[str]:
    return [
        "-c:v", "libx264", "-preset", speed, "-crf", str(QUALITY[quality]), "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart",
    ]  # fmt: skip


def shape_filter(width: int, height: int, fit: str) -> str:
    """'crop' fills the frame and loses the sides. 'pad' shows everything, with bars."""
    if fit == "crop":
        return f"scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},setsar=1"
    return (
        f"scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )


class Tool:
    """FFmpeg with one job's cancelling, time limit and log."""

    def __init__(self, cancelled: Any = None, log: Any = None, timeout: float = 1_800) -> None:
        self.cancelled, self.log, self.timeout = cancelled, log, timeout

    def run(self, args: list[str], duration: float = 0, progress: Progress | None = None) -> str:
        return ff.run(args, duration, progress, self.cancelled, self.timeout, self.log)


def transcode(tool: Tool, src: Path, info: MediaInfo, out: Path, preset: str, shape: str | None,
              fit: str, quality: str, fps: Fraction | None, progress: Progress | None) -> None:  # fmt: skip
    width, height = frame_size(preset, shape, info)
    chain = [shape_filter(width, height, fit)]
    rate = fps or (info.fps if info.variable_rate else None)
    if rate:
        chain.append(f"fps={rate.numerator}/{rate.denominator}")
    tool.run([*SAFE_INPUT, "-i", str(src), "-map", "0:v:0", "-map", "0:a:0?", "-vf", ",".join(chain),
              *h264(quality), str(out)], info.duration, progress)  # fmt: skip


def trim(tool: Tool, src: Path, info: MediaInfo, out: Path, start: float, end: float,
         progress: Progress | None = None) -> None:  # fmt: skip
    """Encodes again, because copying can only cut at a keyframe, often seconds away."""
    if not 0 <= start < end <= info.duration + 0.05:
        raise MediaError(f"The cut must be inside the video, 0 to {info.duration:.2f} s.")
    half = float(1 / info.fps) / 2 if info.has_video else 0.0
    lead = max(0.0, start - half)
    args = ["-ss", f"{lead:.6f}", "-t", f"{end - start:.6f}", *SAFE_INPUT, "-i", str(src)]
    if info.has_video:
        args += ["-map", "0:v:0", "-vf", "setpts=PTS-STARTPTS"]
    if info.has_audio:
        # The seek starts half a frame early to be sure of the first frame. The sound must not.
        sound = f"atrim=start={start - lead:.6f},asetpts=PTS-STARTPTS"
        args += ["-map", "0:a:0", "-af", sound]
    tool.run([*args, *h264("high"), str(out)], end - start, progress)


def concat(tool: Tool, sources: list[tuple[Path, MediaInfo]], out: Path,
           progress: Progress | None = None) -> None:  # fmt: skip
    """Joins clips of any size, rate or codec. The first decides the format. A clip without sound gets
    silence, or everything after it would slide."""
    first = sources[0][1]
    if not all(i.has_video for _, i in sources):
        raise MediaError("Every clip needs a picture.")
    w, h = even(first.width), even(first.height)
    inputs: list[str] = []
    parts, labels = [], ""
    for n, (path, info) in enumerate(sources):
        inputs += [*SAFE_INPUT, "-i", str(path)]
        length = info.video_duration or info.duration
        parts.append(
            f"[{n}:v:0]{shape_filter(w, h, 'pad')},fps={first.fps_num}/{first.fps_den},format=yuv420p,"
            f"settb=AVTB,setpts=PTS-STARTPTS[v{n}]"
        )
        sound = f"[{n}:a:0]" if info.has_audio else "anullsrc=r=48000:cl=stereo,"
        parts.append(
            f"{sound}aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:{length:.6f},"
            f"asetpts=PTS-STARTPTS[a{n}]"
        )
        labels += f"[v{n}][a{n}]"
    graph = ";".join([*parts, f"{labels}concat=n={len(sources)}:v=1:a=1[v][a]"])
    tool.run([*inputs, "-filter_complex", graph, "-map", "[v]", "-map", "[a]", *h264("high"), str(out)],
             sum(i.duration for _, i in sources), progress)  # fmt: skip


def overlay_text(src: Path, info: MediaInfo, out: Path, draw: Any, cancelled: Any,
                 progress: Progress | None) -> None:  # fmt: skip
    """Runs `draw(image, frame number)` on every frame, keeping the sound."""
    size = (even(info.width), even(info.height))
    audio = ["-i", str(src), "-map", "0:v", "-map", "1:a?", "-c:a", "aac", "-b:a", "160k"]
    rate = info.fps if info.variable_rate else None
    with Writer(out, size, info.fps, audio=audio, cancelled=cancelled) as w:
        for n, frame in enumerate(read(src, info, size=size, fps=rate)):
            image = Image.fromarray(frame)
            w.write(np.asarray(draw(image, n) or image))
            if progress and n % 20 == 0:
                progress(n / max(1, info.frames))


def burn_timecode(src: Path, info: MediaInfo, out: Path, first: int, cancelled: Any,
                  progress: Progress | None) -> None:  # fmt: skip
    face = font(info.height * 0.045, "IBMPlexMono-Regular")

    def draw(image: Image.Image, n: int) -> None:
        d = ImageDraw.Draw(image, "RGBA")
        text = to_timecode(first + n, info.fps)
        box = d.textbbox((0, 0), text, font=face)
        w, h = box[2] - box[0], box[3] - box[1]
        x, y = (image.width - w) / 2, image.height * 0.95 - h
        pad = h * 0.45
        d.rectangle((x - pad, y - pad, x + w + pad, y + h + pad), fill=(0, 0, 0, 170))
        d.text((x - box[0], y - box[1]), text, font=face, fill=(255, 255, 255, 255))

    overlay_text(src, info, out, draw, cancelled, progress)


def watermark(src: Path, info: MediaInfo, out: Path, text: str, corner: str, opacity: float,
              cancelled: Any, progress: Progress | None) -> None:  # fmt: skip
    face = font(info.height * 0.035)
    mark = Image.new("RGBA", (info.width, info.height), (0, 0, 0, 0))
    d = ImageDraw.Draw(mark)
    box = d.textbbox((0, 0), text, font=face)
    margin = info.height * 0.04
    x = margin if "left" in corner else info.width - margin - box[2]
    y = margin if "top" in corner else info.height - margin - box[3]
    alpha = round(255 * opacity)
    d.text((x + 1, y + 1), text, font=face, fill=(0, 0, 0, alpha))
    d.text((x, y), text, font=face, fill=(255, 255, 255, alpha))

    def draw(image: Image.Image, _: int) -> None:
        image.paste(mark, (0, 0), mark)

    overlay_text(src, info, out, draw, cancelled, progress)


def still(src: Path, info: MediaInfo, out: Path, frame: int, width: int | None = None) -> None:
    """One exact frame, by number."""
    at = (frame - 0.5) / float(info.fps)
    height = even(info.height * (width / info.width)) if width else info.height
    for image in read(src, info, start=max(0.0, at), size=(width or info.width, height)):
        Image.fromarray(image).save(out, quality=88)
        return
    raise MediaError(f"There is no frame {frame}. The last is {info.frames - 1}.")


def best_still(src: Path, info: MediaInfo, out: Path, start: float, end: float, width: int) -> None:
    """The frame with the most contrast among a few, so a fade does not become the thumbnail."""
    size = (width, even(info.height * width / info.width))
    best, most = None, -1.0
    step = max(1, round((end - start) * float(info.fps) / 8))
    for i, image in enumerate(read(src, info, start=start, end=end, size=size)):
        if i % step == 0 and (contrast := float(image.std())) > most:
            best, most = image.copy(), contrast
    if best is None:
        raise MediaError("There is no picture to use as a thumbnail.")
    Image.fromarray(best).save(out, quality=88)


def contact_sheet(src: Path, info: MediaInfo, out: Path, times: list[float], columns: int = 5,
                  labels: list[str] | None = None) -> None:  # fmt: skip
    w = 320
    h = even(w * info.height / info.width)
    bar, gap = 26, 8
    rows = math.ceil(len(times) / columns)
    sheet = Image.new(
        "RGB", (columns * (w + gap) + gap, rows * (h + bar + gap) + gap), (18, 19, 24)
    )
    d = ImageDraw.Draw(sheet)
    face = font(14, "IBMPlexMono-Regular")
    for i, t in enumerate(times):
        frame = min(frame_at(t, info.fps), info.frames - 1)
        x, y = gap + (i % columns) * (w + gap), gap + (i // columns) * (h + bar + gap)
        for image in read(src, info, start=max(0.0, (frame - 0.5) / float(info.fps)), size=(w, h)):
            sheet.paste(Image.fromarray(image), (x, y))
            break
        text = to_timecode(frame, info.fps) + (f"  {labels[i]}" if labels else "")
        d.text((x + 2, y + h + 4), text, font=face, fill=(196, 199, 210))
    sheet.save(out, quality=86)


def filmstrip(tool: Tool, src: Path, info: MediaInfo, out: Path, count: int = 60) -> dict[str, int]:
    """Small pictures side by side, for the timeline and for hovering."""
    count = max(1, min(count, info.frames))
    h = 54
    w = even(h * info.width / info.height)
    step = max(info.duration, 0.04) / count
    tool.run([*SAFE_INPUT, "-i", str(src), "-map", "0:v:0", "-vf",
              f"fps=1/{step:.6f}:start_time=0:round=near,scale={w}:{h},tile={count}x1", "-frames:v", "1",
              "-q:v", "5", str(out)])  # fmt: skip
    return {"count": count, "width": w, "height": h}


def waveform(src: Path, out: Path, per_second: int = 50) -> None:
    """Loudest sample in each fiftieth of a second."""
    import subprocess

    rate = 8_000
    cmd = ["ffmpeg", "-v", "error", "-nostdin", *SAFE_INPUT, "-i", str(src), "-map", "0:a:0",
           "-ac", "1", "-ar", str(rate), "-f", "s16le", "pipe:1"]  # fmt: skip
    raw = subprocess.run(cmd, capture_output=True, check=False, timeout=600).stdout
    x = np.abs(np.frombuffer(raw[: len(raw) // 2 * 2], np.int16).astype(np.int32))
    n = rate // per_second
    peaks = x[: len(x) // n * n].reshape(-1, n).max(1, initial=0) / 32768
    out.write_text(
        json.dumps({"per_second": per_second, "peaks": [round(float(p), 3) for p in peaks]})
    )


def proxy(
    tool: Tool, src: Path, info: MediaInfo, out: Path, progress: Progress | None = None
) -> None:
    """A light copy for editing: evenly spaced frames and a keyframe every half second, so the
    browser can jump to any frame quickly. Exports always use the original."""
    height = min(540, info.height)
    rate = f"fps={info.fps_num}/{info.fps_den}," if info.variable_rate else ""
    tool.run([*SAFE_INPUT, "-i", str(src), "-map", "0:v:0", "-map", "0:a:0?", "-vf",
              f"{rate}scale=-2:{even(height)}:flags=bicubic", *h264("standard"),
              "-g", str(max(1, round(info.fps / 2))), "-bf", "0", str(out)], info.duration, progress)  # fmt: skip


def hls(
    tool: Tool, src: Path, info: MediaInfo, folder: Path, progress: Progress | None = None
) -> list[int]:
    """Adaptive streaming: the same video at several sizes, cut at the same moments, so a player can
    change size at any segment."""
    ladder = [(360, 800), (480, 1_400), (720, 2_800), (1080, 5_000), (2160, 14_000)]
    steps = [s for s in ladder if s[0] <= info.height] or [(even(info.height), 800)]
    split = "".join(f"[s{i}]" for i in range(len(steps)))
    graph = f"[0:v]split={len(steps)}{split};" + ";".join(
        f"[s{i}]scale=-2:{h}[v{i}]" for i, (h, _) in enumerate(steps)
    )
    maps: list[str] = []
    names = []
    for i, (h, kbps) in enumerate(steps):
        maps += ["-map", f"[v{i}]", f"-b:v:{i}", f"{kbps}k", f"-maxrate:v:{i}", f"{int(kbps * 1.1)}k",
                 f"-bufsize:v:{i}", f"{kbps * 2}k"]  # fmt: skip
        if info.has_audio:
            maps += ["-map", "0:a:0"]
        names.append(f"v:{i}" + (f",a:{i}" if info.has_audio else "") + f",name:{h}p")
    tool.run([*SAFE_INPUT, "-i", str(src), "-filter_complex", graph, *maps, "-c:v", "libx264",
              "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
              "-force_key_frames", "expr:gte(t,n_forced*4)", "-sc_threshold", "0", "-f", "hls",
              "-hls_time", "4", "-hls_playlist_type", "vod", "-hls_flags", "independent_segments",
              "-hls_segment_filename", str(folder / "%v" / "%03d.ts"), "-master_pl_name", "master.m3u8",
              "-var_stream_map", " ".join(names), str(folder / "%v" / "index.m3u8")],
             info.duration, progress)  # fmt: skip
    return [h for h, _ in steps]
