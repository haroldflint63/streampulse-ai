"""Automatic quality control: decodes the whole file and reports what is wrong, where, and what to do.

Every check ends as passed, note, warning, failed or skipped, and a skipped check says why. Nothing is
passed without having been measured.
"""

import itertools
import re
from collections import defaultdict
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Any

import numpy as np

from . import ff
from .ff import SAFE_INPUT, Cancelled, MediaError, MediaInfo, Progress
from .frames import read
from .timecode import frame_at, to_timecode

WEIGHT = {"error": 15, "warning": 5, "info": 0}


@dataclass
class Expect:
    """What the file is supposed to be. Checks for things not given here are skipped."""

    width: int | None = None
    height: int | None = None
    fps: Fraction | None = None
    audio: bool = True
    loudness: float | None = None  # LUFS
    max_bitrate: int | None = None


@dataclass
class Issue:
    check: str
    severity: str  # error, warning or info
    title: str
    detail: str
    fix: str
    start: float | None = None
    end: float | None = None
    value: float | None = None

    def as_dict(self, fps: Fraction | None) -> dict[str, Any]:
        out: dict[str, Any] = self.__dict__.copy()
        if self.start is not None and fps:
            out["frame"] = frame_at(self.start, fps)
            out["timecode"] = to_timecode(out["frame"], fps)
            if self.end is not None:
                out["end_frame"] = frame_at(self.end, fps)
        return out


CHECKS: dict[str, str] = {
    "decode": "Decodes without errors",
    "black": "No unexpected black frames",
    "freeze": "No frozen picture",
    "silence": "No unexpected silence",
    "clipping": "Audio does not clip",
    "loudness": "Loudness is on target",
    "audio_track": "Has an audio track",
    "resolution": "Resolution is as expected",
    "aspect": "Pixels are square, with no black bars",
    "frame_rate": "Frame rate is as expected and steady",
    "timestamps": "Timestamps have no gaps",
    "sync": "Sound and picture start and end together",
    "bitrate": "Bitrate is steady",
    "compression": "No visible compression blocks",
    "levels": "Brightness stays in the legal range",
    "subtitles": "Subtitle timing is right",
}


@dataclass
class Report:
    info: MediaInfo
    issues: list[Issue] = field(default_factory=list)
    skipped: dict[str, str] = field(default_factory=dict)
    measured: dict[str, Any] = field(default_factory=dict)

    @property
    def score(self) -> int:
        """100, less 15 for each kind of error and 5 for each kind of warning, a little more when it
        happens often. A rule of thumb for sorting files, not a standard."""
        lost = 0.0
        for check in CHECKS:
            found = [WEIGHT[i.severity] for i in self.issues if i.check == check]
            if found:
                lost += max(found) * min(2.0, 1 + 0.25 * (sum(w > 0 for w in found) - 1))
        return max(0, round(100 - lost))

    def as_dict(self) -> dict[str, Any]:
        fps = self.info.fps if self.info.has_video else None
        rows = []
        for check, title in CHECKS.items():
            worst = {i.severity for i in self.issues if i.check == check}
            status = next(
                (
                    s
                    for s, i in (("failed", "error"), ("warning", "warning"), ("note", "info"))
                    if i in worst
                ),
                "passed",
            )
            if check in self.skipped:
                status = "skipped"
            rows.append(
                {"id": check, "title": title, "status": status, "why": self.skipped.get(check, "")}
            )
        order = {"error": 0, "warning": 1, "info": 2}
        issues = sorted(self.issues, key=lambda i: (order[i.severity], i.start or 0))
        return {
            "score": self.score,
            "checks": rows,
            "issues": [{"id": n, **i.as_dict(fps)} for n, i in enumerate(issues)],
            "measured": self.measured,
            "info": self.info.as_dict(),
        }


