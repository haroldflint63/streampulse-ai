"""Titles, lower thirds and captions as transparent pictures.

apps/web/lib/studio/text.ts draws the same layout with the same font. Browsers and Pillow smooth the
edges of letters slightly differently, so text matches in place and size but not pixel for pixel.
"""

from functools import lru_cache
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray
from PIL import Image, ImageDraw
from pydantic import BaseModel, Field

from .ops import font


class TextSpec(BaseModel):
    style: Literal["title", "lower_third", "caption"] = "title"
    text: str = Field(max_length=300)
    sub: str = Field(default="", max_length=300)
    color: str = Field(default="#ffffff", pattern=r"^#[0-9a-fA-F]{6}$")
    accent: str = Field(default="#7c6cff", pattern=r"^#[0-9a-fA-F]{6}$")
    size: float = Field(default=1, ge=0.3, le=3)
    y: float | None = Field(default=None, ge=0, le=1)
    animate: Literal["none", "fade", "slide"] = "fade"


def motion(kind: str, t: float, length: float) -> tuple[float, float]:
    """Opacity, and sideways shift as a share of the width, `t` seconds into a clip."""
    if kind == "none":
        return 1.0, 0.0
    ramp = min(0.4, length / 3)
    k = max(0.0, min(1.0, t / ramp, (length - t) / ramp))
    eased = 1 - (1 - k) ** 3
    return eased, (-0.06 * (1 - eased) if kind == "slide" and t < length / 2 else 0.0)


def _wrap(d: Any, text: str, face: Any, width: float) -> list[str]:
    lines: list[str] = []
    for part in text.split("\n"):
        line = ""
        for word in part.split():
            trial = f"{line} {word}".strip()
            if line and d.textlength(trial, font=face) > width:
                lines.append(line)
                line = word
            else:
                line = trial
        lines.append(line)
    return lines


@lru_cache(maxsize=64)
def _draw(spec_json: str, width: int, height: int) -> NDArray[np.uint8]:
    spec = TextSpec.model_validate_json(spec_json)
    image = Image.new("RGBA", (width, height), (*_rgb(spec.color), 0))
    d = ImageDraw.Draw(image)
    unit = min(width, height * 16 / 9) / 1920 * spec.size
    if spec.style == "title":
        big, small = font(120 * unit), font(44 * unit, "IBMPlexSans-Regular")
        lines = _wrap(d, spec.text, big, width * 0.86)
        step = 132 * unit
        total = step * len(lines) + (70 * unit if spec.sub else 0)
        y = height * (spec.y if spec.y is not None else 0.5) - total / 2
        for line in lines:
            d.text(
                (width / 2, y + step / 2),
                line,
                font=big,
                fill=(*_rgb(spec.color), 255),
                anchor="mm",
            )
            y += step
        if spec.sub:
            d.text(
                (width / 2, y + 35 * unit),
                spec.sub,
                font=small,
                fill=(*_rgb(spec.color), 215),
                anchor="mm",
            )
    elif spec.style == "lower_third":
        big, small = font(62 * unit), font(36 * unit, "IBMPlexSans-Regular")
        x, y = width * 0.07, height * (spec.y if spec.y is not None else 0.76)
        d.rectangle((x, y, x + 8 * unit, y + 128 * unit), fill=(*_rgb(spec.accent), 255))
        d.text(
            (x + 32 * unit, y + 40 * unit),
            spec.text,
            font=big,
            fill=(*_rgb(spec.color), 255),
            anchor="lm",
        )
        d.text(
            (x + 32 * unit, y + 100 * unit),
            spec.sub,
            font=small,
            fill=(*_rgb(spec.color), 215),
            anchor="lm",
        )
    else:
        face = font(56 * unit)
        lines = _wrap(d, spec.text, face, width * 0.84)
        step = 72 * unit
        y = height * (spec.y if spec.y is not None else 0.86) - step * len(lines) / 2
        for line in lines:
            half = d.textlength(line, font=face) / 2 + 20 * unit
            d.rectangle((width / 2 - half, y, width / 2 + half, y + step), fill=(10, 11, 15, 190))
            d.text(
                (width / 2, y + step / 2),
                line,
                font=face,
                fill=(*_rgb(spec.color), 255),
                anchor="mm",
            )
            y += step
    return np.asarray(image)


def draw(spec: TextSpec, width: int, height: int) -> NDArray[np.uint8]:
    return _draw(spec.model_dump_json(), width, height)


def _rgb(text: str) -> tuple[int, int, int]:
    return int(text[1:3], 16), int(text[3:5], 16), int(text[5:7], 16)
