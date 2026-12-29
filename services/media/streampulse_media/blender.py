"""3D titles, drawn by a Blender that runs without a window. Optional: set BLENDER to its path.

People choose the words, a metal, a color and a length. They cannot send a scene or a script.
"""

import json
import os
import shutil
import subprocess
import time
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import Any

from . import ff
from .ff import Cancelled, MediaError, Progress

TEMPLATE = Path(__file__).with_name("blender_title.py")
FONT = Path(__file__).with_name("fonts") / "IBMPlexSans-SemiBold.ttf"


def program() -> str | None:
    return shutil.which(os.environ.get("BLENDER") or "blender")


def title(folder: Path, out: Path, text: str, metal: str, background: str, size: tuple[int, int],
          fps: Fraction, frames: int, progress: Progress | None = None,
          cancelled: Callable[[], bool] | None = None, timeout: float = 1_800) -> dict[str, Any]:  # fmt: skip
    blender = program()
    if not blender:
        raise MediaError("Blender is not installed on this server.")
    scratch = folder / "blender"
    pictures = scratch / "pictures"
    pictures.mkdir(parents=True)
    order = scratch / "title.json"
    order.write_text(json.dumps({
        "text": text, "metal": metal, "width": size[0], "height": size[1], "frames": frames,
        "font": str(FONT), "out": str(pictures),
    }))  # fmt: skip
    said = scratch / "blender.log"
    with said.open("wb") as log:
        proc = subprocess.Popen(
            [blender, "--background", "--factory-startup", "--disable-autoexec", "-noaudio",
             "--python-exit-code", "3", "--python", str(TEMPLATE), "--", str(order)],
            stdout=log, stderr=subprocess.STDOUT, cwd=scratch,
            # Nothing of the service's settings or passwords reaches Blender.
            env={"PATH": os.environ.get("PATH", ""), "HOME": str(scratch)},
        )  # fmt: skip
        end = time.monotonic() + timeout
        try:
            while proc.poll() is None:
                if cancelled and cancelled():
                    raise Cancelled
                if time.monotonic() > end:
                    raise MediaError("Blender took too long.")
                if progress:
                    progress(0.95 * len(list(pictures.glob("*.png"))) / frames)
                time.sleep(0.2)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    if proc.returncode or len(list(pictures.glob("*.png"))) != frames:
        raise RuntimeError(f"Blender failed: {said.read_text(errors='replace')[-600:]}")
    rate = f"{fps.numerator}/{fps.denominator}"
    ff.run([
        "-framerate", rate, "-start_number", "1", "-i", str(pictures / "%05d.png"),
        "-f", "lavfi", "-i", f"color=c=0x{background[1:]}:s={size[0]}x{size[1]}:r={rate}",
        "-filter_complex", "[1][0]overlay=shortest=1:format=gbrp,format=yuv420p",
        "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-movflags", "+faststart",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", str(out),
    ], frames / float(fps))  # fmt: skip
    shutil.rmtree(scratch)
    return {"frames": frames, "width": size[0], "height": size[1]}
