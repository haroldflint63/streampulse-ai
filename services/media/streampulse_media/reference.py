"""Pictures that both renderers must reproduce. See packages/effects/test."""

import json
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from .frames import Frame
from .render import Layer, Lut, Placement, Renderer, _effects_dir

SIZE = (640, 360)
FRAME, SECONDS = 37, 1.54


def folder() -> Path:
    return _effects_dir() / "test"


def source() -> Frame:
    """Ramps, saturated colors, hard edges, fine lines and a green screen in one picture."""
    w, h = SIZE
    y, x = np.mgrid[0:h, 0:w].astype(np.float64)
    img = np.stack([x / w, y / h, 1 - x / w], -1) * 0.8 + 0.1
    img[: h // 4, : w // 2] = (x[: h // 4, : w // 2] / (w / 2))[..., None]
    for i, c in enumerate([(1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 0), (0, 1, 1), (1, 0, 1)]):
        img[: h // 4, w // 2 + i * w // 12 : w // 2 + (i + 1) * w // 12] = c
    img[h // 2 :, w // 2 :] = (0.1, 0.7, 0.2)
    disc = (x - w * 0.75) ** 2 + (y - h * 0.75) ** 2 < (h * 0.17) ** 2
    img[disc] = (0.9, 0.5, 0.3)
    lines = (x < w / 4) & (y > h * 0.6)
    img[lines] = ((x[lines] // 4) % 2)[..., None]
    out: Frame = (img * 255 + 0.5).astype(np.uint8)
    return out


def lut() -> Lut:
    n = 9
    b, g, r = np.meshgrid(*[np.linspace(0, 1, n)] * 3, indexing="ij")
    data = np.stack([r**0.8, g, np.clip(b * 0.7 + 0.1, 0, 1)], -1)
    return Lut(n, data.reshape(-1, 3).astype(np.float32))


def cases() -> list[dict[str, Any]]:
    data: list[dict[str, Any]] = json.loads((folder() / "cases.json").read_text())
    return data


def draw_all() -> dict[str, Frame]:
    renderer = Renderer(*SIZE)
    renderer.add_lut("test", lut())
    image = source()
    out = {}
    for c in cases():
        place: dict[str, Any] = {
            k: tuple(v) if isinstance(v, list) else v for k, v in c.get("placement", {}).items()
        }
        layer = Layer(image, c["effects"], Placement(**place), c.get("opacity", 1))
        out[c["name"]] = renderer.draw([layer], FRAME, SECONDS).copy()
    renderer.close()
    return out


def write() -> None:
    to = folder() / "reference"
    to.mkdir(parents=True, exist_ok=True)
    Image.fromarray(source()).save(to / "source.png", optimize=True)
    for name, image in draw_all().items():
        Image.fromarray(image).save(to / f"{name}.png", optimize=True)
    table = lut()
    (to / "lut.json").write_text(json.dumps({"size": table.size, "data": np.asarray(table.data).round(6).ravel().tolist()}))  # fmt: skip


if __name__ == "__main__":
    write()
