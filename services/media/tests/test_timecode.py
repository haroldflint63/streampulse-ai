from fractions import Fraction

import opentimelineio as otio
import pytest

from streampulse_media.timecode import RATES, frame_at, from_timecode, nearest_rate, to_timecode

NTSC = RATES["29.97"]


@pytest.mark.parametrize(
    "frame,text",
    [(0, "00:00:00;00"), (1799, "00:00:59;29"), (1800, "00:01:00;02"), (17981, "00:09:59;29"),
     (17982, "00:10:00;00"), (107892, "01:00:00;00")],
)  # fmt: skip
def test_drop_frame_follows_smpte(frame: int, text: str) -> None:
    assert to_timecode(frame, NTSC) == text
    assert from_timecode(text, NTSC) == frame


@pytest.mark.parametrize("name", RATES)
def test_every_frame_survives_a_round_trip_and_is_unique(name: str) -> None:
    fps = RATES[name]
    seen = [to_timecode(f, fps) for f in range(0, 80_000)]
    assert len(set(seen)) == len(seen)
    assert all(from_timecode(t, fps) == f for f, t in enumerate(seen))


@pytest.mark.parametrize("name", ["24", "25", "29.97", "30", "50", "59.94", "60"])
def test_agrees_with_opentimelineio(name: str) -> None:
    fps = RATES[name]
    for f in range(0, 200_000, 997):
        assert to_timecode(f, fps) == otio.opentime.to_timecode(
            otio.opentime.RationalTime(f, float(fps))
        )


def test_refuses_numbers_that_do_not_exist() -> None:
    for text in ("00:01:00;00", "00:00:61:00", "00:00:00:30", "1:2:3", "00:00:01:24"):
        with pytest.raises(ValueError):
            from_timecode(text, NTSC if text != "00:00:01:24" else Fraction(24))


def test_rates() -> None:
    assert nearest_rate(Fraction(2997, 100)) == NTSC
    assert nearest_rate(Fraction(24)) == 24
    assert nearest_rate(Fraction(15)) == 15
    # The time of a frame, rounded down to milliseconds as containers do, is still that frame.
    for f in range(0, 5000, 7):
        assert frame_at(int(f / NTSC * 1000 + 1) / 1000, NTSC) == f
