"""Draws frames with the browser's own shaders, on a graphics card if there is one.

packages/effects/src/renderer.ts runs the same files in the same order, so the preview and the export
agree. Without a graphics card, Mesa runs the shaders on the processor: slower, same picture.
"""

import json
import os
import sys
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

import moderngl
import numpy as np
from numpy.typing import NDArray

from .frames import Frame

VERTEX = """#version 330
in vec2 at;
out vec2 uv;
void main() { uv = at * 0.5 + 0.5; gl_Position = vec4(at, 0.0, 1.0); }"""


def _effects_dir() -> Path:
    given = os.environ.get("EFFECTS_DIR")
    return Path(given) if given else Path(__file__).resolve().parents[3] / "packages" / "effects"


@lru_cache(maxsize=1)
def spec() -> dict[str, dict[str, float]]:
    data = json.loads((_effects_dir() / "effects.json").read_text())
    return {p["id"]: p for group in data["groups"] for p in group["params"]}


@lru_cache(maxsize=1)
def defaults() -> dict[str, float]:
    return {k: float(p["default"]) for k, p in spec().items()}


@dataclass
class Placement:
    crop: tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0)
    position: tuple[float, float] = (0.5, 0.5)
    scale: float = 1.0
    angle: float = 0.0
    cover: bool = False


@dataclass
class Layer:
    image: NDArray[np.uint8]  # RGB or RGBA
    effects: dict[str, Any] = field(default_factory=dict)
    placement: Placement = field(default_factory=Placement)
    opacity: float = 1.0


@dataclass
class Lut:
    size: int
    data: NDArray[np.float32]  # RGB, red changing fastest


