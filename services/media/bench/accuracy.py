"""How often scene detection and quality control are right.

    python bench/accuracy.py [scenes] [quality-control]

Both are tested on films with known answers. Joins and defects are planted at random places, with a
fixed seed, so a rerun gives the same films. Planted defects are cleaner than real ones: expect
lower numbers on a real archive.
"""

import os
import random
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parents[1]))
from common import TRAILER, X264, make, save

from streampulse_media import ff, qc, scenes

# The checks were tuned on seed 7. The published numbers come from films they had not seen.
SEED = int(os.environ.get("SEED", 202))


def score(hit: int, extra: int, missed: int) -> dict[str, Any]:
    p = hit / (hit + extra) if hit + extra else None
    r = hit / (hit + missed) if hit + missed else None
    return {
        "found": hit, "falseAlarms": extra, "missed": missed,
        "precision": p and round(p, 3), "recall": r and round(r, 3),
        "f1": round(2 * p * r / (p + r), 3) if p and r else None,
    }  # fmt: skip


# ---- scenes ----


# Every change in the trailer, labelled by eye from its frames.
TRAILER_CHANGES = [
    (124, "flash"), (225, "fade"), (285, "fade"), (334, "cut"), (388, "fade"), (404, "quick cut"),
    (409, "quick cut"), (428, "fade"), (521, "fade"), (571, "cut"), (621, "cut"), (658, "cut"),
    (675, "fade"), (771, "fade"), (853, "dissolve"), (1010, "dissolve"), (1134, "fade"), (1163, "cut"),
]  # fmt: skip
# Stretches between those changes.
SHOTS = [
    (24, 112), (135, 205), (230, 268), (296, 333), (336, 372), (440, 512), (534, 570), (572, 620),
    (622, 657), (686, 740), (780, 840), (865, 960), (1016, 1095), (1165, 1218),
]  # fmt: skip


def near(at: int, kind: str, got: list[int]) -> int | None:
    reach = 2 if "cut" in kind else 12
    return min((g for g in got if abs(g - at) <= reach), key=lambda g: abs(g - at), default=None)


def pieces(rng: random.Random) -> list[tuple[int, int]]:
    out = []
    for first, last in SHOTS:
        n = rng.randint(20, last - first)
        a = rng.randint(first, last - n)
        out.append((a, a + n))
    return out


def joined(folder: Path, seed: int) -> tuple[Path, list[tuple[int, str]]]:
    """Shuffles pieces of the trailer. One join in four dips to black, the others are cuts."""
    rng = random.Random(seed)
    parts = pieces(rng)
    rng.shuffle(parts)
    marks: list[tuple[int, str]] = []
    chain, at = [], 0
    fade = [i > 0 and rng.random() < 0.25 for i in range(len(parts))]
    for i, (a, b) in enumerate(parts):
        n = b - a
        if i:
            marks.append((at, "fade" if fade[i] else "cut"))
        fades = ",fade=in:0:8" if fade[i] else ""
        if i + 1 < len(parts) and fade[i + 1]:
            fades += f",fade=out:{n - 8}:8"
        chain.append(f"[0:v]trim=start_frame={a}:end_frame={b},setpts=PTS-STARTPTS{fades}[v{i}]")
        at += n
    names = "".join(f"[v{i}]" for i in range(len(parts)))
    graph = ";".join(chain) + f";{names}concat=n={len(parts)}[v]"
    film = make(folder / f"cuts-{seed}.mp4", "-i", str(TRAILER), "-filter_complex", graph,
                "-map", "[v]", *X264)  # fmt: skip
    return film, marks


def trailer_accuracy() -> dict[str, Any]:
    got = [s.start_frame for s in scenes.detect(TRAILER, ff.probe(TRAILER))[1:]]
    kinds: dict[str, dict[str, int]] = {}
    hit = 0
    for at, kind in TRAILER_CHANGES:
        row = kinds.setdefault(kind, {"labelled": 0, "found": 0})
        row["labelled"] += 1
        if (g := near(at, kind, got)) is not None:
            got.remove(g)
            row["found"] += 1
            hit += 1
    return {**score(hit, len(got), len(TRAILER_CHANGES) - hit), "kinds": kinds}


