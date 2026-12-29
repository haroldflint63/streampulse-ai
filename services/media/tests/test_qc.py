"""Each defect is planted at a known place. The check must find that one, and only that one."""

from fractions import Fraction
from pathlib import Path

import numpy as np
import pytest
from conftest import X264, Make, moving

from streampulse_media import ff, qc

TONE = "sine=440:r=48000:d=10,volume=0.5,aformat=channel_layouts=stereo"


def found(
    path: Path, folder: Path, expect: qc.Expect | None = None, **more: str
) -> dict[str, list[qc.Issue]]:
    out: dict[str, list[qc.Issue]] = {}
    for i in qc.inspect(path, folder, expect, **more).issues:  # type: ignore[arg-type]
        if i.severity != "info":
            out.setdefault(i.check, []).append(i)
    return out


def film(make: Make, name: str, video: str = "null", audio: str = "anull", *extra: str) -> Path:
    return make(name, "-f", "lavfi", "-i", moving(10), "-f", "lavfi", "-i", TONE, "-vf", video, "-af",
                audio, *X264, "-c:a", "aac", "-b:a", "192k", *extra)  # fmt: skip


def test_a_clean_film_passes(clean: Path, tmp_path: Path) -> None:
    expect = qc.Expect(640, 360, Fraction(24))
    report = qc.inspect(clean, tmp_path, expect)
    assert [i.title for i in report.issues] == []
    assert report.score == 100
    status = {c["id"]: c["status"] for c in report.as_dict()["checks"]}
    assert status["loudness"] == status["subtitles"] == "skipped"
    assert status["black"] == status["resolution"] == "passed"


@pytest.mark.parametrize(
    "check,video,audio,start,end",
    [
        ("black", "drawbox=c=black:t=fill:enable='between(t,3,3.99)'", "anull", 3, 4),
        ("freeze", "loop=loop=36:size=1:start=96,trim=duration=10", "anull", 4, 5.5),
        ("silence", "null", "volume=0:enable='between(t,5,7)'", 5, 7),
        ("clipping", "null", "volume=40dB:enable='between(t,2,3)',aformat=s16", 2, 3),
    ],
)  # fmt: skip
def test_finds_a_planted_defect(make: Make, tmp_path: Path, check: str, video: str, audio: str,
                                start: float, end: float) -> None:  # fmt: skip
    issues = found(film(make, f"{check}{len(audio)}.mp4", video, audio), tmp_path)
    assert list(issues) == [check]
    assert len(issues[check]) == 1
    # An encoder keeps improving a still picture for a moment, so a freeze is noticed a little late.
    late = 0.35 if check == "freeze" else 0.15
    assert issues[check][0].start == pytest.approx(start, abs=late)
    assert issues[check][0].end == pytest.approx(end, abs=0.15)


def test_finds_wrong_size_and_rate(clean: Path, tmp_path: Path) -> None:
    issues = found(clean, tmp_path, qc.Expect(1920, 1080, Fraction(25)))
    assert set(issues) == {"resolution", "frame_rate"}


def test_finds_a_missing_audio_track(cuts: Path, tmp_path: Path) -> None:
    assert "audio_track" in found(cuts, tmp_path)
    assert "audio_track" not in found(cuts, tmp_path, qc.Expect(audio=False))


def test_finds_late_sound(make: Make, clean: Path, tmp_path: Path) -> None:
    late = make("late.mp4", "-i", str(clean), "-itsoffset", "0.3", "-i", str(clean), "-map", "0:v",
                "-map", "1:a", "-c", "copy", "-t", "10")  # fmt: skip
    issue = found(late, tmp_path)["sync"][0]
    assert issue.value == pytest.approx(0.3, abs=0.03)


def test_finds_missing_frames(make: Make, tmp_path: Path) -> None:
    gap = film(
        make, "gap.mp4", "select='not(between(t,4,4.99))'", "anull", "-fps_mode", "passthrough"
    )
    issues = found(gap, tmp_path)
    assert issues["timestamps"][0].start == pytest.approx(4, abs=0.1)