def inspect(
    path: Path,
    folder: Path,
    expect: Expect | None = None,
    subtitles: str | None = None,
    progress: Progress | None = None,
    cancelled: Any = None,
) -> Report:
    expect = expect or Expect()
    info = ff.probe(path)
    report = Report(info)
    step = progress or (lambda _: None)
    _facts(report, expect)
    _packets(path, report)
    step(0.05)
    if info.has_video:
        _picture(path, folder, report, lambda p: step(0.05 + 0.65 * p), cancelled)
    else:
        for c in ("black", "freeze", "resolution", "aspect", "frame_rate", "compression", "levels"):
            report.skipped[c] = "The file has no picture."
    if info.has_audio:
        _sound(path, report, expect, lambda p: step(0.7 + 0.3 * p), cancelled)
    else:
        for c in ("silence", "clipping", "loudness", "sync"):
            report.skipped[c] = "The file has no sound."
    if subtitles is None:
        report.skipped["subtitles"] = "No subtitle file was given."
    else:
        report.issues += check_subtitles(subtitles, info.duration)
    step(1)
    return report


def _facts(report: Report, expect: Expect) -> None:
    info, add = report.info, report.issues.append
    if not info.has_audio and expect.audio:
        add(Issue("audio_track", "error", "No audio track", "The file has picture only.",
                  "Export again with audio, or mark the file as silent on purpose."))  # fmt: skip
    if not info.has_video:
        return
    if expect.width and expect.height:
        if (info.width, info.height) != (expect.width, expect.height):
            smaller = info.width * info.height < expect.width * expect.height
            add(Issue("resolution", "error" if smaller else "warning", "Wrong resolution",
                      f"{info.width}×{info.height}, expected {expect.width}×{expect.height}.",
                      "Export again from the source. Scaling up does not bring detail back."
                      if smaller else "Scale down on delivery."))  # fmt: skip
    else:
        report.skipped["resolution"] = "No resolution was asked for."
    if info.variable_rate:
        add(Issue("frame_rate", "warning", "Frames are unevenly spaced",
                  "This is common in phone and screen recordings. Editors drift out of sync with it.",
                  f"Convert to a steady {float(info.fps):.3f} frames per second first."))  # fmt: skip
    if expect.fps and abs(expect.fps - info.fps) / expect.fps > Fraction(1, 2000):
        add(Issue("frame_rate", "error", "Wrong frame rate",
                  f"{float(info.fps):.3f}, expected {float(expect.fps):.3f}.",
                  "Export again at the right rate. Converting repeats or drops frames."))  # fmt: skip