def scene_accuracy(folder: Path, films: int = 12) -> dict[str, Any]:
    def one(seed: int) -> tuple[Counter[str], list[int]]:
        film, marks = joined(folder, seed)
        got = [s.start_frame for s in scenes.detect(film, ff.probe(film))[1:]]
        count: Counter[str] = Counter()
        off = []
        for at, kind in marks:
            count[f"{kind}s"] += 1
            if (g := near(at, kind, got)) is not None:
                got.remove(g)
                if kind == "cut":
                    off.append(abs(g - at))
                count[f"{kind} found"] += 1
        count["extra"] = len(got)
        return count, off

    total: Counter[str] = Counter()
    offs: list[int] = []
    with ThreadPoolExecutor(4) as pool:
        for count, off in pool.map(one, range(SEED, SEED + films)):
            total += count
            offs += off
    hit = total["cut found"] + total["fade found"]
    every = total["cuts"] + total["fades"]
    return {
        "films": films, "joins": every, **score(hit, total["extra"], every - hit),
        "cuts": {"planted": total["cuts"], "found": total["cut found"]},
        "fades": {"planted": total["fades"], "found": total["fade found"]},
        "cutsOnTheExactFrame": round(sum(o == 0 for o in offs) / len(offs), 3) if offs else None,
        "tolerance": "2 frames for a cut, 12 for a gradual change",
        "trailer": trailer_accuracy(),
    }  # fmt: skip


# ---- quality control ----

LENGTH = 8
PICTURES = {
    "fractal": "mandelbrot=s=640x360:r=24:end_pts=400",
    "life": "life=s=320x180:r=24:mold=10:ratio=0.3:death_color=#205080:life_color=#d0a040,scale=640:360",
    "gradients": "gradients=s=640x360:r=24:speed=0.05:c0=#803020:c1=#3080b0:n=2:seed=3",
}
SOUNDS = {
    "tone": f"sine=330:r=48000:d={LENGTH},volume='0.5+0.3*sin(2*PI*t)':eval=frame",
    "noise": f"anoisesrc=color=pink:r=48000:d={LENGTH}:a=0.3:seed=4",
}
DEFECTS = ["black", "freeze", "silence", "clipping", "sync", "timestamps", "compression", "decode",
           "resolution", "frame_rate", "audio_track"]  # fmt: skip

# What a defect does to the rest of the file. Reporting these too is not a false alarm.
FOLLOWS = {"timestamps": {"freeze", "frame_rate"}, "decode": {"freeze", "timestamps", "sync"}}


