"""Colour management with OpenColorIO, and OpenEXR image sequences.

An EXR holds scene light, which can be far brighter than a screen. A viewing transform turns it into a
picture. The EXR itself is never changed.
"""

from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from .ff import MediaError

ACES = "ocio://cg-config-v2.2.0_aces-v1.3_ocio-v2.4"


@lru_cache(maxsize=4)
def config(source: str = ACES) -> Any:
    """OpenColorIO ships the ACES config inside the library, so nothing is downloaded."""
    import PyOpenColorIO as ocio

    try:
        return ocio.Config.CreateFromFile(source)
    except ocio.Exception:
        return ocio.Config.CreateFromBuiltinConfig("cg-config-v1.0.0_aces-v1.3_ocio-v2.1")


def spaces() -> dict[str, Any]:
    c = config()
    return {
        "spaces": [s.getName() for s in c.getColorSpaces()],
        "views": {d: list(c.getViews(d)) for d in c.getDisplays()},
        "default": [c.getDefaultDisplay(), c.getDefaultView(c.getDefaultDisplay())],
    }


def _apply(transform: Any, image: NDArray[np.float32]) -> NDArray[np.float32]:
    import PyOpenColorIO as ocio

    try:
        cpu = config().getProcessor(transform).getDefaultCPUProcessor()
    except ocio.Exception as exc:
        raise MediaError(f"That color conversion is not possible: {exc}") from exc
    out = np.ascontiguousarray(image, np.float32).copy()
    cpu.applyRGB(out)
    return out


def convert(image: NDArray[np.float32], source: str, target: str) -> NDArray[np.float32]:
    import PyOpenColorIO as ocio

    return _apply(ocio.ColorSpaceTransform(src=source, dst=target), image)


def view(image: NDArray[np.float32], source: str = "ACEScg", display: str | None = None,
         look: str | None = None, exposure: float = 0) -> NDArray[np.uint8]:  # fmt: skip
    """Scene light to an 8-bit picture for a screen."""
    import PyOpenColorIO as ocio

    c = config()
    display = display or c.getDefaultDisplay()
    transform = ocio.DisplayViewTransform(
        src=source, display=display, view=look or c.getDefaultView(display)
    )
    out = _apply(transform, image * np.float32(2**exposure))
    return (np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)


def read_exr(path: Path) -> tuple[NDArray[np.float32], dict[str, Any]]:
    import OpenEXR

    try:
        with OpenEXR.File(str(path), separate_channels=True) as f:
            header = f.header()
            channels = f.channels()
            names = list(channels)
            rgb = [next((n for n in names if n.split(".")[-1] == c), None) for c in "RGB"]
            if None in rgb:
                raise MediaError("The EXR has no R, G and B channels.")
            image = np.stack([np.asarray(channels[n].pixels, np.float32) for n in rgb if n], -1)
    except MediaError:
        raise
    except Exception as exc:
        raise MediaError("This EXR could not be read.") from exc
    finite = image[np.isfinite(image)]
    return np.nan_to_num(image, posinf=65504, neginf=0), {
        "width": image.shape[1],
        "height": image.shape[0],
        "channels": names,
        "compression": str(header.get("compression", "")).split(".")[-1],
        "brightest": round(float(finite.max(initial=0)), 3),
        # How far above white the brightest light is.
        "stops_over_white": round(float(np.log2(max(1.0, finite.max(initial=1)))), 2),
        "metadata": {
            k: str(v)[:200] for k, v in header.items() if k not in ("channels", "compression")
        },
    }


def write_exr(path: Path, image: NDArray[np.float32], **metadata: Any) -> None:
    import OpenEXR

    header = {"compression": OpenEXR.ZIP_COMPRESSION, "type": OpenEXR.scanlineimage, **metadata}
    with OpenEXR.File(header, {"RGB": np.ascontiguousarray(image, np.float16)}) as f:
        f.write(str(path))
