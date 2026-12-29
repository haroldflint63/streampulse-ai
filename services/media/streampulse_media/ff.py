"""Runs FFmpeg and FFprobe: progress, cancelling, time limits, and errors a person can read.

Arguments are always a list, never a shell string, and only local files may be opened. A playlist or
subtitle inside an upload could otherwise make FFmpeg read other files or call the network.
"""

import itertools
import json
import re
import subprocess
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import asdict, dataclass
from fractions import Fraction
from functools import lru_cache
from pathlib import Path
from typing import Any

from .timecode import nearest_rate

Progress = Callable[[float], None]
SAFE_INPUT = ("-protocol_whitelist", "file,pipe,crypto,data")


class MediaError(Exception):
    """The media or the request is at fault. Trying again will not help."""


class Cancelled(Exception):
    """Somebody cancelled the job."""


@dataclass(frozen=True)
class MediaInfo:
    duration: float
    size: int
    container: str
    video_codec: str | None
    width: int
    height: int
    fps_num: int
    fps_den: int
    frames: int
    variable_rate: bool
    pixel_format: str | None
    color: str | None
    audio_codec: str | None
    sample_rate: int
    channels: int
    video_duration: float
    audio_duration: float
    bitrate: int
    rotation: int

    @property
    def fps(self) -> Fraction:
        return Fraction(self.fps_num, self.fps_den)

    @property
    def has_video(self) -> bool:
        return self.video_codec is not None

    @property
    def has_audio(self) -> bool:
        return self.audio_codec is not None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def ffprobe(path: Path, *args: str, timeout: float = 60) -> dict[str, Any]:
    cmd = ["ffprobe", "-v", "error", *SAFE_INPUT, "-of", "json", *args, str(path)]
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired as exc:
        raise MediaError("The file took too long to read.") from exc
    if out.returncode != 0:
        raise MediaError(_why(out.stderr.splitlines()) or "This is not a readable media file.")
    data: dict[str, Any] = json.loads(out.stdout or "{}")
    return data


def _fraction(text: str | None) -> Fraction:
    try:
        return Fraction(text or "0")
    except (ValueError, ZeroDivisionError):
        return Fraction(0)


def probe(path: Path) -> MediaInfo:
    data = ffprobe(path, "-show_format", "-show_streams")
    streams = data.get("streams", [])
    video = next(
        (
            s
            for s in streams
            if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")
        ),
        None,
    )
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if video is None and audio is None:
        raise MediaError("The file has no video or audio.")
    form = data.get("format", {})
    duration = float(form.get("duration") or 0)
    average = _fraction((video or {}).get("avg_frame_rate"))
    nominal = _fraction((video or {}).get("r_frame_rate"))
    variable = False
    fps = average or nominal or Fraction(25)
    if video is not None:
        variable = _variable_rate(path, average, nominal)
        fps = nearest_rate(average if average and average < 1000 else nominal or Fraction(25))
        # A steady file whose average is off only because it is short.
        if not variable and nominal and abs(nominal - fps) / nominal < Fraction(1, 50):
            fps = nearest_rate(nominal)
    v_len = float((video or {}).get("duration") or 0) or (duration if video else 0.0)
    a_len = float((audio or {}).get("duration") or 0) or (duration if audio else 0.0)
    rotation = 0
    for side in (video or {}).get("side_data_list", []):
        rotation = int(side.get("rotation", rotation))
    width, height = int((video or {}).get("width") or 0), int((video or {}).get("height") or 0)
    if rotation % 180:
        width, height = height, width
    counted = int((video or {}).get("nb_frames") or 0)
    return MediaInfo(
        duration=duration or max(v_len, a_len),
        size=int(form.get("size") or path.stat().st_size),
        container=form.get("format_name", ""),
        video_codec=(video or {}).get("codec_name"),
        width=width,
        height=height,
        fps_num=fps.numerator,
        fps_den=fps.denominator,
        frames=counted if counted and not variable else round(v_len * fps),
        variable_rate=variable,
        pixel_format=(video or {}).get("pix_fmt"),
        color=(video or {}).get("color_space"),
        audio_codec=(audio or {}).get("codec_name"),
        sample_rate=int((audio or {}).get("sample_rate") or 0),
        channels=int((audio or {}).get("channels") or 0),
        video_duration=v_len,
        audio_duration=a_len,
        bitrate=int(form.get("bit_rate") or 0),
        rotation=rotation,
    )


