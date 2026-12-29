"""Makes short clips whose every frame carries its own number as black and white bars.

The browser tests read the number back to prove that the Studio shows the exact frame.

    python scripts/make_counters.py
"""

import subprocess
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[3] / "apps/web/e2e/fixtures"
W, H, BITS, FRAMES = 320, 180, 8, 90
RATES = {"24": "24", "2997": "30000/1001", "60": "60"}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, rate in RATES.items():
        ffmpeg = subprocess.Popen(
            ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray",
             "-s", f"{W}x{H}", "-r", rate, "-i", "-", "-c:v", "libx264", "-crf", "24",
             "-g", "48", "-bf", "3", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
             str(OUT / f"count-{name}.mp4")],
            stdin=subprocess.PIPE,
        )  # fmt: skip
        assert ffmpeg.stdin
        for n in range(FRAMES):
            bits = [255 if n >> b & 1 else 0 for b in reversed(range(BITS))]
            row = np.repeat(np.array(bits, np.uint8), W // BITS)
            ffmpeg.stdin.write(np.tile(row, (H, 1)).tobytes())
        ffmpeg.stdin.close()
        if ffmpeg.wait():
            raise SystemExit(f"ffmpeg failed for {name}")


if __name__ == "__main__":
    main()
