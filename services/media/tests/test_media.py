import itertools
import json
import subprocess
from fractions import Fraction
from pathlib import Path

import numpy as np
import pytest
from conftest import X264, Make, moving

from streampulse_media import ff, ops, otio_io, qc, scenes, speech, vision
from streampulse_media.frames import read
from streampulse_media.highlight import as_project, export
from streampulse_media.project import Clip, Project, Rate, Track, render, source_frame


@pytest.fixture(scope="session")
def counter(make: Make) -> Path:
    """Eight stripes spell each frame's number in binary, which survives any encoder. 100 frames."""
    return make("counter.mp4", "-f", "lavfi", "-i",
                "color=black:s=320x180:r=30000/1001,format=gray,geq=lum='255*mod(floor(N/pow(2,floor(X/40))),2)',trim=end_frame=100",
                "-f", "lavfi", "-i", "sine=300:r=48000:d=3.3366", "-c:v", "libx264", "-qp", "4",
                "-pix_fmt", "yuv420p", "-c:a", "aac")  # fmt: skip


def number(frame: np.ndarray) -> int:
    return sum(1 << i for i in range(8) if frame[:, 40 * i + 8 : 40 * i + 32].mean() > 127)


def numbers(path: Path, **more: float) -> list[int]:
    return [number(f) for f in read(path, ff.probe(path), **more)]  # type: ignore[arg-type]


def test_probe(counter: Path, clean: Path) -> None:
    info = ff.probe(counter)
    assert (info.width, info.height, info.fps, info.frames) == (
        320,
        180,
        Fraction(30000, 1001),
        100,
    )
    assert not info.variable_rate and info.has_audio
    assert ff.probe(clean).fps == 24


def test_probe_sees_uneven_frames(make: Make) -> None:
    uneven = make("vfr.mp4", "-f", "lavfi", "-i", moving(6, "30"), "-vf",
                  "select='not(mod(n,3))+gt(n,90)'", "-fps_mode", "vfr", *X264)  # fmt: skip
    assert ff.probe(uneven).variable_rate


def test_frames_are_exact(counter: Path, tmp_path: Path) -> None:
    assert numbers(counter) == list(range(100))
    info = ff.probe(counter)
    for n in (0, 1, 37, 98, 99):
        ops.still(counter, info, tmp_path / "f.png", n)
        from PIL import Image

        assert number(np.asarray(Image.open(tmp_path / "f.png"))) == n


def test_trim_keeps_exactly_the_frames_asked_for(counter: Path, tmp_path: Path) -> None:
    fps = float(ff.probe(counter).fps)
    ops.trim(ops.Tool(), counter, ff.probe(counter), tmp_path / "t.mp4", 20 / fps, 50 / fps)
    assert numbers(tmp_path / "t.mp4") == list(range(20, 50))


def test_transcode_shapes(clean: Path, tmp_path: Path) -> None:
    info = ff.probe(clean)
    for shape, size in {"16:9": (640, 360), "9:16": (360, 640), "1:1": (360, 360)}.items():
        out = tmp_path / "o.mp4"
        ops.transcode(ops.Tool(), clean, info, out, "360p", shape, "crop", "small", None, None)
        got = ff.probe(out)
        assert (got.width, got.height) == size
        assert got.duration == pytest.approx(info.duration, abs=0.1)
    assert ops.frame_size("1080p", "9:16") == (1080, 1920)
    assert ops.frame_size("4k", "16:9") == (3840, 2160)


def test_concat_mixes_sizes_and_silent_clips(
    clean: Path, cuts: Path, counter: Path, tmp_path: Path
) -> None:
    sources = [(p, ff.probe(p)) for p in (counter, cuts, clean)]
    ops.concat(ops.Tool(), sources, tmp_path / "c.mp4")
    got = ff.probe(tmp_path / "c.mp4")
    assert got.has_audio and got.fps == Fraction(30000, 1001)
    assert got.duration == pytest.approx(3.337 + 10 + 10, abs=0.15)


def test_hls_offers_several_sizes(clean: Path, tmp_path: Path) -> None:
    assert ops.hls(ops.Tool(), clean, ff.probe(clean), tmp_path) == [360]
    assert "360p/index.m3u8" in (tmp_path / "master.m3u8").read_text()
    assert len(list((tmp_path / "360p").glob("*.ts"))) == 3


