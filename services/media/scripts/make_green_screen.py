"""Draws the green-screen sample: a banded sphere with a small moon, on a studio green.

Everything is computed here, so the clip is original and free to use.

    python scripts/make_green_screen.py
"""

import subprocess
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[3] / "apps/web/public/media/green-screen.mp4"
W, H, FRAMES = 1280, 720, 120
GREEN = np.array([0.0, 0.62, 0.22])
LIGHT = np.array([-0.5, 0.65, 0.6]) / np.linalg.norm([-0.5, 0.65, 0.6])


def sphere(
    x: np.ndarray, y: np.ndarray, cx: float, cy: float, r: float
) -> tuple[np.ndarray, np.ndarray]:
    dx, dy = (x - cx) / r, (y - cy) / r
    d2 = dx**2 + dy**2
    z = np.sqrt(np.clip(1 - d2, 0, 1))
    # One pixel of soft edge, like a real camera.
    cover = np.clip((1 - np.sqrt(d2)) * r * H / 2 + 0.5, 0, 1)
    return cover, np.stack([dx, dy, z], -1)


def shade(n: np.ndarray, color: np.ndarray) -> np.ndarray:
    light = np.clip(n @ LIGHT, 0, 1)[..., None]
    shine = np.clip(2 * light[..., 0] * n[..., 2] - LIGHT[2], 0, 1)[..., None] ** 40
    rim = (1 - n[..., 2:3]) ** 3
    return color * (0.13 + 0.95 * light) + 0.8 * shine + rim * np.array([0.16, 0.12, 0.3])


def main() -> None:
    y, x = np.mgrid[0:H, 0:W]
    x, y = (x + 0.5 - W / 2) / (H / 2), -(y + 0.5 - H / 2) / (H / 2)
    ffmpeg = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r",
         "30000/1001", "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt",
         "yuv420p", "-g", "15", "-movflags", "+faststart", str(OUT)],
        stdin=subprocess.PIPE,
    )  # fmt: skip
    assert ffmpeg.stdin
    # Uneven studio lighting, so that keying it needs some tolerance.
    screen = GREEN * (1 - 0.12 * (x**2 + y**2) / 4)[..., None]
    for f in range(FRAMES):
        a = 2 * np.pi * f / FRAMES
        cover, n = sphere(x, y, 0.0, 0.03 * np.sin(a * 2), 0.56)
        turn = np.arctan2(n[..., 0], n[..., 2]) + a
        bands = 0.5 + 0.5 * np.tanh(6 * np.sin(5 * turn + 3 * n[..., 1]))
        color = bands[..., None] * np.array([0.92, 0.45, 0.24]) + (1 - bands[..., None]) * np.array(
            [0.95, 0.86, 0.72]
        )
        image = screen * (1 - cover[..., None]) + shade(n, color) * cover[..., None]
        mc, mn = sphere(x, y, 0.95 * np.cos(a), 0.22 * np.sin(a) + 0.1, 0.13)
        behind = np.sin(a) > 0
        mc = mc * (1 - cover) if behind else mc
        moon = shade(mn, np.array([0.55, 0.62, 0.85]))
        image = image * (1 - mc[..., None]) + moon * mc[..., None]
        ffmpeg.stdin.write((np.clip(image, 0, 1) * 255 + 0.5).astype(np.uint8).tobytes())
    ffmpeg.stdin.close()
    ffmpeg.wait()


if __name__ == "__main__":
    main()