def _variable_rate(path: Path, average: Fraction, nominal: Fraction) -> bool:
    """Looks at the spacing of real frames. Container headers are often wrong about this."""
    data = ffprobe(
        path,
        "-select_streams",
        "v:0",
        "-read_intervals",
        "%+20",
        "-show_entries",
        "packet=pts_time",
    )
    times = sorted(float(p["pts_time"]) for p in data.get("packets", []) if "pts_time" in p)
    if len(times) < 10:
        return bool(average and nominal and abs(average - nominal) / nominal > Fraction(1, 20))
    gaps = sorted(b - a for a, b in itertools.pairwise(times))
    usual = gaps[len(gaps) // 2]
    odd = sum(abs(g - usual) > max(0.25 * usual, 0.002) for g in gaps)
    return odd / len(gaps) > 0.03


def _why(lines: list[str]) -> str:
    """The useful line of FFmpeg's output, without paths from this machine."""
    for line in reversed(lines):
        text = re.sub(r"\[[^\]]*@ 0x[0-9a-f]+\]\s*", "", line).strip()
        text = re.sub(r"(/[\w.\-]+)+/", "", text)
        if text and not text.startswith(("Conversion failed", "Error while", "Exiting")):
            return text[:300]
    return ""


def run(
    args: list[str],
    duration: float = 0,
    progress: Progress | None = None,
    cancelled: Callable[[], bool] | None = None,
    timeout: float = 1_800,
    log: Callable[[str], None] | None = None,
) -> str:
    """Runs FFmpeg. Returns what it printed, which is where analysis filters report."""
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *args]
    if log:
        log("ffmpeg " + " ".join(Path(a).name if a.startswith("/") else a for a in args)[:500])
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    said: list[str] = []
    recent: deque[str] = deque(maxlen=30)

    def listen() -> None:
        assert proc.stderr
        for line in proc.stderr:
            said.append(line)
            recent.append(line.rstrip())

    reader = threading.Thread(target=listen, daemon=True)
    reader.start()
    stopped = ""
    deadline = time.monotonic() + timeout
    finished = threading.Event()

    def watch() -> None:
        nonlocal stopped
        while not finished.wait(0.2):
            if cancelled and cancelled():
                stopped = "cancelled"
            elif time.monotonic() > deadline:
                stopped = "timeout"
            else:
                continue
            proc.kill()
            return

    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()
    try:
        assert proc.stdout
        for line in proc.stdout:
            if progress and duration > 0 and line.startswith("out_time_us="):
                value = line.split("=")[1].strip()
                if value.lstrip("-").isdigit():
                    progress(min(1.0, max(0.0, int(value) / 1e6 / duration)))
        code = proc.wait()
    finally:
        finished.set()
        if proc.poll() is None:
            proc.kill()
        reader.join(timeout=5)
    if stopped == "cancelled":
        raise Cancelled
    if stopped == "timeout":
        raise MediaError(f"Stopped after the limit of {timeout:.0f} seconds.")
    if code != 0:
        raise MediaError(_why(list(recent)) or f"FFmpeg stopped with code {code}.")
    return "".join(said)


@lru_cache(maxsize=1)
def filters() -> frozenset[str]:
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True, check=True
    )
    return frozenset(re.findall(r"^\s[T.][S.][C.]?\s+(\w+)", out.stdout, re.M))


@lru_cache(maxsize=1)
def version() -> str:
    out = subprocess.run(["ffmpeg", "-version"], capture_output=True, text=True, check=True)
    return out.stdout.split()[2]