def test_waveform_and_strip(clean: Path, tmp_path: Path) -> None:
    ops.waveform(clean, tmp_path / "w.json")
    data = json.loads((tmp_path / "w.json").read_text())
    assert len(data["peaks"]) == pytest.approx(500, abs=5)
    assert 0.02 < max(data["peaks"]) <= 1
    assert ops.filmstrip(ops.Tool(), clean, ff.probe(clean), tmp_path / "s.jpg", 20)["count"] == 20


def test_finds_cuts_at_the_right_frame(cuts: Path) -> None:
    shots = scenes.detect(cuts, ff.probe(cuts))
    assert [s.start_frame for s in shots] == [0, 48, 96, 144, 192]
    assert shots[-1].end_frame == 240


def test_one_moving_shot_stays_one_shot(clean: Path) -> None:
    assert len(scenes.detect(clean, ff.probe(clean))) == 1


def test_finds_a_fade(make: Make) -> None:
    faded = make("fade.mp4", "-f", "lavfi", "-i", moving(8), "-filter_complex",
                 "[0:v]split[a][b];[a]trim=0:4,fade=out:st=3:d=1[c];"
                 "[b]trim=4:8,setpts=PTS-STARTPTS,fade=in:d=1[d];[c][d]concat", *X264)  # fmt: skip
    shots = scenes.detect(faded, ff.probe(faded))
    assert [s.kind for s in shots] == ["start", "fade"]
    assert shots[1].start == pytest.approx(4, abs=0.35)


def noise(size: int = 700) -> np.ndarray:
    import cv2

    rng = np.random.default_rng(3)
    return cv2.GaussianBlur(rng.integers(0, 255, (size, size, 3), np.uint8), (0, 0), 3)


def test_names_camera_moves() -> None:
    import cv2

    wide = noise()
    grey = cv2.cvtColor(wide, cv2.COLOR_RGB2GRAY)
    grey = cv2.normalize(grey, None, 0, 255, cv2.NORM_MINMAX)

    def moves(step: tuple[int, int]) -> str:
        views = [
            grey[200 + step[1] * i : 380 + step[1] * i, 200 + step[0] * i : 520 + step[0] * i]
            for i in range(8)
        ]
        pairs = [vision.camera_move(a, b, 0.1) for a, b in itertools.pairwise(views)]
        return vision.describe([m for m in pairs if m])

    assert moves((4, 0)) == "pan right"
    assert moves((-4, 0)) == "pan left"
    assert moves((0, -3)) == "tilt up"
    assert moves((0, 0)) == "still"


def test_tracker_follows_and_admits_when_it_is_lost() -> None:
    background, thing = noise() // 3, noise(80)[:50, :60] // 2 + 120
    tracker = None
    for i in range(40):
        frame = background[:360, :640].copy()
        x, y = 60 + 6 * i, 100 + 2 * i
        if not 20 <= i < 24:
            frame[y : y + 50, x : x + 60] = thing
        if tracker is None:
            tracker = vision.Tracker(frame, (x, y, 60, 50))
            continue
        box = tracker.step(frame)
        if 20 <= i < 24:
            assert box is None
        else:
            assert box is not None and np.hypot(box[0] - x, box[1] - y) < 6


def looking(*spots: tuple[float, int]) -> list[int]:
    """Interest in narrow places: (position, weight)."""
    out = [1] * vision.COLUMNS
    for at, weight in spots:
        out[int(at * vision.COLUMNS)] += weight
    return out


def test_crop_follows_smoothly_and_jumps_only_on_cuts() -> None:
    seen = [looking((0.2, 900))] * 50 + [looking((0.8, 900))] * 50
    path = vision.follow(seen, 10, [5.0], 0.3)
    assert abs(path[49] - 0.2) < 0.15 and abs(path[50] - 0.8) < 0.15
    without = vision.follow(seen, 10, [], 0.3)
    assert max(abs(np.diff(without))) < 0.08  # no cut, so it has to travel


def test_crop_chooses_a_subject_instead_of_the_gap_between_two() -> None:
    path = vision.follow([looking((0.15, 500), (0.85, 400))] * 30, 10, [], 0.3)
    assert all(abs(p - 0.15) < 0.16 for p in path)
    # A subject that jitters does not make the camera shake.
    shaky = [looking((0.5 + 0.04 * (i % 2), 900)) for i in range(40)]
    assert np.ptp(vision.follow(shaky, 10, [], 0.3)) < 0.01