def _packets(path: Path, report: Report) -> None:
    """Timestamps and sizes, without decoding."""
    info = report.info
    data = ff.ffprobe(
        path, "-show_entries", "packet=codec_type,pts_time,duration_time,size:stream=codec_type,start_time",
        timeout=300,
    )  # fmt: skip
    first: dict[str, float] = {}
    for s in data.get("streams", []):
        if "start_time" in s:
            first.setdefault(s["codec_type"], float(s["start_time"]))
    times: dict[str, list[tuple[float, float]]] = defaultdict(list)
    per_second: dict[int, int] = defaultdict(int)
    for p in data.get("packets", []):
        if "pts_time" not in p:
            continue
        t = float(p["pts_time"])
        times[p["codec_type"]].append((t, float(p.get("duration_time") or 0)))
        if p["codec_type"] == "video":
            per_second[int(t)] += int(p.get("size") or 0)
    for kind, rows in times.items():
        if kind not in ("video", "audio") or len(rows) < 3:
            continue
        rows.sort()
        usual = float(np.median([b[0] - a[0] for a, b in itertools.pairwise(rows)]))
        if kind == "video" and info.variable_rate:
            usual *= 4
        for (a, _), (b, _) in itertools.pairwise(rows):
            if b - a > max(2.5 * usual, usual + 0.02):
                report.issues.append(
                    Issue(
                        "timestamps",
                        "error",
                        f"Gap in the {kind} timestamps",
                        f"Nothing for {b - a:.2f} s.",
                        "Frames are missing. Take the section from the source again.",
                        a + usual,
                        b,
                        round(b - a, 3),
                    )
                )
    if info.has_video and info.has_audio:
        late = first.get("audio", 0) - first.get("video", 0)
        if abs(late) > 0.045:
            report.issues.append(
                Issue(
                    "sync",
                    "error" if abs(late) > 0.12 else "warning",
                    "Sound may be out of sync",
                    f"Sound starts {abs(late) * 1000:.0f} ms {'after' if late > 0 else 'before'} "
                    "the picture. Listen to be sure: this measures where they start, not what is "
                    "said.",
                    f"Move the sound {abs(late) * 1000:.0f} ms "
                    f"{'earlier' if late > 0 else 'later'}.",
                    0,
                    value=round(late, 3),
                )
            )
        ends = {k: max(t + d for t, d in rows) for k, rows in times.items() if rows}
        apart = ends.get("audio", 0) - ends.get("video", 0)
        if abs(apart) > max(0.25, 2 / float(info.fps)):
            report.issues.append(
                Issue(
                    "sync",
                    "warning",
                    "Sound and picture have different lengths",
                    f"The {'sound' if apart > 0 else 'picture'} is {abs(apart):.2f} s longer.",
                    "Trim the longer one, or look for a missing section.",
                    min(ends.values()),
                    value=round(apart, 3),
                )
            )
    whole = [per_second[s] * 8 for s in sorted(per_second)][:-1]
    report.measured["bitrate_per_second"] = whole
    if len(whole) >= 8:
        usual = float(np.median(whole))
        for s, v in enumerate(whole):
            if v > 8 * usual and v > 2_000_000:
                report.issues.append(
                    Issue(
                        "bitrate",
                        "warning",
                        "Bitrate jumps",
                        f"{v / 1e6:.1f} Mbps for a second. The usual is {usual / 1e6:.1f}.",
                        "Set a maximum bitrate and buffer size, or streaming may stall here.",
                        s,
                        s + 1,
                        round(v / 1e6, 2),
                    )
                )
    else:
        report.skipped["bitrate"] = "Too short to compare one second with the others."


