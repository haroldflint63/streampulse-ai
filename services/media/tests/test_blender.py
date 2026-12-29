"""Needs Blender: set BLENDER to the program."""

import os
from fractions import Fraction
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from streampulse_media import blender, ff
from streampulse_media.frames import read
from streampulse_media.tasks import Title3D


@pytest.mark.parametrize(
    "bad",
    [{"text": ""}, {"text": "   "}, {"text": "a\nb"}, {"text": "x" * 41}, {"metal": "lead"},
     {"background": "red"}, {"seconds": 60}, {"script": "import os"}],
)  # fmt: skip
def test_only_checked_settings_reach_blender(bad: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        Title3D.model_validate({"text": "Fine", **bad})


@pytest.mark.skipif(not os.environ.get("BLENDER"), reason="Set BLENDER to test 3D titles.")
def test_draws_a_title_and_treats_code_as_words(tmp_path: Path) -> None:
    out = tmp_path / "title.mp4"
    # If the words were ever run, this file would appear.
    text = "open('hacked','w')"
    blender.title(tmp_path, out, text, "gold", "#00b140", (320, 180), Fraction(24), 6)
    info = ff.probe(out)
    assert (info.width, info.height, info.frames) == (320, 180, 6)
    last = list(read(out, info))[-1].astype(int)
    assert np.abs(last[2, 2] - [0, 177, 64]).max() < 12  # the background is the asked green
    gold = (last[..., 0] > last[..., 2] + 40) & (last[..., 0] > 90)
    assert 0.02 < gold.mean() < 0.6
    assert sorted(p.name for p in tmp_path.iterdir()) == ["title.mp4"]