def test_finds_heavy_compression(make: Make, tmp_path: Path) -> None:
    rough = make("rough.mp4", "-f", "lavfi", "-i", moving(6), "-c:v", "mpeg4", "-q:v", "31", "-an")
    assert "compression" in found(rough, tmp_path, qc.Expect(audio=False))


def test_finds_damage(make: Make, clean: Path, tmp_path: Path) -> None:
    ts = make("whole.ts", "-i", str(clean), "-c", "copy")
    data = bytearray(ts.read_bytes())
    for i in range(len(data) // 2, len(data) // 2 + 30_000, 97):
        data[i] ^= 0xFF
    bad = tmp_path / "bad.ts"
    bad.write_bytes(data)
    assert "decode" in found(bad, tmp_path)


def test_loudness_is_measured(clean: Path, tmp_path: Path) -> None:
    issue = found(clean, tmp_path, qc.Expect(loudness=-14))["loudness"][0]
    assert issue.value is not None and issue.value < -15


def test_subtitles() -> None:
    text = (
        "1\n00:00:01,000 --> 00:00:03,000\nFine\n\n2\n00:00:02,500 --> 00:00:04,000\nOverlaps\n\n"
        "3\n00:00:05,000 --> 00:00:05,300\nFar too many words for a third of a second\n\n"
        "4\n00:00:09,000 --> 00:00:12,000\nAfter the end\n"
    )
    titles = [i.title for i in qc.check_subtitles(text, 10)]
    assert titles == ["Subtitles overlap", "Too fast to read", "Subtitle after the end"]
    cues = qc.parse_srt(text)
    assert qc.parse_srt(qc.to_srt(cues)) == cues


def test_probe_refuses_what_is_not_media(tmp_path: Path) -> None:
    bad = tmp_path / "x.mp4"
    bad.write_text("not a film")
    with pytest.raises(ff.MediaError):
        ff.probe(bad)


def test_a_title_is_not_black_but_bars_are_noted(make: Make, tmp_path: Path) -> None:
    video = "drawbox=c=black:t=fill:enable='between(t,3,3.99)',drawbox=x=200:y=170:w=80:h=6:c=white:t=fill:enable='between(t,3,3.99)',scale=640:260,setsar=1,pad=640:360:0:50"
    path = film(make, "title.mp4", video)
    report = qc.inspect(path, tmp_path)
    assert "black" not in {i.check for i in report.issues}
    assert next(c for c in report.as_dict()["checks"] if c["id"] == "aspect")["status"] == "note"
    assert qc.bars(path, report.info) == pytest.approx((640, 260, 0, 50), abs=2)


def test_a_loud_tone_is_not_clipping_but_a_smeared_flat_top_is() -> None:
    t = np.arange(4800) / 48_000
    tone = np.sin(2 * np.pi * 440 * t)
    assert not qc.clipped(np.abs(tone * 0.98))
    assert qc.clipped(np.abs(np.clip(tone * 6, -1, 1)))
    # What a lossy encoder leaves of a flat top: lower, and with ripple.
    ripple = 1 + 0.05 * np.sin(2 * np.pi * 9_000 * t)
    assert qc.clipped(np.minimum(np.abs(np.clip(tone * 6, -1, 1) * 0.9 * ripple), 1))
    assert not qc.clipped(np.abs(np.random.default_rng(1).normal(0, 0.2, 4800)).clip(0, 1))


def test_clipping_is_still_found_after_the_sound_was_turned_down() -> None:
    t = np.arange(4800) / 48_000
    flat = np.abs(np.clip(np.sin(2 * np.pi * 440 * t) * 6, -1, 1)) * 0.5
    overshoot = flat.copy()
    overshoot[::400] = 0.9  # a few samples far above the top, as an encoder leaves
    assert qc.clipped(flat) and qc.clipped(overshoot)


def test_a_smooth_picture_is_not_called_blocky(make: Make, tmp_path: Path) -> None:
    smooth = make("smooth.mp4", "-f", "lavfi", "-i",
                  "gradients=s=640x360:r=24:speed=0.05:c0=#803020:c1=#3080b0:n=2:seed=3,trim=duration=4",
                  *X264)  # fmt: skip
    assert "compression" not in found(smooth, tmp_path, qc.Expect(audio=False))
