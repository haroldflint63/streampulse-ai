"""Frames as numpy arrays, streamed through FFmpeg pipes so a film never has to fit in memory."""

import contextlib
import subprocess
from collections.abc import Callable, Iterator
from fractions import Fraction
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from .ff import SAFE_INPUT, Cancelled, MediaError, MediaInfo, _why

Frame = NDArray[np.uint8]
# The browser and FFmpeg must agree on how YUV becomes RGB, or every colour is slightly off.
TO_RGB = "scale=in_color_matrix={matrix}:in_range=auto:out_range=full:flags=bicubic+accurate_rnd"


def matrix_of(info: MediaInfo) -> str:
    """What the file says, or what players assume when it says nothing: BT.601 below 720 lines."""
    if info.color in ("bt709", "smpte170m", "bt470bg", "bt2020nc"):
        return {"bt709": "bt709", "bt2020nc": "bt2020"}.get(info.color, "bt601")
    return "bt709" if info.height >= 720 else "bt601"


def read(
    path: Path,
    info: MediaInfo,
    *,
    start: float = 0,
    end: float | None = None,
    fps: Fraction | None = None,
    size: tuple[int, int] | None = None,
    pixel: str = "rgb24",
) -> Iterator[Frame]:
    """Yields frames. With `fps`, uneven files come out evenly spaced by their timestamps."""
    width, height = size or (info.width, info.height)
    chain = []
    if fps:
        chain.append(f"fps={fps.numerator}/{fps.denominator}:start_time=0:round=near")
    if pixel == "rgb24":
        chain.append(TO_RGB.format(matrix=matrix_of(info)) + f":w={width}:h={height}")
    else:
        chain.append(f"scale={width}:{height}")
    # The seek lands a little before the frame, so rounding cannot skip it.
    lead = ["-ss", f"{max(0.0, start):.6f}"] if start > 0 else []
    length = ["-t", f"{end - start:.6f}"] if end is not None else []
    cmd = [
        *("ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", *SAFE_INPUT),
        *(*lead, *length, "-i", str(path), "-map", "0:v:0", "-vf", ",".join(chain)),
        # Otherwise FFmpeg may repeat the first frame to fill the gap the seek leaves.
        *("-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", pixel, "pipe:1"),
    ]
    channels = 3 if pixel == "rgb24" else 1
    size_bytes = width * height * channels
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=size_bytes)
    assert proc.stdout and proc.stderr
    n = 0
    try:
        while True:
            raw = proc.stdout.read(size_bytes)
            if len(raw) < size_bytes:
                break
            n += 1
            frame = np.frombuffer(raw, np.uint8)
            yield frame.reshape((height, width, 3) if channels == 3 else (height, width))
        if proc.wait() != 0 and n == 0:
            raise MediaError(_why(proc.stderr.read().decode(errors="replace").splitlines()))
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()


class Writer:
    """Encodes RGB frames to H.264, with the audio of another file or filter if wanted."""

    def __init__(
        self,
        path: Path,
        size: tuple[int, int],
        fps: Fraction,
        *,
        audio: list[str] | None = None,
        crf: int = 18,
        preset: str = "veryfast",
        cancelled: Callable[[], bool] | None = None,
    ) -> None:
        width, height = size
        self._cancelled = cancelled
        self.count = 0
        cmd = [
            *("ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y"),
            *("-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}"),
            *("-r", f"{fps.numerator}/{fps.denominator}", "-i", "pipe:0"),
            *(audio or []),
            *("-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd"),
            *("-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-pix_fmt", "yuv420p"),
            *("-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"),
            *("-movflags", "+faststart", str(path)),
        ]
        self._proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)

    def write(self, frame: Frame) -> None:
        if self._cancelled and self.count % 10 == 0 and self._cancelled():
            raise Cancelled
        assert self._proc.stdin
        try:
            self._proc.stdin.write(frame.tobytes())
        except BrokenPipeError:
            raise MediaError(self._error()) from None
        self.count += 1

    def _error(self) -> str:
        assert self._proc.stderr
        said = self._proc.stderr.read().decode(errors="replace").splitlines()
        return _why(said) or "The encoder stopped."

    def __enter__(self) -> "Writer":
        return self

    def __exit__(self, kind: object, *_: object) -> None:
        assert self._proc.stdin
        if kind is not None:
            self._proc.kill()
            self._proc.wait()
            return
        with contextlib.suppress(BrokenPipeError):
            self._proc.stdin.close()
        if self._proc.wait() != 0:
            raise MediaError(self._error())