def film(folder: Path, n: int, rng: random.Random, defects: list[str]) -> Path:
    if n % 4 == 3:
        # The longest part of the trailer without a black or frozen stretch of its own.
        at = rng.uniform(32.6, 34)
        source = ["-ss", f"{at:.2f}", "-t", str(LENGTH), "-i", str(TRAILER)]
        inputs, v, a = source, "0:v", "0:a"
        picture, sound = "scale=640:360,setsar=1", "aresample=48000"
    else:
        inputs = ["-f", "lavfi", "-i", rng.choice(list(PICTURES.values())),
                  "-f", "lavfi", "-i", rng.choice(list(SOUNDS.values()))]  # fmt: skip
        v, a, picture, sound = "0:v", "1:a", "null", "anull"
    at = round(rng.uniform(1.5, 4), 2)

    def span(lo: float, hi: float) -> str:
        return f"between(t,{at},{at + rng.uniform(lo, hi):.2f})"

    if "black" in defects:
        picture += f",drawbox=c=black:t=fill:enable='{span(0.15, 1.5)}'"
    if "freeze" in defects:
        picture += f",loop=loop={rng.randint(16, 50)}:size=1:start={int(at * 24)}"
    if "silence" in defects:
        sound += f",volume=0:enable='{span(1, 2.5)}'"
    if "clipping" in defects:
        sound += f",volume=30dB:enable='{span(0.4, 2)}',aformat=s16"
    if "resolution" in defects:
        picture += ",scale=480:270"
    if "frame_rate" in defects:
        picture += ",fps=25"
    out = ["-t", str(LENGTH)]
    if "timestamps" in defects:
        picture += f",select='not({span(0.3, 1)})'"
        out += ["-fps_mode", "passthrough"]
    video = X264
    if "compression" in defects:
        video = ("-c:v", "mpeg4", "-q:v", "31")
    done = make(
        folder / f"qc-{n}.mp4", *inputs, "-filter_complex",
        f"[{v}]{picture}[v];[{a}]{sound},aformat=channel_layouts=stereo"
        + (",anullsink" if "audio_track" in defects else "[a]"),
        "-map", "[v]", *([] if "audio_track" in defects else ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]),
        *video, *out,
    )  # fmt: skip
    if "sync" in defects:
        late = f"{rng.uniform(0.15, 0.5):.2f}"
        done = make(folder / f"late-{n}.mp4", "-i", str(done), "-itsoffset", late, "-i", str(done),
                    "-map", "0:v", "-map", "1:a", "-c", "copy")  # fmt: skip
    if "decode" in defects:
        ts = make(folder / f"whole-{n}.ts", "-i", str(done), "-c", "copy")
        data = bytearray(ts.read_bytes())
        middle = len(data) // 2
        for i in range(middle, min(len(data), middle + 20_000), 97):
            data[i] ^= 0xFF
        done = folder / f"broken-{n}.ts"
        done.write_bytes(data)
    return done


def qc_accuracy(folder: Path, films: int = 132) -> dict[str, Any]:
    # A third are clean. The others have one defect each, every kind equally often.
    plan = [[] if n % 3 == 0 else [DEFECTS[(n - n // 3 - 1) % len(DEFECTS)]] for n in range(films)]

    def one(n: int) -> tuple[list[str], set[str]]:
        rng = random.Random(SEED * 1000 + n)
        path = film(folder, n, rng, plan[n])
        work = folder / f"work-{n}"
        work.mkdir()
        report = qc.inspect(path, work, qc.Expect(640, 360, ff.Fraction(24)))
        path.unlink()
        return plan[n], {i.check for i in report.issues if i.severity != "info"}

    hit, extra, missed = Counter[str](), Counter[str](), Counter[str]()
    clean = passed = followed = 0
    wrong = []
    with ThreadPoolExecutor(4) as pool:
        for n, (planted, got) in enumerate(pool.map(one, range(films))):
            clean += not planted
            passed += not planted and not got
            hit.update(got & set(planted))
            also = set().union(*[FOLLOWS.get(p, set()) for p in planted]) & got
            followed += len(also - set(planted))
            got = got - (also - set(planted))
            extra.update(got - set(planted))
            missed.update(set(planted) - got)
            if got != set(planted):
                wrong.append({"film": n, "planted": planted, "reported": sorted(got)})
    kinds = sorted(set(DEFECTS) | set(extra))
    return {
        "films": films, "clean": clean, "cleanPassed": passed, "consequencesReported": followed,
        **score(hit.total(), extra.total(), missed.total()),
        "checks": {k: score(hit[k], extra[k], missed[k]) for k in kinds},
        "mistakes": wrong,
    }  # fmt: skip


if __name__ == "__main__":
    todo = {"scenes": scene_accuracy, "quality-control": qc_accuracy}
    for name in sys.argv[1:] or todo:
        with tempfile.TemporaryDirectory() as tmp:
            save(name, {"seed": SEED, **todo[name](Path(tmp))})
