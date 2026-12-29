"""Every effect against its stored picture. A change here changes what people have already made."""

import numpy as np
import pytest
from PIL import Image

from streampulse_media import reference


@pytest.fixture(scope="module")
def drawn():
    return reference.draw_all()


@pytest.mark.parametrize("name", [c["name"] for c in reference.cases()])
def test_effect_is_unchanged(drawn, name):
    want = np.asarray(Image.open(reference.folder() / "reference" / f"{name}.png").convert("RGB"))
    off = np.abs(drawn[name].astype(int) - want.astype(int))
    assert off.mean() < 1.0 and np.percentile(off, 99) <= 6, (off.mean(), off.max())


def test_effects_do_something(drawn):
    plain = drawn["plain"].astype(int)
    for name, image in drawn.items():
        if name != "plain":
            changed = np.abs(image.astype(int) - plain).max(axis=2) > 8
            assert changed.mean() > 0.005, name