# ---- timelines -----------------------------------------------------------------------------------------


def timeline(clips: list[Clip], fps: Fraction = Fraction(30000, 1001), **more: object) -> Project:
    return Project(fps=Rate(num=fps.numerator, den=fps.denominator), width=320, height=180,
                   tracks=[Track(id="v1", kind="video", clips=clips)], **more)  # type: ignore[arg-type]  # fmt: skip


def test_timeline_puts_the_right_frame_in_every_place(counter: Path, tmp_path: Path) -> None:
    media = {"a": (counter, ff.probe(counter))}
    project = timeline([
        Clip(id="one", asset="a", start=0, length=10, source_in=30),
        Clip(id="fast", asset="a", start=15, length=10, source_in=0, speed=2),
        Clip(id="slow", asset="a", start=25, length=10, source_in=60, speed=0.5),
    ])  # fmt: skip
    out = render(project, media, tmp_path / "r.mp4")
    assert out["frames"] == 35
    want = [*range(30, 40), *([0] * 5), *range(0, 20, 2), *(60 + i // 2 for i in range(10))]
    got = numbers(tmp_path / "r.mp4")
    assert got == want  # the gap is black, which reads as 0
    assert ff.probe(tmp_path / "r.mp4").has_audio


def test_part_of_a_timeline_equals_that_part_of_the_whole(counter: Path, tmp_path: Path) -> None:
    media = {"a": (counter, ff.probe(counter))}
    project = timeline([Clip(id="one", asset="a", start=0, length=60, source_in=5)])
    render(project, media, tmp_path / "p.mp4", first=20, last=40)
    assert numbers(tmp_path / "p.mp4") == list(range(25, 45))


def test_other_rates_keep_time() -> None:
    clip = Clip(id="x", asset="a", start=0, length=240)
    source, line = Fraction(30000, 1001), Fraction(24)
    for f in range(240):
        assert source_frame(clip, f, source, line) == int(
            Fraction(f, 24) * source + Fraction(1, 1000)
        )


def test_project_refuses_overlaps_and_unknown_effects() -> None:
    with pytest.raises(ValueError, match="overlap"):
        timeline(
            [
                Clip(id="a", start=0, length=10, kind="color"),
                Clip(id="b", start=9, length=5, kind="color"),
            ]
        )
    with pytest.raises(ValueError, match="no effect"):
        Clip(id="a", start=0, length=10, effects={"rm -rf": 1})
    assert Clip(id="a", start=0, length=1, effects={"exposure": 999}).effects["exposure"] < 10


def test_otio_round_trip(counter: Path) -> None:
    info = ff.probe(counter)
    from streampulse_media.text import TextSpec

    project = Project(
        name="Trip", fps=Rate(num=24, den=1), width=1280, height=720,
        tracks=[
            Track(id="v1", kind="video", name="Main", clips=[
                Clip(id="a", asset="a" * 16, start=5, length=20, source_in=10, speed=2, effects={"blur": 3}),
                Clip(id="b", asset="a" * 16, start=30, length=12, opacity=0.5)]),
            Track(id="v2", kind="video", muted=True, name="Titles", clips=[
                Clip(id="t", kind="text", start=0, length=24, text=TextSpec(text="Hello"))]),
            Track(id="a1", kind="audio", name="Music", clips=[Clip(id="m", asset="a" * 16, start=0, length=40)]),
        ],
        markers=[{"frame": 12, "name": "Here"}],
    )  # fmt: skip
    facts = {
        "a" * 16: {
            "name": "counter.mp4",
            "url": "streampulse:x/counter.mp4",
            "fps": (30000, 1001),
            "frames": info.frames,
        }
    }
    import opentimelineio as otio

    text = otio.adapters.write_to_string(otio_io.to_otio(project, facts), "otio_json")
    back, lost = otio_io.from_otio(otio_io.read_text(text), lambda url, name: "a" * 16)
    assert lost == []
    assert back == project


def test_otio_from_another_program_says_what_was_lost() -> None:
    import opentimelineio as otio

    tl = otio.schema.Timeline("Other")
    track = otio.schema.Track("V", kind="Video")
    r = otio.opentime.TimeRange(
        otio.opentime.RationalTime(0, 25), otio.opentime.RationalTime(50, 25)
    )
    track.append(
        otio.schema.Clip("known.mov", otio.schema.ExternalReference("file:///x/known.mov"), r)
    )
    track.append(
        otio.schema.Clip("other.mov", otio.schema.ExternalReference("file:///x/other.mov"), r)
    )
    tl.tracks.append(track)
    project, lost = otio_io.from_otio(tl, lambda url, name: "b" * 16 if "known" in url else None)
    assert project.fps.value == 25 and project.tracks[0].clips[0].length == 50
    assert lost == ["other.mov: its media is not in the library"]


def test_highlight(clean: Path, tmp_path: Path) -> None:
    info = ff.probe(clean)
    motion = vision.motion(clean, info, [{"index": 0, "start": 0.0}])
    made = export(clean, info, tmp_path / "h.mp4", start=2, end=4, shape="9:16", preset="360p",
                  motion=motion, cues=[qc.Cue(2.5, 3.5, "A caption")])  # fmt: skip
    got = ff.probe(tmp_path / "h.mp4")
    assert (got.width, got.height, got.frames) == (360, 640, 48)
    assert made["follows_subject"] and got.has_audio
    frames = list(read(tmp_path / "h.mp4", got))
    band = [f[430:500, 60:300].astype(int).max() for f in frames]
    assert band[24] > 240  # white letters while the caption shows
    assert (
        as_project("H", "a", info, 48, 96, 360, 640, [qc.Cue(2.5, 3.5, "A")])
        .tracks[1]
        .clips[0]
        .start
        == 12
    )


def test_highlight_leaves_out_black_bars(make: Make, tmp_path: Path) -> None:
    wide = make(
        "wide.mp4",
        "-f",
        "lavfi",
        "-i",
        "color=white:s=640x260:r=24:d=2",
        "-vf",
        "pad=640:360:0:50",
        *X264,
    )
    info = ff.probe(wide)
    from streampulse_media.tasks import content_box

    box = content_box(qc.bars(wide, info), info)
    for shape in ("9:16", "16:9", "1:1"):
        export(
            wide, info, tmp_path / "w.mp4", start=0, end=1, shape=shape, preset="360p", picture=box
        )
        assert next(iter(read(tmp_path / "w.mp4", ff.probe(tmp_path / "w.mp4")))).min() > 235


def test_captions_break_at_pauses_and_length() -> None:
    words = [
        {"text": w, "start": i * 0.3, "end": i * 0.3 + 0.25}
        for i, w in enumerate(["one", "two", "three.", "four", "five"])
    ]
    words.append({"text": "later", "start": 5.0, "end": 5.4})
    assert [c.text for c in speech.cues(words)] == ["one two three.", "four five", "later"]


def test_exr_and_aces(tmp_path: Path) -> None:
    from streampulse_media import color

    light = np.zeros((4, 6, 3), np.float32)
    light[:] = [0.18, 0.18, 0.18]
    light[0, 0] = [16, 16, 16]
    color.write_exr(tmp_path / "x.exr", light)
    back, facts = color.read_exr(tmp_path / "x.exr")
    assert np.allclose(back, light, atol=1e-3)
    assert facts["stops_over_white"] == 4
    picture = color.view(back)
    grey, bright = picture[2, 2], picture[0, 0]
    assert grey.max() - grey.min() <= 1 and 80 < grey[0] < 130  # middle grey stays middle grey
    assert bright.min() > 235  # and 4 stops over white is not simply cut off below that
    around = color.convert(color.convert(light, "ACEScg", "ACEScct"), "ACEScct", "ACEScg")
    assert np.allclose(around, light, atol=1e-3)


def test_uploads_cannot_make_ffmpeg_open_other_files(tmp_path: Path) -> None:
    trap = tmp_path / "trap.m3u8"
    trap.write_text("#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9/secret\n#EXT-X-ENDLIST\n")
    with pytest.raises(ff.MediaError):
        ff.run([*ff.SAFE_INPUT, "-i", str(trap), "-f", "null", "-"])


def test_ffmpeg_can_be_cancelled_and_timed_out() -> None:
    endless = ["-f", "lavfi", "-re", "-i", "testsrc2", "-f", "null", "-"]
    with pytest.raises(ff.Cancelled):
        ff.run(endless, cancelled=lambda: True)
    with pytest.raises(ff.MediaError, match="limit"):
        ff.run(endless, timeout=0.5)
    assert (
        subprocess.run(["pgrep", "-f", "lavfi -re -i testsrc2"], capture_output=True).stdout == b""
    )