def _picture(path: Path, folder: Path, report: Report, step: Progress, cancelled: Any) -> None:
    info = report.info
    out = folder / "qc-video.txt"
    chain = [
        "freezedetect=n=-60dB:d=0.4",
        "signalstats",
        "blockdetect",
        f"metadata=mode=print:file={_escape(out)}",
    ]
    said = ff.run(
        ["-v", "warning", *SAFE_INPUT, "-i", str(path), "-map", "0:v:0", "-an", "-vf", ",".join(chain),
         "-f", "null", "-"],
        info.duration, step, cancelled,
    )  # fmt: skip
    _errors(said, report)
    t = 0.0
    rows: list[dict[str, float]] = []
    events: list[tuple[str, float]] = []
    row: dict[str, float] = {}
    for line in out.read_text().splitlines():
        if line.startswith("frame:"):
            if row:
                rows.append(row)
            match = re.search(r"pts_time:([\d.]+)", line)
            t = float(match[1]) if match else t
            row = {"t": t}
            continue
        key, _, value = line.partition("=")
        name = key.removeprefix("lavfi.")
        if name.startswith("freezedetect."):
            events.append((name, float(value)))
        elif name in ("signalstats.YMIN", "signalstats.YMAX", "signalstats.YAVG",
                      "signalstats.YLOW", "signalstats.YHIGH", "signalstats.SATAVG", "block"):  # fmt: skip
            row[name.removeprefix("signalstats.")] = float(value)
    if row:
        rows.append(row)
    out.unlink()
    if not rows:
        return
    last = rows[-1]["t"] + float(1 / info.fps)
    depth = 4 if "10" in (info.pixel_format or "") else 1
    black = _black(rows, depth, float(1 / info.fps))
    frozen = _spans(events, "freezedetect.freeze_start", "freezedetect.freeze_end", last)
    for a, b in black:
        # Films usually open and close on black.
        edge = a < 0.1 or b > last - 0.1
        report.issues.append(
            Issue(
                "black",
                "info" if edge and b - a < 4 else "warning",
                "Black frames",
                f"{b - a:.2f} s of black{' at the edge of the film' if edge else ''}.",
                "Fine if it is a fade. Otherwise a clip is missing from the timeline.",
                a,
                b,
                round(b - a, 3),
            )
        )
    for a, b in frozen:
        if any(a >= s - 0.3 and b <= e + 0.3 for s, e in black):
            continue  # black does not move either
        during = [r for r in rows if a <= r["t"] < b]
        if during and max(r.get("YMAX", 0) for r in during) / depth < 80:
            continue  # too dark to see whether anything moves
        light = [r.get("YAVG", 0) / depth for r in during]
        card = bool(light) and max(light) < 32  # mostly black, like a title
        report.issues.append(
            Issue(
                "freeze",
                "error" if b - a >= 1 and not card else "warning",
                "Frozen picture",
                f"The same frame for {b - a:.2f} s.",
                "Render this section again. Fine if it is a still or a title.",
                a,
                b,
                round(b - a, 3),
            )
        )
    legal = "yuvj" not in (info.pixel_format or "")
    if legal:
        over = [
            r["t"]
            for r in rows
            if r.get("YHIGH", 0) / depth > 238 or r.get("YLOW", 99) / depth < 13
        ]
        _group("levels", "warning", "Outside the legal range",
               "More than a tenth of the picture is brighter or darker than television allows.",
               "Apply a legalizer, or check that the range was not converted twice.",
               over, 0.2, report, float(1 / info.fps))  # fmt: skip
    else:
        report.skipped["levels"] = "The file uses the full range on purpose."
    blocks = np.array([r.get("block", 0) for r in rows])
    # A detailed frame hides blocks, and a black one has none, so only lit frames count.
    lit = np.array([r.get("YAVG", 0) > 30 for r in rows])
    if lit.sum() >= 5 and np.isfinite(blocks[lit]).any():
        typical = float(np.nanmedian(blocks[lit]))
        report.measured["blockiness"] = round(typical, 2)
        # On a smooth picture even an edge that nobody can see is many times the normal detail.
        step_size = _block_edges(path, info) if typical > BLOCKY else 0.0
        if step_size > SEEN:
            report.issues.append(
                Issue("compression", "warning", "Visible compression blocks",
                      f"Block edges are {typical:.1f} times as strong as normal detail "
                      f"and {step_size:.1f} brightness levels high, enough to see.",
                      "Export again with a higher bitrate or a lower CRF.", value=round(typical, 2))
            )  # fmt: skip
    else:
        report.skipped["compression"] = "The picture is too dark to judge."
    every = max(1, len(rows) // 300)
    report.measured["brightness"] = [
        [round(r["t"], 2), round(r.get("YAVG", 0) / depth, 1)] for r in rows[::every]
    ]
    inside = bars(path, info)
    if inside:
        report.issues.append(
            Issue("aspect", "info", "Black bars",
                  f"The picture fills {inside[0]}×{inside[1]} of {info.width}×{info.height}.",
                  "Fine for a wide film. Otherwise crop the bars, so players can fit the picture.")
        )  # fmt: skip


BLOCKY = 4.0  # how many times stronger than normal detail
SEEN = 0.35  # and how many brightness levels, of 255


def _block_edges(path: Path, info: MediaInfo) -> float:
    """How far the brightness jumps at the borders of 8-pixel blocks, beyond the jumps beside them."""
    out = []
    every = max(1, round(info.duration / 40))
    for frame in read(path, info, fps=Fraction(1, every) if every > 1 else Fraction(2)):
        light = frame.astype(np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        if light.mean() < 30:
            continue
        jumps = []
        for d in (np.abs(np.diff(light, axis=1)).mean(0), np.abs(np.diff(light, axis=0)).mean(1)):
            at, left, right = d[7:-1:8], d[6:-2:8], d[8::8]
            jumps.append(at.mean() - (left.mean() + right.mean()) / 2)
        out.append(sum(jumps) / 2)
    return float(np.median(out)) if out else 0.0


def _black(rows: list[dict[str, float]], depth: int, width: float) -> list[tuple[float, float]]:
    """FFmpeg's blackdetect counts dark pixels, so it calls a white title on black "black". Here the
    brightest pixel must be dark too."""
    spans: list[list[float]] = []
    for r in rows:
        if r.get("YMAX", 255) / depth <= 40 and r.get("YAVG", 255) / depth <= 20:
            if spans and r["t"] - spans[-1][1] < width / 2:
                spans[-1][1] = r["t"] + width
            else:
                spans.append([r["t"], r["t"] + width])
    return [(a, b) for a, b in spans if b - a >= 0.15 - 1e-6]


def bars(path: Path, info: MediaInfo) -> tuple[int, int, int, int] | None:
    """The part of the frame inside black bars: width, height, left, top. None without bars."""
    said = ff.run(
        [*SAFE_INPUT, "-i", str(path), "-map", "0:v:0", "-an", "-vf",
         f"fps={max(0.2, min(2.0, 60 / max(1, info.duration))):.3f},cropdetect=limit=24:round=2:reset=0",
         "-f", "null", "-"]
    )  # fmt: skip
    found = re.findall(r"crop=(\d+):(\d+):(\d+):(\d+)", said)
    if not found:
        return None
    w, h, x, y = (int(v) for v in found[-1])
    big = info.width - w > info.width * 0.03 or info.height - h > info.height * 0.03
    return (w, h, x, y) if big and w > 0 and h > 0 else None


def _sound(path: Path, report: Report, expect: Expect, step: Progress, cancelled: Any) -> None:
    info = report.info
    said = ff.run(
        ["-v", "info", *SAFE_INPUT, "-i", str(path), "-map", "0:a:0", "-vn", "-af",
         "silencedetect=n=-50dB:d=0.8,ebur128=peak=true:framelog=quiet,astats=measure_perchannel=none",
         "-f", "null", "-"],
        info.audio_duration, lambda p: step(p * 0.5), cancelled,
    )  # fmt: skip
    if not info.has_video:
        _errors(said, report)
    starts = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", said)]
    ends = [float(x) for x in re.findall(r"silence_end: (-?[\d.]+)", said)]
    end_of_sound = info.audio_duration or info.duration
    for i, a in enumerate(starts):
        a, b = max(0.0, a), ends[i] if i < len(ends) else end_of_sound
        edge = a < 0.1 or b > end_of_sound - 0.1
        report.issues.append(
            Issue(
                "silence",
                "info" if edge and b - a < 4 else "warning",
                "Silence",
                f"{b - a:.2f} s below -50 dB{' at the edge of the film' if edge else ''}.",
                "Fine if intended. Otherwise look for a muted or missing clip.",
                a,
                b,
                round(b - a, 3),
            )
        )

    def last(pattern: str) -> float | None:
        found = re.findall(pattern, said)
        try:
            value = float(found[-1])
        except (IndexError, ValueError):
            return None
        return value if np.isfinite(value) else None

    loud = last(r"\bI:\s+(-?[\d.]+|-inf) LUFS")
    report.measured["loudness_lufs"] = loud
    report.measured["true_peak_dbfs"] = last(r"Peak:\s+(-?[\d.]+|-inf) dBFS")
    report.measured["loudness_range"] = last(r"LRA:\s+([\d.]+) LU")
    report.measured["noise_floor_db"] = last(r"Noise floor dB: (-?[\d.]+|-inf)")
    if expect.loudness is None:
        report.skipped["loudness"] = "No loudness target was given."
    elif loud is not None and abs(loud - expect.loudness) > 1:
        report.issues.append(
            Issue(
                "loudness",
                "warning",
                "Loudness is off target",
                f"{loud:.1f} LUFS, expected {expect.loudness:g} ± 1.",
                f"Change the volume by {expect.loudness - loud:+.1f} dB, and keep the true peak "
                "below -1 dBTP.",
                value=loud,
            )
        )
    _clipping(path, report, lambda p: step(0.5 + p * 0.5), cancelled)


def clipped(y: np.ndarray[Any, Any]) -> bool:
    """Whether a tenth of a second (absolute values, 0 to 1) has its top cut off.

    Two signs. Runs of samples stuck at full scale, which lossless files show. And time spent near
    the peak: lossy encoders smear the flat tops, but the wave still stays up there. Measured on a
    loud film mix, clean audio spends under 4% of samples above 0.8 of its peak in 95% of windows;
    clipped audio spends 12 to 80%.
    """
    # Clipped sound that was turned down later still has its flat top, so this only skips quiet parts.
    if y.max(initial=0) < 0.3:
        return False
    # Not the highest sample: an encoder leaves a few far above the flat top.
    top = float(np.percentile(y, 99))
    runs = np.convolve(y >= 0.985, np.ones(5), "valid") == 5
    if runs.sum() >= 40:
        return True
    if float((y > 0.8 * top).mean()) < 0.12:
        return False
    # A pure tone also stays near its peak. Rectified, it is all in even harmonics of one pitch, so
    # compare it with the tone that fits: a sine has a mean of 2/pi of its peak, a square wave of 1.
    return float(y.mean()) / top > 0.66


def _clipping(path: Path, report: Report, step: Progress, cancelled: Any) -> None:
    """Marks the tenths of a second where the sound is cut off."""
    import subprocess

    rate = 48_000
    cmd = [
        "ffmpeg", "-v", "error", "-nostdin", *SAFE_INPUT, "-i", str(path), "-map", "0:a:0",
        "-f", "f32le", "-ac", "1" if report.info.channels == 1 else "2", "-ar", str(rate), "pipe:1",
    ]  # fmt: skip
    channels = 1 if report.info.channels == 1 else 2
    window = rate // 10
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdout
    at: list[float] = []
    waveform: list[float] = []
    n = 0
    try:
        while raw := proc.stdout.read(window * channels * 4):
            x = np.frombuffer(raw[: len(raw) // (4 * channels) * 4 * channels], np.float32)
            # AAC can hold samples above full scale. Players cut them off, so do that first.
            x = np.minimum(np.abs(x.reshape(-1, channels)), 1.0)
            waveform.append(round(float(x.max(initial=0)), 3))
            if any(clipped(x[:, c]) for c in range(channels)):
                at.append(n / 10)
            n += 1
            if n % 100 == 0:
                if cancelled and cancelled():
                    raise Cancelled
                step(min(1.0, n / 10 / max(0.1, report.info.audio_duration)))
    finally:
        proc.kill()
        proc.wait()
    report.measured["waveform"] = waveform
    _group("clipping", "error", "Audio clips",
           "The top of the wave is cut off, which sounds like crackling.",
           "Lower the level before the limiter and export again. It cannot be undone here.",
           at, 0.1, report, 0.1, join=0.5)  # fmt: skip


def _errors(said: str, report: Report) -> None:
    pattern = r"error|invalid|corrupt|missing|concealing|non-existing|truncat"
    lines = [x for x in said.splitlines() if re.search(pattern, x, re.I)]
    if lines:
        example = re.sub(r"\[[^\]]*\]\s*", "", lines[0]).strip()[:140]
        report.issues.append(
            Issue(
                "decode",
                "error",
                "The file is damaged",
                f"{len(lines)} decoding errors. The first: {example}.",
                "Copy the file again and compare checksums. If they match, export it again.",
                value=len(lines),
            )
        )


def _spans(
    events: list[tuple[str, float]], start: str, end: str, last: float
) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    opened: float | None = None
    for name, value in events:
        if name == start:
            opened = value
        elif name == end and opened is not None:
            out.append((opened, value))
            opened = None
    if opened is not None:
        out.append((opened, last))
    return out


def _group(check: str, severity: str, title: str, detail: str, fix: str, at: list[float],
           least: float, report: Report, width: float, join: float = 0.3) -> None:  # fmt: skip
    """Turns moments into stretches."""
    spans: list[list[float]] = []
    for t in at:
        if spans and t - spans[-1][1] <= join:
            spans[-1][1] = t + width
        else:
            spans.append([t, t + width])
    for a, b in spans:
        if b - a >= least - 1e-6:
            report.issues.append(Issue(check, severity, title, detail, fix, a, b, round(b - a, 3)))


def _escape(path: Path) -> str:
    return re.sub(r"([\\':,\[\];])", r"\\\1", str(path))


# ---- subtitles ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Cue:
    start: float
    end: float
    text: str


def parse_srt(text: str) -> list[Cue]:
    """SRT or WebVTT."""
    cues = []
    stamp = r"(?:(\d+):)?(\d\d):(\d\d)[,.](\d{3})"
    for block in re.split(r"\r?\n\s*\r?\n", text.lstrip("\ufeff").strip()):
        lines = block.splitlines()
        for i, line in enumerate(lines):
            match = re.match(rf"\s*{stamp}\s*-->\s*{stamp}", line)
            if match:
                g = [int(x or 0) for x in match.groups()]
                a, b = (h * 3600 + m * 60 + s + ms / 1000 for h, m, s, ms in (g[:4], g[4:]))
                cues.append(Cue(a, b, "\n".join(lines[i + 1 :]).strip()))
                break
    if not cues:
        raise MediaError("No subtitles were found in this file.")
    return cues


def to_srt(cues: list[Cue]) -> str:
    def stamp(t: float) -> str:
        ms = round(t * 1000)
        return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"

    return "\n".join(
        f"{i}\n{stamp(c.start)} --> {stamp(c.end)}\n{c.text}\n" for i, c in enumerate(cues, 1)
    )


def check_subtitles(text: str, duration: float) -> list[Issue]:
    try:
        cues = parse_srt(text)
    except MediaError as exc:
        return [Issue("subtitles", "error", "Unreadable subtitles", str(exc), "Save them as SRT.")]
    out: list[Issue] = []
    for i, c in enumerate(cues):
        words = re.sub(r"<[^>]+>|\s+", " ", c.text).strip()
        n, long = i + 1, c.end - c.start
        if long <= 0:
            out.append(Issue("subtitles", "error", "Subtitle ends before it starts",
                             f"Number {n}: “{words[:40]}”.", "Correct its end time.", c.start))  # fmt: skip
        elif i and c.start < cues[i - 1].end - 0.001:
            out.append(Issue("subtitles", "error", "Subtitles overlap",
                             f"Number {n} starts before number {i} ends.", "End the earlier one sooner.",
                             c.start, cues[i - 1].end))  # fmt: skip
        elif len(words) / long > 21:
            out.append(Issue("subtitles", "warning", "Too fast to read",
                             f"Number {n}: {len(words) / long:.0f} letters a second. 17 is comfortable.",
                             "Show it longer or shorten it.", c.start, c.end))  # fmt: skip
        if c.end > duration + 0.05:
            out.append(Issue("subtitles", "error", "Subtitle after the end",
                             f"Number {n} ends {c.end - duration:.1f} s after the film.",
                             "The subtitles may belong to another version.", c.start, c.end))  # fmt: skip
    return out