class Renderer:
    def __init__(self, width: int, height: int) -> None:
        egl: dict[str, Any] = {"backend": "egl"} if sys.platform.startswith("linux") else {}
        self.ctx = moderngl.create_context(standalone=True, **egl)
        self.size = (width, height)
        square = np.array([-1, -1, 1, -1, -1, 1, 1, 1], "f4")
        self._square = self.ctx.buffer(square.tobytes())
        self._programs: dict[str, tuple[Any, Any]] = {}
        self._targets = [self._target() for _ in range(6)]
        self._sources: dict[int, Any] = {}
        self._luts: dict[str, tuple[Any, int]] = {}
        self._no_lut = self._lut_texture(Lut(2, np.zeros((8, 3), np.float32)))

    @property
    def name(self) -> str:
        return str(self.ctx.info["GL_RENDERER"])

    def add_lut(self, lut_id: str, lut: Lut) -> None:
        self._luts[lut_id] = (self._lut_texture(lut), lut.size)

    def draw(self, layers: list[Layer], frame: int, seconds: float) -> Frame:
        base, spare = self._targets[4], self._targets[5]
        base[1].clear(0, 0, 0, 1)
        for i, layer in enumerate(layers):
            done = self._layer(layer, i, frame, seconds)
            textures = {"below": base[0], "above": done[0]}
            self._pass("over", spare, textures, opacity=layer.opacity)
            base, spare = spare, base
        width, height = self.size
        raw = np.frombuffer(base[1].read(components=3, alignment=1), np.uint8)
        return raw.reshape(height, width, 3)

    def _layer(self, layer: Layer, index: int, frame: int, seconds: float) -> tuple[Any, Any]:
        fx = {**defaults(), **layer.effects}
        a, b, c, d = self._targets[:4]
        width, height = self.size
        pixel = (1 / width, 1 / height)
        p = layer.placement
        self._pass(
            "place", a, {"source": self._upload(index, layer.image)},
            source_size=(layer.image.shape[1], layer.image.shape[0]), frame_size=self.size,
            crop=p.crop, position=p.position, scale=p.scale, angle=p.angle, cover=float(p.cover),
        )  # fmt: skip
        lut = self._luts.get(fx.get("lut") or "")
        names = (
            "key_on", "key_tolerance", "key_softness", "key_spill", "key_view", "exposure",
            "contrast", "saturation", "temperature", "lift", "gamma", "gain_r", "gain_g", "gain_b",
        )  # fmt: skip
        self._pass(
            "grade", b, {"source": a[0], "lut": lut[0] if lut else self._no_lut},
            lut_size=float(lut[1] if lut else 2), lut_amount=fx["lut_amount"] if lut else 0.0,
            key_color=tuple(fx.get("key_color") or (0.0, 1.0, 0.0)), **{n: fx[n] for n in names},
        )  # fmt: skip
        unit = height / 1080
        if fx["blur"] > 0:
            sigma = fx["blur"] * unit
            self._pass("blur", a, {"source": b[0]}, direction=(pixel[0], 0.0), sigma=sigma)
            self._pass("blur", b, {"source": a[0]}, direction=(0.0, pixel[1]), sigma=sigma)
        if fx["bloom"] > 0:
            self._pass("bright", c, {"source": b[0]}, threshold=fx["bloom_threshold"])
            self._pass("blur", d, {"source": c[0]}, direction=(pixel[0], 0.0), sigma=14 * unit)
            self._pass("blur", c, {"source": d[0]}, direction=(0.0, pixel[1]), sigma=14 * unit)
        last = ("bloom", "sharpen", "edges", "vignette", "grain", "embers", "hologram")
        if any(fx[n] > 0 for n in last):
            self._pass(
                "finish", a, {"source": b[0], "glow": c[0]}, pixel=pixel, frame=float(frame),
                seconds=seconds, **{n: fx[n] for n in last},
            )  # fmt: skip
            return a
        return b

    def _pass(
        self, name: str, to: tuple[Any, Any], textures: dict[str, Any], **values: Any
    ) -> None:
        if name not in self._programs:
            folder = _effects_dir() / "shaders"
            body = (folder / "common.glsl").read_text() + (folder / f"{name}.frag").read_text()
            program = self.ctx.program(
                vertex_shader=VERTEX, fragment_shader="#version 330\n" + body
            )
            self._programs[name] = (
                program, self.ctx.vertex_array(program, [(self._square, "2f", "at")])
            )  # fmt: skip
        program, square = self._programs[name]
        for unit, (key, texture) in enumerate(textures.items()):
            if key in program:
                texture.use(unit)
                program[key].value = unit
        for key, value in values.items():
            if key in program:
                program[key].value = value
        to[1].use()
        square.render(moderngl.TRIANGLE_STRIP)

    def _target(self) -> tuple[Any, Any]:
        texture = self.ctx.texture(self.size, 4)
        texture.repeat_x = texture.repeat_y = False
        return texture, self.ctx.framebuffer([texture])

    def _upload(self, index: int, image: NDArray[np.uint8]) -> Any:
        height, width, channels = image.shape
        known = self._sources.get(index)
        if known is None or known.size != (width, height) or known.components != channels:
            if known is not None:
                known.release()
            known = self.ctx.texture((width, height), channels, alignment=1)
            known.repeat_x = known.repeat_y = False
            self._sources[index] = known
        known.write(np.ascontiguousarray(image).tobytes(), alignment=1)
        return known

    def _lut_texture(self, lut: Lut) -> Any:
        texture = self.ctx.texture3d(
            (lut.size,) * 3, 3, lut.data.astype(np.float16).tobytes(), alignment=1, dtype="f2"
        )
        texture.repeat_x = texture.repeat_y = texture.repeat_z = False
        return texture

    def close(self) -> None:
        self.ctx.release()


def read_cube(path: Path) -> Lut:
    """A .cube file, through OpenColorIO, resampled to 33 points if it has another size."""
    import PyOpenColorIO as ocio

    transform = ocio.FileTransform(str(path), interpolation=ocio.INTERP_BEST)
    try:
        cpu = ocio.Config.CreateRaw().getProcessor(transform).getDefaultCPUProcessor()
    except ocio.Exception as exc:
        from .ff import MediaError

        raise MediaError("This LUT could not be read.") from exc
    n = 33
    axis = np.linspace(0, 1, n, dtype=np.float32)
    b, g, r = np.meshgrid(axis, axis, axis, indexing="ij")
    grid = np.stack([r, g, b], -1).reshape(-1, 3).copy()
    cpu.applyRGB(grid)
    return Lut(n, grid)
