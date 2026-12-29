"""Frame rates as exact fractions, and SMPTE timecode, with drop-frame where it applies.

29.97 is 30000/1001. Rounding it drifts by a frame every few minutes, so rates are never floats.
"""

import re
from fractions import Fraction

RATES: dict[str, Fraction] = {
    "23.976": Fraction(24000, 1001),
    "24": Fraction(24),
    "25": Fraction(25),
    "29.97": Fraction(30000, 1001),
    "30": Fraction(30),
    "50": Fraction(50),
    "59.94": Fraction(60000, 1001),
    "60": Fraction(60),
}
DROP_FRAME = {Fraction(30000, 1001): 2, Fraction(60000, 1001): 4}


def nearest_rate(fps: Fraction) -> Fraction:
    """The standard rate within 0.1%, or the rate itself."""
    best = min(RATES.values(), key=lambda r: abs(r - fps))
    return best if abs(best - fps) / best < Fraction(1, 2000) else fps


def frame_at(seconds: float | Fraction, fps: Fraction) -> int:
    """The frame on screen at a time. Allows for timestamps that were rounded down."""
    return int(Fraction(seconds).limit_denominator(1_000_000) * fps + Fraction(1, 100))


def seconds_at(frame: int, fps: Fraction) -> Fraction:
    return Fraction(frame) / fps


def to_timecode(frame: int, fps: Fraction, drop: bool | None = None) -> str:
    """HH:MM:SS:FF, or HH:MM:SS;FF with dropped numbers. No frame is ever dropped, only numbers."""
    if frame < 0:
        raise ValueError("a frame number cannot be negative")
    base = round(fps)
    skip = DROP_FRAME.get(fps, 0)
    drop = bool(skip) if drop is None else drop and bool(skip)
    if drop:
        per_minute = base * 60 - skip
        per_ten = per_minute * 10 + skip
        tens, rest = divmod(frame, per_ten)
        frame += skip * 9 * tens
        if rest >= base * 60:
            frame += skip * ((rest - base * 60) // per_minute + 1)
    seconds, ff = divmod(frame, base)
    minutes, ss = divmod(seconds, 60)
    hh, mm = divmod(minutes, 60)
    return f"{hh % 24:02}:{mm:02}:{ss:02}{';' if drop else ':'}{ff:02}"


def from_timecode(text: str, fps: Fraction) -> int:
    match = re.fullmatch(r"(\d\d):(\d\d):(\d\d)([:;])(\d\d)", text)
    if not match:
        raise ValueError(f"{text!r} is not a timecode like 00:01:30:12")
    hh, mm, ss, ff = (int(match[i]) for i in (1, 2, 3, 5))
    base = round(fps)
    if mm > 59 or ss > 59 or ff >= base:
        raise ValueError(f"{text!r} is not a time at {float(fps):.3f} frames per second")
    frame = ((hh * 60 + mm) * 60 + ss) * base + ff
    if match[4] == ";":
        skip = DROP_FRAME.get(fps, 0)
        if not skip:
            raise ValueError("drop-frame timecode only exists at 29.97 and 59.94")
        if mm % 10 and ss == 0 and ff < skip:
            raise ValueError(f"{text!r} is one of the numbers that drop-frame skips")
        total = hh * 60 + mm
        frame -= skip * (total - total // 10)
    return frame
